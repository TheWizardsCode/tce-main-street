import { createSeededRng } from '@core-engine';
import { setupMainStreetGame, createCompetitiveState, seedToNumber, type MainStreetState } from './MainStreetState';
import { executeAction, executeWeekStart, executeCompetitiveWeekStart, endCompetitiveMarketTurn, resolveCompetitiveClosingPhases, resolveCompetitivePendingChoice, resolveCompetitivePendingPiggyback, processEndOfTurn, projectPiggybackEventReward, piggybackJoinFullyCost, resolvePendingLoanOffer, resolveCompetitiveLoanOffer, type PlayerAction } from './MainStreetEngine';
import { canPurchaseEvent, getAffordableBusinessCards, getAffordableUpgradeCards, getEmptySlots } from './MainStreetMarket';
import { computeBusinessAcquisitionPricing } from './MainStreetStaffBuffs';
import { GreedyStrategy, BankingGreedyStrategy, RandomStrategy, MainStreetAiPlayer, resolveAiEventChoice, bindCompetitiveSeat, restoreCompetitiveSeat, CompetitiveGreedyStrategy, decidePiggybackForAllSeats, type MainStreetAiStrategy } from './MainStreetAiStrategy';
import { DIFFICULTY_NAMES } from './MainStreetDifficulty';
import type { DifficultyName } from './MainStreetDifficulty';
import { getBaseTypeId, getEventTemplates } from './MainStreetCards';
import { getStorylineOptions } from './MainStreetStoryline';
import type { BusinessCard, CommunitySpaceCard, EventCard } from './MainStreetCardsTypes';
import type { RunPayoffRecord, StorylineThread } from './MainStreetStateTypes';
import { computeSynergyBonus } from './MainStreetAdjacencyScoring';
import { getSlotOwnerId } from './MainStreetAdjacencyOwner';
import {
  MainStreetTranscriptRecorder,
  setMainStreetRecorder,
  getMainStreetRecorder,
  type MainStreetTranscriptEvent,
} from './MainStreetTranscript';

/**
 * A single storyline event-choice decision captured during a Monte Carlo run.
 *
 * Derived from the harness's `event-choice` transcript records; the harness
 * enriches each record with the card's storyline grouping and the 1-based
 * depth of the event within its successor chain.
 */
export interface StorylineEventRecord {
  /** Event card instance ID (e.g. `'evt-tax-0'`). */
  eventId: string;
  /** Base event template ID with the serial suffix stripped (e.g. `'evt-tax'`). */
  baseEventId: string;
  /** Storyline grouping key (e.g. `'storyline-tax'`), or null when ungrouped. */
  storylineId: string | null;
  /** Choice made — the chosen option's label token (e.g. 'Accept', 'Reject', 'Grind through'). */
  choice: string;
  /** 1-based depth of this event within its successor chain (root = 1). */
  chainDepth: number;
  /** Turn on which the event was resolved. */
  turn: number;
  /** Base ID of the successor card queued by this choice, or null to end the chain. */
  successorId: string | null;
}

export interface MonteCarloRunSummary {
  seed: string;
  result: 'win' | 'loss';
  endReason: string;
  finalScore: number;
  finalCoins: number;
  turns: number;
  turnWhenGridHalf: number | null;
  turnWhenGridFull: number | null;
  noActionTurns: number;
  /** Card IDs purchased during the run (business, event, and upgrade cards). */
  cardsOwned: string[];
  /** Card IDs that appeared in the market (offered for purchase) across all turns. */
  marketOffers: string[];
  /**
   * Count of Community Favour `rep-to-coins` exchanges taken during the run
   * (CG-0MSTOATDQ005XDET / MS-0MUVB2ZES005V83Y). Optional for backward
   * compatibility with stored summaries and test fixtures predating the
   * counter; absent is treated as 0.
   */
  favourRepToCoinsUses?: number;
  /**
   * Count of Community Favour `coins-to-rep` exchanges taken during the run.
   * Optional for the same backward-compatibility reason as
   * {@link MonteCarloRunSummary.favourRepToCoinsUses}.
   */
  favourCoinsToRepUses?: number;
  /**
   * Number of `business`-family cards placed on the street during the run
   * (via `buy-business` or `play-business-from-hand`) — MS-0MUX8J9KJ005ZKDW.
   * Optional for backward compatibility with stored summaries and test
   * fixtures predating the counter; absent is treated as 0.
   */
  businessPlacements?: number;
  /**
   * Number of `community-space` cards placed on the street during the run
   * (via `buy-business` or `play-business-from-hand`) — MS-0MUX8J9KJ005ZKDW.
   * Optional for the same backward-compatibility reason as
   * {@link MonteCarloRunSummary.businessPlacements}.
   */
  communitySpacePlacements?: number;
  /**
   * Turn-by-turn economy history recorded after each economy mutation.
   * Each entry contains a sequence number (turn), coins, reputation, and score
   * at that point. Captured via EconomyLedger.getHistory() at run end.
   */
  economyHistory: Array<{ turn: number; coins: number; reputation: number; score: number }>;
  /**
   * Storyline event-choice decisions encountered during the run, in resolution
   * order (Phase 2 analytics data). Present only when the harness captured an
   * `event-choice` transcript; absent on legacy run summaries — the balance
   * engine's storyline metrics degrade gracefully to `null` in that case.
   */
  storylineEvents?: StorylineEventRecord[];
  /**
   * Card IDs of non-null slots on the street grid at the end of the run.
   * Optional for backward compatibility with stored summaries and test
   * fixtures predating the capture; absent is treated as an empty grid.
   * Populated as a single shallow copy of the non-null slot card IDs.
   */
  finalGrid?: string[];
  /**
   * Seeded storyline (arc) pool selected for the run at setup
   * (`state.storylinePool`), in draw order.
   *
   * Optional for backward compatibility with stored summaries and test
   * fixtures predating the Enhanced Storylines epic; absent means the run
   * summary carries no arc-pool capture and the thread metrics degrade to
   * `null`. Present (even empty) means the capture was wired for the batch.
   */
  storylinePool?: string[];
  /**
   * Persisted storyline threads at run end (`state.storylineThreads`), one
   * record per arc that opened. Captured as shallow copies so a summary can
   * never alias live engine state.
   *
   * Optional for the same backward-compatibility reason as
   * {@link MonteCarloRunSummary.storylinePool}; absent means the thread
   * metrics degrade to `null`.
   */
  storylineThreads?: StorylineThread[];
  /**
   * Run-scoped perks and burnout debuffs active at run end
   * (`state.runPayoffs`). Captured as shallow copies.
   *
   * Optional for the same backward-compatibility reason as
   * {@link MonteCarloRunSummary.storylinePool}; absent means the payoff
   * incidence metric degrades to `null`.
   */
  runPayoffs?: RunPayoffRecord[];
}

export interface MonteCarloMetrics {
  runs: number;
  wins: number;
  losses: number;
  winRate: number;
  medianScore: number;
  averageScore: number;
  averageCoinsPerTurn: number;
  averageTurns: number;
  averageNoActionTurns: number;
  averageTurnWhenGridHalf: number | null;
  averageTurnWhenGridFull: number | null;
  lossReasons: Record<string, number>;
  lossReasonRates: Record<string, number>;
}

export interface MonteCarloResult {
  metrics: MonteCarloMetrics;
  runs: MonteCarloRunSummary[];
}

export interface RunMonteCarloOptions {
  seeds: readonly string[];
  maxTurns?: number;
  strategy?: MonteCarloStrategy;
}

export type MonteCarloStrategy = 'market-greedy' | 'demo-greedy' | 'greedy' | 'banking-greedy' | 'random';

/** All available Monte Carlo strategies. */
export const ALL_STRATEGIES: readonly MonteCarloStrategy[] = [
  'market-greedy',
  'demo-greedy',
  'greedy',
  'banking-greedy',
  'random',
];

/** All available difficulty levels. */
export const ALL_DIFFICULTIES: readonly DifficultyName[] = DIFFICULTY_NAMES;

/**
 * Result of running Monte Carlo for a single strategy×difficulty combination.
 */
export interface CombinationResult {
  /** The strategy used for this combination. */
  strategy: MonteCarloStrategy;
  /** The difficulty level used for this combination. */
  difficulty: DifficultyName;
  /** Aggregate metrics across all runs. */
  metrics: MonteCarloMetrics;
  /** Per-run summaries for all seeds. */
  runs: MonteCarloRunSummary[];
}

/**
 * Options for `runAllCombinations()`.
 */
export interface RunAllCombinationsOptions {
  /** Seeds to run for each combination. */
  seeds: readonly string[];
  /** Max turns per seed (default: 60). */
  maxTurns?: number;
  /**
   * Optional filter: only run these strategies.
   * Defaults to all strategies if omitted.
   */
  strategies?: readonly MonteCarloStrategy[];
  /**
   * Optional filter: only run these difficulties.
   * Defaults to all difficulties if omitted.
   */
  difficulties?: readonly DifficultyName[];
}

function chooseMarketGreedyActions(state: MainStreetState): PlayerAction[] {
  const actions: PlayerAction[] = [];

  const emptySlots = getEmptySlots(state);
  const affordable = getAffordableBusinessCards(state);
  affordable.sort((a, b) => a.cost - b.cost);

  if (affordable.length > 0 && emptySlots.length > 0) {
    const card = affordable[0];
    const slot = emptySlots[0];
    // Gate on the same applicable composite price the engine will charge, so
    // the legacy planner never plans an acquisition it cannot afford (the run
    // loop swallows executeAction throws — MS-0MXAX1TY40051RS8).
    const pricing = computeBusinessAcquisitionPricing(
      state,
      card.cost,
      slot,
      state.actionsRemaining ?? 1,
    );
    if (state.resourceBank.coins >= pricing.price) {
      actions.push({ type: 'buy-business', cardId: card.id, slotIndex: slot });
    }
  }

  actions.push({ type: 'end-turn' });
  return actions;
}

/**
 * Legacy `demo-greedy` turn planner.
 *
 * Builds the whole turn's action list upfront, so it tracks the daily action
 * budget itself: every action it plans except `end-turn` consumes one action
 * (CG-0MSTOF1N5005PK2R / CG-0MT40HTYN008TJ6Q — `buy-upgrade` included, as the
 * headless equivalent of the same-week click composite). Once the budget is
 * committed the planner stops, so a plan can never over-commit actions that
 * the engine would then reject.
 *
 * Exported for budget-accounting tests.
 *
 * @param state Current game state (read-only by convention).
 * @returns The planned actions for this turn, always ending with `end-turn`.
 */
export function chooseDemoGreedyActions(state: MainStreetState): PlayerAction[] {
  const actions: PlayerAction[] = [];

  // Daily action budget available to this plan. Every planned action below
  // (except end-turn) spends one.
  let actionBudget = state.actionsRemaining ?? 1;
  const spendAction = (): boolean => {
    if (actionBudget <= 0) return false;
    actionBudget -= 1;
    return true;
  };

  const emptySlots = getEmptySlots(state);
  const affordable = getAffordableBusinessCards(state);
  affordable.sort((a, b) => a.cost - b.cost);

  for (const card of affordable) {
    if (emptySlots.length === 0) break;
    // Stop when no action remains; the composite resolves its price/action
    // cost from the remaining budget (premium at 1, listed + 2 at ≥ 2).
    if (actionBudget <= 0) break;
    const slot = emptySlots[0];
    const pricing = computeBusinessAcquisitionPricing(state, card.cost, slot, actionBudget);
    // Gate on the applicable price, not the listed cost — the legacy run loop
    // swallows executeAction throws, so an over-priced plan would otherwise be
    // silently skipped (MS-0MXAX1TY40051RS8).
    if (state.resourceBank.coins < pricing.price) break;
    if (actionBudget < pricing.actions) break;
    actionBudget -= pricing.actions;
    emptySlots.shift();
    actions.push({ type: 'buy-business', cardId: card.id, slotIndex: slot });
    break;
  }

  if ((state.hand ?? []).some(c => c.family === 'event') && spendAction()) {
    actions.push({ type: 'play-event' });
  }

  for (const card of state.market.cards) {
    if (card.family !== 'event') continue;
    const result = canPurchaseEvent(state, card.id);
    if (result.legal && spendAction()) {
      actions.push({ type: 'buy-event', cardId: card.id });
      break;
    }
  }

  const upgrades = getAffordableUpgradeCards(state);
  if (upgrades.length > 0 && actionBudget > 0) {
    const upg = upgrades[0];
    const matchSlot = state.streetGrid.findIndex(
      b => b !== null && b.upgradePath === upg.targetBusiness && b.level < b.maxLevel,
    );
    if (matchSlot >= 0 && spendAction()) {
      actions.push({ type: 'buy-upgrade', cardId: upg.id, targetSlot: matchSlot });
    }
  }

  actions.push({ type: 'end-turn' });
  return actions;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function chooseActionsForStrategy(state: MainStreetState, strategy: MonteCarloStrategy): PlayerAction[] {
  if (strategy === 'demo-greedy') {
    return chooseDemoGreedyActions(state);
  }
  return chooseMarketGreedyActions(state);
}

/**
 * Creates a `MainStreetAiPlayer` bound to the named strategy and a deterministic
 * RNG derived from the run seed.  Returns a `MainStreetAiPlayer` for the AI
 * strategies (`greedy`, `banking-greedy`, `random`), or `null` for legacy
 * harness strategies (`market-greedy`, `demo-greedy`) that use their own
 * action choosers.
 */
function createAiPlayerForStrategy(strategy: MonteCarloStrategy, seed: string): MainStreetAiPlayer | null {
  if (strategy === 'greedy') {
    return new MainStreetAiPlayer(GreedyStrategy, createSeededRng(seedToNumber(`${seed}-ai`)));
  }
  if (strategy === 'banking-greedy') {
    return new MainStreetAiPlayer(BankingGreedyStrategy, createSeededRng(seedToNumber(`${seed}-ai`)));
  }
  if (strategy === 'random') {
    return new MainStreetAiPlayer(RandomStrategy, createSeededRng(seedToNumber(`${seed}-ai`)));
  }
  return null;
}

/**
 * Derives enriched `StorylineEventRecord`s from captured `event-choice`
 * transcript events.
 *
 * Chain depth is reconstructed from the successor links implied by the
 * **compiled option model** (CSV `options` encoding or registry): an event
 * whose base ID matches the successor queued by the previous event of the same
 * storyline continues that chain (depth + 1); otherwise it starts a new chain
 * at depth 1. Storyline grouping is looked up from the static event templates.
 * Events are returned in resolution order.
 *
 * The transcript records only the chosen option's label, so the successor is
 * resolved by matching that label against the card's compiled options. A
 * single-candidate option names its successor directly; for a random
 * multi-candidate option the drawn successor is recovered from the next
 * resolved event of the same storyline (no new RNG draw, so a seeded run's
 * transcript and depth statistics are unchanged).
 */
function deriveStorylineEvents(
  events: readonly MainStreetTranscriptEvent[],
): StorylineEventRecord[] {
  const templateByBaseId = new Map<string, EventCard>();
  for (const template of getEventTemplates()) {
    templateByBaseId.set(getBaseTypeId(template.id), template);
  }

  const records: StorylineEventRecord[] = [];
  // Per-storyline expectation of the next chain card: its base ID and the
  // depth it should receive when it resolves.
  const expected = new Map<string, { baseId: string; depth: number }>();

  const choiceEvents = events.filter(
    (event): event is Extract<MainStreetTranscriptEvent, { type: 'event-choice' }> =>
      event.type === 'event-choice',
  );

  /** Candidate successor base ids for the option a given label selects. */
  const optionCandidates = (template: EventCard | undefined, choice: string): string[] => {
    if (!template) return [];
    let options;
    try {
      options = getStorylineOptions(template);
    } catch {
      return [];
    }
    const label = choice.trim().toLowerCase();
    const option = options.find(
      (candidate) => candidate.label.trim().toLowerCase() === label,
    );
    if (!option) return [];
    const successors =
      option.successorIds != null && option.successorIds.length > 0
        ? option.successorIds
        : option.successorId
          ? [option.successorId]
          : [];
    return successors.map((id) => getBaseTypeId(id));
  };

  for (let index = 0; index < choiceEvents.length; index++) {
    const event = choiceEvents[index];

    const baseEventId = getBaseTypeId(event.eventId);
    const template = templateByBaseId.get(baseEventId);
    const storylineId = template?.storylineId ?? null;
    const key = storylineId ?? baseEventId;

    const pending = expected.get(key);
    const chainDepth = pending && pending.baseId === baseEventId ? pending.depth : 1;

    const candidates = optionCandidates(template, event.option);
    let successorId: string | null = null;
    if (candidates.length === 1) {
      successorId = candidates[0];
    } else if (candidates.length > 1) {
      // Random candidate set: the drawn candidate is not recorded, so recover
      // it from the next resolved event of this storyline.
      for (let next = index + 1; next < choiceEvents.length; next++) {
        const nextEvent = choiceEvents[next];
        const nextBaseId = getBaseTypeId(nextEvent.eventId);
        const nextTemplate = templateByBaseId.get(nextBaseId);
        if ((nextTemplate?.storylineId ?? nextBaseId) !== key) continue;
        if (candidates.includes(nextBaseId)) successorId = nextBaseId;
        break;
      }
    }

    if (successorId) {
      expected.set(key, { baseId: successorId, depth: chainDepth + 1 });
    } else {
      expected.delete(key);
    }

    records.push({
      eventId: event.eventId,
      baseEventId,
      storylineId,
      choice: event.option,
      chainDepth,
      turn: event.turn,
      successorId,
    });
  }

  return records;
}

/**
 * Runs `body` with a temporary global transcript recorder installed so the
 * engine's `event-choice` events are captured, then restores the previous
 * recorder. Returns the body's result plus the captured transcript events.
 *
 * The transcript module is imported statically (it has no dependency back on
 * the harness), so the capture works in the bundled game, under `vite-node`,
 * and under Vitest alike — unlike the lazy `require` path used for the
 * `ai-action` events, which silently no-ops when `require` is unavailable.
 */
function withStorylineRecorder<T>(
  state: MainStreetState,
  body: () => T,
): { result: T; events: MainStreetTranscriptEvent[] } {
  const previous = getMainStreetRecorder();
  const recorder = new MainStreetTranscriptRecorder({
    week: state.week,
    year: state.year,
    turn: state.turn,
  });
  setMainStreetRecorder(recorder);

  try {
    const result = body();
    return { result, events: recorder.getTranscript().events };
  } finally {
    setMainStreetRecorder(previous);
  }
}

/**
 * Reduces a runtime card instance ID to its template ID.
 *
 * Deck construction appends an instance counter to the template ID
 * (`biz-spa` → `biz-spa-0`, `biz-spa-1`, …). `finalGrid` is consumed by
 * template-derived analytics (G4 synergy diversity), so it records the
 * template ID — strip the trailing `-<counter>` when present. Template IDs
 * that do not end in a counter are returned unchanged.
 */
function toTemplateCardId(cardId: string): string {
  return cardId.replace(/-\d+$/, '');
}

/**
 * Runs a single Monte Carlo seed to completion against the supplied state.
 *
 * Storyline `event-choice` transcript records are captured for the run and
 * enriched into `storylineEvents` on the returned summary (Phase 2 analytics).
 */
function simulateSeed(
  state: MainStreetState,
  seed: string,
  maxTurns: number,
  strategy: MonteCarloStrategy,
): MonteCarloRunSummary {
  const { result: loop, events } = withStorylineRecorder(state, () => {
    const aiPlayer = createAiPlayerForStrategy(strategy, seed);

    let turns = 0;
    let noActionTurns = 0;
    let turnWhenGridHalf: number | null = null;
    let turnWhenGridFull: number | null = null;
    /** Card IDs purchased during this run. */
    const cardsOwned: string[] = [];
    /** Set of card IDs seen in the market (across all turns). No duplicates. */
    const marketOfferSet = new Set<string>();
    /** Community Favour usage counters (CG-0MSTOATDQ005XDET). */
    let favourRepToCoinsUses = 0;
    let favourCoinsToRepUses = 0;
    /** Placement counters by card family (MS-0MUX8J9KJ005ZKDW). */
    let businessPlacements = 0;
    let communitySpacePlacements = 0;

    /** Records a Community Favour exchange against the right direction. */
    const trackFavour = (action: PlayerAction): void => {
      if (action.type !== 'community-favour') return;
      if (action.direction === 'rep-to-coins') favourRepToCoinsUses++;
      else favourCoinsToRepUses++;
    };

    /**
     * Counts a street placement by card family. Must be called *before*
     * `executeAction`, because a `play-business-from-hand` removes the card
     * from the hand as it places it.
     */
    const trackPlacement = (action: PlayerAction): void => {
      let family: string | undefined;
      if (action.type === 'buy-business') {
        family = state.market.cards.find(c => c.id === action.cardId)?.family;
      } else if (action.type === 'play-business-from-hand') {
        family = (state.hand ?? [])[action.handIndex]?.family;
      } else {
        return;
      }
      if (family === 'business') businessPlacements++;
      else if (family === 'community-space') communitySpacePlacements++;
    };

    while (state.gameResult === 'playing' && turns < maxTurns) {
      executeWeekStart(state);

      // Record all card IDs currently in the market as offers for this turn.
      for (const card of state.market.cards) {
        marketOfferSet.add(card.id);
      }

      let executedAction = false;

      if (aiPlayer !== null) {
        // AI strategy: choose actions one at a time until end-turn or game ends.
        let action = aiPlayer.chooseAction(state);
        while (action.type !== 'end-turn' && state.gameResult === 'playing') {
          // Track purchases before executing the action.
          if (action.type === 'buy-business' || action.type === 'buy-upgrade' || action.type === 'buy-event') {
            cardsOwned.push(action.cardId);
          }
          trackFavour(action);
          trackPlacement(action);
          executeAction(state, action);
          executedAction = true;
          // Record AI action in transcript (if recorder is present)
          try {
            // recordMainStreetEvent is imported lazily to avoid circular deps when not present
            const { recordMainStreetEvent } = require('./MainStreetTranscript');
            recordMainStreetEvent({ type: 'ai-action', turn: state.turn, strategy: aiPlayer.strategy.name, action });
          } catch (_) {
            // ignore if recorder not wired
          }
          action = aiPlayer.chooseAction(state);
        }
      } else {
        // Legacy harness strategies: plan a list of actions upfront.
        const planned = chooseActionsForStrategy(state, strategy);
        for (const action of planned) {
          if (action.type === 'end-turn') break;
          // Track purchases before executing the action.
          if (action.type === 'buy-business' || action.type === 'buy-upgrade' || action.type === 'buy-event') {
            cardsOwned.push(action.cardId);
          }
          try {
            trackFavour(action);
            trackPlacement(action);
            executeAction(state, action);
            executedAction = true;
          } catch {
            // Ignore illegal actions selected by legacy strategy.
          }
        }
      }

      if (!executedAction) {
        noActionTurns++;
      }

      const turnResult = processEndOfTurn(state);
      // Bankruptcy bailout (MS-0MVPWS9L9001PVXG): a pending offer is resolved
      // deterministically with the largest-option AI policy so the sim never
      // stalls. Simulations default to `loansEnabled: false`, so this is a
      // safety net for runs that opt into loans.
      if (state.pendingLoanOffer) {
        resolvePendingLoanOffer(state, turnResult);
      }
      // Dual-choice incident (CG-0MTSHG8RP008E128): resolve any pending choice
      // per the AI difficulty strategy so the sim never stalls.
      if (turnResult.choicePending) {
        resolveAiEventChoice(state);
      }
      // The resolved choice's closing tail can surface a bailout offer too.
      if (state.pendingLoanOffer) {
        resolvePendingLoanOffer(state);
      }
      turns++;

      const occupied = state.streetGrid.filter(slot => slot !== null).length;
      if (turnWhenGridHalf === null && occupied >= 5) {
        turnWhenGridHalf = turns;
      }
      if (turnWhenGridFull === null && occupied >= 10) {
        turnWhenGridFull = turns;
      }
    }

    return {
      turns,
      noActionTurns,
      turnWhenGridHalf,
      turnWhenGridFull,
      cardsOwned,
      marketOffers: [...marketOfferSet],
      favourRepToCoinsUses,
      favourCoinsToRepUses,
      businessPlacements,
      communitySpacePlacements,
    };
  });

  const result = state.gameResult === 'playing' ? 'loss' : state.gameResult;
  const endReason = state.gameResult === 'playing' ? 'max_turns_cap' : (state.endReason ?? 'unknown');

  return {
    seed,
    result,
    endReason,
    finalScore: state.finalScore,
    finalCoins: state.resourceBank.coins,
    turns: loop.turns,
    turnWhenGridHalf: loop.turnWhenGridHalf,
    turnWhenGridFull: loop.turnWhenGridFull,
    noActionTurns: loop.noActionTurns,
    cardsOwned: loop.cardsOwned,
    marketOffers: loop.marketOffers,
    favourRepToCoinsUses: loop.favourRepToCoinsUses,
    favourCoinsToRepUses: loop.favourCoinsToRepUses,
    businessPlacements: loop.businessPlacements,
    communitySpacePlacements: loop.communitySpacePlacements,
    economyHistory: [...state.ledger.getHistory()],
    storylineEvents: deriveStorylineEvents(events),
    finalGrid: state.streetGrid
      .filter((slot): slot is BusinessCard | CommunitySpaceCard => slot !== null)
      .map(card => toTemplateCardId(card.id)),
    storylinePool: [...state.storylinePool],
    storylineThreads: (state.storylineThreads ?? []).map(thread => ({ ...thread })),
    runPayoffs: (state.runPayoffs ?? []).map(payoff => ({ ...payoff })),
  };
}

function runSeed(seed: string, maxTurns: number, strategy: MonteCarloStrategy): MonteCarloRunSummary {
  // Headless simulations opt out of bank loans (parent AC8, epic
  // MS-0MVL6DZI0000F6CG): the flags default to `false` so existing Monte Carlo
  // and balance baselines stay byte-identical until a simulation opts in.
  return simulateSeed(setupMainStreetGame({ seed, loansEnabled: false }), seed, maxTurns, strategy);
}

/**
 * Default harness termination cap for Monte Carlo runs (CG-0MSLXJCHH001DLIO).
 *
 * This is a harness-only guard, not a game mechanic: default presets impose
 * no turn limit, so simulations need an explicit bound to terminate
 * deterministically. 60 turns is generous enough that market-greedy runs on
 * Medium reach a definite result (score threshold, bankruptcy, or reputation
 * collapse) before the cap; see the balance guardrail tests.
 */
const DEFAULT_MONTE_CARLO_MAX_TURNS = 60;

export function runMonteCarlo(options: RunMonteCarloOptions): MonteCarloResult {
  const maxTurns = options.maxTurns ?? DEFAULT_MONTE_CARLO_MAX_TURNS;
  const strategy = options.strategy ?? 'market-greedy';
  const runs = options.seeds.map(seed => runSeed(seed, maxTurns, strategy));

  const wins = runs.filter(run => run.result === 'win').length;
  const losses = runs.length - wins;

  const lossReasons: Record<string, number> = {};
  for (const run of runs) {
    if (run.result !== 'loss') continue;
    lossReasons[run.endReason] = (lossReasons[run.endReason] ?? 0) + 1;
  }

  const lossReasonRates: Record<string, number> = {};
  for (const [reason, count] of Object.entries(lossReasons)) {
    lossReasonRates[reason] = losses > 0 ? count / losses : 0;
  }

  const metrics = computeMetrics(runs);
  return { metrics, runs };
}

/**
 * Runs Monte Carlo simulations for all strategy×difficulty combinations
 * (default: 4 strategies × 3 difficulties = 12 combos).
 *
 * Accepts optional `strategies` and `difficulties` filters to run a subset.
 *
 * @param options  Seeds, max turns, and optional strategy/difficulty filters.
 * @returns Array of `CombinationResult` for each combination.
 */
export function runAllCombinations(options: RunAllCombinationsOptions): CombinationResult[] {
  const maxTurns = options.maxTurns ?? DEFAULT_MONTE_CARLO_MAX_TURNS;
  const strategies = options.strategies ?? ALL_STRATEGIES;
  const difficulties = options.difficulties ?? ALL_DIFFICULTIES;

  const results: CombinationResult[] = [];

  for (const strategy of strategies) {
    for (const difficulty of difficulties) {
      const runs = options.seeds.map(seed => runSeedWithDifficulty(seed, maxTurns, strategy, difficulty));
      const metrics = computeMetrics(runs);
      results.push({ strategy, difficulty, metrics, runs });
    }
  }

  return results;
}

/**
 * Runs a single seed with a specific difficulty preset.
 */
function runSeedWithDifficulty(
  seed: string,
  maxTurns: number,
  strategy: MonteCarloStrategy,
  difficulty: DifficultyName,
): MonteCarloRunSummary {
  // Loans off for every simulation run — see `runSeed` (parent AC8).
  return simulateSeed(
    setupMainStreetGame({ seed, difficulty, loansEnabled: false }),
    seed,
    maxTurns,
    strategy,
  );
}

/**
 * Computes aggregate metrics from an array of run summaries.
 * Extracted to share between `runMonteCarlo()` and `runAllCombinations()`.
 */
function computeMetrics(runs: MonteCarloRunSummary[]): MonteCarloMetrics {
  const wins = runs.filter(run => run.result === 'win').length;
  const losses = runs.length - wins;

  const lossReasons: Record<string, number> = {};
  for (const run of runs) {
    if (run.result !== 'loss') continue;
    lossReasons[run.endReason] = (lossReasons[run.endReason] ?? 0) + 1;
  }

  const lossReasonRates: Record<string, number> = {};
  for (const [reason, count] of Object.entries(lossReasons)) {
    lossReasonRates[reason] = losses > 0 ? count / losses : 0;
  }

  const metrics: MonteCarloMetrics = {
    runs: runs.length,
    wins,
    losses,
    winRate: runs.length > 0 ? wins / runs.length : 0,
    medianScore: median(runs.map(run => run.finalScore)),
    averageScore: average(runs.map(run => run.finalScore)),
    averageCoinsPerTurn: average(
      runs.map(run => (run.turns > 0 ? run.finalCoins / run.turns : 0)),
    ),
    averageTurns: average(runs.map(run => run.turns)),
    averageNoActionTurns: average(runs.map(run => run.noActionTurns)),
    averageTurnWhenGridHalf: average(
      runs.map(run => run.turnWhenGridHalf).filter((v): v is number => v !== null),
    ),
    averageTurnWhenGridFull: average(
      runs.map(run => run.turnWhenGridFull).filter((v): v is number => v !== null),
    ),
    lossReasons,
    lossReasonRates,
  };

  if (!runs.some(run => run.turnWhenGridHalf !== null)) {
    metrics.averageTurnWhenGridHalf = null;
  }
  if (!runs.some(run => run.turnWhenGridFull !== null)) {
    metrics.averageTurnWhenGridFull = null;
  }

  return metrics;
}

export function toCsv(runs: readonly MonteCarloRunSummary[]): string {
  const header = [
    'seed',
    'result',
    'endReason',
    'finalScore',
    'finalCoins',
    'turns',
    'turnWhenGridHalf',
    'turnWhenGridFull',
    'noActionTurns',
    'businessPlacements',
    'communitySpacePlacements',
  ];
  const rows = runs.map(run => [
    run.seed,
    run.result,
    run.endReason,
    String(run.finalScore),
    String(run.finalCoins),
    String(run.turns),
    run.turnWhenGridHalf === null ? '' : String(run.turnWhenGridHalf),
    run.turnWhenGridFull === null ? '' : String(run.turnWhenGridFull),
    String(run.noActionTurns),
    String(run.businessPlacements ?? 0),
    String(run.communitySpacePlacements ?? 0),
  ]);
  return [header.join(','), ...rows.map(row => row.join(','))].join('\n');
}

// ── Competitive head-to-head harness (CG-0MTIILDBB001F01S) ─────────
//
// Extends this module (never replaces): the single-player `runMonteCarlo` /
// `runAllCombinations` stay untouched (AC3). The head-to-head harness runs a
// shared-day competitive game per seed — every player alternates MarketPhases
// within each day (Option A), then the shared closing phases resolve once.
// Per-seed determinism comes from the state seed (deck/incident order) plus
// per-player seeded AI RNGs, so the same seed reproduces identical per-owner
// outcomes (AC1). Each seed's per-player summaries feed win/score
// distributions and per-player diagnostics (AC2). The harness is validated
// against the ownership-aware competitive AI (AC4) and is N-player-ready via
// a per-player strategy list (default head-to-head: player 0 vs 1).

/** Per-player outcome of a single competitive run. */
export interface CompetitivePlayerRunSummary {
  /** Owner index (index into the run's strategy list). */
  playerId: number;
  /** Outcome for this player within the run. */
  result: 'win' | 'loss' | 'draw';
  /** Final per-player score at run end. */
  finalScore: number;
  /** Final per-player coins. */
  finalCoins: number;
  /** Final per-player reputation. */
  finalReputation: number;
  /**
   * Why the player lost ('' for wins/draws): 'outraced' (opponent hit the
   * threshold first), 'eliminated' (the seat failed and was removed from
   * play), 'bankruptcy', 'reputation_collapse', 'max_turns_cap', or the
   * engine's endReason (e.g. 'turn_exhaustion').
   */
  lossReason: string;
  /**
   * Whether the seat was eliminated during the run (MS-0MUVQRDQ3004WIPE).
   * Eliminated seats are removed from rotation and their businesses closed;
   * their loss is attributed to the seat, never to a healthy survivor.
   */
  eliminated: boolean;
  /**
   * Piggyback trade tally for this seat (F7 balance evidence, epic
   * MS-0MUYC47EL005Z69H). Present only when the run was executed with a
   * harness that tallied the F3/F4 piggyback decisions — older stored
   * summaries and fixtures predating the counter omit it, and the
   * pre-piggyback baseline harness reports no piggyback at all.
   */
  piggybackStats?: CompetitivePiggybackStats;
  /** Card IDs the player acquired (buy-business / buy-upgrade / buy-event). */
  cardsOwned: string[];
  /**
   * Opponent-benefit tally for this player's street placements
   * (MS-0MUZFVM86003IPSM). Records how much marginal synergy each placement
   * anchored for the acting seat versus other seats, so the ownership-aware
   * change can be measured before/after. Optional for backward compatibility
   * with stored summaries and fixtures predating the counter.
   */
  placementStats?: CompetitivePlacementStats;
}

/**
 * Per-player tally of the synergy a player's street placements anchored,
 * split by owner (MS-0MUZFVM86003IPSM).
 *
 * A placement "confers net benefit on opponents" when the marginal synergy it
 * anchors for other seats' businesses exceeds the synergy it anchors for the
 * acting seat's own businesses (`opponentSynergyAnchored > ownSynergyAnchored`
 * for that placement). The headline evidence metric is the rate of such
 * placements, overall and for community spaces specifically.
 */
export interface CompetitivePlacementStats {
  /** Total street placements (business-family + community-space). */
  placements: number;
  /** Business-family placements. */
  businessPlacements: number;
  /** Community-space placements. */
  communitySpacePlacements: number;
  /** Total marginal synergy anchored for the acting seat's own businesses. */
  ownSynergyAnchored: number;
  /** Total marginal synergy anchored for other seats' businesses. */
  opponentSynergyAnchored: number;
  /** Placements whose anchored opponent synergy exceeded their own synergy. */
  opponentBeneficialPlacements: number;
  /** Placements whose anchored opponent synergy was positive. */
  opponentTouchedPlacements: number;
  /** Business-family placements with `opponent > own`. */
  businessOpponentBeneficialPlacements: number;
  /** Community-space placements with `opponent > own`. */
  communitySpaceOpponentBeneficialPlacements: number;
}

/** A zeroed {@link CompetitivePlacementStats} tally. */
export function emptyCompetitivePlacementStats(): CompetitivePlacementStats {
  return {
    placements: 0,
    businessPlacements: 0,
    communitySpacePlacements: 0,
    ownSynergyAnchored: 0,
    opponentSynergyAnchored: 0,
    opponentBeneficialPlacements: 0,
    opponentTouchedPlacements: 0,
    businessOpponentBeneficialPlacements: 0,
    communitySpaceOpponentBeneficialPlacements: 0,
  };
}

/**
 * Per-player tally of piggyback trade in the competitive harness (F7 balance
 * evidence, epic MS-0MUYC47EL005Z69H).
 *
 * Counts how often the seat was offered the piggyback decision on eligible
 * organiser events, whether it upgraded to the full 100% tier (paying the
 * 150% charge), and the coin/reputation that flowed through the mechanic —
 * the inputs needed to attribute before/after win-rate drift and to detect
 * economy runaway from stacked 100%-reward participation.
 *
 * The tally is additive and consumes no RNG (the decision policy is the
 * deterministic F4 `decidePiggyback`), so instrumenting the harness never
 * changes seeded outcomes. Every field is a non-negative count/sum across
 * the whole run; `joins + freeRides === decisions` always holds.
 */
export interface CompetitivePiggybackStats {
  /** Join-fully decisions the seat was offered (one per eligible event). */
  decisions: number;
  /** Decisions resolved by upgrading to the full tier (paid 150%). */
  joins: number;
  /** Decisions kept on the automatic 50% free-ride. */
  freeRides: number;
  /** Coins the seat paid in total for join-fully charges. */
  coinsSpent: number;
  /** Coins the seat received from piggyback rewards (free-ride + join). */
  coinsEarned: number;
  /** Reputation the seat received from piggyback rewards. */
  reputationEarned: number;
  /** Sum of the acting players' paid costs the decisions were based on. */
  paidCostTotal: number;
}

/** A zeroed {@link CompetitivePiggybackStats} tally. */
export function emptyCompetitivePiggybackStats(): CompetitivePiggybackStats {
  return {
    decisions: 0,
    joins: 0,
    freeRides: 0,
    coinsSpent: 0,
    coinsEarned: 0,
    reputationEarned: 0,
    paidCostTotal: 0,
  };
}

/** Marginal synergy a single placement anchors, split by owner. */
export interface PlacementBenefit {
  /** Synergy anchored for the acting seat's own businesses. */
  own: number;
  /** Synergy anchored for every other seat's businesses. */
  opponent: number;
}

/**
 * Measures the marginal synergy a just-executed placement anchors for its
 * neighbouring businesses, attributed to the acting seat or to another seat.
 *
 * `beforeGrid` must be a shallow copy of the street taken *before* the
 * placement; `state.streetGrid` must already contain the placed card. Each
 * neighbour's `computeSynergyBonus` is diffed before/after — exactly the
 * ownership-agnostic delta the competitive scores net against — and the gain
 * is bucketed with `getSlotOwnerId(state, i)` so only the acting seat counts
 * as `own` (MS-0MUZFVM86003IPSM evidence instrumentation; no RNG, pure read).
 *
 * @param state          Current state (post-placement; read-only).
 * @param beforeGrid     Street grid before the placement.
 * @param slotIndex      Slot the card was placed into (excluded from the diff).
 * @param actingPlayerId Seat that made the placement.
 * @returns `{ own, opponent }` marginal anchored synergy.
 */
export function measurePlacementBenefit(
  state: MainStreetState,
  beforeGrid: (BusinessCard | CommunitySpaceCard | null)[],
  slotIndex: number,
  actingPlayerId: number,
): PlacementBenefit {
  const afterGrid = state.streetGrid;
  const soldSlots = state.soldSlots ?? [];
  const gridDims =
    state.streetGridCols && state.streetGridRows
      ? { cols: state.streetGridCols, rows: state.streetGridRows }
      : undefined;
  const bonusPerNeighbor = state.config.synergyBonusPerNeighbor;

  let own = 0;
  let opponent = 0;
  for (let i = 0; i < afterGrid.length; i++) {
    if (i === slotIndex || !afterGrid[i]) continue;
    const before = computeSynergyBonus(beforeGrid, i, bonusPerNeighbor, soldSlots, gridDims);
    const after = computeSynergyBonus(afterGrid, i, bonusPerNeighbor, soldSlots, gridDims);
    const gain = after - before;
    if (gain <= 0) continue;
    if (getSlotOwnerId(state, i) === actingPlayerId) own += gain;
    else opponent += gain;
  }
  return { own, opponent };
}

/**
 * Folds one measured placement into a player's {@link CompetitivePlacementStats}.
 * Internal harness helper; shared by the competitive head-to-head loop.
 */
function recordPlacementBenefit(
  stats: CompetitivePlacementStats,
  state: MainStreetState,
  beforeGrid: (BusinessCard | CommunitySpaceCard | null)[],
  slotIndex: number,
  actingPlayerId: number,
  family: 'business' | 'community-space',
): void {
  const { own, opponent } = measurePlacementBenefit(
    state,
    beforeGrid,
    slotIndex,
    actingPlayerId,
  );
  stats.placements++;
  if (family === 'community-space') stats.communitySpacePlacements++;
  else stats.businessPlacements++;
  stats.ownSynergyAnchored += own;
  stats.opponentSynergyAnchored += opponent;
  if (opponent > 0) stats.opponentTouchedPlacements++;
  if (opponent > own) {
    stats.opponentBeneficialPlacements++;
    if (family === 'community-space') stats.communitySpaceOpponentBeneficialPlacements++;
    else stats.businessOpponentBeneficialPlacements++;
  }
}

/** Summary of a single competitive head-to-head run. */
export interface CompetitiveRunSummary {
  /** The seed this run was executed with. */
  seed: string;
  /** Winning owner index, or null on a draw / no winner. */
  winnerId: number | null;
  /** How the run ended: engine endReason, 'max_turns_cap', or 'unknown'. */
  endReason: string;
  /** Number of shared days executed before termination. */
  turns: number;
  /** Per-player summaries (length = playerCount). */
  players: CompetitivePlayerRunSummary[];
  /**
   * Card IDs of non-null slots on the shared street grid at the end of the
   * run. Optional for backward compatibility with stored summaries and test
   * fixtures predating the capture; absent is treated as an empty grid.
   */
  finalGrid?: string[];
}

/** Aggregate metrics for a single owner across a batch of seeds. */
export interface CompetitivePerPlayerMetrics {
  playerId: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  medianScore: number;
  averageScore: number;
  averageCoins: number;
  lossReasons: Record<string, number>;
  lossReasonRates: Record<string, number>;
}

/** Aggregate competitive metrics across all seeds. */
export interface CompetitiveMonteCarloMetrics {
  /** Number of seeds run. */
  runs: number;
  /** Number of runs that ended in a draw (tie at the turn cap). */
  draws: number;
  averageTurns: number;
  /** Distribution of run end reasons across all runs. */
  endReasons: Record<string, number>;
  /** Per-owner metrics (length = playerCount). */
  players: CompetitivePerPlayerMetrics[];
}

/** Result of a competitive Monte Carlo batch. */
export interface CompetitiveMonteCarloResult {
  metrics: CompetitiveMonteCarloMetrics;
  runs: CompetitiveRunSummary[];
}

/** Options for the competitive head-to-head harness. */
export interface RunCompetitiveMonteCarloOptions {
  /** Seeds to run. */
  seeds: readonly string[];
  /** Harness-only turn cap per run (default 40 shared days). */
  maxTurns?: number;
  /**
   * Strategy per player (length = playerCount). Defaults to
   * `CompetitiveGreedyStrategy` for every player.
   */
  strategies?: readonly MainStreetAiStrategy[];
  /** Number of players (default 2 — head-to-head; N>2 via longer list). */
  playerCount?: number;
}

/** Harness-only cap for competitive runs (see DEFAULT_MONTE_CARLO_MAX_TURNS). */
const DEFAULT_COMPETITIVE_MAX_TURNS = 40;

/**
 * Plays one shared day of alternating MarketPhases for every player, binding
 * each player's seat before acting so the engine executes against the correct
 * per-player wallet/hand, then restoring it. Ends with the final player's
 * MarketPhase advanced to InvestmentResolution (closing handled by caller).
 * Never throws on a stray AI/illegal action — the phase simply ends.
 */
function playCompetitiveMarketPhases(
  state: MainStreetState,
  strategies: readonly MainStreetAiStrategy[],
  rngs: readonly (() => number)[],
  cardsOwnedByPlayer: string[][],
  placementStatsByPlayer: CompetitivePlacementStats[],
): void {
  executeCompetitiveWeekStart(state);
  const n = state.players!.length;
  for (let pid = 0; pid < n; pid++) {
    // Eliminated seats take no further MarketPhase (MS-0MUVQRBVI0015AB2).
    if (state.players![pid].eliminated) continue;
    state.activePlayerId = pid;
    let guard = 0;
    for (;;) {
      if (guard++ > 24) break; // defensive: never spin inside one phase
      bindCompetitiveSeat(state, pid);
      let action: PlayerAction;
      try {
        action = strategies[pid].chooseAction(state, rngs[pid]);
      } catch {
        action = { type: 'end-turn' };
      }
      if (action.type === 'end-turn') break;
      // Track acquisitions for the acting player.
      if (
        action.type === 'buy-business' ||
        action.type === 'buy-upgrade' ||
        action.type === 'buy-event'
      ) {
        cardsOwnedByPlayer[pid].push(action.cardId);
      }
      // Snapshot the street before a placement so the marginal synergy it
      // anchors can be attributed to owners after execution (MS-0MUZFVM86003IPSM).
      let placementFamily: 'business' | 'community-space' | null = null;
      let placementSlot = -1;
      let beforeGrid: (BusinessCard | CommunitySpaceCard | null)[] | null = null;
      if (action.type === 'buy-business' || action.type === 'play-business-from-hand') {
        const family =
          action.type === 'buy-business'
            ? state.market.cards.find(c => c.id === action.cardId)?.family
            : (state.hand ?? [])[action.handIndex]?.family;
        if (family === 'business' || family === 'community-space') {
          placementFamily = family;
          placementSlot = action.slotIndex;
          beforeGrid = [...state.streetGrid];
        }
      }
      try {
        executeAction(state, action);
      } catch {
        break; // illegal action — end this player's MarketPhase
      }
      if (placementFamily !== null && beforeGrid !== null) {
        recordPlacementBenefit(
          placementStatsByPlayer[pid],
          state,
          beforeGrid,
          placementSlot,
          pid,
          placementFamily,
        );
      }
      restoreCompetitiveSeat(state, pid);
      if (state.gameResult !== 'playing') break;
    }
    restoreCompetitiveSeat(state, pid);
    endCompetitiveMarketTurn(state);
  }
}

/**
 * Runs a single competitive head-to-head seed to completion.
 *
 * Day loop: alternating MarketPhases per player → shared closing phases
 * (Income/Incident/EndCheck). A dual-choice incident pauses the closing; it is
 * resolved via the difficulty policy and the closing completed through
 * `resolveCompetitivePendingChoice` so per-owner routing stays correct.
 *
 * @param seed       Run seed (drives decks, incidents, and per-player AI RNGs).
 * @param maxTurns   Harness cap on shared days.
 * @param strategies Strategy per player.
 * @param playerCount Number of players.
 * @returns The per-player run summary.
 */
export function runCompetitiveSeed(
  seed: string,
  maxTurns: number,
  strategies?: readonly MainStreetAiStrategy[],
  playerCount: number = 2,
): CompetitiveRunSummary {
  // Headless/simulation configs keep loans OFF (parent AC8
  // MS-0MVL6DZI0000F6CG): existing competitive balance baselines stay
  // byte-identical, and an elimination is never converted into a bailout by
  // the harness default. A simulation opts in explicitly if it wants loans.
  const state = createCompetitiveState({ seed, playerCount, loansEnabled: false });
  const resolvedStrategies: readonly MainStreetAiStrategy[] =
    strategies && strategies.length === playerCount
      ? strategies
      : Array.from({ length: playerCount }, () => CompetitiveGreedyStrategy);
  const rngs = resolvedStrategies.map((_, pid) =>
    createSeededRng(seedToNumber(`${seed}-comp-p${pid}`)),
  );
  const cardsOwnedByPlayer: string[][] = Array.from({ length: playerCount }, () => []);
  const placementStatsByPlayer: CompetitivePlacementStats[] = Array.from(
    { length: playerCount },
    () => emptyCompetitivePlacementStats(),
  );
  const piggybackStatsByPlayer: CompetitivePiggybackStats[] = Array.from(
    { length: playerCount },
    () => emptyCompetitivePiggybackStats(),
  );
  let turns = 0;

  while (state.gameResult === 'playing' && turns < maxTurns) {
    playCompetitiveMarketPhases(state, resolvedStrategies, rngs, cardsOwnedByPlayer, placementStatsByPlayer);
    let closing = resolveCompetitiveClosingPhases(state);
    if (closing.choicePending) {
      // Dual-choice incident: apply the AI policy and finish the shared-day
      // closing (per-owner routing retained).
      closing = resolveCompetitivePendingChoice(state) ?? closing;
    }
    if (closing.piggybackPending) {
      // F3/F4 piggyback (epic MS-0MUYC47EL005Z69H): an eligible organiser
      // event raised pending decisions; settle them via the deterministic F4
      // AI policy for EVERY seat (the harness drives seat 0 with an AI
      // strategy too) and finish the deferred closing so the sim never stalls.
      // The policy is wrapped to tally the piggyback trade (F7 balance
      // evidence): the tally is additive and consumes no RNG, so seeded
      // outcomes are unchanged by instrumenting.
      resolveCompetitivePendingPiggyback(state, (decision, st) => {
        const join = decidePiggybackForAllSeats(decision, st);
        const stats = piggybackStatsByPlayer[decision.seatId];
        if (stats) {
          stats.decisions += 1;
          stats.paidCostTotal += decision.paidCost;
          if (join) {
            stats.joins += 1;
            stats.coinsSpent += piggybackJoinFullyCost(decision.paidCost);
          } else {
            stats.freeRides += 1;
          }
          const reward = projectPiggybackEventReward(
            st,
            decision.event,
            decision.seatId,
            join ? 1.0 : 0.5,
          );
          stats.coinsEarned += reward.coins;
          stats.reputationEarned += reward.reputation;
        }
        return join;
      });
    }
    // Competitive seat bailout (MS-0MVPWSAMH005LV9R): a pending offer is
    // resolved deterministically with the largest-option AI policy so the sim
    // never stalls. Sim configs default loans off, so this is the opt-in
    // safety net; each pass resolves one seat's offer (bounded by seat count).
    for (let pass = 0; pass < playerCount + 1 && state.pendingLoanOffer; pass++) {
      closing = resolveCompetitiveLoanOffer(state, closing);
    }
    turns++;
  }

  const endReason =
    state.gameResult === 'playing' ? 'max_turns_cap' : (state.endReason ?? 'unknown');
  let winnerId = state.competitiveWinnerId ?? null;

  const players: CompetitivePlayerRunSummary[] = (state.players ?? []).map(p => {
    const pid = p.playerId;
    let result: 'win' | 'loss' | 'draw' = 'loss';
    let lossReason = endReason;
    const eliminated = p.eliminated === true;
    if (eliminated) {
      // An eliminated seat loses for its own reason — never inherit the
      // run-level (possibly another seat's) loss reason.
      result = 'loss';
      lossReason = 'eliminated';
    } else if (winnerId !== null) {
      result = pid === winnerId ? 'win' : 'loss';
      lossReason = pid === winnerId ? '' : 'outraced';
    } else if (state.gameResult === 'loss') {
      result = 'loss';
      lossReason =
        p.coins < 0
          ? 'bankruptcy'
          : state.turn > 1 && p.reputation <= 0
            ? 'reputation_collapse'
            : (state.endReason ?? 'unknown');
    } else {
      // Harness cap reached while still playing: highest score wins; a tie
      // for the lead is a draw.
      const scores = state.players!.map(x => x.score);
      const maxScore = Math.max(...scores);
      const leaders = state.players!.filter(x => x.score === maxScore);
      if (leaders.length === 1) {
        result = pid === leaders[0].playerId ? 'win' : 'loss';
        lossReason = pid === leaders[0].playerId ? '' : 'max_turns_cap';
        if (pid === leaders[0].playerId) winnerId = pid;
      } else if (leaders.some(x => x.playerId === pid)) {
        result = 'draw';
        lossReason = '';
      } else {
        result = 'loss';
        lossReason = 'max_turns_cap';
      }
    }
    return {
      playerId: pid,
      result,
      finalScore: p.score,
      finalCoins: p.coins,
      finalReputation: p.reputation,
      lossReason,
      eliminated,
      cardsOwned: cardsOwnedByPlayer[pid],
      placementStats: placementStatsByPlayer[pid],
      piggybackStats: piggybackStatsByPlayer[pid],
    };
  });

  return {
    seed,
    winnerId,
    endReason,
    turns,
    players,
    finalGrid: state.streetGrid
      .filter((slot): slot is BusinessCard | CommunitySpaceCard => slot !== null)
      .map(card => toTemplateCardId(card.id)),
  };
}

/**
 * Runs the competitive head-to-head Monte Carlo batch over `seeds` and
 * aggregates win/score distributions plus per-owner metrics (AC1/AC2).
 *
 * @param options Seeds, optional maxTurns, per-player strategies, playerCount.
 * @returns Per-run summaries plus aggregate per-owner metrics.
 */
export function runCompetitiveMonteCarlo(
  options: RunCompetitiveMonteCarloOptions,
): CompetitiveMonteCarloResult {
  const maxTurns = options.maxTurns ?? DEFAULT_COMPETITIVE_MAX_TURNS;
  const playerCount = options.playerCount ?? 2;
  const runs = options.seeds.map(seed =>
    runCompetitiveSeed(seed, maxTurns, options.strategies, playerCount),
  );
  return {
    metrics: computeCompetitiveMetrics(runs, playerCount),
    runs,
  };
}

/** Aggregates per-owner win/score/loss metrics over all runs. */
export function computeCompetitiveMetrics(
  runs: readonly CompetitiveRunSummary[],
  playerCount: number = 2,
): CompetitiveMonteCarloMetrics {
  const endReasons: Record<string, number> = {};
  for (const run of runs) {
    endReasons[run.endReason] = (endReasons[run.endReason] ?? 0) + 1;
  }

  const players: CompetitivePerPlayerMetrics[] = Array.from(
    { length: playerCount },
    (_, pid) => {
      const pRuns = runs.map(r => r.players[pid]).filter(r => r !== undefined);
      const wins = pRuns.filter(r => r.result === 'win').length;
      const losses = pRuns.filter(r => r.result === 'loss').length;
      const draws = pRuns.filter(r => r.result === 'draw').length;
      const lossReasons: Record<string, number> = {};
      for (const r of pRuns) {
        if (r.result !== 'loss') continue;
        lossReasons[r.lossReason] = (lossReasons[r.lossReason] ?? 0) + 1;
      }
      const lossReasonRates: Record<string, number> = {};
      for (const [reason, count] of Object.entries(lossReasons)) {
        lossReasonRates[reason] = losses > 0 ? count / losses : 0;
      }
      return {
        playerId: pid,
        wins,
        losses,
        draws,
        winRate: runs.length > 0 ? wins / runs.length : 0,
        medianScore: median(pRuns.map(r => r.finalScore)),
        averageScore: average(pRuns.map(r => r.finalScore)),
        averageCoins: average(pRuns.map(r => r.finalCoins)),
        lossReasons,
        lossReasonRates,
      };
    },
  );

  const draws = runs.filter(r => r.players.every(p => p.result === 'draw')).length;

  return {
    runs: runs.length,
    draws,
    averageTurns: average(runs.map(r => r.turns)),
    endReasons,
    players,
  };
}

/** Serializes competitive run summaries to CSV (seed + per-player columns). */
export function toCompetitiveCsv(runs: readonly CompetitiveRunSummary[]): string {
  const playerCols = (p: CompetitivePlayerRunSummary) => [
    p.result,
    String(p.finalScore),
    String(p.finalCoins),
    p.lossReason,
    p.eliminated ? 'true' : 'false',
  ];
  const header = [
    'seed',
    'winnerId',
    'endReason',
    'turns',
    ...(runs[0]?.players ?? []).flatMap(p => [
      `p${p.playerId}_result`,
      `p${p.playerId}_score`,
      `p${p.playerId}_coins`,
      `p${p.playerId}_lossReason`,
      `p${p.playerId}_eliminated`,
    ]),
  ];
  const rows = runs.map(run => [
    run.seed,
    run.winnerId === null ? '' : String(run.winnerId),
    run.endReason,
    String(run.turns),
    ...run.players.flatMap(playerCols),
  ]);
  return [header.join(','), ...rows.map(row => row.join(','))].join('\n');
}
