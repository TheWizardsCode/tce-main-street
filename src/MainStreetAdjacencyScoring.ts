/**
 * Main Street: Synergy and Income Scoring
 *
 * Per-card and per-grid synergy/income/reputation computation, cached-value
 * recalculation, income application, and the income result types.
 *
 * Import graph: depends on `MainStreetAdjacencyGeometry` and
 * `MainStreetAdjacencyOwner`.
 *
 * @module
 */

import type { BusinessCard, CommunitySpaceCard, EventCard, SynergyType } from './MainStreetCards';
import { getBaseTypeId } from './MainStreetCards';
import type { MainStreetState } from './MainStreetState';
import { addLog, addLogShared, describeEventEffects, syncResourceBankToLedger } from './MainStreetState';
import { applyReputationMultiplier, roundInt } from './MainStreetDifficulty';
import { applyActiveEffectMultiplier } from '@core-engine/ActiveEffect';
import {
  computeBusinessStaffBuffs,
  computePerBusinessSkillBuffs,
  getEmployedSpecializationSkillsForBusiness,
} from './MainStreetStaffBuffs';
import type { GridDims } from './MainStreetAdjacencyGeometry';
import { hasAdjacentSameType, resolveNeighbors, sameStreetCell } from './MainStreetAdjacencyGeometry';
import { DUPLICATE_FACTOR_MAX_COUNT, DUPLICATE_FACTOR_TABLE } from './MainStreetCardsConstants';
import { getSlotOwnerId } from './MainStreetAdjacencyOwner';
import { eventSynergyTargets, matchesEventSynergyTargets } from './MainStreetEventSynergy';
import { runPayoffIncomeModifiers } from './MainStreetStorylineThreads';

/**
 * Resolves the effective per-card coin synergy rate for a card.
 * Returns the card's `synergyCoinBonus` if set, otherwise 0.5 (the default, 50% of base income).
 */
export function effectiveSynergyCoinBonus(card: BusinessCard | CommunitySpaceCard): number {
  return card.synergyCoinBonus ?? 0.5;
}

/**
 * Resolves the effective per-neighbor reputation synergy contribution for a card.
 * Returns the card's `synergyRepBonus` if set, otherwise 0 (the default).
 */
export function effectiveSynergyRepBonus(card: BusinessCard | CommunitySpaceCard): number {
  return card.synergyRepBonus ?? 0;
}

/**
 * Computes the per-neighbour (per-link) coin synergy contribution for a card,
 * BEFORE the integer rounding applied to the card's total synergy.
 *
 * This is the marginal coin value that ONE matching, different-type neighbour
 * adds to the card's synergy total:
 *
 *   effectiveBase × effectiveSynergyCoinBonus(card) × bonusPerNeighbor
 *
 * where `effectiveBase = (baseIncome + incomeBonus) × sameTypePenalty` — the
 * exact base used by `computeSynergyBonus()`. Exposing it lets the synergy-link
 * tooltip explain a single link without re-deriving (and drifting from) the
 * synergy formula (see `buildSynergyLinkTooltipInfo` in MainStreetFormatting).
 *
 * Returns 0 for sold slots (a sold card earns no synergy itself) and for
 * zero-synergy opt-out cards.
 *
 * @param grid              The street grid.
 * @param index             The slot index of the card.
 * @param bonusPerNeighbor  Global difficulty multiplier on coin synergy (defaults to 1).
 * @param soldSlots         Array of sold slot flags.
 * @param gridDims          Optional grid dimensions for expanded lattices.
 * @returns The unrounded per-link coin contribution (may be fractional).
 */
export function synergyCoinContributionPerNeighbor(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  bonusPerNeighbor: number = 1,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): number {
  // Source-slot guard: a sold card earns no synergy income itself
  // (its neighbours, however, keep receiving synergy from it — CG-0MT5XUE2200047IJ).
  if (soldSlots[index]) return 0;
  const card = grid[index];
  if (!card) return 0;

  const rate = effectiveSynergyCoinBonus(card);
  // A card with zero synergy coin opts out entirely.
  if (rate === 0) return 0;

  // Compute effective base (base income + income bonus, with same-type penalty)
  let effectiveBase = card.baseIncome + card.incomeBonus;
  if (hasAdjacentSameType(grid, index, soldSlots, gridDims)) {
    effectiveBase = roundInt(effectiveBase * 0.6);
  }

  return effectiveBase * rate * bonusPerNeighbor;
}

/**
 * Computes the synergy coin bonus for a single business at a given slot.
 *
 * Uses a percentage-based formula:
 *   synergy = effectiveBase * synergyCoinBonus * bonusPerNeighbor * N
 * where:
 *   - effectiveBase = (baseIncome + incomeBonus) * sameTypePenalty
 *   - synergyCoinBonus = the source card's synergy rate as a decimal (e.g., 0.50 = 50%)
 *   - bonusPerNeighbor = the difficulty preset multiplier (e.g., 1.0 at Medium)
 *   - N = number of matching, different-type neighbors
 *
 * Cards with zero synergyCoinBonus (e.g., Pawn Shop) opt out entirely, receiving
 * and contributing no synergy. Synergy-neutral neighbors (synergyCoinBonus=0 AND
 * synergyRepBonus=0) are not counted toward N.
 *
 * **Same-type rule:** Neighbors with the same base type (template ID) as the source
 * business are not counted toward N, preserving the 0.6 base-income penalty.
 *
 * **Sold neighbours:** a sold neighbour still counts toward N (the sold card stays a
 * synergy anchor — CG-0MT5XUE2200047IJ); only the sold card itself yields 0 synergy.
 *
 * @param grid               The street grid.
 * @param index              The slot index of the business.
 * @param bonusPerNeighbor   Global multiplier on per-card coin synergy (defaults to 1).
 * @param soldSlots          Sold-slot flags.
 * @param gridDims           Grid dimensions (defaults to the legacy 1×1 grid).
 * @param extraRange         Additional synergy range from a staff buff (the IT
 *                           Specialist's +1, MS-0MW3JXF6U00753LB). Read-only:
 *                           the card's own `synergyRangeBonus` cache is never
 *                           mutated.
 * @returns The synergy coin bonus.
 */
export function computeSynergyBonus(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  bonusPerNeighbor: number = 1,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
  extraRange: number = 0,
): number {
  // Source-slot guard: a sold card earns no synergy income itself
  // (its neighbours, however, keep receiving synergy from it — CG-0MT5XUE2200047IJ)
  if (soldSlots[index]) return 0;
  const business = grid[index];
  if (!business) return 0;

  const rate = effectiveSynergyCoinBonus(business);
  // A card with zero synergy coin opts out entirely
  if (rate === 0) return 0;

  const baseType = getBaseTypeId(business.id);
  const range = 1 + business.synergyRangeBonus + Math.max(0, extraRange);
  const neighborIndices = resolveNeighbors(index, range, gridDims);

  // Count matching, different-type neighbors (N)
  // Sold neighbours still contribute synergy (they act as synergy anchors on the grid).
  let matchingCount = 0;
  for (const ni of neighborIndices) {
    const neighbor = grid[ni];
    if (!neighbor) continue;

    // Skip synergy-neutral neighbors (they don't participate in synergy at all)
    if (effectiveSynergyCoinBonus(neighbor) === 0 && effectiveSynergyRepBonus(neighbor) === 0) continue;

    // Same-type rule: skip synergy contribution from same-type neighbors
    if (getBaseTypeId(neighbor.id) === baseType) continue;

    // Check if any synergy type is shared
    const hasSharedSynergy = business.synergyTypes.some(
      (st: SynergyType) => neighbor.synergyTypes.includes(st),
    );
    if (hasSharedSynergy) {
      matchingCount++;
    }
  }

  if (matchingCount === 0) return 0;

  // Percentage-based synergy → rounded to nearest integer (AC3). The
  // per-neighbour share lives in `synergyCoinContributionPerNeighbor` so the
  // tooltip and the engine can never drift apart.
  const perNeighbor = synergyCoinContributionPerNeighbor(
    grid,
    index,
    bonusPerNeighbor,
    soldSlots,
    gridDims,
  );
  return roundInt(perNeighbor * matchingCount);
}

/**
 * Computes the synergy reputation bonus for a single business at a given slot.
 *
 * A business earns reputation for each neighboring slot that contains a business
 * sharing at least one SynergyType. The contribution from each neighbor is
 * the neighbor's `synergyRepBonus` (default 0).
 *
 * The range considered is 1 + business.synergyRangeBonus (from upgrades).
 *
 * **Same-type rule:** If a neighbor has the same base type (template ID) as the
 * source business, the reputation synergy contribution is nullified (returns 0).
 * The business's own `reputationPerTurn` and `reputationBonus` are unaffected.
 *
 * @param grid   The street grid.
 * @param index  The slot index of the business.
 * @param soldSlots Sold-slot flags.
 * @param gridDims  Grid dimensions (defaults to the legacy 1×1 grid).
 * @param extraRange Additional synergy range from a staff buff (read-only).
 * @returns The synergy reputation bonus.
 */
export function computeSynergyRepBonus(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
  extraRange: number = 0,
): number {
  // Source-slot guard: a sold card earns no synergy reputation itself
  // (its neighbours keep receiving rep synergy from it — CG-0MT5XUE2200047IJ)
  if (soldSlots[index]) return 0;
  const business = grid[index];
  if (!business) return 0;

  // A card with zero synergy coin AND zero synergy reputation does not
  // participate in the synergy system at all.
  if (effectiveSynergyCoinBonus(business) === 0 && effectiveSynergyRepBonus(business) === 0) {
    return 0;
  }

  const baseType = getBaseTypeId(business.id);
  const range = 1 + business.synergyRangeBonus + Math.max(0, extraRange);
  const neighborIndices = resolveNeighbors(index, range, gridDims);

  let bonus = 0;
  for (const ni of neighborIndices) {
    // Sold neighbours still contribute synergy reputation (synergy anchors).
    const neighbor = grid[ni];
    if (!neighbor) continue;

    // Same-type rule: skip reputation synergy from same-type neighbors
    if (getBaseTypeId(neighbor.id) === baseType) continue;

    // Check if any synergy type is shared
    const hasSharedSynergy = business.synergyTypes.some(
      (st: SynergyType) => neighbor.synergyTypes.includes(st),
    );
    if (hasSharedSynergy) {
      bonus += effectiveSynergyRepBonus(neighbor);
    }
  }

  return bonus;
}

/**
 * Resolves the income factor for a given same-type copy count on one street.
 *
 * Counts at or below one copy earn their full income (factor 1); larger
 * counts are clamped to `DUPLICATE_FACTOR_MAX_COUNT`, so four or more copies
 * all use the 1/3 row of `DUPLICATE_FACTOR_TABLE`.
 *
 * @param count Number of businesses of one base type on the street.
 * @returns The factor to multiply the business's usual coin income by.
 */
export function duplicateFactorForCount(count: number): number {
  if (count <= 1) return 1;
  const row = Math.min(count, DUPLICATE_FACTOR_MAX_COUNT);
  return DUPLICATE_FACTOR_TABLE[row] ?? 1;
}

/**
 * Resolves the duplicate-business (market-saturation) income factor for the
 * card at `index` (MS-0MVYG50V1007W8BP).
 *
 * Every business on the same 5×2 street cell that shares the card's base type
 * (`getBaseTypeId`) competes for the same customers, so the factor falls as
 * copies accumulate: 2 copies → 2/3, 3 → 1/2, 4+ → 1/3. The caller multiplies
 * the business's usual total coin income (base after the adjacent same-type
 * 60% penalty, plus adjacency synergy) by the factor and rounds with
 * `roundInt`; the two penalties stack multiplicatively. Reputation is never
 * affected.
 *
 * Counting rules:
 *   - sold businesses count — a sold card still saturates its type;
 *   - community-space cards are excluded from both the count and the factor;
 *   - duplicates on different streets do not interact, and the default 1×1
 *     board is a single street.
 *
 * The card at `index` itself counts, so a lone business always returns 1.
 *
 * @param grid       The street grid.
 * @param index      The slot index of the business.
 * @param soldSlots  Array of sold slot flags; a sold card earns no income, so
 *                   there is nothing to reduce and the factor is 1.
 * @param gridDims   Optional grid dimensions for expanded lattices.
 * @returns The income factor (1, 2/3, 1/2 or 1/3).
 */
export function duplicateIncomeFactor(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): number {
  const card = grid[index];
  if (!card) return 1;
  // Community spaces are not businesses: they never receive the factor.
  if (card.family !== 'business') return 1;
  // A sold card earns no income, so there is nothing to reduce.
  if (soldSlots[index]) return 1;

  const baseType = getBaseTypeId(card.id);
  let count = 0;
  for (let i = 0; i < grid.length; i++) {
    const other = grid[i];
    if (!other) continue;
    // Community-space cards are excluded from the count.
    if (other.family !== 'business') continue;
    if (getBaseTypeId(other.id) !== baseType) continue;
    if (!sameStreetCell(i, index, gridDims)) continue;
    // Sold businesses still count (soldSlots is deliberately not consulted).
    count++;
  }

  return duplicateFactorForCount(count);
}

/**
 * Applies a duplicate-business income factor to a business's usual total coin
 * income (MS-0MVYG50V1007W8BP).
 *
 * `roundInt(usualCoinIncome × factor)` is the mechanic's single rounding rule,
 * so every income path that applies the factor rounds identically and no
 * fractional coins leak into the economy. Pure and deterministic: it reads no
 * state and never touches reputation — the factor is a coin-income rule only.
 *
 * @param usualCoinIncome The business's total coin income before the factor
 *                        (base after the adjacent same-type 60% penalty, plus
 *                        adjacency synergy).
 * @param factor          The factor from `duplicateIncomeFactor`.
 * @returns The reduced coin income, rounded half-up with `roundInt`.
 */
export function applyDuplicateIncomeFactor(usualCoinIncome: number, factor: number): number {
  return roundInt(usualCoinIncome * factor);
}

/**
 * The coin-income components of one occupied business slot, after the
 * duplicate-business (market-saturation) factor (MS-0MW0UCMF9004H9NT).
 *
 * `baseIncome + synergyBonus === total` always holds exactly, so callers that
 * split the income phase (the animator, the income breakdown) never drift from
 * the amount the player is credited.
 */
export interface BusinessIncomeParts {
  /** Base income after the adjacent same-type 60% penalty, scaled by `factor`. */
  baseIncome: number;
  /** Adjacency synergy, scaled by `factor`; absorbs the rounding remainder. */
  synergyBonus: number;
  /** Total coin income: `roundInt((base + synergy) × factor)`. */
  total: number;
  /** Duplicate-business factor (1 when the type is not saturated). */
  factor: number;
}

/**
 * Computes the total income for a single business at a given slot.
 *
 * totalIncome = roundInt((effectiveBase + synergyBonus) × duplicateFactor)
 *
 * Where effectiveBase = (baseIncome + incomeBonus) * sameTypePenalty,
 * synergyBonus uses the percentage-based formula from computeSynergyBonus,
 * and the duplicate factor comes from `duplicateIncomeFactor` — the adjacent
 * same-type penalty and the street-wide duplicate factor stack
 * multiplicatively (MS-0MVYG50V1007W8BP).
 *
 * @see computeSynergyBonus for details on the percentage-based synergy formula.
 * @see duplicateIncomeFactor for the street-wide duplicate count.
 *
 * @param grid               The street grid.
 * @param index              The slot index of the business.
 * @param bonusPerNeighbor   Global multiplier on per-card coin synergy (defaults to 1).
 * @returns The total income in coins for this business.
 */
export function computeBusinessIncome(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  bonusPerNeighbor: number = 1,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): number {
  return computeBusinessIncomeParts(grid, index, bonusPerNeighbor, soldSlots, gridDims).total;
}

/**
 * Computes one business slot's income components, including the
 * duplicate-business (market-saturation) factor (MS-0MV0UCMF9004H9NT).
 *
 * The factor multiplies the business's usual total coin income — base after
 * the adjacent same-type 60% penalty, plus adjacency synergy — and the product
 * is rounded with `roundInt`. The reduced total is split between base and
 * synergy by scaling the base by the same factor; the synergy component takes
 * the rounding remainder so the two always sum back to `total`.
 *
 * Sold and empty slots return all-zero parts with a factor of 1 (a sold card
 * earns no income itself, though it still counts toward saturation elsewhere).
 *
 * @param grid               The street grid.
 * @param index              The slot index of the business.
 * @param bonusPerNeighbor   Global multiplier on per-card coin synergy (defaults to 1).
 * @param soldSlots          Sold-slot flags.
 * @param gridDims           Grid dimensions (defaults to the legacy 1×1 grid).
 * @param extraRange         Additional synergy range from a staff buff (the IT
 *                           Specialist's +1). Read-only: never written to the
 *                           card's `synergyRangeBonus` cache.
 * @returns The reduced base/synergy split, total and applied factor.
 */
export function computeBusinessIncomeParts(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  bonusPerNeighbor: number = 1,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
  extraRange: number = 0,
): BusinessIncomeParts {
  // Sold cards produce no income
  if (soldSlots[index]) return { baseIncome: 0, synergyBonus: 0, total: 0, factor: 1 };
  const business = grid[index];
  if (!business) return { baseIncome: 0, synergyBonus: 0, total: 0, factor: 1 };

  let base = business.baseIncome + business.incomeBonus;
  // Same-type penalty: reduce base income to 60% when adjacent to a same-type business
  if (hasAdjacentSameType(grid, index, soldSlots, gridDims)) {
    base = roundInt(base * 0.6);
  }
  const synergy = computeSynergyBonus(grid, index, bonusPerNeighbor, soldSlots, gridDims, extraRange);
  // Duplicate factor: street-wide market saturation, multiplicative with the
  // adjacent same-type penalty above (MS-0MVYG50V1007W8BP).
  const factor = duplicateIncomeFactor(grid, index, soldSlots, gridDims);
  const total = applyDuplicateIncomeFactor(base + synergy, factor);
  // Scale base by the same factor and let synergy absorb the rounding
  // remainder, preserving the phase-sum invariant (base + synergy = total).
  const baseIncome = roundInt(base * factor);
  return { baseIncome, synergyBonus: total - baseIncome, total, factor };
}

// ── Effective (display == credit) per-card values ───────────
//
// The card face and every hover tooltip must show the income/reputation the
// engine ACTUALLY credits for that card instance, not the static
// `baseIncome + incomeBonus` / `reputationPerTurn + reputationBonus` figures.
// These read-only helpers resolve the effective per-turn totals AND a
// component breakdown from the same primitives `applyIncome` uses
// (`computeBusinessIncomeParts`, `computeBusinessStaffBuffs`,
// `computePerBusinessSkillBuffs`), so display and credit can never diverge
// (MS-0MW6H9A47001B1QT).
//
// **Read-only contract.** They never mutate `currentIncome` /
// `currentReputationPerTurn` (the adjacency caches) and never mutate state:
// staff buffs are recomputed on demand, exactly as `applyIncome` folds them.
//
// **Every instance, every location.** A card occupies at most one street slot;
// a hand/market instance has no board position. Position-dependent modifiers
// (adjacency synergy, the adjacent same-type penalty, slot-bound staff buffs)
// evaluate to zero for a slotless instance, while the upgrade bonus and the
// duplicate-business (market-saturation) factor for its type still apply. Both
// cases resolve through these helpers rather than a second formula.

/**
 * Effective per-turn coin-income breakdown for one card instance
 * (MS-0MW6H9A47001B1QT).
 *
 * The additive components (`base + upgradeBonus + synergy + staffFlat`, each
 * already scaled by `staffPercent`) sum exactly to `total`, and `total` equals
 * the per-slot amount `applyIncome` credits for the same instance.
 */
export interface EffectiveIncomeBreakdown {
  /** Base-income share after the adjacent same-type penalty and duplicate factor. */
  base: number;
  /** Upgrade income-bonus share after the adjacent same-type penalty and duplicate factor. */
  upgradeBonus: number;
  /** Adjacency synergy share (post duplicate factor and staff percent). */
  synergy: number;
  /** Duplicate-business (market-saturation) factor applied (1 when not saturated). */
  duplicateFactor: number;
  /** Flat staff coin bonus (business-staff card + specialization skill). */
  staffFlat: number;
  /** Staff percentage coin boost applied to the coin shares (0.2 = +20%). */
  staffPercent: number;
  /** Effective per-turn coin total, equal to the per-slot amount the engine credits. */
  total: number;
}

/**
 * Effective per-turn reputation breakdown for one card instance
 * (MS-0MW6H9A47001B1QT).
 *
 * The additive components (`base + upgradeBonus + synergy + staffFlat`, each
 * already scaled by `staffPercent`) sum exactly to `total`, and `total` equals
 * the per-slot reputation `applyIncome` credits for the same instance.
 */
export interface EffectiveReputationBreakdown {
  /** Base reputation share (`reputationPerTurn`). */
  base: number;
  /** Upgrade reputation-bonus share (`reputationBonus`). */
  upgradeBonus: number;
  /** Adjacency reputation synergy share. */
  synergy: number;
  /** Flat staff reputation bonus (business-staff card + specialization skill). */
  staffFlat: number;
  /** Staff percentage reputation boost applied to the reputation shares. */
  staffPercent: number;
  /** Effective per-turn reputation total, equal to the engine's per-slot credit. */
  total: number;
}

/** Effective per-turn values for one card instance (income + reputation). */
export interface EffectiveCardValues {
  income: EffectiveIncomeBreakdown;
  reputation: EffectiveReputationBreakdown;
}

/** A zeroed effective-value bundle (sold/empty slots, or a missing card). */
function emptyEffectiveCardValues(): EffectiveCardValues {
  return {
    income: {
      base: 0,
      upgradeBonus: 0,
      synergy: 0,
      duplicateFactor: 1,
      staffFlat: 0,
      staffPercent: 0,
      total: 0,
    },
    reputation: {
      base: 0,
      upgradeBonus: 0,
      synergy: 0,
      staffFlat: 0,
      staffPercent: 0,
      total: 0,
    },
  };
}

/** The grid dimensions the adjacency resolver should use for this state. */
function effectiveStateGridDims(state: MainStreetState): GridDims | undefined {
  return state.streetGridCols && state.streetGridRows
    ? { cols: state.streetGridCols, rows: state.streetGridRows }
    : undefined;
}

/** Immutable per-business buff profile (mirrors `applyIncome`'s construction). */
function effectiveBuffProfile(card: BusinessCard | CommunitySpaceCard) {
  return {
    synergyTypes: (card as BusinessCard).synergyTypes ?? [],
    baseIncome: (card as BusinessCard).baseIncome ?? 0,
    ongoingCost: (card as BusinessCard).ongoingCost ?? 0,
  };
}

/**
 * Counts the business-family copies of a card's base type currently on the
 * grid (all street cells). Used only to derive the duplicate/saturation factor
 * for a slotless (hand/market) instance, which counts itself once but is not
 * present on the grid, so it is not double-counted.
 */
function countSameBaseTypeOnGrid(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  card: BusinessCard | CommunitySpaceCard,
): number {
  if (card.family !== 'business') return 0;
  const baseType = getBaseTypeId(card.id);
  let count = 0;
  for (const other of grid) {
    if (!other || other.family !== 'business') continue;
    if (getBaseTypeId(other.id) === baseType) count++;
  }
  return count;
}

/**
 * Effective values for a card placed in a street slot. Mirrors `applyIncome`'s
 * per-slot arithmetic exactly (staff buffs folded read-only) so the displayed
 * total can never disagree with the credited amount.
 */
function computePlacedEffectiveValues(
  state: MainStreetState,
  target: BusinessCard | CommunitySpaceCard,
  index: number,
  gridDims: GridDims | undefined,
): EffectiveCardValues {
  const grid = state.streetGrid;
  const soldSlots = state.soldSlots ?? [];
  const bonusPerNeighbor = state.config.synergyBonusPerNeighbor;
  const profile = effectiveBuffProfile(target);

  const cachedParts = computeBusinessIncomeParts(grid, index, bonusPerNeighbor, soldSlots, gridDims);
  const staffBuffs = computeBusinessStaffBuffs(state, index);
  const extraSynergy = staffBuffs.synergyRangeBonus > 0
    ? computeBusinessIncomeParts(
        grid,
        index,
        bonusPerNeighbor,
        soldSlots,
        gridDims,
        staffBuffs.synergyRangeBonus,
      ).total - cachedParts.total
    : 0;

  // Mirror applyIncome: the cached currentIncome is the credited base + upgrade
  // + synergy + duplicate-factor figure (`?? 0` matches the engine).
  const cashIncome = target.currentIncome ?? 0;
  const synergyPre = cachedParts.synergyBonus + extraSynergy;
  const buffs = computePerBusinessSkillBuffs(
    getEmployedSpecializationSkillsForBusiness(state, index),
    profile,
  );
  const staffPercent = buffs.income.percent + staffBuffs.incomePercent;
  const staffFlat = buffs.income.flat + staffBuffs.incomeFlat;
  const total = (cashIncome + extraSynergy) * (1 + staffPercent) + staffFlat;

  // Split the pre-percent base into the card's own base and its upgrade bonus,
  // preserving `base + upgrade + synergy + staff = total` exactly.
  const penalty = hasAdjacentSameType(grid, index, soldSlots, gridDims) ? 0.6 : 1;
  const factor = cachedParts.factor;
  const rawBase = target.baseIncome;
  const basePre = roundInt(rawBase * penalty * factor);
  const upgradePre = (cashIncome - cachedParts.synergyBonus) - basePre;
  const income: EffectiveIncomeBreakdown = {
    base: basePre * (1 + staffPercent),
    upgradeBonus: upgradePre * (1 + staffPercent),
    synergy: synergyPre * (1 + staffPercent),
    duplicateFactor: factor,
    staffFlat,
    staffPercent,
    total,
  };

  // Reputation mirrors applyIncome's per-slot reputation ledger exactly.
  const cachedRep = target.currentReputationPerTurn ?? 0;
  const extraRepSynergy = staffBuffs.synergyRangeBonus > 0
    ? computeSynergyRepBonus(grid, index, soldSlots, gridDims, staffBuffs.synergyRangeBonus)
      - computeSynergyRepBonus(grid, index, soldSlots, gridDims)
    : 0;
  const repBase = target.reputationPerTurn ?? 0;
  const repUpgrade = target.reputationBonus ?? 0;
  // The remainder is the cached adjacency synergy (may be zero).
  const repSynergy = cachedRep - repBase - repUpgrade + extraRepSynergy;
  const repPercent = staffBuffs.reputationPercent;
  const repFlat = buffs.reputation.flat + staffBuffs.reputationFlat;
  const reputation: EffectiveReputationBreakdown = {
    base: repBase * (1 + repPercent),
    upgradeBonus: repUpgrade * (1 + repPercent),
    synergy: repSynergy * (1 + repPercent),
    staffFlat: repFlat,
    staffPercent: repPercent,
    total: (cachedRep + extraRepSynergy) * (1 + repPercent) + repFlat,
  };

  return { income, reputation };
}

/**
 * Effective values for a card that occupies no street slot (a hand or market
 * instance).
 *
 * Position-dependent modifiers (adjacency synergy, the adjacent same-type
 * penalty, slot-bound staff buffs) are zero, while the upgrade bonus and the
 * duplicate/saturation factor for its business type still apply. The instance
 * counts itself exactly once when deriving its own saturation factor (it is not
 * on the grid, so it is never double-counted).
 */
function computeUnplacedEffectiveValues(
  state: MainStreetState,
  card: BusinessCard | CommunitySpaceCard,
): EffectiveCardValues {
  const rawBase = card.baseIncome;
  const upgradeRaw = card.incomeBonus ?? 0;
  const factor = card.family === 'business'
    ? duplicateFactorForCount(countSameBaseTypeOnGrid(state.streetGrid, card) + 1)
    : 1;

  const base = applyDuplicateIncomeFactor(rawBase, factor);
  const total = applyDuplicateIncomeFactor(rawBase + upgradeRaw, factor);
  const income: EffectiveIncomeBreakdown = {
    base,
    upgradeBonus: total - base,
    synergy: 0,
    duplicateFactor: factor,
    staffFlat: 0,
    staffPercent: 0,
    total,
  };

  const repBase = card.reputationPerTurn ?? 0;
  const repUpgrade = card.reputationBonus ?? 0;
  const reputation: EffectiveReputationBreakdown = {
    base: repBase,
    upgradeBonus: repUpgrade,
    synergy: 0,
    staffFlat: 0,
    staffPercent: 0,
    total: repBase + repUpgrade,
  };

  return { income, reputation };
}

/**
 * Resolves the effective per-turn income and reputation (with a component
 * breakdown) for ANY card instance, wherever it is displayed
 * (MS-0MW6H9A47001B1QT).
 *
 * This is the single read-only source of truth shared by the card-face overlay
 * (`buildUpgradeOverlaySpec`) and every hover tooltip, so no display surface
 * shows base-only figures for an instance the engine credits differently.
 *
 * - **Placed instance** (`slotIndex` points at an occupied, non-sold slot):
 *   the total equals the per-slot amount `applyIncome` credits — base + upgrade
 *   bonus + adjacency synergy + duplicate factor + staff bonuses.
 * - **Slotless instance** (hand/market, `slotIndex` omitted/null):
 *   position-dependent modifiers are zero; the upgrade bonus and the
 *   duplicate/saturation factor for the card's business type still apply.
 * - **Sold or empty slot**: zeroed totals with factor 1.
 *
 * Reads no RNG and never mutates the adjacency caches (`currentIncome` /
 * `currentReputationPerTurn`) or any state — safe to call per render.
 *
 * @param state      Current game state (read-only).
 * @param card       The card instance being displayed.
 * @param slotIndex  Its street slot, or omitted/null for a hand/market instance.
 * @returns The effective income and reputation totals plus their breakdowns.
 */
export function computeEffectiveCardValues(
  state: MainStreetState,
  card: BusinessCard | CommunitySpaceCard | null | undefined,
  slotIndex?: number | null,
): EffectiveCardValues {
  const grid = state.streetGrid;
  const soldSlots = state.soldSlots ?? [];
  // An explicitly supplied in-range slot index means "this instance is on the
  // street": an empty or sold slot therefore has no effective production
  // (zero). Only a null/omitted slot index means a slotless hand/market
  // instance that projects its values.
  const hasSlot =
    typeof slotIndex === 'number' &&
    slotIndex >= 0 &&
    slotIndex < grid.length;

  if (hasSlot) {
    if (soldSlots[slotIndex as number]) return emptyEffectiveCardValues();
    const placedCard = grid[slotIndex as number];
    if (!placedCard) return emptyEffectiveCardValues();
    return computePlacedEffectiveValues(
      state,
      placedCard,
      slotIndex as number,
      effectiveStateGridDims(state),
    );
  }

  if (!card) return emptyEffectiveCardValues();
  return computeUnplacedEffectiveValues(state, card);
}

/**
 * Computes the per-card reputation contribution at a given grid slot.
 *
 * total = reputationPerTurn + reputationBonus + synergyRepBonus
 *
 * @param grid      The street grid.
 * @param index     The slot index of the card.
 * @param soldSlots Array of sold slot flags (sold slots return 0).
 * @param gridDims  Grid dimensions (defaults to the legacy 1×1 grid).
 * @param extraRange Additional synergy range from a staff buff (read-only).
 * @returns The total reputation per turn contributed by this card.
 */
export function computeSingleCardReputation(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
  extraRange: number = 0,
): number {
  if (soldSlots[index]) return 0;
  const slot = grid[index];
  if (!slot) return 0;
  return (slot.reputationPerTurn ?? 0) + slot.reputationBonus
    + computeSynergyRepBonus(grid, index, soldSlots, gridDims, extraRange);
}

/**
 * Sets a card's `currentIncome` field to match what `computeBusinessIncome()`
 * would return for the given grid state.
 *
 * This is the core incremental-update primitive: it syncs one card's cached
 * income value using the existing compute function, so the cached value is
 * guaranteed to match the full-recalculation result.
 *
 * @param grid              The street grid.
 * @param index             The slot index to update.
 * @param bonusPerNeighbor  Global multiplier on per-card coin synergy (defaults to 1).
 * @param soldSlots         Array of sold slot flags.
 */
export function syncCardCurrentIncome(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  bonusPerNeighbor: number = 1,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): void {
  const card = grid[index];
  if (!card) return;
  card.currentIncome = computeBusinessIncome(grid, index, bonusPerNeighbor, soldSlots, gridDims);
}

/**
 * Sets a card's `currentReputationPerTurn` field to match the per-card
 * reputation contribution (base rep + bonus + synergy).
 *
 * @param grid      The street grid.
 * @param index     The slot index to update.
 * @param soldSlots Array of sold slot flags.
 */
export function syncCardCurrentRepPerTurn(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  index: number,
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): void {
  const card = grid[index];
  if (!card) return;
  card.currentReputationPerTurn = computeSingleCardReputation(grid, index, soldSlots, gridDims);
}

/**
 * Recalculates both `currentIncome` and `currentReputationPerTurn` for a
 * single card at `index`, using the existing compute functions.
 *
 * Reads `config.synergyBonusPerNeighbor` from the game state and respects
 * the `soldSlots` array (sold cards are skipped).
 *
 * @param state Current game state.
 * @param index The slot index to recalculate.
 */
export function recalculateCard(
  state: MainStreetState,
  index: number,
): void {
  if (state.soldSlots[index]) return;
  if (!state.streetGrid[index]) return;
  const gridDims = state.streetGridCols && state.streetGridRows
    ? { cols: state.streetGridCols, rows: state.streetGridRows }
    : undefined;
  syncCardCurrentIncome(
    state.streetGrid,
    index,
    state.config.synergyBonusPerNeighbor,
    state.soldSlots,
    gridDims,
  );
  syncCardCurrentRepPerTurn(
    state.streetGrid,
    index,
    state.soldSlots,
    gridDims,
  );
}

/**
 * Computes the total income across all businesses on the street grid.
 *
 * Returns both the total and a per-slot breakdown for UI display. Board
 * adjacency synergy (computeSynergyBonus) is reported separately in each
 * slot's `synergyBonus` (and excluded from `baseIncome`) so the phased income
 * animation can route synergy coins along the synergy lines (CG-0MTV6LZEA003YS3E);
 * `total` still folds base + synergy. Hand cards never contribute (producer
 * rule CG-0MTRDX0DN004EECN).
 *
 * @param grid               The street grid.
 * @param bonusPerNeighbor   Global multiplier on per-card coin synergy (defaults to 1).
 * @param hand               Retained for API compatibility; hand cards have no effect.
 * @returns Object with `total` income and `breakdown` per slot.
 */
export function computeIncome(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  bonusPerNeighbor: number = 1,
  // Hand cards are not in play and never contribute synergy (CG-0MTRDX0DN004EECN);
  // the parameter is retained for positional-argument compatibility.
  _hand?: BusinessCard[],
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): IncomeResult {
  const breakdown: SlotIncome[] = [];
  let total = 0;

  // Compute per-slot tableau income (skip sold slots)
  for (let i = 0; i < grid.length; i++) {
    if (soldSlots[i]) continue;
    const business = grid[i];
    if (!business) continue;

    // Base, synergy and the duplicate-business (market-saturation) factor are
    // resolved together so the breakdown reports the reduced split the player
    // is actually credited (MS-0MV0UCMF9004H9NT).
    const parts = computeBusinessIncomeParts(grid, i, bonusPerNeighbor, soldSlots, gridDims);

    breakdown.push({
      slotIndex: i,
      businessName: business.name,
      baseIncome: parts.baseIncome,
      synergyBonus: parts.synergyBonus,
      total: parts.total,
    });

    total += parts.total;
  }

  // ── Per-phase breakdown (CG-0MT23O6W8003AXWJ) ──────────────
  // computeIncome is a preview/read-only path (no multipliers / active
  // effects), so phase data is base + synergy only; rep/event/upcoming
  // phases are zero. `baseIncome` excludes synergy and `synergyBonus` carries
  // it, so the per-slot phase sum equals the same total used above
  // (CG-0MTV6LZEA003YS3E — the synergy coins travel along the synergy lines).
  const perSlotBreakdown: SlotPhaseBreakdown[] = breakdown.map(b => ({
    slotIndex: b.slotIndex,
    businessName: b.businessName,
    baseIncome: b.baseIncome,
    synergyBonus: b.synergyBonus,
    repBonus: 0,
    eventDeltas: [],
    upcomingDeltas: [],
  }));

  // Hand cards are NOT in play and contribute no synergy (producer rule,
  // 2026-09-07 — CG-0MTRDX0DN004EECN). The `hand` parameter is retained for
  // API compatibility but is intentionally ignored.
  const handSynergyTotal = 0;

  return {
    total,
    breakdown,
    handSynergyTotal,
    phaseBreakdown: { perSlotBreakdown, handSynergyTotal },
  };
}

/**
 * Computes total reputation per turn from all occupied grid slots.
 *
 * Each business/community-space card may contribute:
 * - Its base `reputationPerTurn` (from the card definition)
 * - Its accumulated `reputationBonus` (from applied upgrades)
 * - Synergy reputation from matching neighbors via `synergyRepBonus`
 *
 * @param grid  The street grid.
 * @returns Total reputation per turn.
 */
export function computeReputationPerTurn(
  grid: (BusinessCard | CommunitySpaceCard | null)[],
  soldSlots: boolean[] = [],
  gridDims?: GridDims,
): number {
  let total = 0;
  for (let i = 0; i < grid.length; i++) {
    // Skip sold slots (sold cards don't generate reputation)
    if (soldSlots[i]) continue;
    const slot = grid[i];
    if (!slot) continue;
    total += slot.reputationPerTurn ?? 0;
    total += slot.reputationBonus;
    // Add synergy reputation from matching neighbors
    total += computeSynergyRepBonus(grid, i, soldSlots, gridDims);
  }
  return total;
}

/**
 * Applies income to the player's resource bank.
 *
 * Canonical turn-economy segment (CG-0MTINZ5GG007BH44, Q1=c — see
 * MainStreetDifficulty header): weekStart snapshot → placement deductions →
 * this breakdown (staff buffs → income-multiplier effects → rep multiplier)
 * → ongoing costs → incident → net row. Hand cards contribute no income
 * (CG-0MTRDX0DN004EECN). The reputation multiplier is sampled here AFTER
 * rep-per-turn has already been credited (Q1=c), so buildCoinsTooltip's
 * preview and this credited path agree when both read the post-income rep.
 *
 * Mutates state in-place. Uses config.synergyBonusPerNeighbor from the
 * active difficulty preset. Reputation-per-turn from cards (e.g. Clinic)
 * is applied during this phase.
 *
 * @param state  Current game state (mutated).
 * @returns The IncomeResult for UI display (pre-multiplier breakdown,
 *          but total reflects the multiplied amount actually credited).
 */
export function applyIncome(
  state: MainStreetState,
  opts?: { apply?: boolean },
): IncomeResult {
  const soldSlots = state.soldSlots ?? [];
  const grid = state.streetGrid;
  const gridDims = state.streetGridCols && state.streetGridRows
    ? { cols: state.streetGridCols, rows: state.streetGridRows }
    : undefined;

  // Specialization skills of the staff EMPLOYED at each business slot
  // (CG-0MSTOATDU006UGAX). Per-business income buffs are scoped to the
  // employing business: a Chef only buffs the Food business it works at, and
  // hand-slot market staff (no employedAtSlot) contribute no per-business
  // buffs. Buffs are folded in READ-ONLY at income time — the per-card
  // currentIncome cache is never mutated, so hiring/editing staff never
  // leaves stale caches (AC2: no conflicts with the adjacency caching
  // contract). Street-wide skills (cost-cutter, incident mitigation, etc.)
  // are a separate fold: getEmployedSpecializationSkills aggregates the
  // management-company-scope skills of management-company members only, so a
  // business-staff member's cross-type skill never leaks to it
  // (MS-0MW4MSNWR00123OZ).
  const breakdown: SlotIncome[] = [];
  // Built in the same pass as `breakdown` so the buffed base/synergy split is
  // available: the staff income multiplier scales the whole cached income
  // (base + synergy) while the flat bonus is base-only, so the phase fields
  // must be derived here rather than re-mapped from `breakdown`
  // (CG-0MTV6LZEA003YS3E).
  const phaseSlotData: SlotPhaseBreakdown[] = [];
  let total = 0;
  for (let i = 0; i < grid.length; i++) {
    if (soldSlots[i]) continue;
    const card = grid[i];
    if (!card) continue;

    // Board adjacency synergy is reported separately from base income so the
    // phased animation can route it along the synergy lines (CG-0MTV6LZEA003YS3E).
    // The cached `currentIncome` already folds base (with the same-type
    // penalty) + synergy and the duplicate-business factor, so the synergy
    // component is the factor-reduced share — the phase sum stays consistent
    // with the credited total (MS-0MV0UCMF9004H9NT).
    const cachedParts = computeBusinessIncomeParts(
      grid,
      i,
      state.config.synergyBonusPerNeighbor,
      soldSlots,
      gridDims,
    );
    // Business-staff card buffs (GDD D.4.3/D.4.8); `own` effects come from the
    // staff employed here, `adjacent` effects from the neighbours' staff.
    const staffBuffs = computeBusinessStaffBuffs(state, i);
    // A staff synergy-range buff (IT Specialist) reveals extra links the
    // cached income does not carry. Recomputed read-only — the cache itself is
    // never mutated, so hiring/moving staff cannot leave it stale.
    const extraSynergy = staffBuffs.synergyRangeBonus > 0
      ? computeBusinessIncomeParts(
          grid,
          i,
          state.config.synergyBonusPerNeighbor,
          soldSlots,
          gridDims,
          staffBuffs.synergyRangeBonus,
        ).total - cachedParts.total
      : 0;
    const slotIncome = (card.currentIncome ?? 0) + extraSynergy;
    const synergy = cachedParts.synergyBonus + extraSynergy;
    // Per-business income skill buffs: +pct of the business's cached income,
    // plus a flat coin bonus (chef/dj/sales-champion — I4). Fed by the staff
    // employed AT this slot only (CG-0MSTOATDU006UGAX).
    const buffs = computePerBusinessSkillBuffs(getEmployedSpecializationSkillsForBusiness(state, i), {
      synergyTypes: (card as BusinessCard).synergyTypes ?? [],
      baseIncome: (card as BusinessCard).baseIncome ?? 0,
      ongoingCost: (card as BusinessCard).ongoingCost ?? 0,
    });
    // Skill and card percentage boosts compose additively; the flat coin
    // bonuses (skill + card) are added once, after the multiplier.
    const incomePercentBoost = buffs.income.percent + staffBuffs.incomePercent;
    const buffedIncome = slotIncome * (1 + incomePercentBoost)
      + buffs.income.flat
      + staffBuffs.incomeFlat;
    const buffedSynergy = synergy * (1 + incomePercentBoost);
    breakdown.push({
      slotIndex: i,
      businessName: card.name,
      baseIncome: slotIncome - synergy,
      synergyBonus: synergy,
      total: buffedIncome,
    });
    phaseSlotData.push({
      slotIndex: i,
      businessName: card.name,
      // Buffed base = buffed total minus the buffed synergy, so the phase sum
      // (`baseIncome + synergyBonus + repBonus + eventDeltas`) still equals the
      // credited total exactly.
      baseIncome: buffedIncome - buffedSynergy,
      synergyBonus: buffedSynergy,
      repBonus: 0,
      eventDeltas: [],
      upcomingDeltas: [],
    });
    total += buffedIncome;
  }

  // Apply active effect income modifiers per-slot, before reputation multiplier.
  // Each slot's income is individually multiplied (integer-rounded — AC3),
  // then summed. Also compute per-event deltas for the phase breakdown.
  let modifiedTotal = 0;
  for (let bi = 0; bi < breakdown.length; bi++) {
    const slot = breakdown[bi];
    const phaseSlot = phaseSlotData[bi];
    // Apply each income-multiplier effect individually to track per-effect deltas
    let runningValue = slot.total;
    for (const effect of state.activeEffects) {
      if (effect.effectType !== 'income-multiplier') continue;
      const newVal = roundInt(runningValue * effect.multiplier);
      const delta = newVal - runningValue;
      phaseSlot.eventDeltas.push({
        cardId: effect.sourceEventId,
        name: effect.description,
        delta,
      });
      runningValue = newVal;
    }
    // Run-scoped perks/debuffs (MS-0MWZ7C7WH00578YD): declarative income
    // shapes applied after duration effects, before the reputation multiplier.
    for (const modifier of runPayoffIncomeModifiers(
      state.runPayoffs ?? [],
      slot.slotIndex,
      state.turn,
      gridDims,
    )) {
      const newVal = roundInt(runningValue * modifier.multiplier);
      const delta = newVal - runningValue;
      phaseSlot.eventDeltas.push({
        cardId: modifier.id,
        name: modifier.label,
        delta,
      });
      runningValue = newVal;
    }
    modifiedTotal += runningValue;
  }

  const multiplied = applyReputationMultiplier(
    modifiedTotal,
    state.resourceBank.reputation,
    state.config,
  );
  // Deferred-mutation path (CG-0MTR72P14000VO6Q): when `apply === false` the
  // coin delta is computed but NOT applied — the caller (the interactive
  // scene) applies it after the end-of-turn animations complete. The
  // headless/AI path keeps the legacy immediate-apply behaviour.
  const coinDelta = multiplied;
  if (opts?.apply !== false) {
    state.resourceBank.coins += multiplied;
  }

  // Sum reputation per turn from cached values (skip sold slots)
  let repPerTurn = 0;
  for (let i = 0; i < grid.length; i++) {
    if (soldSlots[i]) continue;
    const card = grid[i];
    if (!card) continue;
    const baseRep = card.currentReputationPerTurn ?? 0;
    // Per-business reputation skill buffs (community-builder +0.1 all,
    // pr-strategist +0.15 Service; I4) — scoped to this slot's employees
    // (CG-0MSTOATDU006UGAX).
    const buffs = computePerBusinessSkillBuffs(getEmployedSpecializationSkillsForBusiness(state, i), {
      synergyTypes: (card as BusinessCard).synergyTypes ?? [],
      baseIncome: (card as BusinessCard).baseIncome ?? 0,
      ongoingCost: (card as BusinessCard).ongoingCost ?? 0,
    });
    // Business-staff card reputation buffs (GDD D.4.3/D.4.8): the PR Officer's
    // +15 and the Marketing Consultant's +10% land on the employing business
    // only, and a neighbour's Customer Service Rep adds its flat bonus here.
    const repStaffBuffs = computeBusinessStaffBuffs(state, i);
    const extraRepSynergy = repStaffBuffs.synergyRangeBonus > 0
      ? computeSynergyRepBonus(grid, i, soldSlots, gridDims, repStaffBuffs.synergyRangeBonus)
        - computeSynergyRepBonus(grid, i, soldSlots, gridDims)
      : 0;
    repPerTurn += (baseRep + extraRepSynergy) * (1 + repStaffBuffs.reputationPercent)
      + buffs.reputation.flat
      + repStaffBuffs.reputationFlat;
  }
  // Staff reputation abilities (e.g. the Socialite's +10 rep/turn —
  // Group F, CG-0MSQJ7VL9009JHF4) also accrue during the income phase.
  for (const staff of state.staffCards ?? []) {
    repPerTurn += staff.reputationPerTurn ?? 0;
  }
  // Apply active effect rep modifiers (e.g. Community Renovation's
  // rep-multiplier 1.2x — Group C, CG-0MSQJ244M0055X7S). Multipliers are
  // composed multiplicatively, matching the income-multiplier behaviour.
  const modifiedRepPerTurn = roundInt(applyActiveEffectMultiplier(
    state.activeEffects,
    'rep-multiplier',
    repPerTurn,
  ));
  // Deferred-mutation path (CG-0MTR72P14000VO6Q): same treatment as the coin
  // delta above.
  const repDelta = modifiedRepPerTurn !== 0 ? modifiedRepPerTurn : 0;
  if (opts?.apply !== false) {
    state.resourceBank.reputation += modifiedRepPerTurn;
  }

  // Hand cards are NOT in play — they contribute no street income. Only
  // businesses placed on the street produce synergy (baked into currentIncome
  // / baseIncome). handSynergyTotal is kept as a constant 0 for API compat.
  const handSynergyTotal = 0;

  // ── Distribute rep bonus across producing slots ──
  // `multiplied` is the actual credited amount; `modifiedTotal` is the total
  // after income-multiplier effects. The reputation phase contributes
  // `multiplied - modifiedTotal`, distributed proportionally to each slot's
  // post-effect income. Exact integer values throughout.
  const repBonus = multiplied - modifiedTotal;
  // Weight the reputation bonus by each slot's full post-effect total
  // (base + synergy + event deltas) so the split is unchanged by the
  // base/synergy separation (CG-0MTV6LZEA003YS3E).
  const modifiedSlotTotals = phaseSlotData.map(
    (d) => d.baseIncome + d.synergyBonus + d.eventDeltas.reduce((acc, e) => acc + e.delta, 0),
  );
  const sumModifiedSlotTotals = modifiedSlotTotals.reduce((acc, v) => acc + v, 0) || 0;
  for (let i = 0; i < phaseSlotData.length; i++) {
    const pd = phaseSlotData[i];
    if (sumModifiedSlotTotals > 0) {
      pd.repBonus = repBonus * (modifiedSlotTotals[i] / sumModifiedSlotTotals);
    }
  }

  if (opts?.apply !== false) {
    syncResourceBankToLedger(state);
  }
  if (multiplied > 0) {
    // Integer economy: no decimal formatting (CG-0MTIO1M15001E9Y6).
    // Enriched with the effective coin delta (CG-0MT5W7UJJ0065MEZ).
    // Shared host-wallet income row: the competitive per-owner rows
    // (`applyCompetitiveIncome`) carry the seat attribution.
    addLogShared(state, `Income: +${multiplied} coins (${describeEventEffects(multiplied, 0)})`, 'gain');
  } else {
    addLogShared(state, `Income: +0 coins (${describeEventEffects(0, 0)})`, 'neutral');
  }
  if (repPerTurn > 0) {
    addLogShared(state, `Reputation from cards: +${repPerTurn} (${describeEventEffects(0, repPerTurn)})`, 'gain');
  }
  return {
    total,
    breakdown,
    handSynergyTotal,
    phaseBreakdown: {
      perSlotBreakdown: phaseSlotData,
      handSynergyTotal,
    },
    coinDelta,
    repDelta,
  };
}

/**
 * Applies income per-owner for competitive states (N >= 2).
 *
 * Each placed business's income (base + adjacency synergy + upgrades — all
 * folded into the `currentIncome` cache by the adjacency system, duplicate
 * factor included — plus per-business staff buffs) accrues ONLY to the slot's
 * owning player (`ownerTaggedGrid`, falling back to the active player for
 * untagged slots).
 *
 * Duplicate-business parity (MS-0MW0UG07W009PO4E): the duplicate-business
 * (market-saturation) factor is resolved over the SHARED street grid, so every
 * seat's businesses saturate their type regardless of owner. The cached
 * `currentIncome` already carries the factor, and the per-slot base/synergy
 * split is resolved through `computeBusinessIncomeParts` — mirroring
 * `applyIncome` — so both components are scaled by the same factor and the
 * per-owner phase sum still equals the credited total.
 * Hand cards contribute no income (CG-0MTRDX0DN004EECN). Per-owner
 * reputation drives the reputation coin multiplier independently; shared
 * `activeEffects` income/rep multipliers apply to every owner's income phase
 * (board-wide duration effects, unchanged semantics).
 *
 * `applyIncome(state)` above is left byte-identical for single-player / N=1
 * (AC4 regression: the N=1 flow delegates to the legacy path and never
 * reaches this function).
 *
 * Determinism: consumes no RNG — pure function of the current grid/state,
 * so seeded replay reproduces identical per-owner sequences (AC3).
 *
 * @param state  Competitive game state (players[] wallets mutated in-place).
 * @returns Per-owner income results (empty when not competitive).
 */
export function applyCompetitiveIncome(state: MainStreetState): OwnerIncomeResult[] {
  // Single-player / N=1 fallback: keep the shared income path unchanged.
  if (!state.players || state.players.length < 2) {
    applyIncome(state);
    return [];
  }

  const soldSlots = state.soldSlots ?? [];
  const grid = state.streetGrid;
  const gridDims = state.streetGridCols && state.streetGridRows
    ? { cols: state.streetGridCols, rows: state.streetGridRows }
    : undefined;
  const results: OwnerIncomeResult[] = [];

  for (const player of state.players) {
    const ownerId = player.playerId;
    const breakdown: SlotIncome[] = [];
    const phaseSlotData: SlotPhaseBreakdown[] = [];
    let total = 0;
    let repPerTurn = 0;

    // Income / reputation from slots THIS owner owns (skip sold).
    for (let i = 0; i < grid.length; i++) {
      if (soldSlots[i]) continue;
      const card = grid[i];
      if (!card) continue;
      if (getSlotOwnerId(state, i) !== ownerId) continue;

      // Board adjacency synergy (board-wide, ownership-independent) is
      // reported separately from base income (CG-0MTV6LZEA003YS3E). The parts
      // helper returns the synergy share AFTER the duplicate-business factor,
      // exactly as `applyIncome` does, so `slotIncome - synergy` is the
      // factor-scaled base rather than an unreduced one
      // (MS-0MW0UG07W009PO4E AC2).
      const cachedParts = computeBusinessIncomeParts(
        grid,
        i,
        state.config.synergyBonusPerNeighbor,
        soldSlots,
        gridDims,
      );
      const staffBuffs = computeBusinessStaffBuffs(state, i);
      const extraSynergy = staffBuffs.synergyRangeBonus > 0
        ? computeBusinessIncomeParts(
            grid,
            i,
            state.config.synergyBonusPerNeighbor,
            soldSlots,
            gridDims,
            staffBuffs.synergyRangeBonus,
          ).total - cachedParts.total
        : 0;
      const slotIncome = (card.currentIncome ?? 0) + extraSynergy;
      const synergy = cachedParts.synergyBonus + extraSynergy;
      const profile = {
        synergyTypes: (card as BusinessCard).synergyTypes ?? [],
        baseIncome: (card as BusinessCard).baseIncome ?? 0,
        ongoingCost: (card as BusinessCard).ongoingCost ?? 0,
      };
      const buffs = computePerBusinessSkillBuffs(
        getEmployedSpecializationSkillsForBusiness(state, i),
        profile,
      );
      const incomePercentBoost = buffs.income.percent + staffBuffs.incomePercent;
      const buffedIncome = slotIncome * (1 + incomePercentBoost)
        + buffs.income.flat
        + staffBuffs.incomeFlat;
      const buffedSynergy = synergy * (1 + incomePercentBoost);
      breakdown.push({
        slotIndex: i,
        businessName: card.name,
        baseIncome: slotIncome - synergy,
        synergyBonus: synergy,
        total: buffedIncome,
      });
      phaseSlotData.push({
        slotIndex: i,
        businessName: card.name,
        baseIncome: buffedIncome - buffedSynergy,
        synergyBonus: buffedSynergy,
        repBonus: 0,
        eventDeltas: [],
        upcomingDeltas: [],
        // Presentation-only: the owning seat, so the animator can resolve a
        // destination per owner. The economy above never reads it
        // (MS-0MW083KRZ009NJTA).
        ownerId,
      });
      total += buffedIncome;

      const baseRep = card.currentReputationPerTurn ?? 0;
      const repBuffs = computePerBusinessSkillBuffs(
        getEmployedSpecializationSkillsForBusiness(state, i),
        profile,
      );
      // Business-staff card reputation buffs (GDD D.4.3/D.4.8) — per business.
      const extraRepSynergy = staffBuffs.synergyRangeBonus > 0
        ? computeSynergyRepBonus(grid, i, soldSlots, gridDims, staffBuffs.synergyRangeBonus)
          - computeSynergyRepBonus(grid, i, soldSlots, gridDims)
        : 0;
      repPerTurn += (baseRep + extraRepSynergy) * (1 + staffBuffs.reputationPercent)
        + repBuffs.reputation.flat
        + staffBuffs.reputationFlat;
    }

    // Staff reputation abilities owned by THIS player (per-player staff).
    for (const staff of player.staffCards ?? []) {
      repPerTurn += staff.reputationPerTurn ?? 0;
    }

    // ── Active-effect income multipliers (phase breakdown built above, mirrors applyIncome) ──
    let modifiedTotal = 0;
    for (let bi = 0; bi < breakdown.length; bi++) {
      const slot = breakdown[bi];
      const phaseSlot = phaseSlotData[bi];
      let runningValue = slot.total;
      for (const effect of state.activeEffects) {
        if (effect.effectType !== 'income-multiplier') continue;
        const newVal = roundInt(runningValue * effect.multiplier);
        const delta = newVal - runningValue;
        phaseSlot.eventDeltas.push({
          cardId: effect.sourceEventId,
          name: effect.description,
          delta,
        });
        runningValue = newVal;
      }
      // Run-scoped perks/debuffs (MS-0MWZ7C7WH00578YD), mirroring applyIncome.
      for (const modifier of runPayoffIncomeModifiers(
        state.runPayoffs ?? [],
        slot.slotIndex,
        state.turn,
        gridDims,
      )) {
        const newVal = roundInt(runningValue * modifier.multiplier);
        const delta = newVal - runningValue;
        phaseSlot.eventDeltas.push({
          cardId: modifier.id,
          name: modifier.label,
          delta,
        });
        runningValue = newVal;
      }
      modifiedTotal += runningValue;
    }

    const multiplied = applyReputationMultiplier(modifiedTotal, player.reputation, state.config);
    player.coins += multiplied;

    const modifiedRepPerTurn = roundInt(applyActiveEffectMultiplier(
      state.activeEffects,
      'rep-multiplier',
      repPerTurn,
    ));
    if (modifiedRepPerTurn !== 0) {
      player.reputation += modifiedRepPerTurn;
    }

    // Hand cards are not in play — no hand synergy from any owner's hand
    // (producer rule CG-0MTRDX0DN004EECN). Constant 0 for API compatibility.
    const handSynergyTotal = 0;

    const repBonus = multiplied - modifiedTotal;
    // Weight by the full post-effect total (base + synergy + event deltas),
    // mirroring applyIncome (CG-0MTV6LZEA003YS3E).
    const modifiedSlotTotals = phaseSlotData.map(
      (d) => d.baseIncome + d.synergyBonus + d.eventDeltas.reduce((acc, e) => acc + e.delta, 0),
    );
    const sumModifiedSlotTotals = modifiedSlotTotals.reduce((acc, v) => acc + v, 0) || 0;
    for (let i = 0; i < phaseSlotData.length; i++) {
      const pd = phaseSlotData[i];
      if (sumModifiedSlotTotals > 0) {
        pd.repBonus = repBonus * (modifiedSlotTotals[i] / sumModifiedSlotTotals);
      }
    }

    if (multiplied > 0) {
      addLog(state, ownerId, `Income: +${multiplied} coins (${describeEventEffects(multiplied, 0)})`, 'gain');
    } else {
      addLog(state, ownerId, `Income: +0 coins (${describeEventEffects(0, 0)})`, 'neutral');
    }
    if (modifiedRepPerTurn > 0) {
      addLog(state, ownerId, `Reputation from cards: +${modifiedRepPerTurn} (${describeEventEffects(0, modifiedRepPerTurn)})`, 'gain');
    }

    results.push({
      ownerId,
      income: {
        total,
        breakdown,
        handSynergyTotal,
        phaseBreakdown: {
          perSlotBreakdown: phaseSlotData,
          handSynergyTotal,
        },
        // Effective deltas this seat's income phase applied to its own wallet
        // (MS-0MVRNW26W0070CP0): mirrors `applyIncome`'s `coinDelta` /
        // `repDelta` so the competitive round ledger can attribute the
        // reputation residual to its one-off row instead of folding the
        // income's reputation into it.
        coinDelta: multiplied,
        repDelta: modifiedRepPerTurn,
      },
    });
  }

  return results;
}

/**
 * Populates the income result's phase breakdown with the end-of-turn
 * Upcoming-card (event/incident) coin and reputation deltas, tagged by
 * attachment (CG-0MUA1UH3A008M4BS).
 *
 * **Presentational only.** The descriptors written to `SlotPhaseBreakdown`
 * `upcomingDeltas` are consumed by the phased income animator to route each
 * flow between the actor (the affected business card when attached, otherwise
 * the Upcoming panel) and the HUD resource; they are deliberately NOT summed
 * into `creditedIncomeTotal`, so the phase-sum invariant and the
 * deferred-mutation economy are unchanged (AC4). This function never mutates
 * `state`.
 *
 * Attachment is derived from the source `EventCard.target` (Q2 = A):
 * - `SpecificSynergy` / `RandomBusiness` → business-attached, attributed to
 *   the affected slot(s) (each matching business for `SpecificSynergy`; the
 *   first occupied business for `RandomBusiness`, which the current card data
 *   does not use);
 * - `All` → unattached, carried on the first producing slot with
 *   `attachedSlotIndex: null` and routed to the HUD totals.
 *
 * Aggregate coin/reputation deltas are split across the affected slots with
 * an integer-preserving split so the sum of the descriptors equals the delta
 * applied by the engine.
 *
 * @param income    The income result whose phase breakdown is decorated (mutated).
 * @param state     Current game state (read-only — used only to find target slots).
 * @param event     The resolved Upcoming event/incident.
 * @param coinDelta The engine-applied net coin delta (negative = loss).
 * @param repDelta  The engine-applied net reputation delta (negative = loss).
 */
export function attachUpcomingDeltas(
  income: IncomeResult | null,
  state: MainStreetState,
  event: EventCard,
  coinDelta: number,
  repDelta: number,
): void {
  const perSlot = income?.phaseBreakdown?.perSlotBreakdown;
  if (!perSlot || perSlot.length === 0) return;
  if (coinDelta === 0 && repDelta === 0) return;

  const target = event.target ?? 'All';
  const attached = target === 'SpecificSynergy' || target === 'RandomBusiness';
  const bySlotIndex = new Map(perSlot.map((pd) => [pd.slotIndex, pd]));

  /** Integer-preserving split of `total` across `count` recipients. */
  const split = (total: number, count: number): number[] => {
    if (count <= 0) return [];
    const base = Math.trunc(total / count);
    const remainder = total - base * count;
    const sign = total < 0 ? -1 : 1;
    return Array.from({ length: count }, (_, i) =>
      base + (i < Math.abs(remainder) ? sign : 0),
    );
  };

  const push = (
    pd: SlotPhaseBreakdown,
    attachedSlotIndex: number | null,
    delta: number,
    rep: number,
  ): void => {
    if (delta !== 0) {
      pd.upcomingDeltas.push({
        cardId: event.id,
        name: event.name,
        delta,
        kind: 'coin',
        attachedSlotIndex,
      });
    }
    if (rep !== 0) {
      pd.upcomingDeltas.push({
        cardId: event.id,
        name: event.name,
        delta: rep,
        kind: 'rep',
        attachedSlotIndex,
      });
    }
  };

  if (!attached) {
    // Unattached (`All`): a single HUD-bound descriptor. Hang it on the first
    // producing slot; the animator routes it to the HUD totals regardless.
    push(perSlot[0], null, coinDelta, repDelta);
    return;
  }

  const grid = state.streetGrid ?? [];
  const soldSlots = state.soldSlots ?? [];
  let indices: number[];
  if (target === 'SpecificSynergy') {
    // Resolution-time targets (MS-0MVCS8A0L0000H7X AC4): Grand Opening
    // attributes the payout to the slots matching the placed-this-turn
    // synergy via the shared resolver, so the animator flags the same slots
    // the engine pays.
    const targets = eventSynergyTargets(state, event);
    indices = grid
      .map((_card, i) => i)
      .filter((i) => {
        const card = grid[i];
        return (
          card !== null &&
          card !== undefined &&
          !soldSlots[i] &&
          matchesEventSynergyTargets(
            card as BusinessCard | CommunitySpaceCard,
            targets,
          )
        );
      });
  } else {
    const first = grid.findIndex((card, i) => card != null && !soldSlots[i]);
    indices = first >= 0 ? [first] : [];
  }

  const eligible = indices.filter((i) => bySlotIndex.has(i));
  if (eligible.length === 0) {
    // No producing target slot (e.g. a targeted event against an empty
    // board): fall back to a HUD-bound descriptor so the delta is still
    // visible without inventing a business flow.
    push(perSlot[0], null, coinDelta, repDelta);
    return;
  }

  const coinParts = split(coinDelta, eligible.length);
  const repParts = split(repDelta, eligible.length);
  eligible.forEach((slotIndex, i) => {
    push(bySlotIndex.get(slotIndex)!, slotIndex, coinParts[i], repParts[i]);
  });
}

export interface SlotIncome {
  slotIndex: number;
  businessName: string;
  /** Base income for this slot (base + income bonus, same-type penalty applied) — excludes board adjacency synergy. */
  baseIncome: number;
  /** Board adjacency synergy contribution for this slot (integer coins). */
  synergyBonus: number;
  /** Total income from this slot (base + board adjacency synergy, plus any staff buffs). */
  total: number;
}

/** Per-event income-multiplier delta for a single slot. */

export interface SlotEventDelta {
  /** The card/event ID that created this active effect. */
  cardId: string;
  /** Human-readable effect name. */
  name: string;
  /** The net coin delta contributed by this effect (negative = reduction). */
  delta: number;
  /**
   * Which resource this delta moves (CG-0MUA1UH3A008M4BS).
   *
   * `'coin'` (default) = coins; `'rep'` = reputation. Reputation parity is
   * required by AC3 of CG-0MUA1UH3A008M4BS: reputation deltas follow the same
   * attachment and direction rules as coin deltas. Optional for backward
   * compatibility — an omitted `kind` is treated as `'coin'`.
   */
  kind?: 'coin' | 'rep';
  /**
   * Attachment metadata for the delta (CG-0MUA1UH3A008M4BS).
   *
   * The phase animator routes the delta's flow using this field:
   * - a slot index = the delta is attached to that business (source
   *   `EventCard.target` was `SpecificSynergy` / `RandomBusiness`), so the
   *   affected business card is the flow's **actor**;
   * - `null` / `undefined` = the delta is unattached (source
   *   `EventCard.target` was `All`), so the Upcoming panel is the actor.
   *
   * The direction is then uniform for coins and reputation: a gain flows
   * actor → HUD resource; a loss flows HUD resource → actor (producer manual
   * review 2026-10-01).
   *
   * Optional for backward compatibility with existing constructions that
   * omit it; an omitted value is treated as unattached (HUD).
   */
  attachedSlotIndex?: number | null;
}

/**
 * Per-slot phase breakdown for the phased income animation (CG-0MT23O6W8003AXWJ).
 *
 * Each field represents an exact integer amount.
 */
export interface SlotPhaseBreakdown {
  slotIndex: number;
  businessName: string;
  /**
   * Base income for this slot (after staff buffs, before event/rep multipliers)
   * — excludes board adjacency synergy, which is reported separately below so
   * the synergy phase can animate it along the synergy lines
   * (CG-0MTV6LZEA003YS3E).
   */
  baseIncome: number;
  /**
   * Board adjacency synergy contribution for this slot (after staff buffs).
   * Non-zero when the slot has matching, different-type synergy neighbours.
   * Hand-card synergy was removed (CG-0MTRDX0DN004EECN: cards in the hand are
   * not in play), so this only ever reflects street-grid adjacency.
   */
  synergyBonus: number;
  /** Additional coins from the reputation multiplier. */
  repBonus: number;
  /** Per-event income-multiplier deltas (e.g. Flu Outbreak 0.8×). */
  eventDeltas: SlotEventDelta[];
  /**
   * Upcoming-card deltas attached to THIS business slot. Populated for
   * effects whose source `EventCard.target` is business-scoped
   * (`SpecificSynergy` / `RandomBusiness`); the business card is the flow's
   * actor — a gain flows from the card to the HUD resource, a loss from the
   * HUD resource to the card — CG-0MUA1UH3A008M4BS AC1.
   *
   * Presentation-only: these descriptors never affect the credited totals
   * (`creditedIncomeTotal` excludes them), so the phase-sum invariant relied
   * on by the deferred-mutation economy is preserved (AC4).
   */
  upcomingDeltas: SlotEventDelta[];
  /**
   * Presentation-only owner identity: the `PlayerRecord.playerId` of the seat
   * that owns this slot (MS-0MW083KRZ009NJTA). Populated by
   * `applyCompetitiveIncome` so the closing presentation can tell whose slot
   * it is drawing; absent for the single-player `applyIncome` path and for
   * legacy constructors (treated as owner `0`).
   *
   * Never read by the deferred-mutation economy: the phase-sum invariant and
   * the `creditedIncomeTotal` exclusions are unchanged by it.
   */
  ownerId?: number;
}

/**
 * Phase-based breakdown of income contributions for the animated income system.
 *
 * Used by `MainStreetAnimator.animateIncomePhases()` to render the phased
 * coin-grid animation (base → synergy → reputation → events → upcoming).
 */
export interface PhaseBreakdown {
  /** Per-slot phase data for all producing slots. */
  perSlotBreakdown: SlotPhaseBreakdown[];
  /**
   * Total hand-card synergy. Always 0 — cards in the hand are not in play
   * and contribute no street income (CG-0MTRDX0DN004EECN). Field retained
   * for API compatibility.
   */
  handSynergyTotal: number;
}

/** Full income computation result. */

export interface IncomeResult {
  /** Total coins earned from all placed businesses (base + board synergy). */
  total: number;
  /** Per-slot breakdown. */
  breakdown: SlotIncome[];
  /** Always 0 — hand cards are not in play (CG-0MTRDX0DN004EECN). */
  handSynergyTotal: number;
  /**
   * Per-phase contribution breakdown for animated income presentation.
   *
   * Each phase value is an integer; no fractional rounding needed
   * is done at the animation layer.
   */
  phaseBreakdown: PhaseBreakdown;
  /**
   * Computed coin delta for this income calculation. When `apply === false`
   * (deferred-mutation path, CG-0MTR72P14000VO6Q) this is NOT applied to
   * `state.resourceBank` — the caller applies it after the end-of-turn
   * animation window closes. Optional: legacy callers/constructions may omit it.
   */
  coinDelta?: number;
  /**
   * Computed reputation delta for this income calculation. Deferred-mutation
   * semantics mirror `coinDelta` (CG-0MTR72P14000VO6Q).
   */
  repDelta?: number;
}


// ═══════════════════════════════════════════════════════════
// Expanded Grid Topology — City-Block Grid (No Shared Plots)
// (CG-0MTH9OTI2008MYFY; re-modelled for roads in CG-0MT5Y1X5T001M4S6)
// ═══════════════════════════════════════════════════════════
// Each street cell is STREET_COLS × STREET_ROWS (5×2) slots and OWNS all ten of
// them. Street cells are tiled at a stride of exactly (STREET_COLS, STREET_ROWS)
// = (5, 2), so the world grid is the solid, hole-free rectangle
// `(STREET_COLS·cols) × (STREET_ROWS·rows)` and no two streets share a plot.
//
// Roads are a separate *visual* layer (see `MainStreetMapView` / the street
// renderer): one road cell is drawn between every pair of adjacent streets, so
// the board reads as a city-block grid of streets in rows and columns rather
// than one continuous block of plots. Roads never consume world slots.
//
// Because the world set is a contiguous rectangle, 8-way Chebyshev adjacency on
// world coordinates is exactly the adjacency the player sees — including across
// a road: the plot on a street's east edge is Chebyshev-adjacent to the plot on
// the neighbouring street's west edge, so cross-street synergy still works.
// World-index order is row-major: worldY ascending, then worldX ascending.
//
// NOTE (CG-0MTYMD2Q5008UXB9 / CG-0MT5Y1X5T001M4S6): an earlier revision shared
// each street's touching seam with its neighbour (a "planar seam-sharing"
// lattice — 10/18/15/27/39/52 slots — which merged adjacent streets into one
// solid block of plots). The city-block model below replaces it and the
// shared-seam node model was deleted. Saves written by the seam-sharing build
// are explicitly NOT migrated (producer decision: no backward compatibility).
// ═══════════════════════════════════════════════════════════

/** Maximum supported lattice dimensions (cols × rows of street cells). */

// ── Competitive income result ───────────────────────────────

/** Per-owner income result: owner index + that owner's IncomeResult. */

export interface OwnerIncomeResult {
  /** The player index this income belongs to (index into state.players). */
  ownerId: number;
  /** Standard IncomeResult computed over the owner's own slots/wallet. */
  income: IncomeResult;
}
