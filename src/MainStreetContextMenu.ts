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
 * - **The menu model (this slice).** {@link ContextMenuTarget} is the
 *   event-time identity of the pressed card; {@link buildCardContextMenu}
 *   turns one target plus the live state into the engine's
 *   {@link ContextMenuViewContent} shape. This slice returns a **details-only**
 *   menu (`actions: []`) — the action slices append entries to the same shape.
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
 * shows, and the (ordered) actions the host offers. This slice always returns
 * an empty action list — the action slices append entries to this exact shape.
 */
export interface CardContextMenu {
  /** The logical detail lines, in reading order. */
  readonly detailLines: readonly string[];
  /** The offered actions, in reading order (empty = details-only menu). */
  readonly actions: readonly ContextMenuAction[];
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

/**
 * Build the renderer-free menu content for a pressed card.
 *
 * This slice returns a **details-only** menu — the tooltip lines and no
 * actions — on every surface. Action slices append entries to the returned
 * `actions` list (stable ids per surface/family), so later reviewers consume
 * one proven shape.
 */
export function buildCardContextMenu(
  target: ContextMenuTarget,
  state: MainStreetState,
): CardContextMenu {
  return {
    detailLines: tooltipDetailLines(target, state),
    actions: [],
  };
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
  controller.show({ content, screenX: x, screenY: y, target });
}
