/**
 * Storyline model — Main Street adapter over the generic core story-line
 * module (`@story-line`).
 *
 * The branching-narrative mechanics (compilation, the registered-option
 * registry, pending-choice lifecycle and resolution) live in core so any TCE
 * game can reuse them. This module keeps Main Street's historical API surface
 * as thin wrappers, so callers and tests are unchanged:
 *
 * - {@link pushChainCard} — deterministic chain-card push.
 * - {@link registerStorylineOptions} / {@link resetStorylineRegistry} /
 *   {@link hasRegisteredStorylineOptions} — the programmatic option registry.
 * - {@link parseStorylineOptionsEncoding} — CSV `options` parsing.
 * - {@link compileStorylineFromEvent} / {@link getStorylineOptions} /
 *   {@link storylineOptionCount} / {@link eventHasStoryline} — compilation.
 * - {@link resolveStorylineOption} — effect policy, successor precedence and
 *   the one-seeded-draw candidate selection.
 * - {@link createPendingStorylineChoice} / {@link getPendingStorylineOptions} /
 *   {@link markChoiceResolved} — pending-choice lifecycle.
 *
 * Main Street owns only {@link recordStorylineResolution}, which writes the
 * Main Street transcript shape (a game-specific concern).
 *
 * Choice-ness is derived exclusively from the compiled option model: a
 * non-empty CSV `options` encoding or a registered option list. A bare
 * `storylineId` is descriptive metadata and never makes a card a choice.
 *
 * @module
 */

import type { EventCard, StorylineOption, CompiledStoryline } from './MainStreetCardsTypes';
import type {
  MainStreetState,
  PendingEventChoice,
  RunPayoffKind,
  RunPayoffRecord,
  StorylineThread,
} from './MainStreetStateTypes';
import { recordMainStreetEvent } from './MainStreetTranscript';
import { getMainStreetStorylineSystem } from './MainStreetStorylineAdapter';
import { isOptionAffordable } from '@story-line';
import { getEventTemplates } from './MainStreetCards';
import { addLogShared, syncResourceBankToLedger } from './MainStreetStateLog';
import {
  advanceStorylineThread,
  closeStorylineThread,
  collectStorylineArcs,
  describeRunPayoffShape,
  grantRunPayoff,
  isStorylineInterventionLive,
  selectInterventionSuccessor,
  storylinePayoffJournalLine,
  storylinePayoffProfile,
  storylineBeatCardFor,
  storylineThreadFor,
} from './MainStreetStorylineThreads';
import {
  logStorylineStageChanges,
  storylineArcTitle,
  storylineResolvedLine,
} from './MainStreetStorylineNarration';

/**
 * Pushes a chain successor card onto the incident deck.
 *
 * Deterministic serial: highest existing suffix for the base template across
 * every event-card location, +1. Replay-safe (no RNG / wall clock).
 *
 * @param state      Current game state (mutated — incidentDeck may grow).
 * @param templateId The card template ID to add (successorId).
 * @returns The pushed card instance, or null when no chain card was requested
 *          or the template does not exist.
 */
export function pushChainCard(
  state: MainStreetState,
  templateId: string | null | undefined,
): EventCard | null {
  return getMainStreetStorylineSystem().pushChainCard(state, templateId);
}

// ── Compilation: registry + CSV → generalised model ──

/**
 * Registers an explicit ordered option list for an event card.
 *
 * Explicit options take precedence over the CSV `options` encoding. Callers
 * that register options are responsible for resetting the registry (see
 * {@link resetStorylineRegistry}).
 *
 * @param eventId Base event id (e.g. `evt-tax`, not `evt-tax-0`).
 * @param options Ordered option list (at least one option).
 */
export function registerStorylineOptions(
  eventId: string,
  options: readonly StorylineOption[],
): void {
  getMainStreetStorylineSystem().registerStorylineOptions(eventId, options);
}

/** Clears all explicitly registered storyline options (test isolation). */
export function resetStorylineRegistry(): void {
  getMainStreetStorylineSystem().resetStorylineRegistry();
}

/** Returns true when an explicit option list is registered for the event id. */
export function hasRegisteredStorylineOptions(eventId: string): boolean {
  return getMainStreetStorylineSystem().hasRegisteredStorylineOptions(eventId);
}

/**
 * Parses a CSV `options` encoding into the generalised option model.
 *
 * Encoding: `label|cardA,cardB;label2|cardC` — see the core module for the
 * full contract (whitespace trimming, terminal options, malformed rejection).
 *
 * @param encoding Raw `options` cell from `src/card-data.csv`.
 * @returns Ordered option list (empty for a blank encoding).
 * @throws Error when the encoding is non-empty but malformed / yields no option.
 */
export function parseStorylineOptionsEncoding(encoding: string): StorylineOption[] {
  return getMainStreetStorylineSystem().parseStorylineOptionsEncoding(encoding);
}

/**
 * Compiles a card's storyline into the generalised option model.
 *
 * Precedence: explicit registry options > CSV `options` encoding. When
 * `state` is provided, registry options whose `condition` callback returns
 * `false` (or whose declarative `cost` is unaffordable) are omitted
 * (draw-time filtering).
 */
export function compileStorylineFromEvent(
  event: EventCard,
  state?: MainStreetState,
): CompiledStoryline {
  return getMainStreetStorylineSystem().compileStorylineFromEvent(event, state);
}

/**
 * Returns true if the event presents a story-driven choice at resolution time
 * — a non-empty CSV `options` encoding or a registered option list. A bare
 * `storylineId` is descriptive metadata, not a choice.
 */
export function eventHasStoryline(event: EventCard): boolean {
  return getMainStreetStorylineSystem().eventHasStoryline(event);
}

/**
 * Returns the ordered option list for an event (empty when non-choice).
 * When `state` is provided, condition-filtered options are omitted.
 *
 * The core compiler applies the documented draw-time `'omit'` policy to
 * **registered** option lists only: a CSV-authored `options` cell is parsed
 * without the affordability gate. Main Street's shipped thread beats are
 * CSV-first and priced, so this wrapper applies the same documented policy to
 * every compiled option the player is offered (`isOptionAffordable`, the single
 * affordability source of truth). Without it a priced CSV option would be
 * presented to a player — or to the AI's action enumeration — who cannot pay
 * it, and the resolution refusal would surface as an error instead of an
 * absent door.
 */
export function getStorylineOptions(
  event: EventCard,
  state?: MainStreetState,
): StorylineOption[] {
  const compiled = compileStorylineFromEvent(event, state);
  if (!state) return compiled.compiledOptions;
  const resources = {
    coins: state.resourceBank.coins,
    reputation: state.resourceBank.reputation,
  };
  return compiled.compiledOptions.filter((option) =>
    isOptionAffordable(option, resources),
  );
}

/**
 * Returns the number of options for a storyline event (0 for non-choice).
 */
export function storylineOptionCount(
  event: EventCard,
  state?: MainStreetState,
): number {
  return getStorylineOptions(event, state).length;
}

// ── Resolution: apply a storyline option ─────────────────────

/**
 * Result of resolving a storyline option.
 */
export type StorylineResolution = import('@story-line').StorylineResolution<EventCard>;

/**
 * Resolves a storyline option by applying its effect policy and pushing the
 * successor card. Successor precedence: resolver → seeded candidate draw →
 * single `successorId`; a candidate draw consumes exactly one `state.rng()`
 * call.
 */
export function resolveStorylineOption(
  state: MainStreetState,
  event: EventCard,
  option: StorylineOption,
): StorylineResolution {
  return getMainStreetStorylineSystem().resolveStorylineOption(state, event, option);
}

// ── State management: pending choice lifecycle ───────────────

/**
 * Creates a new pending storyline choice from a drawn event. With `state`
 * supplied, the condition-filtered option list is snapshotted at draw time.
 *
 * The snapshot is re-filtered through {@link getStorylineOptions} so the
 * draw-time affordability policy also covers CSV-authored options (the core
 * snapshot only gates registered lists). A priced option the player cannot
 * afford is therefore absent from the frozen list, never offered and then
 * refused.
 *
 * Returns `null` for an event with neither a compiled option list nor a
 * registered one — the options-only definition of "not a choice".
 */
export function createPendingStorylineChoice(
  event: EventCard,
  state?: MainStreetState,
): PendingEventChoice | null {
  const pending = getMainStreetStorylineSystem().createPendingStorylineChoice(
    event,
    state,
  ) as PendingEventChoice | null;
  if (pending && state) {
    pending.options = getStorylineOptions(event, state);
  }
  return pending;
}

/**
 * Returns the option list presented for a pending choice (the draw-time
 * snapshot when present, otherwise a fresh compile).
 */
export function getPendingStorylineOptions(
  pending: PendingEventChoice,
  state?: MainStreetState,
): StorylineOption[] {
  return getMainStreetStorylineSystem().getPendingStorylineOptions(pending, state);
}

/**
 * Records the resolution in the Main Street transcript.
 *
 * Main Street-specific: the generic core module has no transcript concept.
 * The chosen option label is the only recorded token — the options-only
 * model resolves successors from the card's compiled option list, so the
 * event carries no resolved-successor id.
 */
export function recordStorylineResolution(
  state: MainStreetState,
  event: EventCard,
  option: string,
): void {
  recordMainStreetEvent({
    type: 'event-choice',
    turn: state.turn,
    eventId: event.id,
    cardName: event.name,
    // The chosen option's label, recorded as a stable token.
    option,
  });
}

/** Marks the pending choice as resolved with the chosen option label. */
export function markChoiceResolved(
  pending: PendingEventChoice,
  option: string,
): void {
  getMainStreetStorylineSystem().markChoiceResolved(pending, option);
}

// ── Priced, state-aware interventions (MS-0MWZ7C6RJ0013M43) ──

/**
 * Callback allowlist for thread interventions (AC6 of MS-0MWZ7C6RJ0013M43).
 *
 * Interventions are **declarative-first**: `cost`, `extraEffect` and
 * `conditionalSuccessors` express every shipped arc's priced steering, so this
 * allowlist is **empty** for shipped content. It exists so a future arc that
 * genuinely needs a board- or history-aware runtime callback can be reviewed
 * and listed here (arc id → option labels that may use a callback); the
 * validation test over every shipped arc fails on an unlisted callback, because
 * callbacks are invisible to the validator, graph export and visual editor.
 */
export const STORYLINE_INTERVENTION_CALLBACK_ALLOWLIST: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({});

/** One callback on a shipped arc that the intervention allowlist does not list. */
export interface UnlistedInterventionCallback {
  /** The arc's `storylineId`. */
  arcId: string;
  /** The card instance the option belongs to. */
  cardId: string;
  /** The option label the callback sits on. */
  optionLabel: string;
  /** The runtime hook in use. */
  hook: 'condition' | 'successorResolver';
}

/**
 * Lists every intervention callback that is not in the documented allowlist.
 *
 * Walks each storyline card's compiled option list (registered options take
 * precedence, exactly as the runtime does) and reports any runtime
 * `condition` / `successorResolver` callback whose arc + option label is not
 * allowlisted. Shipped content must produce an empty list; a registered test
 * option with a callback proves the guard can fail.
 */
export function findUnlistedInterventionCallbacks(
  cards: readonly EventCard[],
): UnlistedInterventionCallback[] {
  const unlisted: UnlistedInterventionCallback[] = [];
  for (const card of cards) {
    const arcId = card.storylineId?.trim();
    if (!arcId) continue;
    const allowed = STORYLINE_INTERVENTION_CALLBACK_ALLOWLIST[arcId] ?? [];
    for (const option of getStorylineOptions(card)) {
      for (const hook of ['condition', 'successorResolver'] as const) {
        if (typeof option[hook] === 'function' && !allowed.includes(option.label)) {
          unlisted.push({ arcId, cardId: card.id, optionLabel: option.label, hook });
        }
      }
    }
  }
  return unlisted;
}

/**
 * The intervention option list presented for one live thread.
 *
 * Sourced from the thread's **current beat card** (`storylineBeatCardFor` — the
 * escalated card its fuse is counting down to) and compiled through the shipped
 * draw-time pipeline with `state` supplied, so `condition` callbacks and the
 * declarative `cost` affordability gate are applied exactly as they are for a
 * drawn choice card. An unaffordable option is therefore **absent** from this
 * list (`'omit'` policy), never presented disabled.
 *
 * Returns an empty list for an unknown or settled thread, so a caller can treat
 * "nothing to steer" as a no-op.
 */
export function getThreadInterventionOptions(
  state: MainStreetState,
  threadId: string,
): StorylineOption[] {
  const thread = storylineThreadFor(state.storylineThreads ?? [], threadId);
  if (!thread || !isStorylineInterventionLive(thread)) return [];
  const card = storylineBeatCardFor(thread, getEventTemplates());
  return getStorylineOptions(card, state);
}

/**
 * Grants the arc's declared perk or debuff from its declarative payoff profile
 * (MS-0MWZ7C7WH00578YD).
 *
 * The shape is data ({@link storylinePayoffProfile}), so adding an arc payoff
 * never adds engine code. The payoff is journalled with the arc title and the
 * ending, logged with its human-readable description, and becomes effective
 * from the following turn (`grantRunPayoff`). A payoff already present for the
 * same arc/kind is a no-op, so a repeated resolution cannot stack it.
 *
 * @param state   Current game state (mutated: `runPayoffs`, activity log).
 * @param arcId   The arc's `storylineId`.
 * @param kind    `perk` for a clean resolution, `debuff` for a burnout.
 * @param ending  How the arc ended (chosen option label or beat name).
 * @returns The granted record, or `null` when the payoff already existed.
 */
export function applyStorylinePayoff(
  state: MainStreetState,
  arcId: string,
  kind: RunPayoffKind,
  ending: string,
): RunPayoffRecord | null {
  const arcTitle =
    collectStorylineArcs(getEventTemplates()).find((arc) => arc.id === arcId)?.title ?? arcId;
  const shape = storylinePayoffProfile(arcId)[kind];
  const next = grantRunPayoff(state.runPayoffs ?? [], {
    arcId,
    arcTitle,
    kind,
    shape,
    week: state.week,
    turn: state.turn,
  });
  if (!next) return null;
  state.runPayoffs = next;
  const record = next[next.length - 1]!;
  addLogShared(
    state,
    storylinePayoffJournalLine(arcTitle, kind, shape, ending),
    kind === 'perk' ? 'gain' : 'loss',
  );
  addLogShared(
    state,
    `${kind === 'perk' ? 'Run perk' : 'Run scar'}: ${describeRunPayoffShape(shape)}.`,
    kind === 'perk' ? 'gain' : 'loss',
  );
  return record;
}

/** Result of applying one priced intervention to a live thread. */
export interface ThreadInterventionResult {
  /** The thread after the intervention (advanced or resolved). */
  thread: StorylineThread;
  /** The chosen option. */
  option: StorylineOption;
  /** `resolved` when the branch ended the arc; `advanced` otherwise. */
  outcome: 'advanced' | 'resolved';
  /** Signed coin change across the card effect, declared cost and extra effect. */
  coinChange: number;
  /** Signed reputation change across the card effect, declared cost and extra effect. */
  repChange: number;
  /** The successor card id the branch selected (`null` = the arc ended). */
  successorId: string | null;
}

/**
 * Applies one priced intervention to a live thread.
 *
 * Order of operations (build → test → commit is the workflow, this is runtime):
 *
 * 1. **Validate** — the thread must be live and the option label must exist on
 *    its current beat card. Nothing is fetched from a re-filtered list, so an
 *    intervention cannot silently target a different option.
 * 2. **Refuse** — an unaffordable option throws *before* any mutation (the
 *    caller restores the action budget), so a cost that became unaffordable
 *    after the list was presented is refused rather than overspent.
 * 3. **Settle** — through the core `resolveStorylineOption` seam exactly as a
 *    drawn choice would (`effectPolicy`, declared `cost`, `extraEffect`), with
 *    the successor neutralised so no chain card is pushed (a thread's next beat
 *    is content-derived, never a chain card).
 * 4. **Steer** — the option's declarative branch: a `null` successor defuses
 *    the thread (`resolved`); a card successor advances it one fuse step.
 *
 * Consuming the action itself is the caller's job (`executeAction` / the
 * command wrapper), so this helper mutates only resources and thread state.
 *
 * @throws Error when the thread is not live, the label is unknown, or the cost
 *               is unaffordable.
 */
export function applyThreadIntervention(
  state: MainStreetState,
  threadId: string,
  optionLabel: string,
): ThreadInterventionResult {
  const threads = state.storylineThreads ?? [];
  const thread = storylineThreadFor(threads, threadId);
  if (!thread || !isStorylineInterventionLive(thread)) {
    throw new Error(`No live storyline thread "${threadId}" to intervene on.`);
  }
  const card = storylineBeatCardFor(thread, getEventTemplates());
  // Raw list (no state): the chosen option is found even when its cost has
  // become unaffordable since presentation, so resolution can REFUSE it rather
  // than pretend it was never offered (AC1). Condition callbacks are a
  // draw-time presentation concern, not a resolution gate.
  const option = getStorylineOptions(card).find(
    (candidate) => candidate.label === optionLabel,
  );
  if (!option) {
    throw new Error(
      `No intervention option "${optionLabel}" for storyline thread "${threadId}".`,
    );
  }
  const resources = {
    coins: state.resourceBank.coins,
    reputation: state.resourceBank.reputation,
  };
  if (!isOptionAffordable(option, resources)) {
    throw new Error(
      `Cannot afford intervention "${optionLabel}" on storyline "${threadId}".`,
    );
  }

  const branch = selectInterventionSuccessor(state, option);
  const settlement: StorylineOption = {
    ...option,
    conditionalSuccessors: undefined,
    successorResolver: undefined,
    successorIds: undefined,
    successorId: null,
  };
  const resolution = resolveStorylineOption(state, card, settlement);
  syncResourceBankToLedger(state);

  const outcome: 'advanced' | 'resolved' =
    branch.successorId === null ? 'resolved' : 'advanced';
  const updated =
    outcome === 'resolved'
      ? closeStorylineThread(thread, 'resolved', option.label)
      : advanceStorylineThread(thread);
  state.storylineThreads = threads.map((candidate) =>
    candidate.id === threadId ? updated : candidate,
  );
  const arcTitle = storylineArcTitle(threadId);
  // Resolution narration (MS-0MWZ7C5KG003EKSD AC3): the clean-resolution line is
  // written BEFORE the payoff so the perk row stays the most recent journal row
  // (the shipped payoff ordering).
  addLogShared(
    state,
    outcome === 'resolved'
      ? storylineResolvedLine(arcTitle, option.label)
      : `Intervention: ${option.label} — the ${arcTitle} arc advances.`,
    outcome === 'resolved' ? 'gain' : 'neutral',
  );
  // Clean resolution payoff (MS-0MWZ7C7WH00578YD AC1): exactly one run perk,
  // granted from the following week, recorded in the journal with the arc name
  // and ending. Idempotent per arc, so a second resolution cannot stack it.
  if (outcome === 'resolved') {
    applyStorylinePayoff(state, threadId, 'perk', option.label);
  }
  // Stage-change narration (MS-0MWZ7C5KG003EKSD AC3): an intervention that
  // advances the fuse onto the crisis week writes exactly one stage line, from
  // the same helper the weekly tick uses.
  if (outcome === 'advanced') {
    logStorylineStageChanges(state, [thread], [updated]);
  }

  return {
    thread: updated,
    option,
    outcome,
    coinChange: resolution.coinChange,
    repChange: resolution.repChange,
    successorId: branch.successorId,
  };
}
