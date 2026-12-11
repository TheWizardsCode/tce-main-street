/**
 * Near Infinite Money cheat — unit tests (MS-0MWNK8I6C001Q637).
 *
 * Validates the dev-only `debugInfiniteMoney` flag, the pure
 * `applyInfiniteMoneyCheat` helper, and the week-start re-application:
 * - AC1: the debug tool is registered only in dev builds
 * - AC2: the toggle sets/clears `state.debugInfiniteMoney` (session-only)
 * - AC3: every week start while ON sets every seat to 2,000 coins
 * - AC4: mid-turn spending is restored at the next week start while ON
 * - AC5: turning OFF stops re-applying; normal economy resumes
 * - AC6: the win target is unchanged and 2,000 coins never declares a win
 *
 * @module
 */

import { describe, it, expect } from 'vitest';

import {
  setupMainStreetGame,
  createCompetitiveState,
  syncResourceBankToLedger,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  applyInfiniteMoneyCheat,
  INFINITE_MONEY_COINS,
} from '../../src/MainStreetDebugCheats';
import { executeWeekStart } from '../../src/MainStreetEngine';
import {
  computeScore,
  effectiveWinThreshold,
} from '../../src/MainStreetEngineScoring';
import { serializeMainStreetState } from '../../src/MainStreetStateSerialize';
import { buildMainStreetDebugTools } from '../../src/debug/MainStreetDebugTools';
import { createInfiniteMoneyCheatTool } from '../../src/debug/InfiniteMoneyCheatOverlay';

// ── Helpers ─────────────────────────────────────────────────

/** A fresh single-player state in the WeekStart phase. */
function singlePlayer(seed = 'infinite-money'): MainStreetState {
  return setupMainStreetGame({ seed });
}

/** A 2-seat competitive state (seat 0 human, seat 1 AI). */
function competitive(seed = 'infinite-money-c'): MainStreetState {
  return createCompetitiveState({ seed, playerCount: 2 });
}

// ── AC1: dev-only registration ──────────────────────────────

describe('Near Infinite Money cheat registration (AC1)', () => {
  it('is absent from the production tool list', () => {
    const labels = buildMainStreetDebugTools(false).map((t) => t.label);
    expect(labels).not.toContain('Near Infinite Money');
  });

  it('is registered in the dev tool list next to the other cheats', () => {
    const labels = buildMainStreetDebugTools(true).map((t) => t.label);
    expect(labels).toContain('Near Infinite Money');
    expect(labels).toContain('Market Card Cheat');
    expect(labels).toContain('Staff Application');
  });

  it('exposes a short description of what it does', () => {
    const tool = createInfiniteMoneyCheatTool();
    expect(typeof tool.label).toBe('string');
    const description =
      typeof tool.description === 'function' ? tool.description() : tool.description;
    expect(description).toMatch(/2,000 coins/);
  });
});

// ── applyInfiniteMoneyCheat ─────────────────────────────────

describe('applyInfiniteMoneyCheat', () => {
  it('sets the single-player balance to exactly 2,000 coins', () => {
    const state = singlePlayer();
    state.resourceBank.coins = 7;
    syncResourceBankToLedger(state);
    expect(state.ledger.get('coins')).toBe(7);

    applyInfiniteMoneyCheat(state);

    expect(state.resourceBank.coins).toBe(INFINITE_MONEY_COINS);
    expect(INFINITE_MONEY_COINS).toBe(2000);
    // Ledger is synced so downstream score/HUD reads see the new balance.
    expect(state.ledger.get('coins')).toBe(2000);
  });

  it('sets every competitive seat’s coins (human and AI)', () => {
    const state = competitive();
    expect(state.players).toHaveLength(2);
    state.players![0].coins = 50;
    state.players![1].coins = 75;

    applyInfiniteMoneyCheat(state);

    expect(state.players!.every((p) => p.coins === 2000)).toBe(true);
    expect(state.resourceBank.coins).toBe(2000);
  });

  it('accepts a custom coin value', () => {
    const state = singlePlayer();
    applyInfiniteMoneyCheat(state, 1234);
    expect(state.resourceBank.coins).toBe(1234);
  });

  it('does not touch reputation, score, or the win threshold', () => {
    const state = singlePlayer();
    state.resourceBank.reputation = 42;
    const beforeRep = state.resourceBank.reputation;
    const beforeConfigThreshold = state.config.winThreshold;
    const beforeThreshold = effectiveWinThreshold(state);

    applyInfiniteMoneyCheat(state);

    expect(state.resourceBank.reputation).toBe(beforeRep);
    expect(state.config.winThreshold).toBe(beforeConfigThreshold);
    expect(effectiveWinThreshold(state)).toBe(beforeThreshold);
  });

  it('never declares a win on its own (2,000 is below the threshold)', () => {
    const state = singlePlayer();
    applyInfiniteMoneyCheat(state);
    expect(computeScore(state)).toBeLessThan(effectiveWinThreshold(state));
    expect(state.gameResult).toBe('playing');
  });
});

// ── AC3/AC4/AC5: week start while ON/OFF ────────────────────

describe('executeWeekStart re-applies the cheat while ON', () => {
  it('sets the balance to 2,000 at week start when the flag is ON', () => {
    const state = singlePlayer();
    state.debugInfiniteMoney = true;
    state.resourceBank.coins = 3;

    executeWeekStart(state);

    expect(state.resourceBank.coins).toBe(2000);
    // Cheat applies before the day-start snapshot, so the net-summary row
    // measures against the cheat-inflated balance.
    expect(state.weekStartCoins).toBe(2000);
  });

  it('sets every competitive seat at week start when the flag is ON', () => {
    const state = competitive();
    state.debugInfiniteMoney = true;
    state.players![0].coins = 10;
    state.players![1].coins = 20;

    executeWeekStart(state);

    expect(state.players!.every((p) => p.coins === 2000)).toBe(true);
    expect(state.resourceBank.coins).toBe(2000);
  });

  it('restores a mid-turn spend at the next week start while ON (AC4)', () => {
    const state = singlePlayer('restore-mid-turn');
    state.debugInfiniteMoney = true;

    executeWeekStart(state);
    expect(state.resourceBank.coins).toBe(2000);

    // Simulate a mid-turn spend.
    state.resourceBank.coins = 250;
    state.phase = 'WeekStart';
    executeWeekStart(state);

    expect(state.resourceBank.coins).toBe(2000);
  });

  it('does NOT apply when the flag is OFF (AC5)', () => {
    const state = singlePlayer('off');
    state.debugInfiniteMoney = false;
    state.resourceBank.coins = 3;

    executeWeekStart(state);

    expect(state.resourceBank.coins).toBe(3);
    expect(state.weekStartCoins).toBe(3);
  });

  it('stops re-applying after turning OFF; a later turn keeps the balance', () => {
    const state = singlePlayer('toggle-off');
    state.debugInfiniteMoney = true;
    executeWeekStart(state);
    expect(state.resourceBank.coins).toBe(2000);

    // Turn OFF, spend, then run another week start.
    state.debugInfiniteMoney = false;
    state.resourceBank.coins = 150;
    state.phase = 'WeekStart';
    executeWeekStart(state);

    expect(state.resourceBank.coins).toBe(150);
  });
});

// ── AC2: session-only flag ────────────────────────────────

describe('debugInfiniteMoney session-only semantics (AC2)', () => {
  it('defaults to undefined/false after setup', () => {
    const state = singlePlayer('default-flag');
    expect(state.debugInfiniteMoney).toBeFalsy();
  });

  it('is not serialized into the save payload', () => {
    const state = singlePlayer('serialize');
    state.debugInfiniteMoney = true;
    const serialized = serializeMainStreetState(state) as unknown as Record<string, unknown>;
    expect(serialized).not.toHaveProperty('debugInfiniteMoney');
  });
});
