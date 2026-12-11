/**
 * Main Street: Staff Pile rendering
 *
 * Draws the management company's own staff as a **Staff Pile**: a compact
 * horizontal fan of small card faces (newest hire at the fan's top/right) with
 * a count badge, in the bottom-right column slot above the End Turn row
 * (MS-0MWE6AULW004EATJ). Hovering the pile shows the
 * management-company-only summary tooltip (`buildStaffPileTooltip`).
 *
 * ## Contract (MS-0MWBWKZ1G006IBH2)
 *
 * - **Derived, never persisted.** The pile is rebuilt from
 *   `state.staffCards`' management-company members on every hand refresh
 *   (`selectManagementCompanyStaff` → card type via `staffCardScope`, so a
 *   hired-but-unassigned business-staff member never reaches the pile —
 *   MS-0MWEWIJGU005FWYI). There is no layout state, save field or engine
 *   command behind it.
 * - **Empty state.** No management-company staff ⇒ nothing is drawn at all (no
 *   placeholder tile) — the pile simply does not exist.
 * - **Behind the hand.** {@link STAFF_PILE_DEPTH} sits below the hand panel
 *   ({@link HAND_PANEL_DEPTH}) and every hand card, so at a wide hand the
 *   capacity row covers the pile's left edge rather than the pile covering a
 *   playable card — and hand-card input is never intercepted.
 * - **Compact fit.** The pile's strip in the right column is short, so the
 *   full card face is not required (intake MS-0MWE6AULW004EATJ): a fan of up
 *   to {@link STAFF_PILE_STACK_SIZE} small faces plus the count badge. The
 *   portrait row of the original bottom-left layout does not transfer.
 * - **Per-member hit areas, confined to the free band.** Each drawn face has
 *   its own transparent hit area (stable name
 *   `<{@link STAFF_PILE_MEMBER_HIT_PREFIX}><staffId>`) carrying that member's
 *   hover details and a secondary-button menu request that names the member by
 *   live id. A clamped band hit area sits beneath them for the aggregate pile
 *   summary tooltip and the roster left-click hand-off, so hand-card clicks,
 *   hand→street drags and market→hand drops are untouched
 *   (MS-0MX5AGKLE0087H5E). Both layers are dropped when the hand capacity row
 *   sweeps the whole zone. The pile itself carries no roster or lay-off logic
 *   (MS-0MWC9PDQY003O0XQ).
 * - **Rebuilt, not accumulated.** Like `drawHandPanel()`, every call destroys
 *   the previous pile container before drawing, so repeated refreshes cannot
 *   leak game objects.
 *
 * Import graph: depends only on `MainStreetRendererContext` (type).
 *
 * @module
 */

import { FONT_FAMILY } from '@ui';
import { mainStreetRenderCardSvg } from '@ui/Renderer/adapters/MainStreetAdapter';
import type Phaser from 'phaser';

import type { StaffCard } from '../MainStreetCards';
import { isPrimaryButton, isSecondaryButton, showCardContextMenuAt } from '../MainStreetContextMenu';
import { selectManagementCompanyStaff } from '../MainStreetStaffBuffs';
import {
  BOX_RADIUS,
  BOX_STROKE,
  HAND_SLOT_PITCH_PAD,
  PANEL_FILL,
  PANEL_FILL_ALPHA,
  PANEL_STROKE_ALPHA,
  STAFF_PILE_CARD_H,
  STAFF_PILE_CARD_W,
  STAFF_PILE_DEPTH,
  STAFF_PILE_PANEL_PAD,
  STAFF_PILE_STACK_OFFSET_X,
  STAFF_PILE_STACK_OFFSET_Y,
  STAFF_PILE_STACK_SIZE,
} from './MainStreetConstants';
import type { MainStreetRendererContext } from './MainStreetRendererContext';
import { buildStaffPileMemberTooltipInfo, buildStaffPileTooltip } from './MainStreetHudTooltips';

/** Container name for the pile (tests and QA locate it by this name). */
export const STAFF_PILE_NAME = 'ms-staff-pile';

/** Name of the pile's hover hit area. */
export const STAFF_PILE_HIT_NAME = 'ms-staff-pile-hit';

/**
 * Name prefix of a per-member face hit area (`<prefix><staffId>`).
 *
 * Stable per member, not per fan position: a repaint that reorders or rebuilds
 * the fan never renames a member's hit area, so a press resolves the member
 * the player actually saw (MS-0MX5AGKLE0087H5E AC1).
 */
export const STAFF_PILE_MEMBER_HIT_PREFIX = 'ms-staff-pile-member-';

/** Count-badge diameter (px). */
const BADGE_SIZE = 20;

/**
 * Destroy the current pile (container and every child object).
 *
 * Safe to call when no pile exists, so the draw path can start with it.
 */
export function destroyStaffPile(renderer: MainStreetRendererContext): void {
  const s = renderer.scene;
  const container = s.staffPileContainer as Phaser.GameObjects.Container | undefined;
  if (container && container.active) {
    try {
      container.destroy(true);
    } catch {
      /* already torn down */
    }
  }
  s.staffPileContainer = undefined;
  s.staffPileHitArea = undefined;
  s.staffPileMemberHitAreas = undefined;
}

/**
 * The pile zone clamped to the free band right of the hand capacity row.
 *
 * The pile now sits at the bottom-right, above the End Turn row. The hand
 * capacity row grows outward from `handCenterX`; once `maxHandSize` gets large
 * enough, its right edge sweeps beneath the pile zone. The hover hit area is
 * clamped to the free band *right* of that right edge so it can never sit over
 * a hand card slot (mirror of the original left-band clamp,
 * MS-0MWE6AULW004EATJ).
 *
 * @returns The clamps resolved from layout + live capacity; `null` when the
 *          pile zone has no area (legacy layout without the zone) or the
 *          capacity row has swept the whole zone.
 */
export function staffPileHitBounds(renderer: MainStreetRendererContext): {
  x: number;
  y: number;
  w: number;
  h: number;
} | null {
  const s = renderer.scene;
  const { staffPileX, staffPileY, staffPileW, staffPileH, handCenterX, handCardW } = s.layout;
  if (!(Number(staffPileW) > 0) || !(Number(staffPileH) > 0)) return null;

  const maxSlots = Math.max(0, Number(s.state?.maxHandSize) || 0);
  const capacityRowRight = handCenterX + (maxSlots * (handCardW + HAND_SLOT_PITCH_PAD)) / 2;
  const left = Math.max(staffPileX, capacityRowRight);
  const width = Math.max(0, staffPileX + staffPileW - left);
  if (width <= 0) return null;

  return { x: left, y: staffPileY, w: width, h: staffPileH };
}

/**
 * Draw (or clear) the Staff Pile.
 *
 * Rebuilt from `state.staffCards` on every call — the hand-refresh path calls
 * this next to `drawHandPanel()`, so hires, lay-offs and `maxHandSize` changes
 * are all reflected.
 */
export function drawStaffPile(renderer: MainStreetRendererContext): void {
  const s = renderer.scene;
  destroyStaffPile(renderer);

  const { staffPileX, staffPileY, staffPileW, staffPileH } = s.layout;
  if (!(Number(staffPileW) > 0) || !(Number(staffPileH) > 0)) return;

  const members = selectManagementCompanyStaff((s.state?.staffCards ?? []) as StaffCard[]);
  // Empty state: no management-company staff ⇒ no pile, no placeholder tile.
  if (members.length === 0) return;

  const container = s.add.container(0, 0);
  container.setName(STAFF_PILE_NAME);
  container.setDepth(STAFF_PILE_DEPTH);

  // ── Panel: the pile's visual home ───────────────────────────────
  // Same treatment as the hand panel so the bottom band reads as one
  // surface family (shared PANEL_FILL / BOX_STROKE / BOX_RADIUS tokens).
  const panel = s.add.graphics();
  panel.fillStyle(PANEL_FILL, PANEL_FILL_ALPHA);
  panel.fillRoundedRect(staffPileX, staffPileY, staffPileW, staffPileH, BOX_RADIUS);
  panel.lineStyle(1, BOX_STROKE, PANEL_STROKE_ALPHA);
  panel.strokeRoundedRect(staffPileX, staffPileY, staffPileW, staffPileH, BOX_RADIUS);
  panel.setName(`${STAFF_PILE_NAME}-panel`);
  container.add(panel);

  // ── Card-face fan: oldest of the shown slice first, newest on top ──
  // `state.staffCards` keeps hire order, so the tail is the newest hire and
  // drawing it last puts it on top of the fan.
  const shownStack = members.slice(-STAFF_PILE_STACK_SIZE);
  const stackLeft = staffPileX + STAFF_PILE_PANEL_PAD;
  const stackTop = staffPileY + STAFF_PILE_PANEL_PAD;
  shownStack.forEach((member, index) => {
    const cardContainer = s.add.container(
      stackLeft + STAFF_PILE_CARD_W / 2 + index * STAFF_PILE_STACK_OFFSET_X,
      stackTop + STAFF_PILE_CARD_H / 2 + index * STAFF_PILE_STACK_OFFSET_Y,
    );
    mainStreetRenderCardSvg(s, cardContainer, member.id, STAFF_PILE_CARD_W, STAFF_PILE_CARD_H);
    cardContainer.setData('staffPileCardId', member.id);
    container.add(cardContainer);
  });

  // ── Count badge over the top-right corner of the fan ────────────
  const topCardIndex = Math.max(0, shownStack.length - 1);
  const badgeX =
    stackLeft + STAFF_PILE_CARD_W + topCardIndex * STAFF_PILE_STACK_OFFSET_X - BADGE_SIZE / 4;
  const badgeY = stackTop + topCardIndex * STAFF_PILE_STACK_OFFSET_Y + BADGE_SIZE / 4;
  const badge = s.add.rectangle(badgeX, badgeY, BADGE_SIZE, BADGE_SIZE, 0x1a2f55, 0.95);
  badge.setStrokeStyle(1, 0xffffff, 0.8);
  badge.setName(`${STAFF_PILE_NAME}-badge`);
  container.add(badge);
  const badgeText = s.add
    .text(badgeX, badgeY, `${members.length}`, {
      fontSize: '12px',
      fontStyle: 'bold',
      color: '#ffffff',
      fontFamily: FONT_FAMILY,
    })
    .setOrigin(0.5);
  badgeText.setData('staffPileCount', members.length);
  container.add(badgeText);

  // ── Hover tooltips + click hand-off: the pile's interactions ────
  // Skipped in replay mode, matching the hand/business card tooltips, so
  // playback shows no hover or click affordances.
  //
  // Two layers, floor-first:
  //   1. the clamped band hit area — the aggregate pile summary tooltip and
  //      the roster left-click hand-off. It sits **below** the member faces, so
  //      it only receives presses on the gaps/badge/band around the fan.
  //   2. one transparent hit area per drawn face — that member's details on
  //      hover and that member's context menu on a right press; a primary press
  //      keeps opening the Company Roster, exactly as before (AC5).
  // Both are dropped when the band has no free area (capacity row swept the
  // zone), preserving the existing "never intercept a hand card" contract.
  const hitBounds = staffPileHitBounds(renderer);
  if (!s.replayMode && hitBounds) {
    /**
     * Wires the aggregate summary affordances onto one hit area: the pile
     * summary tooltip on hover, the aggregate (details-only) menu on a right
     * press, and the roster hand-off on a left press.
     */
    const wireSummaryHit = (
      summaryHit: Phaser.GameObjects.Rectangle,
      tooltipTop: number,
    ): void => {
      summaryHit.on('pointerover', () => {
        const info = buildStaffPileTooltip(s.state);
        if (!info) return;
        s.tooltipManager?.show(info, summaryHit.x, tooltipTop);
      });
      summaryHit.on('pointerout', () => {
        s.tooltipManager?.hide();
      });
      summaryHit.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        // A right press opens the pile's aggregate (details-only) summary
        // menu; it never opens the roster.
        if (isSecondaryButton(pointer)) {
          showCardContextMenuAt(s, pointer, { surface: 'staff-pile' });
          return;
        }
        if (!isPrimaryButton(pointer)) return;
        s.tooltipManager?.hide();
        renderer.onOpenCompanyRoster?.();
      });
    };

    const hit = s.add.rectangle(
      hitBounds.x + hitBounds.w / 2,
      hitBounds.y + hitBounds.h / 2,
      hitBounds.w,
      hitBounds.h,
      0x000000,
      0.001,
    );
    hit.setName(STAFF_PILE_HIT_NAME);
    hit.setInteractive({ useHandCursor: false });
    wireSummaryHit(hit, hitBounds.y);
    container.add(hit);
    s.staffPileHitArea = hit;

    const memberHits: Phaser.GameObjects.Rectangle[] = [];
    shownStack.forEach((member, index) => {
      const centerX =
        stackLeft + STAFF_PILE_CARD_W / 2 + index * STAFF_PILE_STACK_OFFSET_X;
      const centerY =
        stackTop + STAFF_PILE_CARD_H / 2 + index * STAFF_PILE_STACK_OFFSET_Y;
      const memberHit = s.add.rectangle(
        centerX,
        centerY,
        STAFF_PILE_CARD_W,
        STAFF_PILE_CARD_H,
        0x000000,
        0.001,
      );
      memberHit.setName(`${STAFF_PILE_MEMBER_HIT_PREFIX}${member.id}`);
      memberHit.setInteractive({ useHandCursor: false });
      memberHit.on('pointerover', () => {
        const info = buildStaffPileMemberTooltipInfo(s.state, member.id);
        if (!info) return;
        s.tooltipManager?.show(info, memberHit.x, memberHit.y - STAFF_PILE_CARD_H / 2);
      });
      memberHit.on('pointerout', () => {
        s.tooltipManager?.hide();
      });
      memberHit.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (isSecondaryButton(pointer)) {
          // Carry the pressed member's live id on the request — never a fan
          // index — so a repaint cannot make the menu act on the wrong member.
          showCardContextMenuAt(s, pointer, { surface: 'staff-pile', staffId: member.id });
          return;
        }
        if (!isPrimaryButton(pointer)) return;
        // A left press anywhere on the pile still opens the roster (AC5).
        s.tooltipManager?.hide();
        renderer.onOpenCompanyRoster?.();
      });
      container.add(memberHit);
      memberHits.push(memberHit);
    });
    s.staffPileMemberHitAreas = memberHits;

    // The count badge is painted above the top face, so give it its own summary
    // hit area (on top of the member faces) to keep the recorded "summary stays
    // reachable on the badge" decision true.
    const badgeHit = s.add.rectangle(
      badgeX,
      badgeY,
      BADGE_SIZE,
      BADGE_SIZE,
      0x000000,
      0.001,
    );
    badgeHit.setName(`${STAFF_PILE_NAME}-badge-hit`);
    badgeHit.setInteractive({ useHandCursor: false });
    wireSummaryHit(badgeHit, badgeY - BADGE_SIZE / 2);
    container.add(badgeHit);
  }

  s.staffPileContainer = container;
}
