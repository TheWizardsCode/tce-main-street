/**
 * Main Street: AI business-in-hand maintenance (parent epic `MS-0MX5VC4C10071IW9`, AC2)
 *
 * Placement-first priority is useless if the hand holds only upgrades and
 * events. This suite measures, over a **seeded scenario matrix** (several game
 * seeds × several market/hand configurations), that the heuristic AI either
 * places or acquires a business during its turn, or ends the turn holding at
 * least one business card, whenever an affordable or reachable business is
 * available and hand capacity permits.
 *
 * The matrix is driven through the real engine (`playScenarioTurn` executes the
 * chosen actions), so the assertions describe observable behaviour rather than
 * a simulated copy of the strategy.
 *
 * Red-phase history
 * -----------------
 * The upgrade-precedence cases were authored `it.fails` in the test-first child
 * (`MS-0MX6023XW000TEBP`): the acquisition tier ranked a market card by its
 * listed cost, so an eligible (but unaffordable) upgrade outscored a reachable
 * business and the AI ended the turn with no business. They are now active
 * (`it`) — `MS-0MX6024GT006M5N4` added the business-in-hand preference.
 *
 * @module tests/main-street/ai-business-in-hand
 */

import { describe, it, expect } from 'vitest';

import {
  GreedyStrategy,
  BankingGreedyStrategy,
  discardCandidates,
  enumerateLegalActions,
} from '../../src/MainStreetAiStrategy';
import {
  createPlacementScenario,
  makeBusinessCard,
  makeUpgradeCard,
  playScenarioTurn,
  businessCardsInHand,
} from './support/ai-placement-scenarios';

/** Seeds crossed with every configuration: the suite, not a single fixture. */
const SUITE_SEEDS = ['ac2-seed-a', 'ac2-seed-b', 'ac2-seed-c', 'ac2-seed-d'] as const;

/** Coins the seat starts with in the hand-maintenance scenarios. */
const SUITE_COINS = 100;

/** An owned business with income: establishes the income stream. */
function incomeSource() {
  return makeBusinessCard({
    id: 'biz-income-source',
    name: 'Income Source',
    cost: 40,
    baseIncome: 120,
  });
}

/** An affordable business the AI can buy and place immediately. */
function affordableBusiness() {
  return makeBusinessCard({
    id: 'biz-affordable',
    name: 'Affordable Cafe',
    cost: 60,
    baseIncome: 150,
  });
}

/**
 * A business the seat cannot buy yet but can reach within the horizon
 * (`REACHABLE_BUSINESS_COST_MULTIPLE` × coins).
 */
function reachableBusiness() {
  return makeBusinessCard({
    id: 'biz-reachable',
    name: 'Reachable Grocer',
    cost: 180,
    baseIncome: 260,
  });
}

/** An upgrade the seat may legally hold: it owns the target business. */
function eligibleUpgrade() {
  return makeUpgradeCard({
    id: 'upg-income-source',
    name: 'Income Source Extension',
    cost: 200,
    targetBusiness: 'Income Source',
    incomeBonus: 80,
  });
}

/** Outcome assertions shared by every "a business is available" scenario. */
function expectBusinessMaintained(
  result: ReturnType<typeof playScenarioTurn>,
  handBusinesses: number,
): void {
  const placedOrAcquired = result.placements.length > 0 || result.movedToHand.length > 0;
  expect(
    placedOrAcquired || handBusinesses > 0,
    `expected a business placed/acquired or held at end of turn; actions: ${result.actions.join(', ')}`,
  ).toBe(true);
}

// ── Affordable business available ───────────────────────────

describe('business-in-hand maintenance: affordable business available', () => {
  for (const seed of SUITE_SEEDS) {
    it(`places the affordable business (seed ${seed})`, () => {
      const state = createPlacementScenario({
        seed,
        coins: SUITE_COINS,
        street: [incomeSource()],
        market: [affordableBusiness()],
      });

      const result = playScenarioTurn(state, GreedyStrategy);

      expect(result.placements.length).toBe(1);
      expect(result.actions).toContain('buy-business');
      expectBusinessMaintained(result, businessCardsInHand(state));
    });
  }
});

// ── Reachable business competes with an upgrade ─────────────

describe('business-in-hand maintenance: reachable business beats an upgrade', () => {
  for (const seed of SUITE_SEEDS) {
    it(`acquires the reachable business rather than the upgrade (seed ${seed})`, () => {
      const state = createPlacementScenario({
        seed,
        coins: SUITE_COINS,
        street: [incomeSource()],
        market: [reachableBusiness(), eligibleUpgrade()],
      });

      const result = playScenarioTurn(state, GreedyStrategy);

      expect(result.movedToHand).toContain('biz-reachable');
      expect(result.movedToHand).not.toContain('upg-income-source');
      expectBusinessMaintained(result, businessCardsInHand(state));
    });
  }
});

// ── Business already in hand ────────────────────────────────

describe('business-in-hand maintenance: a held business is placed', () => {
  for (const seed of SUITE_SEEDS) {
    it(`places the held business (seed ${seed})`, () => {
      const state = createPlacementScenario({
        seed,
        coins: SUITE_COINS,
        hand: [affordableBusiness()],
        market: [],
      });

      const result = playScenarioTurn(state, GreedyStrategy);

      expect(result.actions).toContain('play-business-from-hand');
      expect(result.placements.length).toBe(1);
    });
  }
});

// ── Nothing available ───────────────────────────────────────

describe('business-in-hand maintenance: no business available', () => {
  for (const seed of SUITE_SEEDS) {
    it(`does not require holding a business (seed ${seed})`, () => {
      const state = createPlacementScenario({
        seed,
        coins: SUITE_COINS,
        street: [incomeSource()],
        market: [eligibleUpgrade()],
      });

      const result = playScenarioTurn(state, GreedyStrategy);

      // Nothing to hold: the AI is free to spend on the upgrade and end the
      // turn without a business card — the maintenance rule must not invent
      // an obligation it cannot satisfy.
      expect(result.actions).not.toContain('buy-business');
      expect(result.movedToHand).not.toContain('biz-affordable');
      expect(result.actions[result.actions.length - 1]).toBe('end-turn');
    });
  }
});

// ── Banking strategy mirrors the maintenance rule ───────────

describe('business-in-hand maintenance: BankingGreedy', () => {
  it('does not bank while an affordable business is placeable', () => {
    const state = createPlacementScenario({
      seed: 'ac2-banking',
      coins: SUITE_COINS,
      street: [incomeSource()],
      market: [affordableBusiness()],
    });

    const result = playScenarioTurn(state, BankingGreedyStrategy);

    expect(result.placements.length).toBe(1);
    expectBusinessMaintained(result, businessCardsInHand(state));
  });
});

// ── Discard protects the last business card ─────────────────

describe('business-in-hand maintenance: discard keeps the last business', () => {
  /** A hand of *size* cards with exactly *businesses* business cards. */
  function fullHand(businesses: number, size: number = 3) {
    const hand = [] as ReturnType<typeof makeBusinessCard>[];
    for (let i = 0; i < businesses; i += 1) {
      hand.push(makeBusinessCard({ id: `biz-${i}`, name: `Biz ${i}`, cost: 50 }));
    }
    for (let i = businesses; i < size; i += 1) {
      hand.push(
        makeUpgradeCard({
          id: `upg-${i}`,
          name: `Upg ${i}`,
          cost: 40,
          targetBusiness: 'Somewhere',
        }) as never,
      );
    }
    return hand;
  }

  it('excludes the last business card from the discard candidates', () => {
    const state = createPlacementScenario({ coins: SUITE_COINS, hand: fullHand(1) });
    const candidates = discardCandidates(state, enumerateLegalActions(state));

    expect(candidates.length).toBeGreaterThan(0);
    for (const candidate of candidates) {
      expect(state.hand[candidate.handIndex].family).not.toBe('business');
    }
  });

  it('keeps the business card as a candidate when it is the only card', () => {
    const state = createPlacementScenario({
      coins: SUITE_COINS,
      maxHandSize: 1,
      hand: fullHand(1, 1),
    });

    const candidates = discardCandidates(state, enumerateLegalActions(state));

    expect(candidates.map(a => state.hand[a.handIndex].family)).toEqual(['business']);
  });

  it('leaves both candidates when two businesses are held', () => {
    const state = createPlacementScenario({ coins: SUITE_COINS, hand: fullHand(2) });
    const candidates = discardCandidates(state, enumerateLegalActions(state));

    expect(candidates.length).toBe(3);
    expect(candidates.some(a => state.hand[a.handIndex].family === 'business')).toBe(true);
  });
});
