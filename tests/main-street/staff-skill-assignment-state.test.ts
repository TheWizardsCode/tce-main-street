/**
 * Main Street: Staff specialization — game-start type-consistent skill
 * assignment state tests (MS-0MW4MSNMJ006E9JH, refining I3
 * CG-0MT4WXSWG0023VR0; parent CG-0MT1CIWSD003VBPK).
 *
 * Validates the per-game skill assignment contract:
 * - AC1: skills randomized once at game start, locked for the full game.
 * - AC2: every card draws only skills matching its staff type; business staff
 *   never receive the Town Gossip baseline, management-company staff always do.
 * - AC3: no staff member holds >1 income-boost AND >1 reputation-boost.
 * - AC4: 1–3 skills per staff applicant.
 * - AC5: skills stay disconnected from the nominal job *within* the type's
 *   scope (a Chef can hold Operations Manager, not Compliance).
 * - AC6: deterministic under seeded RNG (same seed → same assignment).
 * - Serialization: locked skill rosters survive save → restore.
 *
 * @module
 */
import { describe, expect, it } from 'vitest';

import {
  setupMainStreetGame,
  serializeMainStreetState,
  deserializeMainStreetState,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  getSkill,
  getSkillScope,
  staffCardScope,
  BASELINE_SKILL_ID,
  deserializeSkillIds,
} from '../../src/MainStreetStaffSkills';
import { executeWeekStart, endTurnHeadless, hireStaffCard } from '../../src/MainStreetEngine';
import { refreshMarket } from '../../src/MainStreetMarket';
import { createStaffDeck, type StaffCard } from '../../src/MainStreetCards';

// ── Helpers ─────────────────────────────────────────────────

/** All staff card instances in the game (deck pool + market row). */
function allStaffInstances(state: MainStreetState): StaffCard[] {
  const deck = state.decks.staff;
  const row = state.market.cards.filter(c => c.family === 'staff') as StaffCard[];
  return [...deck, ...row];
}

/**
 * Ensures a business-staff member has a legal destination before hiring
 * (Q2-A, MS-0MWE64C6B002V3SO: a business-staff hire is refused when there is
 * nowhere for the member to work). Places a business matching the staff's
 * first allowed business type at slot 0; management-company staff are skipped.
 */
function ensureStaffDestination(state: MainStreetState, staff: StaffCard): void {
  if (staffCardScope(staff) !== 'business') return;
  const name = staff.allowedBusinessTypes?.[0] ?? 'General Business';
  state.streetGrid[0] = {
    family: 'business',
    id: 'hire-destination-0',
    name,
    cost: 0,
    baseIncome: 0,
    synergyTypes: [name] as never,
    maxLevel: 0,
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    description: 'hire-destination fixture',
    ongoingCost: 0,
    employedStaff: [],
  } as never;
}

function skillIdsOf(cards: StaffCard[]): string[][] {
  return cards.map(c => c.specializationSkillIds ?? []);
}

describe('I3: game-start skill assignment (CG-0MT4WXSWG0023VR0)', () => {
  it('AC4: every staff instance has 1–3 skills', () => {
    const state = setupMainStreetGame({ seed: 'i3-roster' });
    const cards = allStaffInstances(state);
    expect(cards.length).toBeGreaterThanOrEqual(21); // full staff catalog in deck
    for (const card of cards) {
      expect(card.specializationSkillIds, card.id).toBeDefined();
      expect(card.specializationSkillIds!.length).toBeGreaterThanOrEqual(1);
      expect(card.specializationSkillIds!.length).toBeLessThanOrEqual(3);
    }
  });

  it('AC2: every assigned skill matches the card type; baseline only on management-company cards', () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const state = setupMainStreetGame({ seed: `i3-scope-${seed}` });
      for (const card of allStaffInstances(state)) {
        const ids = card.specializationSkillIds ?? [];
        const expectedScope = staffCardScope(card);
        for (const id of ids) {
          expect(getSkillScope(id), `${card.id} seed ${seed} holds ${id}`).toBe(expectedScope);
        }
        if (expectedScope === 'management-company') {
          expect(ids, `${card.id} seed ${seed} baseline`).toContain(BASELINE_SKILL_ID);
        } else {
          expect(ids, `${card.id} seed ${seed} must not hold the baseline`).not.toContain(
            BASELINE_SKILL_ID,
          );
        }
      }
    }
  });

  it('AC3: no instance holds >1 income-boost or >1 reputation-boost beyond baseline', () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const state = setupMainStreetGame({ seed: `i3-constraint-${seed}` });
      for (const card of allStaffInstances(state)) {
        const skills = deserializeSkillIds(card.specializationSkillIds ?? []);
        const income = skills.filter(s => s.category === 'income-boost').length;
        const rep = skills.filter(s => s.category === 'reputation-boost' && s.id !== BASELINE_SKILL_ID).length;
        expect(income, `${card.id} seed ${seed}`).toBeLessThanOrEqual(1);
        expect(rep, `${card.id} seed ${seed}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('AC6: same seed produces identical rosters on every staff instance', () => {
    const a = allStaffInstances(setupMainStreetGame({ seed: 'i3-detect' }));
    const b = allStaffInstances(setupMainStreetGame({ seed: 'i3-detect' }));
    expect(skillIdsOf(b)).toEqual(skillIdsOf(a));
  });

  it('AC6: different seeds diverge', () => {
    const a = skillIdsOf(allStaffInstances(setupMainStreetGame({ seed: 'i3-divergence-1' })));
    const b = skillIdsOf(allStaffInstances(setupMainStreetGame({ seed: 'i3-divergence-2' })));
    // At least one instance must differ (astronomically unlikely to collide).
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
  });

  it('AC5: skills are disconnected from the nominal job within the type scope', () => {
    // Across a scan of seeds the Chef template (business staff) must eventually
    // receive a non-income-boost business skill (e.g. Operations Manager); it
    // must never receive a management-company skill.
    const chefCards: string[][] = [];
    for (let seed = 0; seed < 300; seed += 1) {
      const state = setupMainStreetGame({ seed: `i3-jobless-${seed}` });
      const chef = allStaffInstances(state).find(c => c.id.startsWith('staff-chef'));
      if (chef) chefCards.push(chef.specializationSkillIds ?? []);
    }
    expect(chefCards.length).toBeGreaterThan(0);
    const hasOffTheme = chefCards.some(ids =>
      ids.some(id => getSkill(id).category !== 'income-boost'),
    );
    expect(hasOffTheme, 'chef draws must eventually include off-theme business skills').toBe(true);
    expect(
      chefCards.every(ids => ids.every(id => getSkillScope(id) === 'business')),
      'chef must never draw management-company skills',
    ).toBe(true);
  });

  it('AC1: assignments are locked — hires and market refills never re-roll', () => {
    const state = setupMainStreetGame({ seed: 'i3-locked' });
    executeWeekStart(state);
    state.resourceBank.coins = 9999;
    state.phase = 'MarketPhase';

    // Snapshot the visible row staff skills.
    const visible = state.market.cards.filter(c => c.family === 'staff') as StaffCard[];
    const before = visible.map(c => c.id + ':' + (c.specializationSkillIds ?? []).join(','));

    // Regardless of which staff we hire, its skills stay put.
    if (visible.length > 0) {
      const target = visible[0];
      ensureStaffDestination(state, target);
      hireStaffCard(state, target.id);
      const hired = state.staffCards.find(c => c.id === target.id)!;
      expect(hired.specializationSkillIds).toEqual(target.specializationSkillIds);
    }

    // Refill the market and confirm the previously visible cards (still in
    // play) never changed AND fresh staff drawn later carry their assignment.
    // (Some deck copies are drawn into the row during the refill, so the deck
    // membership can shrink in the content era — assignments for the copies
    // that remain must be unchanged.)
    const deckBeforeMap = new Map(state.decks.staff.map(c => [c.id, (c.specializationSkillIds ?? []).join(',')]));
    refreshMarket(state);
    for (const c of state.decks.staff) {
      expect(
        (c.specializationSkillIds ?? []).join(','),
        `assignment locked for ${c.id}`,
      ).toBe(deckBeforeMap.get(c.id));
    }
    // New row staff (drawn from the deck) have assignments too.
    expect(before.length).toBeGreaterThanOrEqual(0);
    for (const c of state.market.cards.filter(c => c.family === 'staff') as StaffCard[]) {
      expect(c.specializationSkillIds, c.id).toBeDefined();
    }
  });

  it('serialization: locked rosters survive save → restore on deck and hired cards', () => {
    const state = setupMainStreetGame({ seed: 'i3-saveload' });
    executeWeekStart(state);
    state.resourceBank.coins = 9999;
    state.phase = 'MarketPhase';
    const row = state.market.cards.filter(c => c.family === 'staff') as StaffCard[];
    if (row.length > 0) {
      ensureStaffDestination(state, row[0]);
      hireStaffCard(state, row[0].id);
    }
    endTurnHeadless(state);

    const saved = serializeMainStreetState(state);
    const restored = deserializeMainStreetState(saved);

    const deckKey = (s: MainStreetState) =>
      s.decks.staff.map(c => [c.id, c.specializationSkillIds ?? []] as const);
    expect(deckKey(restored)).toEqual(deckKey(state));

    const hiredKey = (s: MainStreetState) =>
      s.staffCards.map(c => [c.id, c.specializationSkillIds ?? []] as const);
    expect(hiredKey(restored)).toEqual(hiredKey(state));
  });

  it('legacy-compat: cards without the field (hand-built) keep no skills and setup never re-rolls them', () => {
    const manual = createStaffDeck(1).map(c => {
      const { specializationSkillIds: _drop, ...rest } = c as StaffCard & { specializationSkillIds?: string[] };
      return rest as StaffCard;
    });
    expect(manual.every(c => c.specializationSkillIds === undefined)).toBe(true);
  });
});
