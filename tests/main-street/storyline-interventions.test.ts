/**
 * Main Street: priced, state-aware storyline interventions
 * (MS-0MWZ7C6RJ0013M43)
 *
 * Unit coverage for the priced intervention slice:
 *
 * - **AC1** — an intervention consumes exactly one action and the chosen
 *   option's declared `cost`; an unaffordable cost is refused (thrown) with no
 *   partial state left behind.
 * - **AC2** — `extraEffect` is applied on resolution independently of
 *   `effectPolicy` and is reflected in the same ledger path.
 * - **AC3** — `conditionalSuccessors` selects the branch from live run state,
 *   first match, consuming no RNG; every branch including the fallback is
 *   covered.
 * - **AC4** — unaffordable options are absent from the presented list, matching
 *   the drawn-choice cost filter.
 * - **AC5** — undo/redo restores the action budget, coins, reputation and thread
 *   state exactly.
 * - **AC6** — shipped arcs use no unlisted runtime callback (the documented
 *   allowlist guard).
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
  executeAction,
  type PlayerAction,
} from '../../src/MainStreetEngine';
import {
  getEventTemplates,
  loadTemplatesFromCsv,
  resetTemplatesToDefault,
} from '../../src/MainStreetCards';
import { UndoRedoManager } from '@core-engine/UndoRedoManager';
import {
  applyThreadIntervention,
  findUnlistedInterventionCallbacks,
  getThreadInterventionOptions,
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import { interveneThreadCommand } from '../../src/MainStreetCommands';
import {
  STORYLINE_STAGE_WARNING,
  openStorylineThread,
} from '../../src/MainStreetStorylineThreads';
import type { StorylineOption } from '../../src/MainStreetCardsTypes';

// ── Synthetic arc content ───────────────────────────────────

/**
 * A three-card synthetic arc (`storyline-int`):
 * `evt-int-open` (opening) → `evt-int-beat` (first escalated beat) →
 * `evt-int-next` (terminal escalation). Only the opening card declares a CSV
 * successor, so `collectStorylineArcs` picks it as the opening and the two
 * escalated cards are the warning/crisis beats.
 */
const SYNTHETIC_CSV = [
  'family,id,name,cost,tier,trigger,effect,target,coinDelta,reputationDelta,duration,effectType,multiplier,options,storylineId,storylineTitle',
  'event,evt-int-open,Arc Opening,0,1,Incident,Nothing,All,0,0,,,,Open|evt-int-beat,storyline-int,Intervention Arc',
  'event,evt-int-beat,Arc Beat,0,1,Incident,Lose 40 coins,All,-40,0,,,,,storyline-int,Intervention Arc',
  'event,evt-int-next,Arc Escalation,0,1,Incident,Nothing,All,0,0,,,,,storyline-int,Intervention Arc',
].join('\n');

const THREAD_ID = 'storyline-int';

/** A priced, terminal intervention used by most cases. */
function bribeOption(extra: Partial<StorylineOption> = {}): StorylineOption {
  return {
    label: 'Bribe',
    effectPolicy: 'skip',
    cost: { coins: 100 },
    ...extra,
  };
}

function makeState(seed = 'interventions-suite'): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
  loadTemplatesFromCsv(SYNTHETIC_CSV);
  state.phase = 'MarketPhase';
  state.resourceBank.coins = 1000;
  state.resourceBank.reputation = 100;
  state.actionsRemaining = 4;
  state.bankedActions = 0;
  syncResourceBankToLedger(state);
  state.storylineThreads = [openStorylineThread(THREAD_ID, state.week)];
  return state;
}

function threadOf(state: MainStreetState) {
  const thread = (state.storylineThreads ?? []).find((t) => t.id === THREAD_ID);
  if (!thread) throw new Error('expected the synthetic thread');
  return thread;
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

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC4: presented list is cost-filtered ────────────────────

describe('presented intervention list — affordability filter', () => {
  it('omits an unaffordable option and keeps the affordable one', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      bribeOption(),
      { label: 'Appeal', effectPolicy: 'skip', cost: { coins: 5000 } },
    ]);
    state.resourceBank.coins = 200;
    syncResourceBankToLedger(state);

    const labels = getThreadInterventionOptions(state, THREAD_ID).map((o) => o.label);
    expect(labels).toEqual(['Bribe']);
  });

  it('returns an empty list for an unknown or settled thread', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [bribeOption()]);
    expect(getThreadInterventionOptions(state, 'storyline-missing')).toEqual([]);

    state.storylineThreads = [{ ...threadOf(state), status: 'resolved' }];
    expect(getThreadInterventionOptions(state, THREAD_ID)).toEqual([]);
  });

  it('omits an option whose condition callback returns false', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      bribeOption({ condition: () => false }),
      { label: 'Hold', effectPolicy: 'skip' },
    ]);
    expect(getThreadInterventionOptions(state, THREAD_ID).map((o) => o.label)).toEqual([
      'Hold',
    ]);
  });
});

// ── AC1 + AC2: one action, the declared cost, the extra effect ──

describe('intervention resolution — action, cost and extra effect', () => {
  it('consumes exactly one action and the declared cost, and applies extraEffect', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      bribeOption({ extraEffect: { reputation: 10 } }),
    ]);

    executeAction(state, {
      type: 'intervene-thread',
      threadId: THREAD_ID,
      optionLabel: 'Bribe',
    });

    expect(state.actionsRemaining).toBe(3);
    expect(state.resourceBank.coins).toBe(900);
    // extraEffect applies even though effectPolicy is 'skip' (AC2 independence).
    expect(state.resourceBank.reputation).toBe(110);
    // Reflected in the same ledger path as every other delta.
    expect(state.ledger.get('reputation')).toBe(110);
    expect(state.ledger.get('coins')).toBe(900);
    expect(threadOf(state).status).toBe('resolved');
    expect(threadOf(state).outcome).toBe('Bribe');
  });

  it('applies the card effect when effectPolicy is apply, plus cost and extra effect', () => {
    const state = makeState();
    // The synthetic beat card carries a -40 coin intrinsic effect.
    registerStorylineOptions('evt-int-beat', [
      { label: 'Pay', effectPolicy: 'apply', cost: { coins: 100 } },
    ]);

    executeAction(state, {
      type: 'intervene-thread',
      threadId: THREAD_ID,
      optionLabel: 'Pay',
    });

    // 1000 - 40 (effect) - 100 (cost) = 860.
    expect(state.resourceBank.coins).toBe(860);
  });

  it('refuses an unaffordable cost with no partial state left behind (AC1)', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [bribeOption()]);
    // Presented while affordable, then the player spends the coins elsewhere.
    expect(getThreadInterventionOptions(state, THREAD_ID)).toHaveLength(1);
    state.resourceBank.coins = 50;
    syncResourceBankToLedger(state);
    state.actionsRemaining = 4;
    const threadBefore = { ...threadOf(state) };

    expect(() =>
      executeAction(state, {
        type: 'intervene-thread',
        threadId: THREAD_ID,
        optionLabel: 'Bribe',
      }),
    ).toThrow(/Cannot afford/);

    expect(state.actionsRemaining).toBe(4);
    expect(state.resourceBank.coins).toBe(50);
    expect(state.resourceBank.reputation).toBe(100);
    expect(threadOf(state)).toEqual(threadBefore);
  });

  it('throws for an unknown option label and for a non-live thread', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [bribeOption()]);
    expect(() => applyThreadIntervention(state, THREAD_ID, 'Nope')).toThrow(/No intervention option/);
    state.storylineThreads = [{ ...threadOf(state), status: 'burned_out' }];
    expect(() => applyThreadIntervention(state, THREAD_ID, 'Bribe')).toThrow(/No live storyline/);
  });
});

// ── AC3: conditional successor branches, no RNG ────────────

describe('intervention branch selection — conditionalSuccessors', () => {
  function branchOption(rules: StorylineOption['conditionalSuccessors'], fallback?: string): StorylineOption {
    return {
      label: 'Steer',
      effectPolicy: 'skip',
      conditionalSuccessors: rules,
      ...(fallback !== undefined ? { successorId: fallback } : {}),
    };
  }

  it('takes the first matching rule (high coins → defuse), no RNG', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      branchOption([
        { when: { field: 'coins', op: '>=', value: 500 }, successorId: null },
        { when: { field: 'coins', op: '>=', value: 100 }, successorId: 'evt-int-next' },
      ]),
    ]);
    state.resourceBank.coins = 1000;
    syncResourceBankToLedger(state);
    const rng = countRng(state);

    const result = applyThreadIntervention(state, THREAD_ID, 'Steer');

    expect(result.outcome).toBe('resolved');
    expect(result.successorId).toBeNull();
    expect(threadOf(state).status).toBe('resolved');
    expect(rng()).toBe(0);
  });

  it('takes the second matching rule (mid coins → advance one fuse step)', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      branchOption([
        { when: { field: 'coins', op: '>=', value: 500 }, successorId: null },
        { when: { field: 'coins', op: '>=', value: 100 }, successorId: 'evt-int-next' },
      ]),
    ]);
    state.resourceBank.coins = 200;
    syncResourceBankToLedger(state);
    const before = threadOf(state);

    const result = applyThreadIntervention(state, THREAD_ID, 'Steer');

    expect(result.outcome).toBe('advanced');
    expect(result.successorId).toBe('evt-int-next');
    // Advance = exactly one deterministic fuse step; the arc stays live.
    expect(threadOf(state).status).toBe(before.status);
    expect(threadOf(state).weeksElapsed).toBe(before.weeksElapsed + 1);
    expect(threadOf(state).stage).toBe(STORYLINE_STAGE_WARNING);
  });

  it('falls back to the single successorId when no rule matches (no RNG)', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      branchOption(
        [{ when: { field: 'coins', op: '>=', value: 100000 }, successorId: null }],
        'evt-int-next',
      ),
    ]);
    state.resourceBank.coins = 500;
    syncResourceBankToLedger(state);
    const rng = countRng(state);

    const result = applyThreadIntervention(state, THREAD_ID, 'Steer');

    expect(result.outcome).toBe('advanced');
    expect(result.successorId).toBe('evt-int-next');
    expect(rng()).toBe(0);
  });

  it('resolves on the declared null fallback when no rule matches', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      { label: 'Wait', effectPolicy: 'skip' },
    ]);
    state.resourceBank.coins = 500;
    syncResourceBankToLedger(state);
    const rng = countRng(state);

    const result = applyThreadIntervention(state, THREAD_ID, 'Wait');

    expect(result.outcome).toBe('resolved');
    expect(result.successorId).toBeNull();
    expect(rng()).toBe(0);
  });

  it('reads reputation conditions as well as coins', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      {
        label: 'Lobby',
        effectPolicy: 'skip',
        conditionalSuccessors: [
          { when: { field: 'reputation', op: '<', value: 50 }, successorId: null },
        ],
        successorId: 'evt-int-next',
      },
    ]);
    state.resourceBank.reputation = 10;
    syncResourceBankToLedger(state);

    expect(applyThreadIntervention(state, THREAD_ID, 'Lobby').outcome).toBe('resolved');
  });
});

// ── AC5: undo/redo restores action budget, resources and thread ──

describe('intervention command — undo/redo', () => {
  it('undo restores the action, coins, reputation and thread; redo re-applies', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [
      bribeOption({ extraEffect: { reputation: 10 } }),
    ]);
    const undo = new UndoRedoManager();
    const threadBefore = { ...threadOf(state) };

    const cmd = interveneThreadCommand(state, THREAD_ID, 'Bribe');
    undo.execute(cmd);

    expect(state.actionsRemaining).toBe(3);
    expect(state.resourceBank.coins).toBe(900);
    expect(state.resourceBank.reputation).toBe(110);
    expect(threadOf(state).status).toBe('resolved');

    undo.undo();
    expect(state.actionsRemaining).toBe(4);
    expect(state.resourceBank.coins).toBe(1000);
    expect(state.resourceBank.reputation).toBe(100);
    expect(threadOf(state)).toEqual(threadBefore);

    undo.redo();
    expect(state.actionsRemaining).toBe(3);
    expect(state.resourceBank.coins).toBe(900);
    expect(state.resourceBank.reputation).toBe(110);
    expect(threadOf(state).status).toBe('resolved');
    expect(threadOf(state).outcome).toBe('Bribe');
  });
});

// ── AC6: callback allowlist over every shipped arc ─────────

describe('intervention callback allowlist', () => {
  it('every shipped arc intervention option is declarative (no callbacks)', () => {
    resetTemplatesToDefault();
    resetStorylineRegistry();
    expect(findUnlistedInterventionCallbacks(getEventTemplates())).toEqual([]);
  });

  it('reports an unlisted callback so the guard can fail', () => {
    resetTemplatesToDefault();
    resetStorylineRegistry();
    registerStorylineOptions('evt-tax', [
      {
        label: 'Audit trail',
        effectPolicy: 'apply',
        condition: () => true,
      },
    ]);
    const unlisted = findUnlistedInterventionCallbacks(getEventTemplates());
    expect(unlisted).toContainEqual({
      arcId: 'storyline-tax',
      cardId: 'evt-tax',
      optionLabel: 'Audit trail',
      hook: 'condition',
    });
  });
});

// ── Action dispatch guards ─────────────────────────────────

describe('intervention action guards', () => {
  it('throws outside the MarketPhase', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [bribeOption()]);
    state.phase = 'WeekStart';
    const action: PlayerAction = {
      type: 'intervene-thread',
      threadId: THREAD_ID,
      optionLabel: 'Bribe',
    };
    expect(() => executeAction(state, action)).toThrow(/MarketPhase/);
  });

  it('throws when no actions remain', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [bribeOption()]);
    state.actionsRemaining = 0;
    state.bankedActions = 0;
    const action: PlayerAction = {
      type: 'intervene-thread',
      threadId: THREAD_ID,
      optionLabel: 'Bribe',
    };
    expect(() => executeAction(state, action)).toThrow(/No actions remaining/);
  });
});
