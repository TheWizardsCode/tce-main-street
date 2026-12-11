/**
 * Main Street: Purchases
 *
 * Purchase legality and execution for business/upgrade/event/staff cards,
 * buy-and-place, and playing upgrades/events from hand.
 *
 * Import graph: depends on `MainStreetMarketTypes`,
 * `MainStreetMarketUtils`, and `MainStreetMarketHand`.
 *
 * @module
 */

import type { LegalityResult } from '@rule-engine';
import type { MainStreetState } from './MainStreetState';
import { addLog, describeEventEffects, classifyEffect } from './MainStreetState';
import type { BusinessCard, UpgradeCard, EventCard, SynergyType } from './MainStreetCards';
import { updateNeighborsOnPlacement, tagSlotOwnerIfCompetitive } from './MainStreetAdjacency';
import { canActiveSeatActOnSlot } from './MainStreetAdjacencyOwner';
import { resolveEvent, raisePiggybackDecisions, hasLegalStaffDestination } from './MainStreetEngine';
import { staffCardScope } from './MainStreetStaffSkills';
import type { PurchaseResult } from './MainStreetMarketTypes';
import { findTargetBusinessSlot } from './MainStreetMarketUtils';
import { canAddToHand, validateHandIndex } from './MainStreetMarketHand';
import { computeUpgradeCostDiscount, computePurchaseCostDiscount, computeEffectiveBusinessPurchaseCost, computeBusinessAcquisitionPricing } from './MainStreetStaffBuffs';
import { recordOneOffAttribution } from './MainStreetOneOffAttribution';

/**
 * Effective coin cost of an upgrade at a specific business, after the
 * per-business `upgradeCostDiscount` staff buff (CG-0MTKMGL66004I0PC).
 *
 * The discount is subtracted from the upgrade's LISTED (base) cost and the
 * result is floored at 0; staff employed at other businesses never discount
 * this business's upgrades. Pure; consumes no RNG.
 *
 * @param state      Current game state.
 * @param card       The upgrade card being bought/applied.
 * @param targetSlot Street-grid slot of the business being upgraded.
 * @returns Non-negative discounted base cost.
 */
export function effectiveUpgradeCost(
  state: MainStreetState,
  card: UpgradeCard,
  targetSlot: number,
): number {
  return Math.max(0, card.cost - computeUpgradeCostDiscount(state, targetSlot));
}

/**
 * Street-grid slots holding a business this upgrade card can target: matching
 * business name, exactly the required level, and still below `maxLevel`.
 *
 * Deliberately excludes ownership and affordability — those are gated by
 * {@link canBuyAndPlaceUpgrade}, so a caller asking "could any target accept
 * this drop?" gets the same answer the drop gate gives.
 *
 * Pure: never mutates state and consumes no RNG.
 */
function eligibleUpgradeTargetSlots(
  state: MainStreetState,
  card: UpgradeCard,
): number[] {
  const requiredLevel = card.requiredLevel ?? 0;
  const slots: number[] = [];
  for (let i = 0; i < state.streetGrid.length; i++) {
    const biz = state.streetGrid[i];
    if (biz === null) continue;
    if (biz.name !== card.targetBusiness) continue;
    if (biz.level !== requiredLevel) continue;
    if (biz.level >= biz.maxLevel) continue;
    slots.push(i);
  }
  return slots;
}

/**
 * Lowest effective upgrade cost across every eligible target business on the
 * street (used when no target slot is known yet, e.g. AI bank planning).
 * Falls back to the listed cost when no business is eligible.
 *
 * @param state Current game state.
 * @param card  The upgrade card.
 * @returns The best (lowest) effective base cost. Pure; consumes no RNG.
 */
export function bestEffectiveUpgradeCost(
  state: MainStreetState,
  card: UpgradeCard,
): number {
  let best = card.cost;
  for (const slot of eligibleUpgradeTargetSlots(state, card)) {
    best = Math.min(best, effectiveUpgradeCost(state, card, slot));
  }
  return best;
}

/**
 * The +50% drag/composite premium on an upgrade's **already discounted**
 * listed cost (`Math.ceil(cost * 1.5 * 2) / 2`).
 *
 * Ordering (CG-0MTKMGL66004I0PC): callers must pass the discounted listed
 * cost, so the per-business upgrade discount is never compounded by the
 * premium.
 *
 * Pure: never mutates state and consumes no RNG.
 */
export function upgradeDragPremiumOf(discountedListedCost: number): number {
  return Math.ceil(discountedListedCost * 1.5 * 2) / 2;
}

/**
 * Resolved price/action pair for a market→business **upgrade drag**.
 *
 * @see computeUpgradeDragPricing
 */
export interface UpgradeDragPricing {
  /** Discounted listed cost at the resolved target (discount first, no premium). */
  listedCost: number;
  /** Discounted listed cost with the +50% premium, rounded up to 0.5. */
  premiumCost: number;
  /** Price the drag charges: listed at ≥ 2 actions, premium at ≤ 1 action. */
  price: number;
  /** Extra actions consumed on top of the drag's own action (1 on parity). */
  extraActions: number;
  /** True when the +50% premium applies (≤ 1 action remaining). */
  premiumApplies: boolean;
}

/**
 * Resolves ONE price/action pair for a market→business upgrade drag from the
 * current daily action budget — the single source of truth shared by the
 * pickup veto, the drop-zone acceptance (`canAccept` / highlights) and the
 * executed undoable command (MS-0MVKT3TZF0091IHC).
 *
 * Composite parity (CG-0MT24X0SX007RLHN), identical to the business drag:
 *
 * - **≥ 2 actions** — charge the discounted **listed** cost and consume the
 *   drag's action plus the placement action (`extraActions: 1`), so the drag
 *   is never cheaper than the click composite.
 * - **≤ 1 action** — charge the discount-first **+50% premium** and consume
 *   only the drag's own action (`extraActions: 0`); the premium replaces the
 *   placement action.
 *
 * The per-business upgrade discount is applied to the LISTED cost first
 * (CG-0MTKMGL66004I0PC).
 *
 * @param state            Current game state (read-only).
 * @param card             The upgrade card in the market.
 * @param targetSlot       Target business slot. When omitted (e.g. the pickup
 *                         gate, which has no slot yet) the cheapest eligible
 *                         target is used, falling back to the card's listed
 *                         cost when no business is eligible.
 * @param actionsRemaining Daily action budget to price against (defaults to
 *                         `state.actionsRemaining`).
 * @returns The resolved pricing.
 */
export function computeUpgradeDragPricing(
  state: MainStreetState,
  card: UpgradeCard,
  targetSlot?: number,
  actionsRemaining: number = state.actionsRemaining,
): UpgradeDragPricing {
  let listedCost: number;
  if (targetSlot !== undefined) {
    listedCost = effectiveUpgradeCost(state, card, targetSlot);
  } else {
    listedCost = bestEffectiveUpgradeCost(state, card);
  }

  const premiumCost = upgradeDragPremiumOf(listedCost);
  const premiumApplies = actionsRemaining <= 1;

  return {
    listedCost,
    premiumCost,
    price: premiumApplies ? premiumCost : listedCost,
    extraActions: premiumApplies ? 0 : 1,
    premiumApplies,
  };
}

/**
 * Human-readable reason an upgrade drag is illegal, or `undefined` when it is
 * legal (MS-0MVKT3TZF0091IHC AC4).
 *
 * Reuses the drop gate's `LegalityResult` reason when a target slot is known,
 * so a rejected drop explains itself with the same wording the execution
 * would use. Without a slot (a vetoed pickup) the reason covers the pickup
 * gate's own checks: no actions, no eligible business, or the coins needed at
 * the applicable (premium or listed) price.
 *
 * @param state      Current game state (read-only).
 * @param cardId     ID of the Upgrade card in the market.
 * @param targetSlot Optional drop target slot.
 * @returns A reason string, or `undefined` when the drag would be legal.
 */
export function upgradeDragVetoReason(
  state: MainStreetState,
  cardId: string,
  targetSlot?: number,
): string | undefined {
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'upgrade',
  ) as UpgradeCard | undefined;
  if (!card) return 'This card is not in the upgrade market.';

  if (state.actionsRemaining <= 0) {
    return 'No actions remaining this week. End your turn to start next week.';
  }

  if (targetSlot !== undefined) {
    const pricing = computeUpgradeDragPricing(state, card, targetSlot);
    const legality = canBuyAndPlaceUpgrade(state, cardId, targetSlot, pricing.price);
    return legality.legal ? undefined : legality.reason;
  }

  const slots = eligibleUpgradeTargetSlots(state, card);
  if (slots.length === 0) return 'No valid business to upgrade.';

  const pricing = computeUpgradeDragPricing(state, card);
  if (state.resourceBank.coins < pricing.price) {
    return pricing.premiumApplies
      ? `Need ${pricing.price} at premium, have ${state.resourceBank.coins}.`
      : `Need ${pricing.price}, have ${state.resourceBank.coins}.`;
  }

  // Affordability is satisfied for the cheapest target — the pickup is legal
  // when ANY eligible target would accept the drop at the shared price.
  const anyLegal = slots.some((slot) => {
    const slotPricing = computeUpgradeDragPricing(state, card, slot);
    return canBuyAndPlaceUpgrade(state, cardId, slot, slotPricing.price).legal;
  });
  return anyLegal ? undefined : 'No valid business to upgrade.';
}

/**
 * Checks whether the player can purchase a Business card from the market
 * and place it on a specific grid slot.
 *
 * @param state   Current game state.
 * @param cardId  ID of the Business card in the market.
 * @param slotIndex  Target street grid slot (0-based).
 * @param options Optional price-aware gating. When `actionsRemaining` is
 *                supplied, the affordability check uses the applicable
 *                same-turn composite price/action rule
 *                ({@link computeBusinessAcquisitionPricing}) instead of the
 *                plain discounted listed cost — so the AI/harness never
 *                enumerate an acquisition it cannot afford at the charged
 *                price. Omitted keeps the legacy listed-cost gate used by the
 *                player drag/click pre-gates (whose own composite check is
 *                applied separately).
 * @returns LegalityResult indicating whether the action is permitted.
 */
export function canPurchaseBusiness(
  state: MainStreetState,
  cardId: string,
  slotIndex: number,
  options?: { actionsRemaining?: number },
): LegalityResult {
  // Find card in market
  const card = state.market.cards.find(c => c.id === cardId);
  if (!card) {
    return { legal: false, reason: 'Card not found in the market.' };
  }

  // Only business/community-space cards occupy street-grid slots. Staff are
  // hired via the 'hire-staff' action (CG-0MT4WXNR80090FXZ grew the staff
  // pool, so a bare cost check no longer keeps staff out of this action).
  if (card.family !== 'business' && card.family !== 'community-space') {
    return {
      legal: false,
      reason: `${card.name} cannot be placed on the street. Only business and community-space cards can be bought here.`,
    };
  }

  // Check coins against the applicable cost. By default this is the effective
  // (discounted) listed cost. When a pre-consumption action budget is supplied
  // (AI/harness), it is the same composite price the acquisition will charge:
  // 2 actions → discount-first listed cost; 1 action → discount-first +50%
  // premium. Delivery Driver adjacency discount (GDD D.4.3 /
  // MS-0MW3JXF6U00753LB) is resolved against the destination slot, so it never
  // leaks street-wide.
  const applicableCost =
    options?.actionsRemaining !== undefined
      ? computeBusinessAcquisitionPricing(
          state,
          card.cost,
          slotIndex,
          options.actionsRemaining,
        ).price
      : computeEffectiveBusinessPurchaseCost(state, card.cost, slotIndex);
  if (state.resourceBank.coins < applicableCost) {
    return { legal: false, reason: `Not enough coins. Need ${applicableCost}, have ${state.resourceBank.coins}.` };
  }

  // Validate slot index
  if (slotIndex < 0 || slotIndex >= state.streetGrid.length) {
    return { legal: false, reason: `Invalid slot index: ${slotIndex}. Must be 0-${state.streetGrid.length - 1}.` };
  }

  // Check slot is empty
  if (state.streetGrid[slotIndex] !== null) {
    return { legal: false, reason: `Slot ${slotIndex} is already occupied.` };
  }

  return { legal: true };
}

/**
 * Checks whether the player can purchase an Upgrade card and apply it
 * to a matching business on the street.
 *
 * Searches the single market row for upgrade-family cards.
 * The upgrade's `requiredLevel` must be ≤ the target business's current `level`.
 *
 * @param state   Current game state.
 * @param cardId  ID of the Upgrade card in the market row.
 * @returns LegalityResult indicating whether the action is permitted.
 */
export function canPurchaseUpgrade(
  state: MainStreetState,
  cardId: string,
  targetSlot?: number,
): LegalityResult {
  // Find card in the market (must be an upgrade)
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'upgrade',
  ) as UpgradeCard | undefined;
  if (!card) {
    return { legal: false, reason: 'Card not found in the upgrade market.' };
  }

  // Ownership gate (competitive only): an upgrade may only target a business
  // the acting seat owns. With an explicit slot, reject it here so the caller
  // gets an ownership-specific reason; without one, default target resolution
  // below is ownership-filtered by `findTargetBusinessSlot`.
  if (targetSlot !== undefined) {
    const ownership = canActiveSeatActOnSlot(state, targetSlot);
    if (!ownership.legal) return ownership;
  }

  // Per-business upgrade discount (CG-0MTKMGL66004I0PC): resolve the discount
  // for the target business BEFORE the coin check, so a Financial Advisor
  // employed at the target can make an otherwise-unaffordable upgrade
  // affordable. With no explicit slot, use the same default target
  // `purchaseUpgrade` resolves (`findTargetBusinessSlot`) so the `can*` and
  // `do*` paths can never diverge. Unknown/out-of-range slots contribute no
  // discount here; the target check below rejects them.
  const discountSlot =
    targetSlot !== undefined
      ? (targetSlot >= 0 && targetSlot < state.streetGrid.length ? targetSlot : undefined)
      : findTargetBusinessSlot(state, card);
  const discount =
    discountSlot !== undefined && discountSlot !== -1
      ? computeUpgradeCostDiscount(state, discountSlot)
      : 0;
  const effectiveCost = Math.max(0, card.cost - discount);

  // Check coins against the discounted cost
  if (state.resourceBank.coins < effectiveCost) {
    return { legal: false, reason: `Not enough coins. Need ${effectiveCost}, have ${state.resourceBank.coins}.` };
  }

  // Check a matching business is placed on the street at the required level
  const requiredLevel = card.requiredLevel ?? 0;
  const hasTarget =
    targetSlot !== undefined
      ? (() => {
          const b = state.streetGrid[targetSlot];
          return (
            b !== null &&
            b !== undefined &&
            b.name === card.targetBusiness &&
            b.level === requiredLevel &&
            b.level < b.maxLevel
          );
        })()
      : findTargetBusinessSlot(state, card) !== -1;
  if (!hasTarget) {
    return {
      legal: false,
      reason: `No eligible ${card.targetBusiness} on the street to upgrade (requires level ${requiredLevel}, below max level).`,
    };
  }

  return { legal: true };
}

/**
 * Budget-independent event acquisition legality: card exists, is an
 * Investment-trigger event, and the hand has room. Shared by
 * `canPurchaseEvent` (player-facing eligibility, action-aware) and
 * `purchaseEvent` (engine helper, invoked *after* `consumeAction` has
 * already charged the action — so it must not re-check the budget).
 */
function canTakeEventToHand(
  state: MainStreetState,
  cardId: string,
): LegalityResult {
  // Find card in the market (must be an event)
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'event',
  ) as EventCard | undefined;
  if (!card) {
    return { legal: false, reason: 'Card not found in the event market.' };
  }

  // Only Investment-trigger events can be taken
  if (card.trigger !== 'Investment') {
    return { legal: false, reason: 'Incident events cannot be purchased; they are drawn automatically.' };
  }

  // Hand capacity is the only card-level limit — no separate "max 1 held
  // Investment" rule.
  return canAddToHand(state);
}

/**
 * Checks whether the player can take an Event card from the market into their
 * hand.
 *
 * Taking an Investment event costs one daily action (CG-0MTFWBNL30043ZBM),
 * matching the business-card move-to-hand economy: it is held in the
 * player's hand (any mix of business and event cards, up to `maxHandSize`
 * total) and its listed cost is paid only when the event is played from
 * hand during the MarketPhase — the move itself costs no coins. Incident
 * events are drawn automatically (not taken by hand).
 *
 * This is the player-facing (controller/AI) predicate and therefore includes
 * the action-budget gate. The engine execution path charges the action via
 * `consumeAction` and then calls `purchaseEvent`, which uses the
 * budget-independent `canTakeEventToHand` instead.
 *
 * @param state   Current game state.
 * @param cardId  ID of the Event card in the market.
 * @returns LegalityResult indicating whether the action is permitted.
 */
export function canPurchaseEvent(
  state: MainStreetState,
  cardId: string,
): LegalityResult {
  const base = canTakeEventToHand(state, cardId);
  if (!base.legal) {
    return base;
  }

  // One daily action, exactly like a business move-to-hand
  // (CG-0MTFWBNL30043ZBM). No coin check: the cost is paid when the event is
  // executed from hand (CG-0MT5W1V4D007NN8Q).
  if ((state.actionsRemaining ?? 0) <= 0) {
    return { legal: false, reason: 'No actions remaining this week. End your turn to start next week.' };
  }

  return { legal: true };
}

/**
 * Whether the Investment event at handIndex can be played this turn.
 * Same-week composite (CG-0MTFWBNL30043ZBM): playing the event just moved
 * to hand this week (justMovedEventCardId) is free; otherwise costs 1 action.
 */
export function canPlayEvent(
  state: MainStreetState,
  handIndex: number,
): LegalityResult {
  const hand = state.hand ?? [];
  if (handIndex < 0 || handIndex >= hand.length) {
    return { legal: false, reason: `Invalid hand index: ${handIndex}.` };
  }
  const card = hand[handIndex] as any;
  if (!card || card.family !== 'event') {
    return { legal: false, reason: `Card at hand index ${handIndex} is not an Investment event.` };
  }
  if ((card as any).trigger !== 'Investment') {
    return { legal: false, reason: 'Incident events cannot be played from hand.' };
  }
  const isSameWeek = (state as any).justMovedEventCardId != null && (state as any).justMovedEventCardId === card.id;
  if (!isSameWeek && (state.actionsRemaining ?? 0) <= 0) {
    return { legal: false, reason: 'No actions remaining this week. End your turn to start next week.' };
  }
  if (state.resourceBank.coins < card.cost) {
    return { legal: false, reason: `Not enough coins to play ${card.name} from hand. Need ${card.cost}, have ${state.resourceBank.coins}.` };
  }
  // ── Grand Opening placement gate (CG-0MTIOCBH400970OB) ──
  // Grand Opening Sale can only be played from hand during a turn where a
  // business was placed onto the street grid. The gate arms when any
  // placement path succeeds (purchaseBusiness / playBusinessFromHand /
  // buyAndPlaceBusiness) and resets at WeekStart.
  if (String((card as any).id).startsWith('evt-grand-opening') && !(state as any).businessPlacedThisTurn) {
    return { legal: false, reason: `Grand Opening Sale can only be played on a turn where a business was placed on the street grid.` };
  }
  return { legal: true };
}

// ── Market Refill ───────────────────────────────────────────

/**
 * Refills all empty slots in the business market from the business deck.
 * Called after initial setup or if the market is partially empty.
 */

/**
 * Purchases a Business card from the market, places it on the street grid,
 * deducts coins, and refills the market slot.
 *
 * @param state     Current game state (mutated in-place).
 * @param cardId    ID of the Business card in the market.
 * @param slotIndex Target street grid slot (0-based).
 * @param priceOverride Optional final coin price to charge instead of the
 *                      discount-first listed cost. The AI's `buy-business`
 *                      composite passes the same-turn applicable price
 *                      (listed at ≥ 2 actions, +50% premium at 1 action)
 *                      resolved by
 *                      {@link computeBusinessAcquisitionPricing}, so this
 *                      path never charges less than the player.
 * @returns PurchaseResult on success.
 * @throws Error if the action is illegal.
 */
export function purchaseBusiness(
  state: MainStreetState,
  cardId: string,
  slotIndex: number,
  priceOverride?: number,
): PurchaseResult {
  const legality = canPurchaseBusiness(state, cardId, slotIndex);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }

  const marketIndex = state.market.cards.findIndex(c => c.id === cardId);
  const card = state.market.cards[marketIndex];

  // Delivery Driver adjacency discount (GDD D.4.3 / MS-0MW3JXF6U00753LB):
  // resolved against the destination slot, so it never leaks street-wide.
  const purchaseDiscount = computePurchaseCostDiscount(state, slotIndex);
  const effectiveCost = priceOverride ?? Math.max(0, card.cost - purchaseDiscount);
  if (state.resourceBank.coins < effectiveCost) {
    throw new Error(`Not enough coins. Need ${effectiveCost}, have ${state.resourceBank.coins}.`);
  }

  // Deduct effective (discounted) cost
  state.resourceBank.coins -= effectiveCost;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a business bought and placed
  // is a market purchase — it lands in the one-off residual, so the
  // breakdown records the spend under Market purchase.
  recordOneOffAttribution(state, { marketPurchaseCost: -effectiveCost });

  // Remove from market
  state.market.cards.splice(marketIndex, 1);

  // Place on grid (card may be BusinessCard or CommunitySpaceCard; both have same grid mechanics)
  state.streetGrid[slotIndex] = card as BusinessCard;

  // Incrementally update the new card's and all affected neighbors' cached values
  updateNeighborsOnPlacement(state, slotIndex);
  // Record ownership on the owner-tagged grid (competitive; no-op single-player).
  tagSlotOwnerIfCompetitive(state, slotIndex);

  // Arm Grand Opening placement gate (CG-0MTIOCBH400970OB).
  (state as any).businessPlacedThisTurn = true;
  // Record the placed card's synergy types for the dynamic Grand Opening
  // payoff (MS-0MVCS1NOH0074YY2): most recent placement wins. The market
  // row may hold any family, but legality restricts placement to
  // business/community-space (both expose `synergyTypes`).
  const placedSynergies = (card as { synergyTypes?: readonly SynergyType[] }).synergyTypes ?? [];
  (state as any).placedSynergiesThisTurn = [...placedSynergies];

  // Note: market is not refilled immediately. Replenishment occurs at start of next turn.
  const refilled = false;

  addLog(state, `Placed ${card.name} in slot ${slotIndex} (-€${effectiveCost}, ${describeEventEffects(-effectiveCost, 0)})`, classifyEffect(-effectiveCost, 0), 'place-business');

  return { card, cost: effectiveCost, refilled };
}

/**
 * Whether the upgrade card at `handIndex` can be played onto the business at
 * `targetSlot` without mutating state (CG-0MUUDWIXG009IB0W).
 *
 * Non-mutating mirror of {@link playUpgradeFromHand}: validates the hand
 * index, the card family, the target-eligibility rules (name match, level,
 * max-level) and affordability against the per-business discounted cost.
 * The UI calls this **before** clearing the selection, changing `uiPhase` or
 * starting the card-transfer animation, so an illegal attempt leaves the
 * game exactly as it was.
 *
 * @param state      Current game state (read-only).
 * @param handIndex  Index of the upgrade card in state.hand.
 * @param targetSlot Optional specific target slot. When omitted, any eligible
 *                   business on the street is accepted.
 * @returns LegalityResult indicating whether the upgrade may be played.
 */
export function canPlayUpgradeFromHand(
  state: MainStreetState,
  handIndex: number,
  targetSlot?: number,
): LegalityResult {
  const hand = state.hand ?? [];
  if (handIndex < 0 || handIndex >= hand.length) {
    return { legal: false, reason: `Invalid hand index: ${handIndex}. Hand has ${hand.length} cards.` };
  }

  const card = hand[handIndex];
  if (card.family !== 'upgrade') {
    return { legal: false, reason: `Card at hand index ${handIndex} is not an upgrade card.` };
  }
  const upgrade = card as UpgradeCard;

  let businessIndex: number;
  if (targetSlot !== undefined) {
    const ownership = canActiveSeatActOnSlot(state, targetSlot);
    if (!ownership.legal) return ownership;
    const biz = state.streetGrid[targetSlot];
    const requiredLevel = upgrade.requiredLevel ?? 0;
    if (
      !biz ||
      biz.name !== upgrade.targetBusiness ||
      biz.level !== requiredLevel ||
      biz.level >= biz.maxLevel
    ) {
      return { legal: false, reason: `Business at slot ${targetSlot} is not a valid target for this upgrade.` };
    }
    businessIndex = targetSlot;
  } else {
    businessIndex = findTargetBusinessSlot(state, upgrade);
    if (businessIndex === -1) {
      const requiredLevel = upgrade.requiredLevel ?? 0;
      return { legal: false, reason: `No eligible ${upgrade.targetBusiness} on the street to upgrade (requires level ${requiredLevel}).` };
    }
  }

  const cost = effectiveUpgradeCost(state, upgrade, businessIndex);
  if (state.resourceBank.coins < cost) {
    return { legal: false, reason: `Not enough coins to play ${upgrade.name} from hand. Need ${cost}, have ${state.resourceBank.coins}.` };
  }

  return { legal: true };
}

/**
 * Plays an upgrade card from the player's hand onto a matching business,
 * charging its listed cost at play time (CG-0MSTOATDT009BRX2).
 */
export function playUpgradeFromHand(
  state: MainStreetState,
  handIndex: number,
  targetSlot?: number,
): PurchaseResult {
  const card = validateHandIndex(state, handIndex);
  if (card.family !== 'upgrade') {
    throw new Error(`Card at hand index ${handIndex} is not an upgrade card.`);
  }
  const upgrade = card as UpgradeCard;

  // Locate the target business (mirror purchaseUpgrade's matching rules).
  let businessIndex: number;
  const requiredLevel = upgrade.requiredLevel ?? 0;
  if (targetSlot !== undefined) {
    const ownership = canActiveSeatActOnSlot(state, targetSlot);
    if (!ownership.legal) throw new Error(ownership.reason);
    const biz = state.streetGrid[targetSlot];
    if (
      !biz ||
      biz.name !== upgrade.targetBusiness ||
      biz.level !== requiredLevel ||
      biz.level >= biz.maxLevel
    ) {
      throw new Error(`Business at slot ${targetSlot} is not a valid target for this upgrade.`);
    }
    businessIndex = targetSlot;
  } else {
    businessIndex = findTargetBusinessSlot(state, upgrade);
    if (businessIndex === -1) {
      throw new Error(`No eligible ${upgrade.targetBusiness} on the street to upgrade (requires level ${requiredLevel}).`);
    }
  }

  const business = state.streetGrid[businessIndex]!;

  // Per-business upgrade discount (CG-0MTKMGL66004I0PC): the business the
  // upgrade is played onto may employ a Financial Advisor (-100).
  const cost = effectiveUpgradeCost(state, upgrade, businessIndex);
  if (state.resourceBank.coins < cost) {
    throw new Error(`Not enough coins to play ${upgrade.name} from hand. Need ${cost}, have ${state.resourceBank.coins}.`);
  }

  state.resourceBank.coins -= cost;
  // One-off attribution (MS-0MWBZDNH3006DXV7): an upgrade played from hand
  // at its discounted cost is a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -cost });
  state.hand.splice(handIndex, 1);

  business.level += 1;
  business.incomeBonus += upgrade.incomeBonus;
  business.synergyRangeBonus += upgrade.synergyRangeBonus;
  business.reputationBonus += upgrade.reputationBonus ?? 0;
  if (!business.appliedUpgrades) {
    business.appliedUpgrades = [];
  }
  business.appliedUpgrades.push(upgrade.id);
  (business as any).totalUpgradeCost = ((business as any).totalUpgradeCost ?? 0) + cost;
  business.displayName = upgrade.newDisplayName || business.displayName;
  updateNeighborsOnPlacement(state, businessIndex);

  addLog(state, `Played upgrade ${upgrade.name} from hand onto ${business.name} (-€${cost}, ${describeEventEffects(-cost, 0)})`, classifyEffect(-cost, 0), 'play-upgrade');

  return { card: upgrade, cost, refilled: false };
}

/**
 * Plays an Investment-trigger event card from the player's hand, charging its
 * listed cost at play time and resolving its effects (CG-0MSTOATDT009BRX2
 * cost-at-play deferral).
 */
export function playEventFromHand(
  state: MainStreetState,
  handIndex: number,
): PurchaseResult {
  const card = validateHandIndex(state, handIndex);
  if (card.family !== 'event') {
    throw new Error(`Card at hand index ${handIndex} is not an event card.`);
  }
  const event = card as EventCard;
  if (event.trigger !== 'Investment') {
    throw new Error('Incident events cannot be played from hand.');
  }
  if (String((event as any).id).startsWith('evt-grand-opening') && !(state as any).businessPlacedThisTurn) {
    throw new Error('Grand Opening Sale can only be played on a turn where a business was placed on the street grid.');
  }
  if (state.resourceBank.coins < event.cost) {
    throw new Error(`Not enough coins to play ${event.name} from hand. Need ${event.cost}, have ${state.resourceBank.coins}.`);
  }

  // Capture pre-action resources so the log can show the event's effective
  // deltas (cost + resolved effects, all mitigations applied — AC2,
  // CG-0MT5W7UJJ0065MEZ).
  const coinsBefore = state.resourceBank.coins;
  const repBefore = state.resourceBank.reputation;

  state.resourceBank.coins -= event.cost;
  resolveEvent(state, event);
  state.hand.splice(handIndex, 1);
  if ((state as any).justMovedEventCardId === event.id) {
    (state as any).justMovedEventCardId = null;
  }

  const coinDelta = state.resourceBank.coins - coinsBefore;
  const repDelta = state.resourceBank.reputation - repBefore;
  // One-off attribution (MS-0MWBZDNH3006DXV7): an Investment event played
  // during the MarketPhase is a one-off — its NET coin/reputation effect
  // (listed cost + resolved effects) is attributed to the Event play source.
  recordOneOffAttribution(state, {
    eventPlayCoinEffect: coinDelta,
    eventPlayRepEffect: repDelta,
  });
  addLog(
    state,
    `Played event ${event.name} from hand (-€${event.cost}, ${describeEventEffects(coinDelta, repDelta)})`,
    classifyEffect(coinDelta, repDelta),
    'play-event',
  );

  // F3 (epic MS-0MUYC47EL005Z69H): an eligible organiser event raises one
  // pending piggyback decision per other active seat after the acting player's
  // effects resolve. Covers both engine dispatch paths (`play-event`,
  // `play-event-from-hand`) and the scene command wrapper; no-op in N=1 /
  // for non-eligible events.
  raisePiggybackDecisions(state, event, state.activePlayerId ?? 0, event.cost);

  return { card: event, cost: event.cost, refilled: false };
}

/**
 * Purchases an Upgrade card from the market and applies it to the first
 * matching eligible business on the street.
 *
 * @param state     Current game state (mutated in-place).
 * @param cardId    ID of the Upgrade card in the market.
 * @param targetSlot Optional: specific grid slot of the business to upgrade.
 *                   If omitted, applies to the first eligible match.
 * @returns PurchaseResult on success.
 * @throws Error if the action is illegal.
 */
export function purchaseUpgrade(
  state: MainStreetState,
  cardId: string,
  targetSlot?: number,
): PurchaseResult {
  const legality = canPurchaseUpgrade(state, cardId, targetSlot);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }

  const marketIndex = state.market.cards.findIndex(
    c => c.id === cardId && c.family === 'upgrade',
  );
  const card = state.market.cards[marketIndex] as UpgradeCard;

  // Find the target business
  const requiredLevel = card.requiredLevel ?? 0;
  let businessIndex: number;
  if (targetSlot !== undefined) {
    const biz = state.streetGrid[targetSlot];
    if (
      !biz ||
      biz.name !== card.targetBusiness ||
      biz.level !== requiredLevel ||
      biz.level >= biz.maxLevel
    ) {
      throw new Error(`Business at slot ${targetSlot} is not a valid target for this upgrade.`);
    }
    businessIndex = targetSlot;
  } else {
    businessIndex = findTargetBusinessSlot(state, card);
  }

  // Ownership gate (competitive only) — defence in depth: even if a caller
  // bypasses `canPurchaseUpgrade`, an opponent-owned target must never be
  // mutated.
  const ownership = canActiveSeatActOnSlot(state, businessIndex);
  if (!ownership.legal) {
    throw new Error(ownership.reason);
  }

  const business = state.streetGrid[businessIndex]!;

  // Deduct the discounted cost (per-business upgrade discount,
  // CG-0MTKMGL66004I0PC). The discount applies to the listed base cost.
  const cost = effectiveUpgradeCost(state, card, businessIndex);
  state.resourceBank.coins -= cost;
  // One-off attribution (MS-0MWBZDNH3006DXV7): an upgrade purchased from the
  // market is a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -cost });

  // Remove from market
  state.market.cards.splice(marketIndex, 1);

  // Apply upgrade to business
  business.level += 1;
  business.incomeBonus += card.incomeBonus;
  business.synergyRangeBonus += card.synergyRangeBonus;
  business.reputationBonus += card.reputationBonus ?? 0;
  if (!business.appliedUpgrades) {
    business.appliedUpgrades = [];
  }
  business.appliedUpgrades.push(card.id);
  (business as any).totalUpgradeCost = ((business as any).totalUpgradeCost ?? 0) + cost;
  business.displayName = card.newDisplayName || business.displayName;

  // Recalculate the upgraded card's cached values (incomeBonus and reputationBonus changed)
  // Import is at top of file via updateNeighborsOnPlacement/updateNeighborsOnSale
  // We use recalculateCard to update the upgraded card and all neighbors
  updateNeighborsOnPlacement(state, businessIndex);

  // Note: market is not refilled immediately. Replenishment occurs at start of next turn.
  const refilled = false;

  addLog(state, `Upgraded ${business.name} with ${card.name} (-€${cost}, ${describeEventEffects(-cost, 0)})`, classifyEffect(-cost, 0), 'play-upgrade');

  return { card, cost, refilled };
}

/**
 * Whether the upgrade at `cardId` can be bought and applied to the business
 * occupying `targetSlot` in one drag-drop gesture (CG-0MT3IYSRL001VVUP).
 *
 * This is the slot-specific legality gate for the drag-drop path: unlike
 * {@link canPurchaseUpgrade} (which only requires *some* eligible business
 * on the street), the drop must land on a business that matches the
 * upgrade's `targetBusiness` at exactly its `requiredLevel` and is still
 * below `maxLevel`. Affordability defaults to the discount-first +50%
 * premium; the controller passes the ONE price resolved by
 * {@link computeUpgradeDragPricing} (listed cost on the 2+-action parity
 * path, premium at ≤ 1 action) so the gate, the highlights and the executed
 * command can never disagree (MS-0MVKT3TZF0091IHC).
 *
 * @param state      Current game state (read-only).
 * @param cardId     ID of the Upgrade card in the market.
 * @param targetSlot Street grid slot the card was dropped on.
 * @param priceOverride Optional price replacing the +50% premium (the parity
 *                      path charges the discounted listed cost instead).
 * @returns LegalityResult indicating whether the drop may be applied.
 */
export function canBuyAndPlaceUpgrade(
  state: MainStreetState,
  cardId: string,
  targetSlot: number,
  priceOverride?: number,
): LegalityResult {
  const card = state.market.cards.find(
    c => c.id === cardId && c.family === 'upgrade',
  ) as UpgradeCard | undefined;
  if (!card) {
    return { legal: false, reason: 'Card not found in the upgrade market.' };
  }

  if (targetSlot < 0 || targetSlot >= state.streetGrid.length) {
    return { legal: false, reason: `Invalid slot index: ${targetSlot}.` };
  }

  // Ownership gate (competitive only): a drag-drop upgrade may only target a
  // business the acting seat owns.
  const ownership = canActiveSeatActOnSlot(state, targetSlot);
  if (!ownership.legal) return ownership;

  const biz = state.streetGrid[targetSlot];
  const requiredLevel = card.requiredLevel ?? 0;
  if (
    !biz ||
    biz.name !== card.targetBusiness ||
    biz.level !== requiredLevel ||
    biz.level >= biz.maxLevel
  ) {
    return {
      legal: false,
      reason: `Business at slot ${targetSlot} is not a valid target for this upgrade.`,
    };
  }

  // Ordering (CG-0MTKMGL66004I0PC): apply the per-business upgrade discount
  // to the LISTED base cost FIRST, then the +50% drag premium — the discount
  // is never compounded by the premium. The click path (purchaseUpgrade)
  // charges the discounted base cost, so the discount is reflected in both.
  // The premium formula itself is shared with the parity price helper
  // (computeUpgradeDragPricing) so the gates can never drift.
  const discountedCost = effectiveUpgradeCost(state, card, targetSlot);
  const premiumCost = upgradeDragPremiumOf(discountedCost);
  const price = priceOverride ?? premiumCost;
  if (state.resourceBank.coins < price) {
    return {
      legal: false,
      reason: `Not enough coins to buy-and-place ${card.name}${priceOverride !== undefined ? '' : ' at premium'}. Need ${price}, have ${state.resourceBank.coins}.`,
    };
  }

  return { legal: true };
}

/**
 * Buys an upgrade from the market and applies it in one step (drag-drop
 * path, CG-0MT3IYSRL001VVUP). Charges the discount-first +50% premium unless
 * `priceOverride` supplies the parity path's discounted listed cost.
 *
 * @param state      Current game state (mutated in-place).
 * @param cardId     ID of the Upgrade card in the market.
 * @param targetSlot Optional: specific grid slot of the business to upgrade.
 * @returns PurchaseResult on success.
 * @throws Error if the action is illegal or coins are insufficient.
 */
export function buyAndPlaceUpgrade(
  state: MainStreetState,
  cardId: string,
  targetSlot?: number,
  priceOverride?: number,
): PurchaseResult {
  const marketIndex = state.market.cards.findIndex(
    c => c.id === cardId && c.family === 'upgrade',
  );
  const card = state.market.cards[marketIndex] as UpgradeCard;
  if (!card) {
    throw new Error('Card not found in the upgrade market.');
  }

  // Find the target business
  let businessIndex: number;
  if (targetSlot !== undefined) {
    // Slot-specific legality goes through the shared helper so the drag-drop
    // gate and the execution path can never diverge (target match, level,
    // max-level and discounted-premium affordability in one place).
    const targetLegality = canBuyAndPlaceUpgrade(state, cardId, targetSlot, priceOverride);
    if (!targetLegality.legal) {
      throw new Error(targetLegality.reason);
    }
    businessIndex = targetSlot;
  } else {
    const legality = canPurchaseUpgrade(state, cardId);
    if (!legality.legal) {
      throw new Error(legality.reason);
    }
    businessIndex = findTargetBusinessSlot(state, card);
  }

  const business = state.streetGrid[businessIndex]!;

  // +50% premium — identical formula to business buy-and-place
  // (`Math.ceil(cost * 1.5 * 2) / 2`, see buyAndPlaceBusiness), so an upgrade
  // drag-drop is never priced differently from a business drag-drop.
  //
  // Ordering (CG-0MTKMGL66004I0PC): discount the LISTED base cost first,
  // THEN apply the premium. The click path charges the discounted base cost.
  // The shared price helper keeps the gates and this execution in lock-step.
  const discountedCost = effectiveUpgradeCost(state, card, businessIndex);
  const premiumCost = upgradeDragPremiumOf(discountedCost);
  const price = priceOverride ?? premiumCost;
  if (state.resourceBank.coins < price) {
    throw new Error(`Not enough coins to buy-and-place ${card.name}${priceOverride !== undefined ? '' : ' at premium'}. Need ${price}, have ${state.resourceBank.coins}.`);
  }

  state.resourceBank.coins -= price;
  // One-off attribution (MS-0MWBZDNH3006DXV7): an upgrade bought and applied
  // from the market is a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -price });

  // Remove from market
  state.market.cards.splice(marketIndex, 1);

  // Apply upgrade to business
  business.level += 1;
  business.incomeBonus += card.incomeBonus;
  business.synergyRangeBonus += card.synergyRangeBonus;
  business.reputationBonus += card.reputationBonus ?? 0;
  if (!business.appliedUpgrades) {
    business.appliedUpgrades = [];
  }
  business.appliedUpgrades.push(card.id);
  (business as any).totalUpgradeCost = ((business as any).totalUpgradeCost ?? 0) + discountedCost;
  business.displayName = card.newDisplayName || business.displayName;

  // Recalculate the upgraded card's cached values
  updateNeighborsOnPlacement(state, businessIndex);

  // Clear same-week composite tracker — drag-drop is not a composite path.
  state.justMovedUpgradeCardId = null;

  const refilled = false;

  addLog(
    state,
    `Bought and placed upgrade ${card.name} on ${business.name} (-€${price}, ${price === premiumCost ? '50% premium' : 'listed'}, ${describeEventEffects(-price, 0)})`,
    classifyEffect(-price, 0),
    'play-upgrade',
  );

  return { card, cost: price, refilled };
}

/**
 * Takes an Investment-trigger Event card from the market into the player's
 * hand (cost is paid at play time). The move itself costs one daily action
 * (CG-0MTFWBNL30043ZBM) and no coins. The player may execute it later
 * during the MarketPhase via `playEventFromHand` (which charges the event's
 * listed cost when it is played); a same-week move+play composite costs a
 * single action in total (`justMovedEventCardId`).
 *
 * @param state   Current game state (mutated in-place).
 * @param cardId  ID of the Event card in the market.
 * @returns PurchaseResult on success.
 * @throws Error if the action is illegal.
 */
export function purchaseEvent(
  state: MainStreetState,
  cardId: string,
): PurchaseResult {
  // The caller (`executeAction` 'buy-event' / `moveEventToHandCommand`) has
  // already charged the daily action via `consumeAction`, so validate only
  // the budget-independent preconditions here (CG-0MTFWBNL30043ZBM).
  const legality = canTakeEventToHand(state, cardId);
  if (!legality.legal) {
    throw new Error(legality.reason);
  }

  const marketIndex = state.market.cards.findIndex(
    c => c.id === cardId && c.family === 'event',
  );
  const card = state.market.cards[marketIndex] as EventCard;

  // Action-only acquisition: the daily action is charged by the caller
  // (executeAction 'buy-event' / moveEventToHandCommand), and NO coins are
  // deducted here (CG-0MT5W1V4D007NN8Q). The event's listed cost is paid
  // only when it is executed from hand via `playEventFromHand`.

  // Remove from market
  state.market.cards.splice(marketIndex, 1);

  // Add the event to the shared hand (appended like any other card)
  state.hand.push(card);

  // Note: market is not refilled immediately. Replenishment occurs at start of next turn.
  const refilled = false;

  (state as any).justMovedEventCardId = card.id;

  addLog(state, `Moved event ${card.name} to hand (1 action, pay on play)`, 'neutral', 'move-to-hand');

  return { card, cost: 0, refilled };
}

/**
 * Legality check for hiring a staff card from the general market row
 * (CG-0MT3KZOBZ005IRYE). Staff cards are hired directly from the row;
 * they are never moved to the hand.
 *
 * @param state  Current game state (read-only).
 * @param cardId ID of the staff card in the market row.
 * @returns LegalityResult indicating whether the hire is permitted.
 */
export function canPurchaseStaff(state: MainStreetState, cardId: string): LegalityResult {
  const card = state.market.cards.find(c => c.id === cardId);
  if (!card || card.family !== 'staff') {
    return { legal: false, reason: `Staff card ${cardId} not found in the market row.` };
  }
  if (state.resourceBank.coins < card.cost) {
    return { legal: false, reason: `Not enough coins. Need ${card.cost}, have ${state.resourceBank.coins}.` };
  }
  // Q2-A (2026-12-05 producer rejection, MS-0MWE64C6B002V3SO): a business-staff
  // hire is refused when the member has nowhere to work. The hire itself still
  // has no destination *step* (Q1-B: the member joins unassigned and is
  // assigned later), but it requires that a legal destination exists — reusing
  // the single shared placement predicate (`hasLegalStaffDestination`).
  // Management-company staff never need a business, so they are unchanged.
  if (staffCardScope(card) === 'business' && !hasLegalStaffDestination(state, card)) {
    return {
      legal: false,
      reason: `No matching business with a free employment slot for ${card.name}.`,
    };
  }
  return { legal: true };
}

/**
 * Purchases a staff card from the general market row.
 * Deducts coins, adds the staff card to active staffCards[],
 * and increases maxHandSize by the card's handSlotsAdded.
 *
 * @param state  Current game state (mutated in-place).
 * @param cardId ID of the staff card in the market row.
 * @throws Error if the card is not found (or not a staff card) or the player cannot afford it.
 */
export function purchaseStaffCard(
  state: MainStreetState,
  cardId: string,
): void {
  // Staff cards are part of the general market row (CG-0MT3KZNQB0053K55);
  // resolve strictly against the row — an un-drawn staff card in the deck
  // is not purchasable.
  const marketIndex = state.market.cards.findIndex(c => c.id === cardId);
  const card = marketIndex !== -1 ? state.market.cards[marketIndex] : undefined;
  if (!card || card.family !== 'staff') {
    throw new Error(`Staff card ${cardId} not found in the market row.`);
  }

  if (state.resourceBank.coins < card.cost) {
    throw new Error(`Not enough coins. Need ${card.cost}, have ${state.resourceBank.coins}.`);
  }

  // Deduct cost
  state.resourceBank.coins -= card.cost;
  // One-off attribution (MS-0MWBZDNH3006DXV7): a staff hire from the market
  // row is a market purchase for the one-off row.
  recordOneOffAttribution(state, { marketPurchaseCost: -card.cost });

  // Remove from market
  state.market.cards.splice(marketIndex, 1);

  // Add to active staff cards
  state.staffCards.push({ ...card });

  // Increase max hand size
  state.maxHandSize += card.handSlotsAdded;

  addLog(state, `Hired ${card.name} (+${card.handSlotsAdded} hand slots, -€${card.cost}, ongoing €${card.ongoingCost}/turn) (${describeEventEffects(-card.cost, 0)})`, classifyEffect(-card.cost, 0), 'hire-staff');
}

// ── Sell Business (Street Grid) ──────────────────────────────

/** Breakdown of a sell refund into its component parts. */

