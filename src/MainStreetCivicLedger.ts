/**
 * Main Street: Civic Ledger HUD model (MS-0MWZ7C5KG003EKSD).
 *
 * Pure, Phaser-free model behind the **Civic Ledger** HUD panel: it turns the
 * run's live storyline threads into the one row per thread the renderer draws,
 * and derives the panel's rectangle from the SLL-driven incident-queue column.
 *
 * Two invariants keep the panel honest:
 *
 * - **No duplicated arithmetic.** Remaining weeks and the stage label come from
 *   the pure fuse helpers ({@link storylineWeeksRemaining},
 *   {@link storylineThreadStage}) the engine already uses, so the HUD can never
 *   disagree with the state that drives the beat.
 * - **One row per live thread, none when idle.** Only `open` / `beat_due`
 *   threads are rows (a settled thread is a past story, not a live obligation);
 *   with no live thread the panel renders nothing at all.
 *
 * ## Where it sits
 *
 * HUD real estate is contested (see the removed always-on storyline indicator,
 * `MS-0MUYAF2AD0066XO9`), so the panel borrows the free vertical space at the
 * **bottom of the dispute-free incident-queue column** (`queueTop` ..
 * `queueTop + eventsHeight`), below the dynamic-height `Upcoming` panel and
 * above the Staff Pile. It is bottom-anchored to that zone, so it grows
 * *upward* as threads open and its bottom edge never moves.
 *
 * @module
 */

import type { StorylineThread, StorylineThreadStatus } from './MainStreetStateTypes';
import {
  STORYLINE_STAGE_CRISIS,
  STORYLINE_STAGE_WARNING,
  isStorylineThreadLive,
  storylineThreadStage,
  storylineWeeksRemaining,
  type StorylineThreadStage,
} from './MainStreetStorylineThreads';

/** Panel title shown in the panel's title bar. */
export const CIVIC_LEDGER_TITLE = 'Civic Ledger';

/** Stage labels as the player reads them (`warning` → `Warning`). */
export const CIVIC_LEDGER_STAGE_LABELS: Readonly<Record<StorylineThreadStage, string>> = {
  [STORYLINE_STAGE_WARNING]: 'Warning',
  [STORYLINE_STAGE_CRISIS]: 'Crisis',
};

/**
 * Height (px) of the panel's title bar.
 *
 * The three metrics below are deliberately tight: with an active-effect line
 * showing in the `Upcoming` panel above, the column leaves only ~55 px for the
 * worst case of three live threads. The panel is sized to fit that budget so it
 * touches — never overlaps — the panel above it.
 */
export const CIVIC_LEDGER_TITLE_H = 12;

/** Height (px) of one thread row. */
export const CIVIC_LEDGER_ROW_H = 13;

/** Padding (px) above the first row and below the last row. */
export const CIVIC_LEDGER_PAD = 2;

/** One rendered thread row. */
export interface CivicLedgerRow {
  /** The arc's `storylineId`. */
  readonly arcId: string;
  /** Human-readable arc title (falls back to the arc id when content is gone). */
  readonly arcTitle: string;
  /** Current stage, derived from the fuse position. */
  readonly stage: StorylineThreadStage;
  /** Display label for {@link stage} (`Warning` / `Crisis`). */
  readonly stageLabel: string;
  /** Weeks left before the fuse expires, from the pure fuse helper. */
  readonly weeksRemaining: number;
  /** The thread's lifecycle status (`open` or `beat_due` for a live row). */
  readonly status: StorylineThreadStatus;
}

/**
 * Builds the panel's rows: one per live thread, in thread order.
 *
 * Deterministic (thread order, never sorted by title), so the panel is stable
 * across refreshes. Titles are resolved by the caller from content (see
 * `storylinePoolTitles`), with the arc id as the fallback for a save written
 * with content that has since been removed.
 */
export function buildCivicLedgerRows(
  threads: readonly StorylineThread[],
  titlesById: ReadonlyMap<string, string>,
): CivicLedgerRow[] {
  const rows: CivicLedgerRow[] = [];
  for (const thread of threads) {
    if (!isStorylineThreadLive(thread)) continue;
    const stage = storylineThreadStage(thread.weeksElapsed, thread.fuseLength);
    rows.push({
      arcId: thread.id,
      arcTitle: titlesById.get(thread.id) ?? thread.id,
      stage,
      stageLabel: CIVIC_LEDGER_STAGE_LABELS[stage],
      weeksRemaining: storylineWeeksRemaining(thread),
      status: thread.status,
    });
  }
  return rows;
}

/** The row's right-hand meta label: `Warning · 2w`. */
export function civicLedgerRowMeta(row: CivicLedgerRow): string {
  return `${row.stageLabel} · ${row.weeksRemaining}w`;
}

/** Incident-queue column geometry the panel is derived from (SLL-driven). */
export interface CivicLedgerZone {
  /** Top edge Y of the incident-queue zone. */
  readonly queueTop: number;
  /** Height of the incident-queue zone. */
  readonly eventsHeight: number;
  /** Left edge X of the right-hand column (shared with the Activity Log). */
  readonly logX: number;
  /** Width of the right-hand column (shared with the Activity Log). */
  readonly logW: number;
}

/** A panel rectangle in screen pixels. */
export interface CivicLedgerRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Panel height for `rowCount` live threads.
 *
 * Zero when idle — the panel is not rendered at all with no live thread.
 */
export function civicLedgerPanelHeight(rowCount: number): number {
  const rows = Math.max(0, Math.floor(rowCount));
  if (rows === 0) return 0;
  return CIVIC_LEDGER_TITLE_H + rows * CIVIC_LEDGER_ROW_H + CIVIC_LEDGER_PAD * 2;
}

/**
 * Panel rectangle for `rowCount` live threads.
 *
 * Bottom-anchored to the incident-queue zone (`queueTop + eventsHeight`), so
 * the panel grows upward and its bottom edge never drifts: the Staff Pile and
 * the action row below it stay clear for any row count.
 */
export function civicLedgerPanelRect(
  zone: CivicLedgerZone,
  rowCount: number,
): CivicLedgerRect {
  const h = civicLedgerPanelHeight(rowCount);
  const bottom = zone.queueTop + zone.eventsHeight;
  return {
    x: zone.logX,
    y: bottom - h,
    w: Math.max(0, zone.logW),
    h,
  };
}
