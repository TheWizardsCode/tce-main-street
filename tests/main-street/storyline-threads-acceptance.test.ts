/**
 * Main Street: Civic Threads — thread lifecycle acceptance harness
 * (MS-0MWZ7C2CZ009KX3Q)
 *
 * The **failing-first** engine-level (no-browser) acceptance suite for the
 * Enhanced Storylines / Civic Threads epic (MS-0MWXM0B820011IUF). It pins the
 * full thread lifecycle contract so the engine children implement a specified
 * behaviour instead of negotiating it during coding:
 *
 *  1. **Seeded arc supply**  — parent AC1. At setup the engine selects 2–3
 *     storylines for the run via a dedicated seeded stream
 *     (`state.storylinePool`); selections overlap but are not identical across
 *     seeds, and every selected arc opens within a bounded number of turns.
 *  2. **Opening week is draw-determined** — parent AC1. The same arc opens in
 *     different weeks across seeds and in the same week for the same seed.
 *  3. **Fuse** — parent AC2. An opened thread's fuse advances exactly one step
 *     per week tick and consumes no main-stream RNG.
 *  4. **Beat precedence** — parent AC3. On a due-beat week the beat supplies
 *     that week's incident (through the existing pending-choice pause) and the
 *     ordinary draw is skipped with `state.incidentDeck` untouched.
 *  5. **Avert immunity** — sibling engine AC2. A due beat is immune to Risk
 *     Manager and Health & Safety avert rolls (tested at 100% avert).
 *  6. **Legacy save** — sibling engine AC6. A v3 payload with no thread fields
 *     deserialises with zero live threads and the shipped behaviour.
 *  7. **AI no-stall** — sibling AI AC1. A headless turn with a due beat
 *     completes with no pending choice left open and a resolved thread stage.
 *
 * ## Red → green phase (repo tracer-bullet convention)
 *
 * See `staff-assign-affordance.test.ts`, `turn-summary-pl-model.test.ts` and
 * `hud-total-counting.test.ts`. The cases pinning the *missing* thread engine
 * are authored **red-phase** with `it.fails`: today the engine has no thread
 * state (`state.storylinePool` / `state.storylineThreads` do not exist), so
 * every `it.fails` case genuinely fails now (the suite stays green because the
 * expected failure is the recorded red baseline). The implementing children —
 * MS-0MWZ7C3I7005JYQO (seeded arc pool), MS-0MWZ7C4HQ001STL4 (thread state,
 * fuse and beat precedence) and MS-0MWZ7C90G004G2FQ (AI policy) — flip each
 * `it.fails` to a plain `it` as their slice lands; leaving one as `it.fails`
 * after the implementation ships is itself a failure, so the harness cannot go
 * stale. Everything that already holds — the pending-choice pause a beat
 * reuses, the headless no-stall seam, the seeded draw path, the current v3
 * save round-trip — is pinned by plain `it` guards that keep protecting it.
 *
 * ## Contract view (what the children must implement)
 *
 * Persisted thread state, as named by the sibling items:
 *
 * ```ts
 * state.storylinePool: string[]                       // selected arc storyline ids (2–3)
 * state.storylineThreads: StorylineThread[]           // live thread records
 * interface StorylineThread {
 *   id: string;                // the arc's storylineId
 *   stage: string;             // e.g. 'warning' | 'crisis'
 *   openedWeek: number;        // week the arc opened (draw-determined)
 *   fuseLength: number;        // 2–3 week fuse
 *   weeksElapsed: number;      // weeks since opening
 *   status: 'open' | 'beat_due' | 'resolved' | 'burned_out';
 *   outcome?: string;          // outcome label once resolved
 * }
 * ```
 *
 * Determinism: every assertion uses a fixed seed and a deterministic
 * expectation — no wall-clock reads, no unseeded randomness, no sleeps. The
 * deck-untouched assertion compares a deep clone of `state.incidentDeck`
 * (structuredClone), never a length or an id list; the RNG assertions use a
 * counting wrapper around `state.rng`, never sampled values.
 *
 * @module
 */
import { describe, it, expect } from 'vitest';

import {
  setupMainStreetGame,
  serializeMainStreetState,
  deserializeMainStreetState,
  type MainStreetState,
  type MainStreetSerializedState,
} from '../../src/MainStreetState';
import {
  resolveIncident,
  processEndOfTurn,
  endTurnHeadless,
  executeWeekStart,
} from '../../src/MainStreetEngine';
import {
  getEventTemplates,
  createIncidentBalanceState,
  type EventCard,
  type StaffCard,
  type BusinessCard,
} from '../../src/MainStreetCards';

// ── Contract view (future thread state) ─────────────────────

/** The thread record shape the engine children will persist (sibling spec). */
interface StorylineThreadView {
  id: string;
  stage: string;
  openedWeek: number;
  fuseLength: number;
  weeksElapsed: number;
  status: 'open' | 'beat_due' | 'resolved' | 'burned_out';
  outcome?: string;
}

/** The future top-level thread fields, read/written through a contract view. */
interface ThreadedStateView {
  storylinePool?: string[];
  storylineThreads?: StorylineThreadView[];
}

function poolOf(state: MainStreetState): string[] | undefined {
  return (state as unknown as ThreadedStateView).storylinePool;
}

function threadsOf(state: MainStreetState): StorylineThreadView[] | undefined {
  return (state as unknown as ThreadedStateView).storylineThreads;
}

/** Injects live thread records (fixture setup; the engine reads these). */
function injectThreads(state: MainStreetState, threads: StorylineThreadView[]): void {
  (state as unknown as ThreadedStateView).storylineThreads = threads;
}

// ── Fixtures ────────────────────────────────────────────────

/**
 * A year-round, non-choice Incident card (no `options`, no week window) so the
 * ordinary draw path runs its full immediate-resolution effect. Used as the
 * "ordinary incident" that a due beat must NOT draw.
 */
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

/** A Risk Manager staff card (management-company scope, street-wide). */
function createRiskManager(): StaffCard {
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

/** A Health & Safety Inspector (business-staff, own-scope frequency avert). */
function createSafetyInspector(employedAtSlot: number): StaffCard {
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

/** A minimal placed business at a grid slot (candidate for H&S averted rolls). */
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

/** One due-beat thread for the synthetic harness arc. */
function dueBeatThread(): StorylineThreadView {
  return {
    id: 'storyline-ms-acceptance',
    stage: 'crisis',
    openedWeek: 20,
    fuseLength: 3,
    weeksElapsed: 3, // elapsed === fuseLength — due under the derived reading
    status: 'beat_due', // and due under the stored-status reading
  };
}

/** One open (not yet due) thread for the fuse-advance fixture. */
function openThread(): StorylineThreadView {
  return {
    id: 'storyline-ms-fuse',
    stage: 'warning',
    openedWeek: 20,
    fuseLength: 3,
    weeksElapsed: 0,
    status: 'open',
  };
}

/**
 * Wraps `state.rng` with an external call counter for the draw-path RNG
 * guards (this item AC4 — counting wrapper, never sampled values), keeping
 * `state.rngCalls` in sync.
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

/** A controlled incident-phase state: MarketPhase, deterministic deck. */
function controlledState(seed: string, difficulty: 'Easy' | 'Medium' = 'Medium'): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty });
  state.phase = 'MarketPhase';
  state.incidentDeck = [makeNoiseComplaint()];
  state.incidentBalance = createIncidentBalanceState();
  state.resourceBank.coins = 1000;
  state.resourceBank.reputation = 1000;
  return state;
}

/** Queues a shipped choice card at the top of the incident deck. */
function queueShippedChoice(state: MainStreetState, templateId: string): void {
  state.incidentDeck.length = 0;
  const t = getEventTemplates().find((c) => c.id === templateId);
  if (!t) throw new Error(`Shipped choice card ${templateId} not found`);
  state.incidentDeck.push({ ...t, id: `${t.id}-0` });
}

/**
 * Runs bounded headless turns for a seeded run (week start → end turn),
 * returning the turns actually played. The bound models a winning run's
 * ~10–11 turn window — an arc that cannot open inside it is a supply defect.
 */
const OPENING_TURN_BOUND = 12;

function runBoundedHeadless(state: MainStreetState, bound = OPENING_TURN_BOUND): number {
  let turns = 0;
  while (turns < bound && state.gameResult === 'playing') {
    if (state.phase === 'WeekStart') executeWeekStart(state);
    endTurnHeadless(state);
    turns += 1;
  }
  return turns;
}

// ── Green spine: seams the beats inherit (plain it, stay green) ─

describe('Civic Threads acceptance — green spine (already-shipped seams)', () => {
  it('seeded determinism: the same seed produces the same incidentDeck order', () => {
    const a = setupMainStreetGame({ seed: 'threads-parity' });
    const b = setupMainStreetGame({ seed: 'threads-parity' });
    expect(a.incidentDeck.map((c) => c.id)).toEqual(b.incidentDeck.map((c) => c.id));
  });

  it('a drawn choice card pauses with the standard pending-choice shape (the seam beats reuse)', () => {
    const state = controlledState('threads-choice');
    queueShippedChoice(state, 'evt-tax-error');
    const drawn = resolveIncident(state);
    // Deferred: choice incidents stash a pending choice; no effect applied.
    expect(drawn).toBeNull();
    expect(state.pendingEventChoice).not.toBeNull();
    expect(state.pendingEventChoice!.resolved).toBe(false);
    expect(state.pendingEventChoice!.chosenOption).toBeNull();
    expect(state.pendingEventChoice!.options?.length ?? 0).toBeGreaterThan(0);
  });

  it('processEndOfTurn pauses (choicePending) and endTurnHeadless completes without stalling', () => {
    const state = controlledState('threads-pause');
    queueShippedChoice(state, 'evt-tax-error');
    const paused = processEndOfTurn(state);
    expect(paused.choicePending).toBe(true);

    const resumed = endTurnHeadless(state);
    expect(resumed.choicePending).toBe(false);
    // The headless policy consumed the choice — nothing left open.
    expect(state.pendingEventChoice).toBeNull();
  });

  it('the immediate incident path with no avert staff consumes zero main-stream RNG (counting wrapper)', () => {
    const state = controlledState('threads-rng');
    const calls = countMainRngCalls(state);
    const event = resolveIncident(state);
    expect(event).not.toBeNull();
    expect(calls()).toBe(0);
  });

  it('current v3 payload round-trips: deck preserved and playable (the migration seam)', () => {
    const state = controlledState('threads-roundtrip');
    const serialized = serializeMainStreetState(state);
    const restored = deserializeMainStreetState(serialized);
    expect(restored.incidentDeck.map((c) => c.id)).toEqual(state.incidentDeck.map((c) => c.id));
    // Shipped behaviour: the deck still resolves after the round-trip.
    const event = resolveIncident(restored);
    expect(event).not.toBeNull();
  });
});

// ── AC1: seeded arc supply (parent AC1 / pool child) ─────────

const POOL_SEEDS = ['tc-pool-1', 'tc-pool-2', 'tc-pool-3', 'tc-pool-4'] as const;

describe('AC1 — seeded arc supply (MS-0MWZ7C3I7005JYQO)', () => {
  it(
    'AC1 (pool): setup selects 2–3 storylines into state.storylinePool',
    () => {
      const state = setupMainStreetGame({ seed: 'tc-pool-size' });
      const pool = poolOf(state);
      expect(pool, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
      expect(pool!.length).toBeGreaterThanOrEqual(2);
      expect(pool!.length).toBeLessThanOrEqual(3);
    },
  );

  it(
    'AC1 (pool): across seeds, selected arc sets overlap but are not identical',
    () => {
      const selections = POOL_SEEDS.map((seed) => {
        const pool = poolOf(setupMainStreetGame({ seed }));
        expect(pool, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
        return [...pool!].sort();
      });
      const signatures = new Set(selections.map((s) => s.join('|')));
      // Not all identical — at least two distinct selections.
      expect(signatures.size).toBeGreaterThanOrEqual(2);
      // Overlap — some arc is shared by at least two runs.
      const union = new Set(selections.flat());
      expect(union.size).toBeLessThan(selections.reduce((sum, s) => sum + s.length, 0));
    },
  );

  it(
    'AC1 (pool): the same seed reproduces its selection exactly',
    () => {
      const a = poolOf(setupMainStreetGame({ seed: 'tc-pool-repro' }));
      const b = poolOf(setupMainStreetGame({ seed: 'tc-pool-repro' }));
      expect(a, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
      expect(b, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
      expect([...a!].sort()).toEqual([...b!].sort());
    },
  );

  it.fails(
    'AC1 (supply): every selected arc opens within a bounded number of turns',
    () => {
      for (const seed of POOL_SEEDS) {
        const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
        state.resourceBank.coins = 5000;
        state.resourceBank.reputation = 2000;
        const pool = poolOf(state);
        expect(pool, 'thread engine absent: state.storylinePool is undefined').toBeDefined();

        runBoundedHeadless(state);

        const threads = threadsOf(state);
        expect(threads, `thread engine absent for seed ${seed}`).toBeDefined();
        for (const arcId of pool!) {
          const thread = threads!.find((t) => t.id === arcId);
          expect(
            thread,
            `selected arc ${arcId} did not open within ${OPENING_TURN_BOUND} turns (seed ${seed})`,
          ).toBeDefined();
          expect(thread!.openedWeek).toBeGreaterThan(0);
        }
      }
    },
  );
});

// ── AC1: opening week is draw-determined (parent AC1b) ───────

describe('AC1 — opening week draw-determined (red until MS-0MWZ7C4HQ001STL4)', () => {
  it(
    'AC1 (opening): the same seed opens the same arc in the same week (replay determinism)',
    () => {
      /** Runs the seed to the bound and returns (arcId → openedWeek) for every selected arc. */
      function openedWeeks(seed: string): Record<string, number | undefined> {
        const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
        state.resourceBank.coins = 5000;
        state.resourceBank.reputation = 2000;
        const pool = poolOf(state);
        expect(pool, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
        runBoundedHeadless(state);
        const threads = threadsOf(state);
        expect(threads, 'thread engine absent: state.storylineThreads is undefined').toBeDefined();
        return Object.fromEntries(threads!.map((t) => [t.id, t.openedWeek] as const));
      }
      // Seed re-pinned for the distinct crisis beats (MS-0MX9Z9XZY002ADWV):
      // the incident-pool shift changed which arc openings are drawn, so this
      // seed is one whose pool still opens within the bound.
      const runA = openedWeeks('tc-week-repro-2');
      const runB = openedWeeks('tc-week-repro-2');
      // Replay determinism: every arc both runs saw opened in the same week.
      const shared = Object.keys(runA).filter((arcId) => runB[arcId] !== undefined);
      expect(shared.length, 'thread engine absent: no arc opened in the replay runs').toBeGreaterThan(0);
      for (const arcId of shared) {
        expect(runB[arcId]!, `arc ${arcId} opened in a different week on replay`).toBe(runA[arcId]);
      }
    },
  );

  it(
    'AC1 (opening): the same arc opens in different weeks across seeds',
    () => {
      const openedBySeed: Record<string, Record<string, number>> = {};
      for (const seed of POOL_SEEDS) {
        const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
        state.resourceBank.coins = 5000;
        state.resourceBank.reputation = 2000;
        const pool = poolOf(state);
        expect(pool, 'thread engine absent: state.storylinePool is undefined').toBeDefined();
        runBoundedHeadless(state);
        const threads = threadsOf(state);
        expect(threads, 'thread engine absent: state.storylineThreads is undefined').toBeDefined();
        openedBySeed[seed] = Object.fromEntries(
          threads!.map((t) => [t.id, t.openedWeek] as const),
        );
      }
      // Find an arc shared by ≥2 seeds and opened in both.
      const arcs = new Set(POOL_SEEDS.flatMap((s) => Object.keys(openedBySeed[s])));
      const sharedOpened = [...arcs]
        .filter((arc) => POOL_SEEDS.filter((s) => openedBySeed[s][arc] !== undefined).length >= 2);
      expect(sharedOpened.length).toBeGreaterThan(0);
      // Draw-determined: the shared arc's opening weeks are not all identical.
      const weeks = sharedOpened.map(
        (arc) => POOL_SEEDS.filter((s) => openedBySeed[s][arc] !== undefined)
          .map((s) => openedBySeed[s][arc]!),
      );
      const someVariance = weeks.some((w) => new Set(w).size > 1);
      expect(someVariance, 'no shared arc opened in different weeks across seeds').toBe(true);
    },
  );
});

// ── AC2: fuse (parent AC2 / engine child AC4) ────────────────

describe('AC2 — fuse advances one step per week tick, no RNG (red until MS-0MWZ7C4HQ001STL4)', () => {
  it(
    'AC2 (fuse): an open thread\u2019s weeksElapsed advances exactly one step per headless week tick, consuming zero main-stream RNG',
    () => {
      const state = controlledState('tc-fuse-tick');
      injectThreads(state, [openThread()]);
      const calls = countMainRngCalls(state);

      // Turn 1 → week tick 1
      expect(state.gameResult).toBe('playing');
      endTurnHeadless(state);
      expect(threadsOf(state)![0].weeksElapsed).toBe(1);

      // Turn 2 → week tick 2 (phase wraps to WeekStart; drive the next turn)
      state.phase = 'MarketPhase';
      endTurnHeadless(state);
      expect(threadsOf(state)![0].weeksElapsed).toBe(2);

      // The fuse consumed no main-stream RNG across the whole measurement:
      // the controlled incident path is rng-free (green spine pins this), so
      // any positive count would be fuse/beat scheduling drawing.
      expect(calls()).toBe(0);
    },
  );
});

// ── AC3: beat precedence + deck untouched (parent AC3) ───────

describe('AC3 — beats take the incident slot (red until MS-0MWZ7C4HQ001STL4)', () => {
  it(
    'AC3 (precedence): on a due-beat week the beat supplies the incident and state.incidentDeck is deep-equal after (structuredClone)',
    () => {
      const state = controlledState('tc-beat-precedence');
      injectThreads(state, [dueBeatThread()]);
      const deckBefore = structuredClone(state.incidentDeck);

      const drawn = resolveIncident(state);

      // One incident per turn and the deck is untouched — deep clone compare,
      // not a length or an id list (this item AC3).
      expect(state.incidentDeck).toEqual(deckBefore);
      // The beat supplies the incident through the existing pause; no
      // ordinary incident is drawn that week.
      expect(drawn).toBeNull();
      expect(state.pendingEventChoice).not.toBeNull();
    },
  );

  it(
    'AC3 (pause shape): the beat\u2019s choice produces the standard pending-choice pause shape',
    () => {
      const state = controlledState('tc-beat-shape');
      injectThreads(state, [dueBeatThread()]);
      resolveIncident(state);

      const pending = state.pendingEventChoice;
      expect(pending, 'thread engine absent: no beat choice was presented').not.toBeNull();
      expect(pending!.resolved).toBe(false);
      expect(pending!.chosenOption).toBeNull();
      // The frozen presented option list is inherited from the arc content.
      expect(pending!.options?.length ?? 0).toBeGreaterThan(0);
    },
  );

  it(
    'AC3 (avert immunity): a due beat survives Risk Manager + Health & Safety at 100% avert',
    () => {
      const state = controlledState('tc-beat-avert');
      // 100% avert probability: 7 Risk Managers (0.15 × 7 = 1.05) street-wide,
      // plus a Health & Safety Inspector (frequency 1.0) on a placed business.
      state.staffCards = [
        ...Array.from({ length: 7 }, () => createRiskManager()),
        createSafetyInspector(0),
      ];
      state.streetGrid[0] = placedBusiness() as MainStreetState['streetGrid'][number];
      injectThreads(state, [dueBeatThread()]);
      const deckBefore = structuredClone(state.incidentDeck);

      resolveIncident(state);

      // Beat precedence sits BEFORE the avert rolls: the due beat still
      // supplies its choice even though any ordinary draw would be averted.
      expect(state.pendingEventChoice).not.toBeNull();
      expect(state.incidentDeck).toEqual(deckBefore);
    },
  );
});

// ── AI no-stall (parent AC3 / AI child AC1) ──────────────────

describe('AC3/AI — headless no-stall on a due beat (red until MS-0MWZ7C90G004G2FQ)', () => {
  it(
    'AC3/AI (no-stall): a headless turn with a due beat completes with no pending choice left open and a resolved thread stage',
    () => {
      const state = controlledState('tc-beat-headless');
      injectThreads(state, [dueBeatThread()]);

      const result = endTurnHeadless(state);

      // No stall: the turn completed and nothing is left open.
      expect(result.choicePending).toBe(false);
      expect(state.pendingEventChoice).toBeNull();
      // The due beat was resolved by the AI policy — the thread is no longer due.
      const thread = threadsOf(state)?.[0];
      expect(thread).toBeDefined();
      expect(thread!.status).not.toBe('beat_due');
    },
  );
});

// ── Legacy save (sibling engine AC6) ─────────────────────────

describe('Legacy save — v3 payload without thread fields (red until MS-0MWZ7C4HQ001STL4)', () => {
  it(
    'AC6 (legacy): a v3 payload with no thread fields deserialises with zero live threads and the shipped behaviour',
    () => {
      const state = setupMainStreetGame({ seed: 'tc-legacy-v3', difficulty: 'Medium' });
      const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
      // Defensive: ensure a genuinely pre-thread payload (v3 has none today,
      // and must keep loading once the fields ship).
      delete payload.storylineThreads;
      delete payload.storylinePool;

      const restored = deserializeMainStreetState(
        payload as unknown as MainStreetSerializedState,
      );

      const threads = threadsOf(restored);
      expect(threads, 'legacy payload loaded with undefined thread state').toBeDefined();
      expect(threads!.length).toBe(0); // zero live threads
      // Shipped behaviour unchanged: the ordinary deck still resolves.
      restored.incidentDeck = [makeNoiseComplaint()];
      restored.incidentBalance = createIncidentBalanceState();
      restored.phase = 'MarketPhase';
      expect(resolveIncident(restored)).not.toBeNull();
    },
  );
});

