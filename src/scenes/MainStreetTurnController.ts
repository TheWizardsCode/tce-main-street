/**
 * Main Street: Turn Controller (thin orchestrator)
 *
 * Thin class: every method delegates to a free function in a per-concern
 * helper module (TurnFlow / MarketActions / PlaceSell / DragDrop /
 * Animation). Helper modules depend only on
 * `MainStreetTurnControllerContext`, so there are no cycles.
 *
 * @module
 */

import type { MainStreetTurnControllerContext } from './MainStreetTurnControllerContext';
import type { BusinessCard, EventCard, UpgradeCard, StaffCard } from '../MainStreetCards';
import type { SynergyPair } from '../MainStreetAdjacency';
import type { TurnResult } from '../MainStreetEngine';
import type { DragDropPayload } from '@ui/dragDrop';
import { startTurnPhase, endTurn, finishTurnPresentation, handleGameOver, presentEventChoiceDialog, onEventChoice, onPiggybackChoice, onPlayHeldEvent, performUndo, performRedo, presentPiggybackDialog, presentLoanOfferDialog } from './MainStreetTurnControllerTurnFlow';
import { onBusinessCardClick, onEventCardClick, onFreeMarketRerollClick, onMoveStaffClick, onMoveStaffDestinationClick, cancelStaffMove, onRefreshMarketClick, onPeekClick, onCommunityFavourClick, onUpgradeCardClick, onHandUpgradeCardClick, onStaffCardClick, onHandBusinessCardClick, onHandEventCardClick, onDiscardHandCard } from './MainStreetTurnControllerMarketActions';
import { onSlotClick, onSellCard, sellStreetSlot, closeStreetSlot, applyHandUpgradeToSlot, hasPendingTargeting, cancelPendingPlacement, streetPairDims } from './MainStreetTurnControllerPlaceSell';
import { initDragDrop, canPickUpBusinessCard, canDropBusinessCard, onDragDropBusiness, canPickUpUpgradeCard, canDropUpgradeCard, onDragDropUpgrade, canPickUpHandCard, canDropHandCard, onDragDropHandUpgrade, onDragDropHandBusiness } from './MainStreetTurnControllerDragDrop';
import { animateMarketDealIn, animateMarketSwap, animateNewSynergyPairs } from './MainStreetTurnControllerAnimation';
import { canHumanSeatAct, continueCompetitiveLastStanding, continueEndlessMode } from './MainStreetTurnControllerCompetitive';

export type { MainStreetTurnControllerContext } from './MainStreetTurnControllerContext';

export class MainStreetTurnController implements MainStreetTurnControllerContext {
  public onSaveCheckpoint: (() => void) | null = null;
  public onGameEnd: (() => void) | null = null;

  constructor(public readonly scene: any) {}

  public startTurnPhase(skipMarketRefill: boolean = false, suppressWeekBanner: boolean = false): void {
    startTurnPhase(this, skipMarketRefill, suppressWeekBanner);
  }

  public endTurn(): void {
    endTurn(this);
  }

  public finishTurnPresentation(
    result: TurnResult,
    pendingBankingHint: boolean,
  ): void {
    finishTurnPresentation(this, result, pendingBankingHint);
  }

  public handleGameOver(result: TurnResult): void {
    handleGameOver(this, result);
  }

  /**
   * Resumes play after a last-standing win when the player accepts the
   * continue-solo offer (MS-0MUVQRCQJ00737UV). Delegates to the competitive
   * free function; idempotent and returns `false` when no offer is open.
   */
  public continueCompetitiveLastStanding(): boolean {
    return continueCompetitiveLastStanding(this);
  }

  /**
   * Resumes play after the endless-continuation offer is accepted
   * (CG-0MTIILU5V006GCN4): the score threshold was reached with endless mode
   * enabled and the winner declared. Delegates to the scene free function;
   * idempotent and returns `false` when no offer is open.
   */
  public continueEndlessMode(): boolean {
    return continueEndlessMode(this);
  }

  public presentEventChoiceDialog(): void {
    presentEventChoiceDialog(this);
  }

  public onEventChoice(option: 'accept' | 'reject' | number): void {
    onEventChoice(this, option);
  }

  public presentPiggybackDialog(): void {
    presentPiggybackDialog(this);
  }

  public presentLoanOfferDialog(result: TurnResult): boolean {
    return presentLoanOfferDialog(this, result);
  }

  public onPiggybackChoice(join: boolean): void {
    onPiggybackChoice(this, join);
  }

  public onPlayHeldEvent(handIndex?: number): void {
    onPlayHeldEvent(this, handIndex);
  }

  public performUndo(): void {
    performUndo(this);
  }

  public performRedo(): void {
    performRedo(this);
  }

  public onBusinessCardClick(card: BusinessCard): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onBusinessCardClick(this, card);
  }

  public initDragDrop(): void {
    initDragDrop(this);
  }

  public canPickUpBusinessCard(cardId: string): boolean {
    return canPickUpBusinessCard(this, cardId);
  }

  public canDropBusinessCard(cardId: string, slotIndex: number): boolean {
    return canDropBusinessCard(this, cardId, slotIndex);
  }

  public onDragDropBusiness(payload: DragDropPayload): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onDragDropBusiness(this, payload);
  }

  public canPickUpUpgradeCard(cardId: string): boolean {
    return canPickUpUpgradeCard(this, cardId);
  }

  public canDropUpgradeCard(cardId: string, slotIndex: number): boolean {
    return canDropUpgradeCard(this, cardId, slotIndex);
  }

  public onDragDropUpgrade(payload: DragDropPayload): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onDragDropUpgrade(this, payload);
  }

  public canPickUpHandCard(cardId: string): boolean {
    return canPickUpHandCard(this, cardId);
  }

  public canDropHandCard(cardId: string, slotIndex: number): boolean {
    return canDropHandCard(this, cardId, slotIndex);
  }

  public onDragDropHandUpgrade(payload: DragDropPayload): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onDragDropHandUpgrade(this, payload);
  }

  public onDragDropHandBusiness(payload: DragDropPayload): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onDragDropHandBusiness(this, payload);
  }

  public hasPendingTargeting(): boolean {
    return hasPendingTargeting(this);
  }

  public cancelPendingPlacement(): boolean {
    return cancelPendingPlacement(this);
  }

  public streetPairDims(): { cols: number; rows: number } | undefined {
    return streetPairDims(this);
  }

  public onSlotClick(slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onSlotClick(this, slotIndex);
  }

  public onEventCardClick(card: EventCard): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onEventCardClick(this, card);
  }

  public onRefreshMarketClick(): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onRefreshMarketClick(this);
  }

  /** Investor free market re-roll (MS-0MUOSULQ700186PP AC1). */
  public onFreeMarketRerollClick(): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onFreeMarketRerollClick(this);
  }

  /** Move-staff affordance — begin a relocation (MS-0MUOSULQ700186PP AC2). */
  public onMoveStaffClick(staffId: string): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onMoveStaffClick(this, staffId);
  }

  /** Move-staff affordance — complete a relocation at the chosen business. */
  public onMoveStaffDestinationClick(slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onMoveStaffDestinationClick(this, slotIndex);
  }

  /** Cancel a pending move-staff relocation. */
  public cancelStaffMove(): boolean {
    return cancelStaffMove(this);
  }

  public onPeekClick(): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onPeekClick(this);
  }

  public onCommunityFavourClick(direction: 'coins-to-rep' | 'rep-to-coins'): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onCommunityFavourClick(this, direction);
  }

  public animateMarketDealIn(row: 'market'): void {
    animateMarketDealIn(this, row);
  }

  public animateMarketSwap(
    row: 'market',
    outgoingRow: Array<{ id: string; family: 'business' | 'community-space' | 'event' | 'upgrade' }>,
  ): void {
    animateMarketSwap(this, row, outgoingRow);
  }

  public animateNewSynergyPairs(beforePairs: SynergyPair[]): void {
    animateNewSynergyPairs(this, beforePairs);
  }

  public onUpgradeCardClick(card: UpgradeCard): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onUpgradeCardClick(this, card);
  }

  public onHandUpgradeCardClick(index: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onHandUpgradeCardClick(this, index);
  }

  public applyHandUpgradeToSlot(handIndex: number, slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    applyHandUpgradeToSlot(this, handIndex, slotIndex);
  }

  public onStaffCardClick(card: StaffCard): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onStaffCardClick(this, card);
  }

  public onHandBusinessCardClick(index: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onHandBusinessCardClick(this, index);
  }

  public onHandEventCardClick(index: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onHandEventCardClick(this, index);
  }

  public onDiscardHandCard(handIndex: number | null): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onDiscardHandCard(this, handIndex);
  }

  public onSellCard(slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    onSellCard(this, slotIndex);
  }

  /**
   * Shared free-sale seam (MS-0MX5AGJ9L000K3TO AC4): called by the Manage Card
   * dialog's `[ Sell ]` button and the `street-sell` context-menu action, so
   * the transition, undo step, transcript, animation and feedback are the
   * same code path.
   */
  public sellStreetSlot(slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    sellStreetSlot(this, slotIndex);
  }

  /**
   * Shared 1-action close seam (MS-0MX5AGJ9L000K3TO AC4): called by the Manage
   * Card dialog's `[ Close ]` button and the `street-close` context-menu
   * action, so the transition, undo step, animation, out-of-actions trigger
   * and feedback are the same code path.
   */
  public closeStreetSlot(slotIndex: number): void {
    if (!canHumanSeatAct(this.scene.state)) return;
    closeStreetSlot(this, slotIndex);
  }
}
