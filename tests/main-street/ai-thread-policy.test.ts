/**
 * Main Street: AI beat and intervention policy
 * (MS-0MWZ7C90G004G2FQ)
 *
 * The AI-facing half of Civic Threads: a due beat must never stall a headless
 * run, and a live thread's priced interventions must be *scored* so the AI can
 * actually choose one instead of leaving the mechanic human-only.
 *
 * - **AC1** — a headless full turn with a due beat completes with
 *   `state.pendingEventChoice === null` and a settled thread status.
 * - **AC2** — a 50-run seeded smoke with interventions enabled never throws for
 *   an insufficient budget and never leaves the thread state inconsistent.
 * - **AC3** — intervention scoring: the AI picks a high-value (defusing)
 *   intervention when it is affordable and declines it when it is not.
 * - **AC5 (parity)** — the policy is deterministic and no new mechanic leaks
 *   into the action set: the only actions a live thread *adds* to the legal
 *   list are `intervene-thread`, the same seed reproduces the same sequence,
 *   and resolving an intervention consumes no main-stream RNG.
 *
 * ## Parity assertion (AC5)
 *
 * The new mechanic is expected to change an action sequence only when an
 * intervention is actually taken. The parity assertion therefore compares two
 * otherwise-identical controlled states — one without a live thread, one with
 * — and requires the difference between their legal-action lists to be exactly
 * the `intervene-thread` entries. With no live thread the policy output is
 * byte-identical to the pre-change behaviour, so only the new mechanic's own
 * actions can move a seeded run.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  setupMainStreetGame,
  syncResourceBankToLedger,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  enumerateLegalActions,
  enumerateThreadInterventionActions,
  scoreAction,
  scoreThreadIntervention,
  GreedyStrategy,
  MainStreetAiPlayer,
  resolveAiEventChoice,
} from '../../src/MainStreetAiStrategy';
import {
  endTurnHeadless,
  executeAction,
  executeWeekStart,
  resolvePendingLoanOffer,
  type PlayerAction,
} from '../../src/MainStreetEngine';
import {
  getEventTemplates,
  resetTemplatesToDefault,
} from '../../src/MainStreetCards';
import {
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import {
  STORYLINE_STAGE_CRISIS,
  STORYLINE_STAGE_WARNING,
  openStorylineThread,
  storylineThreadStage,
} from '../../src/MainStreetStorylineThreads';
import type { StorylineThread } from '../../src/MainStreetStateTypes';
import { createSeededRng } from '@core-engine';

/** The shipped arc used by the policy fixtures (real content, real beats). */
const ARC_ID = 'storyline-tax';

/** The arc's warning beat card — the intervention source for a live thread. */
const LIVE_BEAT_CARD_ID = 'evt-tax-error';

// ── Fixtures ────────────────────────────────────────────────

/** A controlled market-phase state with a deterministic, empty market. */
function controlledState(seed = 'ai-thread-policy'): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
  state.phase = 'MarketPhase';
  state.resourceBank.coins = 1000;
  state.resourceBank.reputation = 1000;
  state.actionsRemaining = 4;
  state.bankedActions = 0;
  state.market.cards = [];
  state.hand = [];
  syncResourceBankToLedger(state);
  return state;
}

/** One live (not yet due) thread for the shipped arc. */
function liveThread(state: MainStreetState): StorylineThread {
  return openStorylineThread(ARC_ID, state.week);
}

/** One due-beat thread: the fuse has run out, so the beat takes the incident slot. */
function dueThread(state: MainStreetState): StorylineThread {
  const thread = liveThread(state);
  return {
    ...thread,
    weeksElapsed: thread.fuseLength,
    status: 'beat_due',
    stage: STORYLINE_STAGE_CRISIS,
  };
}

/** A terminal (defusing) priced option. */
function defuseOption(cost = 100) {
  return {
    label: 'Defuse',
    effectPolicy: 'skip' as const,
    ...(cost > 0 ? { cost: { coins: cost } } : {}),
  };
}

/** An advancing option: spends an action and moves the fuse one step closer. */
function advanceOption() {
  return {
    label: 'Wait',
    effectPolicy: 'skip' as const,
    successorId: 'evt-tax-error',
  };
}

/** Registers a defusing + advancing pair on the arc's crisis beat card. */
function registerDefuseAndAdvance(): void {
  registerStorylineOptions(LIVE_BEAT_CARD_ID, [defuseOption(), advanceOption()]);
}

/** Wraps `state.rng` with a call counter (counting wrapper, never sampled). */
function countRng(state: MainStreetState): () => number {
  let calls = 0;
  const base = state.rng;
  state.rng = () => {
    calls += 1;
    state.rngCalls += 1;
    return base();
  };
  return () => calls;
}

/** Asserts every persisted thread obeys the lifecycle invariants. */
function expectConsistentThreads(state: MainStreetState): void {
  const ids = new Set<string>();
  for (const thread of state.storylineThreads ?? []) {
    expect(ids.has(thread.id), `duplicate thread ${thread.id}`).toBe(false);
    ids.add(thread.id);
    expect(thread.fuseLength).toBeGreaterThanOrEqual(1);
    expect(thread.weeksElapsed).toBeGreaterThanOrEqual(0);
    // The persisted stage is always the derived stage (no drift).
    expect(thread.stage).toBe(storylineThreadStage(thread.weeksElapsed, thread.fuseLength));
    expect(['open', 'beat_due', 'resolved', 'burned_out']).toContain(thread.status);
    if (thread.status === 'resolved' || thread.status === 'burned_out') {
      expect(thread.outcome, `settled thread ${thread.id} has no outcome`).toBeTruthy();
    }
  }
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC1: a due beat resolves in a headless full turn ────────

describe('beat policy — a due beat never stalls a headless turn', () => {
  it('AC1: a headless full turn with a due beat clears the pending choice and settles the thread', () => {
    const state = controlledState();
    state.storylineThreads = [dueThread(state)];

    const result = endTurnHeadless(state);

    // No stall: the closing completed and nothing is left open.
    expect(result.choicePending).toBe(false);
    expect(state.pendingEventChoice).toBeNull();
    // The beat was resolved by the cost-aware policy; the thread is settled.
    const thread = (state.storylineThreads ?? [])[0]!;
    expect(['resolved', 'burned_out']).toContain(thread.status);
    expect(thread.outcome).toBeTruthy();
    expect(thread.stage).toBe(storylineThreadStage(thread.weeksElapsed, thread.fuseLength));
    expectConsistentThreads(state);
  });

  it('AC1: the beat policy is the cost-aware presented-list decision (inherited, not reimplemented)', () => {
    const state = controlledState('ai-thread-beat-choice');
    state.storylineThreads = [dueThread(state)];
    // The beat's choice card is the arc's escalated card, so its CSV option
    // list is what the policy scores.
    const beat = getEventTemplates().find((card) => card.id === 'evt-tax-inquiry');
    expect(beat, 'shipped crisis beat card missing').toBeDefined();
    expect((beat!.options ?? '').length).toBeGreaterThan(0);

    endTurnHeadless(state);
    expect(state.pendingEventChoice).toBeNull();
  });
});

// ── AC3: intervention scoring ──────────────────────────────

describe('intervention policy — scored against alternative uses of the action', () => {
  it('AC3: enumerates one intervene-thread action per presented option on a live thread', () => {
    const state = controlledState();
    registerDefuseAndAdvance();
    state.storylineThreads = [liveThread(state)];

    const actions = enumerateThreadInterventionActions(state);
    expect(actions.map((a) => a.optionLabel)).toEqual(['Defuse', 'Wait']);
    expect(actions.every((a) => a.threadId === ARC_ID)).toBe(true);
    expect(
      enumerateLegalActions(state).filter((a) => a.type === 'intervene-thread'),
    ).toHaveLength(2);
  });

  it('AC3: a defusing intervention scores above an advancing branch and above the fallback', () => {
    const state = controlledState();
    registerDefuseAndAdvance();
    state.storylineThreads = [liveThread(state)];

    const defuse = scoreThreadIntervention(state, {
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Defuse',
    });
    const advance = scoreThreadIntervention(state, {
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Wait',
    });

    // Defusing ends the arc (perk granted, scar avoided).
    expect(defuse).toBeGreaterThan(0);
    // Advancing burns a fuse week and is never worth the action on its own.
    expect(advance).toBeLessThanOrEqual(0);
    expect(defuse).toBeGreaterThan(advance);
    // The public `scoreAction` entry point delegates to the same score.
    expect(
      scoreAction(state, {
        type: 'intervene-thread',
        threadId: ARC_ID,
        optionLabel: 'Defuse',
      }),
    ).toBe(defuse);
  });

  it('AC3: the AI picks the high-value intervention when it is affordable', () => {
    const state = controlledState();
    // Only the defusing option is offered, so the choice is unambiguous.
    registerStorylineOptions(LIVE_BEAT_CARD_ID, [defuseOption()]);
    state.storylineThreads = [liveThread(state)];
    const rng = createSeededRng(1);

    const chosen = GreedyStrategy.chooseAction(state, rng);

    expect(chosen).toEqual({
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Defuse',
    });
    // Executing the chosen action settles the thread for the run.
    executeAction(state, chosen);
    const thread = (state.storylineThreads ?? [])[0]!;
    expect(thread.status).toBe('resolved');
    expect(thread.outcome).toBe('Defuse');
  });

  it('AC3: declines the intervention when the option is unaffordable', () => {
    const state = controlledState();
    registerDefuseAndAdvance();
    state.storylineThreads = [liveThread(state)];
    // Below the defusing option's declared cost; only the advancing branch is
    // still presented, and it scores negative.
    state.resourceBank.coins = 50;
    syncResourceBankToLedger(state);
    const rng = createSeededRng(1);

    const offered = enumerateThreadInterventionActions(state);
    expect(offered.map((a) => a.optionLabel)).toEqual(['Wait']);
    const chosen = GreedyStrategy.chooseAction(state, rng);
    expect(chosen.type).not.toBe('intervene-thread');
    // The thread is untouched by the declined decision.
    expect((state.storylineThreads ?? [])[0]!.status).toBe('open');
  });
});

// ── AC5: determinism and parity ─────────────────────────────

describe('intervention policy — determinism and the bounded parity difference', () => {
  it('AC5 (parity): a live thread adds only intervene-thread actions to the legal set', () => {
    const baseline = controlledState('ai-thread-parity');
    const threaded = controlledState('ai-thread-parity');
    registerDefuseAndAdvance();
    threaded.storylineThreads = [liveThread(threaded)];

    const baselineActions = enumerateLegalActions(baseline);
    const threadedActions = enumerateLegalActions(threaded);
    const added = threadedActions.filter((a) => a.type === 'intervene-thread');

    // Nothing was removed and nothing else was added: the difference is
    // limited to the new mechanic's own actions.
    expect(threadedActions.length - baselineActions.length).toBe(added.length);
    for (const action of baselineActions) {
      expect(threadedActions).toContainEqual(action);
    }
    expect(added.length).toBeGreaterThan(0);
  });

  it('AC5 (determinism): the same seed reproduces the same action sequence', () => {
    registerDefuseAndAdvance();
    const sequence = (): string[] => {
      const state = controlledState('ai-thread-sequence');
      state.storylineThreads = [liveThread(state)];
      const rng = createSeededRng(42);
      const actions: PlayerAction[] = [];
      for (let i = 0; i < 6; i += 1) {
        const action = GreedyStrategy.chooseAction(state, rng);
        actions.push(action);
        if (action.type === 'end-turn') break;
        executeAction(state, action);
      }
      return actions.map((a) => JSON.stringify(a));
    };

    expect(sequence()).toEqual(sequence());
  });

  it('AC5 (no RNG): resolving an intervention consumes no main-stream draw', () => {
    const state = controlledState('ai-thread-rng');
    registerStorylineOptions(LIVE_BEAT_CARD_ID, [defuseOption()]);
    state.storylineThreads = [liveThread(state)];
    state.phase = 'MarketPhase';
    const rngCalls = countRng(state);

    executeAction(state, {
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Defuse',
    });

    expect(rngCalls()).toBe(0);
    expect((state.storylineThreads ?? [])[0]!.stage).toBe(STORYLINE_STAGE_WARNING);
  });

  it('AC5 (no RNG): a conditional branch is chosen by declaration order, not a draw', () => {
    const state = controlledState('ai-thread-branch');
    registerStorylineOptions(LIVE_BEAT_CARD_ID, [
      {
        label: 'Steer',
        effectPolicy: 'skip',
        conditionalSuccessors: [
          { when: { field: 'coins', op: '>=', value: 500 }, successorId: null },
          { when: { field: 'coins', op: '>=', value: 1 }, successorId: 'evt-tax-error' },
        ],
      },
    ]);
    state.storylineThreads = [liveThread(state)];
    const rngCalls = countRng(state);

    const score = scoreThreadIntervention(state, {
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Steer',
    });
    executeAction(state, {
      type: 'intervene-thread',
      threadId: ARC_ID,
      optionLabel: 'Steer',
    });

    // High coins → the first (terminal) rule wins; the arc is defused.
    expect(score).toBeGreaterThan(0);
    expect((state.storylineThreads ?? [])[0]!.status).toBe('resolved');
    expect(rngCalls()).toBe(0);
  });
});

// ── AC2: 50-run seeded smoke ────────────────────────────────

describe('intervention policy — seeded headless smoke', () => {
  const SMOKE_SEEDS = Array.from({ length: 50 }, (_, i) => `ai-thread-smoke-${i}`);

  /** Runs one seeded headless run, returning how many interventions it took. */
  function playSeededRun(seed: string): { state: MainStreetState; interventions: number } {
    const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
    // Enable interventions on every shipped storyline card (the content the
    // AI can meet in a real run); the priced option is free so a broke seat
    // can always afford it.
    for (const card of getEventTemplates()) {
      if (!card.storylineId) continue;
      registerStorylineOptions(card.id, [defuseOption(0)]);
    }
    // A live thread from turn 1, so the mechanic is exercised by the run.
    state.storylineThreads = [liveThread(state)];
    // Broke start: no market purchase is affordable, so the intervention is
    // the only value-positive action on the first turn.
    state.resourceBank.coins = 0;
    state.resourceBank.reputation = 100;
    syncResourceBankToLedger(state);

    const ai = new MainStreetAiPlayer(GreedyStrategy);
    let interventions = 0;
    const turnBound = 20;
    for (let turn = 0; turn < turnBound && state.gameResult === 'playing'; turn += 1) {
      executeWeekStart(state);
      expectConsistentThreads(state);
      let action = ai.chooseAction(state);
      // Bound the per-turn action loop: a non-terminating AI would otherwise
      // hang the smoke test instead of reporting a failure.
      for (let guard = 0; action.type !== 'end-turn' && guard < 40; guard += 1) {
        if (action.type === 'intervene-thread') interventions += 1;
        executeAction(state, action);
        expectConsistentThreads(state);
        if (state.gameResult !== 'playing') break;
        action = ai.chooseAction(state);
      }
      if (state.gameResult !== 'playing') break;
      endTurnHeadless(state);
      if (state.pendingLoanOffer) resolvePendingLoanOffer(state);
      if (state.pendingEventChoice && !state.pendingEventChoice.resolved) {
        resolveAiEventChoice(state);
      }
    }
    expectConsistentThreads(state);
    return { state, interventions };
  }

  it('AC2: 50 seeded headless runs with interventions enabled complete without throwing', () => {
    let totalInterventions = 0;
    for (const seed of SMOKE_SEEDS) {
      const { state, interventions } = playSeededRun(seed);
      totalInterventions += interventions;
      // No pending decision is left open at the end of a headless run.
      expect(state.pendingEventChoice).toBeNull();
    }
    // The smoke actually exercised the mechanic (not a vacuous pass).
    expect(totalInterventions).toBeGreaterThanOrEqual(SMOKE_SEEDS.length);
  }, 120_000);
});
