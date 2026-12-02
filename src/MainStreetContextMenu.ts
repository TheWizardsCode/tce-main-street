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
 *   Surfaced actions are appended by their own slices: this module currently
 *   grows the **market-row** actions ({@link marketActions}) — *Take to hand*
 *   and *Hire* — and {@link dispatchContextMenuAction} translates them back
 *   to the existing left-click turn-controller seams.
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
import { canPurchaseEvent, canPurchaseStaff } from './MainStreetMarketPurchase';
import { buildCardTooltipInfo } from './MainStreetFormatting';
import {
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
  /** The Staff Pile (one aggregate hit area today; per-member slices own the member model). */
  | { readonly surface: 'staff-pile'; readonly memberIndex: number }
  /** The face-down Incident deck — declared here, wired by the deck's own slice. */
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
 * Each surface routes to the **same composition source the hover uses**:
 * market/hand/applicant through `buildCardTooltipInfo`, the street through
 * `buildStreetBusinessTooltipInfo` and the pile through `buildStaffPileTooltip`
 * — so the menu can never disagree with the tooltip (MS-0MX5AGHG7002E19K AC2).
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
      const card = state.market?.cards?.[target.slotIndex];
      return card
        ? buildCardTooltipInfo(card, state.config, { includeEventDetail: true }, { state })
        : '';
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
      return buildStaffPileTooltip(state) ?? '';
    case 'incident-deck':
      // The deck has no interactive hit area and no tooltip today; its own
      // slice adds a neutral face-down summary (parent AC 12).
      return '';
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
 * Only market-row actions exist so far; later surface slices widen this union
 * without changing the renderer-free {@link CardContextMenu} contract.
 */
export type MainStreetContextMenuAction = MarketContextMenuAction;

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
 * supplied by the surface's own slice (currently the market row). Every other
 * surface stays a details-only menu until its action slice lands.
 */
export function buildCardContextMenu(
  target: ContextMenuTarget,
  state: MainStreetState,
): CardContextMenu {
  return {
    detailLines: tooltipDetailLines(target, state),
    actions: marketActions(target, state),
  };
}

// ── Action dispatch ──────────────────────────────────────────

/** The turn-controller click seam a market menu action dispatches through. */
export type MarketCardClickSeam =
  | 'onBusinessCardClick'
  | 'onUpgradeCardClick'
  | 'onEventCardClick'
  | 'onStaffCardClick';

/**
 * The scene surface dispatch needs: live state plus the four market click
 * seams the left-click path already uses.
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
): MarketCardClickSeam | null {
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
