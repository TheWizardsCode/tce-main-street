/**
 * Main Street: seeded storyline (arc) pool selection and thread lifecycle
 * (MS-0MWZ7C3I7005JYQO, MS-0MWZ7C4HQ001STL4)
 *
 * Turns the content's storyline metadata into a per-run pool: a deliberately
 * chosen but randomly drawn handful of town arcs that the run is guaranteed
 * to be able to tell, without scheduling any of them to a fixed week.
 *
 * The second half of this module owns the **thread lifecycle** those arcs
 * open into: the fuse arithmetic (`openStorylineThread`,
 * `advanceStorylineThread`), stage derivation, due-beat detection and the
 * deterministic beat-card lookup. Every part is pure and RNG-free — the fuse
 * advances by arithmetic on the week tick, and a due beat takes the week's
 * incident slot without consuming a draw.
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
import { evaluateCondition, parseStorylineOptionsEncoding } from '@story-line';
import type { EventCard, StorylineOption } from './MainStreetCardsTypes';
import type {
  MainStreetState,
  StorylineThread,
  StorylineThreadStatus,
} from './MainStreetStateTypes';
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

// ── Thread state: fuse, stage and beat scheduling ───────────
// (MS-0MWZ7C4HQ001STL4)

/**
 * Default fuse length in weeks.
 *
 * The parent epic's band is 2–3 weeks; three keeps a drawn arc inside a
 * ~10–11 turn winning run while leaving the player two decision weeks before
 * the deadline. A documented default, threaded through
 * {@link openStorylineThread} so a per-arc length can be added without
 * changing any caller.
 */
export const STORYLINE_FUSE_LENGTH = 3;

/** Stage label while the fuse still has weeks left. */
export const STORYLINE_STAGE_WARNING = 'warning';

/** Stage label in the final fuse week and after the deadline. */
export const STORYLINE_STAGE_CRISIS = 'crisis';

/** Stage label of a thread (see {@link STORYLINE_STAGE_WARNING}). */
export type StorylineThreadStage =
  | typeof STORYLINE_STAGE_WARNING
  | typeof STORYLINE_STAGE_CRISIS;

/**
 * Derives a thread's stage from its fuse position.
 *
 * Pure arithmetic: the final fuse week (and every week after it) is `crisis`;
 * the earlier weeks are `warning`. A fuse of one week is crisis immediately.
 *
 * @param weeksElapsed Whole weeks elapsed since opening.
 * @param fuseLength   Fuse length in weeks.
 */
export function storylineThreadStage(
  weeksElapsed: number,
  fuseLength: number,
): StorylineThreadStage {
  const fuse = Math.max(1, Math.floor(fuseLength));
  return weeksElapsed >= fuse - 1
    ? STORYLINE_STAGE_CRISIS
    : STORYLINE_STAGE_WARNING;
}

/** Weeks left before the fuse expires (never negative). */
export function storylineWeeksRemaining(thread: StorylineThread): number {
  return Math.max(0, thread.fuseLength - thread.weeksElapsed);
}

/** The live thread for an arc, or `undefined` when the arc never opened. */
export function storylineThreadFor(
  threads: readonly StorylineThread[],
  arcId: string,
): StorylineThread | undefined {
  return threads.find((thread) => thread.id === arcId);
}

/** True once the fuse has run out (stored status or elapsed arithmetic). */
export function isStorylineBeatDue(thread: StorylineThread): boolean {
  if (thread.status === 'beat_due') return true;
  return thread.status === 'open' && thread.weeksElapsed >= thread.fuseLength;
}

/** The first thread whose beat is due, in thread order (deterministic). */
export function nextDueBeatThread(
  threads: readonly StorylineThread[],
): StorylineThread | undefined {
  return threads.find(isStorylineBeatDue);
}

/**
 * Opens a thread for an arc.
 *
 * `openedWeek` is the week the arc's card was drawn, so opening stays
 * draw-determined: the thread records the draw, it never schedules one.
 */
export function openStorylineThread(
  arcId: string,
  openedWeek: number,
  fuseLength: number = STORYLINE_FUSE_LENGTH,
): StorylineThread {
  const fuse = Math.max(1, Math.floor(fuseLength));
  return {
    id: arcId,
    stage: storylineThreadStage(0, fuse),
    openedWeek,
    fuseLength: fuse,
    weeksElapsed: 0,
    status: 'open',
  };
}

/**
 * Advances one thread by a single week tick.
 *
 * Pure arithmetic — no RNG, no wall clock. Only a running fuse advances;
 * `resolved` and `burned_out` threads are terminal. The tick that reaches the
 * fuse length marks the thread `beat_due`, so the NEXT turn's incident phase
 * supplies the beat (the tick runs after the incident phase).
 */
export function advanceStorylineThread(thread: StorylineThread): StorylineThread {
  if (thread.status !== 'open' && thread.status !== 'beat_due') return thread;
  const weeksElapsed = thread.weeksElapsed + 1;
  const due = weeksElapsed >= thread.fuseLength;
  return {
    ...thread,
    weeksElapsed,
    stage: storylineThreadStage(weeksElapsed, thread.fuseLength),
    status: thread.status === 'beat_due' ? 'beat_due' : due ? 'beat_due' : 'open',
  };
}

/**
 * Advances every thread by one week tick (the week tick calls this).
 *
 * Returns a new array with only the advanced records replaced, so callers can
 * assign it back to `state.storylineThreads` without mutating shared records.
 */
export function advanceStorylineThreads(
  threads: readonly StorylineThread[],
): StorylineThread[] {
  return threads.map(advanceStorylineThread);
}

/** Marks a thread closed with an outcome label (terminal). */
export function closeStorylineThread(
  thread: StorylineThread,
  status: Extract<StorylineThreadStatus, 'resolved' | 'burned_out'>,
  outcome?: string,
): StorylineThread {
  return { ...thread, status, ...(outcome !== undefined ? { outcome } : {}) };
}

/**
 * The thread record after a beat has fired: the fuse expired without the arc
 * being defused, so the thread burned out. The outcome label is refined to the
 * chosen beat option when the pending choice resolves.
 */
export function burnedOutStorylineThread(
  thread: StorylineThread,
  outcome?: string,
): StorylineThread {
  return closeStorylineThread(thread, 'burned_out', outcome);
}

/**
 * Card id of the generic beat used when a thread's arc content is unavailable
 * (a removed content pack or a legacy save). Distinct from every shipped
 * incident so it can never collide with the deck.
 */
export const STORYLINE_FALLBACK_BEAT_ID = 'storyline-beat';

/**
 * Builds the generic crisis beat for a thread whose arc content is gone.
 *
 * A save can outlive the content it was written with, but a due beat must
 * still supply the week's incident — and must still be a legible choice (the
 * pending-choice pause, transcript and AI policy are inherited unchanged). The
 * fallback is deliberately modest: it costs reputation only, adds no loss path
 * and no score term.
 */
export function storylineFallbackBeatCard(thread: StorylineThread): EventCard {
  return {
    family: 'event',
    id: `${STORYLINE_FALLBACK_BEAT_ID}-${thread.id}`,
    name: 'Civic Crisis',
    trigger: 'Incident',
    cost: 0,
    effect: 'Lose 50 reputation as the neglected crisis lands.',
    coinDelta: 0,
    reputationDelta: -50,
    target: 'All',
    storylineId: thread.id,
    storylineTitle: thread.id,
    options: 'Ride it out|;Pay for help|',
  };
}

/**
 * Resolves the card a due beat supplies, deterministically from content.
 *
 * The beat is the arc's escalated card: for a `crisis` stage the last card of
 * the arc in content order (the terminal beat), for an earlier stage the first
 * escalated card. Only the opening card is excluded — escalated beats never
 * enter the initial deck, so taking the card straight from content is the only
 * way a beat can supply the week's incident without touching the deck.
 *
 * An arc with no escalated card left (removed content, or a single-card arc)
 * falls back to {@link storylineFallbackBeatCard}, so scheduling never depends
 * on content being complete.
 */
export function storylineBeatCardFor(
  thread: StorylineThread,
  cards: readonly EventCard[],
): EventCard {
  const arc = collectStorylineArcs(cards).find((candidate) => candidate.id === thread.id);
  if (arc && arc.openingCardId !== null) {
    const escalated = arc.cards.filter(
      (card) => getBaseTypeId(card.id) !== arc.openingCardId,
    );
    const card =
      thread.stage === STORYLINE_STAGE_CRISIS
        ? escalated[escalated.length - 1]
        : escalated[0];
    if (card) return { ...card };
  }
  return storylineFallbackBeatCard(thread);
}

// ── Priced, state-aware interventions (MS-0MWZ7C6RJ0013M43) ──

/**
 * Thread statuses a priced intervention may steer.
 *
 * A settled thread (`resolved` / `burned_out`) is terminal for the run, so it
 * accepts no intervention. A `beat_due` thread is still live — its beat has not
 * fired yet — so the player may defuse it during the MarketPhase before the
 * incident phase supplies it.
 */
export const STORYLINE_INTERVENTION_LIVE_STATUSES: readonly StorylineThreadStatus[] = [
  'open',
  'beat_due',
];

/** True when a priced intervention may target the thread. */
export function isStorylineInterventionLive(thread: StorylineThread): boolean {
  return STORYLINE_INTERVENTION_LIVE_STATUSES.includes(thread.status);
}

/**
 * The branch a thread intervention takes, resolved first-match from the
 * option's declarative rules.
 *
 * Deterministic by construction: no RNG is drawn. It mirrors the core
 * resolution precedence but stops before the random candidate-set draw, so a
 * branch is pure arithmetic over live run state:
 *
 * 1. a `successorResolver` callback (a listed, documented hook), when present;
 * 2. the first matching `conditionalSuccessors` rule, in declaration order;
 * 3. the option's single `successorId` (the deterministic fallback).
 *
 * A `null`/absent `successorId` ends the arc: the thread is defused
 * (`resolved`). A non-null id means the arc is still running, so the thread
 * advances one fuse step.
 */
export interface ThreadInterventionBranch {
  /** The successor card id the branch selects, or `null` when the arc ends. */
  successorId: string | null;
  /** True when a `conditionalSuccessors` rule (or the resolver) matched. */
  matchedRule: boolean;
}

/**
 * Selects a thread intervention's branch from live run state (no RNG).
 *
 * Reads only the adapter's declared `coins` / `reputation` projection, the
 * same resources the declarative `Condition` vocabulary supports. Board- or
 * history-aware logic would need the `successorResolver` hook (listed in
 * `STORYLINE_INTERVENTION_CALLBACK_ALLOWLIST`); shipped content is declarative.
 */
export function selectInterventionSuccessor(
  state: MainStreetState,
  option: StorylineOption,
): ThreadInterventionBranch {
  if (option.successorResolver) {
    const resolved = option.successorResolver(state);
    return { successorId: resolved ?? null, matchedRule: true };
  }
  const rules = option.conditionalSuccessors;
  if (rules && rules.length > 0) {
    const resources = {
      coins: state.resourceBank.coins,
      reputation: state.resourceBank.reputation,
    };
    const match = rules.find((rule) => evaluateCondition(rule.when, resources));
    if (match) return { successorId: match.successorId ?? null, matchedRule: true };
    return { successorId: option.successorId ?? null, matchedRule: false };
  }
  return { successorId: option.successorId ?? null, matchedRule: false };
}
