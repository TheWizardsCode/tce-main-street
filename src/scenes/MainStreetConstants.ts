/**
 * MainStreetConstants -- shared layout, styling, and audio constants for Main Street.
 */

/** Background colour for Main Street (warm town feel). */
export const BG_COLOR = '#2a1f14';

// Section box styling
export const BOX_STROKE = 0x665544;
export const BOX_FILL = 0x2a1f14;
export const BOX_RADIUS = 6;

// ── Shared opaque play-panel treatment (Activity Log reference) ──────────
//
// The market box, the player-hand panel and the HUD strip all read as solid,
// self-contained sections using the Activity Log's treatment. The three
// literals below are the single authority for that treatment: promoting them
// out of the Activity Log means the panels cannot drift apart
// (MS-0MVPWQIPZ002PHPD AC7).

/** Fill colour of the opaque play panels (Activity Log reference). */
export const PANEL_FILL = 0x1a1408;

/** Fill alpha of the opaque play panels (Activity Log reference, 0.85). */
export const PANEL_FILL_ALPHA = 0.85;

/** Border alpha of the opaque play panels. */
export const PANEL_STROKE_ALPHA = 0.5;

// Base metrics are tuned for 1280x720 and scaled at runtime for narrower/taller viewports.
export const BASE_HUD_Y = 50;

/**
 * Right-hand inset (px) between the activity-log panel's left edge (`logX`)
 * and the right edge of the market/HUD bar. Single named authority so the
 * market box and the HUD strip can never disagree (CG-0MUFAIS8W0011LGQ).
 */
export const MARKET_BOX_MARGIN_PX = 20;

/** Height (px) of the HUD strip bar. */
export const HUD_BAR_HEIGHT_PX = 28;

/**
 * Horizontal offset (px) from the HUD strip's left edge where the reserved
 * Community Favour button band begins. The band holds both favour buttons
 * (`[rep→coins][coins→rep]`) between the Coins and Reputation readouts
 * (CG-0MUFAISSZ002TE1B / CG-0MUFAITED0088AGN).
 */
export const HUD_FAVOUR_BAND_OFFSET_PX = 120;

/** Height (px) of each Community Favour button inside the HUD strip. */
export const HUD_FAVOUR_BUTTON_H_PX = 24;
export const BASE_MARKET_CARD_W = 140;
export const BASE_MARKET_CARD_H = 80;
export const BASE_MARKET_ROW_GAP = 10;
export const BASE_MARKET_CARD_GAP = 12;
export const BASE_MARKET_LABEL_W = 90;
// Incident queue uses custom card size (120×69) for better panel fit
// while preserving the standard 7:4 aspect ratio of all card SVGs.
export const BASE_QUEUE_CARD_W = 120;
export const BASE_QUEUE_CARD_H = 69;
export const BASE_QUEUE_CARD_GAP = 10;

// ── Upcoming (incident queue) panel metrics ──────────────────
//
// Shared authority for the dynamic-height `Upcoming` panel, used by the
// renderer AND by the Civic Ledger geometry (MS-0MWZ7C5KG003EKSD): the ledger
// is stacked under this panel inside the same column, so the two must never
// disagree about where the panel ends.

/** Title-bar height (px) of the Upcoming panel. */
export const QUEUE_PANEL_TITLE_H = 22;

/** Inner padding (px) of the Upcoming panel. */
export const QUEUE_PANEL_PAD = 8;

/** Gap (px) between the face-down deck card and the deck count line. */
export const QUEUE_DECK_CARD_GAP = 6;

/** Height (px) of the deck-count line under the face-down deck card. */
export const QUEUE_DECK_COUNT_H = 12;

/** Height (px) of one active-effect line in the Upcoming panel. */
export const QUEUE_EFFECT_LINE_H = 16;

/** Height (px) of the active-effects section header, when any effect is shown. */
export const QUEUE_EFFECT_HEADER_H = 16;

/**
 * Height (px) of the Upcoming panel for `activeEffectCount` active effects.
 *
 * Detail listed here (not inline in the renderer) so the Civic Ledger's
 * geometry and the panel itself are derived from one formula.
 */
export function upcomingIncidentPanelHeight(
  activeEffectCount: number,
  cardH: number = BASE_QUEUE_CARD_H,
): number {
  const effects = Math.max(0, Math.floor(activeEffectCount));
  const cardAreaH = cardH + QUEUE_DECK_CARD_GAP + QUEUE_DECK_COUNT_H;
  const extraH =
    effects > 0 ? QUEUE_EFFECT_HEADER_H + effects * QUEUE_EFFECT_LINE_H : 0;
  return QUEUE_PANEL_TITLE_H + QUEUE_PANEL_PAD + cardAreaH + extraH + QUEUE_PANEL_PAD;
}

/**
 * Template id of the face-down incident-deck card back (CG-0MSXOWLHU0099QF6).
 * A static SVG asset (`svg/cards/card-back.svg`) fetched by the texture
 * manager; not a CSV card template.
 */
export const CARD_BACK_TEMPLATE = 'card-back';
// Make street slots match market placeholder size (market slots: 140x80)
export const BASE_SLOT_W = 140;
export const BASE_SLOT_H = 80;
export const BASE_SLOT_GAP = 20;
export const STREET_COLS = 5;
export const STREET_ROWS = 2;
/** Slots per street (STREET_COLS × STREET_ROWS). */
export const SLOTS_PER_STREET = STREET_COLS * STREET_ROWS;
/** Default number of street columns in the world grid (1×1 preserves legacy 10-slot behavior). */
export const STREET_GRID_COLS = 1;
/** Default number of street rows in the world grid. */
export const STREET_GRID_ROWS = 1;
/** Maximum supported grid dimensions (≥3×3 per AC). */
export const MAX_GRID_COLS = 5;
export const MAX_GRID_ROWS = 5;
export const STREET_ROW_GAP = 12;

// ── City-block roads (CG-0MT5Y1X5T001M4S6) ──────────────────
// Roads separate the street blocks so the board reads as a grid of streets in
// rows and columns rather than one solid block of plots.

/**
 * Road band thickness as a fraction of the smaller plot pitch. Both the
 * vertical and the horizontal roads use this same fraction so a road is the
 * same width whichever way it runs.
 */
export const ROAD_BAND_RATIO = 0.62;

/**
 * Road band thickness in pixels for the given plot pitches.
 *
 * @param pitchX Horizontal plot pitch (slot width + horizontal gap).
 * @param pitchY Vertical plot pitch (slot height + row gap).
 */
export function roadBandThickness(pitchX: number, pitchY: number): number {
  return Math.min(pitchX, pitchY) * ROAD_BAND_RATIO;
}

/**
 * Road band thickness for the base (scale-1) layout, in pixels. Used by the
 * SLL layout adapter to reserve room for the road ring around the street.
 */
export function baseRoadBandThickness(): number {
  return roadBandThickness(BASE_SLOT_W + BASE_SLOT_GAP, BASE_SLOT_H + STREET_ROW_GAP);
}

/** Grey road surface colour. */
export const ROAD_COLOUR = 0x4a4a4a;
/** Dashed centre-line colour painted down the middle of each road. */
export const ROAD_MARKING_COLOUR = 0xf5f5f5;
/** Width of the dashed centre line, in map-local pixels. */
export const ROAD_MARKING_WIDTH = 3;
/** Distance between the start of one dash and the next, in pixels. */
export const ROAD_DASH_PERIOD = 14;
/** Length of each dash, in pixels. */
export const ROAD_DASH_LENGTH = 8;

// ── Ambient pedestrian silhouette layer (MS-0MUYGFW7T00579Z1) ───────
// Presentation-only wander figures drawn over the street band. The layer is
// parented to the street container so it pans/clips with the map camera, and
// it uses one runtime-generated texture (no authored art). All values are in
// map-local pixels.

/** Width of the shared pedestrian silhouette texture, in map-local px. */
export const PEDESTRIAN_SILHOUETTE_W = 12;
/** Height of the shared pedestrian silhouette texture, in map-local px. */
export const PEDESTRIAN_SILHOUETTE_H = 22;
/** Pedestrian walk speed, in map-local px per second. */
export const PEDESTRIAN_WALK_SPEED = 22;
/** Inset from the street viewport band to the pedestrian wander area, in px. */
export const PEDESTRIAN_STREET_PADDING = 6;
/** Vertical bob amplitude (px) applied to walking figures. */
export const PEDESTRIAN_BOB_AMPLITUDE = 1.5;
/** Vertical bob rate, in radians per second. */
export const PEDESTRIAN_BOB_RATE = 8;
/** Texture key for the runtime-generated shared silhouette texture. */
export const PEDESTRIAN_TEXTURE_KEY = 'ms-pedestrian-silhouette';
/**
 * Fade duration (ms) for reconciling the live crowd: a spawn fades the figure
 * in and a removal fades it out before the image is destroyed
 * (MS-0MUYGFWKG008GUA5).
 */
export const PEDESTRIAN_FADE_MS = 220;
/**
 * Extra capture margin (map-local px) around a business cell within which a
 * road-walking pedestrian may decide to step off the road and enter the shop
 * (MS-0MUZ4WB290024ZGQ).
 */
export const PEDESTRIAN_SHOP_CAPTURE_PAD = 4;
/**
 * Minimum fraction of the live crowd that must be inside occupied cells by
 * the reputation income phase (MS-0MUZ4WB290024ZGQ). Enforced
 * deterministically at phase time; presentation-only.
 */
export const PEDESTRIAN_MIN_SHOP_RATIO = 0.25;
/**
 * Speed multiplier applied while a pedestrian walks deliberately into a shop
 * or off the block (MS-0MUZ6CGSV002WTYM), so the walk reads as purposeful.
 */
export const PEDESTRIAN_ENTER_SPEED_MULTIPLIER = 1.5;
/**
 * How far past the block bounds a leaving pedestrian walks before the layer
 * removes it off-screen (MS-0MUZ6CGSV002WTYM), in map-local px.
 */
export const PEDESTRIAN_OFF_BLOCK_MARGIN = 60;
// Make hand slot match placeholder size as requested
export const BASE_HAND_CARD_W = 140;
export const BASE_HAND_CARD_H = 80;

/**
 * Horizontal padding (px) added to `handCardW` to form the hand row's slot
 * pitch (`handCardW + 8`). Single authority for both the `HandView` spacing
 * and the persistent hand panel's width, so the panel always covers the full
 * capacity row however wide it gets (MS-0MVPWQIPZ002PHPD AC4).
 */
export const HAND_SLOT_PITCH_PAD = 8;

/** Padding (px) between the hand cards and the hand panel's edges. */
export const HAND_PANEL_PAD = 6;

// ── Staff Pile presentation constants ──────────────────────────
// Layout authority drives position; these constants control the internal
// layout of the staff pile (a compact horizontal fan of card faces plus a
// count badge) once the zone bounds are known. The pile lives in the
// bottom-right column slot above the End Turn row (MS-0MWE6AULW004EATJ), so
// the strip is short and the representation is deliberately compact.

/** Display depth of the staff pile panel (below hand panel's −100). */
export const STAFF_PILE_DEPTH = -200;

/** Number of card slots in the fanned card display of the staff pile. */
export const STAFF_PILE_STACK_SIZE = 3;

/** Card width (px) inside the staff pile stack display. */
export const STAFF_PILE_CARD_W = 20;

/** Card height (px) inside the staff pile stack display. */
export const STAFF_PILE_CARD_H = 24;

/** Horizontal offset (px) between fanned cards in the staff pile. */
export const STAFF_PILE_STACK_OFFSET_X = 10;

/** Vertical offset (px) between stacked cards in the staff pile. */
export const STAFF_PILE_STACK_OFFSET_Y = 0;

/** Horizontal padding (px) inside the staff pile panel edges. */
export const STAFF_PILE_PANEL_PAD = 4;

/**
 * Display depth of the persistent hand panel (MS-0MVPWQIPZ002PHPD AC3).
 *
 * `HandView` gives the ghost capacity outlines negative depths
 * (`index - 0.5 - count` for slots beyond the current card run), so the panel
 * must sit below every hand-layer object to stay behind the cards *and* the
 * ghosts. The panel is also geometrically confined to the hand band, below the
 * street plot and its bottom road band, so it never overlaps the street/road
 * layer it renders underneath.
 */
export const HAND_PANEL_DEPTH = -100;

/** Display-object name of the persistent hand panel (observable contract). */
export const HAND_PANEL_NAME = 'ms-hand-panel';

// ── Main Street SFX keys (logical keys used by SoundManager)
// All SFX keys use the standard `sfx-` prefix — no game-specific prefix.
// See docs/SFX_CONVENTION.md for the naming convention.
import { COMMON_SFX_KEYS } from '@core-engine/SoundManager';

export const SFX_KEYS = {
  DEAL: 'sfx-deal',
  MOVE_LOOP: 'sfx-move-loop',
  PLACE: 'sfx-place',
  DISCARD: 'sfx-discard',
  COIN_POP: 'sfx-coin-pop',
  INCOME_POSITIVE: 'sfx-income-positive',
  INCOME_NEGATIVE: 'sfx-income-negative',
  INCOME_NEUTRAL: 'sfx-income-neutral',
  CLICK: COMMON_SFX_KEYS.UI_CLICK,
  BG_LOOP: 'sfx-bg-loop',
  BUSINESS_START: 'sfx-business-start',
  BUSINESS_END: 'sfx-business-end',
  UPGRADE_START: 'sfx-upgrade-start',
  UPGRADE_END: 'sfx-upgrade-end',
  EVENT_CHEER: 'sfx-event-cheer',
  CELEBRATE: 'sfx-challenge-complete',
  ILLEGAL_MOVE: COMMON_SFX_KEYS.ILLEGAL_MOVE,
  // Game-over fanfare/sting — convention keys documented in
  // docs/SFX_CONVENTION.md; WAVs live in the shared default audio dir
  // (`assets/audio/default/game-win.wav` / `game-lost.wav`).
  GAME_WIN: 'sfx-game-win',
  GAME_LOST: 'sfx-game-lost',
} as const;

// Activity Log panel layout
export const LOG_TITLE_H = 22;
export const LOG_PAD = 8;
export const LOG_FONT_SIZE = 13;
export const LOG_LINE_H = 18;
export const LOG_SCROLL_SPEED = 24;

/**
 * Height of the Activity Log filter-controls row (epic MS-0MW1ZGM1F0010DQW).
 *
 * A compact row beneath the title bar, only present in competitive play
 * (2+ seats). `refreshLog` reserves this strip in `visibleH` when the row is
 * shown (`shouldShowLogFilterControls`), so scroll bounds stay correct once
 * the controls child renders it; single-player / tutorial hide the row and
 * consume no vertical space. The controls child derives its layout from this
 * constant rather than hard-coded panel coordinates.
 */
export const LOG_FILTER_ROW_H = 26;

/**
 * Height of each Activity Log filter-control button (MS-0MW3PFSMB002EIY6).
 * Smaller than the row so the buttons sit centred inside it with a small
 * breathing margin; never a hard-coded panel coordinate — the row's vertical
 * placement is derived from `LOG_FILTER_ROW_H` + `LOG_TITLE_H`.
 */
export const LOG_FILTER_BTN_H = 18;

/** Horizontal padding (px) between the Activity Log panel edge and the filter buttons. */
export const LOG_FILTER_ROW_PAD_X = 6;

/** Gap (px) between adjacent filter buttons. */
export const LOG_FILTER_BTN_GAP = 4;

/**
 * Empty-state message rendered when a log filter matches no entries (even
 * shared/turn-level ones), so a filtered log is never blank.
 */
export const LOG_EMPTY_FILTER_MESSAGE = 'No activity for this filter';

// Log entry colors by type
export const LOG_COLORS: Record<string, string> = {
  gain: '#44ff44',
  loss: '#ff4444',
  neutral: '#ccbbaa',
  'turn-header': '#ffdd44',
};

// ── Drag-and-drop transfer animation timing ──────────────────
// The drag-and-drop buy path derives its transfer duration from the
// distance between the drop location and the target slot centre, so a card
// released next to its slot settles into place quickly instead of taking
// the fixed 1500ms market→slot flight used by click/AI flows.
// See `computeDragTransferDuration` below (CG-0MST2LS3E004BTPO).
export const DRAG_TRANSFER_MS_PER_PX = 4;
export const DRAG_TRANSFER_DURATION_MIN_MS = 250;
export const DRAG_TRANSFER_DURATION_MAX_MS = 1500;

/**
 * Compute the transfer-animation duration (ms) for a drag-and-drop
 * placement from the drop-to-slot distance in pixels.
 *
 * Pure function (no Phaser dependency) so it is unit-testable headless:
 * returns `clamp(distance * DRAG_TRANSFER_MS_PER_PX, MIN, MAX)`. A card
 * dropped almost directly on its slot still gets a brief animated transfer
 * (the minimum), and the duration never exceeds the fixed 1500ms default
 * used by the non-drag transfer flows.
 */
export function computeDragTransferDuration(distancePx: number): number {
  const raw = distancePx * DRAG_TRANSFER_MS_PER_PX;
  return Math.min(DRAG_TRANSFER_DURATION_MAX_MS, Math.max(DRAG_TRANSFER_DURATION_MIN_MS, raw));
}

/**
 * Duration (ms) of the street-map zoom transition (CG-0MTH9OVMC001V44E).
 * Skipped entirely under reduced motion, which applies the new zoom framing
 * immediately.
 */
export const ZOOM_ANIMATION_MS = 220;

// Challenge Tracker panel layout
export const CHALLENGE_LINE_H = 20;
export const CHALLENGE_PAD = 6;
export const CHALLENGE_TITLE_H = 20;

export interface SceneLayout {
  gameW: number;
  gameH: number;
  hudY: number;
  marketTop: number;
  marketRowH: number;
  marketRowGap: number;
  marketCardW: number;
  marketCardH: number;
  marketCardGap: number;
  marketLabelW: number;
  queueTop: number;
  queueCardW: number;
  queueCardH: number;
  queueCardGap: number;
  queueLabelW: number;
  eventsHeight: number;
  streetTop: number;
  slotW: number;
  slotH: number;
  slotGap: number;
  streetX: number;
  streetRowGap: number;
  streetCols: number;
  handY: number;
  handX: number;
  handCenterX: number;
  handCardW: number;
  handCardH: number;
  actionY: number;
  actionButtonH: number;
  actionButtonW: number;
  smallButtonW: number;
  /** Left-edge X of the coins-to-rep Community Favour button (SLL-driven). */
  favourCoinsToRepX: number;
  /** Left-edge X of the rep-to-coins Community Favour button (SLL-driven). */
  favourRepToCoinsX: number;
  /** Width of each Community Favour button. */
  favourButtonW: number;
  /** Height of each Community Favour button. */
  favourButtonH: number;
  /** Left edge X of the market background box (SLL-derived). */
  marketLeft: number;
  /** Right edge X of the market background box (SLL-derived). */
  marketRight: number;
  /** Left edge X of the HUD strip bar (aligned to `marketLeft`). */
  hudLeft: number;
  /** Right edge X of the HUD strip bar (aligned to `marketRight`). */
  hudRight: number;
  /** Width of the HUD strip bar (`hudRight - hudLeft`). */
  hudWidth: number;
  /** Left edge X of the reserved Community Favour button band in the HUD strip. */
  favourBandLeft: number;
  /** Right edge X of the reserved Community Favour button band in the HUD strip. */
  favourBandRight: number;
  /** X/Y of the staff-applicant overlay centre (SLL applicantOverlay zone). */
  applicantCenterX: number;
  applicantCenterY: number;
  /** Left edge X of the staff pile zone (SLL staffPile zone). */
  staffPileX: number;
  /** Top edge Y of the staff pile zone (SLL staffPile zone). */
  staffPileY: number;
  /** Width of the staff pile zone (SLL-driven). */
  staffPileW: number;
  /** Height of the staff pile zone (SLL-driven). */
  staffPileH: number;
  challengeX: number;
  challengeY: number;
  challengeW: number;
  logX: number;
  logY: number;
  logW: number;
  logH: number;
}

// ── Transient feedback toast (MS-0MVRDBD3P0026CXH) ──────────
//
// Readability contract for the feedback channel in `MainStreetFeedback.ts`:
// the toast fades/scales in, holds fully opaque for `words × 500 ms`, then
// fades out. It renders above every Main Street layer (hand cards 0…n, hand
// panel −100, action row 100, overlays 200–201, stats 900–950, HUD 1000,
// stats button 1100) and its anchor is lifted clear of the hand-card band.

/** Depth of the transient feedback toast — above every Main Street layer. */
export const FEEDBACK_TOAST_DEPTH = 3000;

/** Fade/scale-in duration (ms) of the feedback toast. */
export const FEEDBACK_TOAST_FADE_IN_MS = 160;

/** Fade-out duration (ms) of the feedback toast. */
export const FEEDBACK_TOAST_FADE_OUT_MS = 300;

/** Fully-opaque hold per whitespace-delimited word (ms). */
export const FEEDBACK_WORD_HOLD_MS = 500;

/** Gap (px) between the top of the hand-card band and the toast anchor. */
export const FEEDBACK_TOAST_MARGIN_PX = 20;

/** Maximum wrap width (px) of the feedback toast on wide viewports. */
export const FEEDBACK_TOAST_MAX_WIDTH = 720;

/**
 * Legacy HUD coin-flight destination fallback (MS-0MUYT57J80021CWW): the
 * approximate coordinate used ONLY before the first HUD render publishes the
 * live coin-number anchor (`scene.hudCoinAnchor`). Kept as a single shared
 * source so `MainStreetAnimator*` never hard-codes flight destinations.
 */
export function hudCoinFallback(layout: SceneLayout): { x: number; y: number } {
  return { x: layout.gameW * 0.25 + 70, y: layout.hudY };
}

/**
 * Legacy HUD reputation-flight destination fallback
 * (MS-0MUYT57J80021CWW): used only before the first HUD render publishes
 * the live reputation-number anchor (`scene.hudRepAnchor`).
 */
export function hudRepFallback(layout: SceneLayout): { x: number; y: number } {
  return { x: layout.gameW * 0.5, y: layout.hudY };
}

/**
 * Vertical lift (px) of the competitive scoreboard's row baseline above the HUD
 * strip's centre line (`hudY`): the row text is drawn at
 * `hudY - HUD_BAR_HEIGHT_PX / 2 - HUD_SEAT_ROW_OFFSET_PX` with origin
 * `(0.5, 1)`, i.e. its centre x / baseline y. Shared by the renderer and
 * {@link hudSeatFallback} so the pre-render fallback always lands on the
 * rendered row (MS-0MW083MAN004JSCH).
 */
export const HUD_SEAT_ROW_OFFSET_PX = 4;

/**
 * Seat count assumed by {@link hudSeatFallback} consumers when the live roster
 * size (`state.playerCount` / `state.players.length`) is unknown
 * (MS-0MW083O38005B22F). It is the largest roster the game offers — the human
 * seat plus `MAX_AI_OPPONENTS` (3) AI seats (see
 * `MainStreetNewGameSelection`) — so a per-owner flight resolved before the
 * first scoreboard render still lands on a distinct cell inside the HUD strip
 * band instead of clamping onto another seat's cell.
 *
 * A known roster size always wins over this constant: the fallback then lands
 * exactly on the cell the renderer will draw for that roster.
 */
export const HUD_FALLBACK_SEAT_COUNT = 4;

/**
 * Pre-render fallback for a competitive seat's flight anchor
 * (MS-0MW083MAN004JSCH, parent MS-0MVWNS9L7007CTK9 AC3 / AC6(b)) — the
 * per-seat counterpart of `hudCoinFallback` / `hudRepFallback`.
 *
 * Returns the **same** cell `renderCompetitiveScoreboard` publishes into
 * `scene.hudSeatAnchors` for that seat: the centre of seat `seatIndex`'s cell
 * in the evenly-divided HUD strip band (`hudLeft`..`hudLeft + hudWidth`) at the
 * shared row baseline. Consumers use it only when no anchor has been published
 * yet (the first frame, or before the scoreboard has rendered) — the live map
 * always wins once it exists.
 *
 * Deterministic and total: `seatIndex` is clamped into `0..seatCount - 1` (and
 * `seatCount` to at least 1) so a stale or out-of-range owner id still resolves
 * a cell **inside** the strip band instead of a coordinate off the HUD. A
 * partially-populated layout (a test double, or a layout captured before the
 * HUD strip geometry was derived) degrades to the viewport width starting at
 * `0` rather than resolving a non-finite coordinate.
 *
 * The AI "bank" is deliberately the seat's own summary row for now
 * (MS-0MW083MAN004JSCH): this helper is the swappable seam a real AI bank
 * replaces later, without animator changes.
 */
export function hudSeatFallback(
  layout: SceneLayout,
  seatIndex: number,
  seatCount: number,
): { x: number; y: number } {
  const count = Math.max(1, Math.floor(seatCount));
  const index = Math.min(Math.max(0, Math.floor(seatIndex)), count - 1);
  const left = Number.isFinite(layout.hudLeft) ? layout.hudLeft : 0;
  const width = Number.isFinite(layout.hudWidth) ? layout.hudWidth : layout.gameW;
  const colWidth = width / count;
  return {
    x: left + colWidth * index + colWidth / 2,
    y: layout.hudY - HUD_BAR_HEIGHT_PX / 2 - HUD_SEAT_ROW_OFFSET_PX,
  };
}
