/**
 * Main Street: AI placement-first priority (parent epic `MS-0MX5VC4C10071IW9`, AC1)
 *
 * Executable definition of "business placement is the AI's default intent":
 * when an affordable business can legally be placed into an empty slot, the
 * heuristic AI places it **before** any action that does not itself enable a
 * placement that same turn.
 *
 * The scenarios are seeded `MainStreetState` fixtures built by
 * `./support/ai-placement-scenarios`, not game replays, so each case isolates
 * exactly one competing tier of the greedy priority chain.
 *
 * Red-phase cases
 * ---------------
 * The reorder they describe landed in `MS-0MX6022P6006VAMN`, so the cases are
 * active (`it`). They were authored red-phase as `it.fails` in the test-first
 * child `MS-0MX602225005MOP2`, which is how they proved the defect before the
 * implementation existed.
 *
 * @module tests/main-street/ai-placement-priority
 */

import { describe, it, expect } from 'vitest';

import {
  GreedyStrategy,
  BankingGreedyStrategy,
  enablesBusinessPlacement,
} from '../../src/MainStreetAiStrategy';
import { executeAction, type PlayerAction } from '../../src/MainStreetEngine';
import { setupMainStreetGame, type MainStreetState } from '../../src/MainStreetState';
import { MainStreetAiPlayer } from '../../src/MainStreetAiStrategy';
import { createPlacementScenario, makeBusinessCard, makeCommunitySpaceCard, makeUpgradeCard, makeScenarioRng } from './support/ai-placement-scenarios';

/** Seed used for every tie-break in this suite, so expectations are stable. */
const SCENARIO_RNG_SEED = 7;

/** Coins the AI starts with — comfortably more than every scenario card costs. */
const SCENARIO_COINS = 1000;

/**
 * An owned business on the street, so an upgrade card has a legal target.
 * Level 0 and `maxLevel: 2`, i.e. one upgrade application is available.
 */
function ownedBakery() {
  return makeBusinessCard({
    id: 'biz-bakery',
    name: 'Bakery',
    cost: 200,
    baseIncome: 150,
    maxLevel: 2,
    level: 0,
  });
}

function chooseWith(strategy: typeof GreedyStrategy, state: ReturnType<typeof createPlacementScenario>): PlayerAction {
  return strategy.chooseAction(state, makeScenarioRng(SCENARIO_RNG_SEED));
}

// ── Placement happens today ─────────────────────────────────

describe('placement-first priority: placement from hand', () => {
  it('plays an affordable business from hand rather than ending the turn', () => {
    const business = makeBusinessCard({ id: 'biz-grocer', name: 'Grocer', cost: 200, baseIncome: 200 });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, hand: [business] });

    const action = chooseWith(GreedyStrategy, state);

    // The slot is chosen by synergy scoring, so assert the action shape and
    // that it targets an empty slot rather than pinning the synergy winner.
    expect(action.type).toBe('play-business-from-hand');
    expect((action as { handIndex: number }).handIndex).toBe(0);
    expect(state.streetGrid[(action as { slotIndex: number }).slotIndex]).toBeNull();
  });

  it('buys an affordable business from the market when the hand is empty', () => {
    const business = makeBusinessCard({ id: 'biz-diner', name: 'Diner', cost: 300, baseIncome: 250 });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, market: [business] });

    const action = chooseWith(GreedyStrategy, state);

    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });
});

// ── Competing non-enabling actions (red-phase) ──────────────

describe('placement-first priority: non-enabling actions must not outrank a placement', () => {
  it('buys an affordable business before buying an upgrade', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery-oven',
      name: 'Bakery Oven',
      cost: 100,
      targetBusiness: 'Bakery',
      incomeBonus: 50,
    });
    const business = makeBusinessCard({ id: 'biz-florist', name: 'Florist', cost: 200, baseIncome: 200 });
    const state = createPlacementScenario({
      coins: SCENARIO_COINS,
      street: [ownedBakery()],
      market: [upgrade, business],
    });

    const action = chooseWith(GreedyStrategy, state);

    // The market row offers both tiers; the business is placeable this turn,
    // so it must win over the income upgrade (Priority 5).
    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });

  it('buys an affordable business before playing a held, action-costing upgrade', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery-sign',
      name: 'Bakery Sign',
      cost: 100,
      targetBusiness: 'Bakery',
      incomeBonus: 50,
    });
    const business = makeBusinessCard({ id: 'biz-cafe', name: 'Cafe', cost: 200, baseIncome: 200 });
    const state = createPlacementScenario({
      coins: SCENARIO_COINS,
      hand: [upgrade],
      street: [ownedBakery()],
      market: [business],
    });

    const action = chooseWith(GreedyStrategy, state);

    // The held upgrade is not a free same-week composite, so applying it
    // spends the day's action without enabling a placement.
    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });
});

// ── Same-turn enabler exception ─────────────────────────────

describe('placement-first priority: same-turn enablers may go first', () => {
  it('takes a free same-week upgrade apply ahead of a business placement', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery-chalkboard',
      name: 'Bakery Chalkboard',
      cost: 100,
      targetBusiness: 'Bakery',
      incomeBonus: 50,
    });
    const business = makeBusinessCard({ id: 'biz-newsagent', name: 'Newsagent', cost: 200, baseIncome: 200 });
    const state = createPlacementScenario({
      coins: SCENARIO_COINS,
      hand: [upgrade],
      street: [ownedBakery()],
      market: [business],
      // Moved to hand this turn: the apply costs no action, so it is a
      // same-turn enabler and is allowed ahead of the placement.
      freeSameWeekUpgradeId: upgrade.id,
    });

    const action = chooseWith(GreedyStrategy, state);

    expect(action.type).toBe('play-upgrade-from-hand');
    expect((action as { handIndex: number }).handIndex).toBe(0);
  });
});

// ── Enabler classification ──────────────────────────────────

describe('placement-first priority: enablesBusinessPlacement', () => {
  it('classifies a free same-week upgrade apply as an enabler', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery-lamp',
      name: 'Bakery Lamp',
      cost: 100,
      targetBusiness: 'Bakery',
      incomeBonus: 50,
    });
    const state = createPlacementScenario({
      hand: [upgrade],
      street: [ownedBakery()],
      freeSameWeekUpgradeId: upgrade.id,
    });

    expect(enablesBusinessPlacement(state, { type: 'play-upgrade-from-hand', handIndex: 0 })).toBe(true);
  });

  it('does not classify an action-costing upgrade apply as an enabler', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-bakery-till',
      name: 'Bakery Till',
      cost: 100,
      targetBusiness: 'Bakery',
      incomeBonus: 50,
    });
    const state = createPlacementScenario({ hand: [upgrade], street: [ownedBakery()] });

    expect(enablesBusinessPlacement(state, { type: 'play-upgrade-from-hand', handIndex: 0 })).toBe(false);
  });

  it('classifies a move-to-hand of an affordable business as an enabler only with a second action', () => {
    const business = makeBusinessCard({ id: 'biz-bakery-two', name: 'Second Bakery', cost: 200 });
    const oneAction = createPlacementScenario({ actionsRemaining: 1, market: [business] });
    const twoActions = createPlacementScenario({ actionsRemaining: 2, market: [business] });

    expect(enablesBusinessPlacement(oneAction, { type: 'move-to-hand', cardId: business.id })).toBe(false);
    expect(enablesBusinessPlacement(twoActions, { type: 'move-to-hand', cardId: business.id })).toBe(true);
  });

  it('does not classify a move-to-hand as an enabler when the hand is full', () => {
    const business = makeBusinessCard({ id: 'biz-bakery-three', name: 'Third Bakery', cost: 200 });
    const filler = makeBusinessCard({ id: 'biz-filler', name: 'Filler', cost: 10 });
    const state = createPlacementScenario({
      actionsRemaining: 2,
      maxHandSize: 1,
      hand: [filler],
      market: [business],
    });

    expect(enablesBusinessPlacement(state, { type: 'move-to-hand', cardId: business.id })).toBe(false);
  });

  it('does not classify an upgrade purchase or end-turn as an enabler', () => {
    const state = createPlacementScenario({ coins: SCENARIO_COINS, street: [ownedBakery()] });

    expect(enablesBusinessPlacement(state, { type: 'buy-upgrade', cardId: 'upg-any', targetSlot: 0 })).toBe(false);
    expect(enablesBusinessPlacement(state, { type: 'end-turn' })).toBe(false);
  });
});

// ── Acquisition gates still apply ───────────────────────────

describe('placement-first priority: acquisition gates preserved', () => {
  it('still rejects an unaffordable business with no income stream', () => {
    const business = makeBusinessCard({ id: 'biz-yacht', name: 'Yacht Broker', cost: 900 });
    const state = createPlacementScenario({ coins: 50, market: [business] });

    const action = chooseWith(GreedyStrategy, state);

    expect(action.type).not.toBe('move-to-hand');
  });

  it('still rejects an upgrade without an owned target', () => {
    const upgrade = makeUpgradeCard({
      id: 'upg-orphan',
      name: 'Orphan Upgrade',
      cost: 50,
      targetBusiness: 'Nonexistent Bakery',
      incomeBonus: 50,
    });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, market: [upgrade] });

    const action = chooseWith(GreedyStrategy, state);

    expect(action.type).not.toBe('move-to-hand');
  });
});

// ── Community-space gating is unchanged ─────────────────────

describe('placement-first priority: community-space gating unchanged', () => {
  it('does not buy a community space whose placement value is non-positive', () => {
    const space = makeCommunitySpaceCard({
      id: 'cs-library',
      name: 'Library',
      cost: 300,
      ongoingCost: 60,
    });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, market: [space] });

    const action = chooseWith(GreedyStrategy, state);

    // The action is legal — the card is affordable and there is an empty slot
    // — so this asserts the *scoring gate*, not the enumeration.
    expect(action.type).not.toBe('buy-business');
  });

  it('still buys an income-producing business (income placements unchanged)', () => {
    const business = makeBusinessCard({ id: 'biz-hardware', name: 'Hardware Store', cost: 300, baseIncome: 250 });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, market: [business] });

    const action = chooseWith(GreedyStrategy, state);

    expect(action.type).toBe('buy-business');
    expect((action as { cardId: string }).cardId).toBe(business.id);
  });
});

// ── Seeded replay of the new placement behaviour ────────────

/**
 * Play a whole game with *strategy* while recording every chosen action.
 *
 * The replay guarantee (`MS-0MX5VC4C10071IW9` AC5) is that the same seed plus
 * the same strategy yields the identical action sequence — recording the
 * sequence (not just the final state) is what makes a drift in the new
 * placement/banking paths visible.
 */
function recordGameActions(
  strategy: typeof GreedyStrategy,
  seed: string,
): { actions: PlayerAction[]; state: MainStreetState } {
  const actions: PlayerAction[] = [];
  const recording: typeof GreedyStrategy = {
    name: `recorded-${strategy.name}`,
    chooseAction(state, rng) {
      const action = strategy.chooseAction(state, rng);
      actions.push(action);
      return action;
    },
  };
  const state = setupMainStreetGame({ seed });
  new MainStreetAiPlayer(recording, makeScenarioRng(31)).playGame(state);
  return { actions, state };
}

describe('placement-first priority: seeded replay', () => {
  for (const strategy of [GreedyStrategy, BankingGreedyStrategy] as const) {
    it(`replays an identical action sequence for ${strategy.name}`, () => {
      const seed = `ai-placement-replay-${strategy.name}`;

      const first = recordGameActions(strategy, seed);
      const second = recordGameActions(strategy, seed);

      expect(JSON.stringify(first.actions)).toBe(JSON.stringify(second.actions));
      expect(first.actions.length).toBeGreaterThan(0);
      // The replay must exercise the new behaviour, not an empty path.
      expect(
        first.actions.some(
          a => a.type === 'buy-business' || a.type === 'play-business-from-hand',
        ),
      ).toBe(true);
    });
  }

  it('places businesses before upgrades inside a replayed turn', () => {
    const { actions } = recordGameActions(GreedyStrategy, 'ai-placement-replay-order');

    // Every replay must contain a placement; and when an upgrade purchase
    // appears, at least one placement precedes it somewhere in the game.
    const firstPlacement = actions.findIndex(
      a => a.type === 'buy-business' || a.type === 'play-business-from-hand',
    );
    const firstUpgrade = actions.findIndex(
      a => a.type === 'buy-upgrade' || a.type === 'play-upgrade-from-hand',
    );
    expect(firstPlacement).toBeGreaterThanOrEqual(0);
    if (firstUpgrade >= 0) {
      expect(firstPlacement).toBeLessThan(firstUpgrade);
    }
  });
});

// ── Determinism ─────────────────────────────────────────────

/** Drive a full turn, returning the chosen action sequence. */
function playOneTurn(
  strategy: typeof GreedyStrategy,
  state: ReturnType<typeof createPlacementScenario>,
): string[] {
  const rng = makeScenarioRng(SCENARIO_RNG_SEED);
  const sequence: string[] = [];
  for (let guard = 0; guard < 12; guard += 1) {
    const action = strategy.chooseAction(state, rng);
    sequence.push(action.type);
    if (action.type === 'end-turn') break;
    executeAction(state, action);
  }
  return sequence;
}

/** Two identical scenario states with tie-break-friendly duplicate values. */
function twoIdenticalTieBreakScenarios() {
  const options = {
    seed: 'ai-placement-determinism',
    coins: SCENARIO_COINS,
    hand: [
      makeBusinessCard({ id: 'biz-alpha', name: 'Alpha', cost: 200, baseIncome: 200 }),
      makeBusinessCard({ id: 'biz-beta', name: 'Beta', cost: 200, baseIncome: 200 }),
    ],
  };
  return [createPlacementScenario(options), createPlacementScenario(options)] as const;
}

describe('placement-first priority: determinism', () => {
  it('GreedyStrategy produces an identical action sequence for the same seed', () => {
    const [first, second] = twoIdenticalTieBreakScenarios();

    const firstSequence = playOneTurn(GreedyStrategy, first);
    const secondSequence = playOneTurn(GreedyStrategy, second);

    expect(firstSequence).toEqual(secondSequence);
    expect(firstSequence.length).toBeGreaterThan(0);
  });

  it('BankingGreedyStrategy produces an identical action sequence for the same seed', () => {
    const [first, second] = twoIdenticalTieBreakScenarios();

    const firstSequence = playOneTurn(BankingGreedyStrategy, first);
    const secondSequence = playOneTurn(BankingGreedyStrategy, second);

    expect(firstSequence).toEqual(secondSequence);
  });

  it('BankingGreedyStrategy still places a clearly valuable business from hand', () => {
    const business = makeBusinessCard({ id: 'biz-anchor', name: 'Anchor Store', cost: 200, baseIncome: 800 });
    const state = createPlacementScenario({ coins: SCENARIO_COINS, hand: [business] });

    const action = chooseWith(BankingGreedyStrategy, state);

    expect(action.type).toBe('play-business-from-hand');
  });
});
