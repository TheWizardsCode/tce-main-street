/**
 * Main Street: storyline threads — fuse, opening and beat precedence
 * (MS-0MWZ7C4HQ001STL4).
 *
 * Unit coverage for the pure fuse/stage/beat helpers
 * (`src/MainStreetStorylineThreads.ts`) and their engine wiring:
 *
 * - **AC4** — the fuse advances exactly one step per week tick and consumes no
 *   main-stream RNG (counting wrapper, never sampled values).
 * - **AC1/AC2/AC3** — a due beat supplies the week's incident *before* the
 *   avert rolls and the draw: `state.incidentDeck` is deep-equal after the
 *   turn, 100% avert staff cannot suppress it, and the beat's choice produces
 *   the standard pending-choice shape.
 * - **AC5** — opening stays draw-determined: the thread records the week its
 *   arc's card was drawn; the same draw always opens the same week.
 * - **AC6** — thread state survives save/load and undo; a pre-thread payload
 *   loads with no live threads and unchanged behaviour.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  setupMainStreetGame,
  serializeMainStreetState,
  deserializeMainStreetState,
  type MainStreetState,
  type StorylineThread,
} from '../../src/MainStreetState';
import {
  resolveIncident,
  endTurnHeadless,
} from '../../src/MainStreetEngine';
import {
  createIncidentBalanceState,
  getBaseTypeId,
  getEventTemplates,
  resetTemplatesToDefault,
  type BusinessCard,
  type EventCard,
  type StaffCard,
} from '../../src/MainStreetCards';
import { resolveEventChoiceCommand } from '../../src/MainStreetCommands';
import { UndoRedoManager } from '@core-engine/UndoRedoManager';
import {
  STORYLINE_FALLBACK_BEAT_ID,
  STORYLINE_FUSE_LENGTH,
  STORYLINE_STAGE_CRISIS,
  STORYLINE_STAGE_WARNING,
  advanceStorylineThread,
  advanceStorylineThreads,
  burnedOutStorylineThread,
  isStorylineBeatDue,
  openStorylineThread,
  storylineBeatCardFor,
  storylineThreadStage,
  storylineWeeksRemaining,
} from '../../src/MainStreetStorylineThreads';

// ── Fixtures ────────────────────────────────────────────────

/** A year-round, non-choice incident so the ordinary draw path stays RNG-free. */
function makeNoiseComplaint(): EventCard {
  return {
    family: 'event',
    id: 'noise-1',
    name: 'Noise Complaint',
    trigger: 'Incident',
    cost: 0,
    effect: '-1 coin, -1 rep',
    coinDelta: -1,
    reputationDelta: -1,
    target: 'All',
  };
}

/** A thread whose fuse has already run out (the beat is due). */
function dueThread(arcId = 'storyline-ms-test'): StorylineThread {
  return {
    id: arcId,
    stage: STORYLINE_STAGE_CRISIS,
    openedWeek: 20,
    fuseLength: 3,
    weeksElapsed: 3,
    status: 'beat_due',
  };
}

/** A controlled incident-phase state with a deterministic one-card deck. */
function controlledState(seed: string): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
  state.phase = 'MarketPhase';
  state.incidentDeck = [makeNoiseComplaint()];
  state.incidentBalance = createIncidentBalanceState();
  state.resourceBank.coins = 1000;
  state.resourceBank.reputation = 1000;
  return state;
}

/** Wraps `state.rng` with a call counter, keeping `state.rngCalls` in sync. */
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

function riskManager(): StaffCard {
  return {
    family: 'staff',
    id: 'risk-manager-1',
    name: 'Risk Manager',
    cost: 5,
    ongoingCost: 0,
    handSlotsAdded: 0,
    description: 'A risk manager',
    specializationSkillIds: ['skill-risk-manager'],
  };
}

function safetyInspector(employedAtSlot: number): StaffCard {
  return {
    family: 'staff',
    id: `safety-inspector-${employedAtSlot}`,
    name: 'Health & Safety Inspector',
    cost: 5,
    ongoingCost: 0,
    handSlotsAdded: 0,
    description: 'A safety inspector',
    employedAtSlot,
    incidentEffect: { kind: 'frequency', amount: 1, target: 'own' },
  };
}

function placedBusiness(): BusinessCard {
  return {
    family: 'business',
    id: 'biz-test-cafe',
    name: 'Café',
    cost: 5,
    baseIncome: 2,
    synergyTypes: ['Food'],
    maxLevel: 1,
    description: 'A synthetic café',
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    ongoingCost: 0,
  };
}

afterEach(() => {
  resetTemplatesToDefault();
});

// ── Pure fuse helpers ───────────────────────────────────────

describe('thread fuse arithmetic', () => {
  it('opens with the documented fuse length, week and warning stage', () => {
    const thread = openStorylineThread('storyline-tax', 7);
    expect(thread.fuseLength).toBe(STORYLINE_FUSE_LENGTH);
    expect(thread.openedWeek).toBe(7);
    expect(thread.weeksElapsed).toBe(0);
    expect(thread.status).toBe('open');
    expect(thread.stage).toBe(STORYLINE_STAGE_WARNING);
  });

  it('derives the stage from fuse position: warning, then crisis from the final week', () => {
    expect(storylineThreadStage(0, 3)).toBe(STORYLINE_STAGE_WARNING);
    expect(storylineThreadStage(1, 3)).toBe(STORYLINE_STAGE_WARNING);
    expect(storylineThreadStage(2, 3)).toBe(STORYLINE_STAGE_CRISIS);
    expect(storylineThreadStage(3, 3)).toBe(STORYLINE_STAGE_CRISIS);
    // A one-week fuse is crisis immediately.
    expect(storylineThreadStage(0, 1)).toBe(STORYLINE_STAGE_CRISIS);
  });

  it('advances exactly one step per tick and goes due at the fuse', () => {
    let thread = openStorylineThread('storyline-tax', 7, 3);
    thread = advanceStorylineThread(thread);
    expect(thread.weeksElapsed).toBe(1);
    expect(thread.status).toBe('open');
    thread = advanceStorylineThread(thread);
    expect(thread.weeksElapsed).toBe(2);
    expect(thread.stage).toBe(STORYLINE_STAGE_CRISIS);
    expect(thread.status).toBe('open');
    thread = advanceStorylineThread(thread);
    expect(thread.weeksElapsed).toBe(3);
    expect(thread.status).toBe('beat_due');
    expect(isStorylineBeatDue(thread)).toBe(true);
  });

  it('never advances a terminal thread', () => {
    const burned = burnedOutStorylineThread(openStorylineThread('storyline-tax', 7), 'Fuse');
    expect(advanceStorylineThread(burned)).toBe(burned);
    const resolved = { ...openStorylineThread('storyline-tax', 7), status: 'resolved' as const };
    expect(advanceStorylineThread(resolved)).toBe(resolved);
  });

  it('recognises a due beat from the stored status or from the elapsed arithmetic', () => {
    expect(isStorylineBeatDue(dueThread())).toBe(true);
    expect(
      isStorylineBeatDue({ ...openStorylineThread('storyline-tax', 7), weeksElapsed: 3 }),
    ).toBe(true);
    expect(isStorylineBeatDue(openStorylineThread('storyline-tax', 7))).toBe(false);
  });

  it('reports weeks remaining without going negative', () => {
    expect(storylineWeeksRemaining(openStorylineThread('storyline-tax', 7))).toBe(3);
    expect(storylineWeeksRemaining(dueThread())).toBe(0);
    expect(storylineWeeksRemaining({ ...dueThread(), weeksElapsed: 5 })).toBe(0);
  });

  it('advances a list without mutating the input records or array', () => {
    const threads = [openStorylineThread('storyline-tax', 7)];
    const snapshot = structuredClone(threads);
    const advanced = advanceStorylineThreads(threads);
    expect(threads).toEqual(snapshot);
    expect(advanced).not.toBe(threads);
    expect(advanced[0].weeksElapsed).toBe(1);
  });
});

describe('beat card selection', () => {
  it('takes the arc’s terminal escalated card for a crisis beat', () => {
    const beat = storylineBeatCardFor(dueThread('storyline-tax'), getEventTemplates());
    expect(getBaseTypeId(beat.id)).toBe('evt-tax-inquiry');
    expect(beat.storylineId).toBe('storyline-tax');
  });

  it('falls back to a legible generic beat when the arc content is gone', () => {
    const beat = storylineBeatCardFor(dueThread('storyline-missing'), getEventTemplates());
    expect(beat.id).toBe(`${STORYLINE_FALLBACK_BEAT_ID}-storyline-missing`);
    expect(beat.storylineId).toBe('storyline-missing');
    expect(beat.options).toBeTruthy();
    // Bounded stakes: reputation only, no new loss path.
    expect(beat.coinDelta).toBe(0);
    expect(beat.reputationDelta).toBeLessThan(0);
  });
});

// ── AC5: draw-determined opening ───────────────────────────

describe('opening a thread', () => {
  it('opens the drawn arc’s thread at the current week, consuming no main-stream RNG', () => {
    const state = controlledState('thread-open-week');
    state.week = 9;
    const tax = getEventTemplates().find((card) => card.id === 'evt-tax')!;
    state.incidentDeck = [{ ...tax, id: 'evt-tax-0' }];
    const calls = countMainRngCalls(state);

    resolveIncident(state);

    expect(calls()).toBe(0);
    expect(state.storylineThreads).toHaveLength(1);
    const thread = state.storylineThreads[0];
    expect(thread.id).toBe('storyline-tax');
    expect(thread.openedWeek).toBe(9);
    expect(thread.status).toBe('open');
  });

  it('opens one thread per arc, however many of its cards are drawn', () => {
    const state = controlledState('thread-one-per-arc');
    state.storylineThreads = [openStorylineThread('storyline-tax', 5)];
    const tax = getEventTemplates().find((card) => card.id === 'evt-tax')!;
    state.incidentDeck = [{ ...tax, id: 'evt-tax-9' }];

    resolveIncident(state);

    expect(state.storylineThreads).toHaveLength(1);
    expect(state.storylineThreads[0].openedWeek).toBe(5);
  });

  it('leaves the thread list untouched for a non-storyline incident', () => {
    const state = controlledState('thread-noise');
    state.incidentDeck = [makeNoiseComplaint()];
    resolveIncident(state);
    expect(state.storylineThreads).toEqual([]);
  });

  it('takes its opened week from the draw position, so the week is draw-determined and replay-stable', () => {
    /** Draw `padding` noise incidents first, then the arc's opening card. */
    function openingWeekAfterPadding(padding: number): number {
      const state = controlledState(`thread-draw-week-${padding}`);
      state.week = 10;
      const tax = getEventTemplates().find((card) => card.id === 'evt-tax')!;
      const noise = Array.from({ length: padding }, (_, i) => ({
        ...makeNoiseComplaint(),
        id: `noise-${i}`,
        name: `Noise ${i}`,
      }));
      state.incidentDeck = [...noise, { ...tax, id: 'evt-tax-0' }];

      // One headless turn per deck card in front of the opening.
      for (let turn = 0; turn <= padding; turn += 1) {
        state.phase = 'MarketPhase';
        endTurnHeadless(state);
      }

      expect(state.storylineThreads).toHaveLength(1);
      return state.storylineThreads[0].openedWeek;
    }

    const firstDraw = openingWeekAfterPadding(0);
    const thirdDraw = openingWeekAfterPadding(2);

    // The draw decides the week: drawn on turn 1 vs turn 3 (weeks 10 vs 12).
    expect(firstDraw).toBe(10);
    expect(thirdDraw).toBe(12);
    // Replay-stable: the same deck always opens in the same week.
    expect(openingWeekAfterPadding(2)).toBe(thirdDraw);
  });
});

// ── AC4: the fuse tick ─────────────────────────────────────

describe('fuse tick', () => {
  it('advances exactly one step per headless week tick, consuming zero main-stream RNG', () => {
    const state = controlledState('thread-fuse-tick');
    const thread = openStorylineThread('storyline-ms-fuse', 20);
    state.storylineThreads = [thread];
    const calls = countMainRngCalls(state);

    endTurnHeadless(state);
    expect(state.storylineThreads[0].weeksElapsed).toBe(1);

    state.phase = 'MarketPhase';
    endTurnHeadless(state);
    expect(state.storylineThreads[0].weeksElapsed).toBe(2);

    expect(calls()).toBe(0);
  });

  it('marks the thread beat_due on the tick that reaches the fuse', () => {
    const state = controlledState('thread-fuse-due');
    state.storylineThreads = [{ ...openStorylineThread('storyline-ms-fuse', 20, 2), weeksElapsed: 1 }];

    endTurnHeadless(state);

    expect(state.storylineThreads[0].weeksElapsed).toBe(2);
    expect(state.storylineThreads[0].status).toBe('beat_due');
  });
});

// ── AC1/AC2/AC3: beat precedence ───────────────────────────

describe('beat precedence', () => {
  it('supplies the week’s incident without touching the deck or consuming RNG', () => {
    const state = controlledState('thread-beat-precedence');
    state.storylineThreads = [dueThread()];
    const deckBefore = structuredClone(state.incidentDeck);
    const calls = countMainRngCalls(state);

    const drawn = resolveIncident(state);

    expect(calls()).toBe(0);
    expect(state.incidentDeck).toEqual(deckBefore);
    expect(drawn).toBeNull();
    expect(state.pendingEventChoice).not.toBeNull();
  });

  it('is immune to Risk Manager and Health & Safety at 100% avert', () => {
    const state = controlledState('thread-beat-avert');
    state.staffCards = [
      ...Array.from({ length: 7 }, () => riskManager()),
      safetyInspector(0),
    ];
    state.streetGrid[0] = placedBusiness() as MainStreetState['streetGrid'][number];
    state.storylineThreads = [dueThread()];
    const deckBefore = structuredClone(state.incidentDeck);

    resolveIncident(state);

    expect(state.pendingEventChoice).not.toBeNull();
    expect(state.incidentDeck).toEqual(deckBefore);
  });

  it('presents the same pending-choice shape as a drawn choice card', () => {
    const state = controlledState('thread-beat-shape');
    state.storylineThreads = [dueThread()];

    resolveIncident(state);

    const pending = state.pendingEventChoice!;
    expect(pending.resolved).toBe(false);
    expect(pending.chosenOption).toBeNull();
    expect(pending.options?.length ?? 0).toBeGreaterThan(0);
  });

  it('uses the arc’s terminal card when the content is available', () => {
    const state = controlledState('thread-beat-content');
    state.storylineThreads = [dueThread('storyline-tax')];

    resolveIncident(state);

    expect(getBaseTypeId(state.pendingEventChoice!.event.id)).toBe('evt-tax-inquiry');
  });

  it('closes the thread as burned out with the chosen outcome when the beat resolves', () => {
    const state = controlledState('thread-beat-headless');
    state.storylineThreads = [dueThread()];

    const result = endTurnHeadless(state);

    expect(result.choicePending).toBe(false);
    expect(state.pendingEventChoice).toBeNull();
    const thread = state.storylineThreads[0];
    expect(thread.status).toBe('burned_out');
    expect(isStorylineBeatDue(thread)).toBe(false);
    expect(thread.outcome).toBeTruthy();
  });
});

// ── AC6: persistence and undo ──────────────────────────────

describe('thread persistence', () => {
  it('round-trips live threads through save/load', () => {
    const state = controlledState('thread-save');
    state.storylineThreads = [
      { ...openStorylineThread('storyline-tax', 4), weeksElapsed: 2, stage: STORYLINE_STAGE_CRISIS },
      dueThread('storyline-health'),
    ];

    const restored = deserializeMainStreetState(serializeMainStreetState(state));

    expect(restored.storylineThreads).toEqual(state.storylineThreads);
  });

  it('loads a pre-thread payload with no live threads and shipped behaviour', () => {
    const state = controlledState('thread-legacy');
    const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
    delete payload.storylineThreads;

    const restored = deserializeMainStreetState(
      payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
    );

    expect(restored.storylineThreads).toEqual([]);
    // The ordinary draw path is untouched.
    const drawn = resolveIncident(restored);
    expect(drawn).not.toBeNull();
  });

  it('drops malformed thread records instead of poisoning the fuse arithmetic', () => {
    const state = controlledState('thread-malformed');
    const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
    payload.storylineThreads = [
      { ...openStorylineThread('storyline-tax', 4) },
      { id: 'broken', status: 'nonsense', openedWeek: 1, fuseLength: 3, weeksElapsed: 0 },
      null,
      { id: '', status: 'open', openedWeek: 1, fuseLength: 3, weeksElapsed: 0 },
    ];

    const restored = deserializeMainStreetState(
      payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
    );

    expect(restored.storylineThreads.map((thread) => thread.id)).toEqual(['storyline-tax']);
  });

  it('restores the thread lifecycle when a beat choice is undone', () => {
    const state = controlledState('thread-undo');
    state.storylineThreads = [dueThread()];
    resolveIncident(state);
    const preBeatChoice = structuredClone(state.storylineThreads);

    const undo = new UndoRedoManager();
    undo.execute(resolveEventChoiceCommand(state, 'accept'));
    expect(state.storylineThreads[0].outcome).not.toEqual(preBeatChoice[0].outcome ?? 'unset');

    undo.undo();

    expect(state.storylineThreads).toEqual(preBeatChoice);
    expect(state.pendingEventChoice).not.toBeNull();
    expect(state.pendingEventChoice!.resolved).toBe(false);
  });
});
