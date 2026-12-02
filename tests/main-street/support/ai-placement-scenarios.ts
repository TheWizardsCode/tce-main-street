/**
 * Main Street: seeded AI placement-scenario builder.
 *
 * Small, deterministic fixture factory for AI behaviour tests. A scenario is a
 * real `MainStreetState` produced by `setupMainStreetGame`, with its dealt
 * decision surface (hand, market row, street, decks) replaced by exactly the
 * cards the test names. Every other competing tier — Community Favour, banked
 * actions, staff, incidents — is neutralised so a test asserting "the AI
 * chooses X" cannot pass or fail by accident.
 *
 * Used by `tests/main-street/ai-placement-priority.test.ts` (parent epic
 * `MS-0MX5VC4C10071IW9`, AC1) and reusable for the follow-on slices
 * (business-in-hand maintenance, bounded risk, competitive mirror).
 *
 * This is test-support only: it is *not* Monte Carlo tooling and deliberately
 * constructs no games beyond the week-start state (`MS-0MX5VC4C10071IW9` scope
 * guard).
 *
 * @module tests/main-street/support/ai-placement-scenarios
 */

import {
  setupMainStreetGame,
  type MainStreetState,
} from '../../../src/MainStreetState';
import { executeAction, executeWeekStart } from '../../../src/MainStreetEngine';
import type { PlayerAction } from '../../../src/MainStreetEngine';
import type {
  BusinessCard,
  CommunitySpaceCard,
  EventCard,
  UpgradeCard,
} from '../../../src/MainStreetCards';

/** A card that can sit in the hand or the market row. */
export type ScenarioCard =
  | BusinessCard
  | CommunitySpaceCard
  | EventCard
  | UpgradeCard;

// ── Seeded RNG ──────────────────────────────────────────────

/**
 * Deterministic linear-congruential RNG.
 *
 * Mirrors the helper used across the Main Street AI suites so a scenario's
 * tie-breaks are reproducible without touching the engine's own seeded stream.
 */
export function makeScenarioRng(seed: number = 42): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0x100000000;
  };
}

// ── Card factories ──────────────────────────────────────────

/**
 * Build an income-producing business card with sane, minimal defaults.
 *
 * `cost`, `id` and `name` are required so every scenario names the card it
 * asserts on; everything else is an override.
 */
export function makeBusinessCard(
  overrides: Partial<BusinessCard> & Pick<BusinessCard, 'id' | 'name' | 'cost'>,
): BusinessCard {
  return {
    family: 'business',
    baseIncome: 100,
    synergyTypes: [],
    description: 'Scenario business.',
    maxLevel: 1,
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    ...overrides,
  } as BusinessCard;
}

/**
 * Build a community space card. Community spaces default to zero income so a
 * scenario only makes one valuable through explicit synergy / reputation.
 */
export function makeCommunitySpaceCard(
  overrides: Partial<CommunitySpaceCard> &
    Pick<CommunitySpaceCard, 'id' | 'name' | 'cost'>,
): CommunitySpaceCard {
  return {
    family: 'community-space',
    baseIncome: 0,
    ongoingCost: 0,
    synergyTypes: [],
    description: 'Scenario community space.',
    maxLevel: 1,
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    ...overrides,
  } as CommunitySpaceCard;
}

/** Build an upgrade card targeting `targetBusiness` at `requiredLevel`. */
export function makeUpgradeCard(
  overrides: Partial<UpgradeCard> &
    Pick<UpgradeCard, 'id' | 'name' | 'cost' | 'targetBusiness'>,
): UpgradeCard {
  return {
    family: 'upgrade',
    incomeBonus: 0,
    synergyRangeBonus: 0,
    description: 'Scenario upgrade.',
    requiredLevel: 0,
    ...overrides,
  } as UpgradeCard;
}

// ── Scenario builder ────────────────────────────────────────

/** Options accepted by {@link createPlacementScenario}. */
export interface PlacementScenarioOptions {
  /** Seed for the underlying game state (default `'ai-placement'`). */
  seed?: string;
  /** Starting coins (default 1000 — enough for the scenario cards). */
  coins?: number;
  /** Starting reputation (default 0, keeping the favour fallback value-free). */
  reputation?: number;
  /** Actions left this turn (default 1). */
  actionsRemaining?: number;
  /** Actions banked from earlier turns (default 0). */
  bankedActions?: number;
  /** Shared hand capacity (default 3). */
  maxHandSize?: number;
  /** Cards in hand, in order (default empty). */
  hand?: ScenarioCard[];
  /** Cards in the market row, in order (default empty). */
  market?: ScenarioCard[];
  /** Street slots from index 0 (default every slot empty). */
  street?: (BusinessCard | CommunitySpaceCard | null)[];
  /**
   * Marks the upgrade card with this id as moved to hand *this* turn, making
   * its apply a free same-week composite play (no action cost) — the
   * same-turn enabler the priority chain is allowed to prefer.
   */
  freeSameWeekUpgradeId?: string;
  /** Whether the once-per-turn Community Favour was already used (default true). */
  favourUsedThisTurn?: boolean;
}

/**
 * Build a week-start `MainStreetState` whose only visible decisions are the
 * scenario's cards.
 *
 * The builder wipes the dealt hand/market/decks, empties the street (or fills
 * the named slots), clears staff and discard state, zeroes reputation by
 * default, marks the Community Favour as used, and forces `MarketPhase` so the
 * legal-action enumeration is the ordinary market-phase set.
 *
 * The returned state is a fully functional `MainStreetState`: callers may pass
 * it straight to `GreedyStrategy.chooseAction`, `scoreAction` or
 * `enumerateLegalActions`.
 */
export function createPlacementScenario(
  options: PlacementScenarioOptions = {},
): MainStreetState {
  const state = setupMainStreetGame({ seed: options.seed ?? 'ai-placement' });
  executeWeekStart(state);

  const street = options.street ?? [];
  state.streetGrid = state.streetGrid.map((_, index) => street[index] ?? null);
  state.soldSlots = state.soldSlots.map(() => false);

  state.phase = 'MarketPhase';
  state.gameResult = 'playing';
  state.hand = [...(options.hand ?? [])];
  state.market = { cards: [...(options.market ?? [])] };
  state.decks = {
    business: [],
    communitySpace: [],
    event: [],
    upgrade: [],
    staff: [],
  };
  state.discards = {
    business: [],
    communitySpace: [],
    event: [],
    upgrade: [],
    staff: [],
  };
  state.discardPile = [];
  state.incidentDeck = [];
  state.staffCards = [];

  state.resourceBank.coins = options.coins ?? 1000;
  state.resourceBank.reputation = options.reputation ?? 0;
  state.actionsRemaining = options.actionsRemaining ?? 1;
  state.bankedActions = options.bankedActions ?? 0;
  state.maxHandSize = options.maxHandSize ?? 3;

  state.justMovedUpgradeCardId = options.freeSameWeekUpgradeId ?? null;
  state.justMovedEventCardId = null;
  state.businessPlacedThisTurn = false;
  state.favourUsedThisTurn = options.favourUsedThisTurn ?? true;
  state.peekUsedThisTurn = false;

  return state;
}

// ── Business-in-hand maintenance helpers (AC2) ───────────────

/**
 * How far above the seat's coin balance a business still counts as
 * *reachable* for hand maintenance: within this multiple of current coins the
 * AI will hold the card so it can place it once the shortfall is earned.
 *
 * The exact value is the contract between the hand-maintenance tests and the
 * implementation slice (`MS-0MX6024GT006M5N4`), so both read the same number.
 */
export const REACHABLE_BUSINESS_COST_MULTIPLE = 2;

/** Whether *card* is a business card (community spaces are not businesses). */
export function isBusinessCard(card: ScenarioCard): card is BusinessCard {
  return card.family === 'business';
}

/**
 * Whether a business card is affordable now, or *reachable* — within
 * {@link REACHABLE_BUSINESS_COST_MULTIPLE} times the seat's current coins.
 */
export function isReachableBusiness(
  state: MainStreetState,
  card: BusinessCard,
): boolean {
  const coins = state.resourceBank.coins;
  if (card.cost <= coins) return true;
  return coins > 0 && card.cost <= coins * REACHABLE_BUSINESS_COST_MULTIPLE;
}

/** Number of business cards held in hand. */
export function businessCardsInHand(state: MainStreetState): number {
  return (state.hand ?? []).filter(isBusinessCard).length;
}

/** Outcome of driving one AI turn to its end. */
export interface ScenarioTurnResult {
  /** Action types chosen, in order (including the final `end-turn`). */
  actions: string[];
  /** `move-to-hand` targets, so callers can see what was acquired. */
  movedToHand: string[];
  /** `play-business-from-hand` / `buy-business` targets. */
  placements: string[];
}

/**
 * Drive one complete AI turn: choose and execute actions until the strategy
 * returns `end-turn`.
 *
 * Uses the real engine (`executeAction`), so the returned action list is the
 * AI's behaviour, not a simulation of it.
 *
 * @param state    Scenario state (mutated in place, as the engine expects).
 * @param strategy Strategy under test.
 * @param seed     Tie-break RNG seed (default 7).
 */
export function playScenarioTurn(
  state: MainStreetState,
  strategy: { chooseAction: (s: MainStreetState, rng: () => number) => PlayerAction },
  seed: number = 7,
): ScenarioTurnResult {
  const rng = makeScenarioRng(seed);
  const actions: string[] = [];
  const movedToHand: string[] = [];
  const placements: string[] = [];
  for (let guard = 0; guard < 24; guard += 1) {
    const action = strategy.chooseAction(state, rng);
    actions.push(action.type);
    if (action.type === 'move-to-hand') movedToHand.push(action.cardId);
    if (action.type === 'buy-business') placements.push(action.cardId);
    if (action.type === 'play-business-from-hand') placements.push(`hand:${action.handIndex}`);
    if (action.type === 'end-turn') break;
    executeAction(state, action);
  }
  return { actions, movedToHand, placements };
}
