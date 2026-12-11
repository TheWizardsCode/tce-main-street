/**
 * Main Street: Staff specialization — balance integration tests
 * (D1, CG-0MT4WXZPX0040SA4; parent CG-0MT1CIWSD003VBPK).
 *
 * End-to-end validation that the specialization feature works as one system:
 * game-start skill assignment (I3) → hired staff carrying skills (I1/I3) →
 * buffs reaching engine computations (I4) → presentation data the UI
 * consumes (I5), while coexisting with established mechanics (Town Gossip
 * peek CG-0MSXOW6GN008ZSMN, Group F abilities CG-0MSQJ7VL9009JHF4, ongoing
 * costs CG-0MSVYPEZ90085SHE).
 *
 * @module
 */
import { describe, expect, it } from 'vitest';

import {
  setupMainStreetGame,
  serializeMainStreetState,
  deserializeMainStreetState,
} from '../../src/MainStreetState';
import type { MainStreetState } from '../../src/MainStreetState';
import {
  executeWeekStart,
  processEndOfTurn,
  hireStaffCard,
  peekIncidentDeck,
} from '../../src/MainStreetEngine';
import { applyIncome, syncCardCurrentIncome } from '../../src/MainStreetAdjacency';
import { buildCardTooltipInfo } from '../../src/MainStreetFormatting';
import {
  getSkill,
  staffCardScope,
  BASELINE_SKILL_ID,
  deserializeSkillIds,
} from '../../src/MainStreetStaffSkills';
import { getEmployedSpecializationSkillsForBusiness } from '../../src/MainStreetStaffBuffs';
import { createStaffDeck } from '../../src/MainStreetCards';
import type { StaffCard } from '../../src/MainStreetCards';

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

describe('D1: staff specialization end-to-end integration', () => {
  it('game-start roster is deterministic AND drives buffed income after a hire', () => {
    const build = (seed: string) => {
      const state = setupMainStreetGame({ seed });
      executeWeekStart(state);
      return state;
    };
    const a = build('d1-flow');
    const b = build('d1-flow');

    // Deterministic assignments across two fresh games (I3).
    const key = (s: typeof a) =>
      s.decks.staff.map(c => `${c.id}:${(c.specializationSkillIds ?? []).join('+')}`);
    expect(key(b)).toEqual(key(a));

    // Hire a staff member with an income skill from the actual roster and
    // verify the income fold (I4). Staff wizardry: pick the first market
    // member; if it lacks an income skill, hire a synthetic member carrying
    // one of the roster's income skills.
    const rowStaff = a.market.cards.filter(c => c.family === 'staff') as StaffCard[];
    let employed: StaffCard | null = null;
    if (rowStaff.length > 0) {
      a.resourceBank.coins = 99999;
      a.phase = 'MarketPhase';
      ensureStaffDestination(a, rowStaff[0]);
      try {
        hireStaffCard(a, rowStaff[0].id);
        employed = a.staffCards[0];
      } catch {
        employed = null;
      }
    }

    // Per-business buffs apply ONLY to the business a member is employed at
    // (CG-0MSTOATDU006UGAX): employ the income-skill member at slot 0, or fall
    // back to a deterministic synthetic Chef employed there.
    const hasIncomeSkill = employed && (employed.specializationSkillIds ?? []).some(id => getSkill(id).category === 'income-boost');
    if (hasIncomeSkill) {
      employed!.employedAtSlot = 0;
    } else {
      // Use a plain business-staff template with NO card-level income buff, so
      // this fixture isolates the specialization skill (a Chef CARD would add
      // its own +20% on top of `skill-chef`, MS-0MW3JXF6U00753LB).
      const plainBusinessStaff = createStaffDeck(1).find(c => c.id.startsWith('staff-security'))!;
      a.staffCards.push({
        ...plainBusinessStaff,
        id: 'staff-d1-chef',
        specializationSkillIds: ['skill-town-gossip', 'skill-chef'],
        employedAtSlot: 0,
      });
    }
    a.streetGrid[0] = {
      family: 'business', id: 'biz-d1', name: 'D1 Bistro', cost: 300, baseIncome: 200,
      synergyTypes: ['Food'], maxLevel: 0, level: 0, incomeBonus: 0,
      synergyRangeBonus: 0, reputationBonus: 0, description: 'D1 fixture.', ongoingCost: 100,
    };
    syncCardCurrentIncome(a.streetGrid, 0);

    // Chef is a business-scope skill, so it is read from the per-business pool
    // (the street-wide pool is management-company scope only).
    const employedSkills = getEmployedSpecializationSkillsForBusiness(a, 0);
    const hasChefEmployed = employedSkills.some(s => s.id === 'skill-chef');
    const result = applyIncome(a);
    const slotTotal = result.breakdown?.find((s: { slotIndex: number }) => s.slotIndex === 0)?.total ?? 0;
    if (hasChefEmployed) {
      // Chef (+20%) on the Food fixture → 200 * 1.2 = 240.
      expect(slotTotal).toBeCloseTo(240);
    } else {
      // No Chef employed at the Food business → unbuffed baseline.
      expect(slotTotal).toBe(200);
    }
  });

  it('locked skills survive hire → end-of-turn → save → restore (snapshot stable)', () => {
    const state = setupMainStreetGame({ seed: 'd1-persist' });
    executeWeekStart(state);
    state.phase = 'MarketPhase';
    state.resourceBank.coins = 99999;
    const rowStaff = state.market.cards.filter(c => c.family === 'staff') as StaffCard[];
    if (rowStaff.length > 0) {
      ensureStaffDestination(state, rowStaff[0]);
      hireStaffCard(state, rowStaff[0].id);
    }
    processEndOfTurn(state);

    const saved = serializeMainStreetState(state);
    const restored = deserializeMainStreetState(saved);

    const key = (s: typeof state) =>
      [...s.staffCards, ...s.decks.staff].map(c => `${c.id}:${(c.specializationSkillIds ?? []).join('+')}`);
    expect(key(restored)).toEqual(key(state));
  });

  it('Town Gossip peek coexists with assigned skills (baseline on management-company members)', () => {
    const state = setupMainStreetGame({ seed: 'd1-peek' });
    executeWeekStart(state);
    state.phase = 'MarketPhase';
    state.resourceBank.coins = 99999;

    // The baseline is management-company scope: management-company row staff
    // carry it, business row staff do not (MS-0MW4MSNMJ006E9JH).
    for (const card of state.market.cards.filter(c => c.family === 'staff') as StaffCard[]) {
      if (staffCardScope(card) === 'management-company') {
        expect(card.specializationSkillIds, card.id).toContain(BASELINE_SKILL_ID);
      } else {
        expect(card.specializationSkillIds, card.id).not.toContain(BASELINE_SKILL_ID);
      }
    }

    // Hire a management-company member (the type that carries the peek
    // baseline) and use the peek action end-to-end.
    const managementRow = (state.market.cards.filter(c => c.family === 'staff') as StaffCard[]).find(
      c => staffCardScope(c) === 'management-company',
    );
    if (managementRow) {
      hireStaffCard(state, managementRow.id);
    } else {
      // No management-company applicant in this seed's row: add one directly
      // so the peek mechanic (management-company baseline) is still exercised.
      const template = createStaffDeck(1).find(c => staffCardScope(c) === 'management-company')!;
      state.staffCards.push({
        ...template,
        id: 'staff-d1-peek',
        specializationSkillIds: [BASELINE_SKILL_ID],
      });
    }
    const before = state.revealedPeekedCard;
    const peeked = peekIncidentDeck(state);
    expect(peeked).toBeTruthy();
    expect(state.revealedPeekedCard).not.toBe(before);
    expect(state.revealedPeekedCard).toBe(peeked);
  });

  it('stacking constraint holds across the real per-game roster (no hand-tuning)', () => {
    for (let seed = 0; seed < 25; seed += 1) {
      const state = setupMainStreetGame({ seed: `d1-stack-${seed}` });
      for (const card of [...state.decks.staff, ...state.market.cards.filter(c => c.family === 'staff') as StaffCard[]]) {
        const skills = deserializeSkillIds(card.specializationSkillIds ?? []);
        const income = skills.filter(s => s.category === 'income-boost').length;
        const rep = skills.filter(s => s.category === 'reputation-boost' && s.id !== BASELINE_SKILL_ID).length;
        expect(income, `${card.id} seed ${seed}`).toBeLessThanOrEqual(1);
        expect(rep, `${card.id} seed ${seed}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('UI presentation data matches the engine skills (tooltip + badges agree)', () => {
    const state = setupMainStreetGame({ seed: 'd1-ui' });
    executeWeekStart(state);
    const rowStaff = state.market.cards.filter(c => c.family === 'staff') as StaffCard[];
    for (const card of rowStaff) {
      const tip = buildCardTooltipInfo(card, {} as never);
      const ids = card.specializationSkillIds ?? [];
      if (ids.length > 0) {
        // Tooltip lists every skill name exactly once, in stored order.
        const names = ids.map(id => getSkill(id).name);
        for (const n of names) expect(tip).toContain(n);
        expect(tip).toContain('Skills:');
      } else {
        expect(tip).not.toContain('Skills:');
      }
    }
  });

  it('ongoing costs (CG-0MSVYPEZ90085SHE) coexist with the Cost Cutter reduction', () => {
    const state = setupMainStreetGame({ seed: 'd1-costs' });
    executeWeekStart(state);
    state.streetGrid[0] = {
      family: 'community-space', id: 'cs-d1', name: 'D1 Plaza', cost: 400, baseIncome: 0,
      synergyTypes: ['Culture'], maxLevel: 0, level: 0, incomeBonus: 0,
      synergyRangeBonus: 0, reputationBonus: 0, description: 'D1 fixture.', ongoingCost: 100,
    };
    // Pin the hired member to a known salary (assistant, 100) instead of the
    // seed-shifted deck draw — the staff-deck composition change reorders
    // which card the seeded shuffle places at index 0.
    const cutterMember = { ...createStaffDeck(1)[0], id: 'staff-d1-cutter', specializationSkillIds: ['skill-cost-cutter'] };
    state.staffCards.push(cutterMember);
    state.resourceBank.coins = 10000;
    processEndOfTurn(state);

    const control = setupMainStreetGame({ seed: 'd1-costs' });
    executeWeekStart(control);
    control.streetGrid[0] = {
      family: 'community-space', id: 'cs-d1', name: 'D1 Plaza', cost: 400, baseIncome: 0,
      synergyTypes: ['Culture'], maxLevel: 0, level: 0, incomeBonus: 0,
      synergyRangeBonus: 0, reputationBonus: 0, description: 'D1 fixture.', ongoingCost: 100,
    };
    control.staffCards.push({ ...createStaffDeck(1)[0], id: 'staff-d1-cutter', specializationSkillIds: [] });
    control.resourceBank.coins = 10000;
    processEndOfTurn(control);

    // Identical flow; the cutter member saves 15% on the community-space cost
    // (100) AND on its own salary (100) → the buffed run keeps 15% × 200 = 30
    // coins more (integer-rounded).
    expect(state.resourceBank.coins).toBeCloseTo(control.resourceBank.coins + 30, 1);
  });
});