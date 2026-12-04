/**
 * Main Street: Day Start and Phase Helpers
 *
 * Day-start refill/bootstrap and the phase cursor helpers.
 *
 * @module
 */

import { resolveStaffApplicant } from './MainStreetEngineCommands';
import { refillMarket, cycleMarketCards } from './MainStreetMarket';
import { resetOneOffAttribution } from './MainStreetOneOffAttribution';
import { runPayoffReputationPerWeek } from './MainStreetStorylineThreads';
import type { MainStreetState, TurnPhase } from './MainStreetState';
import { PHASE_ORDER, addLogShared, describeEventEffects, syncResourceBankToLedger } from './MainStreetState';
import { applyInfiniteMoneyCheat } from './MainStreetDebugCheats';

export function executeWeekStart(state: MainStreetState, skipMarketRefill: boolean = false): void {
  if (state.phase !== 'WeekStart') {
    throw new Error(`Expected WeekStart phase, got ${state.phase}`);
  }

  // Turn 1 is already set by setup; subsequent turns increment here
  if (state.turn > 1 || state.phase === 'WeekStart') {
    // Cycle market at start of each new day (after the first turn — turn 1's
    // row is already filled by setupMainStreetGame; cycling there would discard
    // fresh cards the player hasn't seen yet).
    if (!skipMarketRefill) {
      if (state.turn > 1) {
        cycleMarketCards(state);
      } else {
        refillMarket(state);
      }
    }
  }

  // Log turn header (shared, turn-level: never a seat's action)
  addLogShared(state, `Turn ${state.turn}`, 'turn-header');

  // Action economy: reset daily action budget.
  // Base 1 action + sum of actionsPerTurn from employed staff + banked actions (capped at 2).
  const staffActionBonus = (state.staffCards ?? []).reduce((sum, card) => sum + (card.actionsPerTurn ?? 0), 0);
  // Defensive clamp: banking never exceeds the cap (2) at day end, but a
  // malformed/legacy save could carry a higher value — cap the day budget
  // contribution explicitly (AC3, CG-0MT3IOPZB005LNAR).
  const banked = Math.min(2, state.bankedActions ?? 0);
  state.actionsRemaining = 1 + staffActionBonus + banked;

  // Staff peek gate (CG-0MSXOW6GN008ZSMN): exactly one peek per turn.
  state.peekUsedThisTurn = false;
  // Clear any pending peek reveal — a new day starts with a clean slate.
  state.revealedPeekedCard = null;

  // Community Favour gate (CG-0MSTOATDQ005XDET): one resource exchange per turn.
  state.favourUsedThisTurn = false;

  // Same-week Investment composite (CG-0MTFWBNL30043ZBM): new day clears the tracker.
  (state as any).justMovedEventCardId = null;
  // Clear same-week upgrade composite tracking (CG-0MT3IYSRL001VVUP).
  state.justMovedUpgradeCardId = null;
  // Grand Opening placement gate (CG-0MTIOCBH400970OB): new day resets the flag.
  (state as any).businessPlacedThisTurn = false;
  // Dynamic Grand Opening synergy (MS-0MVCS1NOH0074YY2): a new day clears
  // the recorded placed synergy — nothing has been opened this turn yet.
  (state as any).placedSynergiesThisTurn = null;
  // Market re-roll escalation (MS-0MTR6ZRF5007PWNZ): a new turn restarts the
  // escalating refresh cost at the 500 base.
  state.marketRefreshesThisTurn = 0;
  // Investor free market re-roll gate (MS-0MTISBYLS009936W): a new turn
  // restores the once-per-turn coin-free re-roll.
  state.investorFreeRerollUsedThisTurn = false;

  // One-off attribution (MS-0MWBZDNH3006DXV7): a new day resets the
  // per-source accumulator, so last day's market/event/favour/loan sources
  // can never bleed into this day's one-off row.
  resetOneOffAttribution(state);

  // Near Infinite Money cheat (MS-0MWNK8I6C001Q637): apply before the
  // weekStartCoins snapshot so the cheat sets coins to 2000 and the
  // net-summary row reflects the cheat-inflated balance (consistent with
  // other cheats that mutate state before the snapshot).
  if (state.debugInfiniteMoney) {
    applyInfiniteMoneyCheat(state);
  }

  // Run payoff week tick (MS-0MWZ7C7WH00578YD): a reputation-drain scar pays
  // once per week, before the day snapshot so the turn's net row reconciles.
  // Effective-from-turn gating lives in the pure payoff helper.
  const payoffRepDelta = runPayoffReputationPerWeek(state.runPayoffs ?? [], state.turn);
  if (payoffRepDelta !== 0) {
    state.resourceBank.reputation += payoffRepDelta;
    syncResourceBankToLedger(state);
    addLogShared(
      state,
      `Storyline ${payoffRepDelta < 0 ? 'scar' : 'perk'}: ${describeEventEffects(0, payoffRepDelta)}.`,
      payoffRepDelta < 0 ? 'loss' : 'gain',
    );
  }

  // Day-start snapshot for the per-turn net summary row (CG-0MT5W7UJJ0065MEZ
  // AC3): resources exactly as the player's turn begins. Persisted with the
  // save so a resumed turn's net row measures against the original snapshot.
  state.weekStartCoins = state.resourceBank.coins;
  state.weekStartRep = state.resourceBank.reputation;
  state.weekStartScore = state.finalScore;

  // Staff applicant trigger (CG-0MSTOATDU006UGAX): resolved after market
  // refill so the player sees the applicant during MarketPhase. Suppressed
  // in tutorial/headless when suppressApplicant is true.
  if (!(state as any).suppressApplicant) {
    resolveStaffApplicant(state);
  }

  state.phase = 'MarketPhase';
}

/**
 * Advances the game to the next phase in the turn cycle.
 * After EndCheck, wraps back to WeekStart (next turn).
 */
export function advancePhase(state: MainStreetState): void {
  const currentIndex = PHASE_ORDER.indexOf(state.phase);
  if (currentIndex === -1) {
    throw new Error(`Unknown phase: ${state.phase}`);
  }
  const nextIndex = (currentIndex + 1) % PHASE_ORDER.length;
  state.phase = PHASE_ORDER[nextIndex];
}

/**
 * Sets the phase to a specific value (for internal use).
 */
export function setPhase(state: MainStreetState, phase: TurnPhase): void {
  state.phase = phase;
}

