/**
 * Main Street: competitive AI thread policy
 * (MS-0MWZ7C90G004G2FQ AC4/AC5)
 *
 * ## Documented decision — shared run-scoped threads, not per-seat state
 *
 * Threads are **run-scoped**: `state.storylineThreads` is one shared list for
 * the whole run, exactly as it is in single-player. Competitive play does not
 * duplicate it per seat — a thread is the story *the run* is telling, the due
 * beat takes the week's single shared incident slot, and the pause resolves
 * through the one shared `state.pendingEventChoice` by the same cost-aware,
 * RNG-free AI policy. The acting seat may steer that shared thread during its
 * own MarketPhase with its own bound wallet and action budget
 * (`bindCompetitiveSeat`). Per-seat thread state would be new modelling and is
 * deliberately out of scope (recorded on the work item, not expanded here).
 *
 * These tests pin that decision: the competitive turn containing a due beat
 * completes deterministically for a fixed seed, never leaves a pending choice
 * open, and the thread record is shared rather than copied onto a seat.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  createCompetitiveState,
  serializeMainStreetState,
  syncResourceBankToLedger,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  executeCompetitiveTurn,
  resolveCompetitivePendingChoice,
} from '../../src/MainStreetEngine';
import {
  bindCompetitiveSeat,
  enumerateCompetitiveLegalActions,
  scoreCompetitiveAction,
  restoreCompetitiveSeat,
} from '../../src/MainStreetAiStrategy';
import {
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import {
  STORYLINE_STAGE_CRISIS,
  openStorylineThread,
  storylineThreadStage,
} from '../../src/MainStreetStorylineThreads';
import type { StorylineThread } from '../../src/MainStreetStateTypes';
import type { TurnResult } from '../../src/MainStreetEngineTypes';

/** The shipped arc used by these fixtures. */
const ARC_ID = 'storyline-tax';

/** The arc's warning beat card — the intervention source for a live thread. */
const LIVE_BEAT_CARD_ID = 'evt-tax-error';

// ── Fixtures ────────────────────────────────────────────────

/** A two-seat competitive state with padded wallets (host checks stay quiet). */
function compState(seed = 'competitive-thread'): MainStreetState {
  const state = createCompetitiveState({ seed, playerCount: 2 });
  state.resourceBank.coins = 100_000;
  state.resourceBank.reputation = 1000;
  for (const player of state.players ?? []) {
    player.coins = 1000;
    player.reputation = 100;
  }
  return state;
}

/** One due-beat thread: the fuse has run out, so the beat takes the shared slot. */
function dueThread(state: MainStreetState): StorylineThread {
  const thread = openStorylineThread(ARC_ID, state.week);
  return {
    ...thread,
    weeksElapsed: thread.fuseLength,
    status: 'beat_due',
    stage: STORYLINE_STAGE_CRISIS,
  };
}

/** One live (not yet due) thread, for the shared-seat intervention check. */
function liveThread(state: MainStreetState): StorylineThread {
  return openStorylineThread(ARC_ID, state.week);
}

/**
 * Runs one shared competitive turn and resolves any paused decisions, so a
 * headless caller never leaves one open. Bounded: a stuck pause would fail
 * instead of hanging.
 */
function completeCompetitiveTurn(state: MainStreetState): TurnResult {
  let result = executeCompetitiveTurn(state, [[], []]);
  for (let pass = 0; pass < 4 && result.choicePending; pass += 1) {
    const finished = resolveCompetitivePendingChoice(state);
    expect(finished, 'pending competitive choice was not resolvable').not.toBeNull();
    result = finished!;
  }
  return result;
}

afterEach(() => {
  resetStorylineRegistry();
});

// ── AC4: a competitive turn containing a due beat ──────────

describe('competitive turn with a due beat', () => {
  it('AC4: completes deterministically for a fixed seed and leaves no pending choice open', () => {
    const play = (): { serialized: string; result: TurnResult } => {
      const state = compState('competitive-thread-fixed');
      state.storylineThreads = [dueThread(state)];

      const result = completeCompetitiveTurn(state);

      // No stall: nothing is left paused anywhere.
      expect(result.choicePending).toBe(false);
      expect(state.pendingEventChoice).toBeNull();
      // The due beat fired and settled the shared thread.
      const thread = (state.storylineThreads ?? [])[0]!;
      expect(thread.status).toBe('burned_out');
      expect(thread.outcome).toBeTruthy();
      expect(thread.stage).toBe(storylineThreadStage(thread.weeksElapsed, thread.fuseLength));
      return { serialized: JSON.stringify(serializeMainStreetState(state)), result };
    };

    const first = play();
    const second = play();
    // Fixed seed → byte-identical outcome (no RNG in the beat policy).
    expect(second.serialized).toBe(first.serialized);
  });

  it('AC4: a competitive turn never leaves the shared pending choice open', () => {
    const state = compState('competitive-thread-nostall');
    state.storylineThreads = [dueThread(state)];

    const paused = executeCompetitiveTurn(state, [[], []]);
    // The beat pauses the shared closing exactly like a drawn choice card...
    expect(paused.choicePending).toBe(true);
    expect(state.pendingEventChoice).not.toBeNull();

    // ...and the documented headless continuation resolves it.
    const finished = resolveCompetitivePendingChoice(state);
    expect(finished).not.toBeNull();
    expect(finished!.choicePending).toBe(false);
    expect(state.pendingEventChoice).toBeNull();
  });

  it('AC4: the documented decision is shared run-scoped threads (no per-seat copy)', () => {
    const state = compState('competitive-thread-shared');
    state.storylineThreads = [liveThread(state)];

    // The thread lives on the run state, once.
    expect(state.storylineThreads).toHaveLength(1);
    // Seats carry no thread storage of their own.
    for (const player of state.players ?? []) {
      expect(
        (player as unknown as Record<string, unknown>).storylineThreads,
      ).toBeUndefined();
    }
    // The same shared record is what both seats observe and may steer.
    expect((state.storylineThreads ?? [])[0]!.id).toBe(ARC_ID);
  });
});

// ── AC5: the acting seat may steer the shared thread ───────

describe('competitive intervention policy', () => {
  it('AC5: the acting seat enumerates and scores interventions on the shared thread', () => {
    const state = compState('competitive-thread-intervene');
    registerStorylineOptions(LIVE_BEAT_CARD_ID, [
      { label: 'Defuse', effectPolicy: 'skip', cost: { coins: 100 } },
    ]);
    state.storylineThreads = [liveThread(state)];
    // Bind the acting seat: in real competitive play the AI drives through
    // bindCompetitiveSeat, so the shared wallet holds the seat's own coins.
    state.phase = 'MarketPhase';
    state.activePlayerId = 0;
    bindCompetitiveSeat(state, 0);
    syncResourceBankToLedger(state);

    try {
      const actions = enumerateCompetitiveLegalActions(state, 0);
      const intervention = actions.find((a) => a.type === 'intervene-thread');
      expect(intervention).toBeDefined();
      expect(
        scoreCompetitiveAction(state, intervention!, 0),
      ).toBeGreaterThan(0);
    } finally {
      restoreCompetitiveSeat(state, 0);
    }
  });
});
