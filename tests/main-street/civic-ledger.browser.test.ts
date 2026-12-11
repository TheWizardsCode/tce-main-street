/**
 * Main Street: Civic Ledger HUD panel (browser, MS-0MWZ7C5KG003EKSD)
 *
 * Boots a real Phaser game and verifies the panel the player sees:
 *
 *  - **AC1** — one row per live storyline thread, carrying the arc name, the
 *    stage label and the remaining weeks; the panel is not rendered at all
 *    when no thread is live.
 *  - **AC4** — the panel sits inside the incident-queue column without
 *    overlapping the neighbouring HUD elements (Activity Log, Challenges,
 *    the drawn `Upcoming` panel, the Staff Pile and the action row) at the
 *    reference viewport.
 *  - **AC6** — competitive play is explicitly single-player-only for this
 *    panel (the documented decision), asserted here.
 *
 * NOTE: browser tests are excluded from the `unit` project; this file is
 * exercised by the browser profile and the `main-street-renderer-hud-layout`
 * changed-scope group.
 *
 * @module tests/main-street/civic-ledger.browser
 */
import { afterEach, describe, expect, it } from 'vitest';
import Phaser from 'phaser';

import { waitForCondition } from '@core-tests/helpers/waitForCondition';
import { waitForScene } from '@core-tests/helpers/waitForScene';
import type { StorylineThread } from '../../src/MainStreetStateTypes';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function liveThread(id: string, weeksElapsed: number, fuseLength = 3): StorylineThread {
  return {
    id,
    stage: weeksElapsed >= fuseLength - 1 ? 'crisis' : 'warning',
    openedWeek: 10,
    fuseLength,
    weeksElapsed,
    status: 'open',
  };
}

async function bootGame(): Promise<Phaser.Game> {
  let container = document.getElementById('game-container');
  if (container) container.remove();

  container = document.createElement('div');
  container.id = 'game-container';
  document.body.appendChild(container);

  const { createMainStreetGame } = await import('../../src/createMainStreetGame');
  const game = createMainStreetGame();
  await waitForScene(game, 'MainStreetScene');
  // The boot flow settles on the first MarketPhase; inject state only after it
  // lands so an asynchronous campaign load cannot discard it.
  await waitForCondition(() => {
    const scene = game.scene.getScene('MainStreetScene') as any;
    return Boolean(scene?.state?.phase === 'MarketPhase');
  }, { timeoutMs: 20_000, label: 'first MarketPhase' });
  return game;
}

function destroyGame(game: Phaser.Game | null): void {
  if (game) game.destroy(true, false);
  const container = document.getElementById('game-container');
  if (container) container.remove();
}

/** Texts inside the Civic Ledger container, by game-object name. */
function ledgerTexts(scene: any, name: string): Phaser.GameObjects.Text[] {
  const list: Phaser.GameObjects.GameObject[] = scene.civicLedgerContainer?.list ?? [];
  return list.filter(
    (child): child is Phaser.GameObjects.Text =>
      child instanceof Phaser.GameObjects.Text && child.name === name,
  );
}

/** Absolute bounds of a scene container (empty bounds collapse to the origin). */
function containerBounds(container: Phaser.GameObjects.Container | undefined): Rect {
  if (!container) return { x: 0, y: 0, w: 0, h: 0 };
  const bounds = (container as unknown as {
    getBounds(): { x: number; y: number; width: number; height: number };
  }).getBounds();
  return { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height };
}

function overlaps(a: Rect, b: Rect): boolean {
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe('Civic Ledger HUD panel (browser)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    try { (window as any).localStorage?.clear(); } catch (_) { /* ignore */ }
    destroyGame(game);
    game = null;
  });

  it('renders one row per live thread and hides entirely when idle', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as any;

    // Idle: no live thread → no panel, no rows.
    scene.state.storylineThreads = [];
    scene.refreshAll();
    expect(scene.civicLedgerContainer.visible).toBe(false);
    expect(ledgerTexts(scene, 'civic-ledger-row')).toHaveLength(0);

    // Two live threads: a warning-stage arc and a crisis-stage arc.
    scene.state.storylineThreads = [
      liveThread('storyline-tax', 0),
      liveThread('storyline-health', 2),
    ];
    scene.refreshAll();
    await waitForCondition(() => ledgerTexts(scene, 'civic-ledger-row').length === 2, {
      timeoutMs: 5_000,
      label: 'two Civic Ledger rows',
    });

    expect(scene.civicLedgerContainer.visible).toBe(true);
    expect(ledgerTexts(scene, 'civic-ledger-title')[0]!.text).toBe('Civic Ledger (2)');

    const names = ledgerTexts(scene, 'civic-ledger-row').map((text) => text.text);
    expect(names).toEqual(['Tax Troubles', 'Public Health Crisis']);

    const meta = ledgerTexts(scene, 'civic-ledger-row-meta').map((text) => text.text);
    expect(meta).toEqual(['Warning · 3w', 'Crisis · 1w']);

    // Remaining weeks come from the pure fuse helper, not a second calculation.
    const rows = ledgerTexts(scene, 'civic-ledger-row');
    expect(rows[0]!.getData('weeksRemaining')).toBe(3);
    expect(rows[1]!.getData('weeksRemaining')).toBe(1);
    expect(rows[1]!.getData('stage')).toBe('crisis');

    // Settled threads are not live: the panel disappears again.
    scene.state.storylineThreads = [
      { ...liveThread('storyline-tax', 3), status: 'resolved', outcome: 'Pay it' },
    ];
    scene.refreshAll();
    expect(scene.civicLedgerContainer.visible).toBe(false);
    expect(ledgerTexts(scene, 'civic-ledger-row')).toHaveLength(0);
  });

  it('does not overlap the surrounding HUD elements at the reference viewport', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as any;

    // Worst case: the run's whole arc pool live at once (three rows).
    scene.state.storylineThreads = [
      liveThread('storyline-tax', 0),
      liveThread('storyline-health', 1),
      liveThread('storyline-economy', 2),
    ];
    scene.refreshAll();
    await waitForCondition(() => ledgerTexts(scene, 'civic-ledger-row').length === 3, {
      timeoutMs: 5_000,
      label: 'three Civic Ledger rows',
    });

    const layout = scene.layout;
    const ledger = containerBounds(scene.civicLedgerContainer);

    // Inside the incident-queue column, bottom-anchored above the Staff Pile.
    // Bounds are the drawn extent of the panel's children (rounded-rect stroke
    // and text bounds included), so the column edges are compared with a 2 px
    // rendering tolerance.
    expect(ledger.x).toBeGreaterThanOrEqual(layout.logX - 2);
    expect(ledger.x).toBeLessThanOrEqual(layout.logX + 2);
    expect(ledger.x + ledger.w).toBeLessThanOrEqual(layout.logX + layout.logW + 2);
    expect(ledger.y).toBeGreaterThanOrEqual(layout.queueTop);
    // Bottom-anchored to the column: the drawn bottom lands on the zone bottom
    // (within the same 2 px rendering tolerance used for the edges above).
    expect(
      Math.abs(ledger.y + ledger.h - (layout.queueTop + layout.eventsHeight)),
    ).toBeLessThanOrEqual(2);
    expect(ledger.y + ledger.h).toBeLessThanOrEqual(layout.staffPileY);
    expect(ledger.y + ledger.h).toBeLessThan(layout.actionY);

    // Clear of the Activity Log (which ends where the challenge panel begins).
    const logRect: Rect = { x: layout.logX, y: layout.logY, w: layout.logW, h: layout.logH };
    expect(overlaps(ledger, logRect)).toBe(false);

    // Clear of the drawn challenge panel and of the drawn Upcoming panel.
    const challenge = containerBounds(scene.challengeContainer);
    if (challenge.h > 0) expect(overlaps(ledger, challenge)).toBe(false);
    const upcoming = containerBounds(scene.incidentQueueContainer);
    expect(upcoming.h).toBeGreaterThan(0);
    expect(overlaps(ledger, upcoming)).toBe(false);

    // Clear of the hand band and the action row.
    const handRect: Rect = {
      x: layout.handX,
      y: layout.handY - layout.handCardH / 2,
      w: layout.handCardW,
      h: layout.handCardH,
    };
    expect(overlaps(ledger, handRect)).toBe(false);
    expect(ledger.y).toBeLessThan(layout.actionY);
  });

  it('is single-player only (the recorded competitive decision)', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as any;

    scene.state.storylineThreads = [liveThread('storyline-tax', 1)];
    scene.refreshCivicLedger();
    expect(scene.civicLedgerContainer.visible).toBe(true);

    // Two seats → the panel is not rendered; competitive players read the
    // stage/beat narration from the shared Activity Log instead.
    scene.state.players = [{ playerId: 0 }, { playerId: 1 }];
    scene.refreshCivicLedger();
    expect(scene.civicLedgerContainer.visible).toBe(false);
    expect(ledgerTexts(scene, 'civic-ledger-row')).toHaveLength(0);

    // Back to single-player: the panel returns.
    scene.state.players = undefined;
    scene.refreshCivicLedger();
    expect(scene.civicLedgerContainer.visible).toBe(true);
    expect(ledgerTexts(scene, 'civic-ledger-row')).toHaveLength(1);
  });
});
