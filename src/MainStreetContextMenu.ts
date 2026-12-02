/**
 * Main Street: right-button isolation and canvas-scoped native-menu
 * suppression (MS-0MX5AGGUI0080HVB).
 *
 * ## Contract
 *
 * - **Primary button only.** Every card gesture is gated by
 *   {@link isPrimaryButton}: a secondary (right) press must never take a
 *   market card to hand, hire staff, open the street Manage Card dialog,
 *   place/apply a hand card, discard, drag, or open the Company Roster. The
 *   predicate is shared so "primary" can never drift between surfaces.
 * - **Canvas-scoped suppression.** {@link suppressCanvasContextMenu} adds a
 *   `contextmenu` listener to the game canvas only. A `contextmenu` event
 *   raised on `window`/`document` outside the canvas is left untouched, so
 *   the rest of the page keeps its normal browser menu.
 * - **Lifecycle.** {@link ContextMenuSceneController} owns the suppression for
 *   a scene: `attach()` is idempotent, `destroy()` releases it, and
 *   `dismiss()` closes any presented menu (the menu model lands in the
 *   following slice). The scene creates the controller next to its
 *   `tooltipManager`, attaches it to `game.canvas`, calls `dismiss()` from
 *   `refreshAll()`, and destroys it on scene shutdown — so a scene restart
 *   leaves neither a leaked DOM listener nor a leaked suppression.
 *
 * @module MainStreetContextMenu
 */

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

/** Handle returned by {@link suppressCanvasContextMenu}. */
export interface ContextMenuSuppressionHandle {
  /** Remove this reference; the DOM listener is removed with the last one. */
  release(): void;
  /** True while the canvas still carries the native-menu suppression. */
  readonly attached: boolean;
}

/** Per-canvas suppression state, keyed by the live canvas element. */
interface SuppressionEntry {
  readonly handler: (event: Event) => void;
  refs: number;
}

/**
 * Canvas-level suppression registry.
 *
 * Keyed by the element (not the scene) so a scene restart that reuses the
 * Phaser canvas re-attaches cleanly. Reference-counted so overlapping
 * attach() calls add exactly one DOM listener and the last release removes
 * it.
 */
const canvasSuppressions = new WeakMap<HTMLCanvasElement, SuppressionEntry>();

/**
 * Suppress the browser's native context menu on the game canvas only.
 *
 * A `contextmenu` event raised on the canvas is default-prevented; one raised
 * on `window`/`document` outside the canvas is untouched. Calling this twice
 * for the same canvas attaches the listener once (reference-counted); release
 * every handle to remove it.
 *
 * @param canvas - The Phaser game canvas (`game.canvas`). A null canvas is a
 *   safe no-op for headless/constrained environments.
 * @returns A handle that releases this reference.
 */
export function suppressCanvasContextMenu(
  canvas: HTMLCanvasElement | null | undefined,
): ContextMenuSuppressionHandle {
  if (!canvas) {
    return {
      release(): void { /* nothing attached */ },
      get attached(): boolean { return false; },
    };
  }

  let entry = canvasSuppressions.get(canvas);
  if (!entry) {
    const candidate: SuppressionEntry = {
      handler: (event: Event): void => {
        event.preventDefault();
      },
      refs: 0,
    };
    try {
      canvas.addEventListener('contextmenu', candidate.handler);
      canvasSuppressions.set(canvas, candidate);
      entry = candidate;
    } catch {
      // Constrained environment without a working DOM listener: fail open.
      return {
        release(): void { /* nothing attached */ },
        get attached(): boolean { return false; },
      };
    }
  }

  entry.refs += 1;
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      const current = canvasSuppressions.get(canvas);
      if (!current) return;
      current.refs -= 1;
      if (current.refs > 0) return;
      try {
        canvas.removeEventListener('contextmenu', current.handler);
      } catch {
        // Already detached by the host environment.
      }
      canvasSuppressions.delete(canvas);
    },
    get attached(): boolean {
      return canvasSuppressions.has(canvas);
    },
  };
}

/** True while the given canvas carries the native-menu suppression. */
export function isCanvasContextMenuSuppressed(
  canvas: HTMLCanvasElement | null | undefined,
): boolean {
  return !!canvas && canvasSuppressions.has(canvas);
}

/**
 * Per-scene owner of the canvas menu suppression (and, in the following
 * slice, the presented context menu).
 *
 * Created alongside `tooltipManager` in the scene lifecycle and destroyed on
 * scene shutdown. `attach()` is idempotent for the same canvas, so a repeated
 * create/resume path never stacks listeners.
 */
export class ContextMenuSceneController {
  private suppression: ContextMenuSuppressionHandle | null = null;
  private attachedCanvas: HTMLCanvasElement | null = null;

  /**
   * Attach (or re-attach) canvas-scoped native-menu suppression.
   *
   * @param canvas - The scene's `game.canvas`.
   */
  attach(canvas?: HTMLCanvasElement | null): void {
    const next = canvas ?? null;
    if (this.suppression && this.attachedCanvas === next) return;
    this.detachSuppression();
    this.attachedCanvas = next;
    this.suppression = suppressCanvasContextMenu(next);
  }

  /** True while the controller owns an attached suppression listener. */
  get isAttached(): boolean {
    return this.suppression?.attached ?? false;
  }

  /**
   * Close any presented menu.
   *
   * The menu model lands in the following slice; for this isolation slice the
   * hook exists so `refreshAll()` already owns dismissal and cannot later
   * regress into a stale menu across a board change.
   */
  dismiss(): void {
    /* No menu content yet — the following slice paints and clears it here. */
  }

  /** Release suppression and any presented menu (scene shutdown/restart). */
  destroy(): void {
    this.dismiss();
    this.detachSuppression();
  }

  private detachSuppression(): void {
    this.suppression?.release();
    this.suppression = null;
    this.attachedCanvas = null;
  }
}
