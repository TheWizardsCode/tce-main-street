/**
 * Main Street: Renderer Context Interface
 *
 * The public surface the renderer exposes to its helper modules. Helper
 * modules depend ONLY on this type (never on each other) — hub-and-spoke, no
 * cycles.
 *
 * @module
 */

import Phaser from 'phaser';
import type { HandView } from '@ui';
import type { BusinessCard, CommunitySpaceCard, EventCard, UpgradeCard, StaffCard } from '../MainStreetCards';
import type { EffectiveCardValues } from '../MainStreetAdjacencyScoring';
import type { MapSlotNode, RoadBand } from '../MainStreetMapView';
import type { SceneLayout } from './MainStreetConstants';

export interface MainStreetRendererContext {
  readonly scene: any;
  handView: HandView;
  dragDropRegistered: Set<Phaser.GameObjects.Container>;
  dragHighlightRects: Set<Phaser.GameObjects.Rectangle>;
  marketRowCards: Map<string, Phaser.GameObjects.Container[]>;
  drawnRoadBands: RoadBand[];
  createHeader(): void;
  computeLayout(): SceneLayout;
  createContainers(): void;
  /** Draw the persistent opaque panel behind the player hand (AC3). */
  drawHandPanel(): void;
  /**
   * Draw (or clear) the management-company Staff Pile — stacked card faces,
   * count badge, portrait row and hover tooltip (MS-0MWBWKZ1G006IBH2).
   * Rebuilt from `state.staffCards` on every call; hidden when the company
   * employs no management-company staff.
   */
  drawStaffPile(): void;
  /**
   * Staff Pile click hand-off (MS-0MWC9PDQY003O0XQ): invoked when the pile's
   * hit area is pressed, so the scene can open the Company Roster. The pile
   * carries no roster logic; this is the only coupling point.
   */
  onOpenCompanyRoster?: () => void;
  refreshAll(): void;
  refreshAllExceptStreet(): void;
  refreshHud(): void;
  /** Re-render the HUD totals in place from the display-only running totals (MS-0MUYAESVU007X2U8). */
  syncHudTotals(): void;
  refreshChallengeTracker(): void;
  /**
   * Rebuild the Civic Ledger HUD panel (`MS-0MWZ7C5KG003EKSD`): one compact
   * row per live storyline thread, hidden entirely when no thread is live.
   */
  refreshCivicLedger(): void;
  refreshStreetGrid(): void;
  drawStreetRoads(): void;
  drawMapSlot(node: MapSlotNode): void;
  drawRevealedStreetSlot(x: number, y: number): void;
  createStreetPanZone(): void;
  applyStreetCamera(animate: boolean): void;
  installStreetMapMask(): void;
  updateStreetMapMask(): void;
  installStreetZoomControls(): void;
  createZoomButton(
    x: number,
    y: number,
    size: number,
    text: string,
    name: string,
    onClick: () => void,
  ): Phaser.GameObjects.Container;
  updateStreetZoomControls(): void;
  setZoomButtonEnabled(button: Phaser.GameObjects.Container | null, enabled: boolean): void;
  refreshStreetZoomControls(): void;
  drawSynergyLines(): void;
  unregisterDragDraggables(): void;
  // MS-0MVK4E5M00021XEY: origin-scoped unregister for the hand rebuild path —
  // see `unregisterDragDraggables`/`unregisterHandDraggables` in
  // MainStreetRendererDragDrop.ts (registration invariant by construction).
  unregisterHandDraggables(): void;
  refreshDragDropZones(): void;
  mapNodes(): MapSlotNode[];
  getVisibleStreetNodes(): MapSlotNode[];
  getStreetRoadBands(): RoadBand[];
  showDragHighlights(cardId?: string): void;
  getDragHighlights(): Array<{ slotIndex: number; validity: 'valid' | 'invalid' }>;
  clearDragHighlights(): void;
  showTargetHighlights(cardId: string): void;
  clearTargetHighlights(): void;
  drawBusinessSlot(x: number, y: number, _index: number, biz: BusinessCard | CommunitySpaceCard): void;
  applyUpgradeOverlays(
    container: Phaser.GameObjects.Container,
    biz: BusinessCard | CommunitySpaceCard,
    width: number,
    height: number,
    effective?: EffectiveCardValues,
  ): void;
  updateBusinessHandSelection(index: number | null): void;
  drawEmptySlot(x: number, y: number, index: number): void;
  refreshMarket(): void;
  drawMarketRow(
    y: number,
    rowLabel: string,
    rowKey: string,
    cards: readonly (BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard | StaffCard)[],
    maxSlots: number,
    onClick: (card: BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard | StaffCard) => void,
    alignmentStartX?: number,
  ): void;
  getMarketRowCards(rowKey: 'market'): Phaser.GameObjects.Container[];
  getMarketSlotCenter(
    _rowKey: 'market',
    slotIndex: number,
  ): { x: number; y: number };
  drawMarketCard(
    x: number,
    y: number,
    card: BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard | StaffCard,
    onClick: (card: BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard | StaffCard) => void,
    _rowKey: string,
    _slotIndex: number,
  ): Phaser.GameObjects.Container;
  getFrontIncidentCardCenter(): { x: number; y: number };
  refreshIncidentQueue(): void;
  animateUpcomingEffectLine(
    effect: { sourceEventId: string; description: string },
    rowIndex: number,
  ): Phaser.GameObjects.Text[];
  refreshPlayerHand(): void;
  drawHeldEventCard(
    x: number,
    y: number,
    card: EventCard,
  ): Phaser.GameObjects.Container;
  refreshActionButtons(): void;
  refreshLog(): void;
  refreshApplicant(): boolean;
}
