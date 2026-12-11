/**
 * Main Street: Civic Ledger HUD model (MS-0MWZ7C5KG003EKSD)
 *
 * Unit coverage for the Phaser-free model behind the Civic Ledger panel:
 *
 * - **AC1 (data)** — one row per **live** thread, in thread order, and no rows
 *   at all when nothing is live.
 * - **AC2** — the row's remaining weeks and stage come from the pure fuse
 *   helpers (no duplicated arithmetic in the renderer): every fuse position
 *   asserts equality with `storylineWeeksRemaining` / `storylineThreadStage`.
 * - **AC4 (geometry)** — the panel is bottom-anchored to the incident-queue
 *   zone, so it never reaches the Staff Pile / action row below it, and it
 *   starts below the `Upcoming` panel at the reference layout.
 * - Tooltip copy names the stage, the remaining fuse and what expiry does.
 *
 * @module
 */
import { describe, expect, it } from 'vitest';

import type { StorylineThread } from '../../src/MainStreetStateTypes';
import {
  CIVIC_LEDGER_PAD,
  CIVIC_LEDGER_ROW_H,
  CIVIC_LEDGER_TITLE_H,
  buildCivicLedgerRows,
  civicLedgerPanelHeight,
  civicLedgerPanelRect,
  civicLedgerRowMeta,
  type CivicLedgerZone,
} from '../../src/MainStreetCivicLedger';
import {
  STORYLINE_STAGE_CRISIS,
  STORYLINE_STAGE_WARNING,
  storylineThreadStage,
  storylineWeeksRemaining,
} from '../../src/MainStreetStorylineThreads';
import { upcomingIncidentPanelHeight } from '../../src/scenes/MainStreetConstants';
import { computeMainStreetLayoutWithSll } from '../../src/scenes/MainStreetLayoutAdapter';
import { buildCivicLedgerTooltip } from '../../src/scenes/MainStreetHudTooltips';

/** A live thread with an explicit fuse position. */
function thread(
  id: string,
  weeksElapsed: number,
  fuseLength = 3,
  status: StorylineThread['status'] = 'open',
): StorylineThread {
  return {
    id,
    stage: storylineThreadStage(weeksElapsed, fuseLength),
    openedWeek: 10,
    fuseLength,
    weeksElapsed,
    status,
  };
}

const TITLES = new Map([
  ['storyline-tax', 'Tax Troubles'],
  ['storyline-health', 'Public Health Crisis'],
  ['storyline-economy', 'Economic Downturn'],
]);

describe('Civic Ledger rows — one per live thread', () => {
  it('renders a row per live thread in thread order', () => {
    const rows = buildCivicLedgerRows(
      [thread('storyline-tax', 0), thread('storyline-health', 2)],
      TITLES,
    );
    expect(rows.map((row) => row.arcId)).toEqual(['storyline-tax', 'storyline-health']);
    expect(rows.map((row) => row.arcTitle)).toEqual(['Tax Troubles', 'Public Health Crisis']);
    expect(rows.map((row) => row.stageLabel)).toEqual(['Warning', 'Crisis']);
    expect(rows.map((row) => row.weeksRemaining)).toEqual([3, 1]);
  });

  it('shows nothing when no thread is live', () => {
    expect(buildCivicLedgerRows([], TITLES)).toEqual([]);
    // Resolved and burned-out threads are past stories, not live obligations.
    expect(
      buildCivicLedgerRows(
        [thread('storyline-tax', 3, 3, 'resolved'), thread('storyline-health', 3, 3, 'burned_out')],
        TITLES,
      ),
    ).toEqual([]);
  });

  it('keeps a due-beat thread as a live row (fuse run out, beat pending)', () => {
    const rows = buildCivicLedgerRows([thread('storyline-tax', 3, 3, 'beat_due')], TITLES);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.stage).toBe(STORYLINE_STAGE_CRISIS);
    expect(civicLedgerRowMeta(rows[0]!)).toBe('Crisis · 0w');
  });

  it('falls back to the arc id when the content title is gone', () => {
    const rows = buildCivicLedgerRows([thread('storyline-removed', 1)], TITLES);
    expect(rows[0]!.arcTitle).toBe('storyline-removed');
  });
});

describe('AC2 — remaining weeks and stage come from the pure fuse helpers', () => {
  it('matches storylineWeeksRemaining and storylineThreadStage for every fuse position', () => {
    const cases: Array<{ elapsed: number; fuse: number }> = [
      { elapsed: 0, fuse: 3 },
      { elapsed: 1, fuse: 3 },
      { elapsed: 2, fuse: 3 },
      { elapsed: 3, fuse: 3 },
      { elapsed: 0, fuse: 2 },
      { elapsed: 1, fuse: 2 },
      { elapsed: 0, fuse: 1 },
      { elapsed: 4, fuse: 2 },
    ];
    for (const { elapsed, fuse } of cases) {
      const live = thread('storyline-tax', elapsed, fuse);
      const row = buildCivicLedgerRows([live], TITLES)[0]!;
      expect(row.weeksRemaining, `weeks for ${elapsed}/${fuse}`).toBe(
        storylineWeeksRemaining(live),
      );
      expect(row.stage, `stage for ${elapsed}/${fuse}`).toBe(
        storylineThreadStage(elapsed, fuse),
      );
      expect(row.stageLabel).toBe(row.stage === STORYLINE_STAGE_CRISIS ? 'Crisis' : 'Warning');
    }
  });
});

describe('AC4 — panel geometry never overlaps the neighbouring HUD elements', () => {
  const layout = computeMainStreetLayoutWithSll();
  const zone: CivicLedgerZone = {
    queueTop: layout.queueTop,
    eventsHeight: layout.eventsHeight,
    logX: layout.logX,
    logW: layout.logW,
  };

  it('is bottom-anchored to the incident-queue column', () => {
    expect(civicLedgerPanelHeight(0)).toBe(0);
    expect(civicLedgerPanelHeight(3)).toBe(
      CIVIC_LEDGER_TITLE_H + 3 * CIVIC_LEDGER_ROW_H + 2 * CIVIC_LEDGER_PAD,
    );

    const rect = civicLedgerPanelRect(zone, 3);
    expect(rect.x).toBe(layout.logX);
    expect(rect.w).toBe(layout.logW);
    expect(rect.y + rect.h).toBe(layout.queueTop + layout.eventsHeight);
  });

  it('stays above the Staff Pile and the action row for the maximum row count', () => {
    // The run's arc pool is capped at three (`STORYLINE_POOL_SIZE`), so three
    // rows is the panel's worst case.
    const rect = civicLedgerPanelRect(zone, 3);
    expect(rect.y + rect.h).toBeLessThanOrEqual(layout.staffPileY);
    expect(rect.y + rect.h).toBeLessThan(layout.actionY);
    // And clear of the Activity Log above (which ends where challenges begin).
    expect(rect.y).toBeGreaterThan(layout.logY + layout.logH);
  });

  it('starts below the Upcoming panel for zero or one active effect', () => {
    const rect = civicLedgerPanelRect(zone, 3);
    const upcomingBottom = layout.queueTop + upcomingIncidentPanelHeight(0);
    expect(rect.y).toBeGreaterThan(upcomingBottom);
    // One active-effect line is the column's realistic crowding case: the
    // panel is sized to touch (never overlap) the Upcoming panel there.
    expect(rect.y).toBeGreaterThanOrEqual(layout.queueTop + upcomingIncidentPanelHeight(1));
  });
});

describe('row tooltip copy', () => {
  it('explains the stage, the remaining fuse and what expiry does', () => {
    const row = buildCivicLedgerRows([thread('storyline-tax', 2)], TITLES)[0]!;
    const tooltip = buildCivicLedgerTooltip(row);
    expect(tooltip).toContain('Civic Ledger — Tax Troubles');
    expect(tooltip).toContain('Stage: Crisis');
    expect(tooltip).toContain('1 week left on the fuse');
    expect(tooltip).toContain('burns out');
  });

  it('switches to the expired wording when the fuse has run out', () => {
    const row = buildCivicLedgerRows([thread('storyline-tax', 3, 3, 'beat_due')], TITLES)[0]!;
    const tooltip = buildCivicLedgerTooltip(row);
    expect(tooltip).toContain('The fuse has run out');
    expect(tooltip).not.toContain('0 weeks left');
  });

  it('keeps the warning wording while the fuse is still running', () => {
    const row = buildCivicLedgerRows([thread('storyline-tax', 0)], TITLES)[0]!;
    const tooltip = buildCivicLedgerTooltip(row);
    expect(tooltip).toContain('Stage: Warning');
    expect(tooltip).toContain('3 weeks left on the fuse');
    expect(tooltip).toContain('escalates to Crisis');
    expect(row.stage).toBe(STORYLINE_STAGE_WARNING);
  });
});
