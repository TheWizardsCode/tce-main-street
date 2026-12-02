/**
 * Main Street: competitive mirror of placement-first and bounded risk
 * (parent epic `MS-0MX5VC4C10071IW9`, AC1/AC3 applied to competitive play)
 *
 * The competitive heuristic (`CompetitiveGreedyStrategy`) shares the
 * single-player priority chain in spirit, so the placement-first reorder and
 * the liquidity floor must mirror there too — otherwise the two AIs drift apart
 * (producer answer Q1 = C: both modes change).
 *
 * Seed-builder reuse: competitive states need owner-tagged slots and per-seat
 * wallets, which the single-player scenario builder does not model, so this
 * suite builds its own minimal board on top of `createCompetitiveState`.
 *
 * Red-phase history
 * -----------------
 * The upgrade-precedence and floor cases were authored `it.fails` in the
 * test-first child (`MS-0MX6026HS006WEG0`) and are now active (`it`):
 * `MS-0MX602708009IAZH` mirrored placement-first and bounded risk into the
 * competitive chain.
 *
 * @module tests/main-street/ai-competitive-placement
 */

import { describe, it, expect } from 'vitest';

import { createCompetitiveState, type MainStreetState } from '../../src/MainStreetState';
import { executeCompetitiveWeekStart } from '../../src/MainStreetEngine';
import {
  CompetitiveGreedyStrategy,
  MAX_PLACEMENT_DEBT,
  PLACEMENT_LIQUIDITY_FLOOR,
} from '../../src/MainStreetAiStrategy';
import { makeScenarioRng } from './support/ai-placement-scenarios';
import type { BusinessCard, UpgradeCard } from '../../src/MainStreetCards';

const RNG_SEED = 5;

function makeBusiness(
  overrides: Partial<BusinessCard> & Pick<BusinessCard, 'id' | 'name' | 'cost'>,
): BusinessCard {
  return {
    family: 'business',
    baseIncome: 200,
    synergyTypes: [],
    description: 'Competitive test business.',
    maxLevel: 2,
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    ongoingCost: 0,
    ...overrides,
  } as BusinessCard;
}

function makeUpgrade(
  overrides: Partial<UpgradeCard> & Pick<UpgradeCard, 'id' | 'name' | 'cost' | 'targetBusiness'>,
): UpgradeCard {
  return {
    family: 'upgrade',
    incomeBonus: 60,
    synergyRangeBonus: 0,
    description: 'Competitive test upgrade.',
    requiredLevel: 0,
    ...overrides,
  } as UpgradeCard;
}

/** Empty competitive board with seat 0 acting and a funded wallet. */
function emptyBoard(seed: string, coins = 1000): MainStreetState {
  const state = createCompetitiveState({ seed, playerCount: 2 });
  executeCompetitiveWeekStart(state);
  state.streetGrid = state.streetGrid.map(() => null);
  state.ownerTaggedGrid = state.ownerTaggedGrid!.map(() => ({ card: null, ownerId: null }));
  state.market.cards = [];
  state.hand = [];
  state.activePlayerId = 0;
  state.players![0].hand = [];
  state.players![0].coins = coins;
  return state;
}

/** Place a card owned by seat 0. */
function placeOwned(state: MainStreetState, card: BusinessCard, slot: number): void {
  state.streetGrid[slot] = card;
  state.ownerTaggedGrid![slot] = { card, ownerId: 0 };
}

function choose(state: MainStreetState) {
  return CompetitiveGreedyStrategy.chooseAction(state, makeScenarioRng(RNG_SEED));
}

// ── Placement-first ordering ────────────────────────────────

describe('competitive placement-first priority', () => {
  it('buys an affordable business before buying an upgrade', () => {
    const state = emptyBoard('comp-placement-order');
    placeOwned(state, makeBusiness({ id: 'own-bakery', name: 'Bakery', cost: 100 }), 0);
    const business = makeBusiness({ id: 'comp-florist', name: 'Florist', cost: 300 });
    state.market.cards = [
      makeUpgrade({ id: 'comp-upg', name: 'Oven', cost: 100, targetBusiness: 'Bakery' }),
      business,
    ];

    const action = choose(state);

    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });

  it('buys an affordable business before playing a held, action-costing upgrade', () => {
    const state = emptyBoard('comp-placement-hand');
    placeOwned(state, makeBusiness({ id: 'own-bakery-2', name: 'Bakery', cost: 100 }), 0);
    const upgrade = makeUpgrade({
      id: 'comp-upg-hand',
      name: 'Sign',
      cost: 100,
      targetBusiness: 'Bakery',
    });
    state.players![0].hand = [upgrade];
    state.market.cards = [makeBusiness({ id: 'comp-cafe', name: 'Cafe', cost: 300 })];

    const action = choose(state);

    expect(action.type).toBe('buy-business');
  });

  it('still places an affordable business from the seat hand', () => {
    const state = emptyBoard('comp-placement-from-hand');
    const business = makeBusiness({ id: 'own-cafe', name: 'Cafe', cost: 200, baseIncome: 400 });
    state.players![0].hand = [business];

    const action = choose(state);

    expect(action.type).toBe('play-business-from-hand');
  });
});

// ── Bounded risk mirror ─────────────────────────────────────

describe('competitive bounded risk', () => {
  it('refuses a non-positive-value placement that would breach the liquidity floor', () => {
    const state = emptyBoard('comp-floor', 100);
    state.market.cards = [
      makeBusiness({ id: 'comp-empty-unit', name: 'Empty Unit', cost: 100, baseIncome: 0 }),
    ];

    const action = choose(state);

    expect(action.type).not.toBe('buy-business');
    expect(state.players![0].coins - 100).toBeLessThan(PLACEMENT_LIQUIDITY_FLOOR);
  });

  it('allows a strong hand to spend through the floor down to zero', () => {
    const state = emptyBoard('comp-strong-hand', 100);
    state.players![0].hand = [
      makeBusiness({ id: 'comp-bakery', name: 'Bakery', cost: 100, baseIncome: 0 }),
      makeUpgrade({ id: 'comp-bakery-upg', name: 'Oven', cost: 80, targetBusiness: 'Bakery' }),
    ];

    const action = choose(state);

    expect(action.type).toBe('play-business-from-hand');
    expect(state.players![0].coins - 100).toBeGreaterThanOrEqual(-MAX_PLACEMENT_DEBT);
  });

  it('never offers staff actions to a competitive seat', () => {
    const state = emptyBoard('comp-no-staff');
    state.market.cards = [
      {
        family: 'staff',
        id: 'comp-staff',
        name: 'Manager',
        cost: 100,
        description: 'Test staff.',
        actionsPerTurn: 1,
      } as never,
    ];

    const action = choose(state);

    expect(action.type).not.toBe('hire-staff');
  });
});

// ── Determinism ─────────────────────────────────────────────

describe('competitive placement determinism', () => {
  it('produces the same action for the same seed and board', () => {
    const build = () => {
      const state = emptyBoard('comp-deterministic');
      state.market.cards = [
        makeBusiness({ id: 'comp-a', name: 'Alpha', cost: 200 }),
        makeBusiness({ id: 'comp-b', name: 'Beta', cost: 200 }),
      ];
      return state;
    };

    const first = choose(build());
    const second = choose(build());

    expect(first).toEqual(second);
  });
});
