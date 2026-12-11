/**
 * Main Street: Street / Grid Rendering
 *
 * Containers, street grid, roads, map slots, camera/mask, zoom controls,
 * synergy lines, business slots, upgrade overlays, and empty slots.
 *
 * Import graph: depends only on `MainStreetRendererContext` (type).
 *
 * @module
 */

import { DEFAULT_DRAG_DISTANCE_THRESHOLD, FONT_FAMILY, HandView } from '@ui';
import { mainStreetRenderCardSvg } from '@ui/Renderer/adapters/MainStreetAdapter';
import { computeSynergyPairs } from '../MainStreetAdjacency';
import { getSlotOwnerId, resolveSeatColour } from '../MainStreetAdjacencyOwner';
import type { BusinessCard, CommunitySpaceCard, StaffCard } from '../MainStreetCards';
import { synergyColor } from '../MainStreetCards';
import { buildCardTooltipInfo, buildSynergyLinkTooltipInfo } from '../MainStreetFormatting';
import { computeEffectiveCardValues } from '../MainStreetAdjacencyScoring';
import { isPrimaryButton, isSecondaryButton, showCardContextMenuAt } from '../MainStreetContextMenu';
import { buildStreetBusinessTooltipInfo } from './MainStreetHudTooltips';
import type { MapSlotNode, RoadBand } from '../MainStreetMapView';
import { MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL, containerTransform, mapRoadBands, streetViewportRect, visibleMapSlots, zoomScale } from '../MainStreetMapView';
import { BOX_RADIUS, BOX_STROKE, HAND_PANEL_DEPTH, HAND_PANEL_NAME, HAND_PANEL_PAD, HAND_SLOT_PITCH_PAD, LOG_FILTER_BTN_GAP, LOG_FILTER_BTN_H, LOG_FILTER_ROW_H, LOG_FILTER_ROW_PAD_X, LOG_TITLE_H, PANEL_FILL, PANEL_FILL_ALPHA, PANEL_STROKE_ALPHA, ROAD_COLOUR, ROAD_DASH_LENGTH, ROAD_DASH_PERIOD, ROAD_MARKING_COLOUR, ROAD_MARKING_WIDTH, ZOOM_ANIMATION_MS } from './MainStreetConstants';
import type { MainStreetRendererContext } from './MainStreetRendererContext';
import { shouldShowLogFilterControls } from '../MainStreetLogFilter';
import type { LogFilter } from '../MainStreetStateTypes';
import { buildUpgradeOverlaySpec, circularDistance, sampleShaderGradient, shouldAnimateShaderEffect, wrapShaderPhase } from './UpgradeOverlaySpec';
import type { UpgradeOverlaySpec } from './UpgradeOverlaySpec';
import { synergyLineEndpoints } from './synergyLineEndpoints';
import { seatColourToNumber } from '../MainStreetSeatColours';
import { createActionButton, createGameZone } from '@ui/Renderer';
import { createContainerClip } from '@ui/ContainerClip';
import Phaser from 'phaser';

// Re-export for test imports
export { buildUpgradeOverlaySpec, type UpgradeOverlaySpec };

/**
 * Thickness (px) of the invisible hover band placed around each persistent
 * synergy line.
 *
 * Narrow enough that it does not steal the business-slot hover/click zones
 * (which sit underneath the line in the street render order), but comfortably
 * wider than the 3px line + 6px glow so a mouse can actually hit it. The band
 * is rotated to the segment angle and spans the clipped edge-to-edge segment,
 * so it covers only the gap between the two cards.
 */
const SYNERGY_LINE_HIT_THICKNESS = 12;

/**
 * Stroke width (px) of the owner-coloured placed-card border (F4 of
 * MS-0MUWNTN8W006C7EF).
 *
 * Thin enough that the transparent-filled frame never obscures the card face
 * or the synergy two-tone colouring, while still reading as an ownership
 * frame at the default street zoom.
 */
const OWNER_BORDER_WIDTH = 3;

// markHudTransient and clearTransientHud are now imported from src/ui/Renderer

export function createContainers(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    s.hudContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'hudContainer');
    // Ensure HUD container renders above gameplay containers by default.
    try { s.hudContainer.setDepth(1000); } catch (_) { /* ignore in tests */ }

    // Persistent overlay container that is not rebuilt each refresh. This
    // should hold help/settings buttons and panel input blockers so they
    // are not removed by hudContainer.removeAll(true).
    // Use the existing hudContainer as the overlay root so persistent overlay
    // elements are not removed during hudContainer.removeAll(true). This keeps
    // parenting stable and ensures tests that expect hudContainer as the
    // parent still pass.
    try {
      (s as any).hudOverlayContainer = s.hudContainer;
    } catch (_) { (s as any).hudOverlayContainer = undefined; }

    s.streetContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'streetContainer');
    s.marketContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'marketContainer');
    s.incidentQueueContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'incidentQueueContainer');
    s.handContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'handContainer');

    // Create the merged HandView for the player's hand. Both business and
    // event cards render in one horizontal row (centred on handCenterX).
    const { handX, handY, handCardW, handCardH, handCenterX } = s.layout;
    renderer.handView = new HandView(s, {
      baseX: handX + handCardW / 2,
      baseY: handY,
      centerX: handCenterX,
      spacing: handCardW + HAND_SLOT_PITCH_PAD,
      cardWidth: handCardW - 4,
      cardHeight: handCardH - 4,
      showLabels: false,
      selectionEnabled: false,
      clickEnabled: true,
      renderCard: (_card, cardIndex) => {
        const card = _card as any;
        const container = s.add.container(0, 0);
        const renderW = Math.max(1, Math.round(handCardW - 4));
        const renderH = Math.max(1, Math.round(handCardH - 4));

        // Transfer-animation hiding (AC 3): while a card is flying from the
        // hand (hand → street placement), render an empty placeholder
        // instead of the card face so the player never sees a duplicate
        // card, and the hand layout doesn't shift. Mirrors the
        // market-renderer pattern (hiddenTransferSourceCardIds check).
        if (s.hiddenTransferSourceCardIds.has(card.id)) {
          const placeholder = s.add.rectangle(
            0, 0, renderW, renderH, 0x222211, 0.3,
          );
          placeholder.setStrokeStyle(1, 0x333322);
          container.add(placeholder);
          return container;
        }

        // Render SVG card via shared adapter. Hand business cards are never
        // upgraded (upgrades target street businesses), so displayName is
        // always undefined here; passing it keeps the street renderer the
        // single display-name-aware site (CG-0MT24MHGZ0025O20).
        mainStreetRenderCardSvg(s, container, card.id, renderW, renderH, card.displayName);

        if (card.family === 'event') {
          // ── Event card path: tooltip + play-event click (market phase only) ──
          if (!s.replayMode) {
            const hover = s.add.rectangle(0, 0, handCardW, handCardH, 0x000000, 0.001);
            hover.setInteractive({ useHandCursor: s.uiPhase === 'market' });
            hover.on('pointerover', () => {
              const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
              s.tooltipManager?.show(info, container.x, container.y);
            });
            hover.on('pointerout', () => s.tooltipManager?.hide());
            // Right-click opens the details-only context menu for this hand
            // card (MS-0MX5AGHG7002E19K). Kept outside the phase gate so the
            // menu is available whenever the card face is interactive.
            hover.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
              if (!isSecondaryButton(pointer)) return;
              showCardContextMenuAt(s, pointer, { surface: 'hand', index: cardIndex });
            });
            if (s.uiPhase === 'market' || s.uiPhase === 'event-selected') {
              // Select-then-act (CG-0MUEQ1BF000770B3): clicking a held event
              // selects it and offers [Play] / [Discard] in the action bar,
              // rather than playing immediately. Preserves the one-click
              // play path via the [Play] button.
              hover.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                if (!isPrimaryButton(pointer)) return;
                s.onHandEventCardClick(cardIndex);
              });
            }
            container.add(hover);
          }
        } else if (card.family === 'upgrade') {
          // ── Upgrade card path (CG-0MT3IYSRL001VVUP): hand-first targeting.
          // Clicking the upgrade in hand starts 'placing-from-hand' — the
          // player then clicks the business to upgrade. When the drag-drop
          // manager is live the card is ALSO draggable (hand → street apply,
          // MS-0MV76HVE4007AOO0): pickup is veto-gated (canPickUpHandCard)
          // and the same thresholds keep pure clicks reaching
          // onHandUpgradeCardClick (click-vs-drag coexistence, AC5).
          if (!s.replayMode) {
            if (s.dragDropManager) {
              const hitAreaRect = new Phaser.Geom.Rectangle(
                -handCardW / 2, -handCardH / 2, handCardW, handCardH,
              );
              s.dragDropManager.registerDraggable({
                gameObject: container,
                data: card.id,
                hitArea: hitAreaRect,
                canPickUp: () => s.msTurnController.canPickUpHandCard(card.id),
                onDrop: (payload: any) => s.msTurnController.onDragDropHandUpgrade(payload),
              });
              renderer.dragDropRegistered.add(container);
              container.setName(`ms-hand-card-${card.id}`);

              const dragClickDistance =
                s.input?.dragDistanceThreshold ?? DEFAULT_DRAG_DISTANCE_THRESHOLD;
              container.on('pointerup', (pointer: Phaser.Input.Pointer) => {
                if (!isPrimaryButton(pointer)) return;
                const moved = Phaser.Math.Distance.Between(
                  pointer.downX, pointer.downY, pointer.x, pointer.y,
                );
                if (moved > dragClickDistance) return; // was a drag, not a click
                s.onHandUpgradeCardClick(cardIndex);
              });
              container.on('pointerover', () => {
                const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
                s.tooltipManager?.show(info, container.x, container.y);
              });
              container.on('pointerout', () => s.tooltipManager?.hide());
              container.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                if (!isSecondaryButton(pointer)) return;
                showCardContextMenuAt(s, pointer, { surface: 'hand', index: cardIndex });
              });
            } else {
              const hover = s.add.rectangle(0, 0, handCardW, handCardH, 0x000000, 0.001);
              hover.setInteractive({ useHandCursor: true });
              hover.on('pointerover', () => {
                const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
                s.tooltipManager?.show(info, container.x, container.y);
              });
              hover.on('pointerout', () => s.tooltipManager?.hide());
              hover.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                if (isSecondaryButton(pointer)) {
                  showCardContextMenuAt(s, pointer, { surface: 'hand', index: cardIndex });
                  return;
                }
                if (!isPrimaryButton(pointer)) return;
                s.onHandUpgradeCardClick(cardIndex);
              });
              container.add(hover);
            }
          }
        } else {
          // ── Business card path: upgrade overlays, tooltip, + placement
          // click/drag. Click-to-place starts the placing-from-hand flow
          // (unchanged); when the drag manager is live the card is ALSO
          // draggable (hand → empty slot, MS-0MV76HVE4007AOO0) with pickup
          // veto-gated by canPickUpHandCard and click-vs-drag coexistence via
          // the same drag-threshold gate the market renderer uses (AC5).
          renderer.applyUpgradeOverlays(
            container,
            card,
            renderW,
            renderH,
            computeEffectiveCardValues(s.state, card, null),
          );

          if (!s.replayMode) {
            if (s.dragDropManager) {
              const hitAreaRect = new Phaser.Geom.Rectangle(
                -handCardW / 2, -handCardH / 2, handCardW, handCardH,
              );
              s.dragDropManager.registerDraggable({
                gameObject: container,
                data: card.id,
                hitArea: hitAreaRect,
                canPickUp: () => s.msTurnController.canPickUpHandCard(card.id),
                onDrop: (payload: any) => s.msTurnController.onDragDropHandBusiness(payload),
              });
              renderer.dragDropRegistered.add(container);
              container.setName(`ms-hand-card-${card.id}`);

              const dragClickDistance =
                s.input?.dragDistanceThreshold ?? DEFAULT_DRAG_DISTANCE_THRESHOLD;
              container.on('pointerup', (pointer: Phaser.Input.Pointer) => {
                if (!isPrimaryButton(pointer)) return;
                const moved = Phaser.Math.Distance.Between(
                  pointer.downX, pointer.downY, pointer.x, pointer.y,
                );
                if (moved > dragClickDistance) return; // was a drag, not a click
                s.onHandBusinessCardClick(cardIndex);
              });
              container.on('pointerover', () => {
                const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
                s.tooltipManager?.show(info, container.x, container.y);
              });
              container.on('pointerout', () => s.tooltipManager?.hide());
              container.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                if (!isSecondaryButton(pointer)) return;
                showCardContextMenuAt(s, pointer, { surface: 'hand', index: cardIndex });
              });
            } else {
              // Single interactive rectangle (mirrors the event card path):
              // hover shows the full card tooltip, click-to-place starts the
              // placing-from-hand flow. Hand tooltips use the default
              // includeEventDetail: false (no coin/rep detail lines).
              const hover = s.add.rectangle(0, 0, handCardW, handCardH, 0x000000, 0.001);
              hover.setInteractive({ useHandCursor: true });
              hover.on('pointerover', () => {
                const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
                s.tooltipManager?.show(info, container.x, container.y);
              });
              hover.on('pointerout', () => s.tooltipManager?.hide());
              hover.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                if (isSecondaryButton(pointer)) {
                  showCardContextMenuAt(s, pointer, { surface: 'hand', index: cardIndex });
                  return;
                }
                if (!isPrimaryButton(pointer)) return;
                s.onHandBusinessCardClick(cardIndex);
              });
              container.add(hover);
            }
          }
        }

        return container;
      },
      customClickFn: (cardIndex: number) => {
        const card = s.state.hand?.[cardIndex];
        // Event cards are played (via onPlayHeldEvent) and upgrade cards are
        // applied to a business (onHandUpgradeCardClick) — neither is placed
        // on the street, so ignore HandView-level clicks on them here.
        if (card && (card.family === 'event' || card.family === 'upgrade')) return;
        // Allow selecting a different business card in the hand during placement
        if (s.uiPhase === 'placing-from-hand') {
          s.pendingHandIndex = cardIndex;
          renderer.updateBusinessHandSelection(cardIndex);
        }
      },
      // Ghost capacity outlines (CG-0MT6ER7YY003G680): show one slot per
      // maxHandSize so the player always sees remaining hand capacity.
      showPositionOutlines: true,
      maxSlots: s.state?.maxHandSize ?? 3,
    });

    s.actionContainer = createGameZone(s, 0, 0, s.layout.gameW, s.layout.gameH, 'actionContainer');
    // Action buttons must render above hand cards for visibility.
    try { s.actionContainer.setDepth(100); } catch (_) { /* ignore in tests */ }

    // Ensure depth ordering is applied after container creation.
    try { s.children?.depthSort?.(); } catch (_) { /* ignore */ }

    // Challenge Tracker panel
    s.challengeContainer = createGameZone(
      s,
      s.layout.challengeX,
      s.layout.challengeY,
      s.layout.challengeW,
      0,
      'challengeContainer',
    );

    // Civic Ledger panel (MS-0MWZ7C5KG003EKSD). Screen-sized zone container so
    // its children can use the absolute incident-queue-column coordinates the
    // pure geometry derives; `refreshCivicLedger` repositions it on every draw
    // and hides it entirely when no thread is live.
    s.civicLedgerContainer = createGameZone(
      s,
      0,
      0,
      s.layout.gameW,
      s.layout.gameH,
      'civicLedgerContainer',
    );

    // Activity Log panel (persistent, not rebuilt each refresh)
    s.logContainer = createGameZone(
      s,
      s.layout.logX,
      s.layout.logY,
      s.layout.logW,
      s.layout.logH,
      'logContainer',
    );

    // Panel background — the reference treatment every opaque play panel
    // shares (`PANEL_FILL` @ `PANEL_FILL_ALPHA`, 1 px `BOX_STROKE`).
    const bg = s.add.graphics();
    bg.fillStyle(PANEL_FILL, PANEL_FILL_ALPHA);
    bg.fillRoundedRect(0, 0, s.layout.logW, s.layout.logH, 4);
    bg.lineStyle(1, BOX_STROKE, PANEL_STROKE_ALPHA);
    bg.strokeRoundedRect(0, 0, s.layout.logW, s.layout.logH, 4);
    s.logContainer.add(bg);

    // Title bar
    const titleBg = s.add.graphics();
    titleBg.fillStyle(0x332816, 0.9);
    titleBg.fillRoundedRect(0, 0, s.layout.logW, LOG_TITLE_H, { tl: 4, tr: 4, bl: 0, br: 0 });
    s.logContainer.add(titleBg);

    const titleText = s.add.text(s.layout.logW / 2, LOG_TITLE_H / 2, 'Activity Log', {
      fontSize: '12px', fontStyle: 'bold', color: '#aa9977', fontFamily: FONT_FAMILY,
    }).setOrigin(0.5);
    s.logContainer.add(titleText);

    // Scrollable content container
    s.logContentContainer = s.add.container(0, LOG_TITLE_H + 2);
    s.logContainer.add(s.logContentContainer);

    // Filter-controls row (MS-0MW3PFSMB002EIY6): three mutually exclusive
    // All / You / AI controls directly beneath the title bar, rebuilt on every
    // scene creation. Added after the content container so it renders above
    // scrolled log lines; shown only when `shouldShowLogFilterControls` is
    // true (competitive 2+ seats) and hidden otherwise.
    createLogFilterRow(renderer);

    // Renderer-aware clip for the scrollable content.
    //
    // Canvas keeps the long-standing `GeometryMask` path: `GeometryMask`
    // clips to the *path* of its Graphics and ignores fill alpha, so a
    // transparent fill keeps the shape invisible while still contributing
    // the clip path.
    //
    // IMPORTANT (Canvas): Do NOT call setVisible(false) on the mask
    // graphics! In Phaser 4 RC7, GeometryMask.preRenderCanvas calls
    // graphics.renderCanvas() directly to draw the clip path to the canvas
    // context. If the graphics is invisible, the Canvas Renderer's
    // SetTransform function may still process it (it checks alpha, not
    // visibility), but some internal paths skip invisible objects entirely.
    // To be safe, we keep the graphics visible and use alpha=0 instead.
    //
    // WebGL cannot use `setMask` at all in Phaser 4 (it logs
    // "not supported in WebGL" and returns), so `createContainerClip`
    // installs an opaque, off-display-list Mask filter instead.
    s.logContentClip = createContainerClip(s, s.logContentContainer);
    s.logMaskGraphics = s.logContentClip.graphics;
    s.logContentMask = s.logContentClip.geometryMask;
    s.updateLogMask();

    // Mouse-wheel scroll for the log panel
    s.input.off('wheel', s.handleLogWheel, s);
    s.input.on('wheel', s.handleLogWheel, s);
  
}

// ── Activity Log filter controls (MS-0MW3PFSMB002EIY6) ─────

/**
 * One rendered filter control: the filter value it selects and its
 * `createActionButton` container (Rectangle background + Text label).
 */
interface LogFilterControl {
  filter: LogFilter;
  button: Phaser.GameObjects.Container;
}

/** Active-control treatment — bright gold fill at full alpha, 2 px stroke, bold bright label. */
const FILTER_ACTIVE_FILL = 0x665522;
const FILTER_ACTIVE_ALPHA = 1;
const FILTER_ACTIVE_STROKE = 0xffcc44;
const FILTER_ACTIVE_STROKE_W = 2;
const FILTER_ACTIVE_LABEL = '#ffdd88';

/** Inactive-control treatment — dimmed fill, 1 px stroke, normal-weight dim label. */
const FILTER_INACTIVE_FILL = 0x554422;
const FILTER_INACTIVE_ALPHA = 0.45;
const FILTER_INACTIVE_STROKE = 0xaa8855;
const FILTER_INACTIVE_STROKE_W = 1;
const FILTER_INACTIVE_LABEL = '#aa9977';

/**
 * Build the Activity Log filter-controls row.
 *
 * Three `createActionButton` controls (All / You / AI) laid out across
 * `s.layout.logW`: button width is derived from the panel geometry and the
 * named row constants (`LOG_FILTER_ROW_PAD_X`, `LOG_FILTER_BTN_GAP`,
 * `LOG_FILTER_BTN_H`) — never a hard-coded panel coordinate. The row is
 * stored on the scene as `logFilterRow` (with `logFilterControls`) and added
 * to `logContainer` beneath the title bar.
 *
 * Idempotent: an existing (possibly stale, across `scene.restart()`) row is
 * destroyed first so a rebuild never leaves orphaned game objects or a
 * duplicate row.
 */
function createLogFilterRow(renderer: MainStreetRendererContext): void {
  const s = renderer.scene;

  // Teardown guard (AC: no orphaned objects / duplicate rows after restart).
  // Phaser destroys the whole display list on scene shutdown, but a defensive
  // destroy keeps a double `createContainers` in one scene-life clean too.
  const prev = s.logFilterRow as Phaser.GameObjects.Container | undefined;
  if (prev && prev.active) {
    prev.destroy(true);
  }

  const row = s.add.container(0, 0).setName('logFilterRow');
  // Solid strip behind the controls (panel fill) so scrolled log lines never
  // show through the gaps between buttons; hidden with the whole row in
  // single-player / tutorial where the log renders as it always has.
  const strip = s.add.graphics();
  strip.fillStyle(PANEL_FILL, PANEL_FILL_ALPHA);
  strip.fillRect(0, LOG_TITLE_H, s.layout.logW, LOG_FILTER_ROW_H);
  row.add(strip);
  const btnH = LOG_FILTER_BTN_H;
  const btnW = Math.max(
    24,
    Math.floor((s.layout.logW - LOG_FILTER_ROW_PAD_X * 2 - LOG_FILTER_BTN_GAP * 2) / 3),
  );
  const rowTop = LOG_TITLE_H + (LOG_FILTER_ROW_H - btnH) / 2;
  const controls: LogFilterControl[] = [];

  const makeButton = (filter: LogFilter, label: string, index: number): void => {
    const x = LOG_FILTER_ROW_PAD_X + index * (btnW + LOG_FILTER_BTN_GAP);
    const button = createActionButton(
      s,
      x,
      rowTop,
      btnW,
      label,
      () => applyLogFilter(renderer, filter),
      { height: btnH, fontSize: '11px' },
    );
    row.add(button);
    controls.push({ filter, button });
  };

  makeButton('all', 'All', 0);
  makeButton('human', 'You', 1);
  makeButton('ai', 'AI', 2);

  s.logFilterRow = row;
  s.logFilterControls = controls;
  s.logContainer.add(row);

  // Initial paint / visibility (state may already be set at create time).
  refreshLogFilterRow(renderer);
}

/**
 * Apply a filter selection from a control click.
 *
 * Sets `scene.logFilter` and re-renders the log through `renderer.refreshLog()`
 * (which honours the deferral gate — a click during the end-of-turn window
 * applies on the next render). Clicking the already-active control is a no-op:
 * no state mutation, no re-render. Hidden modes (single-player / tutorial)
 * leave the row inert.
 */
function applyLogFilter(renderer: MainStreetRendererContext, filter: LogFilter): void {
  const s = renderer.scene;
  const row = s.logFilterRow as Phaser.GameObjects.Container | undefined;
  if (!row || row.visible === false) return;
  if (s.logFilter === filter) return;
  s.logFilter = filter;
  renderer.refreshLog();
}

/**
 * Repaint the filter row for the current mode and selection.
 *
 * Shows the row only when `shouldShowLogFilterControls(state)` is true and
 * repaints the active/inactive treatment from `s.logFilter`. Called from
 * `refreshLog` (so mode changes via `refreshAll` — new game selection, turn
 * end, tutorial start — keep the row in sync) and at row build time.
 */
export function refreshLogFilterRow(renderer: MainStreetRendererContext): void {
  const s = renderer.scene;
  const row = s.logFilterRow as Phaser.GameObjects.Container | undefined;
  const controls = s.logFilterControls as LogFilterControl[] | undefined;
  if (!row || !controls) return;

  const show = shouldShowLogFilterControls(s.state);
  row.setVisible(show);
  if (!show) return;

  for (const control of controls) {
    paintLogFilterButton(control.button, control.filter === s.logFilter);
  }
}

/**
 * Apply the active/inactive treatment to one filter button.
 *
 * The distinction is deliberately more than colour alone: fill alpha, stroke
 * weight and label weight/brightness all change, so the active control stays
 * identifiable for colour-blind players (AC — colour is never the sole
 * carrier of meaning).
 */
function paintLogFilterButton(button: Phaser.GameObjects.Container, active: boolean): void {
  const bg = button.list.find((c) => c.type === 'Rectangle') as
    | Phaser.GameObjects.Rectangle
    | undefined;
  const label = button.list.find((c) => c.type === 'Text') as
    | Phaser.GameObjects.Text
    | undefined;
  if (!bg || !label) return;
  if (active) {
    bg.setFillStyle(FILTER_ACTIVE_FILL, FILTER_ACTIVE_ALPHA);
    bg.setStrokeStyle(FILTER_ACTIVE_STROKE_W, FILTER_ACTIVE_STROKE);
    label.setFontStyle('bold').setColor(FILTER_ACTIVE_LABEL);
  } else {
    bg.setFillStyle(FILTER_INACTIVE_FILL, FILTER_INACTIVE_ALPHA);
    bg.setStrokeStyle(FILTER_INACTIVE_STROKE_W, FILTER_INACTIVE_STROKE);
    label.setFontStyle('normal').setColor(FILTER_INACTIVE_LABEL);
  }
}

/**
 * Destroy the persistent hand panel, if one exists.
 *
 * The panel is a root-level display object (not a child of `handContainer`), so
 * it is not removed by `handContainer.removeAll(true)`; `refreshPlayerHand`
 * therefore rebuilds it explicitly to stay in sync with the live capacity. The
 * `active` guard keeps the teardown idempotent after a scene shutdown has
 * already destroyed every display object (scene restart / shutdown).
 */
function destroyHandPanel(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    const panel = s.handPanelGraphics as Phaser.GameObjects.Graphics | undefined;
    if (panel && panel.active) {
      try { panel.destroy(); } catch (_) { /* already torn down */ }
    }
    s.handPanelGraphics = undefined;
  
}

/**
 * Draw the persistent opaque panel behind the player hand
 * (MS-0MVPWQIPZ002PHPD AC3/AC4/AC5).
 *
 * Uses the shared Activity Log treatment (`PANEL_FILL` @ `PANEL_FILL_ALPHA`,
 * 1 px `BOX_STROKE` border, `BOX_RADIUS` corners) so the market box, the hand
 * panel and the HUD strip cannot drift apart. The panel is:
 *
 * - **sized from the capacity row** — `maxSlots × (handCardW + 8)`, centred on
 *   `handCenterX` — so a staff hire/lay-off (`maxHandSize` change) grows or
 *   shrinks it without clipping cards or ghost capacity outlines;
 * - **behind the hand layer** — {@link HAND_PANEL_DEPTH} sits below every hand
 *   card and ghost outline (the ghosts use negative depths) and the panel is
 *   confined to the hand band, below the street plot and its bottom road band;
 * - **non-interactive** — `setInteractive` is never called, so hand-card
 *   clicks, hand→street drags and market→hand drops behave exactly as before.
 *
 * All geometry comes from the SLL layout authority (`s.layout`); only the panel
 * padding is a local constant.
 */
export function drawHandPanel(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    destroyHandPanel(renderer);

    const maxSlots = Math.max(0, Number(s.state?.maxHandSize) || 0);
    if (maxSlots === 0) return;

    const { handCenterX, handY, handCardW, handCardH } = s.layout;
    const width = maxSlots * (handCardW + HAND_SLOT_PITCH_PAD);
    const height = handCardH + HAND_PANEL_PAD * 2;
    const x = handCenterX - width / 2;
    const y = handY - handCardH / 2 - HAND_PANEL_PAD;

    const panel = s.add.graphics();
    panel.setName(HAND_PANEL_NAME);
    panel.fillStyle(PANEL_FILL, PANEL_FILL_ALPHA);
    panel.fillRoundedRect(x, y, width, height, BOX_RADIUS);
    panel.lineStyle(1, BOX_STROKE, PANEL_STROKE_ALPHA);
    panel.strokeRoundedRect(x, y, width, height, BOX_RADIUS);
    panel.setDepth(HAND_PANEL_DEPTH);
    s.handPanelGraphics = panel;
  
}

export function refreshStreetGrid(renderer: MainStreetRendererContext): void {
    const s = renderer.scene;
    s.ensureStreetCamera?.();
    s.streetContainer.removeAll(true);

    const { gameW, streetTop } = s.layout;

    // ── Street-map camera (CG-0MTH9OVMC001V44E) ──
    // Render every slot of every street cell inside the viewport, de-duplicating
    // the streets (each street owns its own plots; roads are drawn between
    // them). At zoom level 1 on the default 1×1 lattice this yields exactly the
    // legacy 10 slots in legacy positions, so the pre-camera framing is
    // preserved bit-for-bit. Slots of the playable lattice carry a world
    // gameplay index (CG-0MTH9OW0H0005VKE), so expanded streets are placeable.
    const nodes = renderer.mapNodes();

    // Section label
    const label = s.add.text(gameW / 2, streetTop - 16, '', {
      fontSize: '14px', fontStyle: 'bold', color: '#aa9966', fontFamily: FONT_FAMILY,
    }).setOrigin(0.5, 1);
    s.streetContainer.add(label);

    // Roads first: the city-block grid reads as rows and columns of streets
    // separated by grey roads with a dashed white centre line
    // (CG-0MT5Y1X5T001M4S6). Drawn before the plots so slots stay on top.
    renderer.drawStreetRoads();

    // Idle backdrop: an interactive zone covering the street viewport. It is
    // added first (and is only interactive while zoomed out), so Phaser's
    // topOnly input delivers slot clicks to the slots themselves.
    renderer.createStreetPanZone();

    // Register drag-drop drop zones BEFORE drawing slot rectangles. Phaser's
    // input system uses topOnly by default, meaning pointer events are delivered
    // only to the top-most hit object (the one with the highest render-list
    // index). By registering zones first, then drawing slot rects afterward,
    // the clickable slot rectangles end up on top and receive pointer events
    // (click-to-place), while drag-drop hit testing still works because the
    // drop zones are collected from all interactive objects regardless of
    // render order.
    renderer.refreshDragDropZones();

    for (const node of nodes) {
      renderer.drawMapSlot(node);
    }

    // Draw synergy lines between adjacent synergistic businesses
    renderer.drawSynergyLines();

    // Re-clip the layer to the (possibly re-computed) street band, re-apply the
    // camera transform, and keep the always-available zoom controls in sync.
    renderer.updateStreetMapMask();
    renderer.applyStreetCamera(false);
    renderer.updateStreetZoomControls();

    // Upgrade click-targeting highlights (CG-0MUDA70FK003J8YL): the street
    // container was just rebuilt, destroying any prior overlays, so re-create
    // the eligible/ineligible business highlights whenever an upgrade is
    // pending from the hand. Hooking the rebuild (rather than the selection
    // handler) covers both the initial selection and every refreshAll().
    const pendingIdx = s.pendingHandIndex;
    const pendingCard = pendingIdx !== null ? s.state.hand?.[pendingIdx] : undefined;
    if (s.uiPhase === 'placing-from-hand' && pendingCard?.family === 'upgrade') {
      renderer.showTargetHighlights(pendingCard.id);
    }

    // Ambient pedestrian layer (MS-0MUYGFW7T00579Z1): `removeAll(true)` above
    // destroyed the layer's container along with the rest of the street, so
    // re-attach it last — on top of the roads/slots — to keep it alive across
    // refreshes. The figures are non-interactive, so they never intercept
    // slot/pan input. Presentation-only; failures are swallowed.
    //
    // This is the documented lifecycle/attach contract, and it MUST stay the
    // last step of this function (docs/game/ux-visual-audio.md § "Ambient
    // street pedestrians (reputation crowd)", MS-0MVRMI1EQ002I24K): an early
    // return, a reorder or a throwing step between `removeAll(true)` and this
    // call silently drops the crowd (no error is surfaced).
    try { s.msPedestrians?.attachToStreet?.(); } catch (_) { /* presentation-only */ }
  
}

export function drawStreetRoads(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    const lattice = s.getStreetViewLattice?.() ?? { cols: 1, rows: 1 };
    const bands: RoadBand[] = mapRoadBands(s.layout, lattice);
    renderer.drawnRoadBands = bands;
    if (bands.length === 0) return;

    const road = s.add.graphics();
    road.setName('ms-street-roads');

    // Grey road surface.
    road.fillStyle(ROAD_COLOUR, 1);
    for (const band of bands) {
      road.fillRect(band.x, band.y, band.w, band.h);
    }

    // Dashed white centre line down each road's middle.
    road.lineStyle(ROAD_MARKING_WIDTH, ROAD_MARKING_COLOUR, 1);
    for (const band of bands) {
      if (band.orientation === 'vertical') {
        const cx = band.x + band.w / 2;
        for (let y = band.y; y < band.y + band.h; y += ROAD_DASH_PERIOD) {
          road.lineBetween(cx, y, cx, Math.min(y + ROAD_DASH_LENGTH, band.y + band.h));
        }
      } else {
        const cy = band.y + band.h / 2;
        for (let x = band.x; x < band.x + band.w; x += ROAD_DASH_PERIOD) {
          road.lineBetween(x, cy, Math.min(x + ROAD_DASH_LENGTH, band.x + band.w), cy);
        }
      }
    }

    s.streetContainer.add(road);
  
}

export function drawMapSlot(renderer: MainStreetRendererContext, node: MapSlotNode): void {

    const s = renderer.scene;
    const { localX, localY, gameplayIndex } = node;

    if (gameplayIndex === null) {
      renderer.drawRevealedStreetSlot(localX, localY);
      return;
    }

    const biz = s.state.streetGrid[gameplayIndex];
    if (biz) {
      renderer.drawBusinessSlot(localX, localY, gameplayIndex, biz);
    } else {
      renderer.drawEmptySlot(localX, localY, gameplayIndex);
    }
  
}

export function drawRevealedStreetSlot(renderer: MainStreetRendererContext, x: number, y: number): void {

    const s = renderer.scene;
    const { slotW, slotH } = s.layout;
    const bg = s.add.rectangle(
      x + slotW / 2, y + slotH / 2,
      slotW, slotH, 0x2a2a1c, 0.12,
    );
    bg.setStrokeStyle(1, 0x444438, 0.5);
    s.streetContainer.add(bg);
  
}

export function createStreetPanZone(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    if (s.replayMode) return;
    const viewport = streetViewportRect(s.layout);
    const zone = s.add.zone(
      viewport.x + viewport.w / 2,
      viewport.y + viewport.h / 2,
      Math.max(1, viewport.w - 8),
      Math.max(1, viewport.h - 4),
    ).setOrigin(0.5);
    zone.setName('ms-street-pan-zone');
    s.streetContainer.add(zone);
    (s.msInputManager as any)?.attachStreetPanZone?.(zone);
  
}

export function applyStreetCamera(renderer: MainStreetRendererContext, animate = false): void {

    const s = renderer.scene;
    if (!s.streetContainer || !s.layout) return;

    renderer.installStreetMapMask();
    const target = containerTransform(s.streetCamera, s.layout);
    const reducedMotion = !!(s.settingsPanel?.reducedMotion);
    const container = s.streetContainer;

    try {
      const tweening = s.tweens?.isTweening?.(container) ?? false;
      if (animate && !reducedMotion) {
        // Restart the transition from the current framing toward the target.
        s.tweens?.killTweensOf(container);
        s.tweens.add({
          targets: container,
          scaleX: target.scale,
          scaleY: target.scale,
          x: target.x,
          y: target.y,
          duration: ZOOM_ANIMATION_MS,
          ease: 'Cubic.easeOut',
        });
      } else if (!tweening) {
        // Never interrupt an in-flight zoom tween: a re-render triggered by the
        // camera change must not snap the layer to the target mid-transition.
        container.setScale(target.scale);
        container.setPosition(target.x, target.y);
      }
    } catch (_) {
      // Presentation-only: a failed transform must never break the game loop.
    }

    renderer.updateStreetMapMask();
  
}

export function installStreetMapMask(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    if (s.streetMapMaskGraphics || !s.streetContainer) return;
    try {
      // Renderer-aware clip: `GeometryMask` on Canvas, a Mask filter on
      // WebGL (Phaser 4 dropped `setMask` for WebGL).
      s.streetMapClip = createContainerClip(s, s.streetContainer);
      s.streetMapMaskGraphics = s.streetMapClip.graphics;
      renderer.updateStreetMapMask();
    } catch (_) {
      s.streetMapMaskGraphics = null;
      s.streetMapClip = null;
    }
  
}

export function updateStreetMapMask(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    if (!s.streetMapMaskGraphics || !s.layout) return;
    const viewport = streetViewportRect(s.layout);
    try {
      s.streetMapClip?.setRect({ x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h });
    } catch (_) {
      // ignore in constrained test environments
    }
  
}

export function installStreetZoomControls(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    if (!s.hudContainer || s.replayMode) return;
    const viewport = streetViewportRect(s.layout);
    const { marketTop, marketRowH, logX } = s.layout;
    const size = 26;
    const gap = 4;
    // Position in the top-right of the map zone: right of street area,
    // left of the activity log, below the market row.
    const clusterW = size;
    const x = Math.min(viewport.x + viewport.w, logX) - 20 - clusterW;
    const y = marketTop + marketRowH + 4; // just below the market row

    const zoomOut = renderer.createZoomButton(x, y, size, '−', 'ms-zoom-out', () => s.zoomStreetOut());
    const zoomIn = renderer.createZoomButton(x, y + size + gap, size, '+', 'ms-zoom-in', () => s.zoomStreetIn());
    const zoomLabel = s.add.text(
      x + size / 2,
      y + 2 * size + gap + 4,
      '',
      { fontSize: '10px', color: '#998866', fontFamily: FONT_FAMILY },
    ).setOrigin(0.5, 0).setName('ms-zoom-label');

    try {
      s.hudContainer.add(zoomOut);
      s.hudContainer.add(zoomIn);
      s.hudContainer.add(zoomLabel);
      s.streetZoomControls = [zoomOut, zoomIn, zoomLabel];
    } catch (_) {
      // ignore UI errors in constrained test environments
    }
  
}

export function createZoomButton(renderer: MainStreetRendererContext,
    x: number,
    y: number,
    size: number,
    text: string,
    name: string,
    onClick: () => void,
  ): Phaser.GameObjects.Container {

    const s = renderer.scene;
    const container = s.add.container(x + size / 2, y + size / 2).setName(name);
    const bg = s.add.rectangle(0, 0, size, size, 0x554422, 0.85);
    bg.setStrokeStyle(1, 0xaa8855);
    const label = s.add.text(0, 0, text, {
      fontSize: '16px', fontStyle: 'bold', color: '#ffcc88', fontFamily: FONT_FAMILY,
    }).setOrigin(0.5);
    container.add(bg);
    container.add(label);
    bg.setInteractive({ useHandCursor: true });
    bg.on('pointerdown', onClick);
    bg.on('pointerover', () => bg.setStrokeStyle(2, 0xffdd44));
    bg.on('pointerout', () => bg.setStrokeStyle(1, 0xaa8855));
    return container;
  
}

export function updateStreetZoomControls(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    if (!s.hudContainer || s.replayMode) return;
    if (!s.hudContainer.getByName?.('ms-zoom-out')) renderer.installStreetZoomControls();

    const zoomOut = s.hudContainer.getByName?.('ms-zoom-out') as Phaser.GameObjects.Container | null;
    const zoomIn = s.hudContainer.getByName?.('ms-zoom-in') as Phaser.GameObjects.Container | null;
    const zoomLabel = s.hudContainer.getByName?.('ms-zoom-label') as Phaser.GameObjects.Text | null;
    const level = s.streetCamera.zoomLevel;

    try {
      renderer.setZoomButtonEnabled(zoomOut, level < MAX_ZOOM_LEVEL);
      renderer.setZoomButtonEnabled(zoomIn, level > MIN_ZOOM_LEVEL);
      zoomLabel?.setText(`${Math.round(zoomScale(level) * 100)}%`);
    } catch (_) {
      // ignore UI errors in constrained test environments
    }
  
}

export function setZoomButtonEnabled(_renderer: MainStreetRendererContext, button: Phaser.GameObjects.Container | null, enabled: boolean): void {

    if (!button) return;
    const bg = button.list?.[0] as Phaser.GameObjects.Rectangle | undefined;
    const label = button.list?.[1] as Phaser.GameObjects.Text | undefined;
    bg?.setFillStyle(0x554422, enabled ? 0.85 : 0.4);
    label?.setColor(enabled ? '#ffcc88' : '#776655');
  
}

export function refreshStreetZoomControls(renderer: MainStreetRendererContext): void {

    renderer.updateStreetZoomControls();
  
}

export function drawSynergyLines(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    const playable = s.streetPlayableLattice ?? { cols: 1, rows: 1 };
    const gridDims = playable.cols === 1 && playable.rows === 1 ? undefined : playable;
    const pairs = computeSynergyPairs(s.state.streetGrid, s.state.soldSlots ?? [], gridDims);

    // Only draw links whose endpoints are inside the viewport (culling,
    // AC4), using the rendered world-slot centres so lines cross street
    // boundaries (and the road between them) correctly (AC2).
    const centreByIndex = new Map<number, { x: number; y: number }>();
    for (const node of renderer.mapNodes()) {
      if (node.gameplayIndex === null) continue;
      centreByIndex.set(node.gameplayIndex, {
        x: node.localX + s.layout.slotW / 2,
        y: node.localY + s.layout.slotH / 2,
      });
    }

    for (const pair of pairs) {
      const from = centreByIndex.get(pair.fromIndex);
      const to = centreByIndex.get(pair.toIndex);
      if (!from || !to) continue;
      const { p1, p2, mid } = synergyLineEndpoints(pair, s.layout, { from, to });
      const color = synergyColor(pair.sharedSynergy);

      const line = s.add.graphics();
      line.lineStyle(3, color, 0.7);
      line.beginPath();
      line.moveTo(p1.x, p1.y);
      line.lineTo(p2.x, p2.y);
      line.strokePath();

      // Subtle outer glow: thicker, more transparent line, same endpoints.
      line.lineStyle(6, color, 0.2);
      line.beginPath();
      line.moveTo(p1.x, p1.y);
      line.lineTo(p2.x, p2.y);
      line.strokePath();

      s.streetContainer.add(line);

      // ── Interactive hover band (synergy-link tooltip) ───────
      // The line itself is decorative; an invisible rotated band over the
      // clipped segment makes it hoverable. It spans only the gap between the
      // two slots, so slot hover/click zones keep working everywhere except
      // immediately along the line. Skipped in replay mode and when no
      // TooltipManager exists (mirrors the business-slot tooltip guarding);
      // the `showTooltips` setting is enforced by TooltipManager itself.
      if (!s.replayMode && s.tooltipManager) {
        const info = buildSynergyLinkTooltipInfo(
          s.state.streetGrid,
          pair.fromIndex,
          pair.toIndex,
          pair.sharedSynergy,
          s.state.config,
          s.state.soldSlots ?? [],
          gridDims,
        );
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const length = Math.hypot(dx, dy);
        if (info && length > 0) {
          const hitBand = s.add.zone(mid.x, mid.y, length, SYNERGY_LINE_HIT_THICKNESS);
          hitBand.setOrigin(0.5);
          hitBand.setRotation(Math.atan2(dy, dx));
          hitBand.setName(`ms-synergy-line-zone-${pair.fromIndex}-${pair.toIndex}`);
          hitBand.setInteractive();
          hitBand.on('pointerover', () => s.tooltipManager?.show(info, mid.x, mid.y));
          hitBand.on('pointerout', () => s.tooltipManager?.hide());
          s.streetContainer.add(hitBand);
        }
      }
    }
  
}

export function mapNodes(renderer: MainStreetRendererContext): MapSlotNode[] {

    const s = renderer.scene;
    const lattice = s.streetViewLattice ?? { cols: 1, rows: 1 };
    const playable = s.streetPlayableLattice ?? { cols: 1, rows: 1 };
    return visibleMapSlots(s.streetCamera, s.layout, lattice, playable);
  
}

export function getVisibleStreetNodes(renderer: MainStreetRendererContext): MapSlotNode[] {

    return renderer.mapNodes();
  
}

export function getStreetRoadBands(renderer: MainStreetRendererContext): RoadBand[] {

    return renderer.drawnRoadBands;
  
}

export function drawBusinessSlot(renderer: MainStreetRendererContext, x: number, y: number, _index: number, biz: BusinessCard | CommunitySpaceCard): void {

    const s = renderer.scene;
    const { slotW, slotH } = s.layout;

    const renderW = Math.max(1, Math.round(slotW - 4));
    const renderH = Math.max(1, Math.round(slotH - 4));

    // Render card via shared adapter. Upgraded businesses (level > 0) get a
    // display-name variant texture so the upgraded name is baked into the card
    // image like the base name (CG-0MT24MHGZ0025O20).
    const cardContainer = s.add.container(Math.round(x + slotW / 2), Math.round(y + slotH / 2));
    mainStreetRenderCardSvg(s, cardContainer, biz.id, renderW, renderH, biz.displayName);

    // Tag the container with its slot index so the synergy-formation
    // animation (`MainStreetAnimator.animateSynergyFormation`) can find and
    // pulse the paired cards.
    cardContainer.setData('streetSlotIndex', _index);

    // Apply upgrade overlays (level badge, top-left accent, income, reputation).
    // The instance's effective totals are passed so the card face shows the
    // coins/reputation the engine actually credits (MS-0MW6H9A47001B1QT).
    renderer.applyUpgradeOverlays(
      cardContainer,
      biz,
      renderW,
      renderH,
      computeEffectiveCardValues(s.state, biz, _index),
    );

    // ── Employed-staff count badge (CG-0MU3BTTCH001E7ZD AC1) ────
    // A small corner badge on slots with employed staff; skipped on sold
    // slots so it never clashes with the SOLD overlay (AC4).
    const staff = Array.isArray((biz as { employedStaff?: unknown }).employedStaff)
      ? (biz as { employedStaff: StaffCard[] }).employedStaff
      : [];
    if (staff.length > 0 && (s.state.soldSlots ?? [])[_index] !== true) {
      const badge = s.add.rectangle(
        renderW / 2 - 12,
        renderH / 2 - 12,
        24,
        24,
        0x1a2f55,
        0.95,
      );
      badge.setStrokeStyle(1, 0xffffff, 0.8);
      cardContainer.add(badge);
      const countText = s.add.text(renderW / 2 - 12, renderH / 2 - 12, `${staff.length}`, {
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#ffffff',
        fontFamily: FONT_FAMILY,
      }).setOrigin(0.5);
      // Tag for tests/visual QA: find the count badge by data key.
      countText.setData('staffCountBadge', true);
      cardContainer.add(countText);
    }

    s.streetContainer.add(cardContainer);

    // ── Sold card dimmed overlay ────────────────────────────────
    const soldSlots: boolean[] = s.state.soldSlots ?? [];
    const isSold = soldSlots[_index] === true;
    if (isSold) {
      // Semi-transparent dark overlay to indicate sold state
      const soldOverlay = s.add.rectangle(0, 0, renderW, renderH, 0x000000, 0.5);
      cardContainer.add(soldOverlay);

      // "SOLD" text on the overlay
      const soldText = s.add.text(0, 0, 'SOLD', {
        fontSize: '16px',
        fontStyle: 'bold',
        color: '#ff4444',
        fontFamily: FONT_FAMILY,
      }).setOrigin(0.5);
      cardContainer.add(soldText);
    }

    // ── Owner-coloured outer border (F4 of MS-0MUWNTN8W006C7EF) ──
    // Every placed business/community-space card carries an outer border in
    // its owner's seat colour, so ownership reads at a glance (the human and
    // each AI seat have distinct colours; see `MainStreetSeatColours`). The
    // frame is transparent-filled, so it never obscures the card face or the
    // synergy two-tone colouring, and it is drawn last so it stays crisp on
    // a sold (dimmed) card. Single-player has no seat colour, so no border is
    // drawn and single-player visuals are unchanged.
    const ownerColour = resolveSeatColour(
      s.state,
      getSlotOwnerId(s.state, _index),
    );
    if (ownerColour) {
      const ownerBorder = s.add.rectangle(0, 0, renderW, renderH);
      ownerBorder.setStrokeStyle(OWNER_BORDER_WIDTH, seatColourToNumber(ownerColour));
      ownerBorder.setFillStyle(0x000000, 0);
      ownerBorder.setName(`ms-owner-border-${_index}`);
      // Tag for tests/visual QA: find the owner border by data key.
      ownerBorder.setData('ownerBorder', true);
      cardContainer.add(ownerBorder);
    }

    if (!s.replayMode) {
      // Tooltip hit area for this business slot
      const tooltipZone = s.add.zone(
        x + slotW / 2,
        y + slotH / 2,
        slotW,
        slotH,
      );
      tooltipZone.setOrigin(0.5);
      tooltipZone.setInteractive({ useHandCursor: true });
      // Named so tests (and QA) can address the slot's interactive zone.
      tooltipZone.setName(`ms-business-slot-zone-${_index}`);
      tooltipZone.on('pointerover', () => {
        // One composition source for the hover and the context menu
        // (MS-0MX5AGHG7002E19K): the menu's detail lines can never drift from
        // what the hover shows for this exact slot.
        const info = buildStreetBusinessTooltipInfo(s.state, _index);
        if (info === null) return;
        s.tooltipManager?.show(info, tooltipZone.x, tooltipZone.y);
      });
      tooltipZone.on('pointerout', () => {
        s.tooltipManager?.hide();
      });

      // Right-click context menu (MS-0MX5AGHG7002E19K): details-only on every
      // street card face (owned, opponent-owned and sold). The target is the
      // slot index, resolved from live state when the menu is built.
      tooltipZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (!isSecondaryButton(pointer)) return;
        showCardContextMenuAt(s, pointer, { surface: 'street', slotIndex: _index });
      });

      // Click handler for selling (only in MarketPhase, for non-sold cards)
      if (s.uiPhase === 'market' && !isSold) {
        tooltipZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
          if (!isPrimaryButton(pointer)) return;
          s.onSellCard(_index);
        });
      }

      // Move-staff destination (MS-0MUOSULQ700186PP AC2): while a relocation
      // is pending, a business click is the destination — routed through the
      // turn controller so the 1-action moveStaffCommand is charged once.
      if (s.uiPhase === 'moving-staff' && !isSold) {
        tooltipZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
          if (!isPrimaryButton(pointer)) return;
          s.onMoveStaffDestination(_index);
        });
      }

      // Upgrade hand-targeting (CG-0MUDA70FK003J8YL): while an upgrade is
      // pending, clicking a business targets it — an eligible business is
      // upgraded, an ineligible one shows illegal-move feedback and keeps the
      // upgrade selected for a retry. Mirrors the empty-slot click-to-place
      // path; the routing/eligibility logic lives in onSlotClick.
      const pendingIdx = s.pendingHandIndex;
      const pendingHandCard = pendingIdx !== null ? s.state.hand?.[pendingIdx] : undefined;
      if (s.uiPhase === 'placing-from-hand' && pendingHandCard?.family === 'upgrade') {
        tooltipZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
          if (!isPrimaryButton(pointer)) return;
          s.onSlotClick(_index);
        });
      }

      s.streetContainer.add(tooltipZone);
    }
  
}

export function applyUpgradeOverlays(renderer: MainStreetRendererContext,
    container: Phaser.GameObjects.Container,
    biz: BusinessCard | CommunitySpaceCard,
    width: number,
    height: number,
    effective?: import('../MainStreetAdjacencyScoring').EffectiveCardValues,
  ): void {

    const spec = buildUpgradeOverlaySpec(biz, width, height, effective);

    // Top-left upgrade accent (F4 of MS-0MUWNTN8W006C7EF). This replaces the
    // former full-card upgrade border: the card's outer frame now carries the
    // owner's seat colour (drawn in `drawBusinessSlot`), so upgrade state is
    // indicated here instead. Drawn before the level badge so the badge text
    // sits on top of the accent.
    if (spec.levelAccent) {
      const accent = renderer.scene.add.rectangle(
        spec.levelAccent.x + spec.levelAccent.width / 2,
        spec.levelAccent.y + spec.levelAccent.height / 2,
        spec.levelAccent.width,
        spec.levelAccent.height,
        spec.levelAccent.color,
        spec.levelAccent.alpha ?? 1,
      );
      accent.setName('ms-upgrade-accent');
      container.add(accent);
    }

    // ── Shader-style upgrade accent (MS-0MV5I4O8U001SU5J; reworked by the
    // MS-0MUWNTQ5L0075Y38 remediation) ──
    // A Canvas-compatible corner shard: a translucent diagonal gradient
    // (gold → pale → warm-white → gold) drawn as a right triangle in the
    // card's top-left quadrant, with a moving highlight band. It is
    // deliberately larger and more vivid than the former flat gold accent —
    // which sat at exactly the same spot and used the same colour, so the
    // shader was invisible (manual review: "I see no difference in the
    // upgraded cards"). It remains an *accent*, never a full-card stroke:
    // every fill stays strictly inside the top-left quadrant, so it coexists
    // with the owner-coloured outer border and never masks the right-hand
    // text column. A Phaser `Graphics` cannot paint a true gradient under
    // Canvas, so the gradient is approximated with vertical strips
    // (`sampleShaderGradient` — pure + unit-tested). The static form drawn
    // here is also the reduced-motion/replay form; the motion layer below adds
    // the gated sweep.
    if (spec.shaderEffect) {
      const fx = spec.shaderEffect;
      const halfW = width / 2;
      const halfH = height / 2;
      // Keep the shard strictly inside the top-left quadrant (0,0 = centre).
      const shardW = halfW * 0.92;
      const shardH = halfH * 0.92;
      const strips = 20;
      const effect = renderer.scene.add.graphics();

      // Integer strip edges tile without seams; the shard is a right triangle
      // (full height at the outer corner, tapering inward), with a
      // radial-ish alpha falloff so the card art stays legible beneath it.
      const xAt = (k: number): number => Math.round(-halfW + (shardW * k) / strips);

      const drawShader = (phase: number): void => {
        effect.clear();
        for (let i = 0; i < strips; i++) {
          const f = i / strips;
          const x = xAt(i);
          const stripW = xAt(i + 1) - x;
          const stripH = shardH * (1 - f);
          if (stripW <= 0 || stripH <= 0) continue;
          const taper = 1 - f * 0.7;
          const sampled = sampleShaderGradient(fx.colourStops, wrapShaderPhase(f + phase));
          effect.fillStyle(sampled.color, sampled.alpha * fx.sheenAlpha * taper);
          effect.fillRect(x, -halfH, stripW, stripH);
          // Moving highlight band, wrapping seamlessly around the gradient.
          const d = circularDistance(f, phase);
          if (d < fx.highlightBand) {
            const bandStrength = 1 - d / fx.highlightBand;
            effect.fillStyle(fx.highlightColour, fx.highlightAlpha * bandStrength * taper);
            effect.fillRect(x, -halfH, stripW, stripH);
          }
        }
      };

      drawShader(0);
      effect.setName('ms-upgrade-shader');
      container.add(effect);

      // ── Motion layer (MS-0MV5I4ONA000Z7NV) ──
      // Deterministic shimmer sweep, gated by `shouldAnimateShaderEffect` so
      // reduced motion and replay/headless keep the static gradient and create
      // no tween. The tween is killed when the card container is destroyed, so
      // refreshes never leak tweens. Purely presentational — it never touches
      // game state, transcript or replay output.
      if (
        shouldAnimateShaderEffect({
          reducedMotion: !!(renderer.scene.settingsPanel?.reducedMotion),
          replayMode: !!renderer.scene.replayMode,
        })
      ) {
        const sweep = { phase: 0 };
        const tween = renderer.scene.tweens?.add({
          targets: sweep,
          phase: 1,
          duration: fx.animationDurationMs,
          ease: fx.animationEasing,
          repeat: -1,
          onUpdate: () => drawShader(sweep.phase),
        });
        if (tween) {
          effect.setData('shaderTween', tween);
        }
        container.once('destroy', () => {
          try {
            renderer.scene.tweens?.killTweensOf(sweep);
          } catch (_) {
            /* presentation-only cleanup; never break the game loop */
          }
        });
      }
    }

    // Level badge (top-left)
    if (spec.levelBadge) {
      const lvlText = renderer.scene.add.text(
        spec.levelBadge.x,
        spec.levelBadge.y,
        spec.levelBadge.text,
        {
          fontSize: spec.levelBadge.fontSize ?? '10px',
          fontStyle: spec.levelBadge.fontStyle,
          color: spec.levelBadge.color,
          fontFamily: FONT_FAMILY,
        },
      );
      lvlText.setOrigin(0, 0);
      container.add(lvlText);
    }

    // Name overlay (top center) for upgraded cards — REMOVED per manual
    // review (CG-0MT24MHGZ0025O20): the upgraded name is now baked into the
    // card's SVG texture via a display-name variant, so it renders as part of
    // the card image exactly like the base name. No Phaser text overlay.

    // Combined cash line (centred on card, above reputation) — CG-0MTCP76MP0088TQW
    // Replaces the former separate income/cost overlays that visually overlapped.
    // Two-tone rendering (CG-0MTDMOYOL008IQVO): when `segments` is present each
    // segment is drawn as its own text object laid out left-to-right, so income
    // renders green and ongoing cost red within the same line. The group is
    // horizontally centred at spec x (originX 0.5 default).
    if (spec.cashLine) {
      const size = spec.cashLine.fontSize ?? '11px';
      const fontStyle = spec.cashLine.fontStyle;
      const fontFamily = FONT_FAMILY;
      const originY = spec.cashLine.originY ?? 0;
      const segs = spec.cashLine.segments;
      if (segs && segs.length > 0) {
        const texts = segs.map((seg) =>
          renderer.scene.add.text(0, 0, seg.text, {
            fontSize: size,
            fontStyle,
            color: seg.color ?? spec.cashLine!.color,
            fontFamily,
          }),
        );
        const totalWidth = texts.reduce((acc, t) => acc + t.width, 0);
        const originX = spec.cashLine.originX ?? 0;
        let cursorX = spec.cashLine.x - totalWidth * originX;
        for (const t of texts) {
          t.setPosition(cursorX, spec.cashLine.y);
          t.setOrigin(0, originY);
          container.add(t);
          cursorX += t.width;
        }
      } else {
        const cashText = renderer.scene.add.text(
          spec.cashLine.x,
          spec.cashLine.y,
          spec.cashLine.text,
          { fontSize: size, fontStyle, color: spec.cashLine.color, fontFamily },
        );
        cashText.setOrigin(spec.cashLine.originX ?? 0, originY);
        container.add(cashText);
      }
    }

    // Reputation text (centred below income)
    if (spec.reputationText) {
      const repText = renderer.scene.add.text(
        spec.reputationText.x,
        spec.reputationText.y,
        spec.reputationText.text,
        {
          fontSize: spec.reputationText.fontSize ?? '11px',
          fontStyle: spec.reputationText.fontStyle,
          color: spec.reputationText.color,
          fontFamily: FONT_FAMILY,
        },
      );
      repText.setOrigin(spec.reputationText.originX ?? 0, spec.reputationText.originY ?? 0);
      container.add(repText);
    }
  
}

export function updateBusinessHandSelection(renderer: MainStreetRendererContext, index: number | null): void {

    const s = renderer.scene;
    // Remove existing selection borders from all hand card sprites
    for (let i = 0; i < renderer.handView.getSprites().length; i++) {
      const sprite = renderer.handView.getSpriteAt(i);
      if (!sprite) continue;
      const container = sprite as Phaser.GameObjects.Container;
      const existing = container.getByName('hand-selection-border');
      if (existing) existing.destroy();
    }

    // Add selection border to the newly selected card (business cards only —
    // event cards are played, never placed, so they never carry a selection)
    if (index !== null && index >= 0 && index < renderer.handView.getSprites().length) {
      const card = s.state.hand?.[index];
      if (card && card.family === 'event') return;
      const sprite = renderer.handView.getSpriteAt(index);
      if (!sprite) return;
      const container = sprite as Phaser.GameObjects.Container;
      const renderW = Math.max(1, Math.round(s.layout.handCardW - 4));
      const renderH = Math.max(1, Math.round(s.layout.handCardH - 4));
      const sel = s.add.rectangle(0, 0, renderW + 4, renderH + 4, 0x88ff88, 0);
      sel.setStrokeStyle(3, 0x88ff88);
      sel.setName('hand-selection-border');
      container.add(sel);
    }
  
}

export function drawEmptySlot(renderer: MainStreetRendererContext, x: number, y: number, index: number): void {

    const s = renderer.scene;
    const { slotW, slotH } = s.layout;
    // Upgrade targeting from hand (CG-0MUDA70FK003J8YL): empty slots are NOT
    // placement targets for an upgrade (only existing businesses are), so they
    // must not render in the 'selectable' colour nor become interactive.
    const pendingIdx = s.pendingHandIndex;
    const pendingHandCard = pendingIdx !== null ? s.state.hand?.[pendingIdx] : undefined;
    const isUpgradeTargeting =
      s.uiPhase === 'placing-from-hand' && pendingHandCard?.family === 'upgrade';
    const isSelectable =
      !isUpgradeTargeting &&
      (s.uiPhase === 'placing-business' || s.uiPhase === 'placing-from-hand');
    const fillAlpha = isSelectable ? 0.4 : 0.2;
    const strokeColor = isSelectable ? 0xffdd44 : 0x555544;
    const strokeWidth = isSelectable ? 2 : 1;

    const bg = s.add.rectangle(
      x + slotW / 2, y + slotH / 2,
      slotW, slotH, 0x333322, fillAlpha,
    );
    bg.setStrokeStyle(strokeWidth, strokeColor);
    bg.setName(`ms-empty-slot-${index}`);
    s.streetContainer.add(bg);

    // Slot number (1-indexed for readability: 1-10)
    const idxText = s.add.text(x + slotW / 2, y + slotH / 2, `${index + 1}`, {
      fontSize: '18px', color: isSelectable ? '#ffdd44' : '#666655',
      fontFamily: FONT_FAMILY,
    }).setOrigin(0.5);
    s.streetContainer.add(idxText);

    // Click to place
    if (isSelectable && (s.pendingBusinessCard || s.pendingHandIndex !== null)) {
      bg.setInteractive({ useHandCursor: true });
      bg.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (!isPrimaryButton(pointer)) return;
        s.onSlotClick(index);
      });
      bg.on('pointerover', () => bg.setStrokeStyle(3, 0x44ff44));
      bg.on('pointerout', () => bg.setStrokeStyle(2, 0xffdd44));
    }
  
}
