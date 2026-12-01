/**
 * Main Street: Seeded storyline (arc) pool selection
 * (MS-0MWZ7C3I7005JYQO)
 *
 * Turns the content's storyline metadata into a per-run pool: a deliberately
 * chosen but randomly drawn handful of town arcs that the run is guaranteed
 * to be able to tell, without scheduling any of them to a fixed week.
 *
 * ## Stream derivation (no main-stream perturbation)
 *
 * Replaying a seed must reproduce the whole run byte-for-byte, so selection
 * must never consume the main gameplay stream (`state.rng()`). It therefore
 * follows the start-week precedent in `MainStreetStateSetup.ts`: derive an
 * independent stream from the same numeric seed with its own mixer salt and
 * draw only from that stream.
 *
 * ```text
 * poolSeed = (numericSeed ^ STORYLINE_POOL_MIXER) >>> 0
 * poolRng  = createSeededRng(poolSeed)          // independent LCG instance
 * ```
 *
 * The main stream's call count and ordering are untouched, so the
 * seed-parity fixtures stay green apart from the deliberate deck-composition
 * change. The mixer is a documented constant, distinct from the start-week
 * mixer (`0x9e3779b9`) so the two derived streams never coincide.
 *
 * ## Opening card
 *
 * Only an arc's **opening card** belongs in the run's incident deck: it is
 * the card the arc is drawn from, while escalated beat cards arrive at runtime
 * through the existing successor push. The opening card is derived from the
 * content instead of being declared per arc:
 *
 * 1. candidates are the arc's non-terminal cards (a card whose compiled option
 *    list names at least one successor) that no other card of the arc names as
 *    a successor;
 * 2. a cyclic arc (every card is a successor of another — `storyline-tax`) has
 *    no root, so its first non-terminal card in content order opens it;
 * 3. an arc with no non-terminal card (only escalated beats are present — its
 *    opening card is missing from the content set) cannot be opened and is
 *    skipped entirely.
 *
 * Selection decides **which** arcs a run features, never **when** one opens:
 * the opening week stays draw-determined by the shuffled incident deck.
 *
 * ## Degenerate cases
 *
 * Fewer storylines than {@link STORYLINE_POOL_SIZE} available selects all of
 * them; a malformed or absent option encoding is treated as terminal rather
 * than thrown, so pool selection can never crash setup (content errors stay
 * the validator's to report).
 *
 * @module
 */

import { shuffleArray } from '@card-system';
import { createSeededRng } from '@core-engine';
import { parseStorylineOptionsEncoding } from '@story-line';
import type { EventCard } from './MainStreetCardsTypes';
import { getBaseTypeId } from './MainStreetCardsUtils';

/**
 * XOR mixer for the dedicated arc-pool stream.
 *
 * Deliberately different from the start-week mixer (`0x9e3779b9`) so the two
 * derived streams are independent for the same numeric seed.
 */
export const STORYLINE_POOL_MIXER = 0x85ebca6b;

/**
 * Number of arcs a run features by default.
 *
 * The parent epic's band is 2–3; three keeps the run's story varied while
 * still leaving room for unfetched arcs to surprise the player. Capped by the
 * number of selectable arcs in the content.
 */
export const STORYLINE_POOL_SIZE = 3;

/** One storyline (arc) as found in a content set, in content order. */
export interface StorylineArc {
  /** The arc's `storylineId` (e.g. `storyline-tax`). */
  id: string;
  /** Human-readable arc title (`storylineTitle`, falling back to the id). */
  title: string;
  /** Every card of the arc present in the content set, in content order. */
  cards: EventCard[];
  /**
   * Base id of the card that opens the arc, or `null` when the arc has no
   * opening card in this content set (only escalated beats are available) and
   * can therefore not be selected.
   */
  openingCardId: string | null;
}

/**
 * Creates the dedicated arc-pool stream for a numeric seed.
 *
 * Independent of the main gameplay stream and of the start-week stream, so
 * pool selection cannot shift replay determinism.
 */
export function createStorylinePoolStream(numericSeed: number): () => number {
  return createSeededRng((numericSeed ^ STORYLINE_POOL_MIXER) >>> 0);
}

/**
 * Successor base ids declared by a card's option encoding.
 *
 * Defensive: a malformed encoding is treated as terminal (no successors)
 * rather than thrown — the content validator is where such content fails.
 */
function successorIdsOf(card: EventCard): string[] {
  if (!card.options) return [];
  let options;
  try {
    options = parseStorylineOptionsEncoding<unknown>(card.options);
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const option of options) {
    if (option.successorId) ids.push(option.successorId);
    if (option.successorIds) ids.push(...option.successorIds);
  }
  return ids;
}

/**
 * Groups a content set into storyline arcs (one per `storylineId`).
 *
 * Cards without a `storylineId` are not part of an arc and are ignored. The
 * returned arcs keep content order both between arcs (first appearance) and
 * within an arc (row order), which is the tie-break the opening-card rule
 * relies on. Successor matching compares base ids (instance serials stripped)
 * so the rule is stable whether the input is templates or deck instances.
 * Arcs whose opening card is missing are returned with `openingCardId: null`
 * so the caller can report/skip them explicitly.
 */
export function collectStorylineArcs(cards: readonly EventCard[]): StorylineArc[] {
  const byId = new Map<string, EventCard[]>();
  for (const card of cards) {
    const arcId = card.storylineId?.trim();
    if (!arcId) continue;
    const existing = byId.get(arcId);
    if (existing) existing.push(card);
    else byId.set(arcId, [card]);
  }

  const arcs: StorylineArc[] = [];
  for (const [id, arcCards] of byId) {
    const title =
      arcCards.find((c) => (c.storylineTitle ?? '').trim() !== '')?.storylineTitle?.trim() || id;
    const successors = new Set<string>();
    const nonTerminal: EventCard[] = [];
    for (const card of arcCards) {
      const cardSuccessors = successorIdsOf(card);
      if (cardSuccessors.length > 0) nonTerminal.push(card);
      for (const successorId of cardSuccessors) successors.add(getBaseTypeId(successorId));
    }

    // Roots first: an opening card has somewhere to go and nothing in the arc
    // leads to it. A cyclic arc has no root, so its first non-terminal card
    // (content order) opens it; an arc with no non-terminal card at all has no
    // opening card in this content set and cannot be selected.
    const roots = nonTerminal.filter((card) => !successors.has(getBaseTypeId(card.id)));
    const openingCard = roots[0] ?? nonTerminal[0] ?? null;

    arcs.push({
      id,
      title,
      cards: arcCards,
      openingCardId: openingCard ? getBaseTypeId(openingCard.id) : null,
    });
  }
  return arcs;
}

/**
 * Resolves each arc's opening-card base id, keyed by arc id.
 *
 * Arcs whose opening card is absent from the content set are omitted, so a
 * deck composed from this map can never keep an unopenable arc's beats.
 */
export function storylineOpeningCardIds(
  cards: readonly EventCard[],
): ReadonlyMap<string, string> {
  const openings = new Map<string, string>();
  for (const arc of collectStorylineArcs(cards)) {
    if (arc.openingCardId !== null) openings.set(arc.id, arc.openingCardId);
  }
  return openings;
}

/**
 * Selects the run's arcs from a content set using the dedicated pool stream.
 *
 * Shuffles the selectable arc ids with `rng` and keeps the first
 * `size` (default {@link STORYLINE_POOL_SIZE}), capped by the number of
 * selectable arcs. Returns the selected `storylineId`s in draw order; an empty
 * content set (or one with no selectable arc) yields an empty pool.
 *
 * @param cards Content cards to select from (the run's incident content).
 * @param rng   The dedicated pool stream ({@link createStorylinePoolStream}).
 * @param size  Maximum arcs in the pool (documented constant by default).
 */
export function selectStorylinePool(
  cards: readonly EventCard[],
  rng: () => number,
  size: number = STORYLINE_POOL_SIZE,
): string[] {
  const selectable = collectStorylineArcs(cards).filter((arc) => arc.openingCardId !== null);
  const ids = selectable.map((arc) => arc.id);
  shuffleArray(ids, rng);
  return ids.slice(0, Math.max(0, Math.min(size, ids.length)));
}

/**
 * Composes the run's incident deck for a selected arc pool.
 *
 * Keeps every non-storyline incident and, for the selected arcs only, their
 * opening card — exactly once each. An unselected arc contributes nothing (its
 * opening card would start a story the run did not choose) and escalated beat
 * cards never enter the initial deck — they arrive through the runtime
 * successor push. Selection therefore decides which arcs can open, never when.
 *
 * Pure and RNG-free: the caller filters the already-shuffled pool so the main
 * stream's consumption is unchanged.
 *
 * @param cards          Face-down incident content, in its final (shuffled)
 *                       order (deck instances with serial suffixes).
 * @param pool           The run's selected `storylineId`s.
 * @param openingCardIds Opening-card base id per arc (see
 *                       {@link storylineOpeningCardIds}), resolved from the
 *                       content rather than the shuffled deck.
 */
export function composeIncidentDeckForPool(
  cards: readonly EventCard[],
  pool: readonly string[],
  openingCardIds: ReadonlyMap<string, string>,
): EventCard[] {
  const selected = new Set(pool);
  const keptOpenings = new Set<string>();
  return cards.filter((card) => {
    const arcId = card.storylineId?.trim();
    if (!arcId) return true;
    if (!selected.has(arcId)) return false;
    const opening = openingCardIds.get(arcId);
    if (opening === undefined) return false;
    if (getBaseTypeId(card.id) !== opening) return false;
    // A weighted content set can hold the same template more than once; the
    // opening card must still appear exactly once.
    if (keptOpenings.has(opening)) return false;
    keptOpenings.add(opening);
    return true;
  });
}

/**
 * Resolves the arc titles for a selected pool, in pool order.
 *
 * Unknown ids fall back to the id itself, so a save written with arc content
 * that has since been removed still produces a legible log line.
 */
export function storylinePoolTitles(
  cards: readonly EventCard[],
  pool: readonly string[],
): string[] {
  const titlesById = new Map(
    collectStorylineArcs(cards).map((arc) => [arc.id, arc.title] as const),
  );
  return pool.map((id) => titlesById.get(id) ?? id);
}
