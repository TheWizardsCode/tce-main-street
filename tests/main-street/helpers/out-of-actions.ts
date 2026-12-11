/**
 * Out-of-actions dialog helpers for Main Street browser tests
 * (MS-0MX3YLNK900234BE).
 *
 * ## Why this exists
 *
 * When an action resolves with zero actions remaining, the post-action trigger
 * opens the "No Actions Left" dialog. That dialog is an **overlay**, and the
 * scene deliberately gives an open overlay priority over global keys and street
 * input: the `Escape` cancel handle returns early while
 * `overlayObjects.length > 0`, and the backdrop sits above the street so a
 * synthetic pointer click never reaches a slot.
 *
 * Tests that spend the last action and then expect the placement/Escape path to
 * work therefore have to leave the dialog the way a player does. The dialog
 * offers `[ End Turn ]` and `[ Dismiss ]`; `[ Dismiss ]` returns to the market
 * phase **without** ending the turn, which is what these tests want (they still
 * assert on the unspent/zero action budget).
 *
 * Destroying the overlay objects directly (as the tutorial e2e helper does for
 * teardown) would bypass the dialog's own state transitions, so this helper
 * drives the real `[ Dismiss ]` affordance instead.
 *
 * @module tests/main-street/helpers/out-of-actions
 */

/** Minimal scene surface these helpers need. */
interface OverlayHost {
  hudContainer?: { list: unknown[] };
  overlayObjects?: unknown[];
  uiPhase?: string;
}

/** Text label of the out-of-actions dialog's non-terminal dismissal button. */
export const OUT_OF_ACTIONS_DISMISS_LABEL = '[ Dismiss ]';

/**
 * Find a text button by its exact label inside the scene's HUD container.
 *
 * @param scene - Scene whose HUD container to search.
 * @param label - Exact button label, e.g. `'[ Dismiss ]'`.
 * @returns The button text object, or `undefined` when absent.
 */
export function findHudButton(
  scene: OverlayHost,
  label: string,
): { text: string; emit: (event: string) => void } | undefined {
  const list = scene.hudContainer?.list ?? [];
  return list.find(
    (child) =>
      typeof child === 'object' &&
      child !== null &&
      (child as { text?: unknown }).text === label &&
      typeof (child as { emit?: unknown }).emit === 'function',
  ) as { text: string; emit: (event: string) => void } | undefined;
}

/** Whether the out-of-actions dialog is currently showing. */
export function isOutOfActionsDialogOpen(scene: OverlayHost): boolean {
  return findHudButton(scene, OUT_OF_ACTIONS_DISMISS_LABEL) !== undefined;
}

/**
 * Dismiss the out-of-actions dialog if it is open, via its own `[ Dismiss ]`
 * button, and wait until the overlay has been torn down.
 *
 * A no-op when the dialog is not showing, so callers can invoke it
 * unconditionally after spending an action.
 *
 * @param scene - The scene to inspect.
 * @param options - `timeoutMs` for the overlay teardown wait (default 5 000).
 * @returns `true` when a dialog was dismissed.
 * @throws {Error} When `[ Dismiss ]` is clicked but the overlay does not clear.
 */
export async function dismissOutOfActionsDialogIfOpen(
  scene: OverlayHost,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const button = findHudButton(scene, OUT_OF_ACTIONS_DISMISS_LABEL);
  if (!button) return false;

  button.emit('pointerdown');

  const timeoutMs = options.timeoutMs ?? 5_000;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const overlays = Array.isArray(scene.overlayObjects) ? scene.overlayObjects.length : 0;
    if (overlays === 0 && !isOutOfActionsDialogOpen(scene)) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 16));
  }

  throw new Error(
    `Out-of-actions dialog did not close within ${timeoutMs}ms after [ Dismiss ]`,
  );
}
