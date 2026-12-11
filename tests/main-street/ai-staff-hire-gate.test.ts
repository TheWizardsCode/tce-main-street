/**
 * Main Street: AI staff-hire benefit gate (audit rejection of
 * `MS-0MX5VC4C10071IW9`, 2026-12-10).
 *
 * The reviewer rejected the work item because "the AI took on staff when they
 * had no income and no businesses to manage. they should only take on staff
 * when it provides a clear benefit to them."
 *
 * The gate (`isStaffHireWorthwhile`) therefore requires, before any staff hire:
 *
 *  1. at least one placed **business** on the seat's street (community spaces
 *     do not count — nothing to manage, no income);
 *  2. a positive per-turn street income; and
 *  3. income that covers the existing payroll plus the candidate's effective
 *     salary.
 *
 * These tests assert observable decisions (`chooseAction`, `scoreAction`) and
 * the exported predicates — never source text. Both greedy strategies are
 * covered, and the hire tier is shown to still fire on a healthy street, so the
 * gate narrows staff hiring rather than disabling it.
 *
 * @module tests/main-street/ai-staff-hire-gate
 */

import { describe, it, expect } from 'vitest';

import {
  BankingGreedyStrategy,
  GreedyStrategy,
  enumerateLegalActions,
  isStaffHireWorthwhile,
  placedBusinessCount,
  placedIncomePerTurn,
  scoreAction,
  totalStaffSalaryPerTurn,
} from '../../src/MainStreetAiStrategy';
import { getStaffCardTemplates, type StaffCard } from '../../src/MainStreetCards';
import type { HireStaffAction } from '../../src/MainStreetEngine';
import {
  createPlacementScenario,
  makeBusinessCard,
  makeCommunitySpaceCard,
  makeScenarioRng,
} from './support/ai-placement-scenarios';

/** Real shipped staff template by id (salary/cost come from the card data). */
function staffTemplate(id: string): StaffCard {
  const template = getStaffCardTemplates().find(c => c.id === id);
  if (!template) throw new Error(`staff template ${id} not found`);
  return { ...template };
}

// The Barista is business staff (+20 coins/turn to adjacent Food businesses,
// salary 50); the Assistant is management-company staff (+2 hand slots,
// salary 100). Salaries are read from the shipped card data so calibration
// changes cannot silently invalidate these tests.
const BARISTA = staffTemplate('staff-barista');
const ASSISTANT = staffTemplate('staff-assistant');
const SOCIALITE = staffTemplate('staff-socialite');

/** A Food business that pays `income` base coins per turn. */
function foodBusiness(income: number, id = 'biz-bakery') {
  return makeBusinessCard({ id, name: 'Bakery', cost: 300, baseIncome: income, synergyTypes: ['Food'] });
}

/** The `hire-staff` action for `card` in `state`'s market row. */
function hireAction(state: ReturnType<typeof createPlacementScenario>, card: StaffCard): HireStaffAction {
  const action = enumerateLegalActions(state).find(
    a => a.type === 'hire-staff' && a.cardId === card.id,
  ) as HireStaffAction | undefined;
  if (!action) throw new Error(`no hire-staff action offered for ${card.id}`);
  return action;
}

// ── Predicate unit coverage ─────────────────────────────────

describe('staff hire gate: placedBusinessCount', () => {
  it('counts placed businesses and ignores community spaces', () => {
    const state = createPlacementScenario({
      street: [foodBusiness(300), makeCommunitySpaceCard({ id: 'cs-park', name: 'Park', cost: 100 })],
    });

    expect(placedBusinessCount(state)).toBe(1);
  });

  it('is zero on an empty street, so nothing can be managed', () => {
    expect(placedBusinessCount(createPlacementScenario())).toBe(0);
  });
});

describe('staff hire gate: totalStaffSalaryPerTurn', () => {
  it('sums the effective salaries of employed staff', () => {
    const state = createPlacementScenario();
    state.staffCards = [ASSISTANT, SOCIALITE];

    expect(totalStaffSalaryPerTurn(state)).toBe(
      (ASSISTANT.ongoingCost ?? 0) + (SOCIALITE.ongoingCost ?? 0),
    );
  });

  it('is zero with no staff employed', () => {
    expect(totalStaffSalaryPerTurn(createPlacementScenario())).toBe(0);
  });
});

// ── The reported case: no income, no businesses ─────────────

describe('staff hire gate: refuses hires that benefit nobody', () => {
  it('does not hire on a cash-only street with no businesses (the reported case)', () => {
    // Management-company staff need no destination, so the hire is enumerated
    // even with an empty street — the gate, not the enumeration, must refuse it.
    const state = createPlacementScenario({ coins: 5000, market: [ASSISTANT] });

    expect(isStaffHireWorthwhile(state, hireAction(state, ASSISTANT))).toBe(false);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7))).toEqual({ type: 'end-turn' });
  });

  it('does not hire when the street holds only community spaces', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [ASSISTANT],
      street: [makeCommunitySpaceCard({ id: 'cs-plaza', name: 'Plaza', cost: 100 })],
    });

    expect(placedBusinessCount(state)).toBe(0);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7))).toEqual({ type: 'end-turn' });
  });

  it('does not hire when the street has a business but no income to pay a salary', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [BARISTA],
      street: [foodBusiness(0)],
    });

    expect(placedIncomePerTurn(state)).toBe(0);
    expect(isStaffHireWorthwhile(state, hireAction(state, BARISTA))).toBe(false);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7))).toEqual({ type: 'end-turn' });
  });

  it('does not hire when income cannot cover the candidate salary', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [SOCIALITE],
      street: [foodBusiness(100)],
    });

    expect(placedIncomePerTurn(state)).toBe(100);
    expect(isStaffHireWorthwhile(state, hireAction(state, SOCIALITE))).toBe(false);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7))).toEqual({ type: 'end-turn' });
  });

  it('counts the existing payroll, not just the candidate salary', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [BARISTA],
      street: [foodBusiness(300)],
    });
    // Two existing Socialites already consume the whole street income.
    state.staffCards = [SOCIALITE, SOCIALITE];

    expect(isStaffHireWorthwhile(state, hireAction(state, BARISTA))).toBe(false);

    // Drop the existing payroll below the street income and the hire clears.
    state.staffCards = [SOCIALITE];
    expect(isStaffHireWorthwhile(state, hireAction(state, BARISTA))).toBe(true);
  });

  it('scores a gated hire exactly like ending the day', () => {
    const state = createPlacementScenario({ coins: 5000, market: [ASSISTANT] });

    expect(scoreAction(state, hireAction(state, ASSISTANT))).toBe(0);
  });
});

// ── A healthy street still hires ────────────────────────────

describe('staff hire gate: a street that can carry the salary still hires', () => {
  it('hires business staff when income covers the candidate salary', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [BARISTA],
      street: [foodBusiness(300)],
    });

    expect(isStaffHireWorthwhile(state, hireAction(state, BARISTA))).toBe(true);
    expect(scoreAction(state, hireAction(state, BARISTA))).toBeGreaterThan(0);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7)).type).toBe('hire-staff');
  });

  it('hires management-company staff on the same terms', () => {
    const state = createPlacementScenario({
      coins: 5000,
      market: [ASSISTANT],
      street: [foodBusiness(300)],
    });

    expect(isStaffHireWorthwhile(state, hireAction(state, ASSISTANT))).toBe(true);
    expect(GreedyStrategy.chooseAction(state, makeScenarioRng(7)).type).toBe('hire-staff');
  });

  it('BankingGreedyStrategy honours the same gate', () => {
    // At the bank cap the bank option scores 0, so the strategy delegates to
    // the shared greedy chain — which must refuse the hire on a cash-only
    // street and take it on a street with income.
    const cashOnly = createPlacementScenario({
      coins: 5000,
      market: [ASSISTANT],
      bankedActions: 2,
    });
    expect(BankingGreedyStrategy.chooseAction(cashOnly, makeScenarioRng(7))).toEqual({
      type: 'end-turn',
    });

    const healthy = createPlacementScenario({
      coins: 5000,
      market: [BARISTA],
      street: [foodBusiness(300)],
      bankedActions: 2,
    });
    expect(BankingGreedyStrategy.chooseAction(healthy, makeScenarioRng(7)).type).toBe('hire-staff');
  });
});

// ── Determinism ────────────────────────────────────────────

describe('staff hire gate: seeded determinism', () => {
  it('produces identical decisions across runs with the same seed', () => {
    const decide = (): string => {
      const state = createPlacementScenario({
        coins: 5000,
        market: [BARISTA],
        street: [foodBusiness(300)],
      });
      return GreedyStrategy.chooseAction(state, makeScenarioRng(7)).type;
    };

    expect(decide()).toBe(decide());
  });
});
