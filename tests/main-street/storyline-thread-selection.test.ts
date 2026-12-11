/**
 * Main Street: seeded arc (storyline) pool selection — unit suite
 * (MS-0MWZ7C3I7005JYQO).
 *
 * Pins the pure selection helpers (`src/MainStreetStorylineThreads.ts`) and
 * their setup/persistence wiring:
 *
 * - **AC1** — the same seed reproduces a selection exactly; different seeds
 *   overlap but are not identical; the pool holds 2–3 shipped arc ids.
 * - **AC2** — selection draws from a dedicated stream: the main `state.rng()`
 *   sequence stays byte-aligned (same call count, same next values), so the
 *   seed-parity goldens can only move because the deck deliberately changed.
 * - **AC3** — the deck holds exactly the selected arcs' opening cards (once
 *   each) plus every non-storyline incident; unselected arcs and escalated
 *   beat cards are absent.
 * - **AC4** — the selection round-trips through
 *   `MainStreetStateSerialize.ts`; a pre-change payload derives its pool
 *   deterministically and loads without crashing.
 * - **AC5** — degenerate content: fewer arcs than the pool size, and an arc
 *   whose opening card is missing (skipped, no crash).
 *
 * @module
 */
import { describe, expect, it } from 'vitest';

import {
  setupMainStreetGame,
  serializeMainStreetState,
  deserializeMainStreetState,
  seedToNumber,
} from '../../src/MainStreetState';
import {
  getEventTemplates,
  getBaseTypeId,
  type EventCard,
} from '../../src/MainStreetCards';
import { createSeededRng } from '@core-engine/SeededRng';
import {
  STORYLINE_POOL_MIXER,
  STORYLINE_POOL_SIZE,
  collectStorylineArcs,
  composeIncidentDeckForPool,
  createStorylinePoolStream,
  selectStorylinePool,
  storylineOpeningCardIds,
} from '../../src/MainStreetStorylineThreads';

/** The five arcs shipped in `src/card-data.csv`. */
const SHIPPED_ARCS = [
  'storyline-economy',
  'storyline-health',
  'storyline-labor',
  'storyline-restaurant',
  'storyline-tax',
] as const;

/**
 * Opening card per shipped arc, derived from the content's successor graph by
 * {@link collectStorylineArcs} (root of the arc; content-order fallback for the
 * cyclic tax arc).
 */
const SHIPPED_OPENINGS: Record<string, string> = {
  'storyline-economy': 'evt-recession',
  'storyline-health': 'evt-flu-outbreak',
  'storyline-labor': 'evt-strike-service',
  'storyline-restaurant': 'evt-popular-menu',
  'storyline-tax': 'evt-tax',
};

/** Escalated beat cards must never enter the initial deck. */
const ESCALATED_BEATS = new Set([
  'evt-tax-error',
  'evt-tax-inquiry',
  'evt-pandemic',
  'evt-depression',
  'evt-general-strike',
  'evt-farm-table',
  'evt-hospital-overflow',
  'evt-credit-crunch',
  'evt-citywalkout',
  'evt-food-scandal',
]);

const SEEDS = ['pool-alpha', 'pool-bravo', 'pool-charlie', 'pool-delta', 'pool-echo'] as const;

/** A minimal synthetic incident card for the degenerate-content fixtures. */
function incident(
  id: string,
  storylineId?: string | null,
  options?: string,
): EventCard {
  return {
    family: 'event',
    id,
    name: id,
    trigger: 'Incident',
    cost: 0,
    effect: 'synthetic',
    coinDelta: 0,
    reputationDelta: 0,
    target: 'All',
    ...(storylineId !== undefined ? { storylineId, storylineTitle: `Arc ${storylineId}` } : {}),
    ...(options !== undefined ? { options } : {}),
  };
}

function poolOf(seed: string): string[] {
  return setupMainStreetGame({ seed, difficulty: 'Medium' }).storylinePool;
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

// ── Opening-card derivation ────────────────────────────────

describe('collectStorylineArcs — content-derived openings', () => {
  it('groups the shipped content into five arcs with the expected opening cards', () => {
    const arcs = collectStorylineArcs(getEventTemplates());
    expect(sorted(arcs.map((arc) => arc.id))).toEqual([...SHIPPED_ARCS]);
    for (const arc of arcs) {
      expect(arc.openingCardId, `${arc.id} opening card`).toBe(SHIPPED_OPENINGS[arc.id]);
    }
  });

  it('titles the arcs from their storylineTitle metadata', () => {
    const titles = new Map(collectStorylineArcs(getEventTemplates()).map((a) => [a.id, a.title]));
    expect(titles.get('storyline-tax')).toBe('Tax Troubles');
    expect(titles.get('storyline-labor')).toBe('Labour Unrest');
  });

  it('reports a null opening for an arc whose opening card is absent from the content set', () => {
    // storyline-health: only the terminal escalated beat (evt-pandemic) is
    // present — the opening card (evt-flu-outbreak) is absent from the content.
    const arcs = collectStorylineArcs([incident('evt-pandemic', 'storyline-health')]);
    expect(arcs).toHaveLength(1);
    expect(arcs[0].openingCardId).toBeNull();
  });
});

// ── AC1: seeded, reproducible selection ────────────────────

describe('AC1 — seeded arc pool selection', () => {
  it('selects STORYLINE_POOL_SIZE shipped arcs per run', () => {
    expect(STORYLINE_POOL_SIZE).toBeGreaterThanOrEqual(2);
    expect(STORYLINE_POOL_SIZE).toBeLessThanOrEqual(3);
    for (const seed of SEEDS) {
      const pool = poolOf(seed);
      expect(pool, seed).toHaveLength(STORYLINE_POOL_SIZE);
      for (const id of pool) expect(SHIPPED_ARCS).toContain(id);
      // No duplicate arc in one run.
      expect(new Set(pool).size).toBe(pool.length);
    }
  });

  it('reproduces a selection exactly for the same seed', () => {
    for (const seed of SEEDS) {
      expect(poolOf(seed), seed).toEqual(poolOf(seed));
    }
  });

  it('produces overlapping but non-identical selections across seeds', () => {
    const selections = SEEDS.map((seed) => sorted(poolOf(seed)));
    const signatures = new Set(selections.map((ids) => ids.join('|')));
    expect(signatures.size, 'different seeds must be able to select differently').toBeGreaterThan(1);

    const union = new Set(selections.flat());
    const total = selections.reduce((sum, ids) => sum + ids.length, 0);
    expect(union.size, 'selections must overlap (not disjoint)').toBeLessThan(total);
  });

  it('keeps selection ordering stable for a seed (draw order, not content order)', () => {
    const pool = poolOf('pool-alpha');
    const again = selectStorylinePool(
      getEventTemplates(),
      createStorylinePoolStream(seedToNumber('pool-alpha')),
    );
    expect(again).toEqual(pool);
  });
});

// ── AC2: dedicated stream, main sequence untouched ─────────

describe('AC2 — the pool stream never perturbs the main stream', () => {
  it('uses its own mixer, distinct from the start-week salt', () => {
    expect(STORYLINE_POOL_MIXER).not.toBe(0x9e3779b9);
  });

  it('leaves the main replay stream aligned (same call count, same next values)', () => {
    for (const seed of SEEDS) {
      const state = setupMainStreetGame({ seed, difficulty: 'Medium' });

      // Rewind a fresh main stream to the state's recorded call count, then
      // compare the next draws: any pool-selection draw on the main stream
      // would have shifted both the count and the values.
      const fresh = createSeededRng(seedToNumber(seed));
      for (let i = 0; i < state.rngCalls; i += 1) fresh();
      for (let i = 0; i < 10; i += 1) {
        expect(state.rng(), `${seed} main draw #${i}`).toBe(fresh());
      }
    }
  });

  it('derives pool values that differ from the main and start-week streams', () => {
    const numericSeed = seedToNumber('pool-mixer');
    const pool = createStorylinePoolStream(numericSeed);
    const main = createSeededRng(numericSeed);
    const startWeek = createSeededRng((numericSeed ^ 0x9e3779b9) >>> 0);
    const sample = (rng: () => number): number[] => Array.from({ length: 5 }, () => rng());
    expect(sample(pool)).not.toEqual(sample(main));
    expect(sample(createStorylinePoolStream(numericSeed))).not.toEqual(sample(startWeek));
  });
});

// ── AC3: deck composition ──────────────────────────────────

describe('AC3 — only selected arcs’ opening cards enter the incident deck', () => {
  it('includes every selected opening card exactly once and excludes the rest', () => {
    for (const seed of SEEDS) {
      const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
      const baseIds = state.incidentDeck.map((card) => getBaseTypeId(card.id));
      const selected = new Set(state.storylinePool);

      for (const [arcId, openingId] of Object.entries(SHIPPED_OPENINGS)) {
        const occurrences = baseIds.filter((id) => id === openingId).length;
        if (selected.has(arcId)) {
          expect(occurrences, `${seed}: selected ${arcId} opening ${openingId}`).toBe(1);
        } else {
          expect(occurrences, `${seed}: unselected ${arcId} opening ${openingId}`).toBe(0);
        }
      }
    }
  });

  it('never shuffles escalated beat cards into the initial deck', () => {
    for (const seed of SEEDS) {
      const baseIds = new Set(
        setupMainStreetGame({ seed }).incidentDeck.map((card) => getBaseTypeId(card.id)),
      );
      for (const id of ESCALATED_BEATS) {
        expect(baseIds.has(id), `${seed}: escalated beat ${id}`).toBe(false);
      }
    }
  });

  it('keeps every non-storyline incident, dropping only the other story cards', () => {
    const nonStorylineIncidents = getEventTemplates()
      .filter((card) => card.trigger === 'Incident' && !card.storylineId)
      .map((card) => card.id);

    for (const seed of SEEDS) {
      const state = setupMainStreetGame({ seed });
      const baseIds = state.incidentDeck.map((card) => getBaseTypeId(card.id));
      // No non-storyline incident template was dropped from the deck.
      for (const id of nonStorylineIncidents) {
        expect(baseIds, `${seed}: non-storyline incident ${id}`).toContain(id);
      }
      // The only storyline cards present are the selected openings.
      const storyIds = baseIds.filter((id) =>
        Object.values(SHIPPED_OPENINGS).includes(id) || ESCALATED_BEATS.has(id),
      );
      expect(storyIds, seed).toHaveLength(state.storylinePool.length);
      expect(state.incidentDeck.every((card) => card.trigger === 'Incident')).toBe(true);
    }
  });

  it('composes purely from the pool, without touching the input array', () => {
    const cards = getEventTemplates().filter((card) => card.trigger === 'Incident');
    const before = cards.map((card) => card.id);
    const composed = composeIncidentDeckForPool(
      cards,
      ['storyline-labor'],
      storylineOpeningCardIds(cards),
    );
    expect(cards.map((card) => card.id)).toEqual(before);
    const ids = composed.map((card) => card.id);
    expect(ids).toContain('evt-strike-service');
    expect(ids).not.toContain('evt-general-strike');
    expect(ids).not.toContain('evt-tax');
  });
});

// ── AC5: degenerate content ────────────────────────────────

describe('AC5 — degenerate content is skipped, never a crash', () => {
  it('selects every available arc when fewer exist than the pool size', () => {
    const cards = [
      incident('opening-a', 'arc-a', 'Go|beat-a'),
      incident('beat-a', 'arc-a'),
      incident('opening-b', 'arc-b', 'Go|beat-b'),
      incident('beat-b', 'arc-b'),
    ];
    const pool = selectStorylinePool(cards, createStorylinePoolStream(1));
    expect(sorted(pool)).toEqual(['arc-a', 'arc-b']);
    expect(pool.length).toBeLessThanOrEqual(STORYLINE_POOL_SIZE);
  });

  it('returns an empty pool for content with no storyline cards', () => {
    const cards = [incident('noise-1'), incident('noise-2')];
    expect(selectStorylinePool(cards, createStorylinePoolStream(2))).toEqual([]);
    expect(composeIncidentDeckForPool(cards, [], new Map()).map((c) => c.id)).toEqual([
      'noise-1',
      'noise-2',
    ]);
  });

  it('skips an arc whose opening card is absent from the content set', () => {
    const cards = [
      // storyline-health's opening (evt-flu-outbreak) is missing: only the
      // terminal beat remains, so the arc cannot be opened.
      incident('evt-pandemic', 'storyline-health'),
      // A healthy second arc keeps selection meaningful.
      incident('opening-c', 'arc-c', 'Go|beat-c'),
      incident('beat-c', 'arc-c'),
      incident('noise-1'),
    ];
    const arc = collectStorylineArcs(cards).find((a) => a.id === 'storyline-health');
    expect(arc?.openingCardId).toBeNull();

    const pool = selectStorylinePool(cards, createStorylinePoolStream(3));
    expect(pool).toEqual(['arc-c']);

    const deck = composeIncidentDeckForPool(cards, pool, storylineOpeningCardIds(cards));
    expect(deck.map((c) => c.id)).toEqual(['opening-c', 'noise-1']);
  });

  it('treats a malformed option encoding as terminal instead of throwing', () => {
    const cards = [incident('broken', 'arc-broken', 'no separator here')];
    const arcs = collectStorylineArcs(cards);
    expect(arcs[0].openingCardId).toBeNull();
    expect(selectStorylinePool(cards, createStorylinePoolStream(4))).toEqual([]);
  });
});

// ── AC4: persistence ───────────────────────────────────────

describe('AC4 — the selection round-trips through the save format', () => {
  it('persists and rehydrates the pool together with the composed deck', () => {
    for (const seed of SEEDS) {
      const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
      const restored = deserializeMainStreetState(serializeMainStreetState(state));
      expect(restored.storylinePool, seed).toEqual(state.storylinePool);
      expect(restored.incidentDeck.map((c) => c.id), seed).toEqual(
        state.incidentDeck.map((c) => c.id),
      );
    }
  });

  it('derives a deterministic selection for a legacy payload without the field', () => {
    for (const seed of SEEDS) {
      const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
      const payload = serializeMainStreetState(state) as unknown as Record<string, unknown>;
      delete payload.storylinePool;

      const restored = deserializeMainStreetState(
        payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
      );

      const expected = selectStorylinePool(
        getEventTemplates(),
        createStorylinePoolStream(state.numericSeed),
      );
      expect(restored.storylinePool, seed).toEqual(expected);
      // Deterministic: loading the same legacy payload twice yields the same pool.
      const again = deserializeMainStreetState(
        payload as unknown as Parameters<typeof deserializeMainStreetState>[0],
      );
      expect(again.storylinePool, seed).toEqual(restored.storylinePool);
      // The saved deck stays authoritative for a legacy payload.
      expect(again.incidentDeck.map((c) => c.id)).toEqual(state.incidentDeck.map((c) => c.id));
      expect(Array.isArray(again.storylinePool)).toBe(true);
    }
  });

  it('keeps an explicitly persisted empty pool empty (tutorial-style states)', () => {
    const state = setupMainStreetGame({ seed: 'pool-empty' });
    state.storylinePool = [];
    const restored = deserializeMainStreetState(serializeMainStreetState(state));
    expect(restored.storylinePool).toEqual([]);
  });
});
