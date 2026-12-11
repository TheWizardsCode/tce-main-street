/**
 * Main Street: Debug Cheat Helpers
 *
 * Pure helper functions for dev-mode cheats. These operate directly on the
 * game state — no Phaser dependency, making them trivially unit-testable.
 *
 * @module @main-street/debug-cheats
 */

import type { MainStreetState } from './MainStreetState';
import { syncResourceBankToLedger } from './MainStreetState';

// ── Constants ───────────────────────────────────────────────

/** The coin balance applied to every seat when the Near Infinite Money cheat is active. */
export const INFINITE_MONEY_COINS = 2000;

// ── Cheat helpers ───────────────────────────────────────────

/**
 * Apply the Near Infinite Money cheat to the game state.
 *
 * Sets every seat's coin balance to 2000 and synchronises the shared
 * `resourceBank` and `EconomyLedger` so the HUD and downstream checks
 * see the updated value.
 *
 * - **Single-player:** `state.resourceBank.coins = 2000`.
 * - **Competitive:** every `state.players[i].coins = 2000`, then the shared
 *   wallet is set to 2000 (the first seat's value) and synced.
 *
 * This helper never touches reputation, score, the win threshold, or any
 * other state field — coins alone.
 *
 * @param state   Current game state (mutated in-place).
 * @param coins   Coin value to set; defaults to 2000 (INFINITE_MONEY_COINS).
 */
export function applyInfiniteMoneyCheat(
  state: MainStreetState,
  coins: number = INFINITE_MONEY_COINS,
): void {
  // Single-player (no players array): set shared wallet directly.
  if (!state.players || state.players.length === 0) {
    state.resourceBank.coins = coins;
    syncResourceBankToLedger(state);
    return;
  }

  // Competitive: set every seat's coins.
  for (const player of state.players) {
    player.coins = coins;
  }

  // Also set the shared wallet (used for the active seat in the engine).
  state.resourceBank.coins = coins;
  syncResourceBankToLedger(state);
}
