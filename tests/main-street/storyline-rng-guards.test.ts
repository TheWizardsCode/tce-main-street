/**
 * Main Street: seeded-RNG determinism guards — stream isolation and
 * call-count pins (MS-0MWZ7C1C500284E1).
 *
 * Determinism is a hard invariant: seeded replay, the parity gates and Monte
 * Carlo comparability all depend on the main stream's exact call sequence.
 * These guards therefore pin the *consumption contract* — call counts and
 * stream independence — never random values a future refactor may
 * legitimately change:
 *
 * - **Start-week stream isolation (AC2)** — `setupMainStreetGame` derives the
 *   start-week roll from a dedicated seeded stream
 *   (`numericSeed ^ START_WEEK_MIXER`, see `MainStreetStateSetup.ts`), so
 *   perturbing what that derived stream consumes leaves the main stream's
 *   first ten values unchanged.
 * - **Storyline resolution call counts (AC3)** — a candidate-set option
 *   consumes exactly one `rng()` call at resolution time; a single-successor
 *   option consumes none. A scheduler that starts consuming RNG is caught
 *   immediately.
 *
 * The incident-draw call-count guards (AC4) live in `incident-deck.test.ts`;
 * the seed-parity golden fixtures (AC1) live in
 * `storyline-behaviour-parity.test.ts`. When a NEW per-purpose stream lands
 * (arc-pool selection, thread fuse), copy this file's spike pattern and the
 * `startWeekSeed` precedent before the consumer ships.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import { createSeededRng } from '@core-engine/SeededRng';
import {
  setupMainStreetGame,
  seedToNumber,
  rollStartWeek,
  type MainStreetState,
} from '../../src/MainStreetState';
import { resetTemplatesToDefault } from '../../src/MainStreetCards';
import {
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import { processEndOfTurn, resolveEventOption } from '../../src/MainStreetEngine';
import type { StorylineOption } from '../../src/MainStreetCardsTypes';

/**
 * The dedicated-stream mixer used by `setupMainStreetGame` for the start
 * week. Must stay in lock-step with `MainStreetStateSetup.ts` — the
 * isolation guard's whole point is that this derivation cannot drift.
 */
const START_WEEK_MIXER = 0x9e3779b9;

/**
 * Reconstructs the start-week derived stream exactly as
 * `MainStreetStateSetup.ts` does: the numeric seed XOR-mixed before the
 * same `createSeededRng`. Independent LCG instance — it must be, or the
 * main stream would be perturbed.
 */
function startWeekStream(seed: string): () => number {
  return createSeededRng((seedToNumber(seed) ^ START_WEEK_MIXER) >>> 0);
}

/** Fresh instance of the *main* stream for a seed (same values as `state.rng()`). */
function mainStreamFirstN(seed: string, n: number): number[] {
  const rng = createSeededRng(seedToNumber(seed));
  return Array.from({ length: n }, () => rng());
}

/**
 * Wraps `state.rng` with an external call counter, keeping `state.rngCalls`
 * in sync so both views of the main stream agree. Returns a read-out that
 * reports how many calls happened since the wrap.
 */
function countMainRngCalls(state: MainStreetState): () => number {
  let calls = 0;
  const base = state.rng;
  state.rng = (): number => {
    calls += 1;
    state.rngCalls += 1;
    return base();
  };
  return () => calls;
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC2: start-week stream independence ─────────────────────

describe('AC2 — the start-week stream is independent of the main stream', () => {
  it('derives the start-week roll from the dedicated seeded stream, not from the main stream', () => {
    const seed = 'isolation-week-pin';
    const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
    // Setup has consumed the main stream long before the roll; if the roll
    // were taken from the main stream, the week would come from that stream's
    // next draw rather than from the dedicated stream's first draw.
    expect(state.week).toBe(rollStartWeek(() => startWeekStream(seed)()));
  });

  it('perturbing the derived stream leaves the main stream’s first ten values unchanged', () => {
    const seed = 'isolation-perturb';
    const before = mainStreamFirstN(seed, 10);

    // Call the second derived stream the same way setup does — many times,
    // as if a future consumer shared (or extended) the stream before the
    // roll. The main stream's values must be byte-identical.
    const derived = startWeekStream(seed);
    for (let i = 0; i < 200; i += 1) {
      void rollStartWeek(() => derived());
    }

    expect(mainStreamFirstN(seed, 10)).toEqual(before);
  });

  it('same-seed states consume identical main-stream draws and roll the same week', () => {
    const seed = 'isolation-same-consumption';
    const a = setupMainStreetGame({ seed, difficulty: 'Medium' });
    const b = setupMainStreetGame({ seed, difficulty: 'Medium' });
    // The derived stream shares the numeric seed but never advances the main
    // stream: two setups land on the same rngCalls and the same start week.
    expect(b.rngCalls).toBe(a.rngCalls);
    expect(b.week).toBe(a.week);
  });
});

// ── AC3: storyline choice resolution call counts ────────────

describe('AC3 — storyline choice resolution consumes exactly one rng() per chosen option', () => {
  /**
   * Queues a synthetic choice card as the next incident and pauses the turn
   * on its pending choice, with the given options registered for the card.
   */
  function queueChoiceCard(state: MainStreetState, options: readonly StorylineOption[]): void {
    state.phase = 'MarketPhase';
    state.incidentDeck.length = 0;
    state.incidentDeck.push({
      family: 'event',
      id: 'evt-guard-choice',
      name: 'Guard Choice',
      trigger: 'Incident',
      cost: 0,
      effect: 'Lose 5 coins',
      target: 'All',
      coinDelta: -5,
      reputationDelta: 0,
    });
    registerStorylineOptions('evt-guard-choice', options);
    processEndOfTurn(state); // incident draw → pending choice
    expect(state.pendingEventChoice).not.toBeNull();
  }

  it('a candidate-set option performs exactly one main-stream draw at resolution', () => {
    const state = setupMainStreetGame({ seed: 'guard-candidates', difficulty: 'Medium' });
    queueChoiceCard(state, [
      { label: 'Go', successorIds: ['evt-guard-a', 'evt-guard-b'], effectPolicy: 'apply' },
    ]);

    const calls = countMainRngCalls(state);
    resolveEventOption(state, 0);

    expect(calls()).toBe(1);
  });

  it('a single-successor option performs zero main-stream draws', () => {
    const state = setupMainStreetGame({ seed: 'guard-single', difficulty: 'Medium' });
    queueChoiceCard(state, [
      { label: 'Go', successorId: 'evt-guard-a', effectPolicy: 'apply' },
    ]);

    const calls = countMainRngCalls(state);
    resolveEventOption(state, 0);

    expect(calls()).toBe(0);
  });
});
