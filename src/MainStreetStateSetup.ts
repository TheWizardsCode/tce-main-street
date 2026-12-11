/**
 * Main Street: Game Setup and Seed Helpers
 *
 * Deterministic state construction (seeded RNG, start-week roll, decks,
 * market refill), competitive-state creation, incident-balance limits, and
 * street-grid lattice configuration.
 *
 * Import graph: depends on `MainStreetStateTypes` (+ card/difficulty/challenge
 * runtime helpers). Must not import `MainStreetStateSerialize` (avoid cycles).
 *
 * @module
 */

import { shuffleArray } from '@card-system';
import { createSeededRng } from '@core-engine';
import {
  advanceStorylineThreads,
  composeIncidentDeckForPool,
  createStorylinePoolStream,
  selectStorylinePool,
  storylineOpeningCardIds,
} from './MainStreetStorylineThreads';
import { createEconomyLedger } from '@rule-engine/EconomyLedger';
import {
  type AnyCard,
  type BusinessCard,
  type CommunitySpaceCard,
  type EventCard,
  type UpgradeCard,
  type SynergyType,
  createBusinessDeck,
  createCommunitySpaceDeck,
  createEventDeck,
  createUpgradeDeck,
  createStaffDeck,
  GRID_SIZE,
  worldWidth,
  worldHeight,
  MARKET_TOTAL_SLOTS,
  MARKET_BUSINESS_MIN,
  MARKET_BUSINESS_MAX,
  MARKET_UPGRADE_MAX,
  MARKET_EVENT_MAX,
  MARKET_STAFF_MAX,
  createIncidentBalanceState,
  getBaseTypeId,
  getEventTemplates,
  isCardAvailableInWeek,
  resetTemplatesToActivePool,
  type IncidentBalanceState,
} from './MainStreetCards';
import { CHALLENGE_TEMPLATES, selectChallenges } from './MainStreetChallenges';
import { attachMainStreetAchievements } from './MainStreetAchievements';
import { assignStaffApplicantSkills } from './MainStreetStaffSkills';
import { getPreset } from './MainStreetDifficulty';
import type {
  MainStreetState,
  MainStreetSetupOptions,
  MarketState,
  CompetitiveStateOptions,
  CompetitiveOpponentConfig,
  GameModeSelection,
  PlayerRecord,
  OwnerTaggedSlot,
} from './MainStreetStateTypes';
import {
  AI_SEAT_DIFFICULTIES,
  AI_SEAT_STRATEGIES,
} from './MainStreetStateTypes';
import { addLogShared } from './MainStreetStateLog';
import { logStorylineStageChanges } from './MainStreetStorylineNarration';
import { assignSeatColours } from './MainStreetSeatColours';

// ── Seed Helpers ────────────────────────────────────────────

/**
 * Converts a string seed to a numeric seed for the LCG.
 * Uses a simple hash (djb2) to convert arbitrary strings to numbers.
 */
export function seedToNumber(seed: string): number {
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
  }
  return hash;
}

/**
 * Allowed starting weeks for a new game (CG-0MTT0K9RX0004QTE).
 * Drawn uniformly at setup via the game's seeded RNG.
 */
export const ALLOWED_START_WEEKS: readonly number[] = [
  1, 2, 3, 4, 5, 6, 7, 8, 16, 17, 18, 19, 20, 21, 22, 23, 24, 40, 41, 42, 43, 44, 45, 46,
] as const;

/**
 * Rolls a start week from the allowed set using the game's seeded RNG.
 * Consumes exactly one RNG call.
 */
export function rollStartWeek(rng: () => number): number {
  const idx = Math.floor(rng() * ALLOWED_START_WEEKS.length);
  return ALLOWED_START_WEEKS[idx];
}

/**
 * Advances the calendar by one week (wraps 52→1, increments year on wrap).
 */
export function advanceWeek(state: MainStreetState): void {
  if (state.week >= 52) {
    state.week = 1;
    state.year += 1;
  } else {
    state.week += 1;
  }
  // Thread fuse tick (MS-0MWZ7C4HQ001STL4): one step per week tick, by pure
  // arithmetic. This is the single week-tick point (single-player, headless
  // and competitive all funnel through here), so a thread can never advance
  // twice in one week. No RNG: `state.rng` is untouched.
  if (Array.isArray(state.storylineThreads) && state.storylineThreads.length > 0) {
    const before = state.storylineThreads;
    state.storylineThreads = advanceStorylineThreads(before);
    // Stage-change narration (MS-0MWZ7C5KG003EKSD AC3): exactly one activity-log
    // line per thread whose stage changed on this tick. Shares the story-update
    // prefix, so the escalation also lands in the storyline journal.
    logStorylineStageChanges(state, before, state.storylineThreads);
  }
}

/**
 * Generates a random seed string (6-character alphanumeric).
 */
export function generateSeedString(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// ── Market Helpers ──────────────────────────────────────────

/**
 * When a draw/refill needs cards and the deck is empty but the matching
 * discard pile is non-empty, shuffle the discard into the deck using the
 * game's seeded RNG and continue (existing reshuffle convention).
 */
function reshuffleIfNeeded<T>(state: MainStreetState, deck: T[], discard: T[], name: string): void {
  if (deck.length === 0 && discard.length > 0) {
    shuffleArray(discard, state.rng);
    while (discard.length > 0) {
      deck.push(discard.pop()!);
    }
    addLogShared(state, `Reshuffled ${name} discard into deck`, 'neutral');
  }
}

/**
 * Force-reshuffles the discard pile into the deck regardless of whether the
 * deck is empty. Used when the deck still holds cards but none of the
 * required trigger type (e.g. only Incident cards remain when we need an
 * Investment-trigger event).
 */
function forceReshuffleFromDiscards<T>(state: MainStreetState, deck: T[], discard: T[], name: string): void {
  if (discard.length > 0) {
    shuffleArray(discard, state.rng);
    while (discard.length > 0) {
      deck.push(discard.pop()!);
    }
    addLogShared(state, `Reshuffled ${name} discard into deck`, 'neutral');
  }
}

/**
 * Descriptor for a biased market draw (the Investor's free re-roll,
 * MS-0MTISBYLS009936W): `bias` is the per-slot probability that a slot is
 * drawn from the pool of cards relevant to the hosting business's synergy
 * types, with the remainder drawn fully at random. An empty `synergyTypes`
 * list (or a zero bias) disables the bias so every draw falls back to the
 * fully random pool.
 */
export interface MarketRelevanceBias {
  /** Per-slot probability (0..1) of drawing from the relevant pool. */
  readonly bias: number;
  /** Synergy types shared with the hosting business (the relevance key). */
  readonly synergyTypes: readonly SynergyType[];
}

/**
 * Returns whether a market card is "relevant" to a hosting business with the
 * given synergy types (MS-0MTISBYLS009936W). Relevance is a shared synergy
 * type, resolved per family:
 * - business / community-space: any of the card's `synergyTypes` is in the set;
 * - event: the event has no `targetSynergy` (it applies to all businesses, so
 *   it is universally relevant) or its `targetSynergy` is in the set;
 * - staff: the card's `allowedBusinessTypes` intersect the set (generalist
 *   staff list every synergy type, so they are relevant to any hosting
 *   business);
 * - upgrade: never relevant — upgrades target a specific business by name and
 *   carry no synergy type, so they are always drawn from the random pool.
 *
 * Pure: never mutates state and consumes no RNG.
 */
export function isMarketCardRelevant(
  card: AnyCard,
  synergyTypes: readonly SynergyType[],
): boolean {
  if (synergyTypes.length === 0) return false;
  switch (card.family) {
    case 'business':
    case 'community-space':
      return (card.synergyTypes ?? []).some(t => synergyTypes.includes(t));
    case 'event':
      return card.targetSynergy == null || synergyTypes.includes(card.targetSynergy);
    case 'staff': {
      const allowed = card.allowedBusinessTypes;
      if (!allowed || allowed.length === 0) return false;
      return allowed.some(t => (synergyTypes as readonly string[]).includes(t));
    }
    case 'upgrade':
    default:
      return false;
  }
}

/**
 * Additive eligibility bonus applied to a declared upgrade `drawWeight` at
 * refill time when the card's parent business is on the street at the required
 * level (MS-0MUYK08I1004I19W).
 *
 * A static weight alone cannot raise capstone pick rate: the market shows at
 * most one upgrade per turn and each upgrade card is drawn from the 78-card
 * deck at most once before the game ends, so a capstone drawn *before* its
 * parent reaches level 1 is discarded and never seen again. The additive
 * bonus keeps an ineligible chain card at its (low) declared base weight — so
 * it usually stays in the deck — and makes it surface once its parent chain is
 * ready, converting the prerequisite chain instead of stranding it. A
 * multiplicative factor cannot express this because a base weight of 0 would
 * stay 0 when eligible. Cards without a declared weight are never
 * eligibility-boosted, keeping the lever targeted at the chain.
 */
export const UPGRADE_ELIGIBLE_DRAW_BONUS = 30;

/** Base hand capacity every player starts with (staff cards can grow it). */
export const BASE_HAND_CAPACITY = 3;

/**
 * Effective refill draw weight for an upgrade card. Undeclared weights stay at
 * the baseline `1` (and are never eligibility-boosted); a declared weight adds
 * {@link UPGRADE_ELIGIBLE_DRAW_BONUS} when the card has a legal target on the
 * street right now.
 *
 * Pure: never mutates state and consumes no RNG.
 */
function upgradeDrawWeight(state: MainStreetState, card: UpgradeCard): number {
  const base = card.drawWeight;
  if (base == null) return 1;
  const requiredLevel = card.requiredLevel ?? 0;
  const eligible = state.streetGrid.some(
    business =>
      business != null &&
      business.name === card.targetBusiness &&
      business.level === requiredLevel &&
      business.level < business.maxLevel,
  );
  return Math.max(0, base) + (eligible ? UPGRADE_ELIGIBLE_DRAW_BONUS : 0);
}

/**
 * Picks the index of the next upgrade card to draw from a shuffled deck by
 * relative draw weight (MS-0MUYK08I1004I19W).
 *
 * Each card contributes its effective weight (>= 0) to the pool; one `rng()`
 * call selects a point in `[0, total)` and the first card whose cumulative
 * weight crosses that point is chosen. Because the deck is already
 * Fisher–Yates-shuffled, the position bias is stream-position independent.
 *
 * Pure apart from the single `rng()` call. Returns `-1` when every card
 * weighs 0, so callers can fall back to the legacy plain `pop()`.
 *
 * @param deck     Shuffled upgrade deck (never mutated).
 * @param rng      Seeded RNG (`state.rng`) — exactly one call on a weighted pick.
 * @param weightOf Effective weight resolver for a deck card (>= 0).
 * @returns Index of the chosen card, or `-1` when no positive weight exists.
 */
function pickWeightedUpgradeIndex(
  deck: readonly UpgradeCard[],
  rng: () => number,
  weightOf: (card: UpgradeCard) => number,
): number {
  let total = 0;
  for (const card of deck) total += Math.max(0, weightOf(card));
  if (total <= 0) return -1;
  let roll = rng() * total;
  for (let i = 0; i < deck.length; i++) {
    roll -= Math.max(0, weightOf(deck[i]));
    if (roll < 0) return i;
  }
  return deck.length - 1;
}

/**
 * Refills `state.market.cards` toward the single-row target composition
 * (CG-0MSTOATDT009BRX2):
 *   - at most `MARKET_TOTAL_SLOTS` (3) cards;
 *   - always ≥ `MARKET_BUSINESS_MIN` (1) business card (community-space
 *     counts as business) while any business remains drawable;
 *   - each missing slot is drawn randomly within the bounds
 *     "1–2 business, 0–1 upgrade, 0–1 event, 0–1 staff" (CG-0MT3KZNQB0053K55)
 *     — i.e. a full row is one of 2B+1U, 2B+1E, 1B+1U+1E, or a row with one
 *     staff card replacing the non-business slot;
 *   - subject to deck availability and existing reshuffle conventions
 *     (empty decks reshuffle matching discards — staff included; Investment-trigger events
 *     are sought in the event deck like the legacy investments row).
 *
 * Visible cards are PRESERVED (top-up semantics), so scenario-placed market
 * cards survive into the next week. Callers that want a full re-draw must clear
 * the row first (refreshMarket discards + clears; cycleMarketCards empties the row).
 *
 * When `relevance` is supplied (the Investor's free re-roll,
 * MS-0MTISBYLS009936W) each drawn slot has a `bias` chance of being drawn from
 * the pool of cards relevant to the hosting business's synergy types (see
 * {@link isMarketCardRelevant}), falling back to the fully random draw when
 * that pool is exhausted. The ≥1-business invariant is preserved on both
 * paths. When `relevance` is omitted the draw is identical to the legacy
 * fully random refill (same RNG consumption), so the paid
 * `refreshMarket` / `cycleMarketCards` paths stay fully random.
 *
 * @param state      Current game state (mutated in-place).
 * @param relevance  Optional relevance bias for the Investor free re-roll.
 */
export function refillSingleRowMarket(
  state: MainStreetState,
  relevance?: MarketRelevanceBias,
): void {
  const { market, decks } = state;

  // Combined business + community-space pool (community-space counts as business).
  reshuffleIfNeeded(state, decks.business, state.discards.business, 'business');
  reshuffleIfNeeded(state, decks.communitySpace, state.discards.communitySpace, 'community-space');
  const businessPool: (BusinessCard | CommunitySpaceCard)[] = [];
  while (decks.business.length > 0) businessPool.push(decks.business.pop()!);
  while (decks.communitySpace.length > 0) businessPool.push(decks.communitySpace.pop()!);
  shuffleArray(businessPool, state.rng);

  // Replenish decks for the non-business families, as needed by the draws below.
  reshuffleIfNeeded(state, decks.upgrade, state.discards.upgrade, 'upgrade');
  reshuffleIfNeeded(state, decks.event, state.discards.event, 'event');
  reshuffleIfNeeded(state, decks.staff, state.discards.staff, 'staff');

  // Bias is only active when a relevance key and a positive probability exist.
  const biasActive = !!relevance && relevance.bias > 0 && relevance.synergyTypes.length > 0;

  // Upgrade draw weights are active when at least one deck card declares one.
  const upgradeWeighted = decks.upgrade.some(card => card.drawWeight != null);

  const drawBusiness = (relevantOnly = false): boolean => {
    if (relevantOnly && biasActive) {
      const indices: number[] = [];
      for (let i = 0; i < businessPool.length; i++) {
        if (isMarketCardRelevant(businessPool[i], relevance!.synergyTypes)) indices.push(i);
      }
      if (indices.length === 0) return false;
      const pick = indices[Math.floor(state.rng() * indices.length)];
      market.cards.push(businessPool.splice(pick, 1)[0]);
      return true;
    }
    const card = businessPool.pop();
    if (!card) return false;
    market.cards.push(card);
    return true;
  };
  const drawUpgrade = (): boolean => {
    if (decks.upgrade.length === 0) return false;
    // Upgrade draw weights (MS-0MUYK08I1004I19W): weighted selection activates
    // only when a deck card declares a `drawWeight`; an undecorated deck keeps
    // the legacy plain `pop()` (zero RNG calls), so unrelated configs and
    // saved games are byte-identical to the pre-weight behaviour.
    if (upgradeWeighted) {
      const idx = pickWeightedUpgradeIndex(decks.upgrade, state.rng, card =>
        upgradeDrawWeight(state, card),
      );
      if (idx !== -1) {
        market.cards.push(decks.upgrade.splice(idx, 1)[0]);
        return true;
      }
    }
    const card = decks.upgrade.pop();
    if (!card) return false;
    market.cards.push(card);
    return true;
  };
  // Week-gated Investment offers (CG-0MTT0K9RX0004QTE / F3): a seasonal
  // Investment event is only offerable when the current `state.week` falls
  // within its declared window. Cards without a window stay year-round.
  const isOfferableInvestment = (e: EventCard): boolean =>
    e.trigger === 'Investment' && isCardAvailableInWeek(e, state.week);

  const drawEvent = (relevantOnly = false): boolean => {
    if (relevantOnly && biasActive) {
      const candidates: number[] = [];
      for (let i = 0; i < decks.event.length; i++) {
        const e = decks.event[i];
        if (isOfferableInvestment(e) && isMarketCardRelevant(e, relevance!.synergyTypes)) {
          candidates.push(i);
        }
      }
      if (candidates.length === 0) return false;
      const pick = candidates[Math.floor(state.rng() * candidates.length)];
      market.cards.push(decks.event.splice(pick, 1)[0]);
      return true;
    }
    let idx = decks.event.findIndex(isOfferableInvestment);
    if (idx === -1) {
      forceReshuffleFromDiscards(state, decks.event, state.discards.event, 'event');
      idx = decks.event.findIndex(isOfferableInvestment);
    }
    if (idx === -1) return false;
    market.cards.push(decks.event.splice(idx, 1)[0]);
    return true;
  };

  // Staff cards are drawn from the staff deck into the market row (CG-0MT3KZNQB0053K55),
  // exactly like the other non-business families.
  const drawStaff = (relevantOnly = false): boolean => {
    if (relevantOnly && biasActive) {
      const candidates: number[] = [];
      for (let i = 0; i < decks.staff.length; i++) {
        if (isMarketCardRelevant(decks.staff[i], relevance!.synergyTypes)) candidates.push(i);
      }
      if (candidates.length === 0) return false;
      const pick = candidates[Math.floor(state.rng() * candidates.length)];
      market.cards.push(decks.staff.splice(pick, 1)[0]);
      return true;
    }
    const card = decks.staff.pop();
    if (!card) return false;
    market.cards.push(card);
    return true;
  };

  while (market.cards.length < MARKET_TOTAL_SLOTS) {
    const businessCount = market.cards.filter(
      c => c.family === 'business' || c.family === 'community-space',
    ).length;
    const upgradeCount = market.cards.filter(c => c.family === 'upgrade').length;
    const eventCount = market.cards.filter(c => c.family === 'event').length;
    const staffCount = market.cards.filter(c => c.family === 'staff').length;

    // The ≥1-business rule is absolute: with no business visible, only a
    // business may be drawn next. On a biased draw, prefer a relevant business
    // (falling back to any business when the relevant pool is empty).
    if (businessCount < MARKET_BUSINESS_MIN) {
      const biased = biasActive && state.rng() < relevance!.bias;
      const drawn = biased
        ? drawBusiness(true) || drawBusiness(false)
        : drawBusiness(false);
      if (!drawn) break;
      continue;
    }

    // Biased attempt (Investor free re-roll, MS-0MTISBYLS009936W): with
    // probability `bias`, draw a relevant card that is legal for the current
    // composition. Falls through to the fully random draw when the relevant
    // pool is exhausted — preserving the ≥1-business invariant.
    let picked = false;
    if (biasActive && state.rng() < relevance!.bias) {
      const relevant: (() => boolean)[] = [];
      if (businessCount < MARKET_BUSINESS_MAX) relevant.push(() => drawBusiness(true));
      if (eventCount < MARKET_EVENT_MAX) relevant.push(() => drawEvent(true));
      if (staffCount < MARKET_STAFF_MAX && decks.staff.length > 0) {
        relevant.push(() => drawStaff(true));
      }
      while (relevant.length > 0) {
        const idx = Math.floor(state.rng() * relevant.length);
        const fn = relevant.splice(idx, 1)[0];
        if (fn()) {
          picked = true;
          break;
        }
      }
    }

    // Fully random draw (the paid paths always take this branch).
    if (!picked) {
      const legal: (() => boolean)[] = [];
      if (businessCount < MARKET_BUSINESS_MAX) legal.push(() => drawBusiness(false));
      if (upgradeCount < MARKET_UPGRADE_MAX && decks.upgrade.length > 0) legal.push(drawUpgrade);
      if (eventCount < MARKET_EVENT_MAX) legal.push(() => drawEvent(false));
      if (staffCount < MARKET_STAFF_MAX && decks.staff.length > 0) legal.push(() => drawStaff(false));
      while (legal.length > 0) {
        const idx = Math.floor(state.rng() * legal.length);
        const fn = legal.splice(idx, 1)[0];
        if (fn()) {
          picked = true;
          break;
        }
      }
    }

    if (!picked) {
      // Every legal option failed (deck exhaustion elsewhere): fall back to
      // any business remaining, then give up.
      if (!drawBusiness(false)) break;
    }
  }

  // Return any un-drawn business cards to their respective decks.
  for (const card of businessPool) {
    if (card.family === 'business') {
      decks.business.push(card as BusinessCard);
    } else {
      decks.communitySpace.push(card as CommunitySpaceCard);
    }
  }
}

// ── Setup Function ──────────────────────────────────────────

/**
 * Creates a new Main Street game state from setup options.
 *
 * The decks are shuffled deterministically using the provided seed.
 * The market is populated from the shuffled decks.
 *
 * @param options  Setup options (seed is optional).
 * @returns A fully initialised MainStreetState ready for turn 1.
 */
export function setupMainStreetGame(options: MainStreetSetupOptions = {}): MainStreetState {
  // Ensure templates use the active pool (bundled base, or the merged
  // base + active card packs applied at boot) rather than a saved-CSV
  // override left behind by a previous load.
  resetTemplatesToActivePool();

  const seed = options.seed ?? generateSeedString();
  const numericSeed = seedToNumber(seed);
  const baseRng = createSeededRng(numericSeed);
  let rngCalls = 0;
  let state!: MainStreetState;
  const rng = (): number => {
    rngCalls += 1;
    if (state) {
      state.rngCalls = rngCalls;
    }
    return baseRng();
  };

  // Resolve difficulty preset into runtime config
  const config = getPreset(options.difficulty);

  // Create and shuffle decks
  const businessDeck = createBusinessDeck(3, options.unlockedCardIds);
  const communitySpaceDeck = createCommunitySpaceDeck(3, options.unlockedCardIds);
  // Apply positive-incident weighting from the runtime difficulty config.
  // Pass the game's seeded RNG into createEventDeck so duplicate
  // are selected deterministically per-game-seed rather than by template order.
  const eventDeck = createEventDeck(3, options.unlockedCardIds, rng, config.positiveIncidentMultiplier);
  const upgradeDeck = createUpgradeDeck(2, options.unlockedCardIds);
  // Staff deck is tier-gated like the other families (CG-0MT2WU0CX005Z143):
  // only staff whose tier is unlocked are drawn into the general market.
  const staffDeck = createStaffDeck(1, options.unlockedCardIds);

  shuffleArray(businessDeck, rng);
  shuffleArray(communitySpaceDeck, rng);
  shuffleArray(eventDeck, rng);
  shuffleArray(upgradeDeck, rng);
  // Staff deck shuffle: draw count scales with deck size (now tier-filtered,
  // CG-0MT2WU0CX005Z143), so changing the unlocked pool shifts the seeded
  // game draws (market refill, challenge selection) — the established
  // precedent when staff template counts change (e.g. General Manager,
  // CG-0MSTOF1N5005PK2R). Seeded determinism (same seed ⇒ same game) is
  // preserved.
  shuffleArray(staffDeck, rng);

  // Populate initial market — single-row marketplace (CG-0MSTOATDT009BRX2):
  // exactly 3 cards, always ≥1 business, random within 1–2B/0–1U/0–1E.
  // The row is refilled via refillSingleRowMarket after the state object is
  // assembled (it needs state.rng / decks / discards wired up).
  const market: MarketState = { cards: [] };

  // Build the face-down incident deck: move every Incident-trigger card from
  // the seeded event deck into `incidentDeck` (candidate pool for runtime
  // selection). The remaining Investment-trigger cards stay in the event
  // deck for the market.
  // Incident-draw balance limits come from the difficulty preset's config
  // (per-difficulty tuning, CG-0MSL0OU1E005WFJB). Configs that omit the
  // fields (legacy saves) fall back to the engine defaults N=3, M=2 via ??
  // in createIncidentBalanceState.
  const incidentBalance = createIncidentBalanceState({
    repeatSpacing: config.incidentRepeatSpacing,
    maxStreak: config.incidentMaxStreak,
  });
  // Gather all Incident-trigger cards from the seeded event deck into a pool
  // (remaining Investment-trigger cards stay in the event deck for the market).
  const incidentPool: EventCard[] = [];
  const remainingEventCards: EventCard[] = [];
  for (const card of eventDeck) {
    if (card.trigger === 'Incident') {
      incidentPool.push(card);
    } else {
      remainingEventCards.push(card);
    }
  }
  eventDeck.length = 0;
  eventDeck.push(...remainingEventCards);

  // Constraint-aware deck ordering replaced by runtime selection
  // (CG-0MSZDD2TP003TZS5): the incident pool is shuffled once (seeded —
  // same seed ⇒ same deck order) and each draw is selected at runtime by
  // `findConstrainedIncidentIndex` against the resolved-draw balance
  // history. No pre-ordering; constraints (repeatSpacing / maxStreak) are
  // enforced at draw time.
  //
  // Content-order snapshot of the incident templates actually in this run's
  // deck (unlock/pack aware), taken BEFORE the seeded shuffle: arc selection
  // is a function of (content, seed) only — never of the deck order — so a
  // legacy save can re-derive the very same pool for its seed.
  const incidentTemplateIds = new Set(incidentPool.map((card) => getBaseTypeId(card.id)));
  const incidentContent = getEventTemplates().filter(
    (card) => card.trigger === 'Incident' && incidentTemplateIds.has(card.id),
  );
  shuffleArray(incidentPool, rng);
  const incidentDeck = incidentPool;

  // Select this run's town arcs from a dedicated seeded stream (mirrors the
  // start-week derivation below): the main replay stream must keep its exact
  // call count/order, so selection draws only from its own LCG instance.
  // Only the selected arcs' opening cards stay in the shuffled deck — an
  // unselected arc contributes nothing and escalated beats arrive later
  // through the runtime successor push. Filtering is RNG-free and happens
  // after the shuffle, so the main stream is untouched.
  const storylinePoolRng = createStorylinePoolStream(numericSeed);
  const storylinePool = selectStorylinePool(incidentContent, storylinePoolRng);
  const composedIncidentDeck = composeIncidentDeckForPool(
    incidentDeck,
    storylinePool,
    storylineOpeningCardIds(incidentContent),
  );
  incidentDeck.length = 0;
  incidentDeck.push(...composedIncidentDeck);

  // Roll the start week from the allowed set BEFORE any RNG calls from deck
  // shuffling/market refill/challenge selection, so same seed ⇒ same start week
  // regardless of how the pool sizes evolve (CG-0MTT0K9RX0004QTE / F2).
  // To preserve that invariant even after existing setup code adds further RNG
  // consumption before this point (e.g. future shuffles), derive the start
  // week from a dedicated seeded stream that shares the numeric seed — the
  // main replay stream's rngCalls continue to count only main-stream draws.
  const startWeekSeed = (numericSeed ^ 0x9e3779b9) >>> 0;
  const startWeekRng = createSeededRng(startWeekSeed);
  const startWeek = rollStartWeek(() => startWeekRng());

  // Build initial state -- use config values instead of hard-coded constants
  const initCoins = config.startingCoins;
  const initRep = config.startingReputation;
  const baseState: MainStreetState = {
    config,
    turn: 1,
    week: startWeek,
    year: 1,
    phase: 'WeekStart',
    streetGrid: new Array<BusinessCard | CommunitySpaceCard | null>(GRID_SIZE).fill(null),
    streetGridCols: 1,
    streetGridRows: 1,
    streetCamera: { zoomLevel: 1, focusX: 0, focusY: 0 },
    market,
    resourceBank: {
      coins: initCoins,
      reputation: initRep,
    },
    // Day-start snapshot initialised to the opening resources; overwritten by
    // executeWeekStart each turn (CG-0MT5W7UJJ0065MEZ AC3).
    weekStartCoins: initCoins,
    weekStartRep: initRep,
    weekStartScore: 0,
    // Per-turn economy history (MS-0MVAMU6OM008GJPV): one snapshot per
    // completed turn, appended by the shared closing tail.
    turnStatsHistory: [],
    ledger: createEconomyLedger({
      coins: initCoins,
      reputation: initRep,
      score: 0,
    }),
    decks: {
      business: businessDeck,
      communitySpace: communitySpaceDeck,
      event: eventDeck,
      upgrade: upgradeDeck,
      staff: staffDeck,
    },
    // Discard piles for removed market cards
    discards: {
      business: [],
      communitySpace: [],
      event: [],
      upgrade: [],
      staff: [],
    },
    challengesCompleted: [],
    activeChallenges: [],
    incidentDeck,
    storylinePool,
    storylineThreads: [],
    incidentBalance,
    gameResult: 'playing',
    endReason: null,
    finalScore: 0,
    seed,
    numericSeed,
    rngCalls,
    rng,
    activityLog: [],
    activeEffects: [],
    hand: [],
    maxHandSize: BASE_HAND_CAPACITY,
    discardPile: [],
    staffCards: [],
    soldSlots: new Array<boolean>(GRID_SIZE).fill(false),
    actionsRemaining: 1,
    bankedActions: 0,
    peekUsedThisTurn: false,
    revealedPeekedCard: null,
    favourUsedThisTurn: false,
    justMovedEventCardId: null,
    justMovedUpgradeCardId: null,
    businessPlacedThisTurn: false,
    placedSynergiesThisTurn: null,
    marketRefreshesThisTurn: 0,
    investorFreeRerollUsedThisTurn: false,
    players: undefined,
    ownerTaggedGrid: undefined,
    playerCount: undefined,
    activePlayerId: undefined,
    competitiveWinnerId: undefined,
    pendingApplicant: null,
    pendingEventChoice: null,
    pendingPiggyback: null,
    loans: [],
    pendingLoanOffer: null,
  };
  // Endless-mode opt-in (CG-0MTIILU5V006GCN4): overrides the preset's
  // win-threshold semantics. Default is false (existing behaviour).
  if (options.endlessMode !== undefined) {
    baseState.config = { ...baseState.config, endlessMode: options.endlessMode };
  }

  // Loans opt-out (parent AC8): headless/simulation entry points pass
  // `loansEnabled: false` so existing Monte Carlo and balance baselines stay
  // byte-identical until a simulation opts in. Human presets default true.
  if (options.loansEnabled !== undefined) {
    baseState.config = { ...baseState.config, loansEnabled: options.loansEnabled };
  }

  state = baseState;

  // Refill the single-row market with its initial composition.
  refillSingleRowMarket(state);

  // Randomize specialization skills for every staff applicant once per game
  // (I3, CG-0MT4WXSWG0023VR0). Dedicated seeded stream — main RNG untouched.
  assignStaffApplicantSkills(state);

  // Select challenges for this run using seeded RNG and config count
  const selectedChallenges = selectChallenges(CHALLENGE_TEMPLATES, config.challengesPerRun, rng);
  state.activeChallenges = selectedChallenges.map(ch => ({
    challenge: ch,
    completed: false,
  }));

  // Attach the persistent-achievement bridge (F7, CG-0MUNC7FK5001T5CP). The
  // sink resolves to the IPC client inside the Electron launcher and to a
  // no-op sink in the browser/headless, so this never changes gameplay.
  attachMainStreetAchievements(state);

  return state;
}

// ── Competitive State (CG-0MT5X3GMA007EG30) ─────────────────

/**
 * Validates a per-opponent seat configuration list against `playerCount`
 * (MS-0MUTU8ICD002I1MK AC3). Throws a clear error on a length mismatch or an
 * unknown strategy/difficulty.
 */
function validateOpponentConfigs(
  opponents: CompetitiveOpponentConfig[],
  playerCount: number,
): void {
  if (!Array.isArray(opponents)) {
    throw new Error(`opponents must be an array, got ${typeof opponents}`);
  }
  if (opponents.length !== playerCount - 1) {
    throw new Error(
      `opponents length must equal playerCount - 1 (${playerCount - 1}), got ${opponents.length}`,
    );
  }
  opponents.forEach((config, index) => {
    if (!config || typeof config !== 'object') {
      throw new Error(`opponents[${index}] must be an object`);
    }
    if (!AI_SEAT_STRATEGIES.includes(config.strategy)) {
      throw new Error(
        `Unknown AI strategy for opponents[${index}]: ${String(config.strategy)} ` +
          `(expected one of ${AI_SEAT_STRATEGIES.join(', ')})`,
      );
    }
    if (!AI_SEAT_DIFFICULTIES.includes(config.difficulty)) {
      throw new Error(
        `Unknown AI difficulty for opponents[${index}]: ${String(config.difficulty)} ` +
          `(expected one of ${AI_SEAT_DIFFICULTIES.join(', ')})`,
      );
    }
  });
}

/**
 * RNG salt for the dedicated seat-colour stream (F2 of MS-0MUWNTN8W006C7EF).
 *
 * XORed into the game's numeric seed so seat colours are deterministic for a
 * given game seed while leaving the main gameplay RNG stream untouched.
 */
const SEAT_COLOUR_RNG_SALT = 0x5ea7c010;

/**
 * Derives the deterministic `playerId → hex colour` assignment for a seat
 * list.
 *
 * Split out from {@link createCompetitiveState} so save/load can defensively
 * re-derive missing colours for legacy saves from the same seeded stream.
 * Single-player (at most one seat) yields an empty map.
 */
export function deriveSeatColours(
  players: readonly PlayerRecord[],
  numericSeed: number,
): Map<string, string> {
  return assignSeatColours(
    players.map((seat) => ({
      playerId: String(seat.playerId),
      controller: seat.controller === 'ai' ? 'ai' : 'human',
    })),
    createSeededRng(numericSeed ^ SEAT_COLOUR_RNG_SALT),
  );
}

/**
 * Creates a competitive game state with N per-player records.
 *
 * N-player-ready (parallel PlayerRecord[] indexed by ownerId): shared
 * market, decks, and incidentDeck remain single-owner and unchanged.
 * Each player's starting coins/reputation comes from the preset.
 *
 * Seat 0 is always the human (`controller: 'human'`); seats 1..playerCount-1
 * are AI seats populated from `options.opponents`. When `opponents` is
 * omitted every AI seat defaults to `Greedy` at the global difficulty (the
 * backward-compatible path for existing callers); when supplied its length
 * must equal `playerCount - 1` and each entry is validated.
 */
export function createCompetitiveState(
  options: CompetitiveStateOptions,
): MainStreetState {
  if (!Number.isInteger(options.playerCount) || options.playerCount < 1) {
    throw new Error(`playerCount must be an integer >= 1, got ${options.playerCount}`);
  }

  const opponentConfigs = options.opponents;
  if (opponentConfigs !== undefined) {
    validateOpponentConfigs(opponentConfigs, options.playerCount);
  }

  // Reuse single-player setup so seeded deck order / RNG semantics are
  // identical to MainStreet; then overlay the per-player layer.
  const { playerCount, opponents: _opponents, ...singlePlayerOptions } = options;
  const state = setupMainStreetGame(singlePlayerOptions);

  const initCoins = state.config.startingCoins;
  const initRep = state.config.startingReputation;

  state.players = Array.from({ length: playerCount }, (_, playerId) => {
    const seat: PlayerRecord = {
      playerId,
      coins: initCoins,
      reputation: initRep,
      hand: [],
      staffCards: [],
      actionBudget: 1,
      maxHandSize: BASE_HAND_CAPACITY,
      score: 0,
    };
    if (playerId === 0) {
      seat.controller = 'human';
      return seat;
    }
    const config = opponentConfigs?.[playerId - 1] ?? {
      strategy: 'Greedy',
      difficulty: state.config.difficultyName,
    };
    seat.controller = 'ai';
    seat.aiStrategy = config.strategy;
    seat.aiDifficulty = config.difficulty;
    return seat;
  });

  // Assign each seat a distinct colour-blind-safe colour (F2 of
  // MS-0MUWNTN8W006C7EF). A dedicated seeded stream keeps the assignment
  // deterministic per game without perturbing the main gameplay RNG; the
  // colours are persisted so a loaded save keeps each seat's colour.
  const seatColours = deriveSeatColours(state.players, state.numericSeed);
  for (const seat of state.players) {
    const colour = seatColours.get(String(seat.playerId));
    if (colour !== undefined) seat.colour = colour;
  }

  state.ownerTaggedGrid = Array.from(
    { length: state.streetGrid.length },
    (): OwnerTaggedSlot => ({ card: null, ownerId: null }),
  );

  state.playerCount = playerCount;
  state.activePlayerId = 0;
  state.competitiveWinnerId = null;

  return state;
}

/**
 * Creates a game state from a start-of-game mode selection
 * (MS-0MUTU8ICD002I1MK AC2/AC3).
 *
 * Single-player delegates straight to `setupMainStreetGame` (no seat
 * records). Competitive requires at least one AI opponent, then builds a
 * `playerCount = opponents.length + 1` state with seat 0 as the human.
 *
 * @param selection The chosen mode plus its options and (for competitive)
 *                  the per-opponent configuration.
 * @returns A ready-to-play `MainStreetState`.
 * @throws When competitive is selected with zero AI opponents.
 */
export function createStateFromModeSelection(
  selection: GameModeSelection,
): MainStreetState {
  if (selection.mode === 'single-player') {
    return setupMainStreetGame({
      seed: selection.seed,
      difficulty: selection.difficulty,
      unlockedCardIds: selection.unlockedCardIds,
      endlessMode: selection.endlessMode,
      loansEnabled: selection.loansEnabled,
    });
  }

  if (selection.mode !== 'competitive') {
    throw new Error(
      `Unknown game mode: ${String((selection as { mode?: unknown }).mode)}`,
    );
  }

  const opponents = selection.opponents;
  if (!Array.isArray(opponents) || opponents.length < 1) {
    throw new Error('Competitive mode requires at least one AI opponent');
  }

  return createCompetitiveState({
    seed: selection.seed,
    difficulty: selection.difficulty,
    unlockedCardIds: selection.unlockedCardIds,
    endlessMode: selection.endlessMode,
    loansEnabled: selection.loansEnabled,
    playerCount: opponents.length + 1,
    opponents,
  });
}



/**
 * Live mid-session hook to adjust the incident-draw balance limits.
 *
 * Changes take effect on all subsequent constrained incident deck rebuilds
 * (refill/reshuffle paths); the already-ordered remainder of the current
 * deck is left untouched. This is the runtime-manipulation interface for
 * designers/balancers — difficulty presets wire values here in a follow-up
 * work item (CG-0MSL0OU1E005WFJB).
 *
 * @param state   Current game state (mutated in place).
 * @param limits  Partial limits to update: `repeatSpacing` (N) and/or `maxStreak` (M).
 * @throws Error if a provided limit is not an integer >= 1.
 */
export function setIncidentBalanceLimits(
  state: MainStreetState,
  limits: Partial<Pick<IncidentBalanceState, 'repeatSpacing' | 'maxStreak'>>,
): void {
  if (limits.repeatSpacing !== undefined) {
    if (!Number.isInteger(limits.repeatSpacing) || limits.repeatSpacing < 1) {
      throw new Error(
        `repeatSpacing must be an integer >= 1, got ${limits.repeatSpacing}`,
      );
    }
    state.incidentBalance.repeatSpacing = limits.repeatSpacing;
  }
  if (limits.maxStreak !== undefined) {
    if (!Number.isInteger(limits.maxStreak) || limits.maxStreak < 1) {
      throw new Error(
        `maxStreak must be an integer >= 1, got ${limits.maxStreak}`,
      );
    }
    state.incidentBalance.maxStreak = limits.maxStreak;
  }
}
/**
 * Re-sizes the playable street grid to a new city-block world lattice
 * (`cols`×`rows` street cells), migrating every placed card, sold flag and
 * ownership tag by WORLD POSITION (CG-0MTH9OW0H0005VKE).
 *
 * The world grid is row-major over the `(5·cols) × (2·rows)` plot rectangle, so
 * its row width changes with `cols` — a legacy 1×1 board (world width 5)
 * becomes the origin cell of a larger lattice (world width `5·cols`), and its
 * bottom row shifts from indices 5..9 to `worldY·newWidth + worldX`. This
 * function therefore *reindexes* rather than merely re-sizing.
 *
 * Cards/tags outside the new (smaller) lattice are dropped, matching the
 * shrinkage semantics of `resizeSoldSlots`.
 *
 * @returns True when the lattice changed (arrays re-allocated), false for a no-op.
 */
export function setStreetGridLattice(
  state: MainStreetState,
  cols: number,
  rows: number,
): boolean {
  const nextCols = Math.max(1, Math.floor(cols));
  const nextRows = Math.max(1, Math.floor(rows));
  const prevCols = Math.max(1, Math.floor(state.streetGridCols || 1));
  const prevRows = Math.max(1, Math.floor(state.streetGridRows || 1));
  if (nextCols === prevCols && nextRows === prevRows) return false;

  const prevWidth = worldWidth(prevCols);
  const nextWidth = worldWidth(nextCols);
  const nextHeight = worldHeight(nextRows);
  const nextSize = nextWidth * nextHeight;

  /** Translate an index in the previous world frame to the next frame. */
  const reindex = (index: number): number => {
    const worldX = index % prevWidth;
    const worldY = Math.floor(index / prevWidth);
    if (worldX >= nextWidth || worldY >= nextHeight) return -1;
    return worldY * nextWidth + worldX;
  };

  const nextGrid: (BusinessCard | CommunitySpaceCard | null)[] =
    new Array<BusinessCard | CommunitySpaceCard | null>(nextSize).fill(null);
  const nextSold = new Array<boolean>(nextSize).fill(false);
  const prevSold = state.soldSlots ?? [];
  for (let i = 0; i < state.streetGrid.length; i++) {
    const target = reindex(i);
    if (target < 0) continue;
    nextGrid[target] = state.streetGrid[i] ?? null;
    if (prevSold[i]) nextSold[target] = true;
  }

  let nextOwners: OwnerTaggedSlot[] | undefined;
  if (state.ownerTaggedGrid) {
    nextOwners = new Array<OwnerTaggedSlot>(nextSize).fill(undefined as unknown as OwnerTaggedSlot);
    for (let i = 0; i < state.ownerTaggedGrid.length; i++) {
      const target = reindex(i);
      if (target < 0) continue;
      nextOwners[target] = state.ownerTaggedGrid[i];
    }
  }

  state.streetGrid = nextGrid;
  state.soldSlots = nextSold;
  if (nextOwners) state.ownerTaggedGrid = nextOwners;
  state.streetGridCols = nextCols;
  state.streetGridRows = nextRows;

  addLogShared(
    state,
    `Street grid expanded to ${nextCols}×${nextRows} streets (${nextSize} plots)`,
    'neutral',
  );
  return true;
}
