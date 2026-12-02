/**
 * Main Street: shared street-slot action seams
 * (MS-0MX5AGJ9L000K3TO AC4).
 *
 * The Manage Card dialog's `[ Sell ]` / `[ Close ]` button bodies moved into
 * `sellStreetSlot()` / `closeStreetSlot()` in
 * `src/scenes/MainStreetTurnControllerPlaceSell.ts`. Both the dialog buttons
 * and the `street-sell` / `street-close` context-menu actions call these
 * seams, so this suite pins exactly what one call does — state transition,
 * undo step, transcript entry, feedback, refresh/undo-button update and the
 * demolition animation — and that an illegal call mutates nothing.
 *
 * The scene is a lightweight fake (no Phaser boot), mirroring the pattern in
 * `manage-card-dialog.test.ts`.
 *
 * @module tests/main-street/street-slot-actions
 */

import { describe, it, expect, vi } from 'vitest';

import {
  setupMainStreetGame,
  type MainStreetState,
} from '../../src/MainStreetState';
import { getBusinessTemplates, type BusinessCard } from '../../src/MainStreetCards';
import { computeSellRefund } from '../../src/MainStreetMarket';
import {
  closeStreetSlot,
  sellStreetSlot,
} from '../../src/scenes/MainStreetTurnControllerPlaceSell';

// ── Fixtures ────────────────────────────────────────────────

/** Deterministic business card from the shipped templates. */
function makeBusiness(id = 'slot-seam-biz'): BusinessCard {
  const tpl = getBusinessTemplates()[0];
  return {
    ...tpl,
    id,
    family: 'business',
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    appliedUpgrades: [],
  } as BusinessCard;
}

/** MarketPhase state with one street card, a live budget and a full purse. */
function makeState(slotIndex = 0, id = 'slot-seam-biz'): { state: MainStreetState; card: BusinessCard } {
  const state = setupMainStreetGame({ seed: 'street-slot-seams' });
  state.phase = 'MarketPhase';
  state.actionsRemaining = 3;
  state.resourceBank.coins = 5000;
  state.streetGrid[slotIndex] = makeBusiness(id);
  return { state, card: state.streetGrid[slotIndex] as BusinessCard };
}

/** Minimal scene surface the seams consume. */
function makeScene(state: MainStreetState) {
  const execute = vi.fn((cmd: { execute(): void }) => cmd.execute());
  const scene: any = {
    state,
    uiPhase: 'market',
    actionContainer: null,
    settingsPanel: { reducedMotion: true },
    undoManager: { execute, canUndo: () => true, canRedo: () => false },
    refreshAll: vi.fn(),
    refreshUndoRedoButtons: vi.fn(),
    msAnimator: {
      animateSell: vi.fn(() => Promise.resolve()),
      animateClose: vi.fn(() => Promise.resolve()),
    },
    maybeRunOutOfActionsTrigger: vi.fn(),
    showSellConfirmation: vi.fn(),
  };
  return { scene, execute };
}

/** The seam context the turn controller supplies (`MainStreetTurnControllerContext`). */
function tcCtx(scene: any): any {
  return { scene };
}

function lastLog(state: MainStreetState): string {
  const log = state.activityLog ?? [];
  return log[log.length - 1]?.text ?? '';
}

// ── Sell seam ───────────────────────────────────────────────

describe('sellStreetSlot seam (AC4)', () => {
  it('sells in place: sold marker, one undo step, transcript, feedback and animation', () => {
    const slotIndex = 2;
    const { state, card } = makeState(slotIndex, 'slot-seam-sell');
    const { scene, execute } = makeScene(state);
    const expectedRefund = computeSellRefund(state, card, slotIndex).totalRefund;

    const result = sellStreetSlot(tcCtx(scene), slotIndex);

    expect(result.ok).toBe(true);
    expect(state.soldSlots[slotIndex]).toBe(true);
    // Sell keeps the card on the grid as an inert sold marker.
    expect(state.streetGrid[slotIndex]).toBe(card);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(lastLog(state)).toBe(
      `Sold ${card.name} from slot ${slotIndex} for +${expectedRefund} coins`,
    );
    expect(scene.lastFeedback).toEqual({
      text: `Sold ${card.name} for +€${expectedRefund}`,
      kind: 'confirmation',
    });
    expect(scene.refreshAll).toHaveBeenCalledTimes(1);
    expect(scene.refreshUndoRedoButtons).toHaveBeenCalledWith(true, false);
    expect(scene.msAnimator.animateSell).toHaveBeenCalledTimes(1);
    expect(scene.msAnimator.animateSell).toHaveBeenCalledWith({
      slotIndex,
      refund: expectedRefund,
      cardId: card.id,
      family: 'business',
    });
  });

  it('refuses an already-sold card: no command, no animation, error feedback', () => {
    const slotIndex = 1;
    const { state } = makeState(slotIndex, 'slot-seam-sold');
    state.soldSlots[slotIndex] = true;
    const { scene, execute } = makeScene(state);
    const logBefore = (state.activityLog ?? []).length;

    const result = sellStreetSlot(tcCtx(scene), slotIndex);

    expect(result.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(state.streetGrid[slotIndex]).not.toBeNull();
    expect((state.activityLog ?? []).length).toBe(logBefore);
    expect(scene.lastFeedback?.kind).toBe('error');
    expect(scene.lastFeedback?.text).toContain('Cannot sell:');
    expect(scene.msAnimator.animateSell).not.toHaveBeenCalled();
  });

  it('refuses an empty slot with rejection feedback', () => {
    const { state } = makeState(0, 'slot-seam-empty');
    state.streetGrid[0] = null;
    const { scene, execute } = makeScene(state);

    const result = sellStreetSlot(tcCtx(scene), 0);

    expect(result.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(scene.lastFeedback?.text).toContain('Cannot sell:');
    expect(scene.msAnimator.animateSell).not.toHaveBeenCalled();
  });
});

// ── Close seam ──────────────────────────────────────────────

describe('closeStreetSlot seam (AC4)', () => {
  it('closes: card removed, one action consumed, one undo step, transcript, animation and out-of-actions hook', async () => {
    const slotIndex = 3;
    const { state, card } = makeState(slotIndex, 'slot-seam-close');
    const { scene, execute } = makeScene(state);
    const actionsBefore = state.actionsRemaining;

    const result = closeStreetSlot(tcCtx(scene), slotIndex);

    expect(result.ok).toBe(true);
    expect(state.streetGrid[slotIndex]).toBeNull();
    expect(state.actionsRemaining).toBe(actionsBefore - 1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(scene.lastFeedback).toEqual({
      text: `Closed ${card.name} (−1 action)`,
      kind: 'confirmation',
    });
    expect(scene.refreshAll).toHaveBeenCalledTimes(1);
    expect(scene.refreshUndoRedoButtons).toHaveBeenCalledWith(true, false);
    expect(scene.msAnimator.animateClose).toHaveBeenCalledTimes(1);
    expect(scene.msAnimator.animateClose).toHaveBeenCalledWith({
      slotIndex,
      cardId: card.id,
      family: 'business',
    });
    // The post-action hook fires only after the demolition resolves.
    expect(scene.maybeRunOutOfActionsTrigger).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(scene.maybeRunOutOfActionsTrigger).toHaveBeenCalledTimes(1);
  });

  it('refuses with no actions left: no mutation, no undo step, no animation', () => {
    const slotIndex = 0;
    const { state } = makeState(slotIndex, 'slot-seam-no-actions');
    state.actionsRemaining = 0;
    const { scene, execute } = makeScene(state);

    const result = closeStreetSlot(tcCtx(scene), slotIndex);

    expect(result.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(state.streetGrid[slotIndex]).not.toBeNull();
    expect(state.actionsRemaining).toBe(0);
    expect(scene.lastFeedback?.kind).toBe('error');
    expect(scene.lastFeedback?.text).toContain('Cannot close:');
    expect(scene.msAnimator.animateClose).not.toHaveBeenCalled();
    expect(scene.maybeRunOutOfActionsTrigger).not.toHaveBeenCalled();
  });
});
