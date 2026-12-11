/**
 * Main Street: AI same-turn market→street acquisition premium parity
 * (MS-0MXAX1TY40051RS8).
 *
 * The AI seat's `buy-business` action used to buy a card from the market and
 * place it on the street in one action at the discounted listed cost. The
 * player's same-turn take-and-place is priced as a composite: with no action
 * left for the placement it costs a **+50% premium** and one action; on
 * Golden Mile 2-action weeks it costs the listed price plus the second action.
 *
 * This suite pins the corrected parity:
 *
 *  - the engine charges the same composite price/action cost as the player,
 *  - the enumeration gate, the score and the executed deduction all resolve
 *    the one applicable price (`computeBusinessAcquisitionPricing`),
 *  - the player's own paths keep their existing (listed-cost) pre-gates,
 *  - a two-action acquisition is atomic (rollback restores the exact budget),
 *  - the Monte Carlo harness planner inherits the same price.
 */
import { describe, it, expect } from 'vitest';

import { setupMainStreetGame, createCompetitiveState, type MainStreetState } from '../../src/MainStreetState';
import { executeWeekStart, executeAction, executeCompetitiveWeekStart } from '../../src/MainStreetEngine';
import { GRID_SIZE, type BusinessCard, type StaffCard } from '../../src/MainStreetCards';
import {
  computeBusinessAcquisitionPricing,
  computeBusinessPurchasePremium,
  computeEffectiveBusinessPurchaseCost,
} from '../../src/MainStreetStaffBuffs';
import { canPurchaseBusiness } from '../../src/MainStreetMarket';
import {
  scoreAction,
  scoreCompetitiveAction,
  aiPlanningHorizon,
  aiCompetitivePlanningHorizon,
  isPlacementRiskAffordable,
  isCompetitiveRiskAcceptable,
  getCompetitivePlayer,
} from '../../src/MainStreetAiStrategy';
import { buyAndPlaceBusinessCommand } from '../../src/MainStreetCommands';
import { chooseDemoGreedyActions } from '../../src/MainStreetMonteCarlo';
import { UndoRedoManager } from '@core-engine/UndoRedoManager';

// ── Fixtures ─────────────────────────────────────────────────

function makeBiz(overrides: Partial<BusinessCard> = {}): BusinessCard {
  return {
    family: 'business',
    id: 'biz-premium',
    name: 'Bakery',
    cost: 300,
    baseIncome: 230,
    synergyTypes: [],
    upgradePath: 'Bakery',
    maxLevel: 2,
    description: 'Test bakery.',
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    ongoingCost: 0,
    appliedUpgrades: [],
    ...overrides,
  };
}

const DELIVERY_PURCHASE_DISCOUNT = 50;

/** A hired Delivery Driver employed at `employedAtSlot`. */
function employedDriver(employedAtSlot: number): StaffCard {
  return {
    family: 'staff',
    id: 'staff-delivery-premium',
    name: 'Delivery Driver',
    cost: 300,
    ongoingCost: 50,
    handSlotsAdded: 0,
    description: 'Reduces the purchase cost of any business placed adjacent to its own business by 50.',
    adjacencyPurchaseDiscount: DELIVERY_PURCHASE_DISCOUNT,
    allowedBusinessTypes: ['Food', 'Commerce'],
    employedAtSlot,
  };
}

/** A clean, deterministic state: empty street, market and hand. */
function baseState(seed: string): MainStreetState {
  const state = setupMainStreetGame({ seed });
  executeWeekStart(state, true);
  state.phase = 'MarketPhase';
  state.streetGrid = new Array(GRID_SIZE).fill(null);
  state.market.cards = [];
  state.hand = [];
  state.staffCards = [];
  state.resourceBank.coins = 100000;
  state.resourceBank.reputation = 0;
  state.bankedActions = 0;
  return state;
}

/**
 * State with a Delivery Driver employed at slot 2. Slot 1 is adjacent (its
 * placement cost is discounted by 50); slot 9 is distant.
 */
function stateWithDriver(seed: string): MainStreetState {
  const state = baseState(seed);
  const employer = makeBiz({ id: 'biz-driver-employer', name: 'Grocery' });
  state.streetGrid[2] = employer;
  const driver = employedDriver(2);
  state.staffCards.push(driver);
  employer.employedStaff = [driver];
  return state;
}

const ADJACENT_SLOT = 1;
const DISTANT_SLOT = 9;

/** Reads the coin price an `executeAction` acquisition actually charged. */
function acquisitionOf(state: MainStreetState, cardId: string, slotIndex: number): number {
  const before = state.resourceBank.coins;
  executeAction(state, { type: 'buy-business', cardId, slotIndex });
  return before - state.resourceBank.coins;
}

// ── AC 1: the AI pays the same-turn composite price ──────────

describe('AI buy-business charges the player same-turn composite', () => {
  it('with ≥ 2 actions: consumes 2 actions and charges the discount-first listed cost', () => {
    const state = baseState('prem-two-actions');
    const biz = makeBiz({ cost: 300 });
    state.market.cards = [biz];
    state.actionsRemaining = 2;

    const charged = acquisitionOf(state, biz.id, DISTANT_SLOT);

    expect(charged).toBe(300);
    expect(state.actionsRemaining).toBe(0);
    expect(state.streetGrid[DISTANT_SLOT]?.id).toBe(biz.id);
  });

  it('with exactly 1 action: consumes 1 action and charges the +50% premium', () => {
    const state = baseState('prem-one-action');
    const biz = makeBiz({ cost: 300 });
    state.market.cards = [biz];
    state.actionsRemaining = 1;

    const charged = acquisitionOf(state, biz.id, DISTANT_SLOT);

    expect(charged).toBe(Math.ceil(300 * 1.5 * 2) / 2); // 450
    expect(state.actionsRemaining).toBe(0);
    expect(state.streetGrid[DISTANT_SLOT]?.id).toBe(biz.id);
  });

  it('applies the Delivery Driver discount before the premium (discount-first)', () => {
    const state = stateWithDriver('prem-discount');
    const biz = makeBiz({ cost: 300 });
    state.market.cards = [biz];
    state.actionsRemaining = 1;

    const expected = computeBusinessPurchasePremium(state, 300, ADJACENT_SLOT);
    const charged = acquisitionOf(state, biz.id, ADJACENT_SLOT);

    expect(computeEffectiveBusinessPurchaseCost(state, 300, ADJACENT_SLOT)).toBe(250);
    expect(expected).toBe(375);
    expect(charged).toBe(expected);
  });
});

// ── AC 2: one applicable-price source of truth ───────────────

describe('gate, score and executed deduction resolve the same applicable price', () => {
  const cases: Array<{
    label: string;
    actions: number;
    slot: number;
    driver: boolean;
    expected: number;
  }> = [
    { label: '2 actions, no discount', actions: 2, slot: DISTANT_SLOT, driver: false, expected: 300 },
    { label: '1 action, no discount', actions: 1, slot: DISTANT_SLOT, driver: false, expected: 450 },
    { label: '2 actions, driver discount', actions: 2, slot: ADJACENT_SLOT, driver: true, expected: 250 },
    { label: '1 action, driver discount', actions: 1, slot: ADJACENT_SLOT, driver: true, expected: 375 },
  ];

  it.each(cases)('$label: price $expected', ({ actions, slot, driver, expected }) => {
    const state = driver ? stateWithDriver(`prem-case-${actions}`) : baseState(`prem-case-${actions}`);
    const biz = makeBiz({ cost: 300 });
    state.market.cards = [biz];
    state.actionsRemaining = actions;

    // The single resolver: price + action cost.
    const pricing = computeBusinessAcquisitionPricing(state, 300, slot, actions);
    expect(pricing.price).toBe(expected);
    expect(pricing.actions).toBe(actions === 1 ? 1 : 2);

    // Gate: one coin short is illegal, exact price is legal.
    state.resourceBank.coins = expected - 1;
    expect(canPurchaseBusiness(state, biz.id, slot, { actionsRemaining: actions }).legal).toBe(false);
    state.resourceBank.coins = expected;
    expect(canPurchaseBusiness(state, biz.id, slot, { actionsRemaining: actions }).legal).toBe(true);

    // Score: no neighbours, so the business score is income × horizon − price.
    const horizon = aiPlanningHorizon(state);
    const score = scoreAction(state, { type: 'buy-business', cardId: biz.id, slotIndex: slot });
    expect(score).toBeCloseTo((biz.baseIncome) * horizon - expected, 6);

    // Charge: the executed deduction is exactly the resolved price.
    state.resourceBank.coins = 100000;
    const charged = acquisitionOf(state, biz.id, slot);
    expect(charged).toBe(expected);
  });

  it('the risk helper is fed the applicable price (premium differs from listed)', () => {
    const state = baseState('prem-risk');
    // 350 coins: listed leaves 50 (at the liquidity floor), premium leaves −100.
    state.resourceBank.coins = 350;
    expect(isPlacementRiskAffordable(state, 300)).toBe(true);
    expect(isPlacementRiskAffordable(state, 450)).toBe(false);
  });

  it('the competitive risk helper is fed the applicable price', () => {
    const state = createCompetitiveState({ seed: 'prem-comp-risk', playerCount: 2 });
    executeCompetitiveWeekStart(state);
    const player = getCompetitivePlayer(state, 0);
    expect(player).toBeTruthy();
    player!.coins = 350;
    player!.hand = [];
    const card = makeBiz({ cost: 300 });
    expect(isCompetitiveRiskAcceptable(state, player!, card, 0, 300)).toBe(true);
    expect(isCompetitiveRiskAcceptable(state, player!, card, 0, 450)).toBe(false);
  });

  it('the competitive scorer subtracts the applicable price', () => {
    const state = createCompetitiveState({ seed: 'prem-comp-score', playerCount: 2 });
    executeCompetitiveWeekStart(state);
    state.streetGrid = new Array(GRID_SIZE).fill(null);
    const biz = makeBiz({ cost: 300, baseIncome: 100 });
    state.market.cards = [biz];
    state.actionsRemaining = 1; // premium path
    const pricing = computeBusinessAcquisitionPricing(state, 300, DISTANT_SLOT, 1);
    const horizon = aiCompetitivePlanningHorizon(state, 0);
    const score = scoreCompetitiveAction(
      state,
      { type: 'buy-business', cardId: biz.id, slotIndex: DISTANT_SLOT } as any,
      0,
    );
    expect(score).toBeCloseTo(100 * horizon - pricing.price, 6);
  });
});

// ── AC 3: player pre-gates are unchanged ─────────────────────

describe('player paths keep their listed-cost pre-gate', () => {
  it('canPurchaseBusiness without an action budget still checks the listed cost', () => {
    const state = baseState('prem-player-gate');
    const biz = makeBiz({ cost: 300 });
    state.market.cards = [biz];
    state.actionsRemaining = 1;
    // 300 coins: the player's drag is admitted by the listed-cost pre-gate; the
    // drag's own composite check rejects it separately. The unflagged gate must
    // not start charging the AI premium (byte-for-byte player behaviour).
    state.resourceBank.coins = 300;
    expect(canPurchaseBusiness(state, biz.id, DISTANT_SLOT).legal).toBe(true);
    // The AI/price-aware variant does charge the premium.
    expect(
      canPurchaseBusiness(state, biz.id, DISTANT_SLOT, { actionsRemaining: 1 }).legal,
    ).toBe(false);
  });
});

// ── AC 2 (regression): AI vs player parity from identical state ──

describe('AI acquisition matches the player same-turn composite', () => {
  function seedParityState(seed: string, actions: number, banked: number): MainStreetState {
    const state = baseState(seed);
    state.market.cards = [makeBiz({ id: 'biz-parity', cost: 300 })];
    state.actionsRemaining = actions;
    state.bankedActions = banked;
    return state;
  }

  it.each([
    { label: '1 action', actions: 1, banked: 0 },
    { label: '2 actions', actions: 2, banked: 0 },
    { label: '2 actions with a banked action', actions: 2, banked: 1 },
  ])('$label: identical coins, actions and banked', ({ actions, banked }) => {
    const aiState = seedParityState(`parity-ai-${actions}-${banked}`, actions, banked);
    const playerState = seedParityState(`parity-player-${actions}-${banked}`, actions, banked);

    // AI path: the engine action.
    executeAction(aiState, { type: 'buy-business', cardId: 'biz-parity', slotIndex: 0 });

    // Player path: the drag composite resolves the same decision.
    const premiumApplies = playerState.actionsRemaining <= 1;
    const priceOverride = premiumApplies ? undefined : 300;
    const extraActions = premiumApplies ? 0 : 1;
    new UndoRedoManager().execute(
      buyAndPlaceBusinessCommand(playerState, 'biz-parity', 0, priceOverride, extraActions),
    );

    expect(aiState.resourceBank.coins).toBe(playerState.resourceBank.coins);
    expect(aiState.actionsRemaining).toBe(playerState.actionsRemaining);
    expect(aiState.bankedActions).toBe(playerState.bankedActions);
    expect(aiState.streetGrid[0]?.id).toBe(playerState.streetGrid[0]?.id);
    expect(aiState.actionsRemaining).toBe(0);
  });
});

// ── AC 5: action accounting and undo/redo ────────────────────

describe('two-action acquisition accounting is atomic and undoable', () => {
  it('restores both consumed actions and the banked decrement when the placement throws', () => {
    const state = baseState('prem-rollback');
    state.market.cards = [makeBiz({ id: 'biz-rollback', cost: 300 })];
    state.actionsRemaining = 2;
    state.bankedActions = 1;
    // Target occupied → consume succeeds, placement throws.
    state.streetGrid[0] = makeBiz({ id: 'biz-occupied', cost: 0 });

    expect(() =>
      executeAction(state, { type: 'buy-business', cardId: 'biz-rollback', slotIndex: 0 }),
    ).toThrow();

    expect(state.actionsRemaining).toBe(2);
    expect(state.bankedActions).toBe(1);
  });

  it('a two-action composite is one undoable step: undo restores coins/actions/banked', () => {
    const state = baseState('prem-undo');
    state.market.cards = [makeBiz({ id: 'biz-undo', cost: 300 })];
    state.actionsRemaining = 2;
    state.bankedActions = 1;
    state.resourceBank.coins = 1000;

    const manager = new UndoRedoManager();
    manager.execute(buyAndPlaceBusinessCommand(state, 'biz-undo', 0, 300, 1));

    expect(state.resourceBank.coins).toBe(700);
    expect(state.actionsRemaining).toBe(0);
    expect(state.bankedActions).toBe(0);
    expect(state.streetGrid[0]?.id).toBe('biz-undo');

    manager.undo();
    expect(state.resourceBank.coins).toBe(1000);
    expect(state.actionsRemaining).toBe(2);
    expect(state.bankedActions).toBe(1);
    expect(state.streetGrid[0]).toBeNull();

    manager.redo();
    expect(state.resourceBank.coins).toBe(700);
    expect(state.actionsRemaining).toBe(0);
    expect(state.bankedActions).toBe(0);
    expect(state.streetGrid[0]?.id).toBe('biz-undo');
  });
});

// ── AC 6: Monte Carlo harness parity ─────────────────────────

describe('Monte Carlo legacy planner inherits the composite price', () => {
  it('does not plan an acquisition it cannot afford at the premium', () => {
    const state = baseState('mc-premium-1');
    state.market.cards = [makeBiz({ id: 'biz-mc', cost: 300 })];
    state.actionsRemaining = 1;

    state.resourceBank.coins = 449; // one short of the 450 premium
    const unaffordable = chooseDemoGreedyActions(state);
    expect(unaffordable.some(a => a.type === 'buy-business')).toBe(false);

    state.resourceBank.coins = 450;
    const affordable = chooseDemoGreedyActions(state);
    const buy = affordable.find(a => a.type === 'buy-business');
    expect(buy).toBeDefined();

    // Executing the planned acquisition records the premium deduction.
    executeAction(state, buy!);
    expect(state.resourceBank.coins).toBe(0);
    expect(state.actionsRemaining).toBe(0);
  });

  it('on a 2-action day plans the listed-cost composite and spends both actions', () => {
    const state = baseState('mc-premium-2');
    state.market.cards = [makeBiz({ id: 'biz-mc2', cost: 300 })];
    state.actionsRemaining = 2;
    state.resourceBank.coins = 300;

    const planned = chooseDemoGreedyActions(state);
    const buy = planned.find(a => a.type === 'buy-business');
    expect(buy).toBeDefined();

    executeAction(state, buy!);
    expect(state.resourceBank.coins).toBe(0);
    expect(state.actionsRemaining).toBe(0);
  });
});
