/**
 * Main Street: Placement and Sale
 *
 * Slot clicks, sell, hand-upgrade application, and pending-targeting state.
 *
 * @module
 */

import { playIllegalFeedback } from './MainStreetTurnControllerUtils';
import { flashError, flashConfirmation } from './MainStreetFeedback';
import { canPlaceFromHand } from '../MainStreetEngineCommands';

import { computeSynergyPairs } from '../MainStreetAdjacency';
import type { UpgradeCard } from '../MainStreetCards';
import {
  buyBusinessCommand,
  closeBusinessCommand,
  playBusinessFromHandCommand,
  playUpgradeFromHandCommand,
  sellBusinessCommand,
} from '../MainStreetCommands';
import { addLog } from '../MainStreetState';
import {
  canCloseBusiness,
  canPlayUpgradeFromHand,
  canSellBusiness,
  computeSellRefund,
} from '../MainStreetMarket';
import { COMMON_SFX_KEYS, safePlaySound } from '@core-engine/SoundManager';
import { canActiveSeatActOnSlot } from '../MainStreetAdjacencyOwner';
import { computeBusinessPurchasePremium } from '../MainStreetStaffBuffs';
import { isEligibleUpgradeTarget } from '../MainStreetMarketUtils';
import { recordMainStreetEvent } from '../MainStreetTranscript';
import { getCurrentStep, isSynergyAdjacentPlacement, resolveTutorialCardParams } from '../TutorialFlow';
import type { TutorialActionType } from '../TutorialFlow';
import type { MainStreetTurnControllerContext } from './MainStreetTurnControllerContext';

export function onSlotClick(tcCtx: MainStreetTurnControllerContext, slotIndex: number): void {

    const s = tcCtx.scene;
    if (s.uiPhase !== 'placing-from-hand' && s.uiPhase !== 'placing-business') return;

    // Upgrade targeting (CG-0MT3IYSRL001VVUP): when the pending hand card is
    // an upgrade, the street click chooses WHICH business to upgrade — a
    // different gating action (`apply-upgrade`) and eligibility model from
    // placing a business on an empty slot.
    const pendingTargetCard = s.pendingHandIndex !== null
      ? (s.state.hand ?? [])[s.pendingHandIndex]
      : undefined;
    if (pendingTargetCard && pendingTargetCard.family === 'upgrade') {
      const checkU = (s.msLifecycleManager as any).isTutorialActionAllowed?.('apply-upgrade' as TutorialActionType);
      if (checkU && !checkU.allowed) {
        flashError(s, checkU.reason ?? 'Complete the highlighted step first.');
        const handSpriteU = s.msRenderer?.handView?.getSpriteAt?.(s.pendingHandIndex ?? -1) as any;
        playIllegalFeedback(handSpriteU ?? s.actionContainer, s);
        return;
      }
      tcCtx.applyHandUpgradeToSlot(s.pendingHandIndex as number, slotIndex);
      return;
    }

    // Tutorial gating: only allow place-business if it's the required action or tutorial is inactive
    const check = (s.msLifecycleManager as any).isTutorialActionAllowed?.('place-business' as TutorialActionType);
    if (check && !check.allowed) {
      flashError(s, check.reason ?? 'Complete the highlighted step first.');
      const handSpriteGating = s.msRenderer?.handView?.getSpriteAt?.(s.pendingHandIndex ?? -1) as any;
      playIllegalFeedback(handSpriteGating ?? s.actionContainer, s);
      return;
    }

    // Ensure stale hover tooltip is cleared when a card is placed.
    s.tooltipManager?.hide();

    // Tutorial: synergy adjacency for composite buy-and-place steps (T13 —
    // the Library must be built next to the Bookshop). A non-adjacent click
    // placement is rejected with a data-driven instruction message and the
    // phase stays 'placing-from-hand' so the player can retry.
    const tutController = (s as any).tutorialController as any;
    const step = tutController?.isActive && tutController.currentStepIndex >= 0
      ? getCurrentStep(tutController)
      : null;
    if (step && !isSynergyAdjacentPlacement(step, s.state.streetGrid, slotIndex)) {
      const params = resolveTutorialCardParams(step);
      const cardName = params?.cardName ?? 'this card';
      const synergyName = params?.synergyCardName ?? 'the partner card';
      flashError(s, `Place ${cardName} next to ${synergyName} for a Culture bonus.`);
      const handSpriteSynergy = s.msRenderer?.handView?.getSpriteAt?.(s.pendingHandIndex ?? -1) as any;
      playIllegalFeedback(handSpriteSynergy ?? s.actionContainer, s);
      return;
    }

    // ── New flow: place from hand ──────────────────────────────
    if (s.pendingHandIndex !== null) {
      const handIndex = s.pendingHandIndex;
      const handCard = (s.state.hand ?? [])[handIndex];
      if (!handCard) {
        s.pendingHandIndex = null;
        s.pendingHandJustMoved = false;
        s.uiPhase = 'market';
        flashError(s, 'Card no longer in hand.');
        return;
      }

      // Pre-flight legality check (MS-0MUUDWIXG009IB0W): validate the move
      // BEFORE any state mutation or animation. This prevents the player
      // from wasting an action on a move that cannot complete. On failure
      // the selection is retained so the player can try a different slot.
      const premiumApplies = s.pendingHandJustMoved && s.state.actionsRemaining <= 0;
      const premiumCost = premiumApplies
        ? computeBusinessPurchasePremium(s.state, handCard.cost)
        : undefined;
      const legality = canPlaceFromHand(s.state, handIndex, slotIndex, premiumCost);
      if (!legality.legal) {
        const handSprite = s.msRenderer?.handView?.getSpriteAt?.(handIndex);
        playIllegalFeedback(handSprite ?? s.actionContainer, s);
        flashError(s, legality.reason ?? 'Move not available.');
        // Return to market phase so the next click can retry or cancel
        // (the hand card selection highlight is preserved for a quick retry).
        s.uiPhase = 'market';
        s.refreshAll();
        return;
      }

      const cardId = handCard.id;
      const cardName = handCard.name;

      // Capture the hand card's resting position (excludes selection-raise)
      const handPos = s.msRenderer?.handView?.getBasePosition(handIndex);
      const source = handPos
        ? { x: handPos.x, y: handPos.y }
        : { x: s.layout.handX + s.layout.handCardW / 2, y: s.layout.handY + s.layout.handCardH / 2 };

      s.pendingHandIndex = null;
      s.hiddenTransferSourceCardIds.add(cardId);
      s.uiPhase = 'animating';
      s.refreshAll();

      const afterTransfer = (): void => {
        // Capture synergy pairs before the placement mutates the grid so only
        // NEWLY formed pairs animate.
        const beforePairs = computeSynergyPairs(s.state.streetGrid, s.state.soldSlots ?? [], tcCtx.streetPairDims());

        // Shared post-place cleanup (success, failure, or dialog cancel).
        const finish = (): void => {
          s.hiddenTransferSourceCardIds.delete(cardId);
          s.uiPhase = 'market';
          s.refreshAll();
          s.refreshStreetGrid();
          s.refreshActionButtons();
          // Synergy-formation animation for any new pairs (non-blocking).
          tcCtx.animateNewSynergyPairs(beforePairs);
          // Tutorial: mark place-business step complete if active
          try {
            (s.msLifecycleManager as any).onTutorialActionComplete?.('place-business' as TutorialActionType);
          } catch (_) { /* ignore */ }

          // Post-action out-of-actions hook (MS-0MW3O2NBM001CLKW): the
          // placement transfer animation and audio have completed (runs on
          // success, failure and premium-dialog cancel alike — the trigger's
          // own guards decide).
          tcCtx.scene.maybeRunOutOfActionsTrigger?.();
        };

        const doPlace = (): void => {
          try {
            // Composite-premium command (CG-0MT24X0SX007RLHN): when
            // `premiumCost` is supplied the +50% premium replaces the action
            // (no action consumed); the held-card / GM-listed path (undefined)
            // consumes the action at listed cost. Executed through the undo
            // manager so the coin deduction is fully undoable/redoable.
            const cmd = playBusinessFromHandCommand(s.state, handIndex, slotIndex, premiumCost);
            s.undoManager.execute(cmd);
            s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
            // The just-moved card has now been placed; clear the tracker so a
            // later selection of any other hand card costs an action again.
            // (Cleared only on success — on failure the card stays in hand and
            // a retry must still place it free, CG-0MSXIQIPJ000NDTL.)
            if (s.justMovedHandCardId === cardId) {
              s.justMovedHandCardId = null;
            }
            try { recordMainStreetEvent({ type: 'action', turn: s.state.turn, action: { type: 'play-business-from-hand', handIndex, slotIndex }, description: premiumApplies ? `Placed from hand to slot ${slotIndex} (50% premium, no action left)` : `Placed from hand to slot ${slotIndex}` }); } catch (_) {}
            try { s.gameEvents?.emit('card:placed', { handIndex, slotIndex }); } catch (_) {}
            flashConfirmation(s, premiumApplies
              ? `Placed "${cardName}" on slot ${slotIndex} (50% premium)`
              : `Placed "${cardName}" on slot ${slotIndex}`);
          } catch (e) {
            const msg = (e as Error).message;
            console.error('[MS] playBusinessFromHandCommand failed', e);
            const handSprite = s.msRenderer?.handView?.getSpriteAt?.(handIndex) as any;
            playIllegalFeedback(handSprite ?? s.actionContainer, s);
            flashError(s, `Error: ${msg}`);
          }
          finish();
        };

        if (premiumApplies) {
          // Affordability pre-gate (CG-0MT24X0SX007RLHN): reject the premium
          // placement with illegal feedback BEFORE the explainer dialog when
          // the player cannot afford the premium price (dialog does not fire).
          const handSprite = s.msRenderer?.handView?.getSpriteAt?.(handIndex);
          if (s.state.resourceBank.coins < premiumCost!) {
            playIllegalFeedback(handSprite, s);
            flashError(s, `Error: Not enough coins to place ${cardName} at the premium price. Need ${premiumCost}, have ${s.state.resourceBank.coins}.`);
            finish();
            return;
          }
          // Explain dialog before confirming the premium placement
          // (CG-0MT24X0SX007RLHN): proceed → place at premium; cancel →
          // placement aborts and the card returns to hand (no cost, no
          // action consumed).
          s.showBuyAndPlacePremiumDialog(cardName, doPlace, () => {
            flashConfirmation(s, `"${cardName}" stays in hand — placement cancelled.`);
            finish();
          });
          return;
        }
        doPlace();
      };

      void s.animateTransferFromMarket({
        cardId,
        family: 'business',
        row: 'market',
        slotIndex: handIndex,
        source,
        destination: s.getStreetSlotCenter(slotIndex),
      }).then(afterTransfer);
      return;
    }

    // ── Legacy flow: direct buy to grid (pendingBusinessCard) ──
    // This path is kept for backward compatibility but should not be
    // triggered in normal gameplay since all purchases go through hand.
    if (!s.pendingBusinessCard) {
      const tutController = (s as any).tutorialController as any;
      if (tutController?.isActive) {
        const msg = 'You must first buy a business card. Click on a business card in the market.';
        flashError(s, msg);
        playIllegalFeedback(s.actionContainer, s);
      }
      return;
    }

    const sourceIndex = s.pendingBusinessSourceIndex;
    const pendingCardId = s.pendingBusinessCard.id;
    const pendingCardName = s.pendingBusinessCard.name;

    s.pendingBusinessCard = null;
    s.pendingBusinessSourceIndex = null;
    s.clearMarketSelection();
    s.uiPhase = 'animating';
    s.hiddenTransferSourceCardIds.add(pendingCardId);
    s.refreshAll();

    const afterTransfer = (): void => {
      // Capture synergy pairs before the placement mutates the grid so only
      // NEWLY formed pairs animate.
      const beforePairs = computeSynergyPairs(s.state.streetGrid, s.state.soldSlots ?? [], tcCtx.streetPairDims());
      try {
        const cmd = buyBusinessCommand(s.state, pendingCardId, slotIndex);
        s.undoManager.execute(cmd);
        s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
        try { recordMainStreetEvent({ type: 'action', turn: s.state.turn, action: { type: 'buy-business', cardId: pendingCardId, slotIndex }, description: cmd.description }); } catch (_) {}
        try { s.gameEvents?.emit('card:placed', { cardId: pendingCardId, slotIndex }); } catch (_) {}
        flashConfirmation(s, `Placed "${pendingCardName}" on slot ${slotIndex}`);
      } catch (e) {
        console.error('[MS] BuyBusiness failed', e);
        flashError(s, `Error: ${(e as Error).message}`);
      }

      s.hiddenTransferSourceCardIds.delete(pendingCardId);
      s.uiPhase = 'market';
      s.refreshAll();
      // Synergy-formation animation for any new pairs (non-blocking).
      tcCtx.animateNewSynergyPairs(beforePairs);
      (s.msLifecycleManager as any).onTutorialActionComplete?.('place-business' as TutorialActionType);

      // Post-action out-of-actions hook (MS-0MW3O2NBM001CLKW): legacy direct
      // buy-to-grid completion (kept for backward compatibility).
      tcCtx.scene.maybeRunOutOfActionsTrigger?.();
    };

    if (typeof sourceIndex === 'number' && sourceIndex >= 0) {
      void s.animateTransferFromMarket({
        cardId: pendingCardId,
        family: 'business',
        row: 'market',
        slotIndex: sourceIndex,
        destination: s.getStreetSlotCenter(slotIndex),
      }).then(afterTransfer);
    } else {
      afterTransfer();
    }
  
}

export function onSellCard(tcCtx: MainStreetTurnControllerContext, slotIndex: number): void {

    const s = tcCtx.scene;
    if (s.uiPhase !== 'market') return;

    const card = s.state.streetGrid[slotIndex];
    if (!card) return;

    // Check if already sold
    const soldSlots: boolean[] = s.state.soldSlots ?? [];
    if (soldSlots[slotIndex]) return;

    // Ownership guard (MS-0MUVPGA3A001TGGT): in competitive mode the human
    // seat may only manage street slots it owns. Block the Manage-Card dialog
    // for an opponent-owned slot and show the ownership-specific illegal-move
    // message instead (no Sell / Close command is wired up).
    const ownership = canActiveSeatActOnSlot(s.state, slotIndex);
    if (!ownership.legal) {
      flashError(s, ownership.reason ?? 'You do not own that business.');
      playIllegalFeedback(s.actionContainer, s);
      return;
    }

    // Check legality
    const legality = canSellBusiness(s.state, slotIndex, false);
    if (!legality.legal) {
      flashError(s, `Cannot sell: ${legality.reason ?? 'unknown'}`);
      playIllegalFeedback(s.actionContainer, s);
      return;
    }

    // Calculate refund for display using the new formula (CG-0MT5XO7DI0066QCT)
    const breakdown = computeSellRefund(s.state, card, slotIndex);
    const refund = breakdown.totalRefund;

    // Build card info for the Manage Card dialog. Kept compact (6 lines) so
    // the refund highlight, the Close cost line, and the three buttons below
    // it never overlap the info block.
    const isCommunitySpace = card.family === 'community-space';
    const cardLabel = isCommunitySpace ? 'Community Space' : 'Business';
    const info = `${cardLabel}: ${card.name}\n` +
      `Purchase €${card.cost} · Upgrades €${(card as any).totalUpgradeCost ?? 0}\n` +
      `Synergy: +€${breakdown.synergyIncomeComponent} income, +€${breakdown.synergyRepComponent} rep\n\n` +
      `Sell: free, card stays on the grid (inert).`;

    // Show the Manage Card dialog (Sell / Close / Cancel) via overlay
    s.showSellConfirmation(slotIndex, card.name, refund, info);
  
}

/**
 * Outcome of a shared street-slot action seam.
 *
 * `ok` is `true` only when the state transition committed; an illegal call
 * reports `false` plus the rejection reason (the same reason the toast
 * carries), so a caller can react without re-running the legality check.
 */
export interface StreetSlotActionResult {
  /** True when the transition committed. */
  readonly ok: boolean;
  /** The rejection reason, when `ok` is false. */
  readonly reason?: string;
}

/**
 * Sell the card at a street slot — the one seam both the Manage Card dialog's
 * `[ Sell ]` button and the `street-sell` context-menu action call
 * (MS-0MX5AGJ9L000K3TO AC4).
 *
 * A sale is **free** and keeps the card on the grid as an inert sold marker
 * (only the neighbours' cached values change). The seam owns the whole
 * sequence so the two entry points can never drift:
 *
 * 1. defensive legality guard ({@link canSellBusiness}) with the same
 *    illegal-move sound and `Cannot sell: …` feedback the dialog shows;
 * 2. the undoable `sellBusinessCommand` through the undo manager;
 * 3. the activity-log entry (`Sold … for +N coins`) and the
 *    `Sold … for +€N` flash confirmation;
 * 4. the board refresh and undo/redo button state update;
 * 5. the sell-demolition + refund coin-fly animation, only when the sale
 *    committed.
 *
 * Overlay dismissal stays with the caller: the dialog dismisses itself, the
 * menu is closed by the shared engine.
 *
 * @param tcCtx     Turn-controller context (carries the scene).
 * @param slotIndex Street slot to sell.
 * @returns `{ ok: true }` when the sale committed, otherwise the reason.
 */
export function sellStreetSlot(
  tcCtx: MainStreetTurnControllerContext,
  slotIndex: number,
): StreetSlotActionResult {

    const s = tcCtx.scene;
    const card = s.state.streetGrid?.[slotIndex];
    const cardName = card?.name ?? '';
    // Compute the refund BEFORE the sale mutates `soldSlots` — the formula
    // reads the slot's live sold state.
    const refund = card ? computeSellRefund(s.state, card, slotIndex).totalRefund : 0;

    // Defensive ownership/legality guard (MS-0MUVPGA3A001TGGT): the dialog
    // is only opened for an owned, sellable slot, and the menu only offers
    // Sell when the same predicate accepts it, but guard the seam too so a
    // stale overlay or menu can never sell an opponent's business.
    const sellLegality = canSellBusiness(s.state, slotIndex, false);
    if (!sellLegality.legal) {
      const reason = sellLegality.reason ?? 'unknown';
      safePlaySound(s, COMMON_SFX_KEYS.ILLEGAL_MOVE);
      flashError(s, `Cannot sell: ${reason}`);
      return { ok: false, reason };
    }

    // Execute the sell
    let sold = false;
    try {
      const cmd = sellBusinessCommand(s.state, slotIndex);
      // Execute via undo manager if available, otherwise direct
      if (s.undoManager) {
        s.undoManager.execute(cmd);
      } else {
        cmd.execute();
      }
      addLog(s.state, `Sold ${cardName} from slot ${slotIndex} for +${refund} coins`, 'gain');
      flashConfirmation(s, `Sold ${cardName} for +€${refund}`);
      sold = true;
    } catch (e) {
      console.error('[Sell] Failed:', e);
      flashError(s, `Error selling: ${(e as Error).message}`);
    }

    s.refreshAll();
    // A successful sale added a command to the undo stack — refresh the HUD
    // buttons so Undo becomes clickable (CG-0MT5Y4DL8000AKKZ).
    if (s.undoManager) {
      s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
    }
    // Sell demolition + refund coin fly when the sale succeeded
    // (presentation-only; the dimmed SOLD state renders synchronously above
    // and the animator's snapshot reveals it after the demolition).
    if (sold) {
      const soldCard = s.state.streetGrid[slotIndex];
      try {
        void s.msAnimator.animateSell({
          slotIndex,
          refund,
          cardId: soldCard?.id ?? '',
          family: soldCard?.family === 'community-space' ? 'community-space' : 'business',
        });
      } catch (_) {
        // presentation-only — ignore
      }
    }
    return sold ? { ok: true } : { ok: false, reason: 'sell-failed' };
  
}

/**
 * Close the card at a street slot — the one seam both the Manage Card dialog's
 * `[ Close ]` button and the `street-close` context-menu action call
 * (MS-0MX5AGJ9L000K3TO AC4).
 *
 * A close costs **exactly one daily action** (charged by
 * `closeBusinessCommand` through the shared `consumeAction` point), grants no
 * coins, and removes the card from the street entirely so the slot becomes
 * placeable again. The seam owns the whole sequence so the two entry points
 * can never drift:
 *
 * 1. legality guard ({@link canCloseBusiness}) — an illegal close plays the
 *    illegal-move sound and shows `Cannot close: …` with no state mutation;
 * 2. the undoable `closeBusinessCommand` through the undo manager;
 * 3. the `Closed … (−1 action)` flash confirmation;
 * 4. the board refresh and undo/redo button state update;
 * 5. the close-demolition animation, then the post-action out-of-actions hook
 *    (`maybeRunOutOfActionsTrigger`) once it resolves.
 *
 * Overlay dismissal stays with the caller.
 *
 * @param tcCtx     Turn-controller context (carries the scene).
 * @param slotIndex Street slot to close.
 * @returns `{ ok: true }` when the close committed, otherwise the reason.
 */
export function closeStreetSlot(
  tcCtx: MainStreetTurnControllerContext,
  slotIndex: number,
): StreetSlotActionResult {

    const s = tcCtx.scene;
    const card = s.state.streetGrid?.[slotIndex];
    const cardName = card?.name ?? '';

    let closed = false;
    let failureReason = 'unknown';
    let closedCardId = '';
    let closedFamily: 'business' | 'community-space' = 'business';
    try {
      const legality = canCloseBusiness(s.state, slotIndex, false);
      if (!legality.legal) {
        failureReason = legality.reason ?? 'unknown';
      } else {
        // Capture identity before the card is removed from the grid.
        const cardNow = s.state.streetGrid[slotIndex];
        closedCardId = cardNow?.id ?? '';
        closedFamily = cardNow?.family === 'community-space' ? 'community-space' : 'business';

        const cmd = closeBusinessCommand(s.state, slotIndex);
        if (s.undoManager) {
          s.undoManager.execute(cmd);
        } else {
          cmd.execute();
        }
        flashConfirmation(s, `Closed ${cardName} (−1 action)`);
        closed = true;
      }
    } catch (e) {
      console.error('[Close] Failed:', e);
      failureReason = (e as Error).message;
    }

    s.refreshAll();
    // A successful close added a command to the undo stack — refresh the HUD
    // buttons (CG-0MT5Y4DL8000AKKZ).
    if (s.undoManager) {
      s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
    }

    if (closed) {
      // Demolition (card to discard) — no refund coin fly for a close.
      try {
        void s.msAnimator.animateClose({
          slotIndex,
          cardId: closedCardId,
          family: closedFamily,
        }).then(() => {
          // Post-action out-of-actions hook (MS-0MW3O2NBM001CLKW): the
          // close demolition animation and audio have completed — if it
          // spent the last action point, fire the auto-advance / dialog
          // trigger (the Manage-Card overlay, if open, is dismissed by its
          // own button handler).
          s.maybeRunOutOfActionsTrigger?.();
        });
      } catch (_) {
        // presentation-only — ignore
      }
      return { ok: true };
    }

    // Illegal close (no actions, sold, empty, wrong phase): auditable feedback
    // with no state mutation.
    safePlaySound(s, COMMON_SFX_KEYS.ILLEGAL_MOVE);
    flashError(s, `Cannot close: ${failureReason}`);
    return { ok: false, reason: failureReason };
  
}

export function applyHandUpgradeToSlot(tcCtx: MainStreetTurnControllerContext, handIndex: number, slotIndex: number): void {

    const s = tcCtx.scene;
    const handCard = (s.state.hand ?? [])[handIndex] as UpgradeCard | undefined;
    if (!handCard) {
      s.pendingHandIndex = null;
      s.pendingHandJustMoved = false;
      s.uiPhase = 'market';
      flashError(s, 'Card no longer in hand.');
      return;
    }

    const biz = s.state.streetGrid[slotIndex];
    const requiredLevel = handCard.requiredLevel ?? 0;
    const isEligible = isEligibleUpgradeTarget(biz, handCard);

    const handSprite = s.msRenderer?.handView?.getSpriteAt?.(handIndex) as any;

    if (!isEligible) {
      // Illegal target: no state mutation, upgrade stays selected for a retry.
      playIllegalFeedback(handSprite ?? s.actionContainer ?? null, s);
      flashError(s, 
        `"${handCard.name}" can only upgrade ${handCard.targetBusiness} at level ${requiredLevel}. Click another business.`,
      );
      return;
    }

    // Pre-flight affordability check (MS-0MUUYD15V003SP0Z): reject an
    // unaffordable upgrade BEFORE clearing the selection, changing uiPhase or
    // starting the transfer animation. On failure the upgrade stays selected
    // and the player keeps their action and coins.
    const legality = canPlayUpgradeFromHand(s.state, handIndex, slotIndex);
    if (!legality.legal) {
      playIllegalFeedback(handSprite ?? s.actionContainer ?? null, s);
      flashError(s, legality.reason ?? 'Move not available.');
      return;
    }

    const cardId = handCard.id;
    const cardName = handCard.name;
    const handPos = s.msRenderer?.handView?.getBasePosition(handIndex);
    const source = handPos
      ? { x: handPos.x, y: handPos.y }
      : { x: s.layout.handX + s.layout.handCardW / 2, y: s.layout.handY + s.layout.handCardH / 2 };

    s.pendingHandIndex = null;
    s.pendingHandJustMoved = false;
    s.hiddenTransferSourceCardIds.add(cardId);
    s.uiPhase = 'animating';
    s.refreshAll();

    const afterTransfer = (): void => {
      let applied = false;
      try {
        const cmd = playUpgradeFromHandCommand(s.state, handIndex, slotIndex);
        s.undoManager.execute(cmd);
        s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
        // Clear the same-week composite tracker once the upgrade has landed.
        if (s.state.justMovedUpgradeCardId === cardId) {
          s.state.justMovedUpgradeCardId = null;
        }
        try { recordMainStreetEvent({ type: 'action', turn: s.state.turn, action: { type: 'play-upgrade-from-hand', handIndex, targetSlot: slotIndex }, description: cmd.description }); } catch (_) {}
        try { s.gameEvents?.emit('card:placed', { cardId, targetSlot: slotIndex }); } catch (_) {}
        flashConfirmation(s, `Applied upgrade: "${cardName}"`);
        applied = true;
      } catch (e) {
        console.error('[MS] playUpgradeFromHandCommand failed', e);
        playIllegalFeedback(handSprite ?? s.actionContainer, s);
        flashError(s, `Error: ${(e as Error).message}`);
      }

      s.hiddenTransferSourceCardIds.delete(cardId);
      s.uiPhase = 'market';
      s.refreshAll();
      s.refreshStreetGrid();
      s.refreshActionButtons();

      // Level-up burst on the upgraded business when the upgrade actually
      // landed (non-blocking presentation; reduced-motion / replay handling
      // lives inside the animator).
      if (applied) {
        try {
          const target = s.state.streetGrid[slotIndex] as { level?: number } | null;
          if (target) {
            s.msAnimator.animateLevelUp({ slotIndex, level: target.level ?? 1 });
          }
        } catch (_) {
          // presentation-only — ignore
        }
      }

      // Tutorial: mark apply-upgrade step complete if active
      (s.msLifecycleManager as any).onTutorialActionComplete?.('apply-upgrade' as TutorialActionType);

      // Post-action out-of-actions hook (MS-0MW3O2NBM001CLKW): the upgrade
      // transfer animation and audio have completed.
      tcCtx.scene.maybeRunOutOfActionsTrigger?.();
    };

    void s.animateTransferFromMarket({
      cardId,
      family: 'upgrade',
      row: 'market',
      slotIndex: handIndex,
      source,
      destination: s.getStreetSlotCenter(slotIndex),
    }).then(afterTransfer);
  
}

export function hasPendingTargeting(tcCtx: MainStreetTurnControllerContext): boolean {

    const s = tcCtx.scene;
    return (
      (s.uiPhase === 'placing-from-hand' || s.uiPhase === 'placing-business') &&
      s.pendingHandIndex !== null
    );
  
}

export function cancelPendingPlacement(tcCtx: MainStreetTurnControllerContext): boolean {

    const s = tcCtx.scene;
    if (!tcCtx.hasPendingTargeting()) return false;

    s.pendingHandIndex = null;
    s.pendingHandJustMoved = false;
    s.uiPhase = 'market';

    // Drop the hand selection highlight (null clears every border).
    if (s.msRenderer && typeof s.msRenderer.updateBusinessHandSelection === 'function') {
      s.msRenderer.updateBusinessHandSelection(null);
    }
    // Defensive explicit clear of upgrade click-target highlights
    // (CG-0MUDA70FK003J8YL); the refreshAll below already rebuilds the street
    // container, but this keeps the state clean for any future exit path.
    if (s.msRenderer && typeof s.msRenderer.clearTargetHighlights === 'function') {
      s.msRenderer.clearTargetHighlights();
    }
    s.refreshAll();
    return true;
  
}

export function streetPairDims(tcCtx: MainStreetTurnControllerContext): { cols: number; rows: number } | undefined {

    const p = (tcCtx.scene as any).streetPlayableLattice as { cols: number; rows: number } | undefined;
    return p && (p.cols > 1 || p.rows > 1) ? { cols: p.cols, rows: p.rows } : undefined;
  
}
