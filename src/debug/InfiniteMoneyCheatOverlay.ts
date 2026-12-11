/**
 * InfiniteMoneyCheatOverlay — Dev-mode debug tool that keeps every seat's
 * coin balance at 2,000 for the rest of the session.
 *
 * Provides a simple ON/OFF toggle inside an overlay dialog. When active,
 * `state.debugInfiniteMoney` is set to `true` and the engine applies the
 * 2,000-coin cheat at every week start (and immediately on activation).
 * Displays the current toggle state ([ON] / [OFF]).
 *
 * Respects existing constraints:
 * - Dev-only: registered only inside the dev-mode branch of
 *   `buildMainStreetDebugTools`.
 * - Session-only flag: not serialized into save files.
 * - Does not change the win target or scoring formula.
 *
 * @module @ui/debug/InfiniteMoneyCheatOverlay
 */

import type Phaser from 'phaser';
import type { DebugToolsEntry } from '@ui/debug/DebugToolsRegistry';
import { createOverlayDialog, type OverlayDialogHandle } from '@ui/Overlay';
import type { MainStreetState } from '../MainStreetState';
import { applyInfiniteMoneyCheat, INFINITE_MONEY_COINS } from '../MainStreetDebugCheats';

// ── State ───────────────────────────────────────────────────

let activeOverlay: OverlayDialogHandle | null = null;
let moneyEnabled = false;
let toggleButton: Phaser.GameObjects.Text | null = null;
let statusLabel: Phaser.GameObjects.Text | null = null;

// ── Constants ───────────────────────────────────────────────

const BOX_WIDTH = 400;
const BOX_HEIGHT = 160;
const HEADER_HEIGHT = 50;

const COLOR_ON = '#ff6666';
const COLOR_OFF = '#88ccff';
const COLOR_HOVER = '#aaddff';

// ── Helpers ─────────────────────────────────────────────────

/** Reads the infinite-money flag off the scene's Main Street state. */
function readMoneyFlag(scene: Phaser.Scene): boolean {
  const mainStreetState: MainStreetState | undefined = (scene as any).state;
  return !!mainStreetState?.debugInfiniteMoney;
}

/** Re-renders the status label and toggle button from the current mirror. */
function renderStatus(): void {
  if (!toggleButton || !statusLabel) return;

  const status = moneyEnabled ? '[ON]' : '[OFF]';
  statusLabel.setText(`Near Infinite Money — ${status}`);
  statusLabel.setColor(moneyEnabled ? COLOR_ON : '#dddddd');
  toggleButton.setColor(moneyEnabled ? COLOR_ON : COLOR_OFF);
}

/**
 * Live description mirroring the cheat's current toggle state.
 *
 * Function-valued debug descriptions are re-resolved while the Settings panel
 * is open, so this string tracks the last known state (kept in sync on overlay
 * open and toggle). The engine flag stays the source of truth; the mirror is
 * refreshed from it whenever the overlay opens.
 */
function describeMoneyCheat(): string {
  const status = moneyEnabled ? 'ON' : 'OFF';
  return `Keep every seat at ${INFINITE_MONEY_COINS.toLocaleString('en-GB')} coins — ${status}`;
}

// ── Overlay lifecycle ───────────────────────────────────────

function closeActiveOverlay(): void {
  if (activeOverlay) {
    activeOverlay.close();
    activeOverlay = null;
    toggleButton = null;
    statusLabel = null;
  }
}

// ── Factory ─────────────────────────────────────────────────

/**
 * Create a debug tool entry for the Near Infinite Money cheat toggle.
 *
 * Label and description match AC requirements. The overlay shows the
 * current toggle state and updates live when toggled.
 */
export function createInfiniteMoneyCheatTool(): DebugToolsEntry {
  return {
    label: 'Near Infinite Money',
    description: describeMoneyCheat,
    activate: (scene: Phaser.Scene) => {
      closeActiveOverlay();
      moneyEnabled = readMoneyFlag(scene);

      const overlay = createOverlayDialog(scene, {
        title: 'Near Infinite Money Cheat',
        width: BOX_WIDTH,
        height: BOX_HEIGHT,
        headerHeight: HEADER_HEIGHT,
        boxColor: 0x1a1a2e,
        onClose: () => {
          activeOverlay = null;
          toggleButton = null;
          statusLabel = null;
          // Keep `moneyEnabled` as the description mirror; the engine flag is
          // the source of truth and is re-read on the next activation.
        },
      });
      activeOverlay = overlay;

      // ── Status label ─────────────────────────────────────
      statusLabel = scene.add.text(
        overlay.boxX + overlay.boxWidth / 2,
        overlay.boxY + 60,
        '',
        {
          fontSize: '16px',
          color: '#dddddd',
          fontFamily: 'Arial, sans-serif',
          align: 'center',
        },
      );
      statusLabel.setOrigin(0.5, 0);
      statusLabel.setDepth(overlay.depthBase + 2);
      overlay.objects.push(statusLabel);

      // ── Toggle button ────────────────────────────────────
      toggleButton = scene.add.text(
        overlay.boxX + overlay.boxWidth / 2,
        overlay.boxY + 100,
        '[  TOGGLE  ]',
        {
          fontSize: '14px',
          color: COLOR_OFF,
          fontFamily: 'Arial, sans-serif',
          backgroundColor: '#2a2a3e',
        },
      );
      toggleButton.setOrigin(0.5, 0.5);
      toggleButton.setDepth(overlay.depthBase + 2);
      toggleButton.setInteractive({ useHandCursor: true });
      toggleButton.on('pointerdown', () => {
        moneyEnabled = !moneyEnabled;
        const mainStreetState: MainStreetState | undefined = (scene as any).state;
        if (mainStreetState) {
          mainStreetState.debugInfiniteMoney = moneyEnabled;
          // Immediate mid-turn apply (AC4): reflect the new balance without
          // waiting for the next week start.
          if (moneyEnabled) applyInfiniteMoneyCheat(mainStreetState);
        }
        renderStatus();
      });
      toggleButton.on('pointerover', () => toggleButton!.setColor(COLOR_HOVER));
      toggleButton.on('pointerout', () => {
        toggleButton!.setColor(moneyEnabled ? COLOR_ON : COLOR_OFF);
      });
      overlay.objects.push(toggleButton);

      // Parent content into hudContainer for correct z-ordering.
      try {
        const hud: any = (scene as any).hudContainer;
        if (hud && typeof hud.add === 'function') {
          hud.add(statusLabel);
          hud.add(toggleButton);
        }
      } catch { /* ignore */ }

      renderStatus();
    },
  };
}
