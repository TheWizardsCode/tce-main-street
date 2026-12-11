/**
 * Unit tests for the out-of-actions dialog test helper
 * (MS-0MX3YLNK900234BE).
 *
 * Pins the three behaviours the browser tests rely on: the dialog is detected
 * by its own `[ Dismiss ]` affordance, dismissal drives that button rather
 * than tearing the overlay down by force, and a dialog that refuses to close
 * fails loudly instead of leaving the caller to time out later.
 *
 * @module tests/main-street/out-of-actions-helper
 */
import { describe, expect, it, vi } from 'vitest';

import {
  dismissOutOfActionsDialogIfOpen,
  findHudButton,
  isOutOfActionsDialogOpen,
  OUT_OF_ACTIONS_DISMISS_LABEL,
} from './helpers/out-of-actions';

/** Minimal stand-in for a Phaser text button. */
function button(text: string) {
  return { text, emit: vi.fn() };
}

/** Scene stub whose overlay clears when [ Dismiss ] is pressed. */
function sceneWithDialog(options: { closesOnDismiss?: boolean } = {}) {
  const { closesOnDismiss = true } = options;
  const dismiss = button(OUT_OF_ACTIONS_DISMISS_LABEL);
  const scene = {
    hudContainer: { list: [button('Some other label'), dismiss] as unknown[] },
    overlayObjects: [{}, {}] as unknown[],
    uiPhase: 'placing-from-hand',
  };
  dismiss.emit.mockImplementation((event: string) => {
    if (event !== 'pointerdown' || !closesOnDismiss) return;
    scene.overlayObjects = [];
    scene.hudContainer.list = [button('Some other label')];
  });
  return { scene, dismiss };
}

describe('findHudButton', () => {
  it('finds the button with the exact label', () => {
    const { scene, dismiss } = sceneWithDialog();

    expect(findHudButton(scene, OUT_OF_ACTIONS_DISMISS_LABEL)).toBe(dismiss);
    expect(findHudButton(scene, '[ Proceed ]')).toBeUndefined();
  });
});

describe('isOutOfActionsDialogOpen', () => {
  it('is true while the dismiss affordance is present', () => {
    const { scene } = sceneWithDialog();

    expect(isOutOfActionsDialogOpen(scene)).toBe(true);
  });

  it('is false once the dialog has closed', () => {
    expect(isOutOfActionsDialogOpen({ hudContainer: { list: [] } })).toBe(false);
  });
});

describe('dismissOutOfActionsDialogIfOpen', () => {
  it('drives the dialog own dismiss button and waits for the overlay to clear', async () => {
    const { scene, dismiss } = sceneWithDialog();

    await expect(dismissOutOfActionsDialogIfOpen(scene)).resolves.toBe(true);

    expect(dismiss.emit).toHaveBeenCalledWith('pointerdown');
    expect(scene.overlayObjects).toHaveLength(0);
    expect(isOutOfActionsDialogOpen(scene)).toBe(false);
  });

  it('is a no-op when no dialog is showing', async () => {
    const scene = { hudContainer: { list: [] }, overlayObjects: [] as unknown[] };

    await expect(dismissOutOfActionsDialogIfOpen(scene)).resolves.toBe(false);
  });

  it('fails loudly when the dialog does not close', async () => {
    const { scene } = sceneWithDialog({ closesOnDismiss: false });

    await expect(
      dismissOutOfActionsDialogIfOpen(scene, { timeoutMs: 60 }),
    ).rejects.toThrow(/did not close within 60ms/);
  });
});
