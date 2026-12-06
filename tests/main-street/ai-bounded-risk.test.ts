/**
 * Main Street: AI bounded risk and the strong-hand exception
 * (parent epic `MS-0MX5VC4C10071IW9`, AC3)
 *
 * Producer decision Q2 = B: the AI may place a business the naive net heuristic
 * scores as non-positive, but only down to a documented **liquidity floor** and
 * never into debt. When `isStrongHand(state)` is true — a business plus its
 * matching upgrade, or a business whose best placement anchors a synergy
 * cluster — risking a negative balance (covered by the bailout loan) is allowed
 * up to a documented **debt ceiling**.
 *
 * Every threshold is referenced by name (`PLACEMENT_LIQUIDITY_FLOOR`,
 * `MAX_PLACEMENT_DEBT`, `STRONG_HAND_SYNERGY_MATCH_THRESHOLD`) so calibration
 * (`MS-0MX6027IR009OU28`) can retune them without rewriting these tests.
 *
 * Red-phase history
 * -----------------
 * The default-path floor cases were authored `it.fails` in the test-first child
 * (`MS-0MX6024YP001NC7A`) and are now active (`it`): `MS-0MX6025H8003L6KB`
 * wired the liquidity floor into the placement tiers.
 *
 * @module tests/main-street/ai-bounded-risk
 */

import { describe, it, expect } from 'vitest';

import {
  GreedyStrategy,
  isPlacementRiskAffordable,
  isStrongHand,
  MAX_PLACEMENT_DEBT,
  PLACEMENT_LIQUIDITY_FLOOR,
  STRONG_HAND_SYNERGY_MATCH_THRESHOLD,
} from '../../src/MainStreetAiStrategy';
import {
  createPlacementScenario,
  makeBusinessCard,
  makeCommunitySpaceCard,
  makeUpgradeCard,
  makeScenarioRng,
  playScenarioTurn,
  type ScenarioCard,
} from './support/ai-placement-scenarios';

const RNG_SEED = 11;

/** Choose a single action for the scenario. */
function choose(state: ReturnType<typeof createPlacementScenario>) {
  return GreedyStrategy.chooseAction(state, makeScenarioRng(RNG_SEED));
}

/** A business whose naive net heuristic value is non-positive (no income). */
function noValueBusiness(cost: number, id = 'biz-no-value') {
  return makeBusinessCard({ id, name: 'Empty Unit', cost, baseIncome: 0 });
}

/** A clearly valuable business (positive net value). */
function valuableBusiness(id = 'biz-valuable') {
  return makeBusinessCard({ id, name: 'Busy Diner', cost: 100, baseIncome: 400 });
}

// ── isStrongHand predicate ──────────────────────────────────

describe('bounded risk: isStrongHand predicate', () => {
  it('is true when the hand holds a business and an upgrade targeting it', () => {
    const business = makeBusinessCard({ id: 'biz-bakery', name: 'Bakery', cost: 100 });
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery',
      name: 'Bakery Oven',
      cost: 80,
      targetBusiness: 'Bakery',
      incomeBonus: 60,
    });
    const state = createPlacementScenario({ coins: 500, hand: [business, upgrade] });

    expect(isStrongHand(state)).toBe(true);
  });

  it('is false when the held upgrade targets a different business', () => {
    const business = makeBusinessCard({ id: 'biz-bakery-2', name: 'Bakery', cost: 100 });
    const upgrade = makeUpgradeCard({
      id: 'upg-florist',
      name: 'Florist Chiller',
      cost: 80,
      targetBusiness: 'Florist',
      incomeBonus: 60,
    });
    const state = createPlacementScenario({ coins: 500, hand: [business, upgrade] });

    expect(isStrongHand(state)).toBe(false);
  });

  it('is true for a business whose best placement anchors a synergy cluster', () => {
    const anchor = makeBusinessCard({
      id: 'biz-anchor',
      name: 'Anchor',
      cost: 100,
      synergyTypes: ['Food'],
    });
    const neighbourA = makeBusinessCard({
      id: 'biz-food-a',
      name: 'Food A',
      cost: 100,
      synergyTypes: ['Food'],
    });
    const neighbourB = makeBusinessCard({
      id: 'biz-food-b',
      name: 'Food B',
      cost: 100,
      synergyTypes: ['Food'],
    });
    // Slot 1 sits between two Food businesses, so placing `anchor` there
    // anchors two matches — the documented threshold.
    const state = createPlacementScenario({
      coins: 500,
      hand: [anchor],
      street: [neighbourA, null, neighbourB],
    });

    expect(STRONG_HAND_SYNERGY_MATCH_THRESHOLD).toBeLessThanOrEqual(2);
    expect(isStrongHand(state)).toBe(true);
  });

  it('is false for a lone business with no upgrade and no synergy neighbour', () => {
    const business = makeBusinessCard({
      id: 'biz-lonely',
      name: 'Lonely Shop',
      cost: 100,
      synergyTypes: ['Food'],
    });
    const state = createPlacementScenario({ coins: 500, hand: [business] });

    expect(isStrongHand(state)).toBe(false);
  });

  it('is false with an empty hand or only a community space', () => {
    const empty = createPlacementScenario({ coins: 500, hand: [] });
    const space = makeCommunitySpaceCard({ id: 'cs-park', name: 'Park', cost: 100 });
    const withSpace = createPlacementScenario({ coins: 500, hand: [space] });

    expect(isStrongHand(empty)).toBe(false);
    expect(isStrongHand(withSpace)).toBe(false);
  });
});

// ── Default path: liquidity floor, no debt ──────────────────

describe('bounded risk: default path honours the liquidity floor', () => {
  it('places a non-positive-value business while the balance stays at or above the floor', () => {
    const business = noValueBusiness(250);
    const state = createPlacementScenario({
      coins: 250 + PLACEMENT_LIQUIDITY_FLOOR,
      market: [business],
      // A 2-action Golden Mile day charges the discount-first listed cost,
      // isolating the bounded-risk gate from the same-turn premium (which is
      // pinned separately in ai-acquisition-premium.test.ts).
      actionsRemaining: 2,
    });

    const action = choose(state);

    expect(action.type).toBe('buy-business');
    expect(state.resourceBank.coins - 250).toBeGreaterThanOrEqual(PLACEMENT_LIQUIDITY_FLOOR);
  });

  it('refuses a non-positive-value placement that would breach the floor', () => {
    const business = noValueBusiness(100);
    // Spending 100 from 100 leaves 0 — inside the engine's legality but below
    // the documented liquidity floor, so the default path must decline.
    const state = createPlacementScenario({ coins: 100, market: [business] });

    const action = choose(state);

    expect(action.type).not.toBe('buy-business');
  });

  it('never leaves the seat below the floor on the default path', () => {
    const business = noValueBusiness(100);
    const state = createPlacementScenario({ coins: 100, market: [business] });

    const result = playScenarioTurn(state, GreedyStrategy, RNG_SEED);

    expect(result.actions).not.toContain('buy-business');
    expect(state.resourceBank.coins).toBeGreaterThanOrEqual(PLACEMENT_LIQUIDITY_FLOOR);
    expect(state.pendingLoanOffer ?? null).toBeNull();
  });

  it('treats the floor as the boundary for a weak hand', () => {
    const business = noValueBusiness(100);
    const weak = createPlacementScenario({ coins: 100, market: [business] });
    const aboveFloor = createPlacementScenario({
      coins: 100 + PLACEMENT_LIQUIDITY_FLOOR,
      market: [business],
    });

    expect(isPlacementRiskAffordable(weak, 100)).toBe(false);
    expect(isPlacementRiskAffordable(aboveFloor, 100)).toBe(true);
  });
});

// ── Strong-hand path: debt up to the ceiling ────────────────

describe('bounded risk: strong-hand path may take bounded debt', () => {
  /** A hand that is strong by the business+upgrade predicate. */
  function strongHandCards(): ScenarioCard[] {
    return [
      makeBusinessCard({ id: 'biz-bakery-strong', name: 'Bakery', cost: 100, baseIncome: 0 }),
      makeUpgradeCard({
        id: 'upg-bakery-strong',
        name: 'Bakery Oven',
        cost: 80,
        targetBusiness: 'Bakery',
        incomeBonus: 60,
      }),
    ];
  }

  it('allows a placement that dips below the floor by spending down to zero', () => {
    const state = createPlacementScenario({
      coins: 100,
      hand: strongHandCards(),
      market: [],
    });

    expect(isStrongHand(state)).toBe(true);
    const action = choose(state);

    // A weak hand would refuse the 0-balance result; the strong hand accepts it.
    expect(action.type).toBe('play-business-from-hand');
  });

  it('is load-bearing: the same placement is refused for a weak hand', () => {
    const business = makeBusinessCard({
      id: 'biz-bakery-weak',
      name: 'Bakery',
      cost: 100,
      baseIncome: 0,
    });
    // Same card, same coins — but the hand holds the business alone, so it is
    // not strong and the floor applies.
    const weak = createPlacementScenario({ coins: 100, hand: [business], market: [] });

    expect(isStrongHand(weak)).toBe(false);
    expect(isPlacementRiskAffordable(weak, 100)).toBe(false);
    const action = choose(weak);
    expect(action.type).not.toBe('play-business-from-hand');
  });

  it('takes no proactive loan on the strong-hand path', () => {
    const state = createPlacementScenario({
      coins: 100,
      hand: strongHandCards(),
      market: [],
    });

    playScenarioTurn(state, GreedyStrategy, RNG_SEED);

    expect(state.pendingLoanOffer ?? null).toBeNull();
    expect(state.gameResult).not.toBe('loss');
  });

  it('bounds the strong-hand exception at the debt ceiling', () => {
    const state = createPlacementScenario({ coins: 100, hand: strongHandCards(), market: [] });

    // Spending everything is inside the ceiling; spending beyond it is not.
    expect(isPlacementRiskAffordable(state, 100)).toBe(true);
    expect(isPlacementRiskAffordable(state, 100 + MAX_PLACEMENT_DEBT)).toBe(true);
    expect(isPlacementRiskAffordable(state, 100 + MAX_PLACEMENT_DEBT + 1)).toBe(false);
  });

  it('bounds the exception for a synergy-cluster strong hand too', () => {
    const anchor = makeBusinessCard({
      id: 'biz-florist-anchor',
      name: 'Florist',
      cost: 600,
      synergyTypes: ['Commerce'],
    });
    const neighbourA = makeBusinessCard({
      id: 'biz-commerce-a',
      name: 'Commerce A',
      cost: 100,
      synergyTypes: ['Commerce'],
    });
    const neighbourB = makeBusinessCard({
      id: 'biz-commerce-b',
      name: 'Commerce B',
      cost: 100,
      synergyTypes: ['Commerce'],
    });
    const state = createPlacementScenario({
      coins: 100,
      hand: [anchor],
      street: [neighbourA, null, neighbourB],
    });

    expect(isStrongHand(state)).toBe(true);
    expect(isPlacementRiskAffordable(state, 100 + MAX_PLACEMENT_DEBT)).toBe(true);
    expect(isPlacementRiskAffordable(state, 100 + MAX_PLACEMENT_DEBT + 1)).toBe(false);
  });
});

// ── Neither path may trigger a terminal collapse ────────────

describe('bounded risk: no self-inflicted bankruptcy or reputation collapse', () => {
  it('does not end the game in bankruptcy after a default-path turn', () => {
    const business = noValueBusiness(250);
    const state = createPlacementScenario({
      coins: 250 + PLACEMENT_LIQUIDITY_FLOOR,
      market: [business],
    });

    playScenarioTurn(state, GreedyStrategy, RNG_SEED);

    expect(state.endReason).not.toBe('bankruptcy');
    expect(state.endReason).not.toBe('reputation_collapse');
  });

  it('leaves the seat solvent after a strong-hand turn within the ceiling', () => {
    const business = makeBusinessCard({ id: 'biz-solvent', name: 'Bakery', cost: 100, baseIncome: 0 });
    const upgrade = makeUpgradeCard({
      id: 'upg-solvent',
      name: 'Solvent Oven',
      cost: 80,
      targetBusiness: 'Bakery',
      incomeBonus: 60,
    });
    const state = createPlacementScenario({
      coins: MAX_PLACEMENT_DEBT,
      hand: [business, upgrade],
      market: [],
    });

    playScenarioTurn(state, GreedyStrategy, RNG_SEED);

    expect(state.endReason).not.toBe('bankruptcy');
    expect(state.endReason).not.toBe('reputation_collapse');
    expect(state.resourceBank.coins).toBeGreaterThanOrEqual(-MAX_PLACEMENT_DEBT);
  });
});

// ── Positive-value behaviour is unchanged ───────────────────

describe('bounded risk: positive-value placements unchanged', () => {
  it('still places a clearly valuable business', () => {
    const business = valuableBusiness();
    const state = createPlacementScenario({ coins: 200, market: [business] });

    const action = choose(state);

    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });
});
