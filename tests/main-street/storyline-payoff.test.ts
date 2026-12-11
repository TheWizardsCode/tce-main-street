/**
 * Main Street: run perk and burnout debuff (MS-0MWZ7C7WH00578YD)
 *
 * Unit and engine coverage for the payoff slice:
 *
 * - **AC1** — a clean resolution grants exactly one run perk, applied from the
 *   following week and visible in the turn summary; resolving twice cannot
 *   stack the same perk.
 * - **AC2** — a fuse expiry without resolution applies exactly one lasting
 *   debuff for the remainder of the run, recorded in the journal with the arc
 *   name and ending.
 * - **AC3** — the loss surface is unchanged with a burnout debuff active:
 *   `coins < 0` or `reputation <= 0` after turn 1, and nothing else.
 * - **AC4** — `finalScore = coins + reputation + 10 · challenges` is unchanged
 *   with perks/debuffs active (their effect is felt through income and
 *   reputation, never a new score term).
 * - **AC5** — perks/debuffs survive save/load and undo/redo; a pre-change save
 *   loads with none active.
 * - **AC6** — payoff shapes are declarative data with a unit test per shape.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  deserializeMainStreetState,
  serializeMainStreetState,
  setupMainStreetGame,
  syncResourceBankToLedger,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  checkEndConditions,
  computeScore,
  executeAction,
  resolveIncident,
} from '../../src/MainStreetEngine';
import {
  loadTemplatesFromCsv,
  resetTemplatesToDefault,
  type BusinessCard,
} from '../../src/MainStreetCards';
import {
  applyThreadIntervention,
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import {
  applyStorylinePayoff,
  getThreadInterventionOptions,
} from '../../src/MainStreetStoryline';
import {
  STORYLINE_DEBUFF_INCOME_MULTIPLIER,
  STORYLINE_DEBUFF_REPUTATION_PER_WEEK,
  STORYLINE_DEFAULT_PAYOFF_PROFILE,
  STORYLINE_PERK_FREE_INTERVENTION_GRANTS,
  STORYLINE_PERK_INCOME_MULTIPLIER,
  STORYLINE_PERK_REPUTATION_PER_WEEK,
  STORYLINE_PAYOFF_PROFILES,
  STORYLINE_STAGE_CRISIS,
  consumeFreeIntervention,
  describeRunPayoffShape,
  grantRunPayoff,
  hasFreeIntervention,
  openStorylineThread,
  runPayoffIncomeModifiers,
  runPayoffReputationPerWeek,
  storylinePayoffJournalLine,
  storylinePayoffProfile,
} from '../../src/MainStreetStorylineThreads';
import { buildJournal } from '../../src/MainStreetStorylineJournal';
import { interveneThreadCommand } from '../../src/MainStreetCommands';
import { UndoRedoManager } from '@core-engine/UndoRedoManager';
import { applyIncome } from '../../src/MainStreetAdjacency';
import {
  buildSummaryTabModel,
  type SummaryTabModel,
} from '../../src/scenes/MainStreetTurnSummary';
import type { TurnLedger } from '../../src/MainStreetEngineTypes';
import type { RunPayoffRecord, StorylineThread } from '../../src/MainStreetStateTypes';

// ── Synthetic arc content ───────────────────────────────────

/**
 * A two-card arc (`storyline-int`) with a declared opening and one escalated
 * beat. Interventions are registered programmatically on the beat card.
 */
const SYNTHETIC_CSV = [
  'family,id,name,cost,tier,trigger,effect,target,coinDelta,reputationDelta,duration,effectType,multiplier,options,storylineId,storylineTitle',
  'event,evt-int-open,Arc Opening,0,1,Incident,Nothing,All,0,0,,,,Open|evt-int-beat,storyline-int,Intervention Arc',
  'event,evt-int-beat,Arc Beat,0,1,Incident,Nothing,All,0,0,,,,,storyline-int,Intervention Arc',
].join('\n');

const THREAD_ID = 'storyline-int';
const ARC_TITLE = 'Intervention Arc';

function makeState(seed = 'storyline-payoff'): MainStreetState {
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

function threadOf(state: MainStreetState): StorylineThread {
  const thread = (state.storylineThreads ?? []).find((t) => t.id === THREAD_ID);
  if (!thread) throw new Error('expected the synthetic thread');
  return thread;
}

function dueThread(arcId: string): StorylineThread {
  const thread = openStorylineThread(arcId, 1);
  return { ...thread, weeksElapsed: thread.fuseLength, stage: STORYLINE_STAGE_CRISIS, status: 'beat_due' };
}

function incomeShape(record: RunPayoffRecord) {
  const shape = record.shape;
  if (shape.type !== 'income-multiplier') throw new Error(`expected income shape, got ${shape.type}`);
  return shape;
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC6: declarative shapes, one unit test per shape ────────

describe('declarative payoff shapes', () => {
  it('income-multiplier: describes and scopes a street/row modifier', () => {
    const street = { type: 'income-multiplier', row: null, multiplier: 1.1 } as const;
    const rowOne = { type: 'income-multiplier', row: 1, multiplier: 0.9 } as const;

    expect(describeRunPayoffShape(street)).toBe('+10% street income for the rest of the run');
    expect(describeRunPayoffShape(rowOne)).toBe('-10% row 2 income for the rest of the run');

    const record = grantRunPayoff([], {
      arcId: 'storyline-int',
      arcTitle: ARC_TITLE,
      kind: 'perk',
      shape: street,
      week: 4,
      turn: 4,
    })!;
    expect(runPayoffIncomeModifiers(record, 0, 5)).toEqual([
      { id: `${THREAD_ID}:perk`, label: `${ARC_TITLE} (perk)`, multiplier: 1.1 },
    ]);
    // A row-scoped modifier only hits its own row.
    const rowRecord = grantRunPayoff([], {
      arcId: 'storyline-int',
      arcTitle: ARC_TITLE,
      kind: 'perk',
      shape: rowOne,
      week: 4,
      turn: 4,
    })!;
    expect(runPayoffIncomeModifiers(rowRecord, 0, 5, { cols: 2, rows: 2 })).toEqual([]);
    expect(runPayoffIncomeModifiers(rowRecord, 2, 5, { cols: 2, rows: 2 })).toHaveLength(1);
  });

  it('reputation-per-week: sums only active reputation shapes', () => {
    const record = grantRunPayoff([], {
      arcId: 'storyline-int',
      arcTitle: ARC_TITLE,
      kind: 'debuff',
      shape: { type: 'reputation-per-week', amount: -5 },
      week: 4,
      turn: 4,
    })!;
    expect(describeRunPayoffShape(record[0]!.shape)).toBe(
      '-5 reputation each week for the rest of the run',
    );
    // Never before the following turn.
    expect(runPayoffReputationPerWeek(record, 4)).toBe(0);
    expect(runPayoffReputationPerWeek(record, 5)).toBe(-5);
  });

  it('free-intervention: grants, reports availability and is spendable once', () => {
    const payoffs = grantRunPayoff([], {
      arcId: 'storyline-int',
      arcTitle: ARC_TITLE,
      kind: 'perk',
      shape: { type: 'free-intervention', grants: 1 },
      week: 4,
      turn: 4,
    })!;
    expect(describeRunPayoffShape(payoffs[0]!.shape)).toBe(
      '1 free intervention (no action spent)',
    );
    expect(hasFreeIntervention(payoffs, 4)).toBe(false); // not yet effective
    expect(hasFreeIntervention(payoffs, 5)).toBe(true);
    const spent = consumeFreeIntervention(payoffs, 5);
    expect(spent[0]!.usesRemaining).toBe(0);
    expect(hasFreeIntervention(spent, 5)).toBe(false);
    // The source list is never mutated.
    expect(payoffs[0]!.usesRemaining).toBe(1);
  });

  it('ships a declarative profile per shipped arc, with a default fallback', () => {
    for (const arcId of Object.keys(STORYLINE_PAYOFF_PROFILES)) {
      expect(storylinePayoffProfile(arcId)).toBe(STORYLINE_PAYOFF_PROFILES[arcId]);
    }
    expect(storylinePayoffProfile('storyline-unknown')).toBe(STORYLINE_DEFAULT_PAYOFF_PROFILE);
    expect(storylinePayoffProfile('storyline-tax').perk).toEqual({
      type: 'income-multiplier',
      row: null,
      multiplier: STORYLINE_PERK_INCOME_MULTIPLIER,
    });
    expect(storylinePayoffProfile('storyline-tax').debuff).toEqual({
      type: 'income-multiplier',
      row: null,
      multiplier: STORYLINE_DEBUFF_INCOME_MULTIPLIER,
    });
    expect(storylinePayoffProfile('storyline-health').perk).toEqual({
      type: 'reputation-per-week',
      amount: STORYLINE_PERK_REPUTATION_PER_WEEK,
    });
    expect(storylinePayoffProfile('storyline-economy').perk).toEqual({
      type: 'free-intervention',
      grants: STORYLINE_PERK_FREE_INTERVENTION_GRANTS,
    });
  });
});

// ── AC1: one perk on clean resolution, from next week ──────

describe('clean resolution grants exactly one run perk', () => {
  it('grants one perk, effective from the following turn, journalled', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    const grantedTurn = state.turn;

    executeAction(state, { type: 'intervene-thread', threadId: THREAD_ID, optionLabel: 'Bribe' });

    const payoffs = state.runPayoffs ?? [];
    expect(payoffs).toHaveLength(1);
    expect(payoffs[0]).toMatchObject({
      id: `${THREAD_ID}:perk`,
      arcId: THREAD_ID,
      arcTitle: ARC_TITLE,
      kind: 'perk',
      appliedTurn: grantedTurn,
      effectiveFromTurn: grantedTurn + 1,
    });
    // Default declarative profile for an arc without an explicit entry.
    expect(incomeShape(payoffs[0]!).multiplier).toBe(STORYLINE_PERK_INCOME_MULTIPLIER);

    const journal = buildJournal(state);
    expect(journal[0]!.storyline).toBe(ARC_TITLE);
    expect(journal[0]!.outcomeFull).toContain('Bribe');
    expect(journal[0]!.outcomeFull).toContain('Run perk');
  });

  it('does not take effect on the turn it was granted', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    state.streetGrid[0] = {
      family: 'business',
      id: 'payoff-cafe',
      name: 'Cafe',
      cost: 1,
      baseIncome: 10,
      currentIncome: 10,
      synergyTypes: [],
      level: 0,
    } as unknown as BusinessCard;

    executeAction(state, { type: 'intervene-thread', threadId: THREAD_ID, optionLabel: 'Bribe' });
    const sameTurn = applyIncome(state, { apply: false }).coinDelta ?? 0;

    state.turn += 1;
    const nextTurn = applyIncome(state, { apply: false }).coinDelta ?? 0;

    expect(sameTurn).toBe(10);
    expect(nextTurn).toBeGreaterThan(sameTurn);
  });

  it('cannot stack the same perk by resolving the same arc twice', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);

    applyThreadIntervention(state, THREAD_ID, 'Bribe');
    // Force the thread live again to simulate a second resolution attempt.
    state.storylineThreads = [{ ...threadOf(state), status: 'open', outcome: undefined }];
    applyThreadIntervention(state, THREAD_ID, 'Bribe');

    expect(state.runPayoffs ?? []).toHaveLength(1);
  });

  it('is visible in the turn summary model', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    executeAction(state, { type: 'intervene-thread', threadId: THREAD_ID, optionLabel: 'Bribe' });

    const ledger: TurnLedger = {
      incomeByPhase: { base: 0, synergy: 0, reputation: 0, events: 0 },
      ongoingCosts: { staff: 0, community: 0, business: 0 },
      incidentCoinChange: 0,
      incidentRepChange: 0,
      oneOffDeltas: { coins: 0, reputation: 0 },
      netCoinChange: 0,
      netRepChange: 0,
      netScoreChange: 0,
      businessesOwned: { '0': 0 },
    };
    const model = buildSummaryTabModel(state, { turnLedger: ledger, incident: null }) as SummaryTabModel;

    expect(model.storylinePayoffs).toEqual([
      {
        id: `${THREAD_ID}:perk`,
        label: ARC_TITLE,
        kind: 'perk',
        description: describeRunPayoffShape(storylinePayoffProfile(THREAD_ID).perk),
      },
    ]);
  });

  it('a free-intervention perk pays for the next intervention instead of an action', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    const actionsBefore = state.actionsRemaining;
    state.runPayoffs = grantRunPayoff([], {
      arcId: 'storyline-economy',
      arcTitle: 'Economic Downturn',
      kind: 'perk',
      shape: { type: 'free-intervention', grants: 1 },
      week: state.week,
      turn: state.turn - 1,
    })!;

    executeAction(state, { type: 'intervene-thread', threadId: THREAD_ID, optionLabel: 'Bribe' });

    expect(state.actionsRemaining).toBe(actionsBefore);
    const grant = (state.runPayoffs ?? []).find((r) => r.shape.type === 'free-intervention');
    expect(grant?.usesRemaining).toBe(0);
  });
});

// ── AC2: one lasting debuff on fuse expiry, journalled ─────

describe('burnout applies exactly one lasting debuff', () => {
  it('applies one debuff on fuse expiry and journals the arc and ending', () => {
    const state = setupMainStreetGame({ seed: 'payoff-burnout', difficulty: 'Medium' });
    state.phase = 'MarketPhase';
    state.resourceBank.coins = 1000;
    state.resourceBank.reputation = 500;
    syncResourceBankToLedger(state);
    state.incidentDeck = [];
    state.storylineThreads = [dueThread('storyline-tax')];

    const beat = resolveIncident(state);

    // The crisis beat pauses for its choice; the burnout payoff already landed.
    expect(beat).toBeNull();
    expect(state.pendingEventChoice).not.toBeNull();
    const payoffs = state.runPayoffs ?? [];
    expect(payoffs).toHaveLength(1);
    expect(payoffs[0]).toMatchObject({
      arcId: 'storyline-tax',
      arcTitle: 'Tax Troubles',
      kind: 'debuff',
      effectiveFromTurn: state.turn + 1,
    });
    expect(incomeShape(payoffs[0]!).multiplier).toBe(STORYLINE_DEBUFF_INCOME_MULTIPLIER);
    expect(state.storylineThreads[0]!.status).toBe('burned_out');

    const journal = buildJournal(state);
    const payoffRow = journal.find((row) => row.storyline === 'Tax Troubles');
    expect(payoffRow).toBeDefined();
    expect(payoffRow!.outcomeFull).toContain('Run scar');
    expect(payoffRow!.outcomeFull).toMatch(/Inquiry Commission/);
  });

  it('a reputation-drain debuff applies once per week for the rest of the run', () => {
    const state = makeState();
    applyStorylinePayoff(state, THREAD_ID, 'debuff', 'Civic Crisis');
    const record = (state.runPayoffs ?? [])[0]!;
    expect(record.shape).toEqual({
      type: 'reputation-per-week',
      amount: STORYLINE_DEBUFF_REPUTATION_PER_WEEK,
    });
    // Effective only from the following turn.
    expect(runPayoffReputationPerWeek(state.runPayoffs ?? [], state.turn)).toBe(0);
    expect(runPayoffReputationPerWeek(state.runPayoffs ?? [], state.turn + 1)).toBe(
      STORYLINE_DEBUFF_REPUTATION_PER_WEEK,
    );
  });
});

// ── AC3: loss surface unchanged ─────────────────────────────

describe('loss surface is unchanged with a burnout debuff active', () => {
  function stateWithDebuff(): MainStreetState {
    const state = setupMainStreetGame({ seed: 'payoff-loss-surface', difficulty: 'Medium' });
    state.turn = 5;
    state.resourceBank.coins = 100;
    state.resourceBank.reputation = 100;
    state.gameResult = 'playing';
    state.endReason = null;
    syncResourceBankToLedger(state);
    state.runPayoffs = grantRunPayoff([], {
      arcId: 'storyline-tax',
      arcTitle: 'Tax Troubles',
      kind: 'debuff',
      shape: { type: 'income-multiplier', row: null, multiplier: STORYLINE_DEBUFF_INCOME_MULTIPLIER },
      week: 4,
      turn: 4,
    })!;
    return state;
  }

  it('does not end a run merely because a debuff is active', () => {
    const state = stateWithDebuff();
    expect(checkEndConditions(state)).toBe(false);
    expect(state.gameResult).toBe('playing');
    expect(state.endReason).toBeNull();
  });

  it('still ends on coins < 0 (bankruptcy)', () => {
    const state = stateWithDebuff();
    state.resourceBank.coins = -1;
    syncResourceBankToLedger(state);
    expect(checkEndConditions(state)).toBe(true);
    expect(state.endReason).toBe('bankruptcy');
  });

  it('still ends on reputation <= 0 after turn 1 (reputation collapse)', () => {
    const state = stateWithDebuff();
    state.resourceBank.reputation = 0;
    syncResourceBankToLedger(state);
    expect(checkEndConditions(state)).toBe(true);
    expect(state.endReason).toBe('reputation_collapse');
  });
});

// ── AC4: finalScore formula unchanged ───────────────────────

describe('finalScore formula is unchanged with payoffs active', () => {
  it('equals coins + reputation + 10 · challenges', () => {
    const state = setupMainStreetGame({ seed: 'payoff-score', difficulty: 'Medium' });
    state.resourceBank.coins = 4321;
    state.resourceBank.reputation = 123;
    state.challengesCompleted = ['challenge-a', 'challenge-b'];
    syncResourceBankToLedger(state);
    state.runPayoffs = [
      ...grantRunPayoff([], {
        arcId: 'storyline-tax',
        arcTitle: 'Tax Troubles',
        kind: 'perk',
        shape: { type: 'income-multiplier', row: null, multiplier: 1.1 },
        week: 4,
        turn: 4,
      })!,
      ...grantRunPayoff([], {
        arcId: 'storyline-health',
        arcTitle: 'Public Health Crisis',
        kind: 'debuff',
        shape: { type: 'reputation-per-week', amount: -5 },
        week: 4,
        turn: 4,
      })!,
    ];

    expect(computeScore(state)).toBe(
      state.resourceBank.coins +
        state.resourceBank.reputation +
        state.challengesCompleted.length * state.config.challengeBonusPoints,
    );
  });
});

// ── AC5: save/load and undo/redo ────────────────────────────

describe('payoffs persist across save/load and undo/redo', () => {
  it('round-trips through save/load', () => {
    const state = makeState();
    applyStorylinePayoff(state, THREAD_ID, 'perk', 'Bribe');
    applyStorylinePayoff(state, THREAD_ID, 'debuff', 'Civic Crisis');

    const restored = deserializeMainStreetState(serializeMainStreetState(state));

    expect(restored.runPayoffs).toEqual(state.runPayoffs);
    // The modifier still applies after the round-trip.
    expect(
      runPayoffIncomeModifiers(restored.runPayoffs ?? [], 0, restored.turn + 1).map(
        (m) => m.multiplier,
      ),
    ).toEqual([STORYLINE_PERK_INCOME_MULTIPLIER]);
  });

  it('loads a pre-payoff save with no active payoffs', () => {
    const state = makeState();
    applyStorylinePayoff(state, THREAD_ID, 'perk', 'Bribe');
    const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
    delete payload.runPayoffs;

    const restored = deserializeMainStreetState(
      payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
    );

    expect(restored.runPayoffs).toEqual([]);
  });

  it('drops malformed payoff records instead of poisoning income arithmetic', () => {
    const state = makeState();
    const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
    payload.runPayoffs = [
      {
        id: 'storyline-int:perk',
        arcId: 'storyline-int',
        arcTitle: ARC_TITLE,
        kind: 'perk',
        shape: { type: 'income-multiplier', row: null, multiplier: 1.1 },
        appliedWeek: 3,
        appliedTurn: 3,
        effectiveFromTurn: 4,
      },
      { id: 'broken', kind: 'perk', shape: { type: 'nope' } },
      null,
    ];

    const restored = deserializeMainStreetState(
      payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
    );

    expect(restored.runPayoffs?.map((r) => r.id)).toEqual(['storyline-int:perk']);
  });

  it('undo removes the granted perk and redo re-applies it', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    const undo = new UndoRedoManager();

    undo.execute(interveneThreadCommand(state, THREAD_ID, 'Bribe'));
    expect(state.runPayoffs ?? []).toHaveLength(1);

    undo.undo();
    expect(state.runPayoffs ?? []).toEqual([]);
    expect(threadOf(state).status).toBe('open');

    undo.redo();
    expect(state.runPayoffs ?? []).toHaveLength(1);
    expect(threadOf(state).status).toBe('resolved');
  });

  it('undo re-spends a consumed free-intervention grant', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    state.runPayoffs = grantRunPayoff([], {
      arcId: 'storyline-economy',
      arcTitle: 'Economic Downturn',
      kind: 'perk',
      shape: { type: 'free-intervention', grants: 1 },
      week: state.week,
      turn: state.turn - 1,
    })!;
    const undo = new UndoRedoManager();

    undo.execute(interveneThreadCommand(state, THREAD_ID, 'Bribe'));
    expect(state.runPayoffs?.[0]?.usesRemaining).toBe(0);

    undo.undo();
    expect(state.runPayoffs?.[0]?.usesRemaining).toBe(1);
    expect(state.actionsRemaining).toBe(4);
  });
});

// ── Journal narration helper ────────────────────────────────

describe('payoff journal narration', () => {
  it('names the arc, the ending and the effect', () => {
    const line = storylinePayoffJournalLine(
      'Tax Troubles',
      'debuff',
      { type: 'income-multiplier', row: null, multiplier: 0.9 },
      'Inquiry Commission',
    );
    expect(line).toBe(
      'Story update — Tax Troubles: Inquiry Commission. Run scar: -10% street income for the rest of the run.',
    );
  });
});

// A small guard that the intervention list still works for the synthetic arc.
describe('intervention options remain the payoff trigger', () => {
  it('lists the registered option before resolution', () => {
    const state = makeState();
    registerStorylineOptions('evt-int-beat', [{ label: 'Bribe', effectPolicy: 'skip' }]);
    expect(getThreadInterventionOptions(state, THREAD_ID).map((o) => o.label)).toEqual(['Bribe']);
  });
});
