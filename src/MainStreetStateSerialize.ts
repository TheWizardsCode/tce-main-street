/**
 * Main Street: State Serialization
 *
 * Serializes `MainStreetState` to a version-stable plain object and
 * reconstructs it (with backward-compatible migration) on load.
 *
 * Import graph: depends on `MainStreetStateTypes` and `MainStreetStateSetup`
 * (for `ALLOWED_START_WEEKS`) plus card runtime helpers. Nothing imports this
 * module from within the State split, so the graph stays acyclic.
 *
 * @module
 */

import { createSeededRng } from '@core-engine';
import { createEconomyLedger } from '@rule-engine/EconomyLedger';
import {
  type EventCard,
  type StaffCard,
  type SynergyType,
  CSV_CHECKSUM,
  getActiveCsvData,
  getActiveCsvChecksum,
  getEventTemplates,
  GRID_SIZE,
  MARKET_TOTAL_SLOTS,
  loadTemplatesFromCsv,
  resetTemplatesToDefault,
  createIncidentBalanceState,
  createIncidentBalanceFromQueue,
} from './MainStreetCards';
import {
  getActiveMainStreetPacks,
  setActiveMainStreetPacks,
} from './MainStreetCardPacks';
import { CHALLENGE_TEMPLATES } from './MainStreetChallenges';
import { attachMainStreetAchievements } from './MainStreetAchievements';
import type { StreetCameraState } from './MainStreetMapView';
import type { DifficultyName } from './MainStreetDifficulty';
import type {
  MainStreetState,
  MainStreetSerializedState,
  PlayerRecord,
  OwnerTaggedSlot,
  StorylineThread,
  RunPayoffRecord,
  RunPayoffShape,
  TurnStatSnapshot,
} from './MainStreetStateTypes';
import type { TurnOneOffAttribution } from './MainStreetEngineTypes';
import type { StorylineOption } from './MainStreetCardsTypes';
import { restoreActiveLoans, restorePendingLoanOffer } from './MainStreetLoans';
import {
  createStorylinePoolStream,
  selectStorylinePool,
} from './MainStreetStorylineThreads';
import { getSlotOwnerId } from './MainStreetAdjacencyOwner';
import { addLog } from './MainStreetStateLog';
import { ALLOWED_START_WEEKS, BASE_HAND_CAPACITY, deriveSeatColours } from './MainStreetStateSetup';

/**
 * Seat that owns every staff member in competitive play.
 *
 * Staff are player-only in competitive mode (the AI plays staff-free,
 * MS-0MT5X3N79002S038), so every member in the single `staffCards` list —
 * salaries are charged from it — belongs to the human player's seat, index 0.
 * A legacy invalid save may record such a member employed at *another* seat's
 * business; that member is still the player's, which is why the load-time
 * repair releases rather than deletes it (A3 of MS-0MWBB146L005SU31).
 */
const STAFF_OWNING_SEAT_ID = 0;

/**
 * Serializes Main Street runtime state into a JSON-safe checkpoint shape.
 */
export function serializeMainStreetState(state: MainStreetState): MainStreetSerializedState {
  return {
    config: structuredClone(state.config),
    turn: state.turn,
    week: state.week,
    year: state.year,
    phase: state.phase,
    streetGrid: structuredClone(state.streetGrid),
    streetGridCols: state.streetGridCols,
    streetGridRows: state.streetGridRows,
    streetCamera: { ...state.streetCamera },
    market: structuredClone(state.market),
    resourceBank: structuredClone(state.resourceBank),
    weekStartCoins: state.weekStartCoins,
    weekStartRep: state.weekStartRep,
    weekStartScore: state.weekStartScore,
    turnStatsHistory: structuredClone(state.turnStatsHistory ?? []),
    decks: structuredClone(state.decks),
    discards: structuredClone(state.discards),
    challengesCompleted: [...state.challengesCompleted],
    activeChallenges: state.activeChallenges.map((ac) => ({
      challengeId: ac.challenge.id,
      completed: ac.completed,
      // Persist per-seat attribution (MS-0MUWNTJIK009O6BZ). Incomplete
      // challenges carry `undefined`; normalise to `null` so the field is
      // always present in the serialized shape.
      completedBySeatId: ac.completedBySeatId ?? null,
    })),
    incidentDeck: structuredClone(state.incidentDeck),
    // Persisted arc selection: save/load, replay and the ledger must read the
    // same set (MS-0MWZ7C3I7005JYQO AC4).
    storylinePool: [...state.storylinePool],
    // Live thread records (MS-0MWZ7C4HQ001STL4): plain data, persisted per
    // record so save/load, replay and the ledger read the same lifecycle.
    storylineThreads: (state.storylineThreads ?? []).map((thread) => ({ ...thread })),
    // Run-scoped perks/debuffs (MS-0MWZ7C7WH00578YD): plain data, persisted so
    // income/reputation modifiers and their visibility survive save/load. The
    // field is omitted while no payoff exists, so a pre-payoff save keeps its
    // exact byte shape (the seed-parity setup digest is a byte-identical gate).
    ...((state.runPayoffs ?? []).length > 0
      ? {
          runPayoffs: (state.runPayoffs ?? []).map((record) => ({
            ...record,
            shape: { ...record.shape },
          })),
        }
      : {}),
    incidentBalance: structuredClone(state.incidentBalance),
    gameResult: state.gameResult,
    endReason: state.endReason,
    finalScore: state.finalScore,
    seed: state.seed,
    numericSeed: state.numericSeed,
    rngCalls: state.rngCalls,
    activityLog: structuredClone(state.activityLog),
    activeEffects: structuredClone(state.activeEffects),
    hand: structuredClone(state.hand),
    maxHandSize: state.maxHandSize,
    discardPile: structuredClone(state.discardPile),
    staffCards: structuredClone(state.staffCards),
    soldSlots: resizeSoldSlots(state.soldSlots, state.streetGrid.length),
    csvChecksum: getActiveCsvChecksum(),
    csvData: getActiveCsvData(),
    activePacks: getActiveMainStreetPacks(),
    actionsRemaining: state.actionsRemaining,
    bankedActions: state.bankedActions,
    peekUsedThisTurn: state.peekUsedThisTurn,
    revealedPeekedCard: state.revealedPeekedCard ?? null,
    favourUsedThisTurn: state.favourUsedThisTurn,
    justMovedEventCardId: state.justMovedEventCardId ?? null,
    justMovedUpgradeCardId: state.justMovedUpgradeCardId ?? null,
    businessPlacedThisTurn: state.businessPlacedThisTurn ?? false,
    placedSynergiesThisTurn: state.placedSynergiesThisTurn ? structuredClone(state.placedSynergiesThisTurn) : null,
    marketRefreshesThisTurn: state.marketRefreshesThisTurn ?? 0,
    investorFreeRerollUsedThisTurn: state.investorFreeRerollUsedThisTurn ?? false,
    players: state.players ? structuredClone(state.players) : undefined,
    ownerTaggedGrid: state.ownerTaggedGrid ? structuredClone(state.ownerTaggedGrid) : undefined,
    playerCount: state.playerCount,
    activePlayerId: state.activePlayerId ?? null,
    competitiveWinnerId: state.competitiveWinnerId ?? null,
    pendingApplicant: state.pendingApplicant
      ? { card: structuredClone(state.pendingApplicant.card), targetSlotIndex: state.pendingApplicant.targetSlotIndex }
      : null,
    pendingEventChoice: state.pendingEventChoice
      ? {
          event: structuredClone(state.pendingEventChoice.event),
          chosenOption: state.pendingEventChoice.chosenOption,
          resolved: state.pendingEventChoice.resolved,
          // Data-only projection of the frozen option list (F3 AC4): labels,
          // candidate sets and effect policies round-trip verbatim so a
          // loaded save presents the exact list the player saw. Runtime
          // callbacks (condition / successorResolver) are not serialisable
          // and are dropped — resolution falls back to the data or to a
          // registry/CSV recompile for callback semantics.
          options: state.pendingEventChoice.options
            ? state.pendingEventChoice.options.map((o) => ({
                label: o.label,
                successorId: o.successorId ?? null,
                successorIds: o.successorIds ? [...o.successorIds] : undefined,
                effectPolicy: o.effectPolicy,
              }))
            : undefined,
        }
      : null,
    pendingPiggyback: state.pendingPiggyback
      ? {
          actingSeatId: state.pendingPiggyback.actingSeatId,
          event: structuredClone(state.pendingPiggyback.event),
          paidCost: state.pendingPiggyback.paidCost,
          decisions: state.pendingPiggyback.decisions.map((decision) => ({
            seatId: decision.seatId,
            event: structuredClone(decision.event),
            paidCost: decision.paidCost,
            chosenJoin: decision.chosenJoin,
            resolved: decision.resolved,
          })),
        }
      : null,
    // Active bank loans + pending offer (Bank Loans epic MS-0MVL6DZI0000F6CG,
    // persistence slice MS-0MVPWSE0E003QLKE). Omitted while empty so a
    // loan-free save's payload stays byte-identical to schema v2 and the diff
    // on a mid-loan save stays small; both fields are restored defensively on
    // load (see `restoreActiveLoans` / `restorePendingLoanOffer`).
    ...(state.loans && state.loans.length > 0
      ? { loans: state.loans.map((loan) => ({ ...loan })) }
      : {}),
    ...(state.pendingLoanOffer
      ? {
          pendingLoanOffer: {
            ownerId: state.pendingLoanOffer.ownerId,
            reason: state.pendingLoanOffer.reason,
            options: state.pendingLoanOffer.options.map((option) => ({ ...option })),
            // Additive, optional (MS-0MVZC1DAS001C8LF): the shortfall the
            // offer was raised with, omitted while unknown so a save cannot
            // invent a figure it never had (no schema bump — an offer
            // without it restores exactly as today).
            ...(typeof state.pendingLoanOffer.shortfall === 'number' &&
              Number.isFinite(state.pendingLoanOffer.shortfall)
              ? { shortfall: state.pendingLoanOffer.shortfall }
              : {}),
          },
        }
      : {}),
    // Per-source one-off attribution (MS-0MWBZDNH3006DXV7): a plain-object
    // projection of the transient `_oneOffAttribution` map so a mid-turn save
    // keeps the captured market/event/favour/loan sources for the closing.
    // Omitted while empty (a fresh day has nothing to attribute) so a
    // source-free save's payload stays byte-identical to today.
    ...(state._oneOffAttribution && state._oneOffAttribution.size > 0
      ? {
          oneOffAttribution: Object.fromEntries(
            [...state._oneOffAttribution.entries()].map(([seat, acc]) => [String(seat), { ...acc }]),
          ),
        }
      : {}),
  };
}

/**
 * Backfills the save fields added by schema v3 — active bank loans and the
 * pending bailout offer (persistence slice MS-0MVPWSE0E003QLKE).
 *
 * Both keys are optional in the serialized shape, so a pre-loan (v2) save that
 * carries neither must resume exactly as it was played: no loans, no offer, and
 * loans still takeable afterwards. Missing or malformed values default to the
 * empty state; the per-entry validation happens in `restoreActiveLoans` /
 * `restorePendingLoanOffer` on the way into the runtime state.
 *
 * Idempotent, so it is safe to run on an already-v3 payload and covers callers
 * that invoke `deserializeMainStreetState()` directly (tests, harnesses).
 */
function applyLoanFieldDefaults(saved: Record<string, unknown>): void {
  if (!Array.isArray(saved.loans)) {
    saved.loans = [];
  }
  if (!('pendingLoanOffer' in saved)) {
    saved.pendingLoanOffer = null;
  }
}

/** Valid thread status values (save data is untrusted). */
const STORYLINE_THREAD_STATUSES = new Set([
  'open',
  'beat_due',
  'resolved',
  'burned_out',
]);

/**
 * Restores the persisted storyline threads (MS-0MWZ7C4HQ001STL4).
 *
 * Additive field with a documented default: a pre-thread save carries no
 * `storylineThreads` and loads with an empty list, so its behaviour is exactly
 * the shipped one (AC6). Each record is validated defensively — a malformed
 * entry is dropped rather than poisoning the fuse arithmetic or the ledger.
 */
function restoreStorylineThreads(raw: unknown): StorylineThread[] {
  if (!Array.isArray(raw)) return [];
  const restored: StorylineThread[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const { id, stage, openedWeek, fuseLength, weeksElapsed, status, outcome } = record;
    if (typeof id !== 'string' || id.trim() === '') continue;
    if (typeof status !== 'string' || !STORYLINE_THREAD_STATUSES.has(status)) continue;
    if (
      typeof openedWeek !== 'number' || !Number.isFinite(openedWeek) ||
      typeof fuseLength !== 'number' || !Number.isFinite(fuseLength) ||
      typeof weeksElapsed !== 'number' || !Number.isFinite(weeksElapsed)
    ) {
      continue;
    }
    restored.push({
      id,
      stage: typeof stage === 'string' && stage.trim() !== '' ? stage : 'warning',
      openedWeek,
      fuseLength,
      weeksElapsed,
      status: status as StorylineThread['status'],
      ...(typeof outcome === 'string' ? { outcome } : {}),
    });
  }
  return restored;
}

/**
 * Restores the persisted run payoffs (MS-0MWZ7C7WH00578YD).
 *
 * Additive field with a documented default: a pre-payoff save carries no
 * `runPayoffs` and loads with none active (AC5), so its behaviour is exactly
 * the shipped one. Each record is validated defensively — a malformed entry or
 * unknown shape is dropped rather than poisoning income arithmetic.
 */
function restoreRunPayoffs(raw: unknown): RunPayoffRecord[] {
  if (!Array.isArray(raw)) return [];
  const restored: RunPayoffRecord[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const { id, arcId, arcTitle, kind, shape, appliedWeek, appliedTurn, effectiveFromTurn, usesRemaining } = record;
    if (typeof id !== 'string' || id.trim() === '') continue;
    if (typeof arcId !== 'string' || arcId.trim() === '') continue;
    if (typeof arcTitle !== 'string') continue;
    if (kind !== 'perk' && kind !== 'debuff') continue;
    if (typeof appliedWeek !== 'number' || !Number.isFinite(appliedWeek)) continue;
    if (typeof appliedTurn !== 'number' || !Number.isFinite(appliedTurn)) continue;
    if (typeof effectiveFromTurn !== 'number' || !Number.isFinite(effectiveFromTurn)) continue;
    const restoredShape = restoreRunPayoffShape(shape);
    if (!restoredShape) continue;
    restored.push({
      id,
      arcId,
      arcTitle,
      kind,
      shape: restoredShape,
      appliedWeek,
      appliedTurn,
      effectiveFromTurn,
      ...(typeof usesRemaining === 'number' && Number.isFinite(usesRemaining)
        ? { usesRemaining: Math.max(0, Math.floor(usesRemaining)) }
        : {}),
    });
  }
  return restored;
}

/** Validates one declarative payoff shape (save data is untrusted). */
function restoreRunPayoffShape(raw: unknown): RunPayoffShape | null {
  if (!raw || typeof raw !== 'object') return null;
  const shape = raw as Record<string, unknown>;
  if (shape.type === 'income-multiplier') {
    const { row, multiplier } = shape;
    if (row !== null && (typeof row !== 'number' || !Number.isFinite(row) || row < 0)) return null;
    if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0) return null;
    return { type: 'income-multiplier', row: row as number | null, multiplier };
  }
  if (shape.type === 'reputation-per-week') {
    const { amount } = shape;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    return { type: 'reputation-per-week', amount };
  }
  if (shape.type === 'free-intervention') {
    const { grants } = shape;
    if (typeof grants !== 'number' || !Number.isFinite(grants) || grants < 0) return null;
    return { type: 'free-intervention', grants: Math.floor(grants) };
  }
  return null;
}

/**
 * Restores the per-source one-off attribution accumulator from a saved
 * checkpoint (MS-0MWBZDNH3006DXV7).
 *
 * The saved shape is a plain object keyed by owner id (`String(seat)`); the
 * runtime shape is a `Map<number, TurnOneOffAttribution>`. A save is untrusted
 * data, so every numeric field must be finite — a malformed entry is dropped
 * rather than poisoning the reconciliation arithmetic, and an absent/empty
 * field loads with no accumulator (the closing then falls back to the
 * formula-only one-off tooltip, exactly as a legacy save does).
 */
function restoreOneOffAttribution(raw: unknown): Map<number, TurnOneOffAttribution> | null {
  if (!raw || typeof raw !== 'object') return null;
  const restored = new Map<number, TurnOneOffAttribution>();
  const FIELDS = [
    'marketPurchaseCost',
    'marketSaleProceeds',
    'eventPlayCoinEffect',
    'eventPlayRepEffect',
    'communityFavourCoins',
    'communityFavourRep',
    'loanRepaid',
    'loanTaken',
    'loanBailout',
  ] as const;
  for (const [key, entry] of Object.entries(raw)) {
    const seat = Number(key);
    if (!Number.isInteger(seat) || seat < 0) continue;
    if (!entry || typeof entry !== 'object') continue;
    const values = entry as Record<string, unknown>;
    const acc: Record<string, number> = {};
    let usable = false;
    for (const field of FIELDS) {
      const value = values[field];
      if (value === undefined) {
        acc[field] = 0;
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        usable = false;
        break;
      }
      acc[field] = value;
      usable = true;
    }
    if (usable) restored.set(seat, acc as unknown as TurnOneOffAttribution);
  }
  return restored.size > 0 ? restored : null;
}

/**
 * Forward-migrates a serialized Main Street state written by an older schema
 * version (`SaveSerializer.migrate`, consumed by `deserializeWithVersion`).
 *
 * - **v1 → v2** (CG-0MTMYIHKO001QCWL): the day → week terminology rename is
 *   applied by {@link migrateSerializedState} during deserialization, so the
 *   hook itself is an identity passthrough for those fields.
 * - **v2 → v3** (MS-0MVPWSE0E003QLKE): add the empty `loans`/`pendingLoanOffer`
 *   defaults so a pre-loan save loads with no loans and unchanged behaviour.
 *
 * @param data        Deserialized-by-JSON payload from an older schema.
 * @param fromVersion The schema version the payload was written with.
 * @returns The payload shaped for the current schema.
 */
export function migrateMainStreetSerializedState<T extends object>(
  data: T,
  fromVersion: number,
): T {
  if (fromVersion < 3) {
    applyLoanFieldDefaults(data as unknown as Record<string, unknown>);
  }
  return data;
}

/**
 * Migrates an old-format serialized state to the current schema.
 *
 * Handles:
 * - `market.business` → `market.development` rename
 * - Park cards with `family: 'business'` → `family: 'community-space'`
 * - Missing `communitySpace` deck/discard in old saves
 * - Missing `activeEffects` field (defaults to [])
 */
function migrateSerializedState(saved: Record<string, unknown>): void {
  // ── Market: rename business → development ────────────────
  const market = saved.market as Record<string, unknown> | undefined;
  if (market && 'business' in market && !('development' in market)) {
    market.development = market.business;
    delete market.business;
  }

  // ── Market: merge two-row development + investments into single row ──
  // (CG-0MSTOATDT009BRX2). Old saves carry `market.development` (up to 4
  // business/community-space cards) and `market.investments` (up to 3
  // upgrades/events). The new market is one `cards` row of up to
  // `MARKET_TOTAL_SLOTS` (3). Merge with business cards first (priority for
  // the ≥1-business rule) and trim to the new row size.
  if (market && !('cards' in market)) {
    const devCards = (market.development as unknown[] | undefined) ?? [];
    const invCards = (market.investments as unknown[] | undefined) ?? [];
    const merged = [...devCards, ...invCards].slice(0, MARKET_TOTAL_SLOTS);
    market.cards = merged;
    delete market.development;
    delete market.investments;
  }

  // ── Street grid: convert Park cards from business → community-space ──
  const grid = saved.streetGrid as Record<string, unknown>[] | undefined;
  if (grid) {
    for (const slot of grid) {
      if (slot && slot.family === 'business' && slot.name === 'Park') {
        slot.family = 'community-space';
      }
    }
  }

  // ── Development row cards: convert Park cards from business → community-space ──
  const marketCards = (market?.cards as Record<string, unknown>[] | undefined) ?? [];
  if (marketCards) {
    for (const card of marketCards) {
      if (card && card.family === 'business' && card.name === 'Park') {
        card.family = 'community-space';
      }
    }
  }

  // ── Decks: add missing communitySpace deck ────────────────
  const decks = saved.decks as Record<string, unknown> | undefined;
  if (decks && !('communitySpace' in decks)) {
    decks.communitySpace = [];
  }

  // Convert Park cards in business deck from business → community-space
  if (decks) {
    const bizDeck = decks.business as Record<string, unknown>[] | undefined;
    if (bizDeck) {
      for (let i = bizDeck.length - 1; i >= 0; i--) {
        const card = bizDeck[i];
        if (card && card.family === 'business' && card.name === 'Park') {
          card.family = 'community-space';
          // Move to community space deck
          if (Array.isArray(decks.communitySpace)) {
            (decks.communitySpace as unknown[]).push(card);
          }
          bizDeck.splice(i, 1);
        }
      }
    }
  }

  // ── Discards: add missing communitySpace discard ──────────
  const discards = saved.discards as Record<string, unknown> | undefined;
  if (discards && !('communitySpace' in discards)) {
    discards.communitySpace = [];
  }

  // ── ActiveEffects: add missing activeEffects field ────────
  if (!('activeEffects' in saved)) {
    (saved as Record<string, unknown>).activeEffects = [];
  }

  // ── Hand management fields (Multi-Use Card Economy) ──────
  if (!('hand' in saved)) {
    (saved as Record<string, unknown>).hand = [];
  }

  // ── Held event → hand merge (CG-0MSKU0BE5003I2ZD) ────────
  // Legacy saves stored the held Investment event separately in `heldEvent`.
  // The merged hand model folds it into `hand` alongside business cards.
  if ('heldEvent' in saved) {
    const held = (saved as Record<string, unknown>).heldEvent as Record<string, unknown> | null | undefined;
    delete (saved as Record<string, unknown>).heldEvent;
    if (held && typeof held === 'object') {
      const handArr = saved.hand as unknown[] | undefined;
      if (Array.isArray(handArr)) {
        handArr.push(held);
      } else {
        (saved as Record<string, unknown>).hand = [held];
      }
    }
  }
  if (!('maxHandSize' in saved)) {
    (saved as Record<string, unknown>).maxHandSize = 3;
  } else {
    // Base hand grew 2 → 3 (CG-0MSTOATDT009BRX2). Bump legacy base-2 saves;
    // grown values (> 2, from staff `handSlotsAdded`) are preserved as-is.
    const existing = (saved as { maxHandSize: number }).maxHandSize;
    if (typeof existing === 'number' && existing <= 2) {
      (saved as Record<string, unknown>).maxHandSize = 3;
    }
  }
  if (!('discardPile' in saved)) {
    (saved as Record<string, unknown>).discardPile = [];
  }
  if (!('staffCards' in saved)) {
    (saved as Record<string, unknown>).staffCards = [];
  }

  // ── Legacy staffCardMarket → decks.staff migration (CG-0MT3KZNQB0053K55) ──
  // Old saves carry `staffCardMarket` (dedicated staff-market deck). Fold those
  // cards into the new `decks.staff` pool so they remain available for future
  // market refills. Remove the legacy field.
  const legacyStaffMarket = saved.staffCardMarket as unknown[] | undefined;
  if (Array.isArray(legacyStaffMarket)) {
    const decks = saved.decks as Record<string, unknown> | undefined;
    if (decks) {
      const staffDeck = (decks.staff as unknown[] | undefined) ?? [];
      for (const card of legacyStaffMarket) {
        if (card && typeof card === 'object') {
          staffDeck.push(card);
        }
      }
      decks.staff = staffDeck;
    }
  }
  delete (saved as Record<string, unknown>).staffCardMarket;

  // ── Add decks.staff / discards.staff for old saves ─────────
  if (decks && !('staff' in decks)) {
    (decks as Record<string, unknown>).staff = [];
  }
  if (discards && !('staff' in discards)) {
    (discards as Record<string, unknown>).staff = [];
  }


  // ── csvChecksum: add missing field (defaults to '' for legacy saves) ─
  if (!('csvChecksum' in saved)) {
    (saved as Record<string, unknown>).csvChecksum = '';
  }

  // ── csvData: add missing field (defaults to '' for legacy saves) ─
  if (!('csvData' in saved)) {
    (saved as Record<string, unknown>).csvData = '';
  }

  // ── activePacks: add missing field (defaults to [] for legacy saves) ─
  if (!('activePacks' in saved) || !Array.isArray((saved as Record<string, unknown>).activePacks)) {
    (saved as Record<string, unknown>).activePacks = [];
  }

  // ── soldSlots: add missing field (defaults to all false for legacy saves) ─
  if (!('soldSlots' in saved)) {
    const grid = (saved as Record<string, unknown>).streetGrid as unknown[] | undefined;
    (saved as Record<string, unknown>).soldSlots = new Array<boolean>(grid?.length ?? GRID_SIZE).fill(false);
  }

  // ── actionsRemaining: backfill default for legacy saves ──
  if (!('actionsRemaining' in saved)) {
    (saved as Record<string, unknown>).actionsRemaining = 1;
  }

  // ── bankedActions (CG-0MT3IOPZB005LNAR): backfill default for legacy saves ──
  // Legacy saves predate the action-banking mechanic; default to 0.
  if (!('bankedActions' in saved)) {
    (saved as Record<string, unknown>).bankedActions = 0;
  }

  // ── peekUsedThisTurn (CG-0MSXOW6GN008ZSMN): backfill default ──
  // Legacy saves predate the staff peek gate; default to false (unused).
  if (!('peekUsedThisTurn' in saved)) {
    (saved as Record<string, unknown>).peekUsedThisTurn = false;
  }

  // ── revealedPeekedCard (CG-0MSXOW6GN008ZSMN): backfill default ──
  // Legacy saves predate the peek reveal state; default to null (none).
  if (!('revealedPeekedCard' in saved)) {
    (saved as Record<string, unknown>).revealedPeekedCard = null;
  }

  // ── favourUsedThisTurn (CG-0MSTOATDQ005XDET): backfill default ──
  // Legacy saves predate the Community Favour mechanic; default to false
  // (unused). Mirrors the pattern used for actionsRemaining and peekUsedThisTurn.
  if (!('favourUsedThisTurn' in saved)) {
    (saved as Record<string, unknown>).favourUsedThisTurn = false;
  }

  // ── justMovedEventCardId (CG-0MTFWBNL30043ZBM): backfill default ──
  if (!('justMovedEventCardId' in saved)) {
    (saved as Record<string, unknown>).justMovedEventCardId = null;
  }

  // ── businessPlacedThisTurn (CG-0MTIOCBH400970OB): backfill default ──
  // Legacy saves predate the Grand Opening placement gate; default to false
  // (not yet placed this turn) so old saves remain loadable and Grand
  // Opening starts gated for the current turn.
  if (!('businessPlacedThisTurn' in saved)) {
    (saved as Record<string, unknown>).businessPlacedThisTurn = false;
  }

  // ── placedSynergiesThisTurn (MS-0MVCS1NOH0074YY2): backfill default ──
  // Legacy saves predate the dynamic Grand Opening synergy field; default to
  // null (nothing opened this turn so far) so old saves load with the
  // dynamic synergy cleared for the current turn.
  if (!('placedSynergiesThisTurn' in saved)) {
    (saved as Record<string, unknown>).placedSynergiesThisTurn = null;
  }

  // ── marketRefreshesThisTurn (MS-0MTR6ZRF5007PWNZ): backfill default ──
  // Legacy saves predate the escalating market re-roll cost; default to 0
  // (no re-rolls taken this turn) so pre-existing saves load at the 500 base
  // instead of computing `NaN`.
  if (!('marketRefreshesThisTurn' in saved)) {
    (saved as Record<string, unknown>).marketRefreshesThisTurn = 0;
  }

  // ── investorFreeRerollUsedThisTurn (MS-0MTISBYLS009936W): backfill default ──
  // Legacy saves predate the Investor free re-roll gate; default to false
  // (available) so old saves remain loadable and the gate is not `undefined`.
  if (!('investorFreeRerollUsedThisTurn' in saved)) {
    (saved as Record<string, unknown>).investorFreeRerollUsedThisTurn = false;
  }

  // ── incidentBalance (CG-0MSL0OP040043KKZ): backfill from the queue for ──
  // legacy saves that predate the balance state. The queue cards are recorded
  // in draw order so subsequent constrained draws see the actual sequence.
  if (!('incidentBalance' in saved)) {
    const queue = (saved.incidentQueue as EventCard[] | undefined) ?? [];
    (saved as Record<string, unknown>).incidentBalance = createIncidentBalanceFromQueue(queue);
  }

  // ── incidentQueue → incidentDeck (CG-0MSTOATDP000JNHH) ──────────
  // Old saves stored up to 2 pre-drawn Incident cards in `incidentQueue`
  // (front = next to resolve) with the remaining incidents still in the
  // event deck. The new model is a single face-down `incidentDeck`: the
  // queue cards first (they are the next to resolve), then the remaining
  // Incident-trigger cards from the event deck in their existing order.
  // Incident cards are removed from the event deck — they now live solely
  // in the incident deck.
  if ('incidentQueue' in saved && !('incidentDeck' in saved)) {
    const queue = (saved.incidentQueue as EventCard[] | undefined) ?? [];
    delete (saved as Record<string, unknown>).incidentQueue;
    const eventDeck = (saved.decks as Record<string, unknown> | undefined)?.event as EventCard[] | undefined;
    const remainingIncidents: EventCard[] = [];
    const remainingEvents: EventCard[] = [];
    for (const card of eventDeck ?? []) {
      if (card.trigger === 'Incident') remainingIncidents.push(card);
      else remainingEvents.push(card);
    }
    if (eventDeck) {
      eventDeck.length = 0;
      eventDeck.push(...remainingEvents);
    }
    (saved as Record<string, unknown>).incidentDeck = [...queue, ...remainingIncidents];
  }

  // ── Active loans + pending loan offer: schema v3 backfill ────────────
  // (MS-0MVPWSE0E003QLKE). Pre-loan saves carry neither field; default them to
  // the empty state so a v2 save loads with no loans, no offer, and the loan
  // menu still available. Idempotent, so a v3 payload passes through unchanged.
  applyLoanFieldDefaults(saved);

  // ── currentIncome / currentReputationPerTurn: add missing fields for legacy saves ─
  // These fields were introduced by CG-0MRV84ZT60069PW6 (per-card incremental tracking).
  // Legacy saves won't have them. We leave them as undefined so the income phase
  // can detect them and fall back to computing from scratch. After any placement or
  // sale, the incremental update system will populate them correctly.
  // No explicit migration needed — undefined is the natural default.

  // ── endlessMode (CG-0MTIILU5V006GCN4): old saves predate the flag; default to false.
  const savedConfig = saved.config as Record<string, unknown> | undefined;
  if (savedConfig && !('endlessMode' in savedConfig)) {
    savedConfig.endlessMode = false;
  }

  // ── streetGridCols/Rows: backfill for pre-expanded saves (1×1) ──
  if (!('streetGridCols' in saved)) {
    (saved as Record<string, unknown>).streetGridCols = 1;
  }
  if (!('streetGridRows' in saved)) {
    (saved as Record<string, unknown>).streetGridRows = 1;
  }

  // ── streetCamera: backfill default for pre-camera saves ──
  if (!('streetCamera' in saved)) {
    (saved as Record<string, unknown>).streetCamera = { zoomLevel: 1, focusX: 0, focusY: 0 };
  }

  // ── pendingApplicant (CG-0MSTOATDU006UGAX): backfill default ─
  if (!('pendingApplicant' in saved)) {
    (saved as Record<string, unknown>).pendingApplicant = null;
  }

  // ── pendingEventChoice (CG-0MTSHG8RP008E128): backfill default ─
  // Legacy saves predate the dual-choice incident mechanic; default to null
  // (no pending choice).
  if (!('pendingEventChoice' in saved)) {
    (saved as Record<string, unknown>).pendingEventChoice = null;
  }

  // ── pendingPiggyback (F3 of MS-0MUYC47EL005Z69H): backfill default ─
  // Legacy saves predate the piggyback decision mechanic; default to null
  // (no pending decision set). Idempotent, so direct-deserialize callers are
  // covered too.
  if (!('pendingPiggyback' in saved)) {
    (saved as Record<string, unknown>).pendingPiggyback = null;
  }

  // ── day → week terminology rename (CG-0MTMYIHKO001QCWL) ──
  // Pre-rename saves serialized the phase as 'DayStart' and the turn-start
  // resource snapshot as dayStartCoins/dayStartRep/dayStartScore. Map them to
  // the current names so old saves keep loading (schema v1 → v2). This runs
  // for every load and is idempotent, so it also covers callers that invoke
  // deserializeMainStreetState() directly (tests, harnesses).
  if ((saved as Record<string, unknown>).phase === 'DayStart') {
    (saved as Record<string, unknown>).phase = 'WeekStart';
  }
  const legacyDayStartFields: ReadonlyArray<[string, string]> = [
    ['dayStartCoins', 'weekStartCoins'],
    ['dayStartRep', 'weekStartRep'],
    ['dayStartScore', 'weekStartScore'],
  ];
  for (const [oldKey, newKey] of legacyDayStartFields) {
    if (!(newKey in saved) && oldKey in saved) {
      (saved as Record<string, unknown>)[newKey] = (saved as Record<string, unknown>)[oldKey];
    }
    delete (saved as Record<string, unknown>)[oldKey];
  }

  // ── week/year (CG-0MTT0K9RX0004QTE): backfill for pre-calendar saves ─
  if (!('week' in saved)) {
    // Pre-calendar saves had no calendar; reconstruct a valid start week
    // from the legacy seed's dedicated start-week stream so the calendar is
    // valid and deterministic after a reload. Mirrors createSeededRng's 5
    // warm-up iterations + first draw, otherwise legacyWeek would not
    // match setupMainStreetGame's rollStartWeek for the same seed.
    const legacyWeek = (() => {
      const numSeed = (saved as Record<string, unknown>).numericSeed as number | undefined;
      if (typeof numSeed === 'number') {
        const dedicated = (numSeed ^ 0x9e3779b9) | 0;
        let s = dedicated;
        for (let i = 0; i < 5; i++) s = (Math.imul(1664525, s) + 1013904223) | 0;
        s = (Math.imul(1664525, s) + 1013904223) | 0;
        const r = (s >>> 0) / 4294967296;
        const w = ALLOWED_START_WEEKS[Math.floor(r * ALLOWED_START_WEEKS.length)];
        return w ?? 1;
      }
      return 1;
    })();
    (saved as Record<string, unknown>).week = legacyWeek;
  }
  if (!('year' in saved)) {
    (saved as Record<string, unknown>).year = 1;
  }

  // ── ongoingCost: default to 0 for legacy community-space cards ─
  // Added by CG-0MRXYGM9B006I3PE (community-space ongoing costs). Community space
  // cards serialized before this field existed must default to 0 so the income
  // phase never deducts a cost from cards that never had one.
  const csCardLocations: unknown[][] = [];
  if (grid) csCardLocations.push(grid);
  if (marketCards) csCardLocations.push(marketCards);
  if (decks) {
    const csDeck = decks.communitySpace as unknown[] | undefined;
    if (csDeck) csCardLocations.push(csDeck);
    const bizDeck = decks.business as unknown[] | undefined;
    if (bizDeck) csCardLocations.push(bizDeck);
  }
  if (discards) {
    const csDiscard = discards.communitySpace as unknown[] | undefined;
    if (csDiscard) csCardLocations.push(csDiscard);
  }
  const handArr = saved.hand as unknown[] | undefined;
  if (handArr) csCardLocations.push(handArr);
  for (const arr of csCardLocations) {
    for (const card of arr) {
      if (
        card &&
        typeof card === 'object' &&
        (card as { family?: unknown }).family === 'community-space' &&
        !('ongoingCost' in (card as Record<string, unknown>))
      ) {
        (card as Record<string, unknown>).ongoingCost = 0;
      }
    }
  }
}

/**
 * Resizes a `soldSlots` boolean array to match the (world-sized) street grid,
 * preserving existing sold flags and padding with `false` (CG-0MTH9OWF2002YQQ3).
 */
function resizeSoldSlots(sold: boolean[] | undefined, gridLength: number): boolean[] {
  const target = Math.max(gridLength, 0);
  const out = new Array<boolean>(target).fill(false);
  if (sold) {
    for (let i = 0; i < Math.min(sold.length, target); i++) out[i] = sold[i] === true;
  }
  return out;
}

/**
 * Shape guard for a restored {@link TurnStatSnapshot} entry
 * (MS-0MVAMU6OM008GJPV AC4).
 *
 * A legacy/corrupt save must never inject non-numeric or missing values into
 * the game-over graphs, so each entry is validated before it is kept. Returns
 * true only for an object carrying all seven numeric fields.
 */
function isTurnStatSnapshot(value: unknown): value is TurnStatSnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.turn === 'number' &&
    typeof entry.coins === 'number' &&
    typeof entry.reputation === 'number' &&
    typeof entry.score === 'number' &&
    typeof entry.profit === 'number' &&
    typeof entry.businesses === 'number' &&
    typeof entry.staff === 'number'
  );
}

/**
 * Backfills the per-seat competitive configuration on load
 * (MS-0MUTU8ICD002I1MK AC5).
 *
 * Saves created before the seat-config feature lack `controller`,
 * `aiStrategy` and `aiDifficulty`. Missing controllers default to `'human'`
 * (the pre-feature behaviour — no seat was explicitly AI-controlled). When a
 * seat IS explicitly AI, its policy fields are defaulted to `'Greedy'` and the
 * global difficulty so every seat remains fully usable.
 */
function normalizeSeatConfig(
  player: PlayerRecord,
  fallbackDifficulty: DifficultyName,
): PlayerRecord {
  const controller = player.controller ?? 'human';
  if (controller === 'ai') {
    return {
      ...player,
      controller,
      aiStrategy: player.aiStrategy ?? 'Greedy',
      aiDifficulty: player.aiDifficulty ?? fallbackDifficulty,
    };
  }
  return { ...player, controller };
}

/**
 * Re-sizes the playable street grid to a new planar world lattice
 * (`cols`×`rows` street cells), migrating every placed card, sold flag and
 * ownership tag by WORLD POSITION (CG-0MTH9OW0H0005VKE).
 *
 * The world grid is row-major over the planar seam-sharing rectangle, so its
 * row width changes with `cols` — a legacy 1×1 board (world width 5) becomes
 * the origin cell of a larger lattice (world width `4·cols+1`), and its bottom
 * row shifts from indices 5..9 to `worldY·newWidth + worldX`. This function
 * therefore *reindexes* rather than merely re-sizing.
 *
 * Cards/tags outside the new (smaller) lattice are dropped, matching the
 * shrinkage semantics of `resizeSoldSlots`.
 *
 * @returns True when the lattice changed (arrays re-allocated), false for a no-op.
 */
/**
 * Rehydrates runtime state from a serialized checkpoint.
 */
export function deserializeMainStreetState(saved: MainStreetSerializedState): MainStreetState {
  migrateSerializedState(saved as unknown as Record<string, unknown>);

  // ── CSV mismatch detection ────────────────────────────────
  // If the saved checkpoint was created with a different card-data.csv,
  // detect the mismatch and either use the embedded CSV data or reject
  // legacy saves that lack it.
  if (saved.csvChecksum) {
    if (saved.csvChecksum !== getActiveCsvChecksum()) {
      if (saved.csvData && saved.csvData.length > 0) {
        // Use the saved CSV data to reconstruct card templates
        loadTemplatesFromCsv(saved.csvData);
      } else {
        // Save without embedded CSV data — reject gracefully
        throw new Error(
          'This saved state was created with a different version of card-data.csv ' +
          'and does not include the embedded card data required for compatibility. ' +
          'Starting a fresh game instead.',
        );
      }
    }
  } else if (getActiveCsvChecksum() !== CSV_CHECKSUM) {
    // Legacy save (no recorded checksum). Ensure a previously-applied pack
    // pool cannot leak into it by restoring the bundled base pool.
    resetTemplatesToDefault();
  }

  // Restore the active pack set recorded in the save. The templates were
  // restored from the merged `csvData` above (a pack-aware save's merged
  // checksum differs from the base CSV_CHECKSUM), so this only keeps the
  // metadata consistent for the next save and for missing-pack detection.
  setActiveMainStreetPacks(saved.activePacks);

  const baseRng = createSeededRng(saved.numericSeed);
  for (let i = 0; i < saved.rngCalls; i++) {
    baseRng();
  }

  let rngCalls = saved.rngCalls;
  let state!: MainStreetState;
  const rng = (): number => {
    rngCalls += 1;
    state.rngCalls = rngCalls;
    return baseRng();
  };

  state = {
    config: structuredClone(saved.config),
    turn: saved.turn,
    week: (saved as unknown as { week?: number }).week ?? 1,
    year: (saved as unknown as { year?: number }).year ?? 1,
    phase: saved.phase,
    streetGrid: structuredClone(saved.streetGrid),
    market: structuredClone(saved.market),
    resourceBank: structuredClone(saved.resourceBank),
    // Legacy saves predate the day-start snapshot; fall back to the current
    // resources so a resumed turn's net row measures from the resume point
    // (CG-0MT5W7UJJ0065MEZ AC3).
    weekStartCoins: saved.weekStartCoins ?? saved.resourceBank.coins,
    weekStartRep: saved.weekStartRep ?? saved.resourceBank.reputation,
    weekStartScore:
      saved.weekStartScore ?? saved.finalScore ?? 0,
    // Per-turn economy history (MS-0MVAMU6OM008GJPV AC3/AC4): legacy saves
    // predate the series, so default to an empty history. Each restored entry
    // is defensively validated so a malformed save cannot inject bad numbers
    // into the graphs.
    turnStatsHistory: Array.isArray(saved.turnStatsHistory)
      ? saved.turnStatsHistory.filter(isTurnStatSnapshot).map((entry) => ({
          turn: entry.turn,
          coins: entry.coins,
          reputation: entry.reputation,
          score: entry.score,
          profit: entry.profit,
          businesses: entry.businesses,
          staff: entry.staff,
        }))
      : [],
    ledger: createEconomyLedger({
      coins: saved.resourceBank.coins,
      reputation: saved.resourceBank.reputation,
      score: saved.finalScore,
    }),
    decks: structuredClone(saved.decks),
    discards: structuredClone(saved.discards),
    challengesCompleted: [...saved.challengesCompleted],
    activeChallenges: saved.activeChallenges.map((ac) => {
      const challenge = CHALLENGE_TEMPLATES.find((tpl) => tpl.id === ac.challengeId);
      if (!challenge) {
        throw new Error(`Unknown challenge id in save: ${ac.challengeId}`);
      }
      // Restore per-seat attribution (MS-0MUWNTJIK009O6BZ).
      //  - Completed challenge with a numeric seat → keep that seat.
      //  - Completed challenge without one (single-player or a legacy save
      //    that predates attribution) → `null`, i.e. global / no attribution.
      //  - Incomplete challenge → `undefined`, so a later completion can still
      //    be attributed (first-write wins keys off `undefined`).
      const completedBySeatId =
        !ac.completed
          ? undefined
          : typeof ac.completedBySeatId === 'number'
            ? ac.completedBySeatId
            : null;
      return {
        challenge,
        completed: ac.completed,
        completedBySeatId,
      };
    }),
    incidentDeck: structuredClone(saved.incidentDeck),
    // Arc selection: an explicit selection round-trips verbatim. A legacy
    // payload (written before the field existed) re-derives it deterministically
    // from the same numeric seed and content via the dedicated arc-pool
    // stream, so a resumed run has a coherent pool and never crashes. The
    // saved deck stays authoritative for such a payload — cards already
    // shuffled in are not retroactively removed (documented default).
    storylinePool: Array.isArray(saved.storylinePool)
      ? saved.storylinePool.filter((id): id is string => typeof id === 'string')
      : selectStorylinePool(getEventTemplates(), createStorylinePoolStream(saved.numericSeed)),
    // Live threads (MS-0MWZ7C4HQ001STL4 AC6): an absent field is a pre-thread
    // (legacy v3) payload and loads with no live threads, preserving the
    // shipped behaviour. Entries are untrusted save data, so each record is
    // validated rather than trusted wholesale.
    storylineThreads: restoreStorylineThreads(saved.storylineThreads),
    // Run payoffs (MS-0MWZ7C7WH00578YD AC5): an absent field is a pre-payoff
    // save and loads with none active; entries are untrusted, so each is
    // validated rather than trusted wholesale.
    runPayoffs: restoreRunPayoffs(saved.runPayoffs),
    incidentBalance: saved.incidentBalance
      ? structuredClone(saved.incidentBalance)
      // New-format saves always carry incidentBalance; this fallback only
      // fires for malformed saves. History tracks the RESOLVED sequence, so
      // a fresh (empty) balance is correct — never backfill from the deck.
      : createIncidentBalanceState({}),
    gameResult: saved.gameResult,
    endReason: saved.endReason,
    finalScore: saved.finalScore,
    seed: saved.seed,
    numericSeed: saved.numericSeed,
    rngCalls: saved.rngCalls,
    rng,
    activityLog: structuredClone(saved.activityLog),
    activeEffects: structuredClone(saved.activeEffects),
    hand: structuredClone(saved.hand),
    maxHandSize: saved.maxHandSize,
    discardPile: structuredClone(saved.discardPile),
    staffCards: structuredClone(saved.staffCards),
    soldSlots: resizeSoldSlots(saved.soldSlots, saved.streetGrid.length),
    streetGridCols: (saved as unknown as { streetGridCols?: number }).streetGridCols ?? 1,
    streetGridRows: (saved as unknown as { streetGridRows?: number }).streetGridRows ?? 1,
    streetCamera: (saved as unknown as { streetCamera?: Partial<StreetCameraState> }).streetCamera
      ? { zoomLevel: (saved as unknown as { streetCamera?: { zoomLevel?: number } }).streetCamera?.zoomLevel ?? 1,
          focusX: (saved as unknown as { streetCamera?: { focusX?: number } }).streetCamera?.focusX ?? 0,
          focusY: (saved as unknown as { streetCamera?: { focusY?: number } }).streetCamera?.focusY ?? 0,
        }
      : { zoomLevel: 1, focusX: 0, focusY: 0 },
    actionsRemaining: saved.actionsRemaining ?? 1,
    bankedActions: saved.bankedActions ?? 0,
    peekUsedThisTurn: saved.peekUsedThisTurn ?? false,
    favourUsedThisTurn: saved.favourUsedThisTurn ?? false,
    justMovedEventCardId: (saved as any).justMovedEventCardId ?? null,
    revealedPeekedCard: (saved.revealedPeekedCard as EventCard | null) ?? null,
    businessPlacedThisTurn: (saved as unknown as { businessPlacedThisTurn?: boolean })?.businessPlacedThisTurn ?? false,
    placedSynergiesThisTurn: (saved as unknown as { placedSynergiesThisTurn?: SynergyType[] | null })?.placedSynergiesThisTurn ?? null,
    marketRefreshesThisTurn: (saved as unknown as { marketRefreshesThisTurn?: number })?.marketRefreshesThisTurn ?? 0,
    investorFreeRerollUsedThisTurn: (saved as unknown as { investorFreeRerollUsedThisTurn?: boolean })?.investorFreeRerollUsedThisTurn ?? false,
    justMovedUpgradeCardId: (saved as unknown as { justMovedUpgradeCardId?: string | null })?.justMovedUpgradeCardId ?? null,
    players: (saved as unknown as { players?: PlayerRecord[] | null })?.players
      ? structuredClone((saved as unknown as { players: PlayerRecord[] })?.players)
      : undefined,
    ownerTaggedGrid: (saved as unknown as { ownerTaggedGrid?: OwnerTaggedSlot[] })?.ownerTaggedGrid
      ? structuredClone((saved as unknown as { ownerTaggedGrid: OwnerTaggedSlot[] })?.ownerTaggedGrid)
      : undefined,
    playerCount: (saved as unknown as { playerCount?: number })?.playerCount,
    activePlayerId: (saved as unknown as { activePlayerId?: number | null })?.activePlayerId ?? null,
    competitiveWinnerId: (saved as unknown as { competitiveWinnerId?: number | null })?.competitiveWinnerId ?? null,
    pendingApplicant: (saved as unknown as { pendingApplicant?: { card: StaffCard; targetSlotIndex: number } | null })?.pendingApplicant
      ? { card: structuredClone((saved as unknown as { pendingApplicant: { card: StaffCard; targetSlotIndex: number } }).pendingApplicant!.card),
          targetSlotIndex: (saved as unknown as { pendingApplicant: { card: StaffCard; targetSlotIndex: number } }).pendingApplicant!.targetSlotIndex,
        }
      : null,
    pendingEventChoice: (saved as unknown as { pendingEventChoice?: { event: EventCard; chosenOption: string | null; resolved: boolean } | null })?.pendingEventChoice
      ? {
          event: structuredClone((saved as unknown as { pendingEventChoice: { event: EventCard; chosenOption: string | null; resolved: boolean } }).pendingEventChoice!.event),
          chosenOption: (saved as unknown as { pendingEventChoice: { chosenOption: string | null } }).pendingEventChoice!.chosenOption,
          resolved: (saved as unknown as { pendingEventChoice: { resolved: boolean } }).pendingEventChoice!.resolved,
          // Restore the data-only option snapshot serialised by F3 AC4 (absent
          // on pre-F3 / legacy saves — resolution then recompiles from the
          // event's CSV options or the runtime registry).
          options: ((
            saved as unknown as {
              pendingEventChoice?: { options?: Array<{ label: string; successorId?: string | null; successorIds?: string[]; effectPolicy: 'apply' | 'skip' }> | null };
            }
          ).pendingEventChoice?.options ?? null)
            ? ((saved as unknown as {
                pendingEventChoice: { options: Array<{ label: string; successorId?: string | null; successorIds?: string[]; effectPolicy: 'apply' | 'skip' }> };
              }).pendingEventChoice.options as unknown as StorylineOption[])
            : undefined,
        }
      : null,
    pendingPiggyback: (saved as unknown as {
      pendingPiggyback?: {
        actingSeatId: number;
        event: EventCard;
        paidCost: number;
        decisions: Array<{
          seatId: number;
          event: EventCard;
          paidCost: number;
          chosenJoin: boolean | null;
          resolved: boolean;
        }>;
      } | null;
    })?.pendingPiggyback
      ? (() => {
          const pending = (saved as unknown as {
            pendingPiggyback: {
              actingSeatId: number;
              event: EventCard;
              paidCost: number;
              decisions: Array<{
                seatId: number;
                event: EventCard;
                paidCost: number;
                chosenJoin: boolean | null;
                resolved: boolean;
              }>;
            };
          }).pendingPiggyback!;
          return {
            actingSeatId: pending.actingSeatId,
            event: structuredClone(pending.event),
            paidCost: pending.paidCost,
            decisions: (pending.decisions ?? []).map((decision) => ({
              seatId: decision.seatId,
              event: structuredClone(decision.event),
              paidCost: decision.paidCost,
              chosenJoin: decision.chosenJoin ?? null,
              resolved: decision.resolved ?? false,
            })),
          };
        })()
      : null,
    // Active bank loans + pending offer (Bank Loans epic MS-0MVL6DZI0000F6CG,
    // persistence slice MS-0MVPWSE0E003QLKE). Restored defensively: a save is
    // untrusted data, so malformed entries are dropped instead of crashing the
    // load, `turnsRemaining` is clamped to `termTurns`, and a v2 save (no loan
    // fields at all) resumes with no loans and no offer.
    loans: restoreActiveLoans((saved as unknown as { loans?: unknown }).loans),
    pendingLoanOffer: restorePendingLoanOffer(
      (saved as unknown as { pendingLoanOffer?: unknown }).pendingLoanOffer,
    ),
    // Per-source one-off attribution (MS-0MWBZDNH3006DXV7): restored
    // defensively — a save is untrusted data, so a malformed entry is dropped
    // and a missing/empty field loads with no accumulator (the closing then
    // falls back to the formula-only one-off tooltip). Legacy (pre-field)
    // saves carry nothing and stay byte-identical.
    _oneOffAttribution: restoreOneOffAttribution(
      (saved as unknown as { oneOffAttribution?: unknown }).oneOffAttribution,
    ),
  };

  // ── Competitive seat-config backfill (MS-0MUTU8ICD002I1MK AC5) ──
  // Legacy saves predate per-seat controller/strategy/difficulty fields;
  // default them so every loaded seat stays usable.
  if (state.players) {
    state.players = state.players.map((player) =>
      normalizeSeatConfig(player, state.config.difficultyName),
    );
  }

  // ── Competitive seat-colour backfill (F2 of MS-0MUWNTN8W006C7EF) ──
  // Legacy competitive saves predate the persisted per-seat colour. Re-derive
  // the deterministic assignment from the saved seed and fill only the gaps,
  // so a loaded seat always has a stable colour without clobbering one that
  // was saved. Single-player (one seat) needs no colour and stays untouched.
  if (state.players && state.players.length > 1) {
    const colours = state.players.some((player) => !player.colour)
      ? deriveSeatColours(state.players, state.numericSeed)
      : null;
    if (colours) {
      state.players = state.players.map((player) =>
        player.colour
          ? player
          : { ...player, colour: colours.get(String(player.playerId)) },
      );
    }
  }

  // ── Per-seat hand-capacity backfill (MS-0MV8PX4DV003LTFP) ──
  // Legacy competitive saves predate the per-seat `maxHandSize`; default any
  // seat missing the field to the base capacity (3) while preserved grown
  // values are left untouched, so the shared-`maxHandSize` behaviour is not
  // resurrected across a reload. Single-player (no seat records) is skipped.
  if (state.players) {
    state.players = state.players.map((player) =>
      typeof player.maxHandSize === 'number'
        ? player
        : { ...player, maxHandSize: BASE_HAND_CAPACITY },
    );
  }

  // ── Per-business employedStaff backfill (CG-0MU3BNO590066H75) ──────
  // Legacy saves and pre-feature in-memory states linked employed staff via
  // `staff.employedAtSlot` only. Backfill the per-business source of truth
  // (CG-0MTIOLY2A0092OT1 AC2) from those links when a business lacks the
  // array; new-format saves carry the array and keep it as serialized
  // (entries share the same data as the matching staffCards records).
  for (let i = 0; i < state.streetGrid.length; i++) {
    const card = state.streetGrid[i];
    if (!card) continue;
    if (!Array.isArray(card.employedStaff)) {
      card.employedStaff = (state.staffCards ?? []).filter(m => m.employedAtSlot === i);
    }
  }

  // ── Cross-seat staff employment repair (MS-0MWBCX7MS00960BH) ──────
  // Saves written before the staff-ownership gate (MS-0MWBB146L005SU31) can
  // hold a player's staff member employed at another seat's business — the
  // player paid the salary while the opponent's business gained the buff.
  repairCrossSeatStaffEmployment(state);

  // Restore the persistent-achievement bridge (F7, CG-0MUNC7FK5001T5CP). The
  // system is a runtime service and is never serialized; re-attach a fresh
  // one so loaded games keep unlocking achievements.
  attachMainStreetAchievements(state);

  return state;
}

/**
 * Releases player staff that a legacy save recorded as employed at another
 * seat's business (MS-0MWBCX7MS00960BH).
 *
 * Walks `state.staffCards` and, for every member whose `employedAtSlot` points
 * at a slot the *staff-owning* seat ({@link STAFF_OWNING_SEAT_ID}, the human
 * seat — staff are player-only in competitive play) does not own, releases the
 * member instead of leaving the invalid state in place (assumption A3 of
 * MS-0MWBB146L005SU31):
 *
 *  1. clears the member's `employedAtSlot` (the member stays in `staffCards`,
 *     i.e. remains the player's hired staff — it is not deleted);
 *  2. drops every reference to it from the businesses' `employedStaff` lists
 *     (the per-business employment source of truth, CG-0MTIOLY2A0092OT1), so
 *     the opponent's business immediately stops resolving its buffs; and
 *  3. appends one seat-attributed activity-log entry naming the member and the
 *     business, so the player sees why the member became unassigned.
 *
 * Ownership is read through {@link getSlotOwnerId} — the single shared
 * ownership predicate — never through a local owner comparison.
 *
 * Single-player is untouched: without `ownerTaggedGrid` the ownership gate is
 * a no-op everywhere, so there is nothing to repair and no log entry is
 * written (old saves load byte-identically).
 *
 * The repair is idempotent: a repaired state no longer carries an
 * `employedAtSlot` on the released member, so re-serialising and re-loading it
 * performs no write and appends no further log entry.
 *
 * @param state Loaded state (mutated in place).
 */
function repairCrossSeatStaffEmployment(state: MainStreetState): void {
  if (!state.ownerTaggedGrid) return;

  for (const member of state.staffCards ?? []) {
    const slotIndex = member.employedAtSlot;
    if (typeof slotIndex !== 'number') continue;
    if (getSlotOwnerId(state, slotIndex) === STAFF_OWNING_SEAT_ID) continue;

    const business = state.streetGrid[slotIndex];
    const businessName = business?.name ?? 'another seat';

    delete member.employedAtSlot;
    for (const card of state.streetGrid) {
      if (!card || !Array.isArray(card.employedStaff)) continue;
      card.employedStaff = card.employedStaff.filter(
        (employed) => employed.id !== member.id,
      );
    }

    addLog(
      state,
      STAFF_OWNING_SEAT_ID,
      `${member.name} was released from ${businessName} — staff cannot work for another seat.`,
      'neutral',
    );
  }
}
