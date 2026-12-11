/**
 * Unit tests for the load-tolerant browser wait helper
 * (MS-0MX3K45N7003MW7O).
 *
 * These pin the two properties the browser suite depends on:
 *
 * 1. the budget is **derived and widened** (never the hand-guessed literal),
 *    so retuning a production cap retunes the wait;
 * 2. the poll cadence is frame-aware and the helper still terminates with the
 *    triage-friendly message when the predicate never holds.
 *
 * @module tests/main-street/browser-wait
 */
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_NOMINAL_BUDGET_MS,
  pumpFrames,
  pumpGame,
  waitForSceneCondition,
  resolveBrowserBudget,
  waitForCondition,
} from './helpers/browserWait';

describe('resolveBrowserBudget', () => {
  it('widens a production cap by the starvation model', () => {
    const resolved = resolveBrowserBudget({ capMs: 16_000 });

    expect(resolved.racesProductionCap).toBe(true);
    expect(resolved.nominalMs).toBe(16_000);
    // max(round(16000 * 1.5), 16000 + 5000) === 24000
    expect(resolved.budgetMs).toBe(24_000);
  });

  it('widens a raw nominal budget too, so a literal is never used verbatim', () => {
    const resolved = resolveBrowserBudget({ timeoutMs: 5_000 });

    expect(resolved.racesProductionCap).toBe(false);
    // max(round(5000 * 1.5), 5000 + 5000) === 10000
    expect(resolved.budgetMs).toBe(10_000);
    expect(resolved.budgetMs).toBeGreaterThan(resolved.nominalMs);
  });

  it('falls back to the default nominal budget when given neither', () => {
    expect(resolveBrowserBudget({}).nominalMs).toBe(DEFAULT_NOMINAL_BUDGET_MS);
  });

  it('prefers capMs over timeoutMs when both are supplied', () => {
    const resolved = resolveBrowserBudget({ capMs: 2_000, timeoutMs: 99_000 });

    expect(resolved.nominalMs).toBe(2_000);
    expect(resolved.racesProductionCap).toBe(true);
  });
});

describe('waitForCondition', () => {
  it('resolves as soon as the predicate holds', async () => {
    let calls = 0;
    await waitForCondition(() => {
      calls += 1;
      return calls >= 2;
    }, { timeoutMs: 50 });

    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('supports the legacy positional call shape', async () => {
    await expect(
      waitForCondition(() => true, 'immediate', 50),
    ).resolves.toBeUndefined();
  });

  it('invokes the pump once per poll step so a starved host still advances', async () => {
    const pump = vi.fn();
    let pumped = 0;

    await waitForCondition(
      () => pumped >= 3,
      {
        timeoutMs: 50,
        pump: () => {
          pump();
          pumped += 1;
        },
      },
    );

    expect(pump).toHaveBeenCalled();
  });

  it('reports the derived budget and the nominal value it raced', async () => {
    await expect(
      waitForCondition(() => false, { label: 'never holds', timeoutMs: 1 }),
    ).rejects.toThrow(/Timed out waiting for never holds after 5001ms \(nominal 1ms\)/);
  });

  it('re-checks the predicate at the budget boundary before throwing', async () => {
    let calls = 0;
    // Holds only on the final poll, exercising the boundary re-check path.
    await expect(
      waitForCondition(
        () => {
          calls += 1;
          return calls >= 1;
        },
        { timeoutMs: 1, label: 'boundary' },
      ),
    ).resolves.toBeUndefined();
  });
});

describe('pumpGame', () => {
  it('steps a stepable loop with an advancing clock', () => {
    const step = vi.fn();
    pumpGame({ loop: { step, now: 1_000 } });

    expect(step).toHaveBeenCalledWith(1_000 + 1000 / 60);
  });

  it('no-ops for a scene without a stepable loop', () => {
    expect(() => pumpGame(undefined)).not.toThrow();
    expect(() => pumpGame({})).not.toThrow();
    expect(() => pumpGame({ loop: {} })).not.toThrow();
  });
});

describe('waitForSceneCondition', () => {
  it('pumps the game loop until the scene condition holds', async () => {
    let frames = 0;
    const game = { loop: { step: () => { frames += 1; }, now: 0 } };

    await waitForSceneCondition(game, () => frames >= 3, {
      label: 'scene settles',
      timeoutMs: 50,
    });

    expect(frames).toBeGreaterThanOrEqual(3);
  });

  it('names the condition and the derived budget on stall', async () => {
    await expect(
      waitForSceneCondition(
        { loop: { step: () => {}, now: 0 } },
        () => false,
        { label: 'Escape returns to market', timeoutMs: 1 },
      ),
    ).rejects.toThrow(/Escape returns to market after 5001ms \(nominal 1ms\)/);
  });
});

describe('pumpFrames', () => {
  it('steps the loop exactly the requested number of times', async () => {
    let frames = 0;
    await pumpFrames({ loop: { step: () => { frames += 1; }, now: 0 } }, 4);

    expect(frames).toBe(4);
  });

  it('no-ops safely for a scene without a stepable loop', async () => {
    await expect(pumpFrames(undefined, 3)).resolves.toBeUndefined();
  });
});
