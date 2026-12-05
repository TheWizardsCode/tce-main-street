/**
 * MainStreetHudTooltips -- Tooltip content builders for the HUD status bar.
 *
 * Provides localisable string keys and builder functions for the Coins,
 * Reputation, Score, Actions and Community Favour tooltips shown when
 * hovering/tapping HUD values.
 *
 * ## i18n integration
 * Every user-facing string is looked up via the core-engine `t()` function
 * which resolves the active locale bundle and falls back to English defaults.
 * The English defaults are registered at module load time so they are always
 * available, even without an explicit locale setup.
 *
 * ## ARIA labels
 * Each interactive zone carries a static `aria-label` for screen readers.
 * These are also localisable through the same i18n system.
 *
 * @module
 */

import { type IncomeResult, type SlotIncome } from '../MainStreetAdjacency';
import { reputationCoinMultiplier, applyReputationMultiplier } from '../MainStreetDifficulty';
import { ORDERED_TIER_DEFINITIONS } from '../MainStreetTiers';
import { computeScore, effectiveWinThreshold, canMoveStaffOnBusiness, canPlaceStaffOnBusiness } from '../MainStreetEngine';
import { countChallengesCreditedToHumanSeat } from '../MainStreetChallenges';
import {
  canUseFreeMarketReroll,
  getEmployedInvestorReroll,
  refreshMarketCost,
  canRefreshMarket,
} from '../MainStreetMarket';
import type { MainStreetState, MainStreetCampaignProgress } from '../MainStreetState';
import { selectManagementCompanyStaff } from '../MainStreetStaffBuffs';
import { staffCardScope } from '../MainStreetStaffSkills';
import {
  buildCardTooltipInfo,
  formatDuplicatePenaltyLine,
  formatEffectiveIncomeLine,
  formatEffectiveReputationLine,
  formatEmployedStaffSummary,
  formatSoldCardTooltip,
  formatStaffMemberLine,
  formatSynergyRate,
} from '../MainStreetFormatting';
import { computeEffectiveCardValues, duplicateIncomeFactor } from '../MainStreetAdjacencyScoring';
import type { EventCard, StaffCard } from '../MainStreetCards';
import { type CivicLedgerRow } from '../MainStreetCivicLedger';
import { STORYLINE_STAGE_CRISIS } from '../MainStreetStorylineThreads';
import { t, registerLocale } from '@core-engine/I18n';

// ── i18n Keys ───────────────────────────────────────────────

/** The set of i18n keys used by HUD tooltips.  A future localisation layer can
 *  swap implementations for these keys. */
export const HUD_TOOLTIP_I18N_KEYS = {
  coinsTitle: 'hud.tooltip.coins.title',
  coinsIncomeLabel: 'hud.tooltip.coins.income',
  coinsPreMultiplierLabel: 'hud.tooltip.coins.preMultiplier',
  coinsPostMultiplierLabel: 'hud.tooltip.coins.postMultiplier',
  coinsCalcNote: 'hud.tooltip.coins.calcNote',
  repTitle: 'hud.tooltip.rep.title',
  repValueLabel: 'hud.tooltip.rep.value',
  repMultiplierLabel: 'hud.tooltip.rep.multiplier',
  repEffectLabel: 'hud.tooltip.rep.effect',
  scoreTitle: 'hud.tooltip.score.title',
  scoreEstimateLabel: 'hud.tooltip.score.estimate',
  scoreBreakdownCoins: 'hud.tooltip.score.breakdownCoins',
  scoreBreakdownReputation: 'hud.tooltip.score.breakdownReputation',
  scoreBreakdownChallenges: 'hud.tooltip.score.breakdownChallenges',
  scoreBreakdownTurnCost: 'hud.tooltip.score.breakdownTurnCost',
  scoreTurnCostLabel: 'hud.tooltip.score.turnCost',
  scoreRemainingToWin: 'hud.tooltip.score.remainingToWin',
  scoreThresholdMet: 'hud.tooltip.score.thresholdMet',
  scoreNextTierLabel: 'hud.tooltip.score.nextTier',
  scoreAllTiersUnlocked: 'hud.tooltip.score.allTiersUnlocked',
  actionTitle: 'hud.tooltip.action.title',
  actionRemainingLabel: 'hud.tooltip.action.remaining',
  actionConsumesLabel: 'hud.tooltip.action.consumes',
  actionFreeOpsLabel: 'hud.tooltip.action.freeOps',
  actionBankedLabel: 'hud.tooltip.action.banked',
  actionBankingExplain: 'hud.tooltip.action.bankingExplain',
  actionBankingGmNote: 'hud.tooltip.action.bankingGmNote',
  favourCoinsToRepTitle: 'hud.tooltip.favour.coinsToRep.title',
  favourCoinsToRepRate: 'hud.tooltip.favour.coinsToRep.rate',
  favourRepToCoinsTitle: 'hud.tooltip.favour.repToCoins.title',
  favourRepToCoinsRate: 'hud.tooltip.favour.repToCoins.rate',
  favourGate: 'hud.tooltip.favour.gate',
  favourUsedThisTurn: 'hud.tooltip.favour.usedThisTurn',
  favourInsufficient: 'hud.tooltip.favour.insufficient',
  // Market re-roll control (MS-0MUOSULQ700186PP): the Research / free-reroll
  // button label and tooltip, and the move-staff affordance copy.
  marketRerollTitle: 'hud.tooltip.marketReroll.title',
  marketRerollFreeLabel: 'hud.tooltip.marketReroll.freeLabel',
  marketRerollPaidLabel: 'hud.tooltip.marketReroll.paidLabel',
  marketRerollFreeBody: 'hud.tooltip.marketReroll.freeBody',
  marketRerollPaidBody: 'hud.tooltip.marketReroll.paidBody',
  marketRerollGate: 'hud.tooltip.marketReroll.gate',
  marketRerollUsedBody: 'hud.tooltip.marketReroll.usedBody',
  marketRerollNoInvestorBody: 'hud.tooltip.marketReroll.noInvestorBody',
  moveStaffTitle: 'hud.tooltip.moveStaff.title',
  moveStaffLabel: 'hud.tooltip.moveStaff.label',
  moveStaffBody: 'hud.tooltip.moveStaff.body',
  moveStaffDestinations: 'hud.tooltip.moveStaff.destinations',
  moveStaffNoDestination: 'hud.tooltip.moveStaff.noDestination',
  moveStaffNoStaff: 'hud.tooltip.moveStaff.noStaff',
  moveStaffNoActions: 'hud.tooltip.moveStaff.noActions',
  // *Assign to business* affordance for unassigned business staff
  // (MS-0MWEWIFNT001PUY0): initial placement is action-free.
  assignStaffTitle: 'hud.tooltip.assignStaff.title',
  assignStaffLabel: 'hud.tooltip.assignStaff.label',
  assignStaffBody: 'hud.tooltip.assignStaff.body',
  assignStaffDestinations: 'hud.tooltip.assignStaff.destinations',
  assignStaffNoDestination: 'hud.tooltip.assignStaff.noDestination',
  // Staff Pile (MS-0MWBWKZ1G006IBH2): management-company team summary.
  staffPileTitle: 'hud.tooltip.staffPile.title',
  staffPileCount: 'hud.tooltip.staffPile.count',
  staffPileSalarySuffix: 'hud.tooltip.staffPile.salarySuffix',
  staffPileTotal: 'hud.tooltip.staffPile.total',
  // Company Roster overlay (MS-0MWC1T8K2000DWZA).
  companyRosterTitle: 'hud.tooltip.companyRoster.title',
  companyRosterFooter: 'hud.tooltip.companyRoster.footer',
  companyRosterEmpty: 'hud.tooltip.companyRoster.empty',
  // Explicit *unassigned business staff* group (MS-0MWEWIJGU005FWYI).
  companyRosterUnassignedTitle: 'hud.tooltip.companyRoster.unassignedTitle',
  // Face-down Incident deck neutral summary (MS-0MX5AGL9L006YTPZ): the count
  // only — the composer never reads an incident card's content.
  incidentDeckTitle: 'hud.tooltip.incidentDeck.title',
  incidentDeckRemaining: 'hud.tooltip.incidentDeck.remaining',
  incidentDeckRemainingOne: 'hud.tooltip.incidentDeck.remainingOne',
  incidentDeckExplanation: 'hud.tooltip.incidentDeck.explanation',
  // Civic Ledger HUD panel (MS-0MWZ7C5KG003EKSD): stage/fuse explanation per
  // live storyline thread row.
  civicLedgerRowTitle: 'hud.tooltip.civicLedger.rowTitle',
  civicLedgerStageLabel: 'hud.tooltip.civicLedger.stageLabel',
  civicLedgerWeeksRemaining: 'hud.tooltip.civicLedger.weeksRemaining',
  civicLedgerWeeksRemainingOne: 'hud.tooltip.civicLedger.weeksRemainingOne',
  civicLedgerFuseExpired: 'hud.tooltip.civicLedger.fuseExpired',
  civicLedgerWarningExplain: 'hud.tooltip.civicLedger.warningExplain',
  civicLedgerCrisisExplain: 'hud.tooltip.civicLedger.crisisExplain',
  civicLedgerFuseExplain: 'hud.tooltip.civicLedger.fuseExplain',
} as const;

/** ARIA label i18n keys (for screen-reader accessibility). */
export const HUD_ARIA_I18N_KEYS = {
  coins: 'hud.aria.coins',
  rep: 'hud.aria.rep',
  score: 'hud.aria.score',
  action: 'hud.aria.action',
  favourCoinsToRep: 'hud.aria.favour.coinsToRep',
  favourRepToCoins: 'hud.aria.favour.repToCoins',
  civicLedgerRow: 'hud.aria.civicLedgerRow',
} as const;

// ── ARIA label lookup via i18n ──────────────────────────────

/** ARIA labels for HUD interactive zones — resolved through the i18n system. */
export const HUD_ARIA_LABELS = {
  get coins() { return t(HUD_ARIA_I18N_KEYS.coins); },
  get rep() { return t(HUD_ARIA_I18N_KEYS.rep); },
  get score() { return t(HUD_ARIA_I18N_KEYS.score); },
  get action() { return t(HUD_ARIA_I18N_KEYS.action); },
  get favourCoinsToRep() { return t(HUD_ARIA_I18N_KEYS.favourCoinsToRep); },
  get favourRepToCoins() { return t(HUD_ARIA_I18N_KEYS.favourRepToCoins); },
  get civicLedgerRow() { return t(HUD_ARIA_I18N_KEYS.civicLedgerRow); },
};

// ── Default English strings (registered as the 'en' locale bundle) ────

/** Default English string templates. Registered as the `en` locale bundle. */
export const HUD_TOOLTIP_STRINGS = {
  coinsTitle: 'Income This Turn',
  coinsIncomeLabel: 'Base income',
  coinsPreMultiplierLabel: 'Before reputation',
  coinsPostMultiplierLabel: 'After reputation',
  coinsCalcNote: 'Sum of business incomes + synergy bonuses',
  repTitle: 'Reputation',
  repValueLabel: 'Reputation',
  repMultiplierLabel: 'Coin multiplier',
  repEffectLabel: 'Higher reputation multiplies coin income (capped)',
  scoreTitle: 'Score Estimate',
  scoreEstimateLabel: 'Estimated score',
  scoreBreakdownCoins: 'Coins',
  scoreBreakdownReputation: 'Reputation',
  scoreBreakdownChallenges: 'Challenges',
  scoreBreakdownTurnCost: 'Turn cost',
  scoreTurnCostLabel: 'Total turn cost',
  scoreRemainingToWin: 'more needed to win',
  scoreThresholdMet: 'Win threshold met!',
  scoreNextTierLabel: 'Next tier',
  scoreAllTiersUnlocked: 'All tiers unlocked',
  actionTitle: 'Actions This Week',
  actionRemainingLabel: 'Actions remaining',
  actionConsumesLabel: 'Costs 1 action: buy/place business, move to hand, hire staff, close business',
  actionFreeOpsLabel: 'No action: research market, sell, end turn. Discard costs reputation (its coin cost), not an action',
  actionBankedLabel: 'Banked actions',
  actionBankingExplain: "1 action per turn, with up to two turns' unused actions banked — every action you take spends 1 from the bank (down to 0), so banked actions are a finite reserve, not a permanent bonus",
  actionBankingGmNote: '+1 action per week from action-granting staff (staff actions are used first, never banked)',
  favourCoinsToRepTitle: 'Community Favour — Coins → Reputation',
  favourCoinsToRepRate: 'Spend {cost} coins to gain {gain} reputation.',
  favourRepToCoinsTitle: 'Community Favour — Reputation → Coins',
  favourRepToCoinsRate: 'Spend {cost} reputation to gain {gain} coins.',
  favourGate: 'Once per turn.',
  favourUsedThisTurn: 'Already used this turn.',
  favourInsufficient: 'Not enough {resource} (need {cost}).',
  marketRerollTitle: 'Market Re-roll',
  marketRerollFreeLabel: 'Free re-roll (Investor)',
  marketRerollPaidLabel: 'Research ({cost})',
  marketRerollFreeBody:
    "Investor ability: one coin-free, action-free re-roll per turn.\n75% of drawn cards are biased toward this business's synergy types ({types}).",
  marketRerollPaidBody: 'Pay {cost} coins to research the market and replace all visible cards.',
  marketRerollGate: 'Available only during Market phase.',
  marketRerollUsedBody: 'The Investor free re-roll has already been used this turn.',
  marketRerollNoInvestorBody: 'No employed Investor grants a free re-roll.',
  moveStaffTitle: 'Move Staff',
  moveStaffLabel: 'Move staff ({cost} action)',
  moveStaffBody: 'Relocating an employed staff member to another matching business costs {cost} action point.',
  moveStaffDestinations: 'Move to: {names}.',
  moveStaffNoDestination: 'No matching business has a free employment slot.',
  moveStaffNoStaff: 'No employed staff member can be moved.',
  moveStaffNoActions: 'No actions remaining this week — end your turn first.',
  assignStaffTitle: 'Assign to Business',
  assignStaffLabel: 'Assign to business (free)',
  assignStaffBody: 'Assigning an unassigned staff member to a matching business is free.',
  assignStaffDestinations: 'Assign to: {names}.',
  assignStaffNoDestination: 'No matching business has a free employment slot.',
  staffPileTitle: 'Management Company Staff',
  staffPileCount: '{count} on the company payroll',
  staffPileSalarySuffix: 'salary {salary}',
  staffPileTotal: 'Total salary: {total} per turn',
  // Company Roster overlay (MS-0MWC1T8K2000DWZA).
  companyRosterTitle: 'Company Roster',
  companyRosterFooter: '{count} management-company staff · total salary {total} per turn',
  companyRosterEmpty: 'No management-company staff employed.',
  // Explicit *unassigned business staff* group (MS-0MWEWIJGU005FWYI): hired
  // business staff who were never assigned are surfaced here, separate from
  // the management-company roster, with the assign affordance and a lay-off.
  companyRosterUnassignedTitle: 'Unassigned business staff',
  // Face-down Incident deck neutral summary (MS-0MX5AGL9L006YTPZ).
  incidentDeckTitle: 'Incident deck',
  incidentDeckRemaining: 'Remaining: {count} cards',
  incidentDeckRemainingOne: 'Remaining: {count} card',
  incidentDeckExplanation:
    'Incidents stay hidden until they resolve — nothing about them is shown here.',
  // Civic Ledger HUD panel (MS-0MWZ7C5KG003EKSD).
  civicLedgerRowTitle: 'Civic Ledger — {arc}',
  civicLedgerStageLabel: 'Stage: {stage}',
  civicLedgerWeeksRemaining: '{weeks} weeks left on the fuse',
  civicLedgerWeeksRemainingOne: '{weeks} week left on the fuse',
  civicLedgerFuseExpired: 'The fuse has run out — this arc\u2019s beat is due this week.',
  civicLedgerWarningExplain:
    'Warning: the fuse is still running. Leave it alone and the arc escalates to Crisis.',
  civicLedgerCrisisExplain:
    'Crisis: the deadline is in reach. Steer it with an intervention, or the fuse expires.',
  civicLedgerFuseExplain:
    'If the fuse expires, the week\u2019s incident becomes the arc\u2019s beat: you ride it out or pay for help, reputation suffers and the arc burns out, leaving a run scar.',
} as const;

/** ARIA label default English strings. Registered as the `en` locale bundle. */
export const HUD_ARIA_STRINGS = {
  coins: 'Coins status — hover for expected income breakdown',
  rep: 'Reputation status — hover for multiplier details',
  score: 'Score status — hover for next tier threshold',
  action: 'Actions remaining this week — buying/placing/hiring spends one',
  favourCoinsToRep: 'Community Favour: exchange coins for reputation (once per turn)',
  favourRepToCoins: 'Community Favour: exchange reputation for coins (once per turn)',
  civicLedgerRow:
    'Civic Ledger thread — hover for the arc stage, remaining fuse and what expiry does',
} as const;

// ── Register the English locale bundle ────────────────────────────────
// This is done at module-load time so the default strings are always available.
// The i18n keys (HUD_TOOLTIP_I18N_KEYS / HUD_ARIA_I18N_KEYS) are used as the
// lookup keys; HUD_TOOLTIP_STRINGS and HUD_ARIA_STRINGS supply the values.

const enBundle: Record<string, string> = {};
for (const [k, v] of Object.entries(HUD_TOOLTIP_STRINGS)) {
  enBundle[HUD_TOOLTIP_I18N_KEYS[k as keyof typeof HUD_TOOLTIP_STRINGS]] = v;
}
for (const [k, v] of Object.entries(HUD_ARIA_STRINGS)) {
  enBundle[HUD_ARIA_I18N_KEYS[k as keyof typeof HUD_ARIA_STRINGS]] = v;
}
registerLocale('en', enBundle);

// ── Tooltip Content Builders ─────────────────────────────────

/**
 * Builds the tooltip content string for the Coins HUD element.
 *
 * Single source preview of the CG-0MTINZ5GG007BH44 economy (Q1=c — see
 * MainStreetDifficulty header): sums cached currentIncome, then applies
 * the same reputationCoinMultiplier / applyReputationMultiplier as
 * MainStreetAdjacency.applyIncome so the tooltip's ×N and post-multiplier
 * total agree with the credited income when the multiplier is sampled
 * after income's own rep accrual. Q2 shows 3 decimals so lifts like
 * 1.0375 render as ×1.038, not the misleading ×1.0 of toFixed(1).
 */
export function buildCoinsTooltip(state: MainStreetState): string {
  const soldSlots = state.soldSlots ?? [];
  const grid = state.streetGrid;

  // Use cached currentIncome values (CG-0MRV84ZT60069PW6).
  let baseIncome = 0;
  for (let i = 0; i < grid.length; i++) {
    if (soldSlots[i]) continue;
    const card = grid[i];
    if (!card) continue;
    baseIncome += card.currentIncome ?? 0;
  }
  const multipliedIncome = applyReputationMultiplier(
    baseIncome,
    state.resourceBank.reputation,
    state.config,
  );
  const multiplier = reputationCoinMultiplier(state.resourceBank.reputation, state.config);
  // CG-0MTINZ5GG007BH44 (Q2): show 3 decimals so lifts like 1.0375 render as
  // ×1.038 instead of the misleading ×1.0 from toFixed(1).
  const multiplierStr = Number.isFinite(multiplier) ? multiplier.toFixed(3) : '1.000';

  const preMultiplierStr = Number.isFinite(baseIncome) ? String(Math.round(baseIncome)) : '0';
  const postMultiplierStr = Number.isFinite(multipliedIncome) ? String(Math.round(multipliedIncome)) : '0';

  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.coinsTitle),
    `${t(HUD_TOOLTIP_I18N_KEYS.coinsPreMultiplierLabel)}: ${preMultiplierStr}`,
    `${t(HUD_TOOLTIP_I18N_KEYS.coinsPostMultiplierLabel)}: ${postMultiplierStr} (×${multiplierStr})`,
    t(HUD_TOOLTIP_I18N_KEYS.coinsCalcNote),
  ];

  return lines.join('\n');
}

/**
 * Builds the full IncomeResult for external use (e.g. tests).
 *
 * Preview-only base totals (no difficulty/buff/multiplier deltas); the
 * credited path is applyIncome which samples the rep multiplier at Q1=c
 * per the MainStreetDifficulty header.
 */
export function getIncomeResult(state: MainStreetState): IncomeResult {
  const soldSlots = state.soldSlots ?? [];
  const grid = state.streetGrid;
  const breakdown: SlotIncome[] = [];
  let total = 0;

  for (let i = 0; i < grid.length; i++) {
    if (soldSlots[i]) continue;
    const card = grid[i];
    if (!card) continue;

    const slotTotal = card.currentIncome ?? 0;

    breakdown.push({
      slotIndex: i,
      businessName: card.name,
      baseIncome: slotTotal,
      synergyBonus: 0,
      total: slotTotal,
    });
    total += slotTotal;
  }

  return {
    total,
    breakdown,
    handSynergyTotal: 0,
    // Preview-only path: no multipliers/effects applied, so phase data is
    // base-only with zero rep/event/upcoming contributions.
    phaseBreakdown: {
      perSlotBreakdown: breakdown.map(b => ({
        slotIndex: b.slotIndex,
        businessName: b.businessName,
        baseIncome: b.total,
        synergyBonus: 0,
        repBonus: 0,
        eventDeltas: [],
        upcomingDeltas: [],
      })),
      handSynergyTotal: 0,
    },
  };
}

/**
 * Builds the tooltip content string for the Reputation HUD element.
 *
 * Reads the same reputationCoinMultiplier single source (Q1=c) and
 * Q2 3-decimal display as buildCoinsTooltip.
 */
export function buildReputationTooltip(state: MainStreetState): string {
  const rep = state.resourceBank.reputation;
  const multiplier = reputationCoinMultiplier(rep, state.config);
  // CG-0MTINZ5GG007BH44 (Q2): 3-decimal display.
  const multiplierStr = Number.isFinite(multiplier) ? multiplier.toFixed(3) : '1.000';

  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.repTitle),
    `${t(HUD_TOOLTIP_I18N_KEYS.repValueLabel)}: ${rep}`,
    `${t(HUD_TOOLTIP_I18N_KEYS.repMultiplierLabel)}: ×${multiplierStr}`,
    t(HUD_TOOLTIP_I18N_KEYS.repEffectLabel),
  ];

  return lines.join('\n');
}

/**
 * Builds the HUD `Score: x / y` line.
 *
 * The denominator is the effective win threshold: the base difficulty
 * threshold divided by the number of seats and rounded to the nearest 50 in
 * competitive play, or the base value unchanged in single-player
 * (MS-0MUZK652V001L71C). Keeping this in the Phaser-free tooltip module lets
 * the HUD string be unit-tested without booting a scene.
 *
 * @param state  Current game state (read-only).
 * @param score  Optional pre-computed score estimate for the numerator.
 * @returns The HUD score line, e.g. `Score: 1200/3350`.
 */
export function buildHudScoreLine(state: MainStreetState, score: number = computeScore(state)): string {
  return `Score: ${Math.round(score)}/${effectiveWinThreshold(state)}`;
}

/**
 * Builds the tooltip content string for the Score HUD element.
 *
 * Shows:
 * - Current final-score estimate in "x / y" format (where y is the win threshold)
 * - Score breakdown by source (coins, reputation multiplier, challenge bonus)
 * - How close the player is to the win threshold
 * - Next locked tier name and reputation threshold (or "All tiers unlocked")
 */
export function buildScoreTooltip(
  state: MainStreetState,
  campaign: MainStreetCampaignProgress | null,
): string {
  const score = computeScore(state);
  // Competitive play races toward the effective (per-seat) win threshold
  // (`base / playerCount`, rounded to the nearest 50) so the tooltip target
  // always matches the value the engine awards the win at
  // (MS-0MUZK652V001L71C). Single-player resolves to the unchanged base value.
  const threshold = effectiveWinThreshold(state);

  // Score breakdown components
  const coins = state.resourceBank.coins;
  const rep = state.resourceBank.reputation;
  const repContribution = rep;
  // Challenge contribution is per-seat in competitive mode: the human is
  // shown only the challenges they personally completed, never an AI seat's
  // (MS-0MUWNTJIK009O6BZ, Q3 = A). Single-player stays run-global.
  const challengeContribution =
    countChallengesCreditedToHumanSeat(state) * state.config.challengeBonusPoints;
  const remaining = threshold - score;

  // Compute total ongoing turn cost from all placed cards.
  // Street grid holds BusinessCard | CommunitySpaceCard, both of which have
  // ongoingCost. Staff ongoing costs are tracked separately in state.staffCards.
  const soldSlots = state.soldSlots ?? [];
  let totalTurnCost = 0;
  for (let i = 0; i < state.streetGrid.length; i++) {
    if (soldSlots[i]) continue;
    const card = state.streetGrid[i];
    if (!card) continue;
    totalTurnCost += card.ongoingCost ?? 0;
  }
  // Add ongoing costs from hired staff cards (not on the street grid).
  for (const staff of state.staffCards ?? []) {
    totalTurnCost += staff.ongoingCost ?? 0;
  }

  // Determine next locked tier
  const unlockedTiers = campaign?.unlockedTiers ?? ['tier-1'];
  const nextTier = findNextLockedTier(unlockedTiers);

  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.scoreTitle),
    `${t(HUD_TOOLTIP_I18N_KEYS.scoreEstimateLabel)}: ${Math.round(score)}/${threshold}`,
    '',
    `${t(HUD_TOOLTIP_I18N_KEYS.scoreBreakdownCoins)}: ${Math.round(coins)}`,
    `${t(HUD_TOOLTIP_I18N_KEYS.scoreBreakdownReputation)}: ${repContribution}`,
    `${t(HUD_TOOLTIP_I18N_KEYS.scoreBreakdownChallenges)}: ${challengeContribution}`,
    '',
    `${t(HUD_TOOLTIP_I18N_KEYS.scoreTurnCostLabel)}: -${totalTurnCost}/turn`,
  ];

  if (remaining > 0) {
    lines.push(
      '',
      `${Math.round(remaining)} ${t(HUD_TOOLTIP_I18N_KEYS.scoreRemainingToWin)}`,
    );
  } else {
    lines.push(
      '',
      t(HUD_TOOLTIP_I18N_KEYS.scoreThresholdMet),
    );
  }

  if (nextTier) {
    lines.push(
      '',
      `${t(HUD_TOOLTIP_I18N_KEYS.scoreNextTierLabel)}: ${nextTier.name} (requires Rep ≥ ${nextTier.reputationThreshold})`,
    );
  } else {
    lines.push(
      '',
      t(HUD_TOOLTIP_I18N_KEYS.scoreAllTiersUnlocked),
    );
  }

  return lines.join('\n');
}

/**
 * Builds the tooltip content string for the Actions HUD element.
 *
 * Explains the daily action budget: what spends an action, what is free,
 * and the banking mechanic (unused base actions carry over, capped at 2).
 * When action-granting staff are employed (`actionsPerTurn`, e.g. the
 * Manager, Director, Executive or General Manager), appends the staff action note
 * (staff actions are consumed first and never bank). (CG-0MT3IOPZB005LNAR)
 */
export function buildActionTooltip(state: MainStreetState): string {
  const remaining = state.actionsRemaining;
  const banked = state.bankedActions ?? 0;
  const staffActionBonus = (state.staffCards ?? []).reduce((sum, card) => sum + (card.actionsPerTurn ?? 0), 0);
  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.actionTitle),
    `${t(HUD_TOOLTIP_I18N_KEYS.actionRemainingLabel)}: ${remaining}`,
    `${t(HUD_TOOLTIP_I18N_KEYS.actionBankedLabel)}: ${banked}`,
    '',
    t(HUD_TOOLTIP_I18N_KEYS.actionConsumesLabel),
    t(HUD_TOOLTIP_I18N_KEYS.actionFreeOpsLabel),
    '',
    t(HUD_TOOLTIP_I18N_KEYS.actionBankingExplain),
  ];
  if (staffActionBonus > 0) {
    lines.push(t(HUD_TOOLTIP_I18N_KEYS.actionBankingGmNote));
  }
  return lines.join('\n');
}

/**
 * Builds the Community Favour tooltip for a direction (CG-0MUFAITED0088AGN).
 *
 * Shows the exact exchange rate (from `state.config`) and the once-per-turn
 * limit, plus the current gate/affordability status. All copy is i18n-sourced.
 */
export function buildFavourTooltip(
  state: MainStreetState,
  direction: 'coins-to-rep' | 'rep-to-coins',
): string {
  const isCoinsToRep = direction === 'coins-to-rep';
  const cost = isCoinsToRep
    ? state.config.favourCoinsToRepCost
    : state.config.favourRepToCoinsRepCost;
  const gain = isCoinsToRep ? 1 : state.config.favourRepToCoinsCoinGain;
  const resourceName = isCoinsToRep ? 'coins' : 'reputation';
  const resource = isCoinsToRep ? state.resourceBank.coins : state.resourceBank.reputation;

  const lines = [
    t(isCoinsToRep ? HUD_TOOLTIP_I18N_KEYS.favourCoinsToRepTitle : HUD_TOOLTIP_I18N_KEYS.favourRepToCoinsTitle),
    t(isCoinsToRep ? HUD_TOOLTIP_I18N_KEYS.favourCoinsToRepRate : HUD_TOOLTIP_I18N_KEYS.favourRepToCoinsRate, {
      cost,
      gain,
    }),
    t(HUD_TOOLTIP_I18N_KEYS.favourGate),
  ];

  if (state.favourUsedThisTurn) {
    lines.push(t(HUD_TOOLTIP_I18N_KEYS.favourUsedThisTurn));
  } else if (resource < cost) {
    lines.push(t(HUD_TOOLTIP_I18N_KEYS.favourInsufficient, { resource: resourceName, cost }));
  }

  return lines.join('\n');
}

/** Tooltip for the coins→reputation Community Favour button. */
export function buildCoinsToRepTooltip(state: MainStreetState): string {
  return buildFavourTooltip(state, 'coins-to-rep');
}

/** Tooltip for the reputation→coins Community Favour button. */
export function buildRepToCoinsTooltip(state: MainStreetState): string {
  return buildFavourTooltip(state, 'rep-to-coins');
}

// ── Market re-roll control (MS-0MUOSULQ700186PP) ─────────────

/**
 * Resolved label/tooltip/state for the market re-roll button.
 *
 * The button is the single affordance for both the Investor's free re-roll
 * and the paid Research action: when the free re-roll is available it reads
 * `Free re-roll (Investor)`, otherwise it reads `Research ({escalated cost})`
 * (wording matches the MS-0MTIS895Y008XGQ1 rename).
 */
export interface MarketRerollControlSpec {
  /** Button label — free-state or escalated paid cost. */
  readonly label: string;
  /** Full hover tooltip text (availability + 75% relevance bias / paid cost). */
  readonly tooltip: string;
  /** True when the Investor's free re-roll may be used right now. */
  readonly freeRerollAvailable: boolean;
  /** Current escalated paid Research cost (0 when the free re-roll is used). */
  readonly paidCost: number;
  /** True when either re-roll path is currently possible. */
  readonly enabled: boolean;
}

/**
 * Builds the market re-roll button spec (MS-0MUOSULQ700186PP AC1).
 *
 * Surfaces whether the Investor's free re-roll is still available this turn
 * and the relevance bias (default 75%) when it is. When it is not available
 * the label/tooltip fall back to the escalated paid Research cost so the
 * player always sees the coin price they will actually pay.
 */
export function buildMarketRerollControl(state: MainStreetState): MarketRerollControlSpec {
  const investor = getEmployedInvestorReroll(state);
  const freeRerollAvailable = canUseFreeMarketReroll(state).legal;
  const paidCost = refreshMarketCost(state);
  const paidAvailable = canRefreshMarket(state).legal;

  if (freeRerollAvailable && investor) {
    const biasPct = Math.round(investor.bias * 100);
    const types = investor.synergyTypes.length > 0 ? investor.synergyTypes.join('/') : 'none';
    const tooltip = [
      t(HUD_TOOLTIP_I18N_KEYS.marketRerollTitle),
      t(HUD_TOOLTIP_I18N_KEYS.marketRerollFreeBody, { bias: biasPct, types }),
      t(HUD_TOOLTIP_I18N_KEYS.marketRerollGate),
    ].join('\n');
    return {
      label: t(HUD_TOOLTIP_I18N_KEYS.marketRerollFreeLabel),
      tooltip,
      freeRerollAvailable: true,
      paidCost,
      enabled: true,
    };
  }

  const status = state.investorFreeRerollUsedThisTurn
    ? t(HUD_TOOLTIP_I18N_KEYS.marketRerollUsedBody)
    : investor
      ? ''
      : t(HUD_TOOLTIP_I18N_KEYS.marketRerollNoInvestorBody);
  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.marketRerollTitle),
    t(HUD_TOOLTIP_I18N_KEYS.marketRerollPaidBody, { cost: paidCost }),
    t(HUD_TOOLTIP_I18N_KEYS.marketRerollGate),
  ];
  if (status) lines.push(status);

  return {
    label: t(HUD_TOOLTIP_I18N_KEYS.marketRerollPaidLabel, { cost: paidCost }),
    tooltip: lines.join('\n'),
    freeRerollAvailable: false,
    paidCost,
    enabled: paidAvailable,
  };
}

// ── Move-staff affordance (MS-0MUOSULQ700186PP) ──────────────

/**
 * Resolved label/tooltip/state for the move-staff affordance.
 *
 * The 1-action-point cost is always surfaced (label + tooltip); `enabled`
 * additionally requires a targeted employed member, at least one legal
 * destination, and a remaining action.
 */
export interface MoveStaffAffordance {
  /** Button label, e.g. `Move staff (1 action)` or `Assign to business (free)`. */
  readonly label: string;
  /** Full hover tooltip text (cost + legal destinations). */
  readonly tooltip: string;
  /** Action points charged (always 1 for a relocation; 0 for a free initial assignment). */
  readonly actionCost: number;
  /** True when the targeted member can be moved/assigned right now. */
  readonly enabled: boolean;
  /** The targeted staff member id, or null when none can move/be assigned. */
  readonly staffId: string | null;
  /** Legal destination street-grid slots for the targeted member. */
  readonly destinationSlots: readonly number[];
}

/**
 * Builds the staff move/assign affordance spec (MS-0MUOSULQ700186PP AC2,
 * MS-0MWEWIFNT001PUY0).
 *
 * Two flows share this one derivation:
 * - **Relocation** of an employed member costs exactly 1 action point for
 *   every staff member; this helper exposes that cost alongside the legal
 *   destination businesses so the Manage-Card UI can present the affordance
 *   without re-deriving the rule.
 * - **Assignment** of an unassigned business-staff member (hired, never
 *   placed) is the *Assign to business* action: free, validated through the
 *   shared `canPlaceStaffOnBusiness` predicate (card-type match, free
 *   employment slot, competitive ownership gate).
 *
 * When `staffId` is omitted the first movable/assignable member is targeted
 * (the Manage-Card dialog passes the member the player chose).
 *
 * Destinations for an employed member come from `canMoveStaffOnBusiness`,
 * which inherits the shared competitive ownership gate, so an opponent-owned
 * business is never offered as a relocation destination — no extra UI logic
 * is required (MS-0MWBCWLZY001EA3W). An unassigned member's destinations
 * come from `canPlaceStaffOnBusiness` (same shared ownership gate).
 *
 * @param state   Current game state (read-only).
 * @param staffId Optional member to target; defaults to the first
 *                movable/assignable member.
 */
export function buildMoveStaffAffordance(
  state: MainStreetState,
  staffId?: string | null,
): MoveStaffAffordance {
  const actionCost = 1;
  const employed = (state.staffCards ?? []).filter(
    m => m.employedAtSlot !== undefined && m.employedAtSlot !== null,
  );
  // *Assign to business* (MS-0MWEWIFNT001PUY0): a hired business-staff member
  // that has never been placed is a valid assign target, classified by card
  // type (`staffCardScope`) — never as management-company staff.
  const unassignedBusiness = (state.staffCards ?? []).filter(
    m =>
      (m.employedAtSlot === undefined || m.employedAtSlot === null) &&
      staffCardScope(m) === 'business',
  );
  const pool = [...employed, ...unassignedBusiness];
  const targetId = staffId ?? (pool.length > 0 ? pool[0].id : null);
  const target = targetId ? pool.find(m => m.id === targetId) ?? null : null;
  // A member with no employment is being *assigned* (free initial placement);
  // an employed member is being relocated (1 action).
  const isAssignment = !!target && target.employedAtSlot == null;
  const effectiveCost = isAssignment ? 0 : actionCost;

  const destinationSlots: number[] = [];
  if (target) {
    for (let slot = 0; slot < state.streetGrid.length; slot++) {
      if (!state.streetGrid[slot]) continue;
      if ((state.soldSlots ?? [])[slot]) continue;
      const legality = isAssignment
        ? canPlaceStaffOnBusiness(state, target.id, slot)
        : canMoveStaffOnBusiness(state, target.id, slot);
      if (legality.legal) destinationSlots.push(slot);
    }
  }

  const noActions = state.actionsRemaining <= 0;
  const lines = [
    t(
      isAssignment
        ? HUD_TOOLTIP_I18N_KEYS.assignStaffTitle
        : HUD_TOOLTIP_I18N_KEYS.moveStaffTitle,
    ),
    t(
      isAssignment
        ? HUD_TOOLTIP_I18N_KEYS.assignStaffBody
        : HUD_TOOLTIP_I18N_KEYS.moveStaffBody,
      isAssignment ? undefined : { cost: actionCost },
    ),
  ];
  if (target) {
    const names = destinationSlots
      .map(slot => (state.streetGrid[slot] as { name?: string } | null)?.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
    lines.push(
      names.length > 0
        ? t(
            isAssignment
              ? HUD_TOOLTIP_I18N_KEYS.assignStaffDestinations
              : HUD_TOOLTIP_I18N_KEYS.moveStaffDestinations,
            { names: names.join(', ') },
          )
        : t(
            isAssignment
              ? HUD_TOOLTIP_I18N_KEYS.assignStaffNoDestination
              : HUD_TOOLTIP_I18N_KEYS.moveStaffNoDestination,
          ),
    );
  } else {
    lines.push(t(HUD_TOOLTIP_I18N_KEYS.moveStaffNoStaff));
  }
  // A free initial assignment doesn't need an action point.
  if (!isAssignment && noActions) lines.push(t(HUD_TOOLTIP_I18N_KEYS.moveStaffNoActions));

  return {
    label: t(
      isAssignment
        ? HUD_TOOLTIP_I18N_KEYS.assignStaffLabel
        : HUD_TOOLTIP_I18N_KEYS.moveStaffLabel,
      isAssignment ? undefined : { cost: actionCost },
    ),
    tooltip: lines.join('\n'),
    actionCost: effectiveCost,
    enabled:
      !!target &&
      destinationSlots.length > 0 &&
      (isAssignment || !noActions),
    staffId: target?.id ?? null,
    destinationSlots,
  };
}

/**
 * Builds the hover tooltip for one market-row slot.
 *
 * This is the single composition source shared by the market-row hover and the
 * right-click context menu (MS-0MX54S4JV005J92H AC1), so the menu's detail
 * lines can never drift from the tooltip. It mirrors the renderer's dimming
 * rule (CG-0MSTOF1N5005PK2R): a card that consumes a daily action is dimmed
 * once the budget is spent, and a dimmed **upgrade** additionally states why it
 * is unavailable (CG-0MT3IYSRL001VVUP). That blocking line is part of the
 * hover, so the menu must repeat it verbatim — previously it was added only by
 * the renderer, leaving one reachable state where menu and hover disagreed.
 *
 * Returns null for an empty slot (nothing to describe).
 *
 * @param state     Current game state (read-only).
 * @param slotIndex Market-row slot to describe.
 */
export function buildMarketCardTooltipInfo(
  state: MainStreetState,
  slotIndex: number,
): string | null {
  const card = state.market?.cards?.[slotIndex];
  if (!card) return null;

  const isIncidentEvent = card.family === 'event'
    && (card as EventCard).trigger === 'Incident';
  // Mirrors `MainStreetRendererMarket.drawMarketCard`: every family except an
  // Incident event consumes a daily action, so the whole row dims when the
  // budget is spent (an Incident event is never purchasable and stays as-is).
  const consumesAction = card.family === 'business'
    || card.family === 'community-space'
    || card.family === 'staff'
    || card.family === 'upgrade'
    || card.family === 'event';
  const noActions = (state.actionsRemaining ?? 0) <= 0;
  const dimmed = consumesAction && noActions && !isIncidentEvent;

  return buildCardTooltipInfo(card, state.config, {
    includeEventDetail: true,
    // Only the upgrade family composes the reason line (CG-0MT3IYSRL001VVUP);
    // every other dimmed family shows its untouched details, exactly as the
    // hover does.
    noActionsRemaining: dimmed && card.family === 'upgrade',
  }, { state });
}

/**
 * Builds the hover tooltip for one placed street slot.
 *
 * This is the single composition source shared by the street hover and the
 * right-click context menu (MS-0MX5AGHG7002E19K), so the menu's detail lines
 * can never drift from the tooltip. It is the former inline composition in
 * `MainStreetRendererStreet.drawBusinessSlot()`, moved here byte-for-byte:
 *
 * - a sold card keeps the sold-card tooltip (synergy still flows);
 * - otherwise the label, effective income, duplicate-saturation penalty,
 *   effective reputation, synergy rate, level, manage line and employed-staff
 *   summary are composed exactly as before.
 *
 * Returns null for an empty slot (nothing to describe).
 *
 * @param state     Current game state (read-only).
 * @param slotIndex Street-grid slot to describe.
 */
export function buildStreetBusinessTooltipInfo(
  state: MainStreetState,
  slotIndex: number,
): string | null {
  const biz = state.streetGrid[slotIndex];
  if (!biz) return null;

  // A sold card keeps its own tooltip: it produces no income itself but is
  // still a synergy anchor for adjacent businesses.
  if ((state.soldSlots ?? [])[slotIndex] === true) {
    return formatSoldCardTooltip(biz);
  }

  const isCommunitySpace = (biz as { family?: string }).family === 'community-space';
  const label = isCommunitySpace ? 'Community Space' : 'Business';
  // Effective (engine-credited) income/reputation for THIS slot, with the
  // base + modifier breakdown, so the hover can never contradict the card
  // face or the credited amount (MS-0MW6H9A47001B1QT).
  const effectiveValues = computeEffectiveCardValues(state, biz, slotIndex);
  const incomeLine = formatEffectiveIncomeLine(effectiveValues.income);
  const repInfo = effectiveValues.reputation.total !== 0
    ? `\n${formatEffectiveReputationLine(effectiveValues.reputation)}`
    : '';
  const synergyRate = formatSynergyRate(biz, state.config);
  const synergyInfo = synergyRate !== null
    ? `\nSynergy bonus: ${synergyRate} of base income per adjacent matching business`
    : '';
  // Duplicate-business (market-saturation) penalty (MS-0MW0UH143003PQAG):
  // when the same base type stands more than once on this street, the card
  // earns a reduced share — show the share and the counting rule so the
  // reduced income never reads as a bug. Null (no line) on a lone card.
  const gridDims = state.streetGridCols && state.streetGridRows
    ? { cols: state.streetGridCols, rows: state.streetGridRows }
    : undefined;
  const duplicateLine = formatDuplicatePenaltyLine(
    duplicateIncomeFactor(state.streetGrid, slotIndex, state.soldSlots ?? [], gridDims),
  );
  const duplicateInfo = duplicateLine !== null ? `\n${duplicateLine}` : '';
  // Employed-staff enumeration appended to the business's own info
  // (CG-0MU3BTTCH001E7ZD AC2/AC3); null when none employed (AC5).
  const staffSummary = formatEmployedStaffSummary(
    (biz as { employedStaff?: StaffCard[] }).employedStaff ?? [],
    { freeRerollUsedThisTurn: state.investorFreeRerollUsedThisTurn },
  ) ?? '';

  return `${label}: ${biz.name}\n${incomeLine}${duplicateInfo}${repInfo}\nSynergy: ${biz.synergyTypes.join('/')}${synergyInfo}\nLevel: ${biz.level}\nClick to manage: sell (free) or close (1 action)${staffSummary}`;
}

/**
 * Builds the Staff Pile tooltip: the management company's own staff, one
 * line per member (name, served business types, effect, salary) plus the
 * member count and the team's total weekly salary.
 *
 * Membership comes from the **card-type rule** (`selectManagementCompanyStaff`
 * → `staffCardScope`): a hired-but-unassigned business-staff member (business
 * template, no `employedAtSlot`) is never counted or listed here — business
 * staff surface on their business slots, and unassigned business staff on the
 * Company Roster's explicit group (MS-0MWEWIJGU005FWYI). Per-member lines
 * reuse `formatStaffMemberLine`, the formatter the business-slot tooltip
 * uses, so both surfaces describe a member identically.
 *
 * Salary is the card's `ongoingCost` (per turn). Management-company salary is
 * never discounted — `getSalaryScopeSkills` is empty for these members — so
 * the shown figure is exactly what the weekly salary charge is.
 *
 * @param state Current game state (read-only).
 * @returns The tooltip body, or null when the company employs no
 *          management-company staff (caller hides the tooltip).
 */
export function buildStaffPileTooltip(state: MainStreetState): string | null {
  const members = selectManagementCompanyStaff(state.staffCards ?? []);
  if (members.length === 0) return null;

  const salaries = members.map(member => Math.max(0, Math.round(member.ongoingCost ?? 0)));
  const totalSalary = salaries.reduce((sum, salary) => sum + salary, 0);

  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.staffPileTitle),
    t(HUD_TOOLTIP_I18N_KEYS.staffPileCount, { count: members.length }),
    ...members.map((member, index) =>
      `${formatStaffMemberLine(member)} — ${t(HUD_TOOLTIP_I18N_KEYS.staffPileSalarySuffix, { salary: salaries[index] })}`,
    ),
    t(HUD_TOOLTIP_I18N_KEYS.staffPileTotal, { total: totalSalary }),
  ];

  return lines.join('\n');
}

/**
 * Builds the face-down Incident deck's **neutral** summary lines
 * (MS-0MX5AGL9L006YTPZ): a title, the remaining-card count and a generic
 * "revealed only when they resolve" explanation.
 *
 * Deliberately reads **only** `state.incidentDeck.length` — never a card's
 * name, effect/description, trigger or a per-type count. Incident content is
 * hidden until it resolves (or a staff peek reveals it), so the menu must be
 * structurally incapable of leaking it: the count-only signature is the
 * guarantee, and a unit test pins several deck sizes (0, 1 and many) plus a
 * "no card string appears" guard as a regression test against a future
 * "helpful" reveal.
 *
 * @param state Current game state (read-only).
 * @returns The menu's detail lines, in reading order.
 */
export function buildIncidentDeckSummaryLines(state: MainStreetState): string[] {
  const remaining = Math.max(0, state.incidentDeck?.length ?? 0);
  return [
    t(HUD_TOOLTIP_I18N_KEYS.incidentDeckTitle),
    t(
      remaining === 1
        ? HUD_TOOLTIP_I18N_KEYS.incidentDeckRemainingOne
        : HUD_TOOLTIP_I18N_KEYS.incidentDeckRemaining,
      { count: remaining },
    ),
    t(HUD_TOOLTIP_I18N_KEYS.incidentDeckExplanation),
  ];
}

/**
 * Builds the **per-member** Staff Pile tooltip (MS-0MX5AGKLE0087H5E): one
 * member's card details, exactly the lines their context menu paints, so
 * hovering a member face describes that member rather than the whole payroll.
 *
 * Resolved from live state by staff id, so a repaint that rebuilds the fan can
 * never describe a different member than the face under the cursor. The
 * aggregate summary stays reachable through {@link buildStaffPileTooltip} on
 * the pile's count badge and the band around the fan (recorded decision on
 * MS-0MX5AGKLE0087H5E), so no existing information is lost.
 *
 * Salary is the member's `ongoingCost` per turn, the same figure the aggregate
 * summary lists for them (management-company salary is never discounted).
 *
 * @param state   Current game state (read-only).
 * @param staffId The live staff id the pressed face carries.
 * @returns The member's tooltip body, or null when the id no longer resolves.
 */
export function buildStaffPileMemberTooltipInfo(
  state: MainStreetState,
  staffId: string,
): string | null {
  const member = (state.staffCards ?? []).find(card => card.id === staffId);
  if (!member) return null;
  const salary = Math.max(0, Math.round(member.ongoingCost ?? 0));
  return `${formatStaffMemberLine(member)} — ${t(HUD_TOOLTIP_I18N_KEYS.staffPileSalarySuffix, { salary })}`;
}

// ── Helpers ───────────────────────────────────────────────────

/**
 * Tooltip body for one Civic Ledger row (`MS-0MWZ7C5KG003EKSD`).
 *
 * Explains the stage the arc is in and what the fuse expiring does, so the row
 * is legible without the player having to learn the beat rule first. Pure and
 * `state`-free: the row already carries everything the copy needs.
 *
 * @param row A row from `buildCivicLedgerRows`.
 */
export function buildCivicLedgerTooltip(row: CivicLedgerRow): string {
  const lines = [
    t(HUD_TOOLTIP_I18N_KEYS.civicLedgerRowTitle, { arc: row.arcTitle }),
    t(HUD_TOOLTIP_I18N_KEYS.civicLedgerStageLabel, { stage: row.stageLabel }),
  ];
  if (row.weeksRemaining > 0) {
    lines.push(
      t(
        row.weeksRemaining === 1
          ? HUD_TOOLTIP_I18N_KEYS.civicLedgerWeeksRemainingOne
          : HUD_TOOLTIP_I18N_KEYS.civicLedgerWeeksRemaining,
        { weeks: row.weeksRemaining },
      ),
    );
  } else {
    lines.push(t(HUD_TOOLTIP_I18N_KEYS.civicLedgerFuseExpired));
  }
  lines.push(
    t(
      row.stage === STORYLINE_STAGE_CRISIS
        ? HUD_TOOLTIP_I18N_KEYS.civicLedgerCrisisExplain
        : HUD_TOOLTIP_I18N_KEYS.civicLedgerWarningExplain,
    ),
  );
  lines.push(t(HUD_TOOLTIP_I18N_KEYS.civicLedgerFuseExplain));
  return lines.join('\n');
}

/**
 * Finds the next tier that is NOT yet unlocked.
 * Returns the tier definition, or undefined if all tiers are unlocked.
 */
export function findNextLockedTier(
  unlockedTiers: string[],
): { id: string; name: string; reputationThreshold: number } | undefined {
  const unlockedSet = new Set(unlockedTiers);
  for (const tier of ORDERED_TIER_DEFINITIONS) {
    if (!unlockedSet.has(tier.id)) {
      return {
        id: tier.id,
        name: tier.name,
        reputationThreshold: tier.reputationThreshold,
      };
    }
  }
  return undefined;
}