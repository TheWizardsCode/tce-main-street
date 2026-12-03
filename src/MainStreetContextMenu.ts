/**
 * Main Street: card context-menu model and shared input predicates
 * (MS-0MX5GGUI0080HVB foundation + MS-0MX5AGHG7002E19K details-only slice).
 *
 * ## Two halves
 *
 * - **Right-button isolation (foundation slice).** {@link isPrimaryButton} /
 *   {@link isSecondaryButton} gate every card gesture so a secondary (right)
 *   press can never take a market card to hand, hire staff, open the street
 *   Manage Card dialog, place/apply a hand card, discard, drag, or open the
 *   Company Roster. The predicate is shared so "primary" can never drift
 *   between surfaces. The native-menu suppression for the canvas and the
 *   scene-lifecycle controller live in the shared engine
 *   (`@ui/ContextMenu` → `ContextMenuSceneController`), installed next to the
 *   scene's `tooltipManager` — see `MainStreetLifecycleManagerLifecycle`.
 * - **The menu model.** {@link ContextMenuTarget} is the event-time identity
 *   of the pressed card; {@link buildCardContextMenu} turns one target plus
 *   the live state into the engine's {@link ContextMenuViewContent} shape.
 *   Surfaced actions are appended by their own slices: this module grows the
 *   **market-row** actions ({@link marketActions} — *Take to hand* and
 *   *Hire*), the **hand** actions ({@link handActions} — *Place at Slot N*,
 *   *Apply to <business>*, *Play* and *Discard*), the **street** actions
 *   ({@link streetActions} — *Sell* and *Close*), the **Staff Applicant**
 *   actions ({@link applicantActions} — *Hire* and *Decline*) and the **Staff
 *   Pile** member actions ({@link staffPileActions} — *Move to <business>*,
 *   *Lay off* and *Open roster*), while the face-down **Incident deck** stays
 *   details-only with a neutral, count-only summary
 *   ({@link buildIncidentDeckSummaryLines}), and
 *   {@link dispatchContextMenuAction} translates them back to the existing
 *   left-click/drag/dialog/turn-controller seams.
 *
 * The module is renderer-free: it imports no Phaser symbol and is
 * unit-testable headlessly. It imports `@ui/ContextMenu` types only
 * (`import type`), which are erased at compile time.
 *
 * @module MainStreetContextMenu
 */

import type {
  ContextMenuAction,
  ContextMenuRequest,
  ContextMenuViewContent,
} from '@ui/ContextMenu';
import type { MainStreetState } from './MainStreetState';
import type {
  BusinessCard,
  EventCard,
  StaffCard,
  UpgradeCard,
} from './MainStreetCards';
import { canAddToHand } from './MainStreetMarketHand';
import {
  canHireStaffApplicant,
  canMoveStaffOnBusiness,
  canPlaceFromHand,
} from './MainStreetEngineCommands';
import { canCloseBusiness, canSellBusiness } from './MainStreetMarket';
import { canActiveSeatActOnSlot } from './MainStreetAdjacencyOwner';
import {
  canPlayEvent,
  canPlayUpgradeFromHand,
  canPurchaseEvent,
  canPurchaseStaff,
} from './MainStreetMarketPurchase';
import { buildCardTooltipInfo } from './MainStreetFormatting';
import {
  buildIncidentDeckSummaryLines,
  buildMarketCardTooltipInfo,
  buildStaffPileMemberTooltipInfo,
  buildStaffPileTooltip,
  buildStreetBusinessTooltipInfo,
} from './scenes/MainStreetHudTooltips';

/** Minimal pointer shape needed to classify a mouse/touch button. */
export interface ButtonAwarePointer {
  /** Phaser pointer button: 0 primary, 1 middle, 2 secondary. */
  button?: number;
  /** True while the primary (usually left) button is down. */
  primaryDown?: boolean;
}

/** DOM/Phaser button code for the primary (left) button. */
export const PRIMARY_BUTTON = 0;

/** DOM/Phaser button code for the secondary (right) button. */
export const SECONDARY_BUTTON = 2;

/**
 * True when the pointer represents a primary-button gesture.
 *
 * A missing pointer fails **open** (treated as primary) so synthetic handler
 * calls in tests and constrained environments keep working; a real mouse or
 * touch pointer always carries a `button`.
 */
export function isPrimaryButton(pointer?: ButtonAwarePointer | null): boolean {
  if (!pointer) return true;
  if (typeof pointer.button === 'number') return pointer.button === PRIMARY_BUTTON;
  return pointer.primaryDown !== false;
}

/**
 * True when the pointer represents a secondary (right) button gesture.
 *
 * The exact inverse of {@link isPrimaryButton} for every pointer that carries
 * a `button`; a missing pointer is never secondary.
 */
export function isSecondaryButton(pointer?: ButtonAwarePointer | null): boolean {
  if (!pointer) return false;
  if (typeof pointer.button === 'number') return pointer.button === SECONDARY_BUTTON;
  return pointer.primaryDown === false;
}

// ── Context menu model ───────────────────────────────────────

/**
 * The event-time identity of the card the player pressed.
 *
 * A target carries **indices, never card references**: it is resolved from
 * live state at press time and re-read when the menu is built, so a repaint
 * or a market/hand shift can never make the menu act on the wrong card
 * (MS-0MX5AGHG7002E19K AC3).
 */
export type ContextMenuTarget =
  /** A market-row slot (`state.market.cards[slotIndex]`). */
  | { readonly surface: 'market'; readonly slotIndex: number }
  /** A placed street slot (`state.streetGrid[slotIndex]`); own/sold/opponent. */
  | { readonly surface: 'street'; readonly slotIndex: number }
  /** A hand card (`state.hand[index]`). */
  | { readonly surface: 'hand'; readonly index: number }
  /** The Staff Applicant overlay card (`state.pendingApplicant.card`). */
  | { readonly surface: 'applicant' }
  /**
   * The Staff Pile. A member face carries the pressed member's live `staffId`;
   * the pile's badge/band carries **no** id, so its menu is the aggregate pile
   * summary (details only) while a member face gets that member's actions
   * (MS-0MX5AGKLE0087H5E).
   */
  | { readonly surface: 'staff-pile'; readonly staffId?: string }
  /**
   * The face-down Incident deck card back (MS-0MX5AGL9L006YTPZ). The target
   * carries **no** card identity: its menu is a neutral, count-only summary,
   * so nothing about a hidden incident can be resolved from it.
   */
  | { readonly surface: 'incident-deck' };

/**
 * The renderer-free menu model: the detail lines paint what the hover tooltip
 * shows, and the (ordered) actions the host offers. Surfaces without an action
 * slice (or a target with no legal action) return an empty action list — the
 * details-only menu the engine paints without action buttons.
 */
export interface CardContextMenu {
  /** The logical detail lines, in reading order. */
  readonly detailLines: readonly string[];
  /** The offered actions, in reading order (empty = details-only menu). */
  readonly actions: readonly MainStreetContextMenuAction[];
}

/**
 * Resolve the hover-tooltip text for the pressed card, from live state.
 *
 * Each surface routes to the **same composition source the hover uses**: the
 * market through `buildMarketCardTooltipInfo` (which owns the dimmed-card
 * blocking reason too), hand/applicant through `buildCardTooltipInfo`, the
 * street through `buildStreetBusinessTooltipInfo` and the pile through
 * `buildStaffPileTooltip` — so the menu can never disagree with the tooltip
 * (MS-0MX5AGHG7002E19K AC2, MS-0MX54S4JV005J92H AC1).
 * An unresolvable target (shifted index, removed card) yields an empty string
 * — the menu simply shows nothing rather than stale content, and the board
 * repaint that removed the target dismisses the menu anyway (AC5).
 */
export function tooltipDetailLines(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly string[] {
  const text = tooltipTextForTarget(target, state);
  return text ? text.split('\n') : [];
}

function tooltipTextForTarget(target: ContextMenuTarget, state: MainStreetState): string {
  switch (target.surface) {
    case 'market': {
      // The market row's hover and this menu share one composer, so the
      // dimmed-upgrade blocking reason the hover shows is also in the menu
      // (MS-0MX54S4JV005J92H AC1).
      return buildMarketCardTooltipInfo(state, target.slotIndex) ?? '';
    }
    case 'hand': {
      const card = state.hand?.[target.index];
      return card
        ? buildCardTooltipInfo(card, state.config, {}, { state })
        : '';
    }
    case 'street':
      return buildStreetBusinessTooltipInfo(state, target.slotIndex) ?? '';
    case 'applicant': {
      const card = state.pendingApplicant?.card;
      return card
        ? buildCardTooltipInfo(card, state.config, {}, { state })
        : '';
    }
    case 'staff-pile':
      // A member face describes that member (the same detail lines its menu
      // shows); the badge/band keeps the aggregate pile summary reachable.
      return (target.staffId
        ? buildStaffPileMemberTooltipInfo(state, target.staffId)
        : buildStaffPileTooltip(state)) ?? '';
    case 'incident-deck':
      // A neutral, count-only summary (MS-0MX5AGL9L006YTPZ): the composer
      // reads nothing but the deck length, so the menu cannot leak incident
      // content before it resolves (AC3).
      return buildIncidentDeckSummaryLines(state).join('\n');
  }
}

// ── Market-row actions ───────────────────────────────────────

/**
 * Stable dispatch id of the market-row *Take to hand* action.
 *
 * Mirrors the left-click seams (`onBusinessCardClick` /
 * `onUpgradeCardClick` / `onEventCardClick`): one step moves the card to the
 * hand, exactly as a left-click does.
 */
export const MARKET_TAKE_TO_HAND_ACTION_ID = 'market-take-to-hand';

/** Stable dispatch id of the market-row staff *Hire* action. */
export const MARKET_HIRE_ACTION_ID = 'market-hire';

/** The stable kind of a market-row action. */
export type MarketActionKind = 'take-to-hand' | 'hire';

/**
 * A market-row menu entry with its typed dispatch data.
 *
 * `id` is the stable handle the engine hands back; `surface` and `cardId`
 * carry the same identity in typed form, so dispatch never parses a label or
 * re-derives which card was pressed. `kind` separates the four hand-bound
 * families (`take-to-hand`) from staff (`hire`).
 */
export interface MarketContextMenuAction extends ContextMenuAction {
  /** The surface this action belongs to. */
  readonly surface: 'market';
  /** The live card id the action targets (re-read when it is dispatched). */
  readonly cardId: string;
  /** The action's typed kind, for dispatch without string parsing. */
  readonly kind: MarketActionKind;
}

/**
 * The unified Main Street menu-action shape.
 *
 * Market-row, hand and street actions exist so far; later surface slices widen
 * this union without changing the renderer-free {@link CardContextMenu}
 * contract.
 */
export type MainStreetContextMenuAction =
  | MarketContextMenuAction
  | HandContextMenuAction
  | StreetContextMenuAction
  | ApplicantContextMenuAction
  | StaffPileContextMenuAction;

/** True when the daily action budget still allows a card press. */
function hasActionLeft(state: MainStreetState): boolean {
  return (state.actionsRemaining ?? 0) > 0;
}

function takeToHandAction(cardId: string): MarketContextMenuAction {
  return {
    id: MARKET_TAKE_TO_HAND_ACTION_ID,
    label: 'Take to hand',
    surface: 'market',
    cardId,
    kind: 'take-to-hand',
  };
}

function hireAction(cardId: string): MarketContextMenuAction {
  return {
    id: MARKET_HIRE_ACTION_ID,
    label: 'Hire',
    surface: 'market',
    cardId,
    kind: 'hire',
  };
}

/**
 * The ordered actions a market-row card offers, derived from live state.
 *
 * Every entry is gated by the predicate the equivalent left-click seam itself
 * runs — no rule is re-implemented and no entry is offered disabled (illegal
 * actions are omitted):
 *
 * - **business / community-space / upgrade** — *Take to hand* when the move-to-
 *   hand seam would accept it: an action remains and
 *   {@link canAddToHand} has room. The card's listed cost is paid later (at
 *   placement / application), so affordability is deliberately **not** a gate
 *   here — adding one would be a new rule and would hide an action the left
 *   click still accepts.
 * - **Investment event** — *Take to hand* when {@link canPurchaseEvent}
 *   accepts it (hand room, an action left, and an Investment trigger).
 * - **staff** — *Hire* when an action remains and {@link canPurchaseStaff}
 *   accepts it (the renderer only routes a press to the hire seam while the
 *   action budget is live).
 * - **Incident event** — no actions: a details-only menu.
 *
 * An unresolvable target (empty or shifted slot) yields no actions.
 *
 * @param target The event-time market target.
 * @param state  Live game state.
 * @returns The ordered actions, or an empty list for a details-only menu.
 */
export function marketActions(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly MainStreetContextMenuAction[] {
  if (target.surface !== 'market') return [];
  const card = state.market?.cards?.[target.slotIndex];
  if (!card) return [];

  if (card.family === 'staff') {
    if (!hasActionLeft(state)) return [];
    return canPurchaseStaff(state, card.id).legal ? [hireAction(card.id)] : [];
  }

  if (!hasActionLeft(state)) return [];
  if (!canAddToHand(state).legal) return [];

  switch (card.family) {
    case 'business':
    case 'community-space':
    case 'upgrade':
      return [takeToHandAction(card.id)];
    case 'event':
      // `canPurchaseEvent` composes the hand-room and action gates plus the
      // Investment-trigger gate the click seam runs; an Incident event never
      // offers an action (details-only menu).
      return canPurchaseEvent(state, card.id).legal ? [takeToHandAction(card.id)] : [];
    default:
      return [];
  }
}

/**
 * Build the renderer-free menu content for a pressed card.
 *
 * Detail lines reuse the surface's tooltip composition; the action list is
 * supplied by the surface's own slice (the market row or the hand). Every
 * other surface stays a details-only menu until its action slice lands.
 */
export function buildCardContextMenu(
  target: ContextMenuTarget,
  state: MainStreetState,
): CardContextMenu {
  return {
    detailLines: tooltipDetailLines(target, state),
    actions: actionsForTarget(target, state),
  };
}

/**
 * Route a target to the action list of its own surface slice.
 *
 * One place maps a surface to its slice, so a new surface never silently
 * inherits another surface's actions (every unowned surface stays a
 * details-only menu).
 */
function actionsForTarget(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly MainStreetContextMenuAction[] {
  switch (target.surface) {
    case 'market':
      return marketActions(target, state);
    case 'hand':
      return handActions(target, state);
    case 'street':
      return streetActions(target, state);
    case 'applicant':
      return applicantActions(target, state);
    case 'staff-pile':
      return staffPileActions(target, state);
    case 'incident-deck':
      // Details only in every state: the deck offers zero actions (AC3/AC5).
      return [];
    default:
      return [];
  }
}

// ── Hand actions (MS-0MX5AGIOF0060C0G) ──────────────────────

/** Stable dispatch-id prefix of a hand placement action. */
export const HAND_PLACE_ACTION_PREFIX = 'hand-place';
/** Stable dispatch-id prefix of a hand upgrade-application action. */
export const HAND_APPLY_ACTION_PREFIX = 'hand-apply';
/** Stable dispatch-id prefix of a hand event-play action. */
export const HAND_PLAY_ACTION_PREFIX = 'hand-play';
/** Stable dispatch-id prefix of a hand discard action. */
export const HAND_DISCARD_ACTION_PREFIX = 'hand-discard';

/** The stable kind of a hand menu action. */
export type HandActionKind = 'place' | 'apply' | 'play' | 'discard';

/**
 * A hand menu entry with its typed dispatch data.
 *
 * `id` is the stable handle the engine hands back; `surface`, `kind`,
 * `handIndex`, `slotIndex` and `cardId` carry the same identity in typed form,
 * so dispatch never parses a label or re-derives which card or slot was
 * pressed. The **0-based** `handIndex`/`slotIndex` are the dispatch data; the
 * player-facing label is rendered 1-based (see {@link handSlotDisplayNumber}).
 */
export interface HandContextMenuAction extends ContextMenuAction {
  /** The surface this action belongs to. */
  readonly surface: 'hand';
  /** The action's typed kind, for dispatch without string parsing. */
  readonly kind: HandActionKind;
  /** The 0-based index of the hand card the action targets. */
  readonly handIndex: number;
  /** The 0-based target street slot (place/apply only). */
  readonly slotIndex?: number;
  /** The live card id the action targets (re-read when it is dispatched). */
  readonly cardId: string;
}

/**
 * The 1-based slot number a player sees for a 0-based slot index.
 *
 * The only place a slot index is turned into a visible number, so the label
 * builder and the id builder can never disagree about which slot is meant
 * (labels are 1-based, ids carry the 0-based index).
 */
function handSlotDisplayNumber(slotIndex: number): number {
  return slotIndex + 1;
}

/** Stable id of the hand placement action for a 0-based slot. */
export function handPlaceActionId(handIndex: number, slotIndex: number): string {
  return `${HAND_PLACE_ACTION_PREFIX}-${handIndex}-${slotIndex}`;
}

/** Stable id of the hand upgrade-application action for a 0-based slot. */
export function handApplyActionId(handIndex: number, slotIndex: number): string {
  return `${HAND_APPLY_ACTION_PREFIX}-${handIndex}-${slotIndex}`;
}

/** Stable id of the hand event-play action. */
export function handPlayActionId(handIndex: number): string {
  return `${HAND_PLAY_ACTION_PREFIX}-${handIndex}`;
}

/** Stable id of the hand discard action. */
export function handDiscardActionId(handIndex: number): string {
  return `${HAND_DISCARD_ACTION_PREFIX}-${handIndex}`;
}

function handPlaceAction(
  handIndex: number,
  slotIndex: number,
  cardId: string,
): HandContextMenuAction {
  return {
    id: handPlaceActionId(handIndex, slotIndex),
    // The label is 1-based while the id/index stay 0-based; both derive the
    // player-facing number from the same slot index through one helper.
    label: `Place at Slot ${handSlotDisplayNumber(slotIndex)}`,
    surface: 'hand',
    kind: 'place',
    handIndex,
    slotIndex,
    cardId,
  };
}

function handApplyAction(
  handIndex: number,
  slotIndex: number,
  cardId: string,
  businessName: string,
): HandContextMenuAction {
  return {
    id: handApplyActionId(handIndex, slotIndex),
    label: `Apply to ${businessName}`,
    surface: 'hand',
    kind: 'apply',
    handIndex,
    slotIndex,
    cardId,
  };
}

function handPlayAction(handIndex: number, cardId: string): HandContextMenuAction {
  return {
    id: handPlayActionId(handIndex),
    label: 'Play',
    surface: 'hand',
    kind: 'play',
    handIndex,
    cardId,
  };
}

function handDiscardAction(handIndex: number, cardId: string): HandContextMenuAction {
  return {
    id: handDiscardActionId(handIndex),
    label: 'Discard',
    surface: 'hand',
    kind: 'discard',
    handIndex,
    cardId,
  };
}

/**
 * The ordered actions a hand card offers, derived from live state.
 *
 * Every entry is gated by the predicate the equivalent click/drag seam itself
 * runs — no rule is re-implemented and no entry is offered disabled (illegal
 * actions are omitted):
 *
 * - **business / community-space** — one `Place at Slot N` per empty slot
 *   {@link canPlaceFromHand} accepts (occupied, out-of-grid and unaffordable
 *   slots are omitted); labels are 1-based, ids carry the 0-based index.
 * - **upgrade** — one `Apply to <business>` per street slot
 *   {@link canPlayUpgradeFromHand} accepts.
 * - **event (Investment)** — `Play` when {@link canPlayEvent} accepts it.
 * - **event (Incident)** — no `Play` (Incident events cannot be played from hand).
 * - **every hand card** — `Discard`, offered unconditionally because the
 *   discard path is action-free and its own phase/tutorial guard supplies the
 *   rejection feedback exactly as the gesture does. A card with no legal target
 *   therefore still has at least one entry, so the menu is never actions-empty.
 *
 * An unresolvable target (empty or shifted index) yields no actions.
 *
 * @param target The event-time hand target.
 * @param state  Live game state.
 * @returns The ordered actions, or an empty list when the card is gone.
 */
export function handActions(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly MainStreetContextMenuAction[] {
  if (target.surface !== 'hand') return [];
  const handIndex = target.index;
  const card = state.hand?.[handIndex];
  if (!card) return [];

  const actions: HandContextMenuAction[] = [];

  if (card.family === 'business' || card.family === 'community-space') {
    for (let slotIndex = 0; slotIndex < state.streetGrid.length; slotIndex += 1) {
      if (!canPlaceFromHand(state, handIndex, slotIndex).legal) continue;
      actions.push(handPlaceAction(handIndex, slotIndex, card.id));
    }
  } else if (card.family === 'upgrade') {
    for (let slotIndex = 0; slotIndex < state.streetGrid.length; slotIndex += 1) {
      if (!canPlayUpgradeFromHand(state, handIndex, slotIndex).legal) continue;
      const business = state.streetGrid[slotIndex];
      if (!business) continue;
      actions.push(
        handApplyAction(handIndex, slotIndex, card.id, business.displayName ?? business.name),
      );
    }
  } else if (card.family === 'event') {
    if (card.trigger === 'Investment' && canPlayEvent(state, handIndex).legal) {
      actions.push(handPlayAction(handIndex, card.id));
    }
  }

  // Discard is the action-free escape hatch: offered for every hand card, and
  // its own phase/tutorial guard supplies the same rejection feedback a
  // gesture would. It is appended last so the target-specific actions read
  // first (AC3/AC4).
  actions.push(handDiscardAction(handIndex, card.id));

  return actions;
}

// ── Street actions (MS-0MX5AGJ9L000K3TO) ────────────────────

/** Stable dispatch id of the street *Sell* action. */
export const STREET_SELL_ACTION_ID = 'street-sell';

/** Stable dispatch id of the street *Close* action. */
export const STREET_CLOSE_ACTION_ID = 'street-close';

/** The stable kind of a street menu action. */
export type StreetActionKind = 'sell' | 'close';

/**
 * A street menu entry with its typed dispatch data.
 *
 * `id` is the stable handle the engine hands back; `surface`, `kind`,
 * `slotIndex` and `cardId` carry the same identity in typed form, so dispatch
 * never parses a label or re-derives which street slot was pressed.
 */
export interface StreetContextMenuAction extends ContextMenuAction {
  /** The surface this action belongs to. */
  readonly surface: 'street';
  /** The action's typed kind, for dispatch without string parsing. */
  readonly kind: StreetActionKind;
  /** The 0-based street slot the action targets. */
  readonly slotIndex: number;
  /** The live card id the action targets (re-read when it is dispatched). */
  readonly cardId: string;
}

function streetSellAction(slotIndex: number, cardId: string): StreetContextMenuAction {
  return {
    id: STREET_SELL_ACTION_ID,
    label: 'Sell',
    surface: 'street',
    kind: 'sell',
    slotIndex,
    cardId,
  };
}

function streetCloseAction(slotIndex: number, cardId: string): StreetContextMenuAction {
  return {
    id: STREET_CLOSE_ACTION_ID,
    label: 'Close',
    surface: 'street',
    kind: 'close',
    slotIndex,
    cardId,
  };
}

/**
 * The ordered actions a placed street card offers, derived from live state.
 *
 * Every entry is gated by the predicate the equivalent Manage Card dialog
 * button runs — no rule is re-implemented and no entry is offered disabled:
 *
 * - **ownership** — {@link canActiveSeatActOnSlot} must accept the slot; an
 *   opponent-owned slot (competitive mode) offers nothing.
 * - **`Sell`** (free, keeps the card on the grid as an inert sold marker) —
 *   offered when {@link canSellBusiness} accepts the slot. A sale is free, so
 *   an empty purse or a zero refund never hides it: the refund is shown by the
 *   dialog and is not a gate.
 * - **`Close`** (costs 1 action, removes the card and frees the slot) —
 *   offered when {@link canCloseBusiness} accepts the slot, which includes the
 *   daily-action budget; with no actions left `Close` is omitted while `Sell`
 *   remains.
 *
 * A sold card, an empty/free slot, an opponent-owned slot or an unresolvable
 * index therefore yields an empty list — the details-only menu (AC3).
 *
 * @param target The event-time street target.
 * @param state  Live game state.
 * @returns The ordered actions, or an empty list for a details-only menu.
 */
export function streetActions(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly StreetContextMenuAction[] {
  if (target.surface !== 'street') return [];
  const slotIndex = target.slotIndex;
  const card = state.streetGrid?.[slotIndex];
  if (!card) return [];

  // Ownership first: a slot the acting seat may not act on is details-only,
  // exactly as parent criterion 11 requires for opponent-owned cards.
  if (!canActiveSeatActOnSlot(state, slotIndex).legal) return [];

  const actions: StreetContextMenuAction[] = [];
  if (canSellBusiness(state, slotIndex, false).legal) {
    actions.push(streetSellAction(slotIndex, card.id));
  }
  if (canCloseBusiness(state, slotIndex, false).legal) {
    actions.push(streetCloseAction(slotIndex, card.id));
  }
  return actions;
}

// ── Applicant actions (MS-0MX5AGJYC008UZ3B) ────────────────

/** Stable dispatch id of the applicant *Hire* action. */
export const APPLICANT_HIRE_ACTION_ID = 'applicant-hire';

/** Stable dispatch id of the applicant *Decline* action. */
export const APPLICANT_DECLINE_ACTION_ID = 'applicant-decline';

/** The stable kind of an applicant menu action. */
export type ApplicantActionKind = 'hire' | 'decline';

/**
 * A Staff Applicant menu entry with its typed dispatch data.
 *
 * `id` is the stable handle the engine hands back; `surface`, `kind` and
 * `cardId` carry the same identity in typed form, so dispatch never parses a
 * label or re-derives which applicant was pressed. There is deliberately **no
 * positional index**: the pending applicant is resolved from live state at
 * press time (the overlay paints at most one applicant).
 */
export interface ApplicantContextMenuAction extends ContextMenuAction {
  /** The surface this action belongs to. */
  readonly surface: 'applicant';
  /** The action's typed kind, for dispatch without string parsing. */
  readonly kind: ApplicantActionKind;
  /** The live applicant card id the action targets (re-read at dispatch time). */
  readonly cardId: string;
}

function applicantHireAction(cardId: string): ApplicantContextMenuAction {
  return {
    id: APPLICANT_HIRE_ACTION_ID,
    label: 'Hire',
    surface: 'applicant',
    kind: 'hire',
    cardId,
  };
}

function applicantDeclineAction(cardId: string): ApplicantContextMenuAction {
  return {
    id: APPLICANT_DECLINE_ACTION_ID,
    label: 'Decline',
    surface: 'applicant',
    kind: 'decline',
    cardId,
  };
}

/**
 * The ordered actions the Staff Applicant overlay card offers, derived from
 * live state.
 *
 * No pending applicant means the overlay is not rendered, so there is no
 * target to press and the model offers nothing (the menu cannot be opened
 * without one) — AC5.
 *
 * - **`Hire`** — offered only when {@link canHireStaffApplicant} accepts it,
 *   the predicate the overlay's **Hire** button path itself runs (a target
 *   business with a free employment slot). When the slot filled up since the
 *   applicant appeared the entry is **omitted**, never offered disabled.
 * - **`Decline`** — always offered while an applicant is pending, because
 *   declining is action-free and always legal.
 *
 * @param target The event-time applicant target.
 * @param state  Live game state.
 * @returns The ordered actions, or an empty list when no applicant is pending.
 */
export function applicantActions(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly ApplicantContextMenuAction[] {
  if (target.surface !== 'applicant') return [];
  const card = state.pendingApplicant?.card;
  if (!card) return [];

  const actions: ApplicantContextMenuAction[] = [];
  if (canHireStaffApplicant(state)) {
    actions.push(applicantHireAction(card.id));
  }
  actions.push(applicantDeclineAction(card.id));
  return actions;
}

// ── Staff Pile actions (MS-0MX5AGKLE0087H5E) ────────

/** Stable dispatch-id prefix of a Staff Pile relocation action. */
export const STAFF_PILE_MOVE_ACTION_PREFIX = 'pile-move';

/** Stable dispatch id of the Staff Pile lay-off action. */
export const STAFF_PILE_LAY_OFF_ACTION_ID = 'pile-lay-off';

/** Stable dispatch id of the Staff Pile *Open roster* action. */
export const STAFF_PILE_OPEN_ROSTER_ACTION_ID = 'pile-open-roster';

/** The stable kind of a Staff Pile menu action. */
export type StaffPileActionKind = 'move' | 'lay-off' | 'open-roster';

/**
 * A Staff Pile menu entry with its typed dispatch data.
 *
 * `id` is the stable handle the engine hands back; `surface`, `kind`,
 * `staffId` and (for a move) `slotIndex` carry the same identity in typed
 * form, so dispatch never parses a label or re-derives which member or
 * destination was pressed. The member is resolved from live state by
 * `staffId` at press **and** dispatch time, so a repaint that rebuilds the fan
 * can never make the menu act on a different member.
 */
export interface StaffPileContextMenuAction extends ContextMenuAction {
  /** The surface this action belongs to. */
  readonly surface: 'staff-pile';
  /** The action's typed kind, for dispatch without string parsing. */
  readonly kind: StaffPileActionKind;
  /** The live staff id the action targets (re-read when it is dispatched). */
  readonly staffId: string;
  /** The 0-based destination street slot (relocation only). */
  readonly slotIndex?: number;
}

/** Stable id of the relocation action for a 0-based destination slot. */
export function staffPileMoveActionId(slotIndex: number): string {
  return `${STAFF_PILE_MOVE_ACTION_PREFIX}-${slotIndex}`;
}

function staffPileMoveAction(
  staffId: string,
  slotIndex: number,
  businessName: string,
): StaffPileContextMenuAction {
  return {
    id: staffPileMoveActionId(slotIndex),
    label: `Move to ${businessName}`,
    surface: 'staff-pile',
    kind: 'move',
    staffId,
    slotIndex,
  };
}

function staffPileLayOffAction(staffId: string): StaffPileContextMenuAction {
  return {
    id: STAFF_PILE_LAY_OFF_ACTION_ID,
    label: 'Lay off',
    surface: 'staff-pile',
    kind: 'lay-off',
    staffId,
  };
}

function staffPileOpenRosterAction(staffId: string): StaffPileContextMenuAction {
  return {
    id: STAFF_PILE_OPEN_ROSTER_ACTION_ID,
    label: 'Open roster',
    surface: 'staff-pile',
    kind: 'open-roster',
    staffId,
  };
}

/**
 * The ordered actions one Staff Pile member offers, derived from live state.
 *
 * Every entry is gated by the predicate the equivalent roster/Manage-Card path
 * runs — no rule is re-implemented and no entry is offered disabled:
 *
 * - **`Move to <business name>`** — one per destination
 *   {@link canMoveStaffOnBusiness} accepts (business-type match, free
 *   employment slot and the competitive ownership gate all live in that shared
 *   predicate), and only while the daily action budget can pay the one-action
 *   relocation. Management-company staff are never employed at a business
 *   (engine rule MS-0MW3JXF6U00753LB, GDD D.4.2), so in normal play a pile
 *   member has **no** legal destination and no move entry is painted.
 * - **`Lay off`** — always offered for a resolved member; the quoted confirm
 *   step is the one every lay-off door uses, and `letGoStaffCommand` is
 *   action-free, so no further gate applies.
 * - **`Open roster`** — always offered; it is the same hand-off the pile's
 *   primary click uses.
 *
 * An unresolvable target (a member id that has left `state.staffCards`) or the
 * aggregate badge/band target (no `staffId`) yields no actions.
 *
 * @param target The event-time Staff Pile target.
 * @param state  Live game state.
 * @returns The ordered actions, or an empty list when the member is gone.
 */
export function staffPileActions(
  target: ContextMenuTarget,
  state: MainStreetState,
): readonly StaffPileContextMenuAction[] {
  if (target.surface !== 'staff-pile') return [];
  const staffId = target.staffId;
  if (!staffId) return [];
  const member = (state.staffCards ?? []).find(card => card.id === staffId);
  if (!member) return [];

  const actions: StaffPileContextMenuAction[] = [];
  // A relocation costs exactly one action point; with none left the action is
  // illegal, so it is omitted rather than offered disabled.
  if (hasActionLeft(state)) {
    for (let slotIndex = 0; slotIndex < state.streetGrid.length; slotIndex += 1) {
      const business = state.streetGrid[slotIndex];
      if (!business) continue;
      if (!canMoveStaffOnBusiness(state, member.id, slotIndex).legal) continue;
      actions.push(
        staffPileMoveAction(
          member.id,
          slotIndex,
          business.displayName ?? business.name,
        ),
      );
    }
  }

  actions.push(staffPileLayOffAction(member.id));
  actions.push(staffPileOpenRosterAction(member.id));
  return actions;
}

// ── Action dispatch ──────────────────────────────────────────

/** The turn-controller click seam a market menu action dispatches through. */
export type MarketCardClickSeam =
  | 'onBusinessCardClick'
  | 'onUpgradeCardClick'
  | 'onEventCardClick'
  | 'onStaffCardClick';

/** The turn-controller seam a hand menu action dispatches through. */
export type HandCardClickSeam =
  | 'onSlotClick'
  | 'applyHandUpgradeToSlot'
  | 'onPlayHeldEvent'
  | 'onDiscardHandCard';

/** The turn-controller seam a street menu action dispatches through. */
export type StreetCardActionSeam = 'sellStreetSlot' | 'closeStreetSlot';

/** The turn-controller seam a Staff Applicant menu action dispatches through. */
export type ApplicantCardActionSeam = 'onHireApplicant' | 'onDeclineApplicant';

/** The seam a Staff Pile menu action dispatches through. */
export type StaffPileCardActionSeam =
  | 'onMoveStaffDestinationClick'
  | 'showStaffLayOffConfirm'
  | 'openCompanyRoster';

/** Every seam a card context-menu action can dispatch through. */
export type CardContextMenuSeam =
  | MarketCardClickSeam
  | HandCardClickSeam
  | StreetCardActionSeam
  | ApplicantCardActionSeam
  | StaffPileCardActionSeam;

/**
 * The scene surface dispatch needs: live state, the four market click seams
 * the left-click path already uses, and the hand seams/placement state.
 */
export interface CardContextMenuDispatchHost {
  /** Live game state (re-read at dispatch time). */
  readonly state: MainStreetState;
  /** The market business / community-space left-click seam. */
  onBusinessCardClick(card: BusinessCard): void;
  /** The market upgrade left-click seam. */
  onUpgradeCardClick(card: UpgradeCard): void;
  /** The market event left-click seam. */
  onEventCardClick(card: EventCard): void;
  /** The market staff hire seam. */
  onStaffCardClick(card: StaffCard): void;

  // ── Hand seams (MS-0MX5AGIOF0060C0G) ───────────────────────
  /**
   * The armed hand-placement selection.
   *
   * Written when a `Place at Slot` action dispatches: the placement reuses the
   * click/drag source of truth, which reads this selection.
   */
  pendingHandIndex: number | null;
  /** Whether the armed card was moved to hand this turn (premium path). */
  pendingHandJustMoved: boolean;
  /** The scene's UI phase; a placement arms `'placing-from-hand'`. */
  uiPhase: string;
  /** The live id of the card moved to hand this turn, or null. */
  justMovedHandCardId?: string | null;
  /** The street-slot click seam (shared hand-placement source of truth). */
  onSlotClick(slotIndex: number): void;
  /** Applies a held upgrade to a street business. */
  applyHandUpgradeToSlot(handIndex: number, slotIndex: number): void;
  /** Plays a held Investment event. */
  onPlayHeldEvent(handIndex?: number): void;
  /** Discards a held card. */
  onDiscardHandCard(handIndex: number | null): void;

  // ── Street seams (MS-0MX5AGJ9L000K3TO) ─────────────────────
  /**
   * The shared free-sale seam the Manage Card dialog's `[ Sell ]` button and
   * the `street-sell` menu action both call.
   */
  sellStreetSlot(slotIndex: number): void;
  /**
   * The shared 1-action close seam the Manage Card dialog's `[ Close ]`
   * button and the `street-close` menu action both call.
   */
  closeStreetSlot(slotIndex: number): void;

  // ── Staff Applicant seams (MS-0MX5AGJYC008UZ3B) ────────────
  /**
   * The same action-free hire seam the overlay's **Hire** button calls.
   */
  onHireApplicant(): void;
  /**
   * The same action-free decline seam the overlay's **Decline** button calls.
   */
  onDeclineApplicant(): void;

  // ── Staff Pile seams (MS-0MX5AGKLE0087H5E) ────────────────
  /**
   * Arms a staff relocation exactly as the roster's **Move** button does
   * (`buildMoveStaffAffordance` validation + `uiPhase = 'moving-staff'`).
   */
  onMoveStaffClick(staffId: string): void;
  /** Commits the armed relocation to the chosen destination slot. */
  onMoveStaffDestinationClick(slotIndex: number): void;
  /**
   * Opens the shared quoted lay-off confirm step for one staff member; on
   * confirm it executes `letGoStaffCommand`, exactly like the roster row.
   */
  showStaffLayOffConfirm(staffId: string): void;
  /**
   * Opens the Company Roster through the same `renderer.onOpenCompanyRoster`
   * hand-off the pile's primary click uses.
   */
  openCompanyRoster(): void;
}

/** Whether `action` carries the typed market dispatch data this slice emits. */
export function isMarketContextMenuAction(
  action: ContextMenuAction,
): action is MarketContextMenuAction {
  const candidate = action as Partial<MarketContextMenuAction>;
  return candidate.surface === 'market'
    && typeof candidate.cardId === 'string'
    && (candidate.kind === 'take-to-hand' || candidate.kind === 'hire')
    && (candidate.id === MARKET_TAKE_TO_HAND_ACTION_ID || candidate.id === MARKET_HIRE_ACTION_ID);
}

/** Whether `action` carries the typed hand dispatch data this slice emits. */
export function isHandContextMenuAction(
  action: ContextMenuAction,
): action is HandContextMenuAction {
  const candidate = action as Partial<HandContextMenuAction>;
  return candidate.surface === 'hand'
    && typeof candidate.handIndex === 'number'
    && typeof candidate.cardId === 'string'
    && (candidate.kind === 'place'
      || candidate.kind === 'apply'
      || candidate.kind === 'play'
      || candidate.kind === 'discard');
}

/** Whether `action` carries the typed street dispatch data this slice emits. */
export function isStreetContextMenuAction(
  action: ContextMenuAction,
): action is StreetContextMenuAction {
  const candidate = action as Partial<StreetContextMenuAction>;
  if (candidate.surface !== 'street') return false;
  if (typeof candidate.slotIndex !== 'number') return false;
  if (typeof candidate.cardId !== 'string') return false;
  // The id and kind must agree: a forged "sell" id carrying a close kind (or
  // vice versa) is not a descriptor this slice emits.
  return (candidate.id === STREET_SELL_ACTION_ID && candidate.kind === 'sell')
    || (candidate.id === STREET_CLOSE_ACTION_ID && candidate.kind === 'close');
}

/** Whether `action` carries the typed applicant dispatch data this slice emits. */
export function isApplicantContextMenuAction(
  action: ContextMenuAction,
): action is ApplicantContextMenuAction {
  const candidate = action as Partial<ApplicantContextMenuAction>;
  if (candidate.surface !== 'applicant') return false;
  if (typeof candidate.cardId !== 'string') return false;
  // The id and kind must agree: a forged "hire" id carrying a decline kind
  // (or vice versa) is not a descriptor this slice emits.
  return (candidate.id === APPLICANT_HIRE_ACTION_ID && candidate.kind === 'hire')
    || (candidate.id === APPLICANT_DECLINE_ACTION_ID && candidate.kind === 'decline');
}

/** Whether `action` carries the typed Staff Pile dispatch data this slice emits. */
export function isStaffPileContextMenuAction(
  action: ContextMenuAction,
): action is StaffPileContextMenuAction {
  const candidate = action as Partial<StaffPileContextMenuAction>;
  if (candidate.surface !== 'staff-pile') return false;
  if (typeof candidate.staffId !== 'string') return false;
  switch (candidate.kind) {
    case 'move':
      return typeof candidate.slotIndex === 'number'
        && candidate.id === staffPileMoveActionId(candidate.slotIndex);
    case 'lay-off':
      return candidate.id === STAFF_PILE_LAY_OFF_ACTION_ID;
    case 'open-roster':
      return candidate.id === STAFF_PILE_OPEN_ROSTER_ACTION_ID;
    default:
      return false;
  }
}

/**
 * Translate a chosen market action into the existing turn-controller seam.
 *
 * The card is re-read from live state by its typed `cardId`, and the
 * event-time target must still resolve to that card, so a shifted or repainted
 * market can never dispatch against a different card than the player pressed.
 * A descriptor that does not belong to this target's menu (a foreign id, a
 * non-market surface, a card no longer at the target slot, or an id/family
 * mismatch) resolves to `null` — an explicit no-op, never a silent fallback to
 * a different seam.
 *
 * @param action The descriptor the engine handed back.
 * @param target The event-time target retained on the menu request.
 * @param host   The scene's live state and the four market click seams.
 * @returns The seam invoked, or `null` when the action is not dispatchable.
 */
export function dispatchContextMenuAction(
  action: ContextMenuAction,
  target: ContextMenuTarget,
  host: CardContextMenuDispatchHost,
): CardContextMenuSeam | null {
  if (isHandContextMenuAction(action)) {
    return dispatchHandContextMenuAction(action, target, host);
  }
  if (isStreetContextMenuAction(action)) {
    return dispatchStreetContextMenuAction(action, target, host);
  }
  if (isApplicantContextMenuAction(action)) {
    return dispatchApplicantContextMenuAction(action, target, host);
  }
  if (isStaffPileContextMenuAction(action)) {
    return dispatchStaffPileContextMenuAction(action, target, host);
  }
  if (!isMarketContextMenuAction(action)) return null;
  if (target.surface !== 'market') return null;

  const cards = host.state.market?.cards ?? [];
  if (cards[target.slotIndex]?.id !== action.cardId) return null;
  const card = cards.find(c => c.id === action.cardId);
  if (!card) return null;

  if (action.kind === 'hire') {
    if (card.family !== 'staff') return null;
    host.onStaffCardClick(card as StaffCard);
    return 'onStaffCardClick';
  }

  switch (card.family) {
    case 'business':
    case 'community-space':
      host.onBusinessCardClick(card as BusinessCard);
      return 'onBusinessCardClick';
    case 'upgrade':
      host.onUpgradeCardClick(card as UpgradeCard);
      return 'onUpgradeCardClick';
    case 'event':
      if ((card as EventCard).trigger !== 'Investment') return null;
      host.onEventCardClick(card as EventCard);
      return 'onEventCardClick';
    default:
      return null;
  }
}

/**
 * Translate a chosen hand action into the existing turn-controller seam.
 *
 * The card is re-read from live state by its typed `cardId` at the target
 * hand index, so a shifted hand can never act on a different card than the
 * player pressed. Dispatch reuses the post-drop / click sources of truth —
 * no command and no legality rule is duplicated:
 *
 * - `place` — arm `pendingHandIndex` / `pendingHandJustMoved` /
 *   `uiPhase = 'placing-from-hand'` then `onSlotClick(slotIndex)`, exactly as
 *   `onDragDropHandBusiness` does;
 * - `apply` — `applyHandUpgradeToSlot(handIndex, slotIndex)`;
 * - `play` — `onPlayHeldEvent(handIndex)`;
 * - `discard` — `onDiscardHandCard(handIndex)`.
 *
 * A foreign id, a non-hand target, an index mismatch, a card that has left the
 * hand, or an id/family mismatch resolves to `null` — an explicit no-op.
 *
 * @param action The descriptor the engine handed back.
 * @param target The event-time hand target retained on the menu request.
 * @param host   The scene's live state and hand seams.
 * @returns The seam invoked, or `null` when the action is not dispatchable.
 */
function dispatchHandContextMenuAction(
  action: HandContextMenuAction,
  target: ContextMenuTarget,
  host: CardContextMenuDispatchHost,
): HandCardClickSeam | null {
  if (target.surface !== 'hand') return null;
  if (target.index !== action.handIndex) return null;

  const card = host.state.hand?.[action.handIndex];
  if (!card || card.id !== action.cardId) return null;

  switch (action.kind) {
    case 'place': {
      if (card.family !== 'business' && card.family !== 'community-space') return null;
      if (action.slotIndex === undefined) return null;
      // Mirror onDragDropHandBusiness: arm the pending hand-placement state
      // exactly as a click on the card would, then delegate to the shared
      // slot-click source of truth (pre-flight, premium dialog, transfer and
      // undoable playBusinessFromHandCommand).
      host.pendingHandIndex = action.handIndex;
      host.pendingHandJustMoved = host.justMovedHandCardId != null
        && host.justMovedHandCardId === card.id;
      host.uiPhase = 'placing-from-hand';
      host.onSlotClick(action.slotIndex);
      return 'onSlotClick';
    }
    case 'apply': {
      if (card.family !== 'upgrade') return null;
      if (action.slotIndex === undefined) return null;
      host.applyHandUpgradeToSlot(action.handIndex, action.slotIndex);
      return 'applyHandUpgradeToSlot';
    }
    case 'play': {
      if (card.family !== 'event') return null;
      host.onPlayHeldEvent(action.handIndex);
      return 'onPlayHeldEvent';
    }
    case 'discard': {
      host.onDiscardHandCard(action.handIndex);
      return 'onDiscardHandCard';
    }
    default:
      return null;
  }
}

/**
 * Translate a chosen street action into the shared Manage Card dialog seam.
 *
 * The card is re-read from live state at the target slot, so a shifted or
 * repainted street can never close/sell a different card than the player
 * pressed. Dispatch calls the **same** `sellStreetSlot` / `closeStreetSlot`
 * the dialog's `[ Sell ]` / `[ Close ]` buttons call, so the state transition,
 * undo step, transcript entry, animation, flash confirmation, refresh and
 * rejection feedback are identical — no command and no legality rule is
 * duplicated. The seam itself re-guards legality, so a stale request shows
 * the same rejection feedback the dialog shows.
 *
 * A foreign id, a non-street target, a slot mismatch or a card that has left
 * the slot resolves to `null` — an explicit no-op.
 *
 * @param action The descriptor the engine handed back.
 * @param target The event-time street target retained on the menu request.
 * @param host   The scene's live state and street seams.
 * @returns The seam invoked, or `null` when the action is not dispatchable.
 */
function dispatchStreetContextMenuAction(
  action: StreetContextMenuAction,
  target: ContextMenuTarget,
  host: CardContextMenuDispatchHost,
): StreetCardActionSeam | null {
  if (target.surface !== 'street') return null;
  if (target.slotIndex !== action.slotIndex) return null;

  const card = host.state.streetGrid?.[action.slotIndex];
  if (!card || card.id !== action.cardId) return null;

  if (action.kind === 'sell') {
    host.sellStreetSlot(action.slotIndex);
    return 'sellStreetSlot';
  }
  host.closeStreetSlot(action.slotIndex);
  return 'closeStreetSlot';
}

/**
 * Translate a chosen Staff Applicant action into the overlay's button seam.
 *
 * The pending applicant is re-read from live state (there is no positional
 * index) and must still be the card the menu was built from, so a dismissed
 * or replaced applicant can never dispatch against a different card than the
 * player pressed. Dispatch calls the **same** `onHireApplicant` /
 * `onDeclineApplicant` methods the overlay's buttons call, so the walk-on /
 * walk-off animation, engine transition, undo step, transcript entry, slot
 * placement and rejection feedback are identical — no command and no legality
 * rule is duplicated. The seam itself re-guards legality, so a stale request
 * shows the same rejection feedback the button shows.
 *
 * A foreign id, a non-applicant target, a mismatched card id or no pending
 * applicant resolves to `null` — an explicit no-op.
 *
 * @param action The descriptor the engine handed back.
 * @param target The event-time applicant target retained on the request.
 * @param host   The scene's live state and applicant seams.
 * @returns The seam invoked, or `null` when the action is not dispatchable.
 */
function dispatchApplicantContextMenuAction(
  action: ApplicantContextMenuAction,
  target: ContextMenuTarget,
  host: CardContextMenuDispatchHost,
): ApplicantCardActionSeam | null {
  if (target.surface !== 'applicant') return null;

  const card = host.state.pendingApplicant?.card;
  if (!card || card.id !== action.cardId) return null;

  if (action.kind === 'hire') {
    host.onHireApplicant();
    return 'onHireApplicant';
  }
  host.onDeclineApplicant();
  return 'onDeclineApplicant';
}

/**
 * Translate a chosen Staff Pile action into the existing seam.
 *
 * The target must still resolve to the same member (by live `staffId`) and the
 * action's typed data must agree with it, so a repaint that rebuilt the fan can
 * never act on a different member than the face the player pressed. Dispatch
 * reuses the existing paths — no command and no legality rule is duplicated:
 *
 * - `move` — re-guards the destination with {@link canMoveStaffOnBusiness},
 *   arms the relocation with `onMoveStaffClick(staffId)` and commits it with
 *   `onMoveStaffDestinationClick(slotIndex)`, exactly as the roster's **Move**
 *   flow does, so exactly one action is charged once;
 * - `lay-off` — opens the shared quoted confirm step (which executes
 *   `letGoStaffCommand`), never skipping the confirmation the roster row shows;
 * - `open-roster` — calls the same `renderer.onOpenCompanyRoster` hand-off the
 *   pile's primary click uses.
 *
 * A foreign id, a mismatched member id/generation, a non-Staff-Pile target or a
 * destination that is no longer legal resolves to `null` — an explicit no-op.
 *
 * @param action The descriptor the engine handed back.
 * @param target The event-time Staff Pile target retained on the request.
 * @param host   The scene's live state and Staff Pile seams.
 * @returns The seam invoked, or `null` when the action is not dispatchable.
 */
function dispatchStaffPileContextMenuAction(
  action: StaffPileContextMenuAction,
  target: ContextMenuTarget,
  host: CardContextMenuDispatchHost,
): StaffPileCardActionSeam | null {
  if (target.surface !== 'staff-pile') return null;
  if (!target.staffId || target.staffId !== action.staffId) return null;

  const member = (host.state.staffCards ?? []).find(card => card.id === action.staffId);
  if (!member) return null;

  switch (action.kind) {
    case 'move': {
      if (action.slotIndex === undefined) return null;
      // Re-guard against live state so a street repaint that shifted the
      // destination cannot relocate the member somewhere it is no longer legal.
      if (!canMoveStaffOnBusiness(host.state, member.id, action.slotIndex).legal) return null;
      host.onMoveStaffClick(member.id);
      host.onMoveStaffDestinationClick(action.slotIndex);
      return 'onMoveStaffDestinationClick';
    }
    case 'lay-off':
      host.showStaffLayOffConfirm(member.id);
      return 'showStaffLayOffConfirm';
    case 'open-roster':
      host.openCompanyRoster();
      return 'openCompanyRoster';
    default:
      return null;
  }
}

// ── Scene wiring helpers ─────────────────────────────────────

/** Structural pointer shape accepted by the screen-point resolver. */
export interface CardMenuPointer extends ButtonAwarePointer {
  /** Phaser canvas X in game-resolution pixels. */
  readonly x?: number;
  /** Phaser canvas Y in game-resolution pixels. */
  readonly y?: number;
  /** The native DOM event (carries clientX/clientY for a real pointer). */
  readonly event?: unknown;
}

/** A canvas element (or a minimal stand-in) used to map canvas → client coords. */
export interface CardMenuCanvas {
  getBoundingClientRect?(): { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

/**
 * Minimal scene surface `showCardContextMenuAt` needs: the live state, the
 * shared controller and the canvas/scale used to map a pointer to client
 * coordinates when the pointer carries no DOM event.
 */
export interface ContextMenuHostScene {
  readonly state: MainStreetState;
  readonly contextMenuController?: {
    show(request: ContextMenuRequest<ContextMenuTarget>): void;
  } | null;
  readonly game?: { readonly canvas?: CardMenuCanvas | null } | null;
  readonly scale?: { readonly width: number; readonly height: number } | null;
  /**
   * The target most recently opened at the cursor.
   *
   * The engine retains its own copy on the request (and drops it on every
   * dismissal); this event-time mirror lets the scene's action handler hand
   * the same target to {@link dispatchContextMenuAction} without reading the
   * controller's private request.
   */
  lastContextMenuTarget?: ContextMenuTarget;
}

/**
 * Resolve the pointer's viewport (client) coordinates for the DOM overlay.
 *
 * Prefers the pointer's native DOM event (`clientX`/`clientY` — exactly the
 * cursor position, invariant under canvas scaling and scrolling); falls back
 * to mapping the Phaser canvas coordinates through the canvas bounding rect
 * so synthetic pointer objects (tests, constrained environments) still land
 * in the right place.
 */
export function resolvePointerScreenPoint(
  host: ContextMenuHostScene,
  pointer?: CardMenuPointer | null,
): { readonly x: number; readonly y: number } {
  const native = pointer?.event as { readonly clientX?: number; readonly clientY?: number } | null | undefined;
  if (native && typeof native.clientX === 'number' && typeof native.clientY === 'number') {
    return { x: native.clientX, y: native.clientY };
  }

  const canvas = host.game?.canvas;
  const getRect = canvas?.getBoundingClientRect;
  if (canvas && getRect) {
    const rect = getRect.call(canvas);
    const scaleX = rect.width > 0 && host.scale?.width ? rect.width / host.scale.width : 1;
    const scaleY = rect.height > 0 && host.scale?.height ? rect.height / host.scale.height : 1;
    const x = (pointer?.x ?? 0) * scaleX + rect.left;
    const y = (pointer?.y ?? 0) * scaleY + rect.top;
    return { x, y };
  }
  return { x: pointer?.x ?? 0, y: pointer?.y ?? 0 };
}

/**
 * Open the details-only context menu for a pressed card at the cursor.
 *
 * One call per surface hit area: resolves the live target, builds the content
 * from `buildCardContextMenu` and forwards `{ content, screenX, screenY,
 * target }` to the shared `ContextMenuSceneController.show` — which dismisses
 * the hover tooltip, paints the view at the cursor and keeps the target for
 * later dispatch. The controller's view clamps the menu into the viewport and
 * owns every dismissal path (Escape, outside click, blur, hidden, repaint).
 */
export function showCardContextMenuAt(
  host: ContextMenuHostScene,
  pointer?: CardMenuPointer | null,
  target?: ContextMenuTarget,
): void {
  const controller = host.contextMenuController;
  if (!controller || !target) return;
  const { x, y } = resolvePointerScreenPoint(host, pointer);
  const content: ContextMenuViewContent = buildCardContextMenu(target, host.state);
  // Mirror the event-time target for the scene's action handler; the
  // controller keeps its own copy on the request and drops it on dismissal.
  host.lastContextMenuTarget = target;
  controller.show({ content, screenX: x, screenY: y, target });
}
