/**
 * Main Street: Command Implementations
 *
 * Card placement/sale commands and their legality checks, ongoing-cost
 * application, and staff employment/applicant commands.
 *
 * @module
 */

import { updateNeighborsOnPlacement, updateNeighborsOnSale, tagSlotOwnerIfCompetitive, getSlotOwnerId } from './MainStreetAdjacency';
import { canActiveSeatActOnSlot } from './MainStreetAdjacencyOwner';
import type { BusinessCard, CommunitySpaceCard, StaffCard, SynergyType } from './MainStreetCards';
import { SELL_VALUE_RATIO, staffMatchesBusiness } from './MainStreetCards';
import { roundInt } from './MainStreetDifficulty';
import {
  activeLoanFor,
  buildActiveLoan,
  canTakeLoan,
  largestBailoutOption,
  loanOwnerId,
  optionsFor,
  type TakeLoanOptions,
} from './MainStreetLoans';
import type { ActiveLoan, LoanOption } from './MainStreetStateTypes';
import type { OwnerOngoingCosts } from './MainStreetEngineTypes';
import { sellBusiness, purchaseStaffCard, canSellBusiness as canSellBusinessFromMarket } from './MainStreetMarket';
import type { PurchaseResult } from './MainStreetMarket';
import { computeStaffSalaryCost, computeStreetOngoingCostReductionPct, computeBusinessOngoingCostReductionPct, getEmployedSpecializationSkills, getSalaryScopeSkills, getStreetScopeSkills, computeEffectiveBusinessPurchaseCost, computeBusinessPurchasePremium } from './MainStreetStaffBuffs';
import { recordOneOffAttribution } from './MainStreetOneOffAttribution';
import { layOffReputationCost } from './MainStreetRoster';
import { assignSkillsToApplicant, serializeSkillIds, staffCardScope } from './MainStreetStaffSkills';
import type { MainStreetState } from './MainStreetState';
import { addLog, addLogShared, describeEventEffects, classifyEffect, syncResourceBankToLedger } from './MainStreetState';

/**
 * Places a card from the player's hand onto an empty tableau slot.
 * Costs 80% of the card's purchase price.
 *
 * @param state       Current game state (mutated in-place).
 * @param handIndex   Index of the card in state.hand to place.
 * @param slotIndex   Target street grid slot (0-based, must be empty).
 * @param premiumCost Optional premium price to charge instead of the listed
 *                    `card.cost` (same-week composite buy-and-play when no
 *                    action is available — CG-0MT24X0SX007RLHN). When absent,
 *                    the listed cost is charged (held-card / plan-ahead path).
 * @throws Error if the hand index is invalid, slot is occupied, or coins insufficient.
 */
export function placeFromHand(
  state: MainStreetState,
  handIndex: number,
  slotIndex: number,
  premiumCost?: number,
): void {
  const hand = state.hand ?? [];

  // Validate hand index
  if (handIndex < 0 || handIndex >= hand.length) {
    throw new Error(`Invalid hand index: ${handIndex}. Hand has ${hand.length} cards.`);
  }

  const card = hand[handIndex];

  // Event and upgrade cards are played from the hand, never placed on the street.
  if (card.family === 'event' || card.family === 'upgrade') {
    throw new Error(`Event and upgrade cards cannot be placed on the street. Play ${card.name} from the hand instead.`);
  }

  // Validate slot index
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    throw new Error(`Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.`);
  }

  // Check slot is empty
  if (state.streetGrid[slotIndex] !== null) {
    throw new Error(`Slot ${slotIndex} is already occupied.`);
  }

  // Cost-at-play (CG-0MSTOATDT009BRX2): moving a card to hand is free, but
  // placing it on the street pays its listed cost (or the optional premium
  // price for same-week composite buy-and-play when no action is available,
  // CG-0MSTOF1N5005PK2R / CG-0MT24X0SX007RLHN). The listed path applies the
  // placement-scoped Delivery Driver adjacency discount (GDD D.4.3 /
  // MS-0MW3JXF6U00753LB); a caller-supplied premium is already net of it.
  const price = premiumCost ?? computeEffectiveBusinessPurchaseCost(state, card.cost, slotIndex);
  if (state.resourceBank.coins < price) {
    throw new Error(`Not enough coins to place ${card.name}. Need ${price}, have ${state.resourceBank.coins}.`);
  }
  state.resourceBank.coins -= price;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a paid placement from hand is
  // a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -price });

  // Remove from hand and place on tableau
  hand.splice(handIndex, 1);
  state.streetGrid[slotIndex] = card;

  // Incrementally update the new card's and all affected neighbors' cached values
  updateNeighborsOnPlacement(state, slotIndex);
  // Record ownership on the owner-tagged grid (competitive; no-op single-player).
  tagSlotOwnerIfCompetitive(state, slotIndex);

  addLog(
    state,
    premiumCost !== undefined
      ? `Placed ${card.name} from hand in slot ${slotIndex} (-€${price}, 50% premium, ${describeEventEffects(-price, 0)})`
      : `Placed ${card.name} from hand in slot ${slotIndex} (-€${price}, ${describeEventEffects(-price, 0)})`,
    classifyEffect(-price, 0),
    'place-business',
  );
}

/**
 * Sells a card from the player's hand for 75% of purchase value.
 * The card goes to the discard pile.
 *
 * @param state      Current game state (mutated in-place).
 * @param handIndex  Index of the card in state.hand to sell.
 * @throws Error if the hand index is invalid.
 */
export function sellFromHand(
  state: MainStreetState,
  handIndex: number,
): void {
  const hand = state.hand ?? [];

  // Validate hand index
  if (handIndex < 0 || handIndex >= hand.length) {
    throw new Error(`Invalid hand index: ${handIndex}. Hand has ${hand.length} cards.`);
  }

  const card = hand[handIndex];

  // Event cards are played from the hand, never sold.
  if (card.family === 'event') {
    throw new Error(`Event cards cannot be sold. Play ${card.name} from the hand instead.`);
  }

  // Calculate sell value (75% of purchase price)
  const sellValue = Math.floor(card.cost * SELL_VALUE_RATIO);

  // Remove from hand
  hand.splice(handIndex, 1);

  // Credit coins
  state.resourceBank.coins += sellValue;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a hand-card sale is a market
  // sale for the one-off row.
  recordOneOffAttribution(state, { marketSaleProceeds: sellValue });

  // Add to discard pile
  state.discardPile.push(card as any);

  addLog(state, `Sold ${card.name} from hand for +${sellValue} coins (${describeEventEffects(sellValue, 0)})`, classifyEffect(sellValue, 0), 'sell');
}

/**
 * Sells a card from the tableau for 75% of purchase value.
 * The card goes to the discard pile and the slot becomes empty.
 *
 * @param state      Current game state (mutated in-place).
 * @param slotIndex  Street grid slot index of the card to sell.
 * @throws Error if the slot is empty, the index is invalid, or (in
 *         competitive mode) the slot is owned by a different seat.
 */
export function sellFromTableau(
  state: MainStreetState,
  slotIndex: number,
): void {
  // Validate slot index
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    throw new Error(`Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.`);
  }

  const card = state.streetGrid[slotIndex];

  // Check slot is occupied
  if (card === null) {
    throw new Error(`Slot ${slotIndex} is empty. Nothing to sell.`);
  }

  // Ownership gate (competitive only): a seat may only sell a business it
  // owns. Single-player states carry no owner-tagged grid and are unaffected.
  const ownership = canActiveSeatActOnSlot(state, slotIndex);
  if (!ownership.legal) {
    throw new Error(ownership.reason);
  }

  // Calculate sell value (75% of purchase price)
  const sellValue = Math.floor(card.cost * SELL_VALUE_RATIO);

  // Incrementally update affected neighbors' cached values before removing the card
  // We pass the slot index and sold slot is simulated for the recalculation
  state.soldSlots[slotIndex] = true;
  updateNeighborsOnSale(state, slotIndex);

  // Remove from tableau
  state.streetGrid[slotIndex] = null;
  state.soldSlots[slotIndex] = false;

  // Credit coins
  state.resourceBank.coins += sellValue;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a tableau sale is a market
  // sale for the one-off row.
  recordOneOffAttribution(state, { marketSaleProceeds: sellValue });

  // Add to discard pile
  state.discardPile.push(card as any);

  addLog(state, `Sold ${card.name} from slot ${slotIndex} for +${sellValue} coins (${describeEventEffects(sellValue, 0)})`, classifyEffect(sellValue, 0), 'sell');
}

/**
 * Checks whether the card at the given hand index can be placed onto the
 * given tableau slot without mutating state.
 *
 * Validates hand bounds, slot bounds, slot occupancy, and coin sufficiency
 * (a card can only be placed if the player can afford its purchase price —
 * or the optional premium price for same-week composite buy-and-play).
 *
 * @param state      Current game state (read-only).
 * @param handIndex  Index of the card in state.hand to place.
 * @param slotIndex  Target street grid slot (0-based, must be empty).
 * @param premiumCost Optional premium price to check affordability against
 *                    instead of the listed `card.cost` (same-week composite
 *                    premium path — CG-0MT24X0SX007RLHN).
 * @returns LegalityResult — `{ legal: true }` if valid, otherwise
 *          `{ legal: false, reason }` describing the violation.
 */
export function canPlaceFromHand(
  state: MainStreetState,
  handIndex: number,
  slotIndex: number,
  premiumCost?: number,
): import('@rule-engine').LegalityResult {
  const hand = state.hand ?? [];

  // Validate hand index
  if (handIndex < 0 || handIndex >= hand.length) {
    return { legal: false, reason: `Invalid hand index: ${handIndex}. Hand has ${hand.length} cards.` };
  }

  const card = hand[handIndex];

  // Event cards are played from the hand, never placed on the street.
  if (card.family === 'event') {
    return { legal: false, reason: `Event cards cannot be placed on the street. Play ${card.name} from the hand instead.` };
  }

  // Validate slot index
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    return { legal: false, reason: `Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.` };
  }

  // Check slot is empty
  if (state.streetGrid[slotIndex] !== null) {
    return { legal: false, reason: `Slot ${slotIndex} is already occupied.` };
  }

  // Check coin sufficiency against the applicable price (listed or premium).
  // The listed path applies the placement-scoped Delivery Driver adjacency
  // discount (GDD D.4.3 / MS-0MW3JXF6U00753LB).
  const price = premiumCost ?? computeEffectiveBusinessPurchaseCost(state, card.cost, slotIndex);
  if (state.resourceBank.coins < price) {
    return { legal: false, reason: `Insufficient coins to place ${card.name}: need ${price}, have ${state.resourceBank.coins}.` };
  }

  return { legal: true };
}

/**
 * Checks whether the card at the given hand index can be sold from hand
 * without mutating state.
 *
 * Validates hand bounds.
 *
 * @param state      Current game state (read-only).
 * @param handIndex  Index of the card in state.hand to sell.
 * @returns LegalityResult — `{ legal: true }` if valid, otherwise
 *          `{ legal: false, reason }` describing the violation.
 */
export function canSellFromHand(
  state: MainStreetState,
  handIndex: number,
): import('@rule-engine').LegalityResult {
  const hand = state.hand ?? [];

  // Validate hand index
  if (handIndex < 0 || handIndex >= hand.length) {
    return { legal: false, reason: `Invalid hand index: ${handIndex}. Hand has ${hand.length} cards.` };
  }

  const card = hand[handIndex];

  // Event cards are played from the hand, never sold.
  if (card.family === 'event') {
    return { legal: false, reason: `Event cards cannot be sold. Play ${card.name} from the hand instead.` };
  }

  return { legal: true };
}

/**
 * Checks whether the card at the given tableau slot can be sold without
 * mutating state.
 *
 * Validates slot bounds and slot occupancy. In competitive mode an
 * opponent-owned slot is rejected with an ownership-specific reason;
 * single-player states (no `ownerTaggedGrid`) are unaffected.
 *
 * @param state      Current game state (read-only).
 * @param slotIndex  Street grid slot index of the card to sell.
 * @returns LegalityResult — `{ legal: true }` if valid, otherwise
 *          `{ legal: false, reason }` describing the violation.
 */
export function canSellFromTableau(
  state: MainStreetState,
  slotIndex: number,
): import('@rule-engine').LegalityResult {
  // Validate slot index
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    return { legal: false, reason: `Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.` };
  }

  // Check slot is occupied
  if (state.streetGrid[slotIndex] === null) {
    return { legal: false, reason: `Slot ${slotIndex} is empty. Nothing to sell.` };
  }

  // Ownership gate (competitive only): a seat may only sell its own business.
  const ownership = canActiveSeatActOnSlot(state, slotIndex);
  if (!ownership.legal) {
    return ownership;
  }

  return { legal: true };
}

/**
 * Executes a sell of a business/community-space card from the street grid.
 *
 * The card remains on the grid but is marked as sold: it no longer produces
 * income or reputation for itself, but still provides synergy to its
 * neighbours (it stays a synergy anchor — CG-0MT5XUE2200047IJ). The player
 * receives `Math.ceil((card.cost + totalUpgradeCost) / 2)` coins.
 *
 * @param state     Current game state (mutated in-place).
 * @param slotIndex Street grid slot index of the card to sell.
 * @throws Error if the slot is empty, already sold, or not in MarketPhase.
 */
export function executeSell(
  state: MainStreetState,
  slotIndex: number,
): void {
  if (state.phase !== 'MarketPhase') {
    throw new Error(`Cannot sell during ${state.phase}. Must be in MarketPhase.`);
  }
  sellBusiness(state, slotIndex);
}

/**
 * Checks whether a business at the given slot can be sold.
 *
 * @param state         Current game state.
 * @param slotIndex     Street grid slot index to check.
 * @param isPlacingMode Whether the player is currently in card-placement mode (selling not allowed).
 * @returns LegalityResult indicating whether the action is permitted.
 */
export function canSellBusiness(
  state: MainStreetState,
  slotIndex: number,
  isPlacingMode: boolean = false,
): import('@rule-engine').LegalityResult {
  return canSellBusinessFromMarket(state, slotIndex, isPlacingMode);
}

/**
 * Applies staff card ongoing costs for the current turn.
 * Deducts each active staff card's ongoingCost from coins.
 * If coins are insufficient, deducts what's available (down to 0).
 *
 * Deferred-mutation support (CG-0MTR72P14000VO6Q): when `opts.apply === false`
 * the deduction is computed but NOT applied — the caller applies it after the
 * end-of-turn animations complete. Returns the computed coin delta (negative
 * deduction). The headless/AI path keeps the legacy immediate-apply behaviour.
 *
 * @param state  Current game state (mutated in-place unless deferred).
 * @param opts   Optional deferred-mutation flag.
 * @returns The coin delta applied (or to be applied): 0 or negative.
 */
export function applyStaffOngoingCosts(state: MainStreetState, opts?: { apply?: boolean }): number {
  const staffCards = state.staffCards ?? [];
  if (staffCards.length === 0) return 0;

  const employed = getEmployedSpecializationSkills(state);
  // Cost Cutter: -15% street-wide ongoing costs (AC7 flagged for extra
  // balance testing). Applied to every ongoing deduction family uniformly.
  const streetReduction = computeStreetOngoingCostReductionPct(employed);

  let totalCost = 0;
  for (const card of staffCards) {
    // Operations Manager: -50 of THIS member's own salary, gated to business
    // staff — a management-company member's cross-type Operations Manager is
    // inert (MS-0MW4MSNWR00123OZ AC3).
    totalCost += computeStaffSalaryCost(getSalaryScopeSkills(card), card.ongoingCost);
  }
  totalCost = roundInt(totalCost * (1 - streetReduction));

  if (totalCost > 0) {
    const actualDeduction = Math.min(totalCost, state.resourceBank.coins);
    if (opts?.apply !== false) {
      state.resourceBank.coins -= actualDeduction;
    }
    if (actualDeduction > 0) {
      // Enriched with the effective deduction delta (CG-0MT5W7UJJ0065MEZ).
      // Turn-level economy row: the per-owner competitive rows carry seat data.
      addLogShared(
        state,
        `Staff costs: -${actualDeduction} coins (${staffCards.length} staff) (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    if (actualDeduction < totalCost) {
      addLogShared(
        state,
        `Insufficient coins for staff costs: owed ${totalCost}, paid ${actualDeduction} (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    return -actualDeduction;
  }
  return 0;
}

/**
 * Applies community space ongoing costs for the current turn.
 * Deducts each placed community space's `ongoingCost` (e.g. the Library's
 * 25 coins/turn running cost) from coins, alongside staff costs.
 * If coins are insufficient, deducts what's available (down to 0).
 *
 * Mirrors {@link applyStaffOngoingCosts} clamping/log conventions.
 *
 * Deferred-mutation support (CG-0MTR72P14000VO6Q) mirrors
 * {@link applyStaffOngoingCosts}.
 *
 * @param state  Current game state (mutated in-place unless deferred).
 * @param opts   Optional deferred-mutation flag.
 * @returns The coin delta applied (or to be applied): 0 or negative.
 */
export function applyCommunitySpaceOngoingCosts(state: MainStreetState, opts?: { apply?: boolean }): number {
  const grid = state.streetGrid;

  const streetReduction = computeStreetOngoingCostReductionPct(getEmployedSpecializationSkills(state));

  let totalCost = 0;
  let spaceCount = 0;
  // Sold cards do not incur ongoing costs (CG-0MU3VH7QW006A2XA).
  for (let i = 0; i < grid.length; i++) {
    const slot = grid[i];
    if (!slot || slot.family !== 'community-space') continue;
    if (state.soldSlots[i]) continue; // Sold cards do not incur ongoing costs
    const cost = slot.ongoingCost ?? 0;
    if (cost > 0) {
      totalCost += cost;
      spaceCount += 1;
    }
  }
  totalCost = roundInt(totalCost * (1 - streetReduction));
  if (spaceCount === 0) return 0;

  if (totalCost > 0) {
    const actualDeduction = Math.min(totalCost, state.resourceBank.coins);
    if (opts?.apply !== false) {
      state.resourceBank.coins -= actualDeduction;
    }
    if (actualDeduction > 0) {
      // Enriched with the effective deduction delta (CG-0MT5W7UJJ0065MEZ).
      addLogShared(
        state,
        `Community space costs: -${actualDeduction} coins (${spaceCount} spaces) (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    if (actualDeduction < totalCost) {
      addLogShared(
        state,
        `Insufficient coins for community space costs: owed ${totalCost}, paid ${actualDeduction} (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    return -actualDeduction;
  }
  return 0;
}

/**
 * Effective per-business ongoing cost after a business-staff reduction
 * (the Bookkeeper's −20%, GDD D.4.3).
 *
 * The reduction is scoped to the employing business (own-business only), so a
 * Bookkeeper next door never discounts this slot. The reduced cost is
 * integer-rounded with the shared primitive and floored at 0, then the
 * street-wide Cost Cutter reduction is applied to the aggregate by the caller.
 * Pure; consumes no RNG.
 */
function effectiveBusinessOngoingCost(
  state: MainStreetState,
  slotIndex: number,
  ongoingCost: number,
): number {
  const reduction = computeBusinessOngoingCostReductionPct(state, slotIndex);
  return reduction > 0 ? Math.max(0, roundInt(ongoingCost * (1 - reduction))) : ongoingCost;
}

/**
 * Applies ongoing costs for business cards each turn.
 * Deducts each business card's `ongoingCost` (e.g. 50 coins/turn) from coins,
 * for every business card held in hand OR placed on the street grid.
 * If coins are insufficient, deducts what's available (down to 0).
 *
 * Mirrors {@link applyStaffOngoingCosts} and {@link applyCommunitySpaceOngoingCosts}
 * clamping/log conventions.
 *
 * Deferred-mutation support (CG-0MTR72P14000VO6Q) mirrors the other two.
 *
 * @param state  Current game state (mutated in-place unless deferred).
 * @param opts   Optional deferred-mutation flag.
 * @returns The coin delta applied (or to be applied): 0 or negative.
 */
export function applyBusinessOngoingCosts(state: MainStreetState, opts?: { apply?: boolean }): number {
  let totalCost = 0;
  let bizCount = 0;

  // Ongoing costs apply only to business cards placed on the street grid —
  // cards held in hand are not yet active and incur no running cost
  // (CG-0MTC31LN3000UHDY). Mirrors applyStaffOngoingCosts() /
  // applyCommunitySpaceOngoingCosts().
  // Sold cards do not incur ongoing costs (CG-0MU3VH7QW006A2XA).
  const grid = state.streetGrid;
  for (let i = 0; i < grid.length; i++) {
    const slot = grid[i];
    if (!slot || slot.family !== 'business') continue;
    if (state.soldSlots[i]) continue; // Sold cards do not incur ongoing costs
    const cost = (slot as BusinessCard).ongoingCost ?? 0;
    if (cost > 0) {
      totalCost += effectiveBusinessOngoingCost(state, i, cost);
      bizCount += 1;
    }
  }

  if (bizCount === 0) return 0;

  // Cost Cutter: -15% street-wide ongoing costs (I4) — integer-rounded (AC3).
  totalCost = roundInt(totalCost * (1 - computeStreetOngoingCostReductionPct(getEmployedSpecializationSkills(state))));

  if (totalCost > 0) {
    const actualDeduction = Math.min(totalCost, state.resourceBank.coins);
    if (opts?.apply !== false) {
      state.resourceBank.coins -= actualDeduction;
    }
    if (actualDeduction > 0) {
      // Enriched with the effective deduction delta (CG-0MT5W7UJJ0065MEZ).
      addLogShared(
        state,
        `Business costs: -${actualDeduction} coins (${bizCount} businesses) (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    if (actualDeduction < totalCost) {
      addLogShared(
        state,
        `Insufficient coins for business costs: owed ${totalCost}, paid ${actualDeduction} (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    return -actualDeduction;
  }
  return 0;
}

/**
 * Applies ongoing costs per-owner for competitive states (N >= 2,
 * CG-0MTIIL6J200291ZQ).
 *
 * Mirrors the three shared families above (staff salary, community-space
 * running costs, business running costs) but deducts from the OWNING player's
 * wallet instead of the shared host wallet:
 *  - Staff salary is charged to the player who owns the staff member
 *    (`players[i].staffCards`), with the Operations Manager per-member salary
 *    discount and the Cost Cutter street-wide reduction derived from that
 *    owner's own employed skills.
 *  - Community-space and business running costs are charged to the slot's
 *    owner (`ownerTaggedGrid` via getSlotOwnerId).
 *
 * The shared host-wallet functions above are left untouched (single-player /
 * N=1 path); this function is additive parallel bookkeeping so per-player
 * wallets stay authoritative for scoring / AI. Deduction clamping and log
 * conventions mirror {@link applyStaffOngoingCosts} / {@link
 * applyCommunitySpaceOngoingCosts} / {@link applyBusinessOngoingCosts}.
 * Consumes no RNG (deterministic replay, AC3).
 *
 * Returns the per-owner expense breakdown the closing deducted
 * (MS-0MVRNVHJ50095N9Y): a `Map` keyed by owner id whose values are the signed
 * (zero-or-negative) amounts actually charged per category. It is reporting
 * data only — the wallets, the log lines, the iteration order and the
 * insufficiency handling are unchanged for every existing caller.
 *
 * @param state  Competitive game state (players[] wallets mutated in-place).
 * @returns Per-owner ongoing-cost breakdown (empty for N < 2).
 */
export function applyCompetitiveOngoingCosts(state: MainStreetState): Map<number, OwnerOngoingCosts> {
  const breakdown = new Map<number, OwnerOngoingCosts>();
  if (!state.players || state.players.length < 2) return breakdown;
  const hostReduction = computeStreetOngoingCostReductionPct(getEmployedSpecializationSkills(state));

  // Staff salary: charge each owner their own staff's salaries.
  for (const player of state.players) {
    const staffCards = player.staffCards ?? [];
    if (staffCards.length === 0) continue;
    const ownerSkills = getStreetScopeSkills(staffCards);
    let totalCost = 0;
    for (const card of staffCards) {
      totalCost += computeStaffSalaryCost(getSalaryScopeSkills(card), card.ongoingCost);
    }
    totalCost = roundInt(totalCost * (1 - computeStreetOngoingCostReductionPct(ownerSkills)));
    if (totalCost <= 0) continue;
    const actualDeduction = Math.min(totalCost, player.coins);
    player.coins -= actualDeduction;
    recordOngoingCost(breakdown, player.playerId, 'staff', actualDeduction);
    if (actualDeduction > 0) {
      addLog(
        state,
        player.playerId,
        `P${player.playerId} Staff costs: -${actualDeduction} coins (${staffCards.length} staff) (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    if (actualDeduction < totalCost) {
      addLog(
        state,
        player.playerId,
        `P${player.playerId} Insufficient coins for staff costs: owed ${totalCost}, paid ${actualDeduction} (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
  }

  // Community-space + business running costs: charge each slot's owner.
  // Sold cards do not incur ongoing costs (CG-0MU3VH7QW006A2XA).
  const grid = state.streetGrid;
  const ownerCosts = new Map<number, number>();
  const ownerCounts = new Map<number, { businesses: number; spaces: number }>();
  // Raw (pre-reduction) cost per family, per owner — reporting only
  // (MS-0MVRNVHJ50095N9Y). The combined pass below keeps the deduction and its
  // single log line byte-identical; the per-family split is derived from these
  // shares when the breakdown is recorded.
  const ownerFamilyCosts = new Map<number, { community: number; business: number }>();
  for (let i = 0; i < grid.length; i++) {
    const slot = grid[i];
    if (!slot) continue;
    if (slot.family !== 'business' && slot.family !== 'community-space') continue;
    if (state.soldSlots[i]) continue; // Sold cards do not incur ongoing costs
    const cost = (slot as BusinessCard).ongoingCost ?? 0;
    if (cost <= 0) continue;
    // The Bookkeeper's per-business reduction applies to business slots only
    // (community spaces cannot employ business staff); it lands before the
    // street-wide Cost Cutter aggregate reduction below (GDD D.4.3).
    const effectiveCost =
      slot.family === 'business' ? effectiveBusinessOngoingCost(state, i, cost) : cost;
    const ownerId = getSlotOwnerId(state, i);
    ownerCosts.set(ownerId, (ownerCosts.get(ownerId) ?? 0) + effectiveCost);
    const counts = ownerCounts.get(ownerId) ?? { businesses: 0, spaces: 0 };
    const familyCosts = ownerFamilyCosts.get(ownerId) ?? { community: 0, business: 0 };
    if (slot.family === 'community-space') {
      counts.spaces += 1;
      familyCosts.community += effectiveCost;
    } else {
      counts.businesses += 1;
      familyCosts.business += effectiveCost;
    }
    ownerCounts.set(ownerId, counts);
    ownerFamilyCosts.set(ownerId, familyCosts);
  }
  for (const [ownerId, rawCost] of ownerCosts) {
    const player = state.players[ownerId];
    if (!player) continue;
    // Street-wide Cost Cutter reduction from the shared (host) staff set:
    // staff hiring is single-wallet at present (outside this leaf's scope), so the
    // per-slot reduction stays consistent with the shared income/cost paths.
    const totalCost = roundInt(rawCost * (1 - hostReduction));
    if (totalCost <= 0) continue;
    const actualDeduction = Math.min(totalCost, player.coins);
    player.coins -= actualDeduction;
    const counts = ownerCounts.get(ownerId)!;
    // Split the seat's single deduction across the two families by their raw
    // cost shares (MS-0MVRNVHJ50095N9Y). The aggregate charge, its clamp and
    // its log line are unchanged; only the reporting attribution is derived,
    // with the rounding residual left on the business share so the two parts
    // always sum to the coins actually deducted.
    const familyCosts = ownerFamilyCosts.get(ownerId) ?? { community: 0, business: 0 };
    const rawTotal = familyCosts.community + familyCosts.business;
    const communityShare = familyCosts.community > 0 && rawTotal > 0
      ? Math.min(actualDeduction, roundInt((actualDeduction * familyCosts.community) / rawTotal))
      : 0;
    recordOngoingCost(breakdown, ownerId, 'community', communityShare);
    recordOngoingCost(breakdown, ownerId, 'business', actualDeduction - communityShare);
    const label =
      counts.businesses > 0 && counts.spaces > 0
        ? `${counts.businesses} businesses, ${counts.spaces} spaces`
        : counts.businesses > 0
          ? `${counts.businesses} businesses`
          : `${counts.spaces} spaces`;
    if (actualDeduction > 0) {
      addLog(
        state,
        ownerId,
        `P${ownerId} Ongoing costs: -${actualDeduction} coins (${label}) (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
    if (actualDeduction < totalCost) {
      addLog(
        state,
        ownerId,
        `P${ownerId} Insufficient coins for ongoing costs: owed ${totalCost}, paid ${actualDeduction} (${describeEventEffects(-actualDeduction, 0)})`,
        classifyEffect(-actualDeduction, 0),
      );
    }
  }
  return breakdown;
}

/**
 * Adds one signed ongoing-cost amount to an owner's breakdown entry
 * (MS-0MVRNVHJ50095N9Y).
 *
 * Amounts arrive as the positive coins deducted; the stored value is negated
 * to match the single-player ledger's signed (zero-or-negative) convention.
 * `-0` is normalised to `0` so the recorded value compares and serialises
 * like the single-player rows.
 *
 * @param breakdown Per-owner accumulator (mutated).
 * @param ownerId   Owner / seat the cost was charged to.
 * @param category  Expense category being recorded.
 * @param deducted  Coins actually deducted for this category (>= 0).
 */
function recordOngoingCost(
  breakdown: Map<number, OwnerOngoingCosts>,
  ownerId: number,
  category: keyof OwnerOngoingCosts,
  deducted: number,
): void {
  const entry = breakdown.get(ownerId) ?? { staff: 0, community: 0, business: 0 };
  entry[category] += deducted === 0 ? 0 : -deducted;
  breakdown.set(ownerId, entry);
}

/**
 * Lays off (removes) a staff card, decreasing maxHandSize and randomly
 * removing hand cards equal to the staff card's handSlotsAdded.
 *
 * Uses the game's seeded RNG for deterministic random card selection.
 * If hand has fewer cards than slots to remove, all hand cards are removed.
 *
 * @param state    Current game state (mutated in-place).
 * @param cardId   ID of the staff card to lay off (must be in staffCards).
 * @throws Error if the staff card is not found.
 */
export function layoffStaffCard(
  state: MainStreetState,
  cardId: string,
): void {
  const staffIndex = state.staffCards.findIndex(c => c.id === cardId);
  if (staffIndex === -1) {
    throw new Error(`Staff card ${cardId} not found in active staff.`);
  }

  const card = state.staffCards[staffIndex];
  const slotsToRemove = card.handSlotsAdded;

  // Remove the staff card
  state.staffCards.splice(staffIndex, 1);

  // Deregister the member from its business's employedStaff list
  // (CG-0MTIOLY2A0092OT1 AC2 — per-business employment source of truth).
  removeStaffFromBusinessEmployedStaff(state, card);

  // Decrease maxHandSize (minimum 2)
  state.maxHandSize = Math.max(2, state.maxHandSize - slotsToRemove);

  // Randomly remove hand cards equal to slots added (uses seeded RNG)
  const hand = state.hand ?? [];
  const cardsToRemove = Math.min(slotsToRemove, hand.length);

  if (cardsToRemove > 0) {
    // Use Fisher-Yates shuffle on indices for deterministic random selection
    const indices = hand.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(state.rng() * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }

    // Remove the first `cardsToRemove` randomly-selected cards
    const toRemove = indices.slice(0, cardsToRemove).sort((a, b) => b - a);
    const removedCards: string[] = [];
    for (const idx of toRemove) {
      removedCards.push(hand[idx].name ?? hand[idx].id);
      hand.splice(idx, 1);
    }

    addLog(state, `Laid off ${card.name}: removed ${cardsToRemove} hand card(s) (${removedCards.join(', ')})`, 'loss', 'lay-off');
  } else {
    addLog(state, `Laid off ${card.name}: no hand cards to remove`, 'neutral', 'lay-off');
  }

  // Return the staff card to discards.staff for the general market pipeline (CG-0MT3KZNQB0053K55).
  state.discards.staff.push({ ...card });
}

/**
 * Directly buys a business/community-space card from the market and places
 * it on the street grid in a single action, paying a 50% premium over the
 * listed cost (CG-0MSTOF1N5005PK2R). Consumes one daily action.
 *
 * Premium pricing: `Math.ceil(cost * 1.5 * 2) / 2` — the listed cost × 1.5,
 * rounded up to the nearest integer. When
 * `premiumCost` is supplied (Golden Mile 2-action days, where the
 * equivalent composite placement consumes an action at listed cost —
 * CG-0MT24X0SX007RLHN), that price replaces the premium.
 *
 * @param state       Current game state (mutated in-place).
 * @param cardId      ID of the card in the market.
 * @param slotIndex   Target street grid slot (0-based).
 * @param priceOverride Optional price to charge instead of the +50% premium
 *                      (listed cost for GM parity; unset → premium default).
 * @returns PurchaseResult on success.
 * @throws Error if the action is illegal.
 */
export function buyAndPlaceBusiness(
  state: MainStreetState,
  cardId: string,
  slotIndex: number,
  priceOverride?: number,
): PurchaseResult {
  const marketIndex = state.market.cards.findIndex(c => c.id === cardId);
  if (marketIndex === -1) {
    throw new Error(`Card ${cardId} not found in the market.`);
  }

  const card = state.market.cards[marketIndex];
  if (card.family !== 'business' && card.family !== 'community-space') {
    throw new Error('Buy-and-place only applies to business and community-space cards.');
  }
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    throw new Error(`Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.`);
  }
  if (state.streetGrid[slotIndex] !== null) {
    throw new Error(`Slot ${slotIndex} is already occupied.`);
  }

  // Delivery Driver adjacency discount (GDD D.4.3 / MS-0MW3JXF6U00753LB):
  // discount the base cost first, then apply the +50% premium (discount-first
  // rule, CG-0MTKMGL66004I0PC). The discount is resolved against the
  // DESTINATION slot, so it never leaks street-wide. When a `priceOverride`
  // is supplied for GM parity it is the LISTED price, so the placement's
  // purchase discount still applies (the override replaces the premium, not
  // the discount).
  const premiumCost = computeBusinessPurchasePremium(state, card.cost, slotIndex);
  const price = priceOverride !== undefined
    ? computeEffectiveBusinessPurchaseCost(state, priceOverride, slotIndex)
    : premiumCost;
  if (state.resourceBank.coins < price) {
    throw new Error(`Not enough coins to buy-and-place ${card.name}. Need ${price}, have ${state.resourceBank.coins}.`);
  }

  state.resourceBank.coins -= price;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a buy-and-place from the
  // market is a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -price });
  state.market.cards.splice(marketIndex, 1);
  state.streetGrid[slotIndex] = card as BusinessCard;

  // Incrementally update the new card's and all affected neighbors' cached values
  updateNeighborsOnPlacement(state, slotIndex);
  // Record ownership on the owner-tagged grid (competitive; no-op single-player).
  tagSlotOwnerIfCompetitive(state, slotIndex);
  (state as any).businessPlacedThisTurn = true;
  // Record the placed card's synergy types for the dynamic Grand Opening
  // payoff (MS-0MVCS1NOH0074YY2): most recent placement wins. The drag-drop
  // path may hand over a minimal card object without `synergyTypes`; fall
  // back to an empty array so the field is always populated (real
  // business/community-space cards always carry synergy data).
  const placedSynergies = (card as { synergyTypes?: readonly SynergyType[] }).synergyTypes ?? [];
  (state as any).placedSynergiesThisTurn = [...placedSynergies];

  addLog(
    state,
    `Bought & placed ${card.name} in slot ${slotIndex} (-€${price}, ${price === premiumCost ? '50% premium' : 'listed'}, ${describeEventEffects(-price, 0)})`,
    classifyEffect(-price, 0),
    'place-business',
  );

  return { card, cost: price, refilled: false };
}

/**
 * Hires a staff card from the general market row (CG-0MSTOF1N5005PK2R).
 * Consumes one daily action; delegates to purchaseStaffCard for the
 * coin deduction and hand-size mechanics.
 *
 * @param state  Current game state (mutated in-place).
 * @param cardId ID of the staff card in the general market row.
 * @returns PurchaseResult describing the hire.
 * @throws Error if the card is not found or player cannot afford it.
 */
export function hireStaffCard(state: MainStreetState, cardId: string): PurchaseResult {
  // Staff cards are part of the general market row (CG-0MT3KZNQB0053K55):
  // resolve strictly against the row and delegate to the unified purchase.
  const marketIndex = state.market.cards.findIndex(c => c.id === cardId);
  const card = marketIndex !== -1 ? state.market.cards[marketIndex] : undefined;
  if (!card || card.family !== 'staff') {
    throw new Error(`Staff card ${cardId} not found in the market row.`);
  }
  // Q2-A (2026-12-05 producer rejection, MS-0MWE64C6B002V3SO): a business-staff
  // hire is refused when the member has nowhere to work. The market-row hire
  // still has no destination *step* (Q1-B) — the member joins unassigned and
  // is assigned later — but it requires that a legal destination exists.
  if (staffCardScope(card) === 'business' && !hasLegalStaffDestination(state, card)) {
    throw new Error(`No matching business with a free employment slot for ${card.name}.`);
  }
  purchaseStaffCard(state, cardId);
  return { card, cost: card.cost, refilled: false };
}

/**
 * Hires a staff card from the general market row and immediately places the
 * member at the carried destination — the single-player AI's hire-and-place
 * composite (Q3-A, MS-0MWEWIP02006VNFO).
 *
 * Validates the destination FIRST against the market-row card through the
 * shared placement predicate {@link canPlaceStaffCardOnBusiness}, so an
 * invalid/stale destination throws before anything mutates (no half-state:
 * the member is never hired-but-unplaced). On success the member is hired
 * via {@link hireStaffCard} and placed via {@link placeStaffOnBusiness} —
 * the same shared placement path a player's *Assign to business* uses — in
 * the same action (the placement itself stays action-free).
 *
 * @param state     Current game state (mutated in-place).
 * @param cardId    ID of the business-staff card in the general market row.
 * @param slotIndex Destination street-grid slot index.
 * @returns PurchaseResult describing the hire.
 * @throws Error when the card is not found, unaffordable, not business staff,
 *         or the destination is not a legal placement.
 */
export function hireStaffCardAndPlace(
  state: MainStreetState,
  cardId: string,
  slotIndex: number,
): PurchaseResult {
  const marketIndex = state.market.cards.findIndex(c => c.id === cardId);
  const card = marketIndex !== -1 ? state.market.cards[marketIndex] : undefined;
  if (!card || card.family !== 'staff') {
    throw new Error(`Staff card ${cardId} not found in the market row.`);
  }
  const placement = canPlaceStaffCardOnBusiness(state, card, slotIndex);
  if (!placement.legal) {
    throw new Error(placement.reason);
  }
  const result = hireStaffCard(state, cardId);
  placeStaffOnBusiness(state, cardId, slotIndex);
  return result;
}

/**
 * Returns the maximum number of staff members that may be employed at the
 * given street-grid slot (business level 0 → 1 slot, +1 per level).
 *
 * @param state     Current game state.
 * @param slotIndex Street-grid slot index.
 * @returns Maximum employment slots for that business (≥ 1).
 */
export function getEmploymentCapacity(state: MainStreetState, slotIndex: number): number {
  const business = state.streetGrid[slotIndex];
  if (!business || business.family !== 'business') return 1;
  return Math.max(1, (business.level ?? 0) + 1);
}

/**
 * Returns the staff members currently employed at the given street-grid
 * slot. Reads the per-business `employedStaff` array (CG-0MTIOLY2A0092OT1,
 * the source of truth); falls back to `employedAtSlot` links for in-memory
 * states that predate the field (legacy saves / hand-built fixtures).
 *
 * @param state     Current game state.
 * @param slotIndex Street-grid slot index.
 * @returns The employed staff at that slot (empty when none).
 */
export function getEmployedStaffForBusiness(state: MainStreetState, slotIndex: number): StaffCard[] {
  const business = state.streetGrid[slotIndex];
  if (business && Array.isArray(business.employedStaff)) {
    return business.employedStaff as StaffCard[];
  }
  return (state.staffCards ?? []).filter(m => m.employedAtSlot === slotIndex);
}

/**
 * Defensive ownership assertion for the employment write paths
 * (MS-0MWBCWLZY001EA3W).
 *
 * Every path that makes a staff member employed calls this immediately before
 * mutating `business.employedStaff` / `staff.employedAtSlot`, so a UI, AI or
 * headless caller can never persist an employment at a business the acting
 * seat does not own — even if it bypassed `canPlaceStaffOnBusiness` /
 * `canMoveStaffOnBusiness`.
 *
 * Delegates to {@link canActiveSeatActOnSlot}, the single shared ownership
 * predicate (it resolves the owner via `getSlotOwnerId` and names it via
 * `getSeatLabel`), and rethrows its reason so the message is identical to
 * every other cross-owner rejection (`That business belongs to <seat>.`).
 * Single-player states carry no `ownerTaggedGrid`, so this is a no-op there.
 *
 * @param state     Current game state (read-only).
 * @param slotIndex Employment destination slot.
 * @throws Error naming the real owner when the acting seat does not own it.
 */
function assertActiveSeatOwnsSlot(state: MainStreetState, slotIndex: number): void {
  const ownership = canActiveSeatActOnSlot(state, slotIndex);
  if (!ownership.legal) {
    throw new Error(ownership.reason);
  }
}

/**
 * Validates whether the hired staff member may be placed at the given
 * street-grid slot (CG-0MU3BTSQ8006ZRCU AC3/AC4):
 * - the member must be a hired staff card (present in `state.staffCards`);
 * - the member must be **business staff**: management-company staff are
 *   employed by the player and never take a business destination
 *   (GDD D.4.2, MS-0MW3JXF6U00753LB);
 * - the slot must hold a business/community-space card;
 * - in competitive mode the acting seat must own the destination slot (the
 *   single-player no-op path is unchanged — no `ownerTaggedGrid`);
 * - the business name or one of its synergy types must match the staff's
 *   `allowedBusinessTypes` (`staffMatchesBusiness`; absent field = generalist);
 * - the slot must have a free employment slot (`getEmploymentCapacity`).
 *
 * @param state     Current game state.
 * @param staffId   ID of the hired staff card to place.
 * @param slotIndex Street-grid slot index.
 * @returns LegalityResult — legal when the placement may proceed. In
 *          competitive mode an opponent-owned destination is rejected with
 *          the shared ownership reason (`That business belongs to <seat>.`).
 */
export function canPlaceStaffOnBusiness(
  state: MainStreetState,
  staffId: string,
  slotIndex: number,
): import('@rule-engine').LegalityResult {
  const staffIndex = (state.staffCards ?? []).findIndex(c => c.id === staffId);
  if (staffIndex === -1) {
    return { legal: false, reason: `Staff card ${staffId} is not hired.` };
  }
  return canPlaceStaffCardOnBusiness(state, state.staffCards[staffIndex]!, slotIndex);
}

/**
 * Validates whether the given staff card may be placed at the given
 * street-grid slot, without any "already hired" gate.
 *
 * This is the shared placement predicate behind
 * {@link canPlaceStaffOnBusiness}: every legality check (management-company
 * scope, business present, competitive ownership, business-type match, free
 * employment slot) lives here and is applied identically to a hired member
 * and to a **market-row card** by the single-player AI's hire-and-place
 * enumeration (MS-0MWEWIP02006VNFO, Q3-A). The only thing the caller decides
 * is whether the card must already be a member of `state.staffCards`.
 *
 * @param state     Current game state.
 * @param card      Staff card (hired member or market-row template) to place.
 * @param slotIndex Street-grid slot index.
 * @returns LegalityResult — legal when the placement may proceed. In
 *          competitive mode an opponent-owned destination is rejected with
 *          the shared ownership reason (`That business belongs to <seat>.`).
 */
export function canPlaceStaffCardOnBusiness(
  state: MainStreetState,
  card: import('./MainStreetCardsTypes').StaffCard,
  slotIndex: number,
): import('@rule-engine').LegalityResult {
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    return { legal: false, reason: `Invalid slot index: ${slotIndex}.` };
  }
  // Type = assignment (GDD D.4.2/D.4.8 §1): management-company staff are
  // employed by the player and never carry a destination business, so an
  // attempt to place one is rejected (MS-0MW3JXF6U00753LB). The type comes
  // from the card's shipped marker (`handSlotsAdded` / `actionsPerTurn`) for
  // an unplaced member, and from its existing assignment otherwise.
  if (staffCardScope(card) === 'management-company') {
    return {
      legal: false,
      reason: `${card.name} is management-company staff and cannot be employed at a business.`,
    };
  }
  const business = state.streetGrid[slotIndex];
  if (!business) {
    return { legal: false, reason: 'Cannot place staff on an empty slot.' };
  }
  // Ownership gate (competitive only, MS-0MWBCWLZY001EA3W): a seat may only
  // employ staff at a business it owns. Placed before the type/capacity checks
  // so the ownership reason wins for an opponent-owned destination;
  // single-player carries no `ownerTaggedGrid`, so the gate is a no-op and
  // the existing reason ordering is unchanged there.
  const ownership = canActiveSeatActOnSlot(state, slotIndex);
  if (!ownership.legal) {
    return ownership;
  }
  if (!staffMatchesBusiness(card, business)) {
    return {
      legal: false,
      reason: `${card.name} cannot work at ${business.name} — business type does not match.`,
    };
  }
  if (!hasFreeEmploymentSlot(state, slotIndex)) {
    return { legal: false, reason: `${business.name} has no free employment slots.` };
  }
  return { legal: true };
}

/**
 * Reports whether at least one street-grid slot is a legal destination for
 * `card` (a market-row template or a hired member).
 *
 * Reuses the single shared placement predicate
 * {@link canPlaceStaffCardOnBusiness}, so the hire-time "is there somewhere for
 * this member to work?" check applies exactly the same business-type match,
 * free-slot and competitive-ownership rules as the *Assign to business* action
 * (MS-0MWE64C6B002V3SO — no second type or ownership check).
 *
 * A business-staff hire is refused when this returns false: the producer's
 * decision (2026-12-05) is that a member with nowhere to work must not be
 * hireable (Q2-A), which supersedes the earlier hire-unassigned answer (Q2-B).
 *
 * @param state Current game state.
 * @param card  Staff card to test (unhired market template or hired member).
 * @returns true when a legal employment destination exists.
 */
export function hasLegalStaffDestination(state: MainStreetState, card: StaffCard): boolean {
  for (let slot = 0; slot < state.streetGrid.length; slot++) {
    if (canPlaceStaffCardOnBusiness(state, card, slot).legal) return true;
  }
  return false;
}

/**
 * Reports whether placing `staffId` at `slotIndex` is a **relocation** —
 * moving a member that is already employed at a different business
 * (MS-0MUOSUNYR0073SI1).
 *
 * The distinction drives the action economy: the initial placement of an
 * **unassigned** member (the *Assign to business* action, MS-0MWE64C6B002V3SO)
 * stays free, whereas relocating an employed member to another business costs
 * exactly 1 action point. `placeStaffOnBusiness` itself stays action-free and
 * reusable — the player-facing `placeStaffOnBusinessCommand` consults this
 * predicate to decide whether to charge the action.
 *
 * @param state     Current game state.
 * @param staffId   ID of the hired staff card.
 * @param slotIndex Target street-grid slot index.
 * @returns true when the member is currently employed somewhere else.
 */
export function isStaffRelocation(
  state: MainStreetState,
  staffId: string,
  slotIndex: number,
): boolean {
  const staff = (state.staffCards ?? []).find(c => c.id === staffId);
  return !!staff && staff.employedAtSlot != null && staff.employedAtSlot !== slotIndex;
}

/**
 * Validates whether a hired staff member may be **moved** (relocated) from
 * its current business to `slotIndex` (MS-0MUOSUKUC004G2VO, parent AC4).
 *
 * A move is a specific case of placement: the member must already be
 * employed at a *different* business, and the target must satisfy the normal
 * placement rules (business-type match + free employment capacity) via
 * `canPlaceStaffOnBusiness`. The initial placement of an unassigned member
 * (the *Assign to business* action) is not a move — use `canPlaceStaffOnBusiness` for that path.
 *
 * Relocation therefore inherits the competitive ownership gate from
 * `canPlaceStaffOnBusiness` with no duplicate check: an opponent-owned
 * destination is rejected with the shared `That business belongs to <seat>.`
 * reason. Single-player states are unaffected.
 *
 * @param state     Current game state.
 * @param staffId   ID of the hired staff card to move.
 * @param slotIndex Target street-grid slot index.
 * @returns LegalityResult — legal when the relocation may proceed.
 */
export function canMoveStaffOnBusiness(
  state: MainStreetState,
  staffId: string,
  slotIndex: number,
): import('@rule-engine').LegalityResult {
  const staff = (state.staffCards ?? []).find(c => c.id === staffId);
  if (!staff) {
    return { legal: false, reason: `Staff card ${staffId} is not hired.` };
  }
  if (staff.employedAtSlot == null) {
    return { legal: false, reason: `${staff.name} is not currently employed — nothing to move.` };
  }
  if (staff.employedAtSlot === slotIndex) {
    return { legal: false, reason: `${staff.name} is already employed at that business.` };
  }
  return canPlaceStaffOnBusiness(state, staffId, slotIndex);
}

/**
 * Moves (relocates) an employed staff member from its current business to
 * `slotIndex` (MS-0MUOSUKUC004G2VO, parent AC4).
 *
 * Reuses `placeStaffOnBusiness` so `allowedBusinessTypes`, employment
 * capacity and the `business.employedStaff` / `staff.employedAtSlot`
 * invariants are enforced by the single shared placement path. Engine-level
 * and therefore action-free: the 1-action-point relocation cost is charged
 * by the player-facing `moveStaffCommand`.
 *
 * @param state     Current game state (mutated in-place).
 * @param staffId   ID of the hired, employed staff card to move.
 * @param slotIndex Destination street-grid slot index.
 * @throws Error when the relocation is illegal (not employed, same slot,
 *         type mismatch, full destination, empty slot, or — competitive only —
 *         an opponent-owned destination).
 */
export function moveStaffOnBusiness(
  state: MainStreetState,
  staffId: string,
  slotIndex: number,
): void {
  // Defensive ownership assertion (MS-0MWBCWLZY001EA3W): refuse to relocate a
  // member onto another seat's business even if this write path ever bypassed
  // `canMoveStaffOnBusiness`.
  assertActiveSeatOwnsSlot(state, slotIndex);
  const legality = canMoveStaffOnBusiness(state, staffId, slotIndex);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }
  placeStaffOnBusiness(state, staffId, slotIndex);
}

/**
 * Places a hired staff member at the given street-grid slot
 * (CG-0MU3BTSQ8006ZRCU AC1-AC3). Sets the member's `employedAtSlot` and
 * registers it on the business's `employedStaff` list (the per-business
 * source of truth, CG-0MTIOLY2A0092OT1 AC2). Per-business buffs then apply
 * only to that business.
 *
 * Free: adjusts employment only — no action or coins are consumed (the
 * staff member was already hired). Undo/redo is provided by the command
 * wrapper (`placeStaffOnBusinessCommand`).
 *
 * @param state     Current game state (mutated in-place).
 * @param staffId   ID of the hired staff card to place.
 * @param slotIndex Street-grid slot index.
 * @throws Error when the placement is illegal (type mismatch, full slot,
 *         un-hired member, empty slot, or — competitive only — an
 *         opponent-owned destination).
 */
export function placeStaffOnBusiness(
  state: MainStreetState,
  staffId: string,
  slotIndex: number,
): void {
  // Defensive ownership assertion (MS-0MWBCWLZY001EA3W): never persist an
  // employment at a slot the acting seat does not own, even if this write
  // path ever bypassed `canPlaceStaffOnBusiness`.
  assertActiveSeatOwnsSlot(state, slotIndex);
  const legality = canPlaceStaffOnBusiness(state, staffId, slotIndex);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }
  const staff = (state.staffCards ?? []).find(c => c.id === staffId)!;
  // A staff member can only serve one business at a time: deregister from
  // any previous employment before placing at the new slot.
  if (staff.employedAtSlot != null && staff.employedAtSlot !== slotIndex) {
    deregisterStaffFromSlot(state, staff.employedAtSlot, staff.id);
  }
  staff.employedAtSlot = slotIndex;
  const business = state.streetGrid[slotIndex]!;
  if (!Array.isArray(business.employedStaff)) business.employedStaff = [];
  if (!business.employedStaff.some(m => m.id === staff.id)) {
    business.employedStaff.push(staff);
  }
}

/**
 * Removes a staff member's employment from a specific street-grid slot:
 * clears its `employedAtSlot` and pulls it off the business's
 * `employedStaff` list. The member remains a hired staff card (salary still
 * applies); to sell/lay off entirely use `layoffStaffCard`.
 *
 * @param state     Current game state (mutated in-place).
 * @param slotIndex Slot whose employed list holds the member.
 * @param staffId   ID of the staff member to remove.
 */
export function removeStaffFromBusiness(
  state: MainStreetState,
  staffId: string,
): void {
  const staff = (state.staffCards ?? []).find(c => c.id === staffId);
  if (!staff) {
    throw new Error(`Staff card ${staffId} is not hired.`);
  }
  const slotIndex = staff.employedAtSlot;
  if (slotIndex == null) return; // hand-slot member — nothing employed to remove
  deregisterStaffFromSlot(state, slotIndex, staffId);
  staff.employedAtSlot = undefined;
}

/**
 * Shared deregistration: removes `staffId` from the employed staff list of
 * the business at `slotIndex` (no-op when absent). Keeps
 * `business.employedStaff` and `staff.employedAtSlot` consistent.
 */
function deregisterStaffFromSlot(
  state: MainStreetState,
  slotIndex: number,
  staffId: string,
): void {
  const business = state.streetGrid[slotIndex];
  if (!business) return;
  if (business.family !== 'business' && business.family !== 'community-space') return;
  if (Array.isArray(business.employedStaff)) {
    business.employedStaff = business.employedStaff.filter(m => m.id !== staffId);
  }
}

/**
 * Counts how many staff members are currently employed at the given
 * street-grid slot (employedAtSlot === slotIndex).
 *
 * @param state     Current game state.
 * @param slotIndex Street-grid slot index.
 * @returns Number of employed staff at that slot.
 */
export function getEmployedStaffCountAt(state: MainStreetState, slotIndex: number): number {
  return getEmployedStaffForBusiness(state, slotIndex).length;
}

/**
 * Checks whether the business at the given slot has at least one free
 * employment slot (employed count < capacity).
 *
 * @param state     Current game state.
 * @param slotIndex Street-grid slot index.
 * @returns True when the business can accept another staff member.
 */
export function hasFreeEmploymentSlot(state: MainStreetState, slotIndex: number): boolean {
  return getEmployedStaffCountAt(state, slotIndex) < getEmploymentCapacity(state, slotIndex);
}

/**
 * Chance (in percent) that a staff applicant appears. Formula: min(
 * reputationPerTurn + incomePerTurn, 15). Capped at 15% per AC.
 */
const APPLICANT_CHANCE_CAP = 15;

/**
 * Predicate: is this street slot owned by the acting seat?
 *
 * Reuses the single canonical ownership resolver {@link getSlotOwnerId}, whose
 * untagged fallback is the active player, so single-player states (no
 * `ownerTaggedGrid`) always compare equal and the filter is a no-op there. In
 * competitive play an opponent-owned slot is excluded, so applicant
 * eligibility never reaches across seats.
 *
 * @param state     Current game state (read-only).
 * @param slotIndex Street-grid slot index.
 * @returns True when the acting seat owns the slot (always true single-player).
 */
function isActingSeatOwnedSlot(state: MainStreetState, slotIndex: number): boolean {
  return getSlotOwnerId(state, slotIndex) === (state.activePlayerId ?? 0);
}

/**
 * Computes the staff-applicant trigger chance: min(income + reputation, 15).
 *
 * Sum of baseIncome from the acting seat's own placed businesses plus their
 * reputationPerTurn (business + staff) on the street. In competitive play an
 * opponent's businesses contribute nothing, so they never raise the player's
 * applicant odds; single-player states (no `ownerTaggedGrid`) sum every placed
 * business exactly as before.
 *
 * @param state     Current game state.
 * @returns Effective income+reputation sum (before the 15% cap).
 */
export function computeApplicantChance(state: MainStreetState): number {
  // Sum business baseIncome
  let totalIncome = 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (card && (card.family === 'business' || card.family === 'community-space') && isActingSeatOwnedSlot(state, i)) {
      totalIncome += card.baseIncome;
    }
  }
  // Add reputationPerTurn from businesses
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (card && (card.family === 'business' || card.family === 'community-space') && isActingSeatOwnedSlot(state, i)) {
      totalIncome += card.reputationPerTurn ?? 0;
    }
  }
  return Math.min(totalIncome, APPLICANT_CHANCE_CAP);
}

/**
 * Checks whether the acting seat has at least one business with a free
 * employment slot.
 *
 * In competitive play only the acting seat's own businesses count (reusing
 * {@link isActingSeatOwnedSlot}); an opponent business with a free slot no
 * longer makes an applicant eligible. Single-player states (no
 * `ownerTaggedGrid`) are unchanged.
 *
 * @param state     Current game state.
 * @returns True when at least one eligible business exists.
 */
function hasEligibleBusiness(state: MainStreetState): boolean {
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (card && (card.family === 'business' || card.family === 'community-space')) {
      if (isActingSeatOwnedSlot(state, i) && hasFreeEmploymentSlot(state, i)) return true;
    }
  }
  return false;
}

/**
 * Picks a random eligible business slot — one owned by the acting seat that
 * has a free employment slot — weighted uniformly across eligible slots.
 *
 * In competitive play opponent-owned businesses are never candidates, so a
 * walk-on is only ever targeted at the acting seat's own street. Single-player
 * states (no `ownerTaggedGrid`) are unchanged.
 *
 * @param state     Current game state.
 * @returns The chosen slot index, or -1 when no eligible slot exists.
 */
function pickTargetSlot(state: MainStreetState): number {
  const eligible: number[] = [];
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (card && (card.family === 'business' || card.family === 'community-space')) {
      if (isActingSeatOwnedSlot(state, i) && hasFreeEmploymentSlot(state, i)) eligible.push(i);
    }
  }
  if (eligible.length === 0) return -1;
  const idx = state.rng() * eligible.length;
  return eligible[Math.floor(idx)];
}

/**
 * Resolves whether a staff applicant appears at day start. Uses the seeded
 * `state.rng` for determinism. Chance = min(income+rep, 15)%.
 *
 * In competitive play eligibility — the target slot, the chance sum and the
 * type-gate pool — is restricted to the acting seat's own businesses, so an AI
 * opponent's street presence neither raises the player's applicant rate nor
 * unlocks a specialist the player cannot employ. Single-player states (no
 * `ownerTaggedGrid`) are unchanged because the ownership predicate is a no-op
 * there.
 *
 * When triggered:
 * - Picks a random business owned by the acting seat with a free employment
 *   slot as the target.
 * - Draws a random StaffCard **with a business-type match** from the staff
 *   deck (CG-0MU3BTRGY0086CM9): only staff whose `allowedBusinessTypes`
 *   match at least one of the acting seat's own deployed businesses may walk
 *   on; generalist staff remain eligible (fallback). With no matching business
 *   at all, no applicant appears (the roll is consumed).
 * - Sets `pendingApplicant = { card, targetSlotIndex }`.
 *
 * When the acting seat owns no eligible business or the RNG roll fails,
 * nothing happens (the day's trigger is consumed exactly as the existing
 * "no eligible business" behaviour).
 *
 * @param state     Current game state (mutated — sets pendingApplicant).
 */
export function resolveStaffApplicant(state: MainStreetState): void {
  // Must have at least one eligible business
  if (!hasEligibleBusiness(state)) return;

  // Chance = min(income+rep, 15)%
  const chance = computeApplicantChance(state);
  if (chance <= 0) return;

  // Deterministic roll: roll in [0, 100), trigger if < chance.
  // Dev-only forced applicant (CG-0MTY9PB51008OG5A) bypasses the roll
  // while still respecting the eligible-slot and chance>0 guards above.
  if (!state.forcedStaffApplicant) {
    const roll = state.rng() * 100;
    if (roll >= chance) return;
  }

  // Pick a target slot
  const targetSlot = pickTargetSlot(state);
  if (targetSlot < 0) return;

  // Draw a random staff card from the deck
  const staffDeck = state.decks?.staff;
  if (!staffDeck || staffDeck.length === 0) return;

  // ── Business-type gating (CG-0MU3BTRGY0086CM9 AC1-AC3) ──────
  // Only staff whose `allowedBusinessTypes` match at least one deployed
  // business may walk on. Generalist staff (broad type coverage — or
  // legacy cards without the field) always match any deployed business, so
  // they naturally remain available when no specialist match exists
  // (AC3 fallback). When nothing matches (no deployed businesses, or only
  // mismatched types), no applicant appears — the trigger roll is consumed
  // (AC2). The dev-only forced applicant (CG-0MTY9PB51008OG5A) BYPASSES
  // the type gate so the cheat/debug tool can spawn any staff.
  let pool: readonly StaffCard[] = staffDeck;
  if (!state.forcedStaffApplicant) {
    const deployed = state.streetGrid.filter(
      (c, i): c is BusinessCard | CommunitySpaceCard =>
        c != null && isActingSeatOwnedSlot(state, i),
    );
    pool = staffDeck.filter((c) => deployed.some((b) => staffMatchesBusiness(c, b)));
    if (pool.length === 0) return;
  }

  // Pick a random card from the eligible pool
  const deckIdx = Math.floor(state.rng() * pool.length);
  const card = { ...pool[deckIdx] } as StaffCard;

  // Assign specialization skills if not already present
  if (!Array.isArray(card.specializationSkillIds)) {
    card.specializationSkillIds = serializeSkillIds(
      assignSkillsToApplicant(state.rng, staffCardScope(card)),
    );
  }

  // Set pending applicant
  (state as any).pendingApplicant = { card, targetSlotIndex: targetSlot };
}

/**
 * Checks whether the pending applicant can be hired (target slot has capacity).
 *
 * @param state     Current game state.
 * @returns True when the pending applicant can be hired.
 */
export function canHireStaffApplicant(state: MainStreetState): boolean {
  const pending = (state as any).pendingApplicant;
  if (!pending || pending.targetSlotIndex == null) return false;
  const slot = pending.targetSlotIndex as number;
  if (slot < 0 || slot >= state.streetGrid.length) return false;
  return hasFreeEmploymentSlot(state, slot);
}

/**
 * Hires the pending staff applicant: adds to staffCards with employedAtSlot,
 * costs 0 coins (no maxHandSize increase), and clears pendingApplicant.
 *
 * Salary is deducted in the next income phase via applyStaffOngoingCosts.
 *
 * @param state     Current game state (mutated).
 * @throws Error if no pending applicant, the slot is at capacity, or — in
 *         competitive mode — the target business is owned by another seat.
 */
export function hireStaffApplicant(state: MainStreetState): void {
  const pending = (state as any).pendingApplicant;
  if (!pending) {
    throw new Error('No pending applicant to hire');
  }
  if (!canHireStaffApplicant(state)) {
    throw new Error('Target slot is at employment capacity');
  }

  // Defensive ownership assertion (MS-0MWBCWLZY001EA3W): the applicant-hire
  // path never runs the placement legality helper, so it guards ownership
  // itself before adding the member to `staffCards` / the business's
  // `employedStaff`. No-op single-player.
  assertActiveSeatOwnsSlot(state, pending.targetSlotIndex as number);

  const card = { ...(pending.card as StaffCard), employedAtSlot: pending.targetSlotIndex } as StaffCard;

  // Add to staffCards with employedAtSlot
  state.staffCards.push(card);

  // Register the member on the business's employedStaff list
  // (CG-0MTIOLY2A0092OT1 AC2 — per-business employment source of truth).
  const business = state.streetGrid[pending.targetSlotIndex as number];
  if (business) {
    if (!Array.isArray(business.employedStaff)) business.employedStaff = [];
    business.employedStaff.push(card);
  }

  // Clear pending applicant
  (state as any).pendingApplicant = null;
}

/**
 * Declines the pending staff applicant: clears pendingApplicant with no
 * other effects. The declined card leaves the applicant pool (it is not
 * restored to the staff deck — the pool persists independently).
 *
 * @param state     Current game state (mutated).
 */
export function declineStaffApplicant(state: MainStreetState): void {
  (state as any).pendingApplicant = null;
}

/**
 * Lets go a staff member at the given index: removes from staffCards,
 * deducts 1 turn's salary (clamped at 0) from coins, and deducts the
 * salary-scaled lay-off reputation cost (clamped at 0). Buffs from this
 * member stop applying from the next income phase (handled automatically —
 * the member is removed before income).
 *
 * The reputation charge is `max(100, ceil(salary / 100) × 100)` — see
 * {@link layOffReputationCost}. Reputation ships in ×100 display units, so the
 * GDD D.4.2 §5 "1 reputation" rule (written before the rescale) is this
 * formula's 100-unit floor. The rule is applied uniformly to every lay-off
 * door because they all funnel through this function (MS-0MWC1T8K2000DWZA).
 *
 * @param state     Current game state (mutated).
 * @param idx       Index of the staff member to let go.
 */
export function letGoStaffMember(state: MainStreetState, idx: number): void {
  if (idx < 0 || idx >= state.staffCards.length) {
    throw new Error(`Invalid staff index: ${idx}`);
  }

  const member = state.staffCards[idx];
  const skills = getSalaryScopeSkills(member);
  const salary = computeStaffSalaryCost(skills, member.ongoingCost);

  // Deduct salary (clamped at 0) and the salary-scaled reputation cost
  // (×100 units, clamped at 0) — MS-0MWC1T8K2000DWZA.
  state.resourceBank.coins = Math.max(0, state.resourceBank.coins - salary);
  state.resourceBank.reputation = Math.max(
    0,
    state.resourceBank.reputation - layOffReputationCost(salary),
  );

  // Remove from staffCards
  state.staffCards.splice(idx, 1);

  // Deregister the member from its business's employedStaff list
  // (CG-0MTIOLY2A0092OT1 AC2 — per-business employment source of truth).
  removeStaffFromBusinessEmployedStaff(state, member);
}

/**
 * Removes a now-fired staff member from its business's `employedStaff` list
 * (per-business employment source of truth, CG-0MTIOLY2A0092OT1). No-op for
 * hand-slot members (no `employedAtSlot`) or when the slot is already empty.
 *
 * @param state  Current game state (mutated in-place).
 * @param member The staff member being removed from active staff.
 */
function removeStaffFromBusinessEmployedStaff(state: MainStreetState, member: StaffCard): void {
  const slotIndex = member.employedAtSlot;
  if (slotIndex == null) return;
  deregisterStaffFromSlot(state, slotIndex, member.id);
}

/** Mutates: consumes a pending applicant into staffCards with employedAtSlot (no hand slots). */

export function hireApplicantAction(state: MainStreetState): void {
  hireStaffApplicant(state);
}

/** Mutates: clears the pending applicant without effect. */

export function declineApplicantAction(state: MainStreetState): void {
  declineStaffApplicant(state);
}

/** Mutates: lets go of a staff member by index. */

export function letGoStaffAction(state: MainStreetState, idx: number): void {
  letGoStaffMember(state, idx);
}

// ── Bank Loans (MS-0MVPWS6WB008WP79) ────────────────────────

/**
 * Takes a bank loan by choosing one option from the configured loan menu.
 *
 * Effects on success (all three asserted by `tests/main-street/MainStreetLoans.test.ts`):
 * - the principal is credited to the borrowing seat's wallet immediately, via
 *   the `resourceBank` / `EconomyLedger` path (single-player) or the seat's
 *   `PlayerRecord` (competitive mode, mirroring the shared wallet when it is
 *   bound to that seat) — never by an ad-hoc wallet mutation; see
 *   {@link creditLoanPrincipal};
 * - the `ActiveLoan` is recorded in `state.loans` (one per `ownerId`);
 * - the decision is logged as a `gain` activity-log row.
 *
 * **No action point is spent**: this handler never calls `consumeAction`, so
 * `actionsRemaining`/`bankedActions` are unchanged (seed requirement — a loan
 * must not eat the seat's daily action).
 *
 * Refusal rules (see {@link canTakeLoan}) leave all resources untouched: the
 * legality check runs to completion before the first mutation and throws a
 * `Error` carrying the user-facing reason, matching the other command
 * implementations' contract.
 *
 * @param state       Current game state (mutated in-place on success).
 * @param optionIndex Index into `config.loanOptions`.
 * @param ownerId     Borrowing seat (defaults to the active seat).
 * @param opts        Optional {@link TakeLoanOptions}. Without
 *                    `allowDuringClosing` the `MarketPhase`-only precondition
 *                    is unchanged; with it, a take is also legal while the
 *                    closing is paused at the Turn Summary gate
 *                    (MS-0MVXYCIU00053HL1).
 * @returns The recorded {@link ActiveLoan}.
 * @throws Error with a user-facing reason when the loan is refused.
 */
export function takeLoan(
  state: MainStreetState,
  optionIndex: number,
  ownerId?: number,
  opts?: TakeLoanOptions,
): ActiveLoan {
  const legality = canTakeLoan(state, optionIndex, ownerId, opts);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }

  return recordLoan(state, optionIndex, ownerId);
}

/**
 * Records a loan and credits its principal — the shared successful half of
 * {@link takeLoan} and {@link acceptLoanOffer}.
 *
 * Deliberately performs **no legality checks**: the caller has already
 * validated the attempt (the normal `takeLoan` rules, or the bailout offer's
 * own eligibility). This keeps the acceptance path usable while the closing
 * sequence is paused outside `MarketPhase`.
 */
function recordLoan(
  state: MainStreetState,
  optionIndex: number,
  ownerId?: number,
  source: 'taken' | 'bailout' = 'taken',
): ActiveLoan {
  const seatId = loanOwnerId(state, ownerId);
  const option = optionsFor(state)[optionIndex];
  const loan = buildActiveLoan(state, option, seatId);

  state.loans = state.loans ?? [];
  state.loans.push(loan);
  creditLoanPrincipal(state, seatId, loan.principal);
  // One-off attribution (MS-0MWBZDNH3006DXV7): the principal credit lands in
  // the one-off residual, so it is attributed to the loan source — the
  // MarketPhase take (`loanTaken`) or an accepted bailout (`loanBailout`).
  recordOneOffAttribution(
    state,
    source === 'bailout' ? { loanBailout: loan.principal } : { loanTaken: loan.principal },
    seatId,
  );

  addLog(
    state,
    seatId,
    `Took a bank loan: +€${loan.principal} principal, €${loan.perTurnRepayment}/turn for ` +
      `${loan.termTurns} turns (€${loan.totalRepayment} total) ` +
      `(${describeEventEffects(loan.principal, 0)})`,
    classifyEffect(loan.principal, 0),
    'take-loan',
  );

  return loan;
}

/**
 * Resolves a pending bankruptcy bailout offer by accepting one of the
 * presented options (Bank Loans epic MS-0MVL6DZI0000F6CG, slice
 * MS-0MVPWS9L9001PVXG).
 *
 * The closing sequence pauses outside `MarketPhase`, so this path deliberately
 * bypasses {@link canTakeLoan}'s phase and pending-offer gates — the offer
 * itself is the authorisation. The remaining one-active-loan rule, the loan
 * menu and the enabled flag are still enforced before anything is mutated.
 *
 * @param state  Current game state (mutated). Must hold a pending offer.
 * @param option The chosen option: a {@link LoanOption} from the presented
 *               menu, an index into it, or omitted to use the AI/headless
 *               policy (the largest option — {@link largestBailoutOption}).
 * @returns The recorded {@link ActiveLoan}.
 * @throws Error when no offer is pending, the loan rules refuse the seat, or
 *         the chosen option is not part of the presented menu.
 */
export function acceptLoanOffer(
  state: MainStreetState,
  option?: LoanOption | number,
): ActiveLoan {
  const pending = state.pendingLoanOffer;
  if (!pending) {
    throw new Error('No pending loan offer to accept.');
  }
  if (!state.config.loansEnabled) {
    throw new Error('Bank loans are disabled in this game.');
  }
  if (activeLoanFor(state, pending.ownerId)) {
    throw new Error('One loan at a time: this seat already holds an active loan.');
  }

  const chosen = resolveOfferedOption(pending.options, option);
  if (!chosen) {
    throw new Error('The chosen option is not part of the presented loan menu.');
  }
  const menuIndex = optionsFor(state).findIndex(
    (candidate) =>
      candidate.principal === chosen.principal && candidate.termTurns === chosen.termTurns,
  );
  if (menuIndex < 0) {
    throw new Error('The chosen option is not part of the configured loan menu.');
  }

  // Clear the decision before recording the loan: the offer must not survive
  // as a second decision, and `recordLoan` bypasses the pending-offer gate.
  state.pendingLoanOffer = null;
  return recordLoan(state, menuIndex, pending.ownerId, 'bailout');
}

/**
 * Resolves the caller's bailout choice against the presented menu.
 *
 * Accepts an option object (matched by principal + term), an index into the
 * presented list, or `undefined` for the deterministic AI/headless policy.
 */
function resolveOfferedOption(
  offered: readonly LoanOption[],
  choice?: LoanOption | number,
): LoanOption | undefined {
  if (choice === undefined) return largestBailoutOption(offered);
  if (typeof choice === 'number') return offered[choice];
  return offered.find(
    (option) =>
      option.principal === choice.principal && option.termTurns === choice.termTurns,
  );
}

/**
 * Credits a loan principal to the borrowing seat's wallet through the
 * established economy path, and keeps the ledger in step.
 *
 * Wallet resolution mirrors the bind/restore model
 * (`bindCompetitiveSeat` / `restoreCompetitiveSeat`, MainStreetAiStrategy):
 *
 * - **Single-player** (no `PlayerRecord` for the seat): the shared
 *   `state.resourceBank` is the wallet — the principal is credited there and
 *   `syncResourceBankToLedger` records it against the `EconomyLedger`.
 * - **Competitive** (`state.players` present): the seat's `PlayerRecord` is
 *   the authoritative wallet at rest, so the principal is credited there.
 *   While a seat is bound its record and the shared wallet mirror one another
 *   (`bindCompetitiveSeat` copies record → shared wallet), so the credit is
 *   mirrored into `resourceBank` only when that mirror currently holds —
 *   otherwise a later `bind` propagates the record's balance on its own and a
 *   stale shared wallet belonging to another seat is never inflated.
 *
 * Consumes no RNG; keeps `state.resourceBank` and `state.ledger` consistent
 * whenever either was written.
 */
export function creditLoanPrincipal(
  state: MainStreetState,
  seatId: number,
  principal: number,
): void {
  const seat = state.players?.find((player) => player.playerId === seatId);
  if (!seat) {
    state.resourceBank.coins += principal;
    syncResourceBankToLedger(state);
    return;
  }

  // Bound-seat mirror: the shared wallet still equals the seat's balance
  // before the credit ⇒ the seat is bound, so keep both views in step.
  const mirrorBound = state.resourceBank.coins === seat.coins;
  seat.coins += principal;
  if (mirrorBound) {
    state.resourceBank.coins += principal;
  }
  syncResourceBankToLedger(state);
}

