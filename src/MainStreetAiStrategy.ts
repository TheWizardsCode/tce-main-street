/**
 * AI strategies for Main Street.
 *
 * Provides:
 *   - MainStreetAiStrategy interface: chooseAction(state, rng)
 *   - enumerateLegalActions(state): all valid PlayerAction options
 *   - scoreAction(state, action): score a single action using heuristics
 *   - enumerateAndScoreActions(state): enumerate and score all legal actions
 *   - RandomStrategy: uniformly random legal action
 *   - GreedyStrategy: heuristic priority chain (pure greedy baseline)
 *   - BankingGreedyStrategy: Greedy + deliberate action hoarding
 *   - MainStreetAiPlayer: wrapper binding a strategy and RNG
 *
 * Uses shared AI module (`@ai`) for base types and utility functions.
 *
 * @module
 */

import type { AiStrategyBase } from '@ai';
import { AiPlayer as AiPlayerBase, pickRandom, pickBest } from '@ai';
import { recordMainStreetEvent } from './MainStreetTranscript';
import { hasPeekCapableStaff, staffCardScope } from './MainStreetStaffSkills';
import {
  computePurchaseCostDiscount,
  computeEffectiveBusinessPurchaseCost,
  computeBusinessAcquisitionPricing,
  computeStaffSalaryCost,
  getSalaryScopeSkills,
} from './MainStreetStaffBuffs';
import { syncResourceBankToLedger, type MainStreetState, type PlayerRecord } from './MainStreetState';
import { BASE_HAND_CAPACITY } from './MainStreetStateSetup';
import {
  executeWeekStart,
  processEndOfTurn,
  executeAction,
  resolvePendingEventChoice,
  resolvePendingLoanOffer,
  type PlayerAction,
  type BuyBusinessAction,
  type BuyUpgradeAction,
  type BuyEventAction,
  type HireStaffAction,
  type MoveToHandAction,
  type PlayBusinessFromHandAction,
  type PlayUpgradeFromHandAction,
  type PlayEventFromHandAction,
  type CommunityFavourAction,
  type CloseBusinessAction,
  type DiscardFromHandAction,
  type InterveneThreadAction,
  canPlaceStaffCardOnBusiness,
} from './MainStreetEngine';
import {
  canPurchaseBusiness,
  canPurchaseUpgrade,
  canPurchaseEvent,
  canPurchaseStaff,
  canAddToHand,
  getEmptySlots,
  effectiveUpgradeCost,
  bestEffectiveUpgradeCost,
  canCloseBusiness,
  closeReputationDelta,
} from './MainStreetMarket';
import type { BusinessCard, CommunitySpaceCard, UpgradeCard, EventCard, StaffCard, SynergyType } from './MainStreetCards';
import { isDurationEventCard } from './MainStreetCards';
import { eventSynergyTargets, matchesEventSynergyTargets } from './MainStreetEventSynergy';
import { computeProportionalCoinLoss, computeTaxAuditRate } from './MainStreetStaffBuffs';
import type { DifficultyName } from './MainStreetDifficulty';
import { computeSynergyBonus, computeSynergyRepBonus, getSlotOwnerId, neighbors } from './MainStreetAdjacency';
import { computeScore, effectiveWinThreshold } from './MainStreetEngine';
import { projectEventCoinDelta } from './MainStreetEngineScoring';
import { getThreadInterventionOptions } from './MainStreetStoryline';
import {
  hasFreeIntervention,
  isStorylineInterventionLive,
  selectInterventionSuccessor,
  storylinePayoffProfile,
  storylineThreadFor,
} from './MainStreetStorylineThreads';
import type { RunPayoffShape } from './MainStreetStateTypes';

// ── Scoring constants ───────────────────────────────────────

// ── AI planning horizon (CG-0MSLXJCHH001DLIO, user Q2b) ───────

/**
 * Floor for the AI planning horizon. Keeps the horizon > 0 even when the
 * score is at or near the win threshold, so future income is never valued
 * at zero/negative. Calibrated during F4 (CG-0MSN1A71G005AF7W): with a
 * floor of 5, a purchase near the threshold is still valued over ~5 turns
 * of income, matching the old early-game valuation magnitude.
 */
const AI_HORIZON_FLOOR = 5;

/**
 * Cap for the AI planning horizon. Bounds how many future turns a single
 * purchase's income is valued over in long unlimited games, preventing an
 * upgrade/business from being overvalued late in a run.
 */
const AI_HORIZON_CAP = 25;

/**
 * Expected score gained per turn (pts/turn). Used to convert the distance
 * to the win threshold into a turn count. Calibrated from the balance
 * baseline: the Medium threshold (150) is reached in ~18 turns on average,
 * i.e. ~8.3 pts/turn; 8 is the rounded constant. Scaled ×100 to 800
 * for the integer economy (CG-0MTIO1M15001E9Y6: winThreshold 120→12000).
 */
const AI_SCORE_PACE = 800;

// ── Community Favour rep→coins heuristic (MS-0MUVB2ZES005V83Y) ──

/**
 * Minimum reputation that must remain *after* a rep→coins Community Favour
 * exchange (AC4). The exchange spends `favourRepToCoinsRepCost` reputation;
 * keeping at least this many points back guarantees the exchange itself never
 * triggers the `reputation <= 0` collapse loss condition. Retained from the
 * original heuristic and named so tests can assert it directly.
 */
const FAVOUR_REP_TO_COINS_MIN_REP_BUFFER = 1;

/**
 * Value/timing gate for the rep→coins Community Favour exchange (AC3).
 *
 * The exchange is only worthwhile when the placement it enables returns a
 * gross reward (base income + projected synergy over the planning horizon)
 * of at least this many multiples of the reputation spent. A high multiple
 * restricts the exchange to early, high-value placements — when the horizon
 * is long and/or the placement secures a strong synergy slot — instead of
 * paying 200 reputation for a late-game or low-value liquidity top-up.
 *
 * Calibrated against the canonical 200-seed profile (AC1/AC5) **on the
 * post-R2 dev base** (MS-0MUR9IMN60093HIE reputation re-tune): the ratio
 * sweep (4–24) is recorded in work item MS-0MUVB2ZES005V83Y. The chosen
 * value keeps the per-difficulty committed-baseline tolerances (winRate
 * ±0.25, coins ±30%) and the Easy ≥ Medium ≥ Hard ladder intact while
 * materially lowering rep→coins usage. See `docs/dev/assets/` for the
 * before/after evidence artefacts.
 */
const FAVOUR_REP_TO_COINS_MIN_REWARD_RATIO = 12;

/**
 * Computes the AI planning horizon — the number of future turns whose
 * income a purchase is expected to yield — derived from the distance to
 * the *effective* win threshold (`effectiveWinThreshold`, i.e. the base
 * threshold divided by the player count and rounded to the nearest 50 in
 * competitive play; the unchanged base value in single-player) (user Q2b
 * decision, CG-0MSLXJCHH001DLIO; MS-0MUZK64R5008Z8MA):
 *
 *   horizon = clamp(ceil((effectiveWinThreshold - score) / scorePace), floor, cap)
 *
 * Replaces the former `remainingTurns = maxTurns - turn` (PRD Appendix A),
 * which no longer applies now that default presets are unlimited. The floor
 * prevents degenerate (zero/negative) horizons when the score is at or near
 * the threshold.
 *
 * @param state Current game state (read-only by convention).
 * @returns The planning horizon in turns (always in [AI_HORIZON_FLOOR, AI_HORIZON_CAP]).
 */
export function aiPlanningHorizon(state: MainStreetState): number {
  const distance = effectiveWinThreshold(state) - computeScore(state);
  const raw = Math.ceil(distance / AI_SCORE_PACE);
  return Math.min(AI_HORIZON_CAP, Math.max(AI_HORIZON_FLOOR, raw));
}

// ── Community-space placement value (MS-0MUX8J9KJ005ZKDW) ──────

/**
 * Coin-equivalent penalty subtracted from a community-space placement score
 * before it competes with an income-producing business (AC3).
 *
 * Community spaces have zero base income, so their only coin value is the
 * synergy they anchor for neighbouring businesses (plus any reputation they
 * generate and minus their ongoing running cost). That is strategically
 * useful but never a substitute for income, so a community space must beat a
 * business by at least this margin before the greedy AI prefers it. Because
 * the spend chain only accepts a community space whose score is positive, the
 * penalty doubles as the minimum net-value bar an "empty synergy" placement
 * must clear — which is what stops the AI buying a community space merely
 * because it is the cheapest affordable card.
 *
 * Calibrated on the canonical 200-seed / 60-turn greedy profile
 * (`src/scripts/balance/community-space-placement-report.ts`); the committed
 * before/after figures are in
 * `docs/dev/assets/community-space-ai-evidence.md`.
 */
export const COMMUNITY_SPACE_SCORE_PENALTY = 600;

/**
 * Minimum per-turn income a seat must already be earning before it may place
 * or acquire a community space (audit rejection of `MS-0MX5VC4C10071IW9`,
 * 2026-12-05).
 *
 * Community spaces generate no income (`baseIncome = 0`) yet drain coins
 * every turn (`ongoingCost`), so a street with no — or only thin — income
 * cannot carry one: a Park costing 40 coins/turn on an income-less street is
 * a net loss that never pays for itself. "Healthy income" is therefore
 * defined as per-turn income at or above this constant, and the gate applies
 * to **both** placement and acquisition, so a hand is never filled with
 * parks the street cannot support ("zero value in a hand with nothing but
 * parks in" — the reviewer's words).
 *
 * Calibration: the median business base income in the released card pool is
 * 225 (`src/card-data.csv`), so 200 is roughly one productive business's
 * output — a street that can afford to maintain a community space while it
 * anchors synergy. Synergy income is deliberately **not** counted
 * ({@link placedIncomePerTurn} sums base income + upgrade bonus only), so the
 * gate stays conservative and cannot be satisfied by the very synergy a
 * space would need a profitable neighbour to create.
 */
export const COMMUNITY_SPACE_MIN_INCOME = 200;

/** Gross and net horizon value of a placement ({@link communitySpacePlacementValueAt}). */
interface PlacementValue {
  /** Gross value over the horizon: income + neighbour synergy + reputation. */
  gross: number;
  /** Net value: gross − placement cost − running cost × horizon − penalty. */
  net: number;
}

/**
 * Marginal coin synergy a card placed at `slotIndex` confers on every other
 * card on the grid — the "synergy anchor" value. A community space earns no
 * income itself (base income 0), so this neighbour benefit is where its coin
 * value comes from.
 *
 * Diffs the per-card synergy before/after the placement, so upgrades that
 * extend a neighbour's synergy range and the engine's rounding are both
 * reflected exactly.
 */
function neighbourSynergyGain(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  placed: (BusinessCard | CommunitySpaceCard | null)[],
  slotIndex: number,
  bonusPerNeighbor: number,
): number {
  let gain = 0;
  for (let i = 0; i < placed.length; i++) {
    if (i === slotIndex || !placed[i]) continue;
    const before = computeSynergyBonus(grid, i, bonusPerNeighbor);
    const after = computeSynergyBonus(placed, i, bonusPerNeighbor);
    if (after > before) gain += after - before;
  }
  return gain;
}

/**
 * Ownership-aware counterpart of {@link neighbourSynergyGain}: splits the
 * marginal synergy a placement confers on its neighbouring businesses by
 * owner. Each neighbour's gain (computed exactly as in
 * `neighbourSynergyGain`) is attributed to the acting seat when
 * `getSlotOwnerId(state, i)` matches `actingPlayerId`, and to an opponent
 * otherwise.
 *
 * The competitive placement value consumes the difference (`own − opponent`)
 * so a placement that only enriches a rival is scored down. Single-player
 * keeps the ownership-agnostic path (the N=1 fallback in
 * {@link communitySpacePlacementValueAt}), so no owner filter is applied
 * there.
 *
 * Before/after competitive head-to-head evidence for this rule is recorded in
 * `docs/dev/assets/competitive-placement-ai-evidence.md`
 * (MS-0MUZFVM86003IPSM); the harness-side measurement lives in
 * `measurePlacementBenefit` (`MainStreetMonteCarlo.ts`).
 *
 * @param state            Current game state (read-only by convention).
 * @param grid             Street grid before the placement.
 * @param placed           Street grid with the candidate card inserted.
 * @param slotIndex        Slot the candidate card is placed at (skipped).
 * @param bonusPerNeighbor Global synergy multiplier.
 * @param actingPlayerId   Seat whose benefit counts as `own`.
 * @returns The marginal neighbour synergy split into `{ own, opponent }`.
 */
function neighbourSynergyGainByOwner(
  state: MainStreetState,
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  placed: (BusinessCard | CommunitySpaceCard | null)[],
  slotIndex: number,
  bonusPerNeighbor: number,
  actingPlayerId: number,
): { own: number; opponent: number } {
  let own = 0;
  let opponent = 0;
  for (let i = 0; i < placed.length; i++) {
    if (i === slotIndex || !placed[i]) continue;
    const before = computeSynergyBonus(grid, i, bonusPerNeighbor);
    const after = computeSynergyBonus(placed, i, bonusPerNeighbor);
    if (after > before) {
      const gain = after - before;
      if (getSlotOwnerId(state, i) === actingPlayerId) own += gain;
      else opponent += gain;
    }
  }
  return { own, opponent };
}

/**
 * Value of placing `card` at `slotIndex` (AC2), split into gross reward and
 * net value. Community spaces are scored on:
 *
 *   (base income + neighbour synergy + reputation per turn) × horizon
 *     − placement cost − ongoing running cost × horizon − penalty
 *
 * accounting for their zero base income, the synergy they anchor for
 * neighbours, their reputation output and their ongoing running cost — none
 * of which the business formula captured. `penalty` lets callers compare
 * against a business ({@link COMMUNITY_SPACE_SCORE_PENALTY}) or evaluate raw
 * profitability (Community Favour enablement passes 0).
 *
 * In competitive mode the neighbour-synergy term is ownership-aware: only the
 * acting seat's neighbours are credited and the synergy anchored for other
 * seats is subtracted (`own gain − opponent gain`,
 * {@link neighbourSynergyGainByOwner}), so a placement that only enriches a
 * rival scores negative. Single-player (N=1) keeps the ownership-agnostic sum
 * so baselines do not move.
 */
function communitySpacePlacementValueAt(
  state: MainStreetState,
  card: CommunitySpaceCard,
  slotIndex: number,
  horizon: number,
  penalty: number,
  playerId?: number,
  purchaseCost?: number,
): PlacementValue {
  const grid = state.streetGrid;
  const placed = [...grid];
  placed[slotIndex] = card;
  const bonusPerNeighbor = state.config.synergyBonusPerNeighbor;
  const ownIncome =
    card.baseIncome +
    (card.incomeBonus ?? 0) +
    computeSynergyBonus(placed, slotIndex, bonusPerNeighbor);
  const ownReputation =
    (card.reputationPerTurn ?? 0) + computeSynergyRepBonus(placed, slotIndex);
  // Competitive: credit only the acting seat's anchored synergy and subtract
  // the synergy handed to other seats. N=1 falls back to the legacy sum.
  const neighbourIncome = isCompetitiveMode(state)
    ? (() => {
        const { own, opponent } = neighbourSynergyGainByOwner(
          state,
          grid,
          placed,
          slotIndex,
          bonusPerNeighbor,
          playerId ?? state.activePlayerId ?? 0,
        );
        return own - opponent;
      })()
    : neighbourSynergyGain(grid, placed, slotIndex, bonusPerNeighbor);
  const gross = (ownIncome + neighbourIncome + ownReputation) * horizon;
  const runningCost = (card.ongoingCost ?? 0) * horizon;
  // The buy-business path passes the applicable same-turn composite price so
  // the score agrees with the charge (MS-0MXAX1TY40051RS8). Hand placements
  // (cost-at-play) keep the discount-first listed cost.
  const cost = purchaseCost ?? computeEffectiveBusinessPurchaseCost(state, card.cost);
  return { gross, net: gross - cost - runningCost - penalty };
}

/**
 * Best net value of placing `card` into any empty street slot (used by the
 * banking look-ahead and Community Favour enablement, which weigh a card
 * before a slot has been chosen). Returns `null` when the street is full.
 */
function bestCommunitySpacePlacementValue(
  state: MainStreetState,
  card: CommunitySpaceCard,
  horizon: number,
  penalty: number,
): PlacementValue | null {
  let best: PlacementValue | null = null;
  for (let slot = 0; slot < state.streetGrid.length; slot++) {
    if (state.streetGrid[slot] !== null) continue;
    const value = communitySpacePlacementValueAt(state, card, slot, horizon, penalty);
    if (!best || value.net > best.net) best = value;
  }
  return best;
}

/**
 * Public score of placing a community space — {@link communitySpacePlacementValueAt}
 * with the business-preference penalty applied. Exported so the AC2/AC3
 * behaviour can be pinned by tests.
 *
 * In competitive mode the score is ownership-aware: it credits only the
 * neighbour synergy anchored for the acting seat and subtracts the synergy
 * anchored for other seats (`own gain − opponent gain`), so a space that only
 * boosts a rival's businesses scores at or below zero and fails the
 * positive-score eligibility gate. Single-player (N=1) is unchanged.
 *
 * @param state     Current game state (read-only by convention).
 * @param card      Community-space card being placed.
 * @param slotIndex Slot the card is placed into.
 * @param horizon   Planning horizon in turns.
 * @param playerId  Acting seat; defaults to the active player.
 */
export function scoreCommunitySpacePlacement(
  state: MainStreetState,
  card: CommunitySpaceCard,
  slotIndex: number,
  horizon: number,
  playerId?: number,
  purchaseCost?: number,
): number {
  return communitySpacePlacementValueAt(
    state,
    card,
    slotIndex,
    horizon,
    COMMUNITY_SPACE_SCORE_PENALTY,
    playerId,
    purchaseCost,
  ).net;
}

// ── Banking heuristic (CG-0MT3JMGA60091J8W) ──────────────────

/** Maximum banked actions (mirrors the engine cap). */
const BANK_CAP = 2;

/**
 * Difficulty profile for the banking heuristic (CG-0MT3JMGA60091J8W,
 * producer answers Q1c / Q3 / Q6).
 *
 * `lookAheadDepth` is how many upcoming cards per deck the strategy inspects
 * as *anticipated* banking targets (0 = visible targets only). `aggressiveness`
 * scales the final bank score: below 1 the strategy needs a stronger case
 * before hoarding, above 1 it hoards more readily.
 */
interface BankingDifficultyProfile {
  /** Upcoming deck cards per family inspected as look-ahead targets. */
  readonly lookAheadDepth: number;
  /** Multiplier applied to the combined bank score. */
  readonly aggressiveness: number;
}

/**
 * Difficulty-gated banking aggressiveness (AC3).
 *
 * Easy looks only at visible cards and under-banks (it rarely skips a spend);
 * Medium considers the next card in each deck at face value; Hard peeks two
 * cards deep and hoards hardest. This is the tuning table referenced by the
 * documentation (AC7) — changing it changes observable AI behaviour, so keep
 * the two in sync.
 */
export const BANKING_DIFFICULTY_PROFILES: Record<DifficultyName, BankingDifficultyProfile> = {
  Easy: { lookAheadDepth: 0, aggressiveness: 0.5 },
  Medium: { lookAheadDepth: 1, aggressiveness: 1.0 },
  Hard: { lookAheadDepth: 2, aggressiveness: 1.5 },
};

/**
 * Weight applied to anticipated (pipeline) targets relative to visible ones.
 * Look-ahead targets are less certain — another card may be drawn first, the
 * market may reroll — so a pipeline target counts for half a visible one.
 */
const PIPELINE_TARGET_WEIGHT = 0.5;

/** A candidate banking target: a valuable card the AI cannot yet afford. */
export interface BankTarget {
  /** Net expected value of owning the card (income * horizon - cost). */
  score: number;
  /** The card's cost (> current coins by construction). */
  cost: number;
  /** Confidence weight (1 for visible cards, decayed for pipeline cards). */
  weight: number;
}

/**
 * Best synergy bonus available to `card` across the empty street slots
 * (0 when the street is full). Shared by visible and pipeline business
 * targets so both are valued with the same placement heuristic as the
 * spending path.
 */
function bestPlacementSynergy(
  state: MainStreetState,
  card: BusinessCard | CommunitySpaceCard,
): number {
  let maxSynergy = 0;
  for (let slot = 0; slot < state.streetGrid.length; slot++) {
    if (state.streetGrid[slot] !== null) continue;
    const sim = [...state.streetGrid];
    sim[slot] = card as unknown as BusinessCard;
    const s = computeSynergyBonus(sim, slot, state.config.synergyBonusPerNeighbor);
    if (s > maxSynergy) maxSynergy = s;
  }
  return maxSynergy;
}

/**
 * Best *unaffordable* high-value target currently visible to the AI — in hand
 * or in the market row (AC3(a)). Returns `null` when every visible card is
 * affordable or has no positive value.
 */
export function bestVisibleBankTarget(
  state: MainStreetState,
  coins: number,
  horizon: number,
): BankTarget | null {
  const hand = state.hand ?? [];
  const emptyCount = state.streetGrid.filter(s => s === null).length;
  let best: BankTarget | null = null;

  const consider = (score: number, cost: number): void => {
    if (score > (best?.score ?? -Infinity)) best = { score, cost, weight: 1 };
  };

  // Hand: business / community-space cards whose play-from-hand cost exceeds coins
  // Delivery Driver purchaseCostDiscount (CG-0MUMCVH3N007KT1M): the AI uses
  // the effective (discounted) cost for affordability checks.
  const purchaseDiscount = computePurchaseCostDiscount(state);
  for (const card of hand) {
    if (card.family !== 'business' && card.family !== 'community-space') continue;
    const effectiveCost = Math.max(0, card.cost - purchaseDiscount);
    if (effectiveCost <= coins) continue; // already affordable — not a banking target
    if (card.family === 'community-space') {
      // Audit rejection (2026-12-05): an income-less street neither places
      // nor banks for a zero-income space, so it can never become a target.
      if (!hasHealthyIncomeStream(state)) continue;
      // Community spaces use their own placement value (AC2): neighbour synergy
      // and reputation minus running cost, then the business-preference penalty.
      const value = bestCommunitySpacePlacementValue(
        state,
        card as CommunitySpaceCard,
        horizon,
        COMMUNITY_SPACE_SCORE_PENALTY,
      );
      if (value) consider(value.net, effectiveCost);
    } else {
      const synergy = bestPlacementSynergy(state, card);
      consider((card.baseIncome + synergy) * horizon - effectiveCost, effectiveCost);
    }
  }

  // Hand: upgrade cards whose effective cost exceeds coins
  for (const card of hand) {
    const c = card as UpgradeCard & { cost: number; family: string };
    if (c.family !== 'upgrade') continue;
    const cost = bestEffectiveUpgradeCost(state, c as UpgradeCard);
    if (cost <= coins) continue;
    consider(c.incomeBonus * horizon - cost, cost);
  }

  // Hand: Investment events whose cost exceeds coins
  for (const card of hand) {
    const c = card as EventCard & { cost: number; family: string };
    if (c.family !== 'event') continue;
    if (c.cost <= coins) continue;
    consider(c.coinDelta + c.reputationDelta - c.cost, c.cost);
  }

  // Market: business / community-space cards that are unaffordable and placeable
  for (const card of state.market.cards) {
    if (card.family !== 'business' && card.family !== 'community-space') continue;
    const effectiveCost = Math.max(0, card.cost - purchaseDiscount);
    if (effectiveCost <= coins) continue;
    if (emptyCount === 0) continue;
    if (card.family === 'community-space') {
      // Audit rejection (2026-12-05): only a street that already earns a
      // healthy income may bank toward a zero-income space.
      if (!hasHealthyIncomeStream(state)) continue;
      const value = bestCommunitySpacePlacementValue(
        state,
        card as CommunitySpaceCard,
        horizon,
        COMMUNITY_SPACE_SCORE_PENALTY,
      );
      if (value) consider(value.net, effectiveCost);
    } else {
      const biz = card as BusinessCard;
      const synergy = bestPlacementSynergy(state, biz);
      consider((biz.baseIncome + synergy) * horizon - effectiveCost, effectiveCost);
    }
  }

  // Market: upgrade cards that are unaffordable. Even without an immediate
  // target the upgrade may become valid later, so it is still scored. Uses
  // the best effective (discounted) cost across eligible targets.
  for (const card of state.market.cards) {
    if (card.family !== 'upgrade') continue;
    const upg = card as UpgradeCard;
    const cost = bestEffectiveUpgradeCost(state, upg);
    if (cost <= coins) continue;
    consider(upg.incomeBonus * horizon - cost, cost);
  }

  // Market: Investment events that are unaffordable
  for (const card of state.market.cards) {
    if (card.family !== 'event') continue;
    if (card.cost <= coins) continue;
    const evt = card as EventCard;
    consider(evt.coinDelta + evt.reputationDelta - evt.cost, evt.cost);
  }

  return best;
}

/**
 * Best *anticipated* near-future target (AC3(b)): the top `depth` cards of
 * each drawable deck (business, community-space, upgrade, event), valued with
 * the same heuristic as visible targets but decayed by queue position so the
 * next card to be drawn counts more than the one behind it.
 *
 * Depth is difficulty-gated (`lookAheadDepth`), which is how Easy ends up
 * looking only at visible cards. Deck arrays draw from the end (`deck[len-1]`
 * is next), so iteration walks backwards from the end.
 */
function bestPipelineBankTarget(
  state: MainStreetState,
  coins: number,
  horizon: number,
  depth: number,
): BankTarget | null {
  if (depth <= 0) return null;

  const emptyCount = state.streetGrid.filter(s => s === null).length;
  // Delivery Driver purchaseCostDiscount (CG-0MUMCVH3N007KT1M): the AI uses
  // the effective (discounted) cost for affordability checks.
  const purchaseDiscount = computePurchaseCostDiscount(state);
  let best: BankTarget | null = null;

  const consider = (score: number, cost: number, weight: number): void => {
    const weighted = score * weight;
    if (weighted > (best?.score ?? -Infinity)) best = { score, cost, weight };
  };

  /** Walk the top `depth` cards of a deck, nearest-first (end of array). */
  const eachTopCard = <T>(deck: readonly T[] | undefined, fn: (card: T, weight: number) => void): void => {
    if (!deck || deck.length === 0) return;
    for (let pos = 0; pos < depth && pos < deck.length; pos++) {
      const card = deck[deck.length - 1 - pos];
      const weight = (1 / (1 + pos)) * PIPELINE_TARGET_WEIGHT;
      fn(card, weight);
    }
  };

  eachTopCard(state.decks?.business, (card, weight) => {
    const effectiveCost = Math.max(0, card.cost - purchaseDiscount);
    if (effectiveCost <= coins) return;
    if (emptyCount === 0) return;
    const synergy = bestPlacementSynergy(state, card);
    consider((card.baseIncome + synergy) * horizon - effectiveCost, effectiveCost, weight);
  });

  eachTopCard(state.decks?.communitySpace, (card, weight) => {
    const effectiveCost = Math.max(0, card.cost - purchaseDiscount);
    if (effectiveCost <= coins) return;
    if (emptyCount === 0) return;
    // Audit rejection (2026-12-05): a community space is never a bank target
    // on an income-less street (mirrors the placement/acquisition gate).
    if (!hasHealthyIncomeStream(state)) return;
    // Community spaces use their own placement value (AC2/AC3): neighbour
    // synergy + reputation − running cost − the business-preference penalty.
    const value = bestCommunitySpacePlacementValue(
      state,
      card,
      horizon,
      COMMUNITY_SPACE_SCORE_PENALTY,
    );
    if (value) consider(value.net, effectiveCost, weight);
  });

  eachTopCard(state.decks?.upgrade, (card, weight) => {
    if (card.cost <= coins) return;
    consider(card.incomeBonus * horizon - card.cost, card.cost, weight);
  });

  eachTopCard(state.decks?.event, (card, weight) => {
    if (card.cost <= coins) return;
    if (card.trigger !== 'Investment') return; // only purchase events are bankable targets
    consider(card.coinDelta + card.reputationDelta - card.cost, card.cost, weight);
  });

  return best;
}

/**
 * Scores the implicit "bank actions" option — the expected value of ending
 * the turn early with `actionsRemaining > 0` and banking the unused actions
 * for a future high-value play (CG-0MT3JMGA60091J8W).
 *
 * Hybrid heuristic (AC3, producer answer Q1c):
 *   - **Visible targets (a):** the best unaffordable high-value card in hand
 *     or measured in the market row, using the same income/synergy horizon
 *     heuristic as the spending path.
 *   - **Pipeline look-ahead (b):** the best unaffordable card among the next
 *     `lookAheadDepth` cards of each drawable deck, decayed by queue position
 *     and by {@link PIPELINE_TARGET_WEIGHT}.
 *
 * The final score weights each target by:
 *   - **Closeness** — `1 - gap/cost`; targets almost in reach score higher.
 *   - **Planning horizon** — normalised `horizon / cap` (`aiPlanningHorizon`,
 *     CG-0MSN1A71G005AF7W / Q3): banking is worth more early in the game.
 *   - **Bank headroom** — `(cap - banked)/cap`; an emptier bank gains more.
 *   - **Difficulty aggressiveness** (Q6) — scaled after the threshold so Easy
 *     genuinely under-banks and Hard over-banks on identical states.
 *
 * At bank cap or with `actionsRemaining <= 0` the option scores 0, so the
 * cap needs no special case (AC4). Targets with `closeness < 0.05` and any
 * final score below 1 are discarded as noise.
 *
 * @param state      Current game state (read-only by convention).
 * @param difficulty Difficulty whose profile gates depth/aggressiveness.
 *                   Defaults to the state's configured difficulty.
 * @returns Score for the bank option (0 means no reason to bank).
 */
export function scoreBankOption(
  state: MainStreetState,
  difficulty: DifficultyName = state.config.difficultyName,
): number {
  const banked = state.bankedActions ?? 0;
  if (banked >= BANK_CAP) return 0;
  if ((state.actionsRemaining ?? 1) <= 0) return 0;

  const profile = BANKING_DIFFICULTY_PROFILES[difficulty] ?? BANKING_DIFFICULTY_PROFILES.Medium;
  const coins = state.resourceBank.coins;
  const horizon = aiPlanningHorizon(state);
  const horizonFactor = horizon / AI_HORIZON_CAP;
  const bankHeadroom = (BANK_CAP - banked) / BANK_CAP;

  const visible = bestVisibleBankTarget(state, coins, horizon);
  const pipeline = bestPipelineBankTarget(state, coins, horizon, profile.lookAheadDepth);
  if (!visible && !pipeline) return 0;

  const valueOf = (target: BankTarget): number => {
    const gap = target.cost - coins; // > 0 by construction
    const closeness = Math.max(0, 1 - gap / target.cost);
    // Far targets (closeness near 0) must not dominate marginal spends.
    if (closeness < 0.05) return 0;
    return target.score * closeness * horizonFactor * bankHeadroom * target.weight;
  };

  const raw = (visible ? valueOf(visible) : 0) + (pipeline ? valueOf(pipeline) : 0);
  // Threshold: banking must exceed a minimal value to be preferred over a
  // zero-income spend; difficulty then scales how readily the AI hoards.
  const scaled = raw * profile.aggressiveness;
  if (scaled < 1) return 0;
  return scaled;
}

// ── Strategy Interface ──────────────────────────────────────

/**
 * An AI strategy for Main Street.
 *
 * The strategy receives the full game state and an RNG, and returns
 * a single PlayerAction to execute during the MarketPhase.
 *
 * Strategies should call `enumerateLegalActions` to discover valid
 * actions rather than hard-coding game logic.
 */
export interface MainStreetAiStrategy extends AiStrategyBase {
  /**
   * Choose an action for the current market phase.
   *
   * @param state Current game state (read-only by convention).
   * @param rng   Seeded random number generator.
   * @returns The chosen PlayerAction.
   */
  chooseAction(state: MainStreetState, rng: () => number): PlayerAction;
}

// ── Legal Action Enumeration ────────────────────────────────

/**
 * Produces all valid PlayerAction options for the given state.
 *
 * Covers all action types for the single-row market
 * (CG-0MSTOATDT009BRX2):
 *   - `buy-business` / `buy-upgrade`: direct buy-and-place (pays immediately)
 *   - `buy-event`: take an Investment event to hand (1 action — CG-0MTFWBNL30043ZBM;
 *     pays the listed cost at play), one entry per event in the market row
 *   - `move-to-hand`: take a non-event card to hand (1 action; bounded by hand
 *     capacity)
 *   - `play-*-from-hand`: cost-at-play placement/activation from the hand
 *   - `discard-from-hand`: costs the card's coin value in reputation
 *     (CG-0MTQ7KUVF009ELQK); only enumerated when the hand is full, so the AI
 *     never gratuitously discards
 *   - `close-business`: closes a nuisance street card (negative effective
 *     per-turn reputation) for a reputation boost (MS-0MURC6XO8005W57D); only
 *     enumerated when the close yields a positive reputation change, so the AI
 *     never gratuitously closes a reputation-positive card
 *   - `intervene-thread`: one per presented option on every live storyline
 *     thread (MS-0MWZ7C90G004G2FQ); omitted when the option's declared cost is
 *     unaffordable, like every other priced presentation
 *   - `end-turn`: always included
 *
 * Every action returned here is guaranteed to be accepted by `executeAction`.
 *
 * @param state Current game state.
 * @returns Array of legal PlayerActions.
 */
export function enumerateLegalActions(state: MainStreetState): PlayerAction[] {
  const actions: PlayerAction[] = [];
  const hand = state.hand ?? [];
  const emptySlots = getEmptySlots(state);
  // Live storyline threads are run-scoped (shared in competitive play too), so
  // the same presented intervention list serves both enumerations
  // (MS-0MWZ7C90G004G2FQ).
  const interventionActions = enumerateThreadInterventionActions(state);

  // ── Community Favour (CG-0MSTOATDQ005XDET) ────────────────
  // A FREE once-per-turn resource exchange (does not consume
  // actionsRemaining), so it stays available even when the daily action
  // budget is spent — as a fallback when the player cannot afford any market
  // purchase. Legal only during MarketPhase, once per turn, and when the
  // input resource suffices.
  if (
    state.phase === 'MarketPhase' &&
    !state.favourUsedThisTurn
  ) {
    if (state.resourceBank.coins >= state.config.favourCoinsToRepCost) {
      actions.push({ type: 'community-favour', direction: 'coins-to-rep' });
    }
    if (state.resourceBank.reputation >= state.config.favourRepToCoinsRepCost) {
      actions.push({ type: 'community-favour', direction: 'rep-to-coins' });
    }
  }

  // Action economy (CG-0MSTOF1N5005PK2R): when the daily action budget is
  // spent, only end-turn is legal. Free operations (refresh/sell/
  // discard/end-turn) stay available to the player, but the AI simply ends
  // the day rather than cycling through non-actions. The free Community
  // Favour fallback (added above) stays legal too — with end-turn always
  // present so the AI loop still terminates.
  //
  // Same-week composite plays are the exception (CG-0MT40HTYN008TJ6Q,
  // CG-0MTH5CC4H003Q4B3): applying an upgrade or playing an Investment event
  // that was moved to hand this turn costs no action (the move already spent
  // it), so they stay legal (and valuable) even at zero remaining actions.
  // Mirrors the human flow, where the composite remains playable after the
  // move has spent the day's action.
  if ((state.actionsRemaining ?? 1) <= 0) {
    return [
      ...actions,
      // A free-intervention perk (MS-0MWZ7C7WH00578YD) substitutes for the
      // action, so an intervention stays legal after the budget is spent —
      // exactly like the free Community Favour fallback above.
      ...(hasFreeIntervention(state.runPayoffs ?? [], state.turn) ? interventionActions : []),
      ...sameWeekCompositeUpgradeActions(state),
      ...sameWeekCompositeEventActions(state),
      { type: 'end-turn' },
    ];
  }

  // ── buy-business (direct buy-and-place, pays immediately) ──
  // The same-turn acquisition now charges the player's composite price, so
  // the gate must use the applicable price (premium at 1 action, listed + 2
  // actions at ≥ 2) rather than the bare listed cost
  // (MS-0MXAX1TY40051RS8).
  const acquisitionActions = state.actionsRemaining ?? 1;
  for (const card of state.market.cards) {
    if (card.family !== 'business' && card.family !== 'community-space') continue;
    for (const slotIndex of emptySlots) {
      const result = canPurchaseBusiness(state, card.id, slotIndex, {
        actionsRemaining: acquisitionActions,
      });
      if (result.legal) {
        actions.push({ type: 'buy-business', cardId: card.id, slotIndex });
      }
    }
  }

  // ── buy-upgrade (direct, pays immediately) ────────────────
  const upgradeCards = state.market.cards.filter(
    c => c.family === 'upgrade',
  ) as UpgradeCard[];
  for (const card of upgradeCards) {
    // Generate one action per valid target slot so the AI can choose
    // which slot to upgrade (important for branching upgrade paths).
    // Affordability is checked per slot against the effective (discounted)
    // upgrade cost, so a Financial Advisor employed at one target can make
    // the upgrade affordable there even if it is unaffordable elsewhere
    // (CG-0MTKMGL66004I0PC).
    const requiredLevel = card.requiredLevel ?? 0;
    for (let i = 0; i < state.streetGrid.length; i++) {
      const biz = state.streetGrid[i];
      if (
        biz !== null &&
        biz.name === card.targetBusiness &&
        biz.level === requiredLevel &&
        biz.level < biz.maxLevel &&
        canPurchaseUpgrade(state, card.id, i).legal
      ) {
        actions.push({ type: 'buy-upgrade', cardId: card.id, targetSlot: i });
      }
    }
  }

  // ── buy-event (1 action; pays the listed cost at play) ───
  const eventCards = state.market.cards.filter(
    c => c.family === 'event',
  ) as EventCard[];
  for (const card of eventCards) {
    // `canPurchaseEvent` includes the action-budget gate, so no event is
    // offered once the day's action is spent (CG-0MTFWBNL30043ZBM).
    const result = canPurchaseEvent(state, card.id);
    if (result.legal) {
      actions.push({ type: 'buy-event', cardId: card.id });
    }
  }

  // ── hire-staff (direct hire from the market row, pays immediately) ──
  // Staff cards are hired straight from the general market row
  // (CG-0MT3KZOBZ005IRYE); never moved to the hand. Skip staff already
  // employed (same template) — one employee per role.
  //
  // Q3-A hire-and-place composite (MS-0MWEWIP02006VNFO): a BUSINESS-staff
  // hire carries its chosen legal destination (`slotIndex`) so the member is
  // placed at a business in the same action; when no legal destination exists
  // the hire is not taken at all, so an AI hire is never silently inert (a
  // Delivery Driver parked in the management company, wasting its salary).
  // The destination is chosen deterministically (first legal slot) and no rng
  // is drawn here, so seeded Monte-Carlo outcomes stay deterministic.
  // Management-company staff hires stay as today (no destination step).
  const employedStaffTemplates = new Set(
    state.staffCards.map(s => s.id.replace(/-\d+$/, '')),
  );
  const staffCards = state.market.cards.filter(
    c => c.family === 'staff',
  ) as StaffCard[];
  for (const card of staffCards) {
    if (employedStaffTemplates.has(card.id.replace(/-\d+$/, ''))) continue;
    const result = canPurchaseStaff(state, card.id);
    if (!result.legal) continue;
    if (staffCardScope(card) === 'business') {
      const destination = firstLegalStaffPlacement(state, card);
      if (destination === undefined) continue; // no legal destination — skip
      actions.push({ type: 'hire-staff', cardId: card.id, slotIndex: destination });
    } else {
      actions.push({ type: 'hire-staff', cardId: card.id });
    }
  }

  // ── move-to-hand (1 action; bounded by hand capacity) ────
  // Staff cards are hired directly from the market row, never moved to the
  // hand (CG-0MT3KZNQB0053K55); skip them here. Investment events are also
  // skipped: they have their own `buy-event` action, which spends the same
  // single action and records the same-week composite tracker
  // (`justMovedEventCardId`) — enumerating them here too would let the AI
  // acquire an event without that tracker and double-offer the same action.
  if (canAddToHand(state).legal) {
    for (const card of state.market.cards) {
      if (card.family === 'staff' || card.family === 'event') continue;
      actions.push({ type: 'move-to-hand', cardId: card.id });
    }
  }

  // ── play-*-from-hand (cost-at-play) ───────────────────────
  hand.forEach((card, handIndex) => {
    if (card.family === 'business' || card.family === 'community-space') {
      // Delivery Driver purchase discount (CG-0MUMCVH3N007KT1M): gate on the
      // effective cost so a discounted-but-not-listed price is still offered.
      if (state.resourceBank.coins < computeEffectiveBusinessPurchaseCost(state, card.cost)) return;
      for (const slotIndex of emptySlots) {
        actions.push({ type: 'play-business-from-hand', handIndex, slotIndex });
      }
    } else if (card.family === 'upgrade') {
      if (state.resourceBank.coins < card.cost) return;
      const requiredLevel = card.requiredLevel ?? 0;
      for (let i = 0; i < state.streetGrid.length; i++) {
        const biz = state.streetGrid[i];
        if (
          biz !== null &&
          biz.name === card.targetBusiness &&
          biz.level === requiredLevel &&
          biz.level < biz.maxLevel
        ) {
          actions.push({ type: 'play-upgrade-from-hand', handIndex, targetSlot: i });
        }
      }
    } else if (card.family === 'event' && card.trigger === 'Investment') {
      if (String((card as any).id).startsWith('evt-grand-opening') && !(state as any).businessPlacedThisTurn) return;
      if (state.resourceBank.coins >= card.cost) {
        actions.push({ type: 'play-event-from-hand', handIndex });
      }
    }
  });

  // ── discard-from-hand (costs reputation = card.cost; only enumerated
  //    when the hand is full — CG-0MTQ7KUVF009ELQK) ──
  if (hand.length >= (state.maxHandSize ?? 3)) {
    hand.forEach((_, handIndex) => {
      actions.push({ type: 'discard-from-hand', handIndex });
    });
  }

  // ── close-business (MS-0MURC6XO8005W57D) ─────────────────
  // Closing a street card costs 1 action and applies the card's reputation
  // consequence (penalty for a reputation-positive card, boost for a
  // nuisance). Like discard (only enumerated when the hand is full), close
  // is enumerated ONLY for nuisance cards — a negative effective per-turn
  // reputation means removing them is a reputation *boost* — so the AI never
  // gratuitously closes a card that props up the street's standing.
  for (let i = 0; i < state.streetGrid.length; i++) {
    if (!state.streetGrid[i]) continue;
    if (!canCloseBusiness(state, i).legal) continue;
    if (closeReputationDelta(state, i) > 0) {
      actions.push({ type: 'close-business', slotIndex: i });
    }
  }

  // ── peek-incident-deck (staff peek skill, CG-0MSXOW6GN008ZSMN) ──
  // Legal only when a peek-capable staff member is employed, the deck
  // has a card to look at, and the once-per-turn peek has not been used
  // this turn (CG-0MT3KZOBZ005IRYE: the AI can now hire staff, so the
  // enumeration must reflect the peek legality gate or RandomStrategy
  // can draw an illegal second peek).
  const hasPeekStaff = hasPeekCapableStaff(state);
  if (hasPeekStaff && state.incidentDeck.length > 0 && !state.peekUsedThisTurn) {
    actions.push({ type: 'peek-incident-deck' });
  }

  // ── intervene-thread (MS-0MWZ7C90G004G2FQ) ───────────────
  // One action plus the option's declared cost steers one live thread; the
  // greedy chain only takes it when its net value beats the alternatives, so
  // it sits below the productive spending tiers (see chooseGreedyAction).
  actions.push(...interventionActions);

  // ── end-turn ──────────────────────────────────────────────
  actions.push({ type: 'end-turn' });

  return actions;
}

/**
 * Returns the first street-grid slot at which the given business-staff
 * market card could legally be placed once hired (Q3-A hire-and-place,
 * MS-0MWEWIP02006VNFO).
 *
 * Reuses the single shared placement predicate
 * {@link canPlaceStaffCardOnBusiness} (business-type match, free employment
 * slot, competitive ownership gate) so no second business-type or ownership
 * check is introduced. The choice is deterministic — the lowest-index legal
 * slot — and draws no `state.rng`, so seeded Monte-Carlo outcomes stay
 * deterministic (baseline deltas are only the intended Q3-A consequence).
 *
 * @param state Current game state (read-only by convention).
 * @param card  A business-staff card from the general market row.
 * @returns The chosen destination slot, or `undefined` when no legal
 *          destination exists (the hire is skipped).
 */
export function firstLegalStaffPlacement(
  state: MainStreetState,
  card: StaffCard,
): number | undefined {
  for (let slot = 0; slot < state.streetGrid.length; slot++) {
    if (canPlaceStaffCardOnBusiness(state, card, slot).legal) {
      return slot;
    }
  }
  return undefined;
}

// ── RandomStrategy ──────────────────────────────────────────

export { FAVOUR_REP_TO_COINS_MIN_REWARD_RATIO, FAVOUR_REP_TO_COINS_MIN_REP_BUFFER };

/**
 * Best placement newly enabled by a rep→coins Community Favour exchange
 * (AC2).
 *
 * Considers every market and handheld business / community-space card that is
 * *unaffordable* at `coinsBefore` but affordable at `coinsAfter`, skips
 * value-negative placements, and returns the one with the highest positive
 * net greedy value. Businesses use `(base income + projected synergy) ×
 * horizon − effective cost`; community spaces use
 * {@link bestCommunitySpacePlacementValue}, which factors in their zero base
 * income, the synergy they anchor for neighbours, their reputation output and
 * their ongoing running cost (AC2), plus the business-preference penalty.
 * `reward` is the gross income + synergy + reputation over the horizon used
 * by the value/timing gate (AC3).
 *
 * Returns `null` when the exchange cannot enable any positive-value placement
 * (including when the street has no empty slot to place into).
 */
function bestEnabledFavourPlacement(
  state: MainStreetState,
  coinsBefore: number,
  coinsAfter: number,
  horizon: number,
): { netValue: number; reward: number } | null {
  // No empty slot ⇒ nothing can be placed, so the exchange enables nothing.
  if (!state.streetGrid.some(slot => slot === null)) return null;

  let bestNet = Number.NEGATIVE_INFINITY;
  let bestReward = 0;
  let found = false;
  const consider = (card: BusinessCard | CommunitySpaceCard): void => {
    const effectiveCost = computeEffectiveBusinessPurchaseCost(state, card.cost);
    // Only placements the exchange *enables*: unaffordable before, affordable after.
    if (effectiveCost <= coinsBefore || effectiveCost > coinsAfter) return;
    let reward: number;
    let netValue: number;
    if (card.family === 'community-space') {
      // Audit rejection (2026-12-05): a zero-income space only counts as the
      // placement a favour exchange enables on a street that already earns a
      // healthy income — the placement gate must not be bypassed here.
      if (!hasHealthyIncomeStream(state)) return;
      const value = bestCommunitySpacePlacementValue(
        state,
        card,
        horizon,
        COMMUNITY_SPACE_SCORE_PENALTY,
      );
      if (!value) return;
      reward = value.gross;
      netValue = value.net;
    } else {
      reward = (card.baseIncome + bestPlacementSynergy(state, card)) * horizon;
      netValue = reward - effectiveCost;
    }
    if (netValue <= 0) return;
    if (netValue > bestNet) {
      bestNet = netValue;
      bestReward = reward;
      found = true;
    }
  };

  for (const card of state.market?.cards ?? []) {
    if (card.family === 'business' || card.family === 'community-space') {
      consider(card as BusinessCard | CommunitySpaceCard);
    }
  }
  for (const card of state.hand ?? []) {
    if (card.family === 'business' || card.family === 'community-space') {
      consider(card as BusinessCard | CommunitySpaceCard);
    }
  }
  return found ? { netValue: bestNet, reward: bestReward } : null;
}

/**
 * Decides whether a rep→coins Community Favour exchange is worth taking,
 * shared by the single-player `scoreAction` and the competitive
 * `competitiveFavourScore` so the two heuristics cannot diverge (AC2/AC3/AC4).
 *
 * The exchange must survive the reputation buffer (AC4), then enable a
 * positive-value placement (AC2), and that placement's gross reward over the
 * horizon must clear
 * {@link FAVOUR_REP_TO_COINS_MIN_REWARD_RATIO} × the reputation spent (AC3).
 */
function isRepToCoinsFavourWorthwhile(
  state: MainStreetState,
  coins: number,
  reputation: number,
  horizon: number,
): boolean {
  const repCost = state.config.favourRepToCoinsRepCost;
  // AC4: never spend into (or toward) reputation collapse.
  if (reputation < repCost + FAVOUR_REP_TO_COINS_MIN_REP_BUFFER) return false;

  const coinsAfter = coins + state.config.favourRepToCoinsCoinGain;
  const enabled = bestEnabledFavourPlacement(state, coins, coinsAfter, horizon);
  // AC2: no profitable placement becomes affordable ⇒ decline the exchange.
  if (!enabled) return false;
  // AC3: only early, high-value placements justify the reputation spent.
  return enabled.reward >= FAVOUR_REP_TO_COINS_MIN_REWARD_RATIO * repCost;
}

// ── RandomStrategy ──────────────────────────────────────────

// ── Same-week composite helpers (CG-0MT40HTYN008TJ6Q) ────────

/**
 * Whether applying the hand card at `handIndex` is a free same-week composite
 * — i.e. it was moved to the hand this turn, so the move already spent the
 * day's action and the apply costs nothing.
 *
 * @param state      Current game state (read-only by convention).
 * @param handIndex  Index into `state.hand`.
 * @returns `true` when the play would consume no action.
 */
export function isFreeSameWeekUpgradePlay(state: MainStreetState, handIndex: number): boolean {
  const card = (state.hand ?? [])[handIndex] as UpgradeCard | undefined;
  if (!card || card.family !== 'upgrade') return false;
  return state.justMovedUpgradeCardId != null && state.justMovedUpgradeCardId === card.id;
}

/**
 * The legal free same-week composite upgrade plays for the current state.
 *
 * These consume no daily action, so they are enumerated even when the budget
 * is spent (unlike every other action-consuming upgrade path). Eligibility
 * mirrors `playUpgradeFromHand`: enough coins, and a business matching the
 * upgrade's target at exactly its required level and below max level.
 *
 * @param state Current game state (read-only by convention).
 * @returns Legal `play-upgrade-from-hand` actions that cost no action.
 */
function sameWeekCompositeUpgradeActions(state: MainStreetState): PlayerAction[] {
  const actions: PlayerAction[] = [];
  const hand = state.hand ?? [];
  hand.forEach((card, handIndex) => {
    if (card.family !== 'upgrade') return;
    if (!isFreeSameWeekUpgradePlay(state, handIndex)) return;
    const upgrade = card as UpgradeCard;
    const requiredLevel = upgrade.requiredLevel ?? 0;
    for (let i = 0; i < state.streetGrid.length; i++) {
      const biz = state.streetGrid[i];
      if (
        biz !== null &&
        biz.name === upgrade.targetBusiness &&
        biz.level === requiredLevel &&
        biz.level < biz.maxLevel &&
        state.resourceBank.coins >= effectiveUpgradeCost(state, upgrade, i)
      ) {
        actions.push({ type: 'play-upgrade-from-hand', handIndex, targetSlot: i });
      }
    }
  });
  return actions;
}

/**
 * Whether playing the hand card at `handIndex` is a free same-week event
 * composite — i.e. the Investment event was taken to hand this turn, so the
 * move already spent the day's action and the play costs nothing
 * (CG-0MTFWBNL30043ZBM).
 *
 * @param state      Current game state (read-only by convention).
 * @param handIndex  Index into `state.hand`.
 * @returns `true` when the play would consume no action.
 */
export function isFreeSameWeekEventPlay(state: MainStreetState, handIndex: number): boolean {
  const card = (state.hand ?? [])[handIndex] as EventCard | undefined;
  if (!card || card.family !== 'event' || card.trigger !== 'Investment') return false;
  return state.justMovedEventCardId != null && state.justMovedEventCardId === card.id;
}

/**
 * The legal free same-week composite event plays for the current state.
 *
 * These consume no daily action, so they are enumerated even when the budget
 * is spent (unlike the action-consuming `buy-event` / held-event play paths).
 * Eligibility mirrors `playEventFromHand`: an affordable Investment event that
 * is not blocked by the Grand Opening placement gate.
 *
 * @param state Current game state (read-only by convention).
 * @returns Legal `play-event-from-hand` actions that cost no action.
 */
function sameWeekCompositeEventActions(state: MainStreetState): PlayerAction[] {
  const actions: PlayerAction[] = [];
  const hand = state.hand ?? [];
  hand.forEach((card, handIndex) => {
    if (!isFreeSameWeekEventPlay(state, handIndex)) return;
    const event = card as EventCard;
    if (state.resourceBank.coins < event.cost) return;
    if (
      String((event as any).id).startsWith('evt-grand-opening') &&
      !(state as any).businessPlacedThisTurn
    ) {
      return;
    }
    actions.push({ type: 'play-event-from-hand', handIndex });
  });
  return actions;
}

/**
 * Coins available to the acting seat: the competitive seat's own wallet when
 * a roster is present, otherwise the shared single-player `resourceBank`
 * (MS-0MV5VOIV40020KXT).
 */
function acquisitionCoins(state: MainStreetState, playerId?: number): number {
  if (isCompetitiveMode(state)) {
    const player = getCompetitivePlayer(state, playerId);
    if (player) return player.coins ?? 0;
  }
  return state.resourceBank.coins;
}

/**
 * Whether the acting seat has an income stream: at least one placed business
 * **it owns** with `baseIncome > 0` (MS-0MV5VOIV40020KXT).
 *
 * In competitive play only the seat's own businesses count
 * (`getSlotOwnerId === playerId`); single-player states have no owner tags, so
 * every placed business belongs to the acting seat. Community spaces carry
 * `baseIncome = 0` and so never establish a stream.
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns True when the seat owns at least one income-producing business.
 */
function hasIncomeStream(state: MainStreetState, playerId?: number): boolean {
  const competitive = isCompetitiveMode(state);
  const pid = playerId ?? state.activePlayerId ?? 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const biz = state.streetGrid[i];
    if (!biz || biz.baseIncome <= 0) continue;
    if (!competitive || getSlotOwnerId(state, i) === pid) return true;
  }
  return false;
}

/**
 * Per-turn base income the acting seat earns from its own placed businesses —
 * the measure behind the community-space healthy-income gate (audit rejection
 * of `MS-0MX5VC4C10071IW9`, 2026-12-05).
 *
 * Sums `baseIncome + incomeBonus` of every occupied street slot the seat
 * owns: in single-player (N=1) every placed card belongs to the acting seat,
 * and in competitive play only slots with `getSlotOwnerId === playerId`
 * count. Community spaces contribute 0 (base income 0), so they can never
 * satisfy their own gate; upgrades' income bonus is permanent and included.
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns Per-turn base income in coins.
 */
export function placedIncomePerTurn(
  state: MainStreetState,
  playerId?: number,
): number {
  const competitive = isCompetitiveMode(state);
  const pid = playerId ?? state.activePlayerId ?? 0;
  let total = 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (!card) continue;
    if (competitive && getSlotOwnerId(state, i) !== pid) continue;
    total += (card.baseIncome ?? 0) + (card.incomeBonus ?? 0);
  }
  return total;
}

/**
 * Whether the seat's street is income-healthy enough to support a community
 * space: per-turn income at or above {@link COMMUNITY_SPACE_MIN_INCOME}
 * (see {@link placedIncomePerTurn}).
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns `true` when the seat earns a healthy income stream.
 */
export function hasHealthyIncomeStream(
  state: MainStreetState,
  playerId?: number,
): boolean {
  return placedIncomePerTurn(state, playerId) >= COMMUNITY_SPACE_MIN_INCOME;
}

// ── Staff hiring benefit gate (audit rejection of MS-0MX5VC4C10071IW9) ──

/**
 * Number of businesses the acting seat has placed on its street — the
 * management surface a staff hire needs (audit rejection of
 * `MS-0MX5VC4C10071IW9`, 2026-12-10: "the AI took on staff when they had no
 * income and no businesses to manage").
 *
 * Community spaces are not counted: they have no employees to manage and no
 * income for a salary to be paid out of, so a street of parks alone must not
 * unlock hiring. Ownership follows {@link placedIncomePerTurn}: competitive
 * play counts only the acting seat's slots, single-player counts them all.
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns Count of placed business (non-community-space) cards.
 */
export function placedBusinessCount(
  state: MainStreetState,
  playerId?: number,
): number {
  const competitive = isCompetitiveMode(state);
  const pid = playerId ?? state.activePlayerId ?? 0;
  let total = 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (!card || card.family !== 'business') continue;
    if (competitive && getSlotOwnerId(state, i) !== pid) continue;
    total++;
  }
  return total;
}

/**
 * Total per-turn payroll of the seat's already-employed staff, using the same
 * effective-salary helper the engine charges with (`computeStaffSalaryCost`
 * over `getSalaryScopeSkills`), so an Operations Manager discount is reflected
 * and the AI's affordability check cannot diverge from the real deduction
 * (`applyStaffOngoingCosts`).
 *
 * @param state Current game state (read-only by convention).
 * @returns Sum of effective per-turn salaries in coins.
 */
export function totalStaffSalaryPerTurn(state: MainStreetState): number {
  return (state.staffCards ?? []).reduce(
    (sum, member) =>
      sum + computeStaffSalaryCost(getSalaryScopeSkills(member), member.ongoingCost ?? 0),
    0,
  );
}

/**
 * Whether hiring `action`'s staff member delivers a **clear benefit** to the
 * AI seat, rather than an unaffordable drain (audit rejection of
 * `MS-0MX5VC4C10071IW9`, 2026-12-10).
 *
 * A hire clears the gate only when all three hold:
 *
 *  1. **There is a street to manage** — at least one placed *business*
 *     ({@link placedBusinessCount}); community spaces alone never qualify.
 *  2. **The street earns income** — `placedIncomePerTurn > 0`; a seat with no
 *     income cannot pay a salary, so every hire would be a pure coin drain.
 *  3. **The salary is covered by that income** — the seat's per-turn income
 *     must cover its existing per-turn payroll plus the candidate's effective
 *     salary ({@link totalStaffSalaryPerTurn}), so staff never cost more than
 *     the street earns.
 *
 * The hire cost itself is already gated by `canPurchaseStaff` in the
 * enumeration, and business-staff hires are only enumerated with a legal
 * destination (`firstLegalStaffPlacement`), so this predicate adds the
 * *benefit* test without duplicating either check. It is applied as a filter
 * at the hire tier of {@link chooseGreedyAction} and as the hire's action
 * score, so neither the greedy chain nor `BankingGreedyStrategy`'s best-spend
 * comparison can choose a gated hire. Deterministic and RNG-free, so seeded
 * replays are unaffected.
 *
 * @param state  Current game state (read-only by convention).
 * @param action A `hire-staff` action from the market row.
 * @returns `true` when the hire is worth taking.
 */
export function isStaffHireWorthwhile(
  state: MainStreetState,
  action: HireStaffAction,
): boolean {
  const card = state.market.cards.find(c => c.id === action.cardId);
  if (!card || card.family !== 'staff') return false;

  // 1. A street with no business has nothing for staff to manage.
  if (placedBusinessCount(state) === 0) return false;

  // 2. A seat without income cannot carry a salary at all.
  const income = placedIncomePerTurn(state);
  if (income <= 0) return false;

  // 3. Payroll (existing + candidate, effective salaries) must fit in income.
  const salary = computeStaffSalaryCost(
    getSalaryScopeSkills(card),
    card.ongoingCost ?? 0,
  );
  return income >= totalStaffSalaryPerTurn(state) + salary;
}

/**
 * Whether the acting seat owns a valid target business for `card` — a placed
 * business it owns named `targetBusiness` at exactly `requiredLevel`, still
 * below `maxLevel` (MS-0MV5VOIV40020KXT).
 *
 * Mirrors the eligibility used by `canPurchaseUpgrade` and the
 * play-upgrade-from-hand enumeration, so the acquisition gate can never
 * diverge from what the AI could actually apply.
 *
 * @param state    Current game state (read-only by convention).
 * @param card     The upgrade card being considered.
 * @param playerId Owner index; defaults to the active player.
 * @returns True when a matching owned target exists.
 */
function ownsUpgradeTarget(
  state: MainStreetState,
  card: UpgradeCard,
  playerId?: number,
): boolean {
  const requiredLevel = card.requiredLevel ?? 0;
  const competitive = isCompetitiveMode(state);
  const pid = playerId ?? state.activePlayerId ?? 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const biz = state.streetGrid[i];
    if (!biz) continue;
    if (competitive && getSlotOwnerId(state, i) !== pid) continue;
    if (biz.name !== card.targetBusiness) continue;
    if (biz.level !== requiredLevel) continue;
    if (biz.level >= biz.maxLevel) continue;
    return true;
  }
  return false;
}

/**
 * Whether the acting seat may take `card` from the market into its hand
 * (MS-0MV5VOIV40020KXT). Two heuristic gates keep the three-slot hand stocked
 * with cards the seat can actually use:
 *
 *   - **business** — reject an unaffordable business (effective play cost
 *     exceeds the seat's coins) when the seat has no income stream: with no
 *     income there is no route to ever affording it.
 *   - **upgrade** — reject unless the seat owns the upgrade's target at the
 *     required level, matching the apply/play eligibility.
 *
 * Events, staff and any other family pass through unchanged. The gate is
 * applied in the acquisition *scoring* (not enumeration), so `RandomStrategy`
 * stays a uniform random baseline.
 *
 * @param state    Current game state (read-only by convention).
 * @param card     The market card being considered.
 * @param playerId Owner index; defaults to the active player.
 * @returns True when the card may be taken into the hand.
 */
function isAcquisitionEligible(
  state: MainStreetState,
  card: { family?: string; cost?: number; id?: string },
  playerId?: number,
): boolean {
  if (card.family === 'business') {
    const coins = acquisitionCoins(state, playerId);
    const effectiveCost = computeEffectiveBusinessPurchaseCost(state, card.cost ?? 0);
    if (effectiveCost > coins && !hasIncomeStream(state, playerId)) return false;
    return true;
  }
  if (card.family === 'upgrade') {
    return ownsUpgradeTarget(state, card as UpgradeCard, playerId);
  }
  if (card.family === 'community-space') {
    // Audit rejection (2026-12-05): a community space is never *hoarded*.
    // Taking one to hand is only worth the day's action when the street
    // already earns a healthy income, the card is affordable, and its best
    // penalised placement value is positive — i.e. it would be placed now
    // rather than parked in a hand full of zero-income parks.
    if (!hasHealthyIncomeStream(state, playerId)) return false;
    if (card.cost === undefined || card.id === undefined) return false;
    const marketCard = state.market.cards.find(c => c.id === card.id);
    if (!marketCard || marketCard.family !== 'community-space') return false;
    if (computeEffectiveBusinessPurchaseCost(state, card.cost) > acquisitionCoins(state, playerId)) return false;
    const horizon = isCompetitiveMode(state)
      ? aiCompetitivePlanningHorizon(state, playerId)
      : aiPlanningHorizon(state);
    const value = bestCommunitySpacePlacementValue(
      state,
      marketCard as CommunitySpaceCard,
      horizon,
      COMMUNITY_SPACE_SCORE_PENALTY,
    );
    return value !== null && value.net > 0;
  }
  return true;
}

/**
 * Value of spending the day's single action on a market acquisition — the
 * one tier shared by `move-to-hand` (non-event cards) and `buy-event`
 * (Investment events), because both cost the same action
 * (CG-0MTFWBNL30043ZBM). Ranking them in one tier (rather than a fixed
 * priority order) is what stops the event take from being starved now that
 * it is no longer a free extra action.
 *
 * - `buy-event`: the event's net play value ({@link scoreEventAction}).
 * - `move-to-hand`: the card's listed cost — a proxy for how valuable it is
 *   to lock in ahead of payment — but only when the card passes the
 *   acquisition gates ({@link isAcquisitionEligible}); a gated card scores 0
 *   so the caller's `> 0` check never selects it (MS-0MV5VOIV40020KXT).
 */
/**
 * How far above the seat's coin balance a business still counts as
 * *reachable* for hand maintenance: within this multiple the AI holds the card
 * so it can place it once the shortfall is earned
 * (`MS-0MX6024GT006M5N4`, parent AC2).
 *
 * Calibration evidence: the canonical greedy Monte Carlo set is run with the
 * constant at 2; a business at most twice the current balance is reachable
 * within the planning horizon (`aiPlanningHorizon`), while a farther target is
 * the hoarding the acquisition gate (`MS-0MV5VOIV40020KXT`) exists to stop.
 */
export const REACHABLE_BUSINESS_COST_MULTIPLE = 2;

/**
 * Coin-equivalent bonus added to a reachable business's acquisition score
 * while the seat holds no business card at all.
 *
 * Placement-first priority can only place what the hand contains
 * (`MS-0MX5VC4C10071IW9` AC2), so a hand with no business is worth fixing even
 * when another card's listed cost is a little higher. The bonus is large
 * enough to outrank any single comparable acquisition (an eligible upgrade or
 * event) but is only applied when the hand is business-less — once a business
 * is held, acquisition reverts to the plain lock-in value. Calibration
 * (`MS-0MX6027IR009OU28`): the canonical set stays inside every guardrail with
 * the bonus at 250, so it needs no retune.
 */
export const BUSINESS_IN_HAND_PREFERENCE_BONUS = 250;

/**
 * Coin reserve the AI must keep after a placement, by default
 * (`MS-0MX6024YP001NC7A`, parent AC3, producer answer Q2 = B).
 *
 * A business whose net heuristic value is zero or negative may still be
 * placed while the balance left behind stays at or above this floor — the
 * "take a risk" bound. Debt is never taken on this path.
 *
 * Calibration evidence (`MS-0MX6027IR009OU28`, drift report on
 * `55d42d13`): with the floor at 50 coins the canonical 200-seed / 60-turn set
 * drifts +0.5pt win rate (Easy), +0.6pt (Medium) and 0.0pt (Hard) against the
 * committed baseline, and coins/turn falls 1.8-3.1% — all far inside the
 * +/-0.25 win-rate and 30% coin tolerances, so no retune was required. The
 * floor is roughly half a day's typical income, so a placement can spend down a
 * thin wallet but always leaves enough for the next market row.
 */
export const PLACEMENT_LIQUIDITY_FLOOR = 50;

/**
 * Maximum debt (negative coin balance) a *strong hand* may take on
 * (`MS-0MX6025ZO0051IKZ`, parent AC3 strong-hand exception).
 *
 * The resulting balance must stay at or above `-MAX_PLACEMENT_DEBT`; beyond it
 * the placement is refused, so a single risky turn can never reach bankruptcy.
 * The bailout loan path (`MS-0MVPWS9L9001PVXG`) covers the temporary negative
 * balance in the meantime. Calibration evidence (`MS-0MX6027IR009OU28`): no
 * legal placement path can currently breach it (engine legality requires
 * affordability), and the canonical Monte Carlo set shows no bailout-driven
 * drift, so the ceiling stays at 200 coins.
 */
export const MAX_PLACEMENT_DEBT = 200;

/**
 * Synergy matches a business placement must anchor to count as a *strong
 * synergistic cluster* for the strong-hand exception (parent AC3, definition
 * of **strong hand** in `MS-0MX5VC4C10071IW9`).
 *
 * Calibration evidence: two matching neighbours is the smallest cluster the
 * community-space scoring treats as genuinely anchored
 * (`MS-0MUX8J9KJ005ZKDW`), so the exception cannot fire on a lone card. The
 * canonical Monte Carlo set (`MS-0MX6027IR009OU28`) stays inside every guardrail
 * with this threshold, so it needs no retune.
 */
export const STRONG_HAND_SYNERGY_MATCH_THRESHOLD = 2;

/**
 * Best number of synergy matches a card would anchor anywhere on the street.
 *
 * Counts, for every empty slot, the placed neighbours sharing at least one
 * `synergyTypes` entry with *card*, and returns the best count.
 *
 * @param state Current game state (read-only).
 * @param card  Card being considered for placement.
 * @returns The largest neighbour match count across empty slots (0 when
 *          nothing matches or no slot is free).
 */
function bestSynergyMatchCount(
  state: MainStreetState,
  card: BusinessCard,
): number {
  const cardTypes = new Set(card.synergyTypes ?? []);
  if (cardTypes.size === 0) return 0;
  let best = 0;
  for (let slot = 0; slot < state.streetGrid.length; slot += 1) {
    if (state.streetGrid[slot] !== null) continue;
    let count = 0;
    for (const neighbourIndex of neighbors(slot)) {
      const neighbour = state.streetGrid[neighbourIndex];
      if (!neighbour) continue;
      if ((neighbour.synergyTypes ?? []).some(type => cardTypes.has(type))) {
        count += 1;
      }
    }
    if (count > best) best = count;
  }
  return best;
}

/**
 * Whether placing a card costing *cost* coins stays inside the AI's risk
 * bounds (`MS-0MX6024YP001NC7A`, parent AC3).
 *
 * The default path may spend a business's cost only while the balance left
 * behind stays at or above {@link PLACEMENT_LIQUIDITY_FLOOR}; a
 * {@link isStrongHand strong hand} relaxes the floor to the debt ceiling
 * (`-MAX_PLACEMENT_DEBT`), which is the producer-agreed exception.
 *
 * Note that engine legality already requires affordability, so a purchase can
 * never by itself push the balance negative — the ceiling is a defensive bound
 * that keeps any future placement path (composite plays, discounts, deferred
 * payment) inside the same contract.
 *
 * @param state Current game state (read-only).
 * @param cost  Coins the placement would spend.
 * @returns `true` when the resulting balance is acceptable for this hand.
 */
export function isPlacementRiskAffordable(
  state: MainStreetState,
  cost: number,
): boolean {
  const remaining = state.resourceBank.coins - cost;
  const floor = isStrongHand(state) ? -MAX_PLACEMENT_DEBT : PLACEMENT_LIQUIDITY_FLOOR;
  return remaining >= floor;
}

/**
 * Whether the hand is *strong* for risk purposes (`MS-0MX6024YP001NC7A`,
 * parent AC3).
 *
 * A strong hand is the producer-agreed exception to the no-debt rule: the AI
 * may risk a negative coin balance (covered by the bailout loan) up to
 * {@link MAX_PLACEMENT_DEBT} to finish a placement that materially improves its
 * street. It is true when the hand holds either
 *
 *  - (a) a business **and an upgrade targeting it** (`targetBusiness` matches
 *    the business's `name`), or
 *  - (b) a business whose best placement anchors at least
 *    {@link STRONG_HAND_SYNERGY_MATCH_THRESHOLD} synergy neighbours.
 *
 * Community spaces never make a hand strong: they are not businesses.
 *
 * @param state Current game state (read-only).
 * @returns `true` when the hand qualifies for the debt-taking exception.
 */
export function isStrongHand(state: MainStreetState): boolean {
  const hand = state.hand ?? [];
  const businesses = hand.filter(
    (card): card is BusinessCard => card.family === 'business',
  );
  if (businesses.length === 0) return false;
  const upgrades = hand.filter(
    (card): card is UpgradeCard => card.family === 'upgrade',
  );
  const hasMatchingUpgrade = businesses.some(business =>
    upgrades.some(upgrade => upgrade.targetBusiness === business.name),
  );
  if (hasMatchingUpgrade) return true;
  return businesses.some(
    business =>
      bestSynergyMatchCount(state, business) >=
      STRONG_HAND_SYNERGY_MATCH_THRESHOLD,
  );
}

/** Whether the seat currently holds at least one business card. */
function holdsBusinessCard(state: MainStreetState): boolean {
  return (state.hand ?? []).some(card => card.family === 'business');
}

/**
 * Whether *card* is affordable now, or close enough to be *reachable* — within
 * {@link REACHABLE_BUSINESS_COST_MULTIPLE} times the seat's current coins.
 */
export function isReachableBusinessCard(
  state: MainStreetState,
  card: { cost: number },
): boolean {
  const coins = state.resourceBank.coins;
  if (card.cost <= coins) return true;
  return coins > 0 && card.cost <= coins * REACHABLE_BUSINESS_COST_MULTIPLE;
}

function scoreMarketAcquisition(
  state: MainStreetState,
  action: MoveToHandAction | BuyEventAction,
): number {
  if (action.type === 'buy-event') {
    return scoreEventAction(state, action);
  }
  const card = state.market.cards.find(c => c.id === action.cardId);
  if (!card) return 0;
  // The MS-0MV5VOIV40020KXT gates run first and are unchanged: an unaffordable
  // business with no income stream, or an upgrade without an owned target,
  // still scores 0 and is never taken.
  if (!isAcquisitionEligible(state, card)) return 0;
  // Business-in-hand maintenance (parent AC2): while the hand holds no
  // business, a reachable business outranks any comparable acquisition so the
  // placement-first chain always has something to place.
  if (
    card.family === 'business' &&
    !holdsBusinessCard(state) &&
    isReachableBusinessCard(state, card)
  ) {
    return card.cost + BUSINESS_IN_HAND_PREFERENCE_BONUS;
  }
  return card.cost;
}

/**
 * Discard candidates for a full hand, protecting the seat's last business card
 * (`MS-0MX6024GT006M5N4`, parent AC2).
 *
 * The discard tier values freeing a hand slot against the reputation paid, and
 * previously could pick the last business card as the cheapest card to let go
 * — leaving placement-first with nothing to place. The last business card is
 * therefore excluded whenever any other card is discardable; if it is the only
 * card left, it stays a candidate so the hand can still be freed.
 *
 * @param state        Current game state (read-only).
 * @param legalActions Enumerated legal actions.
 * @returns The `discard-from-hand` candidates to rank.
 */
export function discardCandidates(
  state: MainStreetState,
  legalActions: PlayerAction[],
): DiscardFromHandAction[] {
  const discards = legalActions.filter(
    a => a.type === 'discard-from-hand',
  ) as DiscardFromHandAction[];
  const hand = state.hand ?? [];
  const businessCount = hand.filter(card => card.family === 'business').length;
  if (businessCount > 1) return discards;
  const withoutLastBusiness = discards.filter(
    a => hand[a.handIndex]?.family !== 'business',
  );
  return withoutLastBusiness.length > 0 ? withoutLastBusiness : discards;
}

/**
 * Value of the best affordable market acquisition available this turn — the
 * capacity benefit of freeing a hand slot (CG-0MTQ7KUVF009ELQK).
 *
 * Returns 0 when the hand already has a free slot (freeing another has no
 * value) or when nothing in the market is affordable. Otherwise it mirrors
 * {@link scoreMarketAcquisition}'s move-to-hand proxy (a card's listed cost;
 * an event's net play value).
 *
 * Discard scoring subtracts the discarded card's coin cost (the reputation
 * loss) from this benefit, so the AI only discards when freeing a slot is
 * worth the reputation paid, and prefers lower-cost cards.
 */
function bestMarketAcquisitionValue(state: MainStreetState): number {
  const hand = state.hand ?? [];
  if (hand.length < (state.maxHandSize ?? 3)) return 0;
  let best = 0;
  for (const card of state.market.cards) {
    if (card.family === 'staff') continue;
    const cost = (card as { cost?: number }).cost ?? 0;
    if (state.resourceBank.coins < cost) continue;
    // Only cards the seat could actually take to hand count towards the
    // capacity benefit (MS-0MV5VOIV40020KXT).
    if (!isAcquisitionEligible(state, card)) continue;
    best = Math.max(
      best,
      card.family === 'event'
        ? scoreEventAction(state, { type: 'buy-event', cardId: card.id })
        : cost,
    );
  }
  return best;
}

/**
 * Whether a business / community-space placement action is worth taking
 * (AC2/AC3).
 *
 * Income-producing businesses are always eligible — the greedy chain's
 * behaviour for them is unchanged. A community space is only eligible when
 * its score is positive, i.e. its genuine value (synergy anchored for
 * neighbours + reputation − running cost × horizon) clears
 * {@link COMMUNITY_SPACE_SCORE_PENALTY}. This is what stops the AI spending
 * on a community space merely because it is the cheapest affordable card.
 */
function isPlacementEligible(
  state: MainStreetState,
  action: BuyBusinessAction | PlayBusinessFromHandAction,
  score: number,
): boolean {
  let family: string | undefined;
  if (action.type === 'buy-business') {
    family = state.market.cards.find(c => c.id === action.cardId)?.family;
  } else {
    family = (state.hand ?? [])[action.handIndex]?.family;
  }
  if (family !== 'community-space') return true;
  // Audit rejection (2026-12-05): a community space is only eligible on a
  // street that already earns a healthy income, on top of the positive-score
  // gate — however valuable its synergy anchor, it may not be built while the
  // street has no income of its own.
  return hasHealthyIncomeStream(state) && score > 0;
}

/**
 * Whether a business placement must be accepted even though its naive net
 * score is non-positive (`MS-0MX6025H8003L6KB`, parent AC3, producer Q2 = B).
 *
 * `aiPlanningHorizon` discounts future income late in a run, so a genuinely
 * useful marginal business can score at or below zero. The AI therefore takes
 * such a placement while the balance left behind stays at or above
 * {@link PLACEMENT_LIQUIDITY_FLOOR} (or, for a {@link isStrongHand strong hand},
 * inside {@link MAX_PLACEMENT_DEBT}) — see
 * {@link isPlacementRiskAffordable}.
 *
 * Community spaces are deliberately excluded: they keep their positive-score
 * gate (`COMMUNITY_SPACE_SCORE_PENALTY`, MS-0MUX8J9KJ005ZKDW), so this change
 * only ever admits income-producing businesses.
 *
 * @param state Current game state (read-only).
 * @param card  Business/community-space card being placed.
 * @param score The naive net placement score.
 * @returns `true` when the placement is acceptable under bounded risk.
 */
function isRiskAcceptablePlacement(
  state: MainStreetState,
  card: BusinessCard | CommunitySpaceCard,
  score: number,
  price: number = computeEffectiveBusinessPurchaseCost(state, card.cost),
): boolean {
  if (score > 0) return true;
  if (card.family !== 'business') return false;
  return isPlacementRiskAffordable(state, price);
}

/**
 * Selects a uniformly random legal action each turn.
 *
 * Baseline strategy used for Monte Carlo balance testing and as a
 * fallback when no heuristic improvement is available.
 */
export const RandomStrategy: MainStreetAiStrategy = {
  name: 'Random',

  chooseAction(state: MainStreetState, rng: () => number): PlayerAction {
    const legalActions = enumerateLegalActions(state);
    return pickRandom(legalActions, rng);
  },
};

// ── Greedy spending routine ─────────────────────────────────

/**
 * Whether *action* directly enables a business placement that can still be
 * taken this turn — the same-turn enabler exception to placement-first.
 *
 * Placement-first (`MS-0MX5VC4C10071IW9` AC1) means an affordable, legally
 * placeable business outranks every action that does not create or raise a
 * placement. Three kinds of action can:
 *
 *  - a **free same-week composite play** (`play-upgrade-from-hand` /
 *    `play-event-from-hand` for a card moved to hand this turn) costs no
 *    action, so it lifts value *and* leaves the placement budget intact
 *    (CG-0MT40HTYN008TJ6Q, CG-0MTH5CC4H003Q4B3);
 *  - a **move-to-hand of an affordable business** when a second action remains
 *    to spend on placing it, and the hand has capacity for it;
 *  - (nothing else — buying an upgrade, playing a held event, hiring staff or
 *    banking consume the action without creating a placement.)
 *
 * @param state  Current game state (read-only).
 * @param action Candidate action to classify.
 * @returns `true` when taking *action* leaves a business placement reachable
 *          in the same turn.
 */
export function enablesBusinessPlacement(
  state: MainStreetState,
  action: PlayerAction,
): boolean {
  if (action.type === 'play-upgrade-from-hand') {
    return isFreeSameWeekUpgradePlay(state, action.handIndex);
  }
  if (action.type === 'play-event-from-hand') {
    return isFreeSameWeekEventPlay(state, action.handIndex);
  }
  if (action.type === 'move-to-hand') {
    // The move spends one action; a placement must remain affordable *after*
    // it, so require a second action, an empty slot and a free hand slot.
    if ((state.actionsRemaining ?? 0) < 2) return false;
    if (!state.streetGrid.some(slot => slot === null)) return false;
    const hand = state.hand ?? [];
    if (hand.length >= (state.maxHandSize ?? 3)) return false;
    const card = state.market.cards.find(c => c.id === action.cardId);
    if (!card || card.family !== 'business') return false;
    // Reachable, not merely present: the placement must be affordable and the
    // acquisition gates (MS-0MV5VOIV40020KXT) must accept the card.
    if (state.resourceBank.coins < card.cost) return false;
    return isAcquisitionEligible(state, card);
  }
  return false;
}

/**
 * Selects the best *free* same-week composite play (upgrade apply or event
 * play) — these consume no action, so they must be taken before any spending
 * or banking decision (CG-0MT40HTYN008TJ6Q, CG-0MTH5CC4H003Q4B3).
 *
 * @returns The chosen free play, or `null` when none is available.
 */
function pickFreeCompositePlay(
  state: MainStreetState,
  legalActions: PlayerAction[],
  rng: () => number,
): PlayerAction | null {
  const freeCompositePlays: PlayerAction[] = [
    ...(legalActions.filter(
      a => a.type === 'play-upgrade-from-hand',
    ) as PlayUpgradeFromHandAction[]).filter(a => isFreeSameWeekUpgradePlay(state, a.handIndex)),
    ...(legalActions.filter(
      a => a.type === 'play-event-from-hand',
    ) as PlayEventFromHandAction[]).filter(a => isFreeSameWeekEventPlay(state, a.handIndex)),
  ];
  if (freeCompositePlays.length === 0) return null;
  return pickBest(freeCompositePlays, a => scoreAction(state, a), rng);
}

/**
 * Shared greedy spending routine following the PRD M3 priority chain:
 *
 *   0. Free same-week composite play (no action cost — a same-turn enabler)
 *   1. Play an affordable business from hand (best synergy placement)
 *   2. Buy a business (best synergy placement; promoted ahead of upgrades)
 *   3. Play an affordable (action-costing) upgrade from hand
 *   4. Buy an upgrade (highest income gain per coin)
 *   5. Spend the action on the best market acquisition
 *   6. Play a held Investment event with positive ROI
 *   7. Close a nuisance street card for a reputation boost
 *      (MS-0MURC6XO8005W57D)
 *   8. Discard from a full hand
 *   9. Steer a live storyline thread when the intervention's net value is
 *      positive (MS-0MWZ7C90G004G2FQ)
 *  10. Community Favour fallback
 *  11. Hire staff
 *  12. End turn
 *
 * **Placement-first ordering (`MS-0MX5VC4C10071IW9` AC1).** Business placement
 * is the chain's default intent: an affordable business is played from hand or
 * bought from the market *before* any action that does not itself enable a
 * placement this turn (upgrade apply or purchase, market acquisition, staff,
 * banking). The only actions allowed ahead of a placement are the free
 * same-week composite play at Priority 0, and — when no placement is directly
 * available — an enabling acquisition in the acquisition tier, both classified
 * by {@link enablesBusinessPlacement}. A `move-to-hand` never outranks an
 * affordable placement: buying the card *is* the placement, so the direct buy
 * wins; the move classification matters only when the direct purchase is
 * unavailable.
 *
 * This is the pure greedy baseline: it never banks actions with budget still
 * available. {@link BankingGreedyStrategy} layers the hoarding gate on top
 * and then delegates here.
 *
 * Ties at each priority level are broken randomly via `pickBest`.
 *
 * @param state        Current game state (read-only by convention).
 * @param rng          Seeded random number generator.
 * @param legalActions Pre-computed legal actions (recomputed when omitted).
 */
const chooseGreedyAction = (
  state: MainStreetState,
  rng: () => number,
  legalActions: PlayerAction[] = enumerateLegalActions(state),
): PlayerAction => {
    const handUpgradeActions = legalActions.filter(
      a => a.type === 'play-upgrade-from-hand',
    ) as PlayUpgradeFromHandAction[];
    const handEventActions = legalActions.filter(
      a => a.type === 'play-event-from-hand',
    ) as PlayEventFromHandAction[];

    // Priority 0: a free same-week composite play (upgrade apply or event
    // play) consumes no action, so it is taken before anything that spends
    // the budget — the rest of the day's plays stay available
    // (CG-0MT40HTYN008TJ6Q, CG-0MTH5CC4H003Q4B3). Classified as a same-turn
    // enabler: it can only raise a placement, never displace one.
    const enablingFreePlays = legalActions.filter(
      a =>
        (a.type === 'play-upgrade-from-hand' || a.type === 'play-event-from-hand') &&
        enablesBusinessPlacement(state, a),
    );
    if (enablingFreePlays.length > 0) {
      return pickBest(enablingFreePlays, a => scoreAction(state, a), rng);
    }

    // Priority 1: play an affordable business from hand (cost-at-play) with
    // the best synergy placement score. Community spaces only qualify when
    // their score clears the business-preference penalty (AC2/AC3).
    const handBusinessActions = (legalActions.filter(
      a => a.type === 'play-business-from-hand',
    ) as PlayBusinessFromHandAction[]).filter(a => {
      const card = (state.hand ?? [])[a.handIndex] as
        | BusinessCard
        | CommunitySpaceCard
        | undefined;
      if (!card) return false;
      const score = scorePlayBusinessFromHandAction(state, a);
      // Community spaces keep their positive-score gate; a business may be
      // placed at non-positive value while it stays inside the liquidity bound
      // (MS-0MX6025H8003L6KB).
      return isPlacementEligible(state, a, score) && isRiskAcceptablePlacement(state, card, score);
    });
    if (handBusinessActions.length > 0) {
      return pickBest(handBusinessActions, a => scorePlayBusinessFromHandAction(state, a), rng);
    }

    // Priority 2: buy business for best synergy placement (direct, immediate
    // pay) — promoted ahead of every upgrade/staff/acquisition tier so a
    // placeable business is the default spend (MS-0MX5VC4C10071IW9 AC1).
    // Community spaces only qualify when their score clears the
    // business-preference penalty (AC2/AC3).
    const businessActions = (legalActions.filter(a => a.type === 'buy-business') as BuyBusinessAction[])
      .filter(a => {
        const card = state.market.cards.find(c => c.id === a.cardId);
        // `buy-business` is enumerated only for business / community-space
        // cards, so narrowing here is safe (and keeps the risk gate typed).
        if (!card || (card.family !== 'business' && card.family !== 'community-space')) {
          return false;
        }
        const score = scoreBusinessAction(state, a);
        const cardPricing = computeBusinessAcquisitionPricing(
          state,
          card.cost,
          a.slotIndex,
          state.actionsRemaining ?? 1,
        );
        return (
          isPlacementEligible(state, a, score) &&
          isRiskAcceptablePlacement(state, card, score, cardPricing.price)
        );
      });
    if (businessActions.length > 0) {
      return pickBest(businessActions, a => scoreBusinessAction(state, a), rng);
    }

    // Priority 3: play an affordable upgrade from hand (cost-at-play). Upgrades
    // held from a previous day consume the daily action; the free same-week
    // composite was already handled by Priority 0 above.
    if (handUpgradeActions.length > 0) {
      return pickBest(handUpgradeActions, a => scorePlayUpgradeFromHandAction(state, a), rng);
    }

    // Priority 4: buy upgrades (highest income gain per coin)
    const upgradeActions = legalActions.filter(a => a.type === 'buy-upgrade') as BuyUpgradeAction[];
    if (upgradeActions.length > 0) {
      return pickBest(upgradeActions, a => scoreUpgradeAction(state, a), rng);
    }

    // Priority 5: spend this week's action on the best market acquisition.
    // Moving a non-event card to hand and taking an Investment event to hand
    // cost the same single action (CG-0MTFWBNL30043ZBM), so they compete in
    // one value-ranked tier — a fixed priority order would starve the event
    // path now that it is no longer a free extra action. The event score is
    // its net play value (cost included); the move-to-hand score stays the
    // card's listed cost (lock-in value) but is gated by the acquisition
    // rules — an unaffordable business with no income stream, or an upgrade
    // without an owned target, scores 0 (MS-0MV5VOIV40020KXT).
    // Value-negative acquisitions are skipped rather than taken for lack of
    // anything else.
    const acquisitionActions = legalActions.filter(
      a => a.type === 'move-to-hand' || a.type === 'buy-event',
    ) as (MoveToHandAction | BuyEventAction)[];
    if (acquisitionActions.length > 0) {
      const best = pickBest(acquisitionActions, a => scoreMarketAcquisition(state, a), rng);
      if (scoreMarketAcquisition(state, best) > 0) {
        return best;
      }
    }
    // Priority 6: play a held Investment event with positive ROI
    if (handEventActions.length > 0) {
      const bestEvent = pickBest(handEventActions, a => scorePlayEventFromHandAction(state, a), rng);
      if (scorePlayEventFromHandAction(state, bestEvent) > 0) {
        return bestEvent;
      }
    }

    // Priority 7: close a nuisance street card (negative effective per-turn
    // reputation) for a reputation boost (MS-0MURC6XO8005W57D). Enumerated
    // only for nuisance cards; taken only when the close's reputation value
    // clears the card's lost income over the horizon.
    const closeActions = legalActions.filter(
      a => a.type === 'close-business',
    ) as CloseBusinessAction[];
    if (closeActions.length > 0) {
      const best = pickBest(closeActions, a => scoreAction(state, a), rng);
      if (scoreAction(state, best) > 0) {
        return best;
      }
    }

    // Priority 8: discard from a full hand (frees capacity for moves).
    // Discarding costs the card's coin value in reputation, so only take it
    // when the capacity benefit outweighs the reputation loss; prefer the
    // lowest-cost card when several are worth discarding (CG-0MTQ7KUVF009ELQK).
    // The seat's last business card is protected while anything else can be
    // discarded (parent AC2, {@link discardCandidates}).
    const discardActions = discardCandidates(state, legalActions);
    if (discardActions.length > 0) {
      const best = pickBest(discardActions, a => scoreAction(state, a), rng);
      if (scoreAction(state, best) > 0) {
        return best;
      }
    }

    // Priority 9: steer a live storyline thread (MS-0MWZ7C90G004G2FQ).
    // A priced intervention costs the day's action, so it is only taken when
    // its net value is positive and no productive placement/upgrade/acquisition
    // beat it to the budget — "spend only when it beats its alternative uses
    // of the action". `scoreThreadIntervention` returns 0 for any option that
    // is not currently presented (unaffordable/condition-blocked), so this tier
    // can never reach an intervention the engine would refuse.
    const interventionActions = legalActions.filter(
      a => a.type === 'intervene-thread',
    ) as InterveneThreadAction[];
    if (interventionActions.length > 0) {
      const bestIntervention = pickBest(interventionActions, a => scoreAction(state, a), rng);
      if (scoreAction(state, bestIntervention) > 0) {
        return bestIntervention;
      }
    }

    // Priority 10: Community Favour fallback (CG-0MSTOATDQ005XDET).
    // A FREE once-per-turn exchange, reached only when nothing more
    // productive is available (no purchases/plays/moves). Only fires when
    // the best favour action is genuinely value-creating (score > 1:
    // e.g. rep-to-coins when cash-strapped). Neutral conversions (score 1)
    // are skipped — blindly burning coins for rep every turn destroys
    // liquidity and collapses the economy (a lossy exchange). This keeps
    // AI turns meaningful on an unaffordable market without dominating
    // normal purchases when affordable.
    const favourActions = legalActions.filter(
      a => a.type === 'community-favour',
    ) as CommunityFavourAction[];
    if (favourActions.length > 0) {
      const best = pickBest(favourActions, a => scoreAction(state, a), rng);
      if (scoreAction(state, best) > 1) {
        return best;
      }
    }

    // Priority 11: hire staff from the market row (CG-0MT3KZOBZ005IRYE).
    // Reached when no more productive purchase/play/move is available.
    // Hiring adds hand capacity and staff perks (GM actions, Accountant
    // refresh discount, ...), which beats ending the day early — but only
    // when it has a clear benefit: a street to manage, income, and payroll
    // the income can carry (audit rejection of MS-0MX5VC4C10071IW9,
    // 2026-12-10; see {isStaffHireWorthwhile}).
    const hireActions = (legalActions.filter(
      a => a.type === 'hire-staff',
    ) as HireStaffAction[]).filter(a => isStaffHireWorthwhile(state, a));
    if (hireActions.length > 0) {
      return pickBest(hireActions, a => scoreAction(state, a), rng);
    }

    // Priority 12: end turn
    return { type: 'end-turn' };
};

/**
 * A business placement the greedy chain would actually take this turn.
 *
 * Mirrors the Priority 1 / Priority 2 filters of {@link chooseGreedyAction}:
 * the action must be legal (already true for an enumerated action) *and*
 * placement-eligible, so a community space whose score does not clear
 * {@link COMMUNITY_SPACE_SCORE_PENALTY} is never treated as a placement.
 *
 * @param state  Current game state (read-only).
 * @param action Candidate action to classify.
 * @returns `true` for a viable `play-business-from-hand` / `buy-business`.
 */
function isViableBusinessPlacement(
  state: MainStreetState,
  action: PlayerAction,
): boolean {
  if (action.type === 'buy-business') {
    return isPlacementEligible(state, action, scoreBusinessAction(state, action));
  }
  if (action.type === 'play-business-from-hand') {
    return isPlacementEligible(
      state,
      action,
      scorePlayBusinessFromHandAction(state, action),
    );
  }
  return false;
}

// ── GreedyStrategy ──────────────────────────────────────────

/**
 * The pure greedy baseline strategy (PRD M3 priority chain).
 *
 * Never banks actions: whenever the daily budget still has actions, it
 * spends them via {@link chooseGreedyAction}. Kept unchanged so existing
 * balance baselines remain valid; banking lives in
 * {@link BankingGreedyStrategy} (CG-0MT3JMGA60091J8W, AC1).
 */
export const GreedyStrategy: MainStreetAiStrategy = {
  name: 'Greedy',

  chooseAction(state: MainStreetState, rng: () => number): PlayerAction {
    return chooseGreedyAction(state, rng);
  },
};

// ── BankingGreedyStrategy ───────────────────────────────────

/**
 * Banking-aware greedy strategy (CG-0MT3JMGA60091J8W).
 *
 * Behaves exactly like {@link GreedyStrategy} except for one extra decision
 * evaluated before spending: the expected value of *banking* the remaining
 * action(s) — {@link scoreBankOption}, whose hybrid visible + pipeline
 * look-ahead depth and aggressiveness scale with difficulty. When that value
 * exceeds the best immediate spend, the AI deliberately returns `end-turn`
 * with actions remaining so the engine banks them for a later multi-action
 * play (AC2). Otherwise it delegates to the shared greedy chain.
 *
 * At bank cap (2) or with no actions remaining the bank option scores 0, so
 * the cap needs no special case (AC4).
 *
 * **Placement-first guard (`MS-0MX5VC4C10071IW9` AC1).** Banking never outranks
 * a viable business placement, nor an action that enables one this same turn
 * ({@link enablesBusinessPlacement}): with either available the strategy
 * delegates straight to the greedy chain. "Smarter" must not mean "hoarding
 * while the street stands empty" — banking only pays when nothing placeable is
 * in reach (`MS-0MX6023DW001W6F1`).
 */
export const BankingGreedyStrategy: MainStreetAiStrategy = {
  name: 'BankingGreedy',

  chooseAction(state: MainStreetState, rng: () => number): PlayerAction {
    const legalActions = enumerateLegalActions(state);

    // Free same-week composite plays consume no action — take them before
    // considering a hoard so a free play is never traded for a bank.
    const freeComposite = pickFreeCompositePlay(state, legalActions, rng);
    if (freeComposite) {
      return freeComposite;
    }

    // Placement-first (MS-0MX5VC4C10071IW9 AC1): never bank an action away
    // while a business can be placed, or while an action can set one up this
    // turn. Banking stays available whenever neither exists, so the bank cap,
    // pipeline look-ahead and difficulty scaling are untouched.
    const placementAvailable = legalActions.some(
      a => isViableBusinessPlacement(state, a) || enablesBusinessPlacement(state, a),
    );
    if (placementAvailable) {
      return chooseGreedyAction(state, rng, legalActions);
    }

    // Deliberate hoarding: bank only when the expected value of the banked
    // action exceeds the value of the best immediate spend.
    const bankScore = scoreBankOption(state);
    if (bankScore > 0) {
      const bestSpend = Math.max(
        0,
        ...legalActions
          .filter(a => a.type !== 'end-turn')
          .map(a => scoreAction(state, a)),
      );
      if (bankScore > bestSpend) {
        return { type: 'end-turn' };
      }
    }

    return chooseGreedyAction(state, rng, legalActions);
  },
};

// ── AiPlayer ────────────────────────────────────────────────

/**
 * Main Street AI player binding a strategy and RNG.
 *
 * Extends the shared {@link AiPlayerBase} and adds `chooseAction` and
 * `playGame` convenience methods.
 */
export class MainStreetAiPlayer extends AiPlayerBase<MainStreetAiStrategy> {
  constructor(
    strategy: MainStreetAiStrategy = GreedyStrategy,
    rng: () => number = Math.random,
  ) {
    super(strategy, rng);
  }

  /**
   * Choose a single action for the current market phase.
   *
   * Delegates to the strategy, hiding the `rng` parameter from callers.
   */
  chooseAction(state: MainStreetState): PlayerAction {
    return this.strategy.chooseAction(state, this.rng);
  }

  /**
   * Run a complete game from setup to game-end.
   *
   * The caller is responsible for setting up the state (via
   * `setupMainStreetGame`). This method drives the game loop,
   * choosing actions each turn until the game ends.
   *
   * @param state An already-set-up MainStreetState (mutated in-place).
   */
  playGame(state: MainStreetState): void {
    while (state.gameResult === 'playing') {
      executeWeekStart(state);

      // Execute actions until end-turn is chosen or game ends
      let action = this.chooseAction(state);
      while (action.type !== 'end-turn') {
        executeAction(state, action);
        // Record AI action for transcript if recorder is present
        try {
          recordMainStreetEvent({ type: 'ai-action', turn: state.turn, strategy: this.strategy.name, action });
        } catch (_) {}
        if (state.gameResult !== 'playing') break;
        action = this.chooseAction(state);
      }

      const closing = processEndOfTurn(state);
      // Bankruptcy bailout (MS-0MVPWS9L9001PVXG): an AI seat auto-accepts the
      // largest loan option (parent Q5 = A) and the closing resumes — never
      // stalling on a pending offer. AI seats take no proactive loans.
      if (state.pendingLoanOffer) {
        resolvePendingLoanOffer(state, closing);
      }
      // Dual-choice incident (CG-0MTSHG8RP008E128): processEndOfTurn pauses
      // with choicePending when the drawn incident requires a decision.
      // Resolve it per the difficulty strategy so the sim never stalls.
      if (state.pendingEventChoice && !state.pendingEventChoice.resolved) {
        resolveAiEventChoice(state);
      }
      // A resolved choice can leave the seat negative, surfacing a bailout
      // offer from the resumed closing tail; resolve it too.
      if (state.pendingLoanOffer) {
        resolvePendingLoanOffer(state);
      }
    }
  }
}

// ── Dual-Choice Event Policy (CG-0MTSHG8RP008E128) ──────────────
// The Accept/Reject policy lives in the engine (MainStreetEngine) so headless
// convenience turns (executeFullTurn, playGame, the Monte Carlo harness) can
// resolve a pending choice without importing this strategy module (circular).
// Re-exported here so callers/tests importing the AI module's public API are
// unchanged. resolveAiEventChoice is kept as a thin wrapper (same semantics:
// resolve the pending choice per difficulty and finish the deferred closing).
export {
  AI_EVENT_CHOICE_SIGNIFICANTLY_WORSE_RATIO,
  PIGGYBACK_DIFFICULTY_PROFILES,
  canAffordPiggybackJoinFully,
  decideEventChoice,
  decidePiggyback,
  decidePiggybackForAllSeats,
  decidePiggybackForSeat,
  eventSeverity,
  piggybackBalanceFloor,
  projectEventCoinDelta,
  resolvePendingEventChoice,
} from './MainStreetEngine';

/**
 * Resolves a pending dual-choice incident using the difficulty-based policy
 * (Easy/Medium/Hard from `state.config.difficultyName`) and completes the
 * deferred closing, so headless/AI turns never stall on a pending choice
 * (AC21-23). Records the decision via the engine's resolveEventChoice
 * (identical transcript shape to a player choice).
 *
 * @param state Current game state (mutated). No-op when no choice is pending.
 */
export function resolveAiEventChoice(state: MainStreetState): void {
  resolvePendingEventChoice(state);
}

// ── Scoring Helpers ─────────────────────────────────────────

/**
 * Score an upgrade action.
 *
 *   score = incomeBonus * horizon - cost
 *
 * where `horizon` is the AI planning horizon derived from the distance to
 * the win threshold (`aiPlanningHorizon`, CG-0MSLXJCHH001DLIO). Higher
 * income bonus upgrades are preferred; a larger horizon scales the value
 * of future income, so early-game (far-from-threshold) upgrades score higher.
 */
function scoreUpgradeAction(
  state: MainStreetState,
  action: BuyUpgradeAction,
): number {
  const card = state.market.cards.find(
    c => c.id === action.cardId && c.family === 'upgrade',
  ) as UpgradeCard | undefined;
  if (!card) return 0;

  const horizon = aiPlanningHorizon(state);
  // Use the effective (discounted) cost so the AI values an upgrade at the
  // price it will actually pay at the chosen target (CG-0MTKMGL66004I0PC).
  const cost =
    action.targetSlot !== undefined
      ? effectiveUpgradeCost(state, card, action.targetSlot)
      : bestEffectiveUpgradeCost(state, card);
  return card.incomeBonus * horizon - cost;
}

/**
 * Score a business or community-space placement.
 *
 * Income-producing businesses:
 *
 *   score = (baseIncome + projectedSynergyBonus) * horizon - cost
 *
 * `projectedSynergyBonus` is evaluated at `candidateSlot` as if the business
 * were already placed there. `horizon` is the AI planning horizon derived
 * from the distance to the win threshold (`aiPlanningHorizon`,
 * CG-0MSLXJCHH001DLIO). Higher scores favour early high-synergy placements.
 *
 * Community spaces are scored separately (AC2) via
 * {@link scoreCommunitySpacePlacement}: zero base income, the synergy they
 * anchor for neighbours, their reputation output, the placement cost, the
 * ongoing running cost × horizon, and the business-preference penalty
 * ({@link COMMUNITY_SPACE_SCORE_PENALTY}).
 */
function scoreBusinessAction(
  state: MainStreetState,
  action: BuyBusinessAction,
): number {
  const card = state.market.cards.find(c => c.id === action.cardId) as
    | BusinessCard
    | CommunitySpaceCard
    | undefined;
  if (!card) return 0;

  const horizon = aiPlanningHorizon(state);
  // Charge the same applicable composite price the engine will deduct
  // (premium at 1 action, listed + 2 actions at ≥ 2) so valuation cannot
  // disagree with the charge (MS-0MXAX1TY40051RS8).
  const pricing = computeBusinessAcquisitionPricing(
    state,
    card.cost,
    action.slotIndex,
    state.actionsRemaining ?? 1,
  );
  if (card.family === 'community-space') {
    return scoreCommunitySpacePlacement(
      state,
      card,
      action.slotIndex,
      horizon,
      undefined,
      pricing.price,
    );
  }

  // Simulate placement: shallow-clone the grid and insert the new card
  const simulatedGrid = [...state.streetGrid];
  simulatedGrid[action.slotIndex] = card;

  // Projected synergy bonus for the new card at the candidate slot
  const projectedSynergyBonus = computeSynergyBonus(
    simulatedGrid,
    action.slotIndex,
    state.config.synergyBonusPerNeighbor,
  );

  return (card.baseIncome + projectedSynergyBonus) * horizon - pricing.price;
}

/**
 * Score taking an Investment event from the market to the player's hand.
 *
 * The take costs the day's **one action** (CG-0MTFWBNL30043ZBM), exactly like
 * a business `move-to-hand`, so the AI judges it as a competing use of that
 * action rather than a free extra. The score is therefore the event's **net
 * final-score value once played** — `coinDelta + reputationDelta - cost` —
 * matching {@link scorePlayEventFromHandAction}: an event is only worth
 * spending the action to acquire when playing it later is itself
 * value-positive.
 *
 * No coins are deducted at take time (cost-at-play, CG-0MT5W1V4D007NN8Q): the
 * subtraction is the deferred play cost, not an immediate charge. Reputation
 * is valued at 1 point per unit (plain count), matching the final score
 * function (CG-0MT3J8FXG006RCOA).
 */
function scoreEventAction(
  state: MainStreetState,
  action: BuyEventAction,
): number {
  const card = state.market.cards.find(
    c => c.id === action.cardId && c.family === 'event',
  ) as EventCard | undefined;
  if (!card) return 0;

  // Project the event's actual payout rather than its static `coinDelta`
  // (MS-0MVCS8A0L0000H7X AC2/AC4): a `SpecificSynergy` event — notably the
  // dynamic-synergy Grand Opening — pays per matching business, so the AI's
  // net play value must track that. `projectEventCoinDelta` shares the
  // resolution-time synergy resolver with the live payout.
  return projectEventCoinDelta(state, card) + card.reputationDelta - card.cost;
}

/**
 * Scores playing a business or community space from hand: the same placement
 * heuristics as `scoreBusinessAction` (income + synergy over the horizon for
 * businesses; {@link scoreCommunitySpacePlacement} for community spaces),
 * with the card located in the hand instead of the market.
 */
function scorePlayBusinessFromHandAction(
  state: MainStreetState,
  action: PlayBusinessFromHandAction,
): number {
  const card = (state.hand ?? [])[action.handIndex] as
    | BusinessCard
    | CommunitySpaceCard
    | undefined;
  if (!card) return 0;

  const horizon = aiPlanningHorizon(state);
  if (card.family === 'community-space') {
    return scoreCommunitySpacePlacement(state, card, action.slotIndex, horizon);
  }

  const simulatedGrid = [...state.streetGrid];
  simulatedGrid[action.slotIndex] = card;
  const projectedSynergyBonus = computeSynergyBonus(
    simulatedGrid,
    action.slotIndex,
    state.config.synergyBonusPerNeighbor,
  );
  return (card.baseIncome + projectedSynergyBonus) * horizon - computeEffectiveBusinessPurchaseCost(state, card.cost);
}

/**
 * Scores playing an upgrade from hand: income bonus over the horizon minus
 * the cost paid at play time.
 */
function scorePlayUpgradeFromHandAction(
  state: MainStreetState,
  action: PlayUpgradeFromHandAction,
): number {
  const card = (state.hand ?? [])[action.handIndex] as UpgradeCard | undefined;
  if (!card) return 0;
  const horizon = aiPlanningHorizon(state);
  // Effective (discounted) cost for the chosen target (CG-0MTKMGL66004I0PC).
  const cost =
    action.targetSlot !== undefined
      ? effectiveUpgradeCost(state, card, action.targetSlot)
      : bestEffectiveUpgradeCost(state, card);
  return card.incomeBonus * horizon - cost;
}

/**
 * Scores playing an Investment event from hand: coin/reputation value minus
 * the cost paid at play time.
 */
function scorePlayEventFromHandAction(
  state: MainStreetState,
  action: PlayEventFromHandAction,
): number {
  const card = (state.hand ?? [])[action.handIndex] as EventCard | undefined;
  if (!card) return 0;
  // Same shared projection as {@link scoreEventAction} so taking the event
  // and playing it value the identical dynamic payout (AC5).
  return projectEventCoinDelta(state, card) + card.reputationDelta - card.cost;
}

// ── Storyline thread policy (MS-0MWZ7C90G004G2FQ) ──────────
//
// Beats need no new AI path: a due beat supplies the week's incident through
// the ordinary `pendingEventChoice` seam, so `decideEventChoice` (cost-aware,
// RNG-free) already resolves it in headless and competitive runs. The only new
// decision is whether to spend an action steering a live thread, which lives
// here so the greedy chain can value it against its alternative uses.

/**
 * Coin-equivalent value of defusing a thread before its fuse expires: it earns
 * the arc's run perk and avoids its burnout scar, and it keeps the escalated
 * beat out of the week's incident slot.
 */
export const THREAD_INTERVENTION_DEFUSE_VALUE = 400;

/**
 * Value of an intervention branch that advances the fuse instead of ending the
 * arc. Advance is a real (if small) setback — the thread is one week closer to
 * its beat — so a branch that only advances never outranks ending the turn on
 * its own; it can still pay when its declared `extraEffect` is generous.
 */
export const THREAD_INTERVENTION_ADVANCE_VALUE = -150;

/** Coin-equivalent value of one free-intervention grant (one saved action). */
export const THREAD_INTERVENTION_GRANT_VALUE = 200;

/**
 * Coin-equivalent value of one run payoff shape (`MS-0MWZ7C7WH00578YD`).
 *
 * Interpreted from the same declarative data the engine applies, so a new arc
 * payoff profile needs no policy change. Reputation and coins are both worth
 * one final-score point, so the magnitudes stay comparable to the other
 * action scores.
 *
 * @param shape   The declarative payoff shape.
 * @param horizon The AI planning horizon (weeks a per-week effect is valued over).
 */
export function runPayoffScoreValue(shape: RunPayoffShape, horizon: number): number {
  switch (shape.type) {
    case 'income-multiplier':
      // Percentage income swing expressed in coin-equivalent units.
      return Math.round((shape.multiplier - 1) * 1000);
    case 'reputation-per-week':
      return shape.amount * horizon;
    case 'free-intervention':
      return Math.max(0, shape.grants) * THREAD_INTERVENTION_GRANT_VALUE;
    default:
      return 0;
  }
}

/**
 * Scores steering one live storyline thread with the chosen intervention
 * option (MS-0MWZ7C90G004G2FQ).
 *
 * The score is the option's **net value against letting the thread run**:
 *
 *   score = branch value + (extraEffect − cost)
 *
 * where `branch value` is {@link THREAD_INTERVENTION_DEFUSE_VALUE} plus the
 * arc's declared perk and minus the burnout scar it avoids for a branch that
 * ends the arc, and {@link THREAD_INTERVENTION_ADVANCE_VALUE} for a branch
 * that only advances the fuse. The declared `cost` is what the option spends and
 * `extraEffect` is what it grants, both in coin-equivalent units (reputation
 * valued 1:1, matching the final score).
 *
 * The option must come from {@link getThreadInterventionOptions} — the same
 * draw-time filtered list the player sees — so an unaffordable or
 * condition-blocked option scores 0 and is never chosen; resolution can then
 * never throw for an insufficient budget. The branch is selected by the shared
 * declarative resolver, so the policy reads exactly the state the engine will
 * read, and no RNG is drawn.
 *
 * @param state   Current game state (read-only). In competitive mode the acting
 *                seat's wallet must be bound onto `state` (`bindCompetitiveSeat`).
 * @param action  The intervention action to score.
 * @param horizon Planning horizon for per-week payoff values (defaults to the
 *                single-player horizon).
 * @returns Numeric score (higher is better); 0 when the thread is settled or
 *          the option is not currently presented.
 */
export function scoreThreadIntervention(
  state: MainStreetState,
  action: InterveneThreadAction,
  horizon: number = aiPlanningHorizon(state),
): number {
  const thread = storylineThreadFor(state.storylineThreads ?? [], action.threadId);
  if (!thread || !isStorylineInterventionLive(thread)) return 0;
  const option = getThreadInterventionOptions(state, action.threadId).find(
    (candidate) => candidate.label === action.optionLabel,
  );
  // Not presented (unaffordable or condition-blocked): never a legal choice.
  if (!option) return 0;
  const branch = selectInterventionSuccessor(state, option);
  const profile = storylinePayoffProfile(thread.id);
  const branchValue =
    branch.successorId === null
      ? THREAD_INTERVENTION_DEFUSE_VALUE +
        runPayoffScoreValue(profile.perk, horizon) -
        runPayoffScoreValue(profile.debuff, horizon)
      : THREAD_INTERVENTION_ADVANCE_VALUE;
  const cost = (option.cost?.coins ?? 0) + (option.cost?.reputation ?? 0);
  const extra =
    (option.extraEffect?.coins ?? 0) + (option.extraEffect?.reputation ?? 0);
  return branchValue + extra - cost;
}

/**
 * Every intervention the presented list offers on a live thread.
 *
 * Threads are **run-scoped**, including in competitive play (one shared
 * `storylineThreads` list, never per-seat copies), so both single-player and
 * competitive enumeration use this helper. The option list is the same
 * draw-time compiled list the player sees, so a priced the seat cannot pay is
 * absent rather than offered and then refused.
 *
 * @param state Current game state (read-only).
 * @returns One `intervene-thread` action per presented option, thread order.
 */
export function enumerateThreadInterventionActions(
  state: MainStreetState,
): InterveneThreadAction[] {
  const actions: InterveneThreadAction[] = [];
  for (const thread of state.storylineThreads ?? []) {
    if (!isStorylineInterventionLive(thread)) continue;
    for (const option of getThreadInterventionOptions(state, thread.id)) {
      actions.push({
        type: 'intervene-thread',
        threadId: thread.id,
        optionLabel: option.label,
      });
    }
  }
  return actions;
}

// ── Public Scoring API ──────────────────────────────────────

/**
 * Score a single PlayerAction for the given state using the Greedy heuristics.
 *
 * Scores are in "net coin-equivalent value" units:
 *   - `buy-upgrade`:  `incomeBonus * horizon - cost`
 *   - `buy-business`: `(baseIncome + projectedSynergyBonus) * horizon - cost`
 *   - `buy-event`:    `coinDelta + reputationDelta - cost` (net play value;
 *                     the take itself spends the day's one action)
 *   - `play-event`:   fixed bonus of 5 (prefer playing over end-turn)
 *   - `close-business`: the card's reputation consequence in coin-equivalent
 *                     value minus the card's lost income over the horizon
 *                     (MS-0MURC6XO8005W57D)
 *   - `intervene-thread`: net value of steering a live storyline thread
 *                     ({@link scoreThreadIntervention}), 0 when the
 *                     intervention is not presented (MS-0MWZ7C90G004G2FQ)
 *   - `end-turn`:     0 (baseline / fallback)
 *
 * `horizon` is the AI planning horizon derived from the distance to the
 * win threshold (`aiPlanningHorizon`, CG-0MSLXJCHH001DLIO), replacing the
 * former PRD Appendix A `remainingTurns = maxTurns - turn` factor now that
 * default presets are unlimited.
 *
 * @param state  Current game state (read-only by convention).
 * @param action The action to score.
 * @returns Numeric score (higher is better).
 */
export function scoreAction(state: MainStreetState, action: PlayerAction): number {
  switch (action.type) {
    case 'buy-upgrade':
      return scoreUpgradeAction(state, action);
    case 'buy-business':
      return scoreBusinessAction(state, action);
    case 'buy-event':
      return scoreEventAction(state, action);
    case 'play-business-from-hand':
      return scorePlayBusinessFromHandAction(state, action);
    case 'play-upgrade-from-hand':
      return scorePlayUpgradeFromHandAction(state, action);
    case 'play-event-from-hand':
      return scorePlayEventFromHandAction(state, action);
    case 'play-event': {
      const card = (state.hand ?? []).find(c => c.family === 'event') as EventCard | undefined;
      return card
        ? card.coinDelta + card.reputationDelta - card.cost
        : 0;
    }
    case 'move-to-hand':
      return 0;
    case 'discard-from-hand': {
      // Discarding costs the card's coin value in reputation; weigh that
      // against the capacity benefit of freeing a hand slot so the AI only
      // discards when it is worth it, and prefers lower-cost cards
      // (CG-0MTQ7KUVF009ELQK).
      const card = (state.hand ?? [])[action.handIndex];
      if (!card) return 0;
      return bestMarketAcquisitionValue(state) - (card.cost ?? 0);
    }
    case 'end-turn':
      return 0;
    case 'close-business':
      return scoreCloseBusinessAction(state, action);
    case 'intervene-thread':
      return scoreThreadIntervention(state, action);
    // Action economy actions (CG-0MSTOF1N5005PK2R). Minimal scoring for now;
    // the AI strategy child (CG-0MSX41S7I009MMZN) refines budget-aware scoring.
    case 'buy-and-place':
      return scoreBusinessAction(state, { type: 'buy-business', cardId: action.cardId, slotIndex: action.slotIndex });
    case 'hire-staff':
      // Net value of expanded hand slots vs. cost + ongoing cost (rough
      // estimate) — but a hire with no clear benefit scores 0, exactly like
      // ending the day, so it is never chosen as a spend (audit rejection of
      // MS-0MX5VC4C10071IW9, 2026-12-10; see {isStaffHireWorthwhile}).
      return isStaffHireWorthwhile(state, action) ? 2 : 0;
    case 'peek-incident-deck':
      // Staff peek skill (CG-0MSXOW6GN008ZSMN): foresight is mildly useful,
      // but a greedy heuristic cannot exploit the revealed card, so it scores
      // below most productive actions.
      return 1;
    case 'community-favour':
      // Community Favour (CG-0MSTOATDQ005XDET): a free fallback when the
      // player cannot afford purchases. rep-to-coins only scores above the
      // neutral default when the exchange passes the shared enablement +
      // value/timing gate (AC2/AC3) and leaves the reputation buffer intact
      // (AC4). Otherwise it stays a neutral (score 1) legal fallback that
      // never outranks purchases.
      if (action.direction === 'rep-to-coins') {
        return isRepToCoinsFavourWorthwhile(
          state,
          state.resourceBank.coins,
          state.resourceBank.reputation,
          aiPlanningHorizon(state),
        )
          ? 3
          : 1;
      }
      // coins-to-rep: spending scarce coins on reputation is rarely better
      // than buying cards; stays as a legal fallback at the low default.
      return 1;
    case 'buy-and-place-upgrade':
      return scoreUpgradeAction(state, { type: 'buy-upgrade', cardId: action.cardId, targetSlot: action.targetSlot });
    default:
      return 0;
  }
}

/**
 * Scores closing the street card at `action.slotIndex`
 * (MS-0MURC6XO8005W57D).
 *
 * The close's reputation consequence is converted to coin-equivalent value at
 * the Community Favour exchange rate (`favourRepToCoinsRepCost` rep ↔
 * `favourRepToCoinsCoinGain` coins) so it can be compared against the AI's
 * other economic actions. A nuisance card (negative effective per-turn
 * reputation, e.g. the Pawn Shop) therefore scores **positive** — closing it
 * is a boost — while a reputation-positive card scores negative, so the AI
 * avoids closing cards that prop up the street's standing. The card's lost
 * per-turn income over the planning horizon is subtracted so a high-income
 * card is not demolished purely for its rep delta (a real close also forfeits
 * that slot's future earnings).
 *
 * @param state  Current game state (read-only by convention).
 * @param action The close action to score.
 * @returns Numeric score in coin-equivalent units (higher is better).
 */
export function scoreCloseBusinessAction(
  state: MainStreetState,
  action: CloseBusinessAction,
): number {
  const card = state.streetGrid[action.slotIndex];
  if (!card) return 0;
  const deltaRep = closeReputationDelta(state, action.slotIndex);
  // Coin-equivalent value of the reputation change via the Community Favour
  // exchange rate. Falls back to 1:1 when the config is degenerate.
  const repToCoins = state.config.favourRepToCoinsRepCost > 0
    ? state.config.favourRepToCoinsCoinGain / state.config.favourRepToCoinsRepCost
    : 1;
  const repValue = deltaRep * repToCoins;
  const lostIncomeValue =
    (card.currentIncome ?? card.baseIncome ?? 0) * aiPlanningHorizon(state);
  return repValue - lostIncomeValue;
}

/**
 * Enumerate all legal actions for the given state and compute a heuristic
 * score for each one.
 *
 * This is the primary building block for the Greedy strategy.  Callers can
 * sort by score descending or pass the results directly to `pickBest` to
 * select the highest-scoring action with tie-breaking.
 *
 * Note: the deprecated hint subsystem was removed (MS-0MVPWQLIH008R5M3) —
 * this enumerator no longer has the hint generator as a consumer.
 *
 * @param state Current game state.
 * @returns Array of `{ action, score }` pairs for every legal action.
 */
export function enumerateAndScoreActions(
  state: MainStreetState,
): Array<{ action: PlayerAction; score: number }> {
  return enumerateLegalActions(state).map(action => ({
    action,
    score: scoreAction(state, action),
  }));
}

// ── Competitive mode: ownership-aware, staff-free AI (CG-0MT5X3N79002S038) ──
//
// The single-player helpers above assume the AI owns the whole street and
// controls the shared wallet / hand / staff. In competitive mode (N >= 2)
// each player has an independent PlayerRecord and every street slot is
// owner-tagged. This section adds a parallel decision layer used by the
// opponent:
//
//   - enumerateCompetitiveLegalActions(state, playerId): legal actions for
//     the ACTING player, with staff actions (hire-staff, peek-incident-deck)
//     EXCLUDED — staff are player-only in competitive mode.
//   - scoreCompetitiveAction(state, action, playerId): value scored against
//     the acting player's OWN resources and owned businesses, with the
//     planning horizon derived from the acting player's own score vs. the
//     win threshold.
//   - CompetitiveGreedyStrategy: the Greedy priority chain wired to the two
//     helpers above.
//
// Single-player paths (enumerateLegalActions / scoreAction / GreedyStrategy)
// are untouched — N=1 keeps using them byte-for-byte (AC4).

/**
 * True when the state carries a competitive roster (N >= 2 players).
 *
 * N=1 is the single-player case and deliberately returns `false` so the
 * legacy helpers keep being used unchanged.
 */
export function isCompetitiveMode(state: MainStreetState): boolean {
  return (state.players?.length ?? 0) > 1;
}

/**
 * Resolves the acting player's record in competitive mode.
 *
 * @param state    Current game state.
 * @param playerId Owner index; defaults to the active player (0 if unset).
 * @returns The `PlayerRecord`, or `undefined` in single-player states.
 */
export function getCompetitivePlayer(
  state: MainStreetState,
  playerId?: number,
): PlayerRecord | undefined {
  if (!state.players || state.players.length === 0) return undefined;
  const id = playerId ?? state.activePlayerId ?? 0;
  return state.players[id];
}

/**
 * Resolves the decision-policy difficulty for a competitive seat
 * (MS-0MUTU8ICD002I1MK).
 *
 * AI seats use their own per-seat `aiDifficulty`; producer decision Q3
 * (epic MS-0MUTTVR5K002ZDUP) scopes this to the opponent's decision policy
 * only. Human seats, single-player states and legacy saves without a per-seat
 * difficulty fall back to the shared `state.config.difficultyName`.
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns Difficulty gating the acting seat's AI policy.
 */
export function resolveSeatDifficulty(
  state: MainStreetState,
  playerId?: number,
): DifficultyName {
  const player = getCompetitivePlayer(state, playerId);
  return player?.aiDifficulty ?? state.config.difficultyName;
}

/**
 * Competitive planning horizon: the number of future turns a purchase is
 * expected to yield, derived from the ACTING PLAYER'S OWN score versus the
 * *effective* win threshold (`effectiveWinThreshold`; not the shared
 * `computeScore`).
 *
 *   horizon = clamp(ceil((effectiveWinThreshold - player.score) / scorePace), floor, cap)
 *
 * A player far from the threshold values future income more (larger
 * horizon) than a player about to win — the ownership-aware counterpart of
 * `aiPlanningHorizon` (CG-0MSLXJCHH001DLIO; MS-0MUZK64R5008Z8MA).
 *
 * @param state    Current game state (read-only by convention).
 * @param playerId Owner index; defaults to the active player.
 * @returns Horizon in turns, always within [AI_HORIZON_FLOOR, AI_HORIZON_CAP].
 */
export function aiCompetitivePlanningHorizon(
  state: MainStreetState,
  playerId?: number,
): number {
  // N=1 keeps the legacy shared-wallet horizon (per-player records are not
  // maintained in single-player flow).
  if (!isCompetitiveMode(state)) return aiPlanningHorizon(state);
  const player = getCompetitivePlayer(state, playerId);
  if (!player) return aiPlanningHorizon(state);
  const distance = effectiveWinThreshold(state) - (player.score ?? 0);
  const raw = Math.ceil(distance / AI_SCORE_PACE);
  return Math.min(AI_HORIZON_CAP, Math.max(AI_HORIZON_FLOOR, raw));
}

/** Empty street slots for the competitive board (owner tag wins). */
function competitiveEmptySlots(state: MainStreetState): number[] {
  const slots: number[] = [];
  for (let i = 0; i < state.streetGrid.length; i++) {
    const tag = state.ownerTaggedGrid?.[i];
    const empty = tag ? tag.ownerId === null : state.streetGrid[i] === null;
    if (empty) slots.push(i);
  }
  return slots;
}

/**
 * Street slots owned by `playerId` that are valid targets for `card`
 * (name match, required level, below max level). Only the acting player's
 * own businesses are upgradeable in competitive mode.
 */
function competitiveUpgradeTargets(
  state: MainStreetState,
  card: UpgradeCard,
  playerId: number,
): number[] {
  const requiredLevel = card.requiredLevel ?? 0;
  const targets: number[] = [];
  for (let i = 0; i < state.streetGrid.length; i++) {
    const biz = state.streetGrid[i];
    if (!biz) continue;
    if (getSlotOwnerId(state, i) !== playerId) continue;
    if (biz.name !== card.targetBusiness) continue;
    if (biz.level !== requiredLevel) continue;
    if (biz.level >= biz.maxLevel) continue;
    targets.push(i);
  }
  return targets;
}

/**
 * Number of the acting player's placed businesses matching ANY of the
 * event's resolution-time synergy targets. Union semantics mirror the live
 * payout through the shared {@link matchesEventSynergyTargets} predicate
 * (MS-0MVCS8A0L0000H7X AC2).
 */
function countOwnSynergyMatches(
  state: MainStreetState,
  targets: readonly SynergyType[],
  playerId: number,
): number {
  let count = 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const biz = state.streetGrid[i];
    if (!biz) continue;
    if (getSlotOwnerId(state, i) !== playerId) continue;
    if (matchesEventSynergyTargets(biz, targets)) count += 1;
  }
  return count;
}

/**
 * Estimated value of an event to the acting player in competitive mode.
 *
 * Mirrors `applyCompetitiveEventEffects` routing without mutating state:
 *   - `All` / `RandomBusiness` → the full `coinDelta + reputationDelta`
 *     (Investment credits only the acting player; incidents credit every
 *     owner, but the AI only values what it receives).
 *   - `SpecificSynergy` → `coinDelta × (own matching businesses)` plus
 *     `reputationDelta` once when at least one own business matches.
 *   - Duration cards → 0 (board-wide, host-applied only).
 *
 * @param state     Current game state (read-only by convention).
 * @param event     The event card being valued.
 * @param playerId  Owner index; defaults to the active player.
 * @returns Net value in coin-equivalent units (0 when the player gains nothing).
 */
export function computeCompetitiveEventValue(
  state: MainStreetState,
  event: EventCard,
  playerId?: number,
): number {
  const player = getCompetitivePlayer(state, playerId);
  const pid = player?.playerId ?? playerId ?? 0;
  if (isDurationEventCard(event)) return 0;
  // Proportional events (CG-0MTQ7W0ZX0059R3J) are valued against the
  // acting player's own banked balance and effective rate, mirroring
  // applyCompetitiveEventEffects. Flat events keep the nominal `coinDelta`.
  const baseCoinDelta = event.coinPercentDelta === undefined
    ? event.coinDelta
    : -computeProportionalCoinLoss(
        player?.coins ?? state.resourceBank.coins,
        computeTaxAuditRate(player?.staffCards ?? [], Math.abs(event.coinPercentDelta)),
      );
  switch (event.target) {
    case 'All':
    case 'RandomBusiness':
      return baseCoinDelta + event.reputationDelta;
    case 'SpecificSynergy': {
      // Resolution-time targets (MS-0MVCS8A0L0000H7X AC2): the Grand Opening
      // values the placed-this-turn synergy, matching the per-owner payout.
      const targets = eventSynergyTargets(state, event);
      const matches = countOwnSynergyMatches(state, targets, pid);
      if (matches === 0) return 0;
      return (event.coinPercentDelta !== undefined ? baseCoinDelta : baseCoinDelta * matches) + event.reputationDelta;
    }
    default:
      return 0;
  }
}

// ── Competitive legal-action enumeration ────────────────────

/**
 * Produces all valid PlayerAction options for the ACTING player in
 * competitive mode, using only that player's own resources (coins,
 * reputation, hand, action budget) and their owner-tagged businesses.
 *
 * Differences from the single-player {@link enumerateLegalActions}:
 *   - staff actions are **excluded** (`hire-staff` and the staff-skill
 *     `peek-incident-deck`) — an opponent never manages staff (AC2);
 *   - affordability / hand capacity / action budget read the acting
 *     player's `PlayerRecord`, not the shared single-player fields;
 *   - upgrade targets are restricted to the acting player's own slots
 *     (`ownerTaggedGrid`); empty slots come from the owner-tagged grid.
 *
 * Single-player enumeration is left untouched (AC4).
 *
 * @param state    Current game state.
 * @param playerId Owner index; defaults to the active player.
 * @returns Array of legal PlayerActions for the acting player.
 */
export function enumerateCompetitiveLegalActions(
  state: MainStreetState,
  playerId?: number,
): PlayerAction[] {
  // N=1 (or a state without a roster) is single-player: fall back to the
  // unchanged legacy enumeration.
  if (!isCompetitiveMode(state)) return enumerateLegalActions(state);
  const player = getCompetitivePlayer(state, playerId);
  if (!player) return enumerateLegalActions(state);

  // Eliminated seats take no further MarketPhase and contribute no legal
  // actions (AC3 action-enumeration skip; rotation already skips them).
  if (player.eliminated) return [];

  const pid = player.playerId;
  const coins = player.coins ?? 0;
  const reputation = player.reputation ?? 0;
  const hand = player.hand ?? [];
  const budget = player.actionBudget ?? 0;
  const maxHandSize = state.maxHandSize ?? 3;
  const emptySlots = competitiveEmptySlots(state);
  const actions: PlayerAction[] = [];
  // Threads are run-scoped: the acting seat sees (and may steer) the same
  // shared thread list as every other seat, using its own bound wallet
  // (MS-0MWZ7C90G004G2FQ).
  const interventionActions = enumerateThreadInterventionActions(state);

  // ── Community Favour (FREE once-per-turn fallback) ────────
  if (state.phase === 'MarketPhase' && !state.favourUsedThisTurn) {
    if (coins >= state.config.favourCoinsToRepCost) {
      actions.push({ type: 'community-favour', direction: 'coins-to-rep' });
    }
    if (reputation >= state.config.favourRepToCoinsRepCost) {
      actions.push({ type: 'community-favour', direction: 'rep-to-coins' });
    }
  }

  // Action budget spent: only free same-week composites and end-turn remain.
  if (budget <= 0) {
    return [
      ...actions,
      // A free-intervention perk pays for the intervention instead of the
      // action, so it stays legal with no budget left.
      ...(hasFreeIntervention(state.runPayoffs ?? [], state.turn) ? interventionActions : []),
      ...competitiveSameWeekUpgradeActions(state, player),
      ...competitiveSameWeekEventActions(state, player),
      { type: 'end-turn' },
    ];
  }

  // ── buy-business (direct buy-and-place) ───────────────────
  // Charge the applicable composite price (premium at 1 action, listed + 2
  // actions at ≥ 2) and gate on it, so the seat never enumerates an
  // acquisition it cannot afford at the charged price (MS-0MXAX1TY40051RS8).
  const acquisitionActions = state.actionsRemaining ?? budget;
  for (const card of state.market.cards) {
    if (card.family !== 'business' && card.family !== 'community-space') continue;
    for (const slotIndex of emptySlots) {
      const pricing = computeBusinessAcquisitionPricing(
        state,
        card.cost,
        slotIndex,
        acquisitionActions,
      );
      if (coins < pricing.price) continue;
      actions.push({ type: 'buy-business', cardId: card.id, slotIndex });
    }
  }

  // ── buy-upgrade (own businesses only) ─────────────────────
  const marketUpgrades = state.market.cards.filter(
    c => c.family === 'upgrade',
  ) as UpgradeCard[];
  for (const card of marketUpgrades) {
    if (coins < card.cost) continue;
    for (const targetSlot of competitiveUpgradeTargets(state, card, pid)) {
      actions.push({ type: 'buy-upgrade', cardId: card.id, targetSlot });
    }
  }

  // ── buy-event (1 action; cost paid at play) ───────────────
  if (hand.length < maxHandSize) {
    const marketEvents = state.market.cards.filter(
      c => c.family === 'event' && (c as EventCard).trigger === 'Investment',
    ) as EventCard[];
    for (const card of marketEvents) {
      actions.push({ type: 'buy-event', cardId: card.id });
    }
  }

  // Staff actions (hire-staff / peek-incident-deck) are deliberately NOT
  // enumerated — staff are player-only in competitive mode (AC2).

  // ── move-to-hand (staff and events handled by their own actions) ──
  if (hand.length < maxHandSize) {
    for (const card of state.market.cards) {
      if (card.family === 'staff' || card.family === 'event') continue;
      actions.push({ type: 'move-to-hand', cardId: card.id });
    }
  }

  // ── play-*-from-hand (cost-at-play) ───────────────────────
  hand.forEach((card, handIndex) => {
    if (card.family === 'business' || card.family === 'community-space') {
      if (coins < computeEffectiveBusinessPurchaseCost(state, card.cost)) return;
      for (const slotIndex of emptySlots) {
        actions.push({ type: 'play-business-from-hand', handIndex, slotIndex });
      }
    } else if (card.family === 'upgrade') {
      if (coins < card.cost) return;
      for (const targetSlot of competitiveUpgradeTargets(state, card as UpgradeCard, pid)) {
        actions.push({ type: 'play-upgrade-from-hand', handIndex, targetSlot });
      }
    } else if (card.family === 'event' && (card as EventCard).trigger === 'Investment') {
      if (
        String(card.id).startsWith('evt-grand-opening') &&
        !state.businessPlacedThisTurn
      ) {
        return;
      }
      if (coins >= card.cost) {
        actions.push({ type: 'play-event-from-hand', handIndex });
      }
    }
  });

  // ── discard-from-hand (costs reputation = card.cost; only when the hand
  //    is full — CG-0MTQ7KUVF009ELQK) ──
  if (hand.length >= maxHandSize) {
    hand.forEach((_, handIndex) => {
      actions.push({ type: 'discard-from-hand', handIndex });
    });
  }

  // intervene-thread: the acting seat may steer a shared live thread with its
  // own bound wallet (MS-0MWZ7C90G004G2FQ). Enumerated below the spending tiers,
  // see the priority chain in `CompetitiveGreedyStrategy`.
  actions.push(...interventionActions);

  actions.push({ type: 'end-turn' });
  return actions;
}

/** Free same-week composite upgrade plays for the acting competitive player. */
function competitiveSameWeekUpgradeActions(
  state: MainStreetState,
  player: PlayerRecord,
): PlayerAction[] {
  const actions: PlayerAction[] = [];
  const hand = player.hand ?? [];
  hand.forEach((card, handIndex) => {
    if (card.family !== 'upgrade') return;
    if (state.justMovedUpgradeCardId == null || state.justMovedUpgradeCardId !== card.id) return;
    const upgrade = card as UpgradeCard;
    if ((player.coins ?? 0) < upgrade.cost) return;
    for (const targetSlot of competitiveUpgradeTargets(state, upgrade, player.playerId)) {
      actions.push({ type: 'play-upgrade-from-hand', handIndex, targetSlot });
    }
  });
  return actions;
}

/** Free same-week composite Investment plays for the acting competitive player. */
function competitiveSameWeekEventActions(
  state: MainStreetState,
  player: PlayerRecord,
): PlayerAction[] {
  const actions: PlayerAction[] = [];
  const hand = player.hand ?? [];
  hand.forEach((card, handIndex) => {
    if (card.family !== 'event' || (card as EventCard).trigger !== 'Investment') return;
    if (state.justMovedEventCardId == null || state.justMovedEventCardId !== card.id) return;
    const event = card as EventCard;
    if ((player.coins ?? 0) < event.cost) return;
    if (String(event.id).startsWith('evt-grand-opening') && !state.businessPlacedThisTurn) return;
    actions.push({ type: 'play-event-from-hand', handIndex });
  });
  return actions;
}

// ── Competitive scoring ─────────────────────────────────────

/**
 * Scores a single action against the ACTING player's own resources and
 * owned businesses (AC1). The planning horizon is
 * {@link aiCompetitivePlanningHorizon} (the player's own score vs. the win
 * threshold), and owned-business checks use the owner-tagged grid.
 *
 * Falls back to the single-player {@link scoreAction} when the state is not
 * competitive, so callers can use one entry point.
 *
 * @param state    Current game state (read-only by convention).
 * @param action   The action to score.
 * @param playerId Owner index; defaults to the active player.
 * @returns Numeric score (higher is better).
 */
export function scoreCompetitiveAction(
  state: MainStreetState,
  action: PlayerAction,
  playerId?: number,
): number {
  if (!isCompetitiveMode(state)) return scoreAction(state, action);
  const player = getCompetitivePlayer(state, playerId);
  if (!player) return scoreAction(state, action);
  const pid = player.playerId;
  const horizon = aiCompetitivePlanningHorizon(state, pid);

  switch (action.type) {
    case 'buy-upgrade':
    case 'buy-and-place-upgrade':
      return competitiveUpgradeScore(state, action.cardId, horizon, (action as { targetSlot?: number }).targetSlot);
    case 'buy-business':
    case 'buy-and-place':
      return competitiveBusinessScore(state, action.cardId, action.slotIndex, horizon, pid);
    case 'buy-event':
      return competitiveMarketEventScore(state, action.cardId, pid);
    case 'play-business-from-hand':
      return competitiveHandBusinessScore(state, player, action.handIndex, action.slotIndex, horizon);
    case 'play-upgrade-from-hand':
      return competitiveHandUpgradeScore(state, player, action.handIndex, horizon, action.targetSlot);
    case 'play-event-from-hand':
    case 'play-event':
      return competitiveHandEventScore(state, player, action.handIndex, pid);
    case 'move-to-hand': {
      // Lock-in value: the card's listed cost (mirrors the single-player
      // market-acquisition tier), gated by the same acquisition rules
      // (MS-0MV5VOIV40020KXT). A gated card scores 0 so Priority 5's `> 0`
      // check never selects it.
      const card = state.market.cards.find(c => c.id === action.cardId);
      if (!card) return 0;
      if (!isAcquisitionEligible(state, card, pid)) return 0;
      return card.cost;
    }
    case 'community-favour':
      return competitiveFavourScore(state, player, action.direction);
    case 'intervene-thread':
      // Shared run-scoped thread, acting seat's bound wallet: value it against
      // the seat's own competitive planning horizon (MS-0MWZ7C90G004G2FQ).
      return scoreThreadIntervention(state, action, horizon);
    case 'hire-staff':
    case 'peek-incident-deck':
      // Not enumerated for competitive play; score 0 so a stray call can
      // never outrank a real economic play.
      return 0;
    case 'end-turn':
      return 0;
    case 'discard-from-hand': {
      // Discarding costs the card's coin value in reputation; weigh the
      // capacity benefit of a freed slot against it and prefer lower-cost
      // cards (CG-0MTQ7KUVF009ELQK).
      const card = (player.hand ?? [])[action.handIndex];
      if (!card) return 0;
      return competitiveBestMarketAcquisitionValue(state, player) - (card.cost ?? 0);
    }
    default:
      return 0;
  }
}

/**
 * Competitive counterpart of {@link bestMarketAcquisitionValue}: the value of
 * the best affordable market acquisition for the acting player, used as the
 * capacity benefit of freeing one of their hand slots (CG-0MTQ7KUVF009ELQK).
 */
function competitiveBestMarketAcquisitionValue(
  state: MainStreetState,
  player: PlayerRecord,
): number {
  const hand = player.hand ?? [];
  if (hand.length < (state.maxHandSize ?? 3)) return 0;
  let best = 0;
  for (const card of state.market.cards) {
    if (card.family === 'staff' || card.family === 'event') continue;
    const cost = (card as { cost?: number }).cost ?? 0;
    if ((player.coins ?? 0) < cost) continue;
    // Only cards the seat could actually take count towards the benefit
    // (MS-0MV5VOIV40020KXT).
    if (!isAcquisitionEligible(state, card, player.playerId)) continue;
    best = Math.max(best, cost);
  }
  return best;
}

function competitiveUpgradeScore(
  state: MainStreetState,
  cardId: string,
  horizon: number,
  targetSlot?: number,
): number {
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'upgrade',
  ) as UpgradeCard | undefined;
  if (!card) return 0;
  // Effective (discounted) cost — per target slot when known, otherwise the
  // best eligible target (CG-0MTKMGL66004I0PC).
  const cost =
    targetSlot !== undefined
      ? effectiveUpgradeCost(state, card, targetSlot)
      : bestEffectiveUpgradeCost(state, card);
  return card.incomeBonus * horizon - cost;
}

function competitiveBusinessScore(
  state: MainStreetState,
  cardId: string,
  slotIndex: number,
  horizon: number,
  playerId?: number,
): number {
  const card = state.market.cards.find(c => c.id === cardId) as
    | BusinessCard
    | CommunitySpaceCard
    | undefined;
  if (!card) return 0;
  const actingPlayerId = playerId ?? state.activePlayerId ?? 0;
  // Charge the same applicable composite price the engine will deduct
  // (premium at 1 action, listed + 2 actions at ≥ 2) so valuation cannot
  // disagree with the charge (MS-0MXAX1TY40051RS8).
  const pricing = computeBusinessAcquisitionPricing(
    state,
    card.cost,
    slotIndex,
    state.actionsRemaining ?? 1,
  );
  // Community spaces keep the separate (ownership-aware) placement value in
  // competitive mode too, so the two scoring paths cannot diverge (AC2,
  // competitive mirror).
  if (card.family === 'community-space') {
    return scoreCommunitySpacePlacement(
      state,
      card,
      slotIndex,
      horizon,
      actingPlayerId,
      pricing.price,
    );
  }
  const simulatedGrid = [...state.streetGrid];
  simulatedGrid[slotIndex] = card;
  const projectedSynergy = computeSynergyBonus(
    simulatedGrid,
    slotIndex,
    state.config.synergyBonusPerNeighbor,
  );
  // AC4: subtract the synergy this placement anchors for neighbouring
  // opponent businesses. The acting player's own income/synergy valuation is
  // unchanged; only the benefit handed to rivals is netted off.
  const { opponent } = neighbourSynergyGainByOwner(
    state,
    state.streetGrid,
    simulatedGrid,
    slotIndex,
    state.config.synergyBonusPerNeighbor,
    actingPlayerId,
  );
  return (
    (card.baseIncome + projectedSynergy) * horizon -
    pricing.price -
    opponent * horizon
  );
}

function competitiveMarketEventScore(
  state: MainStreetState,
  cardId: string,
  playerId: number,
): number {
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'event',
  ) as EventCard | undefined;
  if (!card) return 0;
  return computeCompetitiveEventValue(state, card, playerId) - card.cost;
}

function competitiveHandBusinessScore(
  state: MainStreetState,
  player: PlayerRecord,
  handIndex: number,
  slotIndex: number,
  horizon: number,
): number {
  const card = (player.hand ?? [])[handIndex] as
    | BusinessCard
    | CommunitySpaceCard
    | undefined;
  if (!card) return 0;
  if (card.family === 'community-space') {
    return scoreCommunitySpacePlacement(state, card, slotIndex, horizon, player.playerId);
  }
  const simulatedGrid = [...state.streetGrid];
  simulatedGrid[slotIndex] = card;
  const projectedSynergy = computeSynergyBonus(
    simulatedGrid,
    slotIndex,
    state.config.synergyBonusPerNeighbor,
  );
  // AC4: subtract the synergy anchored for neighbouring opponent businesses.
  const { opponent } = neighbourSynergyGainByOwner(
    state,
    state.streetGrid,
    simulatedGrid,
    slotIndex,
    state.config.synergyBonusPerNeighbor,
    player.playerId,
  );
  return (
    (card.baseIncome + projectedSynergy) * horizon -
    computeEffectiveBusinessPurchaseCost(state, card.cost) -
    opponent * horizon
  );
}

function competitiveHandUpgradeScore(
  state: MainStreetState,
  player: PlayerRecord,
  handIndex: number,
  horizon: number,
  targetSlot?: number,
): number {
  const card = (player.hand ?? [])[handIndex] as UpgradeCard | undefined;
  if (!card) return 0;
  // Effective (discounted) cost — per target slot when known, otherwise the
  // best eligible target (CG-0MTKMGL66004I0PC).
  const cost =
    targetSlot !== undefined
      ? effectiveUpgradeCost(state, card, targetSlot)
      : bestEffectiveUpgradeCost(state, card);
  return card.incomeBonus * horizon - cost;
}

function competitiveHandEventScore(
  state: MainStreetState,
  player: PlayerRecord,
  handIndex: number | undefined,
  playerId: number,
): number {
  const hand = player.hand ?? [];
  const resolvedIndex = handIndex ?? hand.findIndex(c => c.family === 'event');
  const card = hand[resolvedIndex] as EventCard | undefined;
  if (!card || card.family !== 'event') return 0;
  return computeCompetitiveEventValue(state, card, playerId) - card.cost;
}

function competitiveFavourScore(
  state: MainStreetState,
  player: PlayerRecord,
  direction: 'coins-to-rep' | 'rep-to-coins',
): number {
  if (direction === 'coins-to-rep') return 1;
  return isRepToCoinsFavourWorthwhile(
    state,
    player.coins ?? 0,
    player.reputation ?? 0,
    aiCompetitivePlanningHorizon(state, player.playerId),
  )
    ? 3
    : 1;
}

// ── Competitive AI liquidity reserve (MS-0MVJNFESC005QJ41) ────

/**
 * Fraction of a seat's *starting* coins that a competitive AI seat keeps in
 * reserve while it spends during its MarketPhase.
 *
 * Root cause of "Play Again does not reset the AI" (MS-0MVJNFESC005QJ41): a
 * freshly created competitive game was already correct (every seat starts at
 * the preset's coins/reputation), but the AI seats spent their whole purse on
 * the opening day — e.g. hiring staff with 400 of its 600 starting coins —
 * and were then bankrupted by that same day's incident (a flat `-200` Protest
 * or `-500` General Strike). The result was a match decided on turn 1 with the
 * AI eliminated, which a player reasonably read as "the AI's stats were not
 * reset".
 *
 * Keeping a difficulty-gated liquidity floor stops the AI spending itself
 * into bankruptcy range on the opening day (and every later day) while still
 * letting it invest once it has earnings. Easier seats play more defensively
 * (they keep a larger share back), mirroring the existing difficulty-gated
 * liquidity floors used by the piggyback policy
 * ({@link PIGGYBACK_DIFFICULTY_PROFILES}).
 */
export const COMPETITIVE_AI_RESERVE_RATIO: Record<DifficultyName, number> = {
  Easy: 0.5,
  Medium: 0.35,
  Hard: 0.25,
};

/**
 * Coins a competitive AI seat must keep out of its spending budget.
 *
 * `round(state.config.startingCoins × COMPETITIVE_AI_RESERVE_RATIO[difficulty])`.
 * Derived from the shared economy's starting purse (not the seat's current
 * wallet) so the floor is stable across a run: a seat that has grown rich may
 * still spend freely above it, and a seat that has fallen to the floor stops
 * buying until its income recovers.
 *
 * @param state      Current game state (read-only).
 * @param difficulty Seat's decision-policy difficulty.
 */
export function competitiveAiReserveCoins(
  state: MainStreetState,
  difficulty: DifficultyName,
): number {
  const ratio = COMPETITIVE_AI_RESERVE_RATIO[difficulty] ?? COMPETITIVE_AI_RESERVE_RATIO.Medium;
  return Math.max(0, Math.round((state.config.startingCoins ?? 0) * ratio));
}

/**
 * Coins withheld from a seat's spendable balance: the reserve, capped at the
 * seat's current coins (a seat below its floor simply has nothing to spend).
 * Pure helper shared by {@link bindCompetitiveSeat} and
 * {@link restoreCompetitiveSeat} so the two sides of a bind/restore pair can
 * never disagree.
 */
function competitiveSeatWithheldCoins(playerCoins: number, reserveCoins: number): number {
  if (!Number.isFinite(reserveCoins) || reserveCoins <= 0) return 0;
  const coins = Number.isFinite(playerCoins) ? playerCoins : 0;
  return Math.max(0, Math.min(reserveCoins, coins));
}

// ── Competitive seat binding (headless / harness driving) ─────

/**
 * Binds the acting competitive player's record onto the shared single-player
 * fields so the existing engine actions ({@link executeAction}) operate on
 * the right wallet / hand / staff / action budget.
 *
 * In competitive mode the engine's action primitives (`purchaseBusiness`,
 * `moveToHand`, `playBusinessFromHand`, ...) read the shared
 * `state.resourceBank` / `state.hand` / `state.staffCards` /
 * `state.maxHandSize` / `state.actionsRemaining` fields.
 * `bindCompetitiveSeat` copies the acting player's `PlayerRecord` into those
 * fields before the MarketPhase so the AI's per-player actions execute
 * against the correct owner — the seat's own hand capacity (base 3 plus its
 * own staff `handSlotsAdded`) is bound as `state.maxHandSize` so staff
 * bonuses apply only to the employing seat; `restoreCompetitiveSeat` writes
 * the shared wallet back into the record afterwards. No-op in single-player
 * states.
 *
 * The per-seat `actionBudget` is the *base* daily budget (base + staff
 * actions); the shared `state.bankedActions` pool is added on top here so
 * every seat draws from the same, currently-remaining bank
 * (MS-0MUVUPWHD0032CU4). `restoreCompetitiveSeat` subtracts it again so the
 * base field is never polluted by the bank across bind/restore cycles.
 *
 * ### Liquidity reserve (`reserveCoins`, MS-0MVJNFESC005QJ41)
 *
 * When `reserveCoins` is non-zero the shared wallet is bound with that many
 * coins *withheld*: every engine affordability check (and therefore every
 * legal action the AI strategy can enumerate) sees only the seat's spendable
 * coins, so an AI seat cannot spend itself down to its last coin and then be
 * bankrupted by the shared closing (ongoing costs + the day's incident). This
 * is a *view* of the wallet, not a charge: {@link restoreCompetitiveSeat}
 * re-adds exactly the same withheld amount, so the seat's real balance is
 * unchanged by the reserve. The withheld amount is capped at the seat's
 * current coins and re-derived from the untouched `PlayerRecord` on restore,
 * so bind/restore stay a matched pair. No-op (reserve ignored) in
 * single-player states.
 *
 * @param state        Current game state (mutated in-place).
 * @param playerId     Owner index; defaults to the active player.
 * @param reserveCoins Coins withheld from the seat's spendable balance (0 =
 *                     no reserve, the default for human seats and harnesses).
 */
export function bindCompetitiveSeat(
  state: MainStreetState,
  playerId?: number,
  reserveCoins: number = 0,
): void {
  const player = getCompetitivePlayer(state, playerId);
  if (!player) return;
  state.resourceBank.coins = player.coins - competitiveSeatWithheldCoins(player.coins, reserveCoins);
  state.resourceBank.reputation = player.reputation;
  state.hand = player.hand;
  state.staffCards = player.staffCards;
  state.maxHandSize = player.maxHandSize ?? BASE_HAND_CAPACITY;
  state.actionsRemaining = player.actionBudget + (state.bankedActions ?? 0);
  syncResourceBankToLedger(state);
}

/**
 * Writes the shared wallet / hand / staff / hand capacity / budget back into
 * the acting competitive player's record (the inverse of
 * {@link bindCompetitiveSeat}). No-op in single-player states.
 *
 * `reserveCoins` must match the value passed to the balancing
 * {@link bindCompetitiveSeat}: the withheld coins are re-added to whatever the
 * shared wallet holds after the seat's actions, so the reserve itself is never
 * spent (MS-0MVJNFESC005QJ41). The withheld amount is re-derived from the
 * seat's untouched `PlayerRecord` (`player.coins` is only written here), which
 * mirrors the bind-side cap exactly.
 *
 * @param state        Current game state (mutated in-place).
 * @param playerId     Owner index; defaults to the active player.
 * @param reserveCoins Coins withheld at bind time (0 when none was withheld).
 */
export function restoreCompetitiveSeat(
  state: MainStreetState,
  playerId?: number,
  reserveCoins: number = 0,
): void {
  const player = getCompetitivePlayer(state, playerId);
  if (!player) return;
  player.coins = state.resourceBank.coins + competitiveSeatWithheldCoins(player.coins, reserveCoins);
  player.reputation = state.resourceBank.reputation;
  player.hand = state.hand;
  player.staffCards = state.staffCards;
  player.maxHandSize = state.maxHandSize;
  // Strip the shared banked pool back out so `actionBudget` stays the seat's
  // base daily budget; the bank is re-added by the next `bindCompetitiveSeat`.
  player.actionBudget = state.actionsRemaining - (state.bankedActions ?? 0);
}

// ── CompetitiveGreedyStrategy ───────────────────────────────

/**
 * Competitive counterpart of {@link isPlacementEligible}: a community-space
 * placement is only eligible when its score is positive; income-producing
 * businesses are always eligible (AC2/AC3 competitive mirror).
 */
function isCompetitivePlacementEligible(
  state: MainStreetState,
  player: PlayerRecord,
  action: BuyBusinessAction | PlayBusinessFromHandAction,
  score: number,
): boolean {
  let family: string | undefined;
  if (action.type === 'buy-business') {
    family = state.market.cards.find(c => c.id === action.cardId)?.family;
  } else {
    family = (player.hand ?? [])[action.handIndex]?.family;
  }
  if (family !== 'community-space') return true;
  // Audit rejection (2026-12-05): mirror the single-player gate — the seat's
  // own street must already earn a healthy income, and the (ownership-aware)
  // score must clear the business-preference penalty.
  return hasHealthyIncomeStream(state, player.playerId) && score > 0;
}

/**
 * Competitive counterpart of {@link isStrongHand}: whether the acting seat's
 * own hand qualifies for the risk exception (`MS-0MX602708009IAZH`).
 *
 * Mirrors the single-player predicate — a business plus an upgrade targeting it,
 * or a business whose best placement anchors
 * {@link STRONG_HAND_SYNERGY_MATCH_THRESHOLD} synergy neighbours — but reads the
 * seat's `player.hand` rather than the shared `state.hand`.
 */
function isCompetitiveStrongHand(
  state: MainStreetState,
  player: PlayerRecord,
): boolean {
  const hand = player.hand ?? [];
  const businesses = hand.filter(
    (card): card is BusinessCard => card.family === 'business',
  );
  if (businesses.length === 0) return false;
  const upgrades = hand.filter(
    (card): card is UpgradeCard => card.family === 'upgrade',
  );
  if (
    businesses.some(business =>
      upgrades.some(upgrade => upgrade.targetBusiness === business.name),
    )
  ) {
    return true;
  }
  return businesses.some(
    business =>
      bestSynergyMatchCount(state, business) >=
      STRONG_HAND_SYNERGY_MATCH_THRESHOLD,
  );
}

/**
 * Competitive counterpart of {@link isRiskAcceptablePlacement}: a non-positive
 * placement is accepted while the seat's own coins stay inside the liquidity
 * floor (or the debt ceiling for a strong hand).
 */
export function isCompetitiveRiskAcceptable(
  state: MainStreetState,
  player: PlayerRecord,
  card: BusinessCard | CommunitySpaceCard,
  score: number,
  price: number = computeEffectiveBusinessPurchaseCost(state, card.cost),
): boolean {
  if (score > 0) return true;
  if (card.family !== 'business') return false;
  const remaining = (player.coins ?? 0) - price;
  const floor = isCompetitiveStrongHand(state, player)
    ? -MAX_PLACEMENT_DEBT
    : PLACEMENT_LIQUIDITY_FLOOR;
  return remaining >= floor;
}

/**
 * Ownership-aware, staff-free greedy strategy for competitive play.
 *
 * Mirrors the single-player {@link GreedyStrategy} priority chain but
 * enumerates and scores through the competitive helpers: the acting
 * player's own resources decide affordability, only their own businesses
 * are upgrade targets, staff actions are never offered, and the planning
 * horizon comes from their own score.
 *
 * Placement-first applies here too (`MS-0MX602708009IAZH`): a placeable
 * business is bought before any upgrade or acquisition, and a non-positive
 * placement is bounded by the seat's own coins via
 * {@link isCompetitiveRiskAcceptable} (liquidity floor, or the debt ceiling for
 * a competitive strong hand).
 */
export const CompetitiveGreedyStrategy: MainStreetAiStrategy = {
  name: 'CompetitiveGreedy',

  chooseAction(state: MainStreetState, rng: () => number): PlayerAction {
    const playerId = state.activePlayerId ?? 0;
    const legalActions = enumerateCompetitiveLegalActions(state, playerId);
    const score = (a: PlayerAction): number => scoreCompetitiveAction(state, a, playerId);
    const player = getCompetitivePlayer(state, playerId);

    const handBusinessActions = (legalActions.filter(
      a => a.type === 'play-business-from-hand',
    ) as PlayBusinessFromHandAction[]).filter(a => {
      if (player == null) return false;
      const card = (player.hand ?? [])[a.handIndex] as
        | BusinessCard
        | CommunitySpaceCard
        | undefined;
      if (!card) return false;
      const value = score(a);
      return (
        isCompetitivePlacementEligible(state, player, a, value) &&
        isCompetitiveRiskAcceptable(state, player, card, value)
      );
    });
    const handUpgradeActions = legalActions.filter(
      a => a.type === 'play-upgrade-from-hand',
    ) as PlayUpgradeFromHandAction[];
    const handEventActions = legalActions.filter(
      a => a.type === 'play-event-from-hand',
    ) as PlayEventFromHandAction[];

    // Priority 0: free same-week composite plays cost no action.
    const freeCompositePlays: PlayerAction[] = [
      ...handUpgradeActions.filter(
        a => player != null &&
          state.justMovedUpgradeCardId != null &&
          state.justMovedUpgradeCardId === (player.hand ?? [])[a.handIndex]?.id,
      ),
      ...handEventActions.filter(
        a => player != null &&
          state.justMovedEventCardId != null &&
          state.justMovedEventCardId === (player.hand ?? [])[a.handIndex]?.id,
      ),
    ];
    if (freeCompositePlays.length > 0) {
      return pickBest(freeCompositePlays, score, rng);
    }

    // Priority 1: play an affordable business from hand (best synergy slot).
    if (handBusinessActions.length > 0) {
      return pickBest(handBusinessActions, score, rng);
    }

    // Priority 2: buy business for best synergy placement — promoted ahead of
    // the upgrade tiers so the competitive seat's default spend grows its
    // street, mirroring single-player placement-first
    // (MS-0MX5VC4C10071IW9 AC1, MS-0MX602708009IAZH). Community spaces only
    // qualify when their score clears the business-preference penalty, and a
    // non-positive business placement is bounded by the seat's own coins.
    const businessActions = (legalActions.filter(a => a.type === 'buy-business') as BuyBusinessAction[])
      .filter(a => {
        if (player == null) return false;
        const card = state.market.cards.find(c => c.id === a.cardId);
        if (!card || (card.family !== 'business' && card.family !== 'community-space')) {
          return false;
        }
        const value = score(a);
        const cardPricing = computeBusinessAcquisitionPricing(
          state,
          card.cost,
          a.slotIndex,
          state.actionsRemaining ?? player.actionBudget ?? 1,
        );
        return (
          isCompetitivePlacementEligible(state, player, a, value) &&
          isCompetitiveRiskAcceptable(state, player, card, value, cardPricing.price)
        );
      });
    if (businessActions.length > 0) {
      return pickBest(businessActions, score, rng);
    }

    // Priority 3: play an affordable upgrade from hand.
    if (handUpgradeActions.length > 0) {
      return pickBest(handUpgradeActions, score, rng);
    }

    // Priority 4: buy upgrades (own businesses only).
    const upgradeActions = legalActions.filter(a => a.type === 'buy-upgrade') as BuyUpgradeAction[];
    if (upgradeActions.length > 0) {
      return pickBest(upgradeActions, score, rng);
    }

    // Priority 5: spend this week's action on the best market acquisition
    // (event take vs. non-event move-to-hand), ranked by value. The
    // acquisition gates are applied in the scorer, so a gated move-to-hand
    // scores 0 and is never taken (MS-0MV5VOIV40020KXT).
    const acquisitionActions = legalActions.filter(
      a => a.type === 'move-to-hand' || a.type === 'buy-event',
    ) as (MoveToHandAction | BuyEventAction)[];
    if (acquisitionActions.length > 0) {
      const best = pickBest(acquisitionActions, score, rng);
      if (score(best) > 0) return best;
    }

    // Priority 6: play a held Investment event with positive value.
    if (handEventActions.length > 0) {
      const bestEvent = pickBest(handEventActions, score, rng);
      if (score(bestEvent) > 0) return bestEvent;
    }

    // Priority 7: steer a shared live storyline thread when the intervention's
    // net value beats its alternatives (MS-0MWZ7C90G004G2FQ). Placed below the
    // spending tiers so it never displaces a productive placement/upgrade/
    // acquisition; a 0 score (unaffordable/not presented) is never taken.
    const interventionActions = legalActions.filter(
      a => a.type === 'intervene-thread',
    ) as InterveneThreadAction[];
    if (interventionActions.length > 0) {
      const best = pickBest(interventionActions, score, rng);
      if (score(best) > 0) return best;
    }

    // Priority 8: discard from a full hand — only when the capacity benefit
    // outweighs the reputation cost; prefer the lowest-cost card
    // (CG-0MTQ7KUVF009ELQK).
    const discardActions = legalActions.filter(a => a.type === 'discard-from-hand');
    if (discardActions.length > 0) {
      const best = pickBest(discardActions, score, rng);
      if (score(best) > 0) return best;
    }

    // Priority 9: Community Favour fallback when genuinely value-creating.
    const favourActions = legalActions.filter(
      a => a.type === 'community-favour',
    ) as CommunityFavourAction[];
    if (favourActions.length > 0) {
      const best = pickBest(favourActions, score, rng);
      if (score(best) > 1) return best;
    }

    // No staff priority: staff actions are excluded in competitive mode.
    // Priority 10: end turn.
    return { type: 'end-turn' };
  },
};

/**
 * Enumerate and score every legal competitive action for the acting player.
 * The competitive counterpart of {@link enumerateAndScoreActions}.
 */
export function enumerateAndScoreCompetitiveActions(
  state: MainStreetState,
  playerId?: number,
): Array<{ action: PlayerAction; score: number }> {
  const pid = playerId ?? state.activePlayerId ?? 0;
  return enumerateCompetitiveLegalActions(state, pid).map(action => ({
    action,
    score: scoreCompetitiveAction(state, action, pid),
  }));
}
