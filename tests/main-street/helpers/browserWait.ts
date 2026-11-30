/**
 * Load-tolerant waits for Main Street browser tests (MS-0MX3K45N7003MW7O).
 *
 * ## Why this exists
 *
 * Browser tests assert on state that advances on Phaser's
 * `requestAnimationFrame` loop, but almost every per-file `waitForCondition`
 * copy polled **wall-clock** (`Date.now()` + `setTimeout`) against a
 * hand-guessed budget. On a CPU-loaded host the frames starve while the clock
 * keeps running, so a green scene goes red — and the changed-scope gate picks
 * these files up for any core-state change (its selection walks the static
 * import graph), which made core changes un-gateable on a busy machine.
 *
 * This module reuses the **budget model** that already shipped in
 * `@core-tests/helpers/waitForCondition` (nominal cap + starvation margin,
 * `budget = max(round(nominal * 1.5), nominal + 5000)`) and adds the two
 * things browser tests need on top of it:
 *
 * 1. **Frame-aware polling.** The poll step waits for the next animation frame
 *    (falling back to a short timer when `requestAnimationFrame` is absent or
 *    throttled), so polling cadence follows the same clock the asserted state
 *    advances on rather than outrunning it.
 * 2. **Optional frame pumping.** A caller that owns the game can pass `pump`
 *    to step the loop deterministically while waiting, so a starved host does
 *    not stall the state machine at all.
 *
 * The helper is deliberately Phaser-free (the pump is an injected callback) so
 * it runs unchanged in the `unit` project.
 *
 * ## Message shape
 *
 * `Timed out waiting for <label> after <budget>ms (nominal <nominal>ms)` — the
 * `(nominal …)` suffix is what makes the derived budget legible in triage.
 *
 * @module tests/main-street/helpers/browserWait
 */
import { resolveWaitBudget } from '@core-tests/helpers/waitForCondition';

/** Nominal wait budget used when a caller supplies none (ms). */
export const DEFAULT_NOMINAL_BUDGET_MS = 10_000;

/** Poll interval used when no animation frame is available (ms). */
export const DEFAULT_FALLBACK_INTERVAL_MS = 50;

/** Options accepted by {@link waitForCondition}. */
export interface BrowserWaitOptions {
  /** Human-readable label used in the timeout message (default `condition`). */
  label?: string;
  /**
   * Nominal production cap (ms) the wait races — preferred. The budget is
   * derived from it, so retuning the production cap retunes the wait.
   */
  capMs?: number;
  /**
   * Nominal wait budget (ms) for predicates that race no production cap. It is
   * still widened by the starvation margin; it is never used verbatim.
   */
  timeoutMs?: number;
  /** Timer fallback interval when no animation frame fires (ms). */
  intervalMs?: number;
  /**
   * Optional deterministic frame pump, invoked once per poll step. Callers that
   * own a game pass `() => stepGame(scene)`.
   */
  pump?: () => void;
}

/** Resolved budget plus the nominal value it was derived from. */
export interface ResolvedBrowserBudget {
  /** Budget actually awaited (ms). */
  budgetMs: number;
  /** Nominal cap or budget the wait races (ms). */
  nominalMs: number;
  /** Whether `nominalMs` came from `capMs` rather than `timeoutMs`. */
  racesProductionCap: boolean;
}

/**
 * Derive the load-tolerant budget for a browser wait.
 *
 * @param options - `capMs` takes precedence over `timeoutMs`; when neither is
 *   given the default nominal budget is used.
 * @returns The budget, the nominal value it was derived from and whether that
 *   nominal value was a production cap.
 * @throws {Error} propagated from `resolveWaitBudget` when the derivation
 *   cannot produce a budget strictly greater than the nominal value.
 */
export function resolveBrowserBudget(
  options: BrowserWaitOptions = {},
): ResolvedBrowserBudget {
  const racesProductionCap = options.capMs !== undefined;
  const nominalMs = racesProductionCap
    ? (options.capMs as number)
    : (options.timeoutMs ?? DEFAULT_NOMINAL_BUDGET_MS);

  return {
    budgetMs: resolveWaitBudget({ capMs: nominalMs }),
    nominalMs,
    racesProductionCap,
  };
}

/** Resolve the promise on the next animation frame, or after the fallback timer. */
function nextTick(intervalMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(done);
    }
    setTimeout(done, intervalMs);
  });
}

/**
 * Poll `predicate` until it holds, using a load-tolerant budget.
 *
 * Accepts both historical call shapes so a per-file copy can be replaced
 * without touching its call sites:
 *
 * ```ts
 * await waitForCondition(fn, 'label');            // legacy positional
 * await waitForCondition(fn, 'label', 5_000);     // legacy positional + budget
 * await waitForCondition(fn, { capMs: 16_000 });  // preferred
 * ```
 *
 * @throws {Error} `Timed out waiting for <label> after <budget>ms (nominal
 *   <nominal>ms)` when the predicate does not hold in time.
 */
export async function waitForCondition(
  predicate: () => boolean,
  optionsOrLabel?: string | BrowserWaitOptions,
  legacyTimeoutMs?: number,
): Promise<void> {
  const options: BrowserWaitOptions =
    typeof optionsOrLabel === 'string' || optionsOrLabel === undefined
      ? { label: optionsOrLabel, timeoutMs: legacyTimeoutMs }
      : optionsOrLabel;

  const label = options.label ?? 'condition';
  const intervalMs = options.intervalMs ?? DEFAULT_FALLBACK_INTERVAL_MS;
  const { budgetMs, nominalMs } = resolveBrowserBudget(options);
  const startedAt = Date.now();

  while (Date.now() - startedAt < budgetMs) {
    if (predicate()) return;
    options.pump?.();
    await nextTick(intervalMs);
  }

  // Boundary re-check: the predicate may have become true during the final
  // poll step, so a scene that just settled is never reported as a timeout.
  if (predicate()) return;

  throw new Error(
    `Timed out waiting for ${label} after ${budgetMs}ms (nominal ${nominalMs}ms)`,
  );
}

/**
 * Step a Phaser game's loop deterministically, for use as `pump`.
 *
 * Safely no-ops when the loop is not stepable (the browser tests also run
 * against fake/synthetic scenes).
 *
 * @param game - The Phaser game whose loop should advance.
 * @param deltaMs - Milliseconds to advance per call (default one 60 fps frame).
 */
export function pumpGame(game: { loop?: { step?: (time: number) => void; now?: number } } | null | undefined, deltaMs = 1000 / 60): void {
  const loop = game?.loop;
  if (!loop || typeof loop.step !== 'function') return;
  const now = typeof loop.now === 'number' && loop.now > 0 ? loop.now : Date.now();
  loop.step(now + deltaMs);
}

/**
 * Wait for a scene condition while pumping that scene's game loop.
 *
 * The convenience wrapper for call sites that hold a `Phaser.Game`: the
 * predicate is polled with the derived budget, and the loop is stepped
 * deterministically between polls so a starved host still advances the state
 * machine instead of merely waiting longer for it.
 *
 * Replaces the `await wait(<fixed ms>); expect(...)` pattern that made the
 * pointer/phase tests load-sensitive (MS-0MX3K45N7003MW7O): the assertion is
 * only reached once the state has actually settled, and a genuine stall fails
 * naming the condition it was waiting for.
 *
 * @param game - The game whose loop should be pumped while waiting.
 * @param predicate - Condition to wait for.
 * @param options - Label and budget (`capMs` preferred, else `timeoutMs`).
 */
export async function waitForSceneCondition(
  game: { loop?: { step?: (time: number) => void; now?: number } } | null | undefined,
  predicate: () => boolean,
  options: BrowserWaitOptions = {},
): Promise<void> {
  await waitForCondition(predicate, {
    ...options,
    pump: () => pumpGame(game),
  });
}

/**
 * Step a game's loop a fixed number of times, deterministically.
 *
 * Replaces "wait a beat for the renderer to flush" sleeps: a fixed millisecond
 * delay cannot guarantee that *any* frame rendered on a starved host, whereas
 * stepping the loop guarantees exactly `frames` rendered frames regardless of
 * wall-clock. The steps are synchronous, so the promise resolves immediately
 * after the frames have been produced.
 *
 * @param game - The game whose loop should be stepped.
 * @param frames - Number of loop steps to perform (default 3).
 * @param deltaMs - Milliseconds advance per step (default one 60 fps frame).
 */
export async function pumpFrames(
  game: { loop?: { step?: (time: number) => void; now?: number } } | null | undefined,
  frames = 3,
  deltaMs = 1000 / 60,
): Promise<void> {
  for (let frame = 0; frame < frames; frame += 1) {
    pumpGame(game, deltaMs);
  }
  // Yield once so any microtask queued by the stepped frames can run.
  await Promise.resolve();
}
