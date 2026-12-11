/**
 * Main Street: Game State Type Definitions
 *
 * All interfaces, type aliases, and enums describing Main Street game state:
 * activity log entries, day phases, market, resource bank, game result,
 * competitive state, the aggregate `MainStreetState`, serialized form, and
 * setup options. No runtime logic — types only.
 *
 * Import graph: imports card/engine/rule-engine types plus type-only imports
 * from sibling Main Street modules; no State runtime module imports.
 *
 * @module
 */

import type { StreetCameraState } from './MainStreetMapView';
import type { ActiveEffect } from '@core-engine';
import type { AchievementSystem } from '@core-engine/AchievementSystem';
import type { EconomyLedger } from '@rule-engine/EconomyLedger';
import type {
  BusinessCard,
  CommunitySpaceCard,
  EventCard,
  UpgradeCard,
  StaffCard,
  IncidentBalanceState,
  SynergyType,
} from './MainStreetCards';
import type { StorylineOption, ActiveMainStreetPack } from './MainStreetCardsTypes';
import type { ActiveChallenge } from './MainStreetChallenges';
import type { GameConfig, DifficultyName } from './MainStreetDifficulty';
import type { OwnerOngoingCosts, OwnerRoundBalance, TurnOneOffAttribution } from './MainStreetEngineTypes';

export type LogEntryType = 'gain' | 'loss' | 'neutral' | 'turn-header';

/**
 * Structural action category used by the Summary tab to distinguish
 * player/AI-initiated actions from monetary summary rows and turn headers
 * (MS-0MWBWRITL0089GGJ).
 *
 * Every player- or AI-initiated action site sets this to a category name;
 * shared/turn-level entries leave it unset so the Summary tab's actions
 * section never picks them up.
 */
export type LogEntryActionType =
  | 'place-business'
  | 'hire-staff'
  | 'play-upgrade'
  | 'play-event'
  | 'move-to-hand'
  | 'sell'
  | 'lay-off'
  | 'close-card'
  | 'take-loan'
  | 'repay-loan'
  | 'complete-challenge'
  | 'other-action';

/**
 * A single entry in the game activity log.
 *
 * Stored in `MainStreetState.activityLog` and rendered by the UI
 * to give the player a history of what happened each turn.
 */
export interface LogEntry {
  /** The turn number when this entry was created. */
  turn: number;
  /** Human-readable summary of the action (one line). */
  text: string;
  /** Classification for UI color coding. */
  type: LogEntryType;
  /**
   * Structural action category — set on every player- or AI-initiated action
   * so the Summary tab's actions section can select by type rather than by
   * text matching (MS-0MWBWRITL0089GGJ). Absent for shared/turn-level entries
   * (headers, monetary summary rows, incident draw, market refresh, etc.).
   */
  actionType?: LogEntryActionType;
  /**
   * Acting seat's `playerId`, when the entry is attributable to a seat
   * (competitive mode). Absent for shared/turn-level entries and in
   * single-player, so single-player visuals are unchanged
   * (F3 of MS-0MUWNTN8W006C7EF).
   */
  seatId?: number;
  /**
   * Canonical seat label rendered as the entry prefix (`Player`, `AI 1`, ...).
   * Derived from `getSeatDisplayLabel` in `MainStreetAdjacencyOwner`.
   */
  seatLabel?: string;
  /**
   * Seat colour (hex) for the prefix, copied from the seat's persisted
   * `PlayerRecord.colour` so the log matches the rest of the UI.
   */
  seatColour?: string;
}

/**
 * Activity Log view filter (competitive mode): which entries to show.
 *
 * - `'all'` — every entry (the default).
 * - `'human'` — only the human seat's entries (labelled **You** in the UI).
 * - `'ai'` — every AI seat's entries, grouped into one bucket.
 *
 * Declared here (next to `LogEntry`) so the pure predicate module
 * (`MainStreetLogFilter`) and the scene/renderer share the single type.
 */
export type LogFilter = 'all' | 'human' | 'ai';
// ── Phase Types ─────────────────────────────────────────────

/**
 * The phases of a Main Street turn (simplified for walking skeleton).
 *
 * Single-player:
 *   WeekStart -> MarketPhase -> InvestmentResolution -> IncomePhase -> IncidentPhase -> EndCheck
 *   EndCheck -> WeekStart (next turn) | GameOver
 *
 * Competitive (CG-0MT5X3GMA007EG30 — Option A, shared day):
 *   MarketPhases ALTERNATE within the same shared day; the closing phases
 *   run ONCE after every active player has taken a MarketPhase. In code
 *   this is modelled as a per-day loop over PlayerRecord[] (N-player-ready;
 *   the current player is state.activePlayerId):
 *
 *            WeekStart
 *               |
 *       +-------+--------+
 *       |   activePlayerId = 0
 *       |   MarketPhase (player 0 acts, actionsRemaining consumed, may end)
 *       |   InvestmentResolution (per-owner if needed — sibling)
 *       +-------+--------+
 *               |  activePlayerId = 1 .. N-1 (repeat Market for each player)
 *       +-------+--------+
 *       |   MarketPhase (player 1) → ... → MarketPhase (player N-1)
 *       +-------+--------+
 *               |
 *           IncomePhase   (shared; per-owner income routed by slot owner)
 *           IncidentPhase (shared; face-down incidentDeck, shared balance)
 *           EndCheck      (shared; first-to-threshold — first player whose
 *                          per-owner score >= winThreshold wins; winnerId
 *                          stored as state.competitiveWinnerId; N=1 uses
 *                          the existing single-player end check)
 *               |
 *           WeekStart (next turn) | GameOver
 *
 * N=1 is identical to the legacy single-player sequence (one MarketPhase).
 * The shared day’s market/decks/incidentDeck remain single-owner and
 * unchanged (see createCompetitiveState). Diagrams here and in
 * MainStreetEngine.executeCompetitiveTurn are the canonical reference for
 * transition tests (tests/main-street/competitive-phase.test.ts).
 */
export type TurnPhase =
  | 'WeekStart'
  | 'MarketPhase'
  | 'InvestmentResolution'
  | 'IncomePhase'
  | 'IncidentPhase'
  | 'EndCheck';

/** All phases in order for the PhaseManager. */
export const PHASE_ORDER: readonly TurnPhase[] = [
  'WeekStart',
  'MarketPhase',
  'InvestmentResolution',
  'IncomePhase',
  'IncidentPhase',
  'EndCheck',
] as const;

// ── Market State ────────────────────────────────────────────

/** The face-up cards available for purchase (single-row market). */
export interface MarketState {
  /**
   * Single-row marketplace: exactly `MARKET_TOTAL_SLOTS` (3) cards,
   * always at least `MARKET_BUSINESS_MIN` business card, drawn within
   * "1–2 business, 0–1 upgrade, 0–1 event, 0–1 staff" bounds (CG-0MT3KZNQB0053K55).
   * Community-space cards count as business for the composition.
   */
  cards: (BusinessCard | CommunitySpaceCard | UpgradeCard | EventCard | StaffCard)[];
}

// ── Resource Bank ───────────────────────────────────────────

/** Player's resources: coins (currency) and reputation (score multiplier). */
export interface ResourceBank {
  coins: number;
  reputation: number;
}

// ── Game Result ─────────────────────────────────────────────

/** Possible game outcomes. */
export type GameResult = 'playing' | 'win' | 'loss';

/** Reason for game ending (or threshold continuation in endless mode). */
export type EndReason =
  | 'score_threshold'
  // Endless mode (CG-0MTIILU5V006GCN4): the score threshold was reached
  // with `config.endlessMode === true`. The winner is declared but play is
  // paused with an explicit opt-in to continue: `gameResult` is `'win'`
  // (or `'loss'` for a competitive AI win) while the offer is open. Accepting
  // it via `continueAfterThreshold` returns `gameResult` to `'playing'` and
  // keeps this marker so later EndChecks do not re-open the offer. Score
  // keeps accruing and the game only ends via the remaining conditions
  // (bankruptcy, reputation collapse, turn limit).
  | 'score_threshold_continue'
  | 'turn_limit_victory' // opt-in: only when a config sets maxTurns (CG-0MSLXJCHH001DLIO)
  | 'bankruptcy'
  | 'reputation_collapse'
  // Last-standing (MS-0MUVQRBVI0015AB2/F5): every AI opponent has been
  // eliminated, so the human is declared the winner but play is paused with
  // an explicit opt-in to continue solo. `gameResult` is `'win'` while the
  // offer is open; accepting it switches to `'last_standing_continue'`
  // (mirroring endless mode's `score_threshold_continue`).
  | 'last_standing'
  // Last-standing continuation: the player accepted the continue-solo offer;
  // `gameResult` returns to `'playing'` and scoring continues toward the
  // threshold.
  | 'last_standing_continue'
  | 'turn_exhaustion' // opt-in: only when a config sets maxTurns (CG-0MSLXJCHH001DLIO)
  | null;

// ── Competitive State (CG-0MT5X3GMA007EG30) ─────────────────

// ── Competitive seat configuration (MS-0MUTU8ICD002I1MK) ────

/** Who controls a competitive seat: a human or an AI. */
export type SeatController = 'human' | 'ai';

/**
 * AI strategy identifier for an AI-controlled competitive seat.
 *
 * Mirrors the `name` of the strategies in `MainStreetAiStrategy`
 * (`RandomStrategy`, `GreedyStrategy`, `BankingGreedyStrategy`).
 */
export type AiSeatStrategy = 'Random' | 'Greedy' | 'BankingGreedy';

/**
 * AI decision-policy difficulty for an AI-controlled competitive seat.
 *
 * Per producer decision Q3 (epic MS-0MUTTVR5K002ZDUP) this gates only the
 * opponent's decision policy; the shared economy keeps the player's global
 * difficulty.
 */
export type AiSeatDifficulty = DifficultyName;

/** All valid AI seat strategy identifiers. */
export const AI_SEAT_STRATEGIES: readonly AiSeatStrategy[] = [
  'Random',
  'Greedy',
  'BankingGreedy',
] as const;

/** All valid AI seat difficulties. */
export const AI_SEAT_DIFFICULTIES: readonly AiSeatDifficulty[] = [
  'Easy',
  'Medium',
  'Hard',
] as const;

/** Per-opponent seat configuration used when building a competitive game. */
export interface CompetitiveOpponentConfig {
  /** AI strategy for the seat. */
  strategy: AiSeatStrategy;
  /** AI decision-policy difficulty for the seat (Q3). */
  difficulty: AiSeatDifficulty;
}

/** Per-player record for competitive mode (N-player-ready). */
export interface PlayerRecord {
  /** Zero-based owner index; also the index into PlayerRecord[]. */
  playerId: number;
  /** Coins owned by this player. */
  coins: number;
  /** Reputation owned by this player. */
  reputation: number;
  /** Cards held in this player's hand. */
  hand: (BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard)[];
  /** Active staff cards owned by this player. */
  staffCards: StaffCard[];
  /**
   * Seat's daily action budget **excluding** the shared banked pool.
   * Reset at WeekStart to `1 + sum(staff actionsPerTurn)`;
   * `bindCompetitiveSeat` adds the shared `bankedActions` to derive the
   * effective `actionsRemaining`, and `restoreCompetitiveSeat` writes it back
   * as `actionsRemaining - bankedActions` (MS-0MUVUPWHD0032CU4).
   */
  actionBudget: number;
  /**
   * Seat's own maximum cards held in hand (base 3, expanded by the seat's own
   * staff `handSlotsAdded`).
   *
   * `bindCompetitiveSeat` copies it onto the shared working
   * `state.maxHandSize` and `restoreCompetitiveSeat` writes it back, so staff
   * bonuses apply only to the employing seat
   * (MS-0MV8PX4DV003LTFP). Set on every competitive seat by
   * `createCompetitiveState`; absent on legacy saves and in single-player
   * states, where the loader / setup default it to the base capacity (3).
   */
  maxHandSize?: number;
  /** Computed score for this player (updated each EndCheck). */
  score: number;
  /**
   * Who controls this seat. Set on every competitive seat created by
   * `createCompetitiveState`; absent on legacy saves (treated as `'human'`).
   */
  controller?: SeatController;
  /**
   * AI strategy for AI-controlled seats; absent on human seats and legacy
   * saves (`resolveSeatStrategy` defaults it to `'Greedy'`).
   */
  aiStrategy?: AiSeatStrategy;
  /**
   * AI decision-policy difficulty for AI-controlled seats; absent on human
   * seats and legacy saves (`resolveSeatDifficulty` defaults it to the global
   * `config.difficultyName`).
   */
  aiDifficulty?: AiSeatDifficulty;
  /**
   * Colour-blind-safe hex colour assigned to this seat for the run
   * (F2 of MS-0MUWNTN8W006C7EF — Identify different AI players).
   *
   * Set on every competitive seat by `createCompetitiveState` from the shared
   * Okabe–Ito palette (`MainStreetSeatColours`) and persisted through
   * save/load, so a seat keeps one colour for the whole game rather than
   * reshuffling on reload. Absent in single-player mode (a lone human seat
   * needs no colour assignment) and on legacy saves, where the loader
   * defensively re-derives it when more than one seat is present.
   */
  colour?: string;
  /**
   * Whether this seat has been eliminated from competitive play
   * (MS-0MUVQRBVI0015AB2). An eliminated seat is skipped in turn rotation and
   * AI action enumeration, and its owned businesses/community spaces are
   * closed (removed from `ownerTaggedGrid` and the street grid). Optional so
   * legacy saves load unchanged; absent is treated as `false`.
   */
  eliminated?: boolean;
}

/** A single street slot tagged with its owner. */
export interface OwnerTaggedSlot {
  /** Card occupying the slot, or null when empty. */
  card: BusinessCard | CommunitySpaceCard | null;
  /** Owner index of the occupying card, or null when empty/unowned. */
  ownerId: number | null;
}

/** Options for creating a competitive game. */
export interface CompetitiveStateOptions extends MainStreetSetupOptions {
  /** Number of players (N >= 1); each gets a PlayerRecord. Must be >= 1. */
  playerCount: number;
  /**
   * Per-opponent seat configuration for AI seats 1..playerCount-1. When
   * provided, its length must equal `playerCount - 1`. Omit for the legacy
   * N=1 path or when all AI seats should use the default config.
   */
  opponents?: CompetitiveOpponentConfig[];
}

// ── Game-mode selection (MS-0MUTTVR5K002ZDUP) ───────────────

/** Top-level game mode chosen at start. */
export type GameMode = 'single-player' | 'competitive';

/** Options shared by both mode selections. */
export interface GameModeSelectionBase extends MainStreetSetupOptions {
  /** The chosen game mode. */
  mode: GameMode;
}

/** Single-player selection: no AI opponents. */
export interface SinglePlayerModeSelection extends GameModeSelectionBase {
  mode: 'single-player';
}

/** Competitive selection: at least one AI opponent. */
export interface CompetitiveModeSelection extends GameModeSelectionBase {
  mode: 'competitive';
  /** Per-opponent configuration; at least one entry required. */
  opponents: CompetitiveOpponentConfig[];
}

/** A start-of-game selection passed to `createStateFromModeSelection`. */
export type GameModeSelection = SinglePlayerModeSelection | CompetitiveModeSelection;

// ── Per-turn stat history (MS-0MVAMU6OM008GJPV) ─────────────

/**
 * One snapshot of the run's economy at the end of a completed turn.
 *
 * Recorded once per turn by the shared closing tail (see
 * `recordTurnStats` in `MainStreetEngineTurnClosing.ts`) and rendered by the
 * Game Over overlay's stats column. `profit` is the turn's net coin delta,
 * measured against the `weekStartCoins` day-start snapshot using the same
 * definition as the per-turn net summary row (`appendTurnNetRow`).
 */
export interface TurnStatSnapshot {
  /** The 1-based turn number this snapshot summarises. */
  turn: number;
  /** Coins at the end of the turn (`resourceBank.coins`). */
  coins: number;
  /** Reputation at the end of the turn (`resourceBank.reputation`). */
  reputation: number;
  /** Score at the end of the turn (`finalScore`). */
  score: number;
  /** The turn's net coin delta (`coins − weekStartCoins`). */
  profit: number;
  /** Non-null entries in `streetGrid` at the end of the turn. */
  businesses: number;
  /** Active staff cards (`staffCards.length`) at the end of the turn. */
  staff: number;
}

// ── Main Street State ───────────────────────────────────────

/**
 * Complete game state for Main Street.
 *
 * This is the single source of truth for the game's current state.
 * All game logic operates on and returns this state.
 */
export interface MainStreetState {
  /** Runtime configuration derived from the selected difficulty preset. */
  config: GameConfig;
  /**
   * Current turn number (1-based). Unbounded unless `config.maxTurns` is
   * explicitly set (default presets impose no turn limit —
   * CG-0MSLXJCHH001DLIO).
   */
  turn: number;
  /** Current calendar week (1–52). Chosen at setup from the allowed set (CG-0MTT0K9RX0004QTE). */
  week: number;
  /** Current calendar year (>=1). Increments when week wraps 52→1. */
  year: number;
  /** Current phase within the turn. */
  phase: TurnPhase;
  /**
   * The street grid — world-indexed flat array of world slots. Each street owns
   * its own ten plots, so the array is `worldSlotCount(cols,rows)` long
   * (see MainStreetAdjacency.worldSlotCount). For 1×1 this is the legacy
   * 10-slot linear grid. Indexed by world order, not per-street slot index;
   * use toWorldPosition/fromWorldPosition for mapping.
   */
  streetGrid: (BusinessCard | CommunitySpaceCard | null)[];
  /** World grid dimensions (cols × rows of 5×2 street cells). Null/omitted → 1×1 legacy (10 slots). Max 5×5. */
  streetGridCols: number;
  streetGridRows: number;
  /** Street-map camera state (zoom + pan). Serialised for checkpoint/save. */
  streetCamera: StreetCameraState;
  /** Face-up cards available for purchase. */
  market: MarketState;
  /** Player resources. */
  resourceBank: ResourceBank;
  /** Shared EconomyLedger for resource mutation (synced with resourceBank). */
  ledger: EconomyLedger;
  /**
   * Coins at the start of the current turn (day-start snapshot). Used to
   * compute the per-turn net summary row in the activity log; must survive
   * save/load so the resumed turn's net is computed against the snapshot
   * taken when the turn began (CG-0MT5W7UJJ0065MEZ AC3).
   */
  weekStartCoins: number;
  /** Reputation at the start of the current turn (day-start snapshot). */
  weekStartRep: number;
  /** Score at the start of the current turn (day-start snapshot). */
  weekStartScore: number;
  /**
   * Per-turn economy history, one {@link TurnStatSnapshot} per completed turn
   * (MS-0MVAMU6OM008GJPV). Recorded from the shared end-of-turn closing tail,
   * keyed by `turn` so a repeat call for the same turn appends nothing. Never
   * mutated by the UI; persisted by `MainStreetStateSerialize` with a legacy
   * `[]` fallback.
   */
  turnStatsHistory: TurnStatSnapshot[];
  /** Remaining cards in each deck (draw from end = top). */
  decks: {
    business: BusinessCard[];
    communitySpace: CommunitySpaceCard[];
    event: EventCard[];
    upgrade: UpgradeCard[];
    /** Staff cards pool, drawn into the market row like other families (CG-0MT3KZNQB0053K55). */
    staff: StaffCard[];
  };
  /** Discard piles for each deck (cards removed from markets are placed here). */
  discards: {
    business: BusinessCard[];
    communitySpace: CommunitySpaceCard[];
    event: EventCard[];
    upgrade: UpgradeCard[];
    /** Laid-off/cycled staff cards, available again on next refill (CG-0MT3KZNQB0053K55). */
    staff: StaffCard[];
  };
  /** IDs of completed challenges. */
  challengesCompleted: string[];
  /**
   * Active challenges for this run. Evaluated after **every** action
   * (CG-0MU37CKRR008252I), with the end-of-turn EndCheck retained as a safety
   * net for completions caused by the closing phases (Income / Incident).
   */
  activeChallenges: ActiveChallenge[];
  /** Face-down incident deck: cards are popped from the top (end of array) at end-of-turn. */
  incidentDeck: EventCard[];
  /**
   * The run's selected storyline (arc) ids, chosen at setup from the
   * dedicated seeded arc-pool stream (MS-0MWZ7C3I7005JYQO).
   *
   * Selection decides **which** town arcs the run can tell, never when: only
   * the selected arcs' opening cards are shuffled into `incidentDeck`, so an
   * arc still opens in whatever week its card is drawn. Persisted so
   * save/load, replay and the ledger read the same set; empty when the content
   * offers no selectable arc (e.g. the fixed tutorial deck).
   */
  storylinePool: string[];
  /**
   * Live storyline threads for this run (MS-0MWZ7C4HQ001STL4): one record per
   * arc that has opened. A thread opens when one of its arc's cards is drawn
   * (draw-determined, never scheduled), advances one fuse step per week tick
   * by pure arithmetic, and on expiry supplies the week's incident through the
   * existing pending-choice pause.
   *
   * Always an array in the runtime state (empty when no arc has opened); a
   * legacy save without the field loads with an empty list, preserving the
   * shipped behaviour.
   */
  storylineThreads: StorylineThread[];
  /**
   * Run-scoped perks and burnout debuffs (MS-0MWZ7C7WH00578YD). One record per
   * arc and kind, persisted so income/reputation modifiers and visibility
   * survive save/load and undo. Optional/additive: a pre-payoff save loads
   * with none active, preserving the shipped behaviour.
   */
  runPayoffs?: RunPayoffRecord[];
  /**
   * Runtime-mutable incident-draw balance: repeat-spacing window, streak
   * limit, and the recent-draw history needed to enforce them. Limits can be
   * adjusted mid-session via `setIncidentBalanceLimits`; changes affect
   * subsequent draws only.
   */
  incidentBalance: IncidentBalanceState;
  /** Current game result. */
  gameResult: GameResult;
  /** Reason the game ended (null while playing). */
  endReason: EndReason;
  /** Computed final score (updated each EndCheck or at game over). */
  finalScore: number;
  /** The seed string used for this game. */
  seed: string;
  /** Numeric seed derived from the seed string (used for restore). */
  numericSeed: number;
  /** Number of RNG draws consumed so far (used for deterministic restore). */
  rngCalls: number;
  /** The RNG function for this game (seeded, deterministic). */
  rng: () => number;
  /** Chronological log of game activities for the UI activity log panel. */
  activityLog: LogEntry[];
  /** Active duration-based modifiers (e.g. Flu outbreak income reduction). */
  activeEffects: ActiveEffect[];
  /** Cards held in the player's hand (not placed on tableau). Any mix of business, event, and upgrade cards. */
  hand: (BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard)[];
  /**
   * Shared working hand capacity: the maximum number of cards the player can
   * hold in hand (default 3, expanded by staff cards).
   *
   * In competitive play this is the **acting seat's** capacity: it is copied
   * from the seat's own `PlayerRecord.maxHandSize` by `bindCompetitiveSeat`
   * and written back by `restoreCompetitiveSeat`, so staff hand-slot bonuses
   * apply only to the employing seat (MS-0MV8PX4DV003LTFP). Single-player
   * games use this shared field directly.
   */
  maxHandSize: number;
  /** Discard pile for cycled and sold cards (unified discard pool). */
  discardPile: BusinessCard[];
  /**
   * Active staff cards providing hand capacity bonuses. In competitive play
   * this holds the **acting seat's** staff (bound per seat, mirroring
   * `maxHandSize`); single-player games use it directly.
   */
  staffCards: StaffCard[];
  /**
   * Tracks which street grid slots have been sold. Length = GRID_SIZE.
   * true = card in this slot has been sold (no income/reputation for itself,
   * but still acts as a synergy anchor — its neighbours retain synergy bonuses
   * and same-type penalties as if the card were active).
   * false = card is active (default).
   */
  soldSlots: boolean[];
  /**
   * Remaining actions the player can take this turn.
   * Resets at WeekStart to 1 + sum(actionsPerTurn for employed staff) + bankedActions.
   */
  actionsRemaining: number;
  /**
   * Unused base actions banked from previous days (capped at 2).
   * Composed into the daily budget at WeekStart. Staff-derived actions
   * (e.g. Manager/Director/Executive/General Manager +1) are never banked —
   * only the base action
   * banks each day. (CG-0MT3IOPZB005LNAR)
   */
  bankedActions: number;
  /**
   * Staff peek gate (CG-0MSXOW6GN008ZSMN): whether the once-per-turn peek
   * at the top of the incident deck has already been used this turn.
   * Reset to false at WeekStart.
   */
  peekUsedThisTurn: boolean;
  /**
   * Staff peek skill (CG-0MSXOW6GN008ZSMN): the top incident-deck card
   * revealed by the most recent peek action. The scene reads it to render
   * the face-up reveal, then clears it. Null when no peek is pending.
   * Never resolved — the card stays on top of the face-down deck.
   */
  revealedPeekedCard: EventCard | null;
  /**
   * Community Favour gate (CG-0MSTOATDQ005XDET): whether the once-per-turn
   * resource exchange has already been used this turn.
   * Reset to false at WeekStart.
   */
  favourUsedThisTurn: boolean;
  /**
   * Same-week Investment event composite (CG-0MTFWBNL30043ZBM): ID of the
   * event card just moved from the market to hand this week. Playing that
   * same card later this week is free (move+play = 1 action total). Cleared
   * at WeekStart / after play / on undo.
   */
  justMovedEventCardId: string | null;
  /**
   * Tracks the upgrade card moved to hand this turn for same-week composite
   * detection (CG-0MT3IYSRL001VVUP). When an upgrade is moved to hand via
   * `move-to-hand`, this is set to its cardId; `play-upgrade-from-hand` then
   * checks if the playing card matches — if so, the action is free (no
   * additional action consumed). Cleared after the composite play or on
   * WeekStart.
   */
  justMovedUpgradeCardId?: string | null;
  /**
   * Whether a business or community-space card has been placed onto the
   * street grid this turn (CG-0MTIOCBH400970OB). Gates `evt-grand-opening`
   * (Grand Opening Sale) play: the event can only be played from hand on a
   * turn where a business was placed. Set to true whenever a card is
   * placed on `streetGrid` (via `purchaseBusiness`, `playBusinessFromHand`,
   * or `buyAndPlaceBusiness`); reset to false at `WeekStart`.
   */
  businessPlacedThisTurn?: boolean;
  /**
   * The synergy types of the most recently placed business/community-space
   * card this turn (MS-0MVCS1NOH0074YY2). Drives the dynamic Grand Opening
   * payoff: which synergy was "opened" (placed) this turn. Set by the same
   * three placement paths that arm `businessPlacedThisTurn` (purchaseBusiness,
   * playBusinessFromHand, buyAndPlaceBusiness); null/undefined when nothing
   * has been placed since the last `WeekStart`.
   */
  placedSynergiesThisTurn?: SynergyType[] | null;
  /**
   * Number of market research (re-roll) actions taken so far this turn
   * (MS-0MTR6ZRF5007PWNZ). Drives the escalating refresh cost — the first
   * re-roll costs `REFRESH_MARKET_COST` (500), each subsequent one 250 more —
   * and is reset to 0 at `WeekStart` alongside the other per-turn gates.
   * Participates in undo snapshots and save/load serialization.
   */
  marketRefreshesThisTurn: number;
  /**
   * Investor free market re-roll gate (MS-0MTISBYLS009936W): whether the
   * once-per-turn, coin-free, action-free market re-roll granted by an
   * employed Investor has already been used this turn. Reset to false at
   * `WeekStart` alongside `peekUsedThisTurn` / `favourUsedThisTurn`. Multiple
   * employed Investors still grant a single free re-roll (the flag is global,
   * not per-card). Serialized by `MainStreetStateSerialize`.
   */
  investorFreeRerollUsedThisTurn: boolean;
  // ── Competitive mode (CG-0MT5X3GMA007EG30) ─────────────────
  /** Per-player records; undefined in single-player mode. */
  players?: PlayerRecord[] | null;
  /** Owner-tagged street grid; undefined in single-player mode. */
  ownerTaggedGrid?: OwnerTaggedSlot[];
  /** Number of players; 1 in single-player mode is implicit when players is undefined. */
  playerCount?: number;
  /** Active player within the shared day (index into players[]). 0 in single-player. */
  activePlayerId?: number | null;
  /** Winning player in competitive mode (first-to-threshold). null while playing or in single-player. */
  competitiveWinnerId?: number | null;
  /**
   * Pending staff applicant for the current day (CG-0MSTOATDU006UGAX).
   * Populated during WeekStart when the applicant trigger fires and a business
   * has a free employment slot. The scene renders the applicant overlay and
   * resolves it via hireStaffApplicant or declineStaffApplicant.
   * Cleared on hire, decline, or at the next WeekStart.
   */
  pendingApplicant: PendingApplicant | null;
  /** Suppresses the staff-applicant trigger at WeekStart (CG-0MSTOATDU006UGAX: tutorial/headless). */
  suppressApplicant?: boolean;
  /**
   * Dev-only: forces a staff applicant to appear every day start, bypassing
   * the RNG roll (CG-0MTY9PB51008OG5A). Must still satisfy the eligible-
   * business constraint. Not serialized in save/load.
   */
  forcedStaffApplicant?: boolean;
  /**
   * Dev-only: when true, sets every seat's coin balance to
   * 2000 at turn start and immediately on activation
   * (MS-0MWNK8I6C001Q637). Not serialized in save/load.
   */
  debugInfiniteMoney?: boolean;
  /**
   * Pending dual-choice incident event (CG-0MTSHG8RP008E128).
   *
   * Populated when `resolveIncident()` draws an incident whose card compiles
   * to a non-empty option list (a CSV `options` encoding or a registered
   * option list). The event's effect is DEFERRED — `resolveIncident`
   * returns null and `processEndOfTurn` pauses before EndCheck with
   * `TurnResult.choicePending === true`. The scene presents the option dialog
   * and resolves via {@link resolveEventChoice} (typed field per
   * producer decision 2026-09-08 Q3 — NOT the `(state as any)` precedent).
   *
   * Cleared when the choice is resolved and the deferred closing phases run.
   * Serialized/restored by save/load so an unresolved choice survives a save.
   */
  pendingEventChoice: PendingEventChoice | null;
  /**
   * Pending piggyback decisions raised by the most recent eligible organiser
   * event played in competitive mode (F3 of epic MS-0MUYC47EL005Z69H).
   *
   * Populated by {@link raisePiggybackDecisions} after the acting player's
   * event effects resolve (N>=2 only): one unresolved entry per OTHER
   * non-eliminated seat, in seat order. Each seat independently chooses to
   * join fully (pay 150% of the acting player's paid cost, earn 100%) or keep
   * the automatic 50% free-ride. Resolving the last entry clears the field.
   *
   * The shared closing pauses while a set is unresolved (`TurnResult
   * .piggybackPending === true`) so the acting player's resolution always
   * completes first and no piggyback share is silently dropped. Serialized by
   * save/load (null default for older saves) so an unresolved set survives a
   * save/load round-trip.
   */
  pendingPiggyback: PendingPiggyback | null;
  /**
   * Active bank loans (Bank Loans epic MS-0MVL6DZI0000F6CG), one entry per
   * borrowing seat at most. Empty for pre-loan saves and for games with
   * `config.loansEnabled === false`. Serialized by `MainStreetStateSerialize`
   * with an empty-list default on load.
   */
  loans: ActiveLoan[];
  /**
   * Loan offer awaiting a seat's Accept/Decline decision (bailout flow, raised
   * by MS-0MVPWS9L9001PVXG). Null when no offer is open; while it is set the
   * borrower cannot take a second loan through `takeLoan`.
   */
  pendingLoanOffer: PendingLoanOffer | null;
  /**
   * Per-seat, per-turn bailout guard (MS-0MVPWS9L9001PVXG, extended to every
   * competitive seat by MS-0MVPWSAMH005LV9R): records each seat and turn on
   * which a bankruptcy loan offer was raised, so a declined offer cannot be
   * re-raised by a later evaluation in the same turn (no offer loop) while
   * other seats can still be offered theirs in the same turn.
   * Transient — never serialized; a save/load round-trip resets it, which is
   * safe because an unresolved offer itself is serialized in
   * `pendingLoanOffer`.
   */
  _bailoutOffered?: Array<{ ownerId: number; turn: number }> | null;
  /**
   * Transient buffer of challenge IDs completed by the most recent
   * per-action evaluation (CG-0MU37CKRR008252I). Reset to `[]` at the start
   * of every `executeAction` call and populated by
   * `evaluateChallengesAfterAction`. The interactive scene reads it to fire
   * immediate celebration VFX/SFX; the closing EndCheck skips challenges
   * already flagged completed, so nothing is reported twice. Never
   * serialized (transient presentation state).
   */
  _newlyCompletedThisAction?: string[];
  /**
   * Transient day-start wallet snapshot per seat (MS-0MVRNW26W0070CP0).
   *
   * Captured by `executeCompetitiveWeekStart` before any seat's MarketPhase
   * runs, so the competitive round ledger can measure each seat's net change
   * against the same day-start baseline the single-player ledger uses
   * (`weekStartCoins` / Rep / Score) — including that seat's own MarketPhase
   * spending. Keyed by `PlayerRecord.playerId`. Never serialized and never
   * read by the economy: a closing reached without a day start falls back to
   * the pre-closing wallet snapshot.
   */
  _competitiveSeatDayStart?: Map<number, OwnerRoundBalance> | null;
  /**
   * Transient accumulator for the competitive round ledger
   * (MS-0MVRNV9Y8008IKGK).
   *
   * Set by `resolveCompetitiveClosingPhases` when the shared closing's income
   * phase captures each seat's per-phase income, and consumed by
   * `finishCompetitiveClosingTail` to surface `TurnResult.playerRoundLedger`.
   * Keeping it on the state is what lets the **deferred dual-choice resume**
   * finish the ledger: the resume re-enters the closing tail without the
   * original result, but still needs each seat's day-start balance and the
   * incident deltas routed before the pause. Never serialized and never read
   * by the economy — it holds reporting data only.
   */
  _competitiveRoundLedger?: {
    /** Shared day being closed. */
    turn: number;
    /** Per-seat values captured before the closing's economy ran. */
    seats: Array<{
      ownerId: number;
      incomeByPhase: { base: number; synergy: number; reputation: number; events: number };
      incomeTotal: number;
      /**
       * Day-start wallet baseline for the net rows: the `_competitiveSeatDayStart`
       * entry when the day started through `executeCompetitiveWeekStart`,
       * otherwise the seat wallet captured at the top of the closing
       * (MS-0MVRNW26W0070CP0).
       */
      dayStart: OwnerRoundBalance;
      /**
       * Reputation the income phase credited to this seat
       * (`OwnerIncomeResult.income.repDelta`), so the ledger can attribute the
       * reputation residual to the one-off row (MS-0MVRNW26W0070CP0).
       */
      incomeRepDelta: number;
      /**
       * Ongoing expenses actually charged to the seat, split by category
       * (MS-0MVRNVHJ50095N9Y) — the value `applyCompetitiveOngoingCosts`
       * returned for this owner. Reporting data only.
       */
      ongoingCosts: OwnerOngoingCosts;
      /** The seat's share of the resolved incident's coin delta. */
      incidentCoinChange: number;
      /** The seat's share of the resolved incident's reputation delta. */
      incidentRepChange: number;
    }>;
  } | null;
  /**
   * Transient per-source one-off attribution accumulator
   * (MS-0MWBZDNH3006DXV7), keyed by owner id.
   *
   * Every MarketPhase / closing source that moves coins or reputation outside
   * the income, ongoing-cost and incident categories records its own signed
   * delta here (via `recordOneOffAttribution`), so the one-off row of the
   * Turn Summary can explain itself per source instead of presenting a bare
   * residual. Single-player seats use `activePlayerId ?? 0` — the shared
   * wallet's seat — matching the ledger's own `'0'` owner key.
   *
   * Presentation data only: never read by the economy, never writes a wallet,
   * consumes no RNG. Serialised (checkpoint-safe) so a mid-turn save/load
   * preserves the captured sources for the closing; reset to `null` at each
   * WeekStart via `resetOneOffAttribution` so one day's sources can never
   * leak into the next day's row.
   */
  _oneOffAttribution?: Map<number, TurnOneOffAttribution> | null;
  /**
   * Persistent-achievement bridge (F7, CG-0MUNC7FK5001T5CP). When set,
   * `MainStreetChallenges.evaluateChallenges` forwards each newly completed
   * challenge to `onChallengeCompleted(...)`, unlocking the mapped Steam
   * achievement exactly once per run. The system is a runtime service (it
   * holds an `AchievementSink`), so it is never serialized — save/load
   * re-attaches a fresh system with the launcher-provided persistence.
   */
  achievementSystem?: AchievementSystem | null;
}

// ── Bank loans (Bank Loans epic MS-0MVL6DZI0000F6CG) ────────

/**
 * One option on the configured bank-loan menu (`config.loanOptions`).
 *
 * The menu is pure configuration data (producer decision Q2 = B, "a choice
 * among options"): every seat in a run chooses from the same list and
 * re-balancing is a config edit, not a code change.
 */
export interface LoanOption {
  /** Coins credited to the borrower's wallet immediately. */
  readonly principal: number;
  /** Number of turns over which the loan is repaid. */
  readonly termTurns: number;
}

/**
 * A loan held by one seat (at most one per `ownerId` — producer decision
 * Q1 = A). Created by `takeLoan` (or, later, by accepting a bailout offer)
 * and retired by the per-turn repayment pass once `turnsRemaining` hits 0.
 *
 * All money fields are pre-computed integers from `MainStreetLoans` so the
 * closing sequence never re-derives (or drifts from) the repayment maths.
 */
export interface ActiveLoan {
  /**
   * Owner index of the borrowing seat, using the shared owner-id convention
   * (`state.activePlayerId ?? 0`), matching `PlayerRecord.playerId` and the
   * `ownerTaggedGrid`/activity-log seat ids.
   */
  ownerId: number;
  /** Principal credited when the loan was taken. */
  principal: number;
  /** Total to repay over the whole term (`round(principal × (1 + rate))`). */
  totalRepayment: number;
  /** Fixed deduction per turn (`round(totalRepayment / termTurns)`). */
  perTurnRepayment: number;
  /** Payments still due; starts at `termTurns` and decrements each closing. */
  turnsRemaining: number;
  /** Term of the loan in turns (constant, retained for reporting). */
  termTurns: number;
  /** Turn on which the loan was taken (activity/audit trail). */
  takenOnTurn: number;
}

/**
 * A loan offer awaiting the borrower's decision (bailout flow).
 *
 * Not raised by this slice — it is carried here so loan validation can
 * refuse a second loan while an offer is unresolved, and so the bailout
 * slice (MS-0MVPWS9L9001PVXG) has a typed `state.pendingLoanOffer` field to
 * populate instead of an `(state as any)` precedent.
 */
export interface PendingLoanOffer {
  /** Owner index of the seat that must decide. */
  ownerId: number;
  /** Why the offer was raised. Only the bankruptcy bailout exists so far. */
  reason: 'bankruptcy';
  /** The options the seat may choose from (the configured loan menu). */
  options: LoanOption[];
  /**
   * Coins needed to reach zero at the closing that raised the offer
   * (`max(0, -coins)` on the very balance the bankruptcy test used), so the
   * dialog can state how far short the seat is (MS-0MVZC1DAS001C8LF).
   *
   * A **snapshot** taken when the offer is raised, never recomputed: on the
   * deferred-mutation path the turn's deltas are still un-applied when the
   * dialog renders, so a live re-read would show the wrong figure.
   *
   * Optional and additive (no save schema bump): a v2/v3 save whose offer
   * predates this field restores without it and the dialog shows the figure as
   * unknown rather than inventing one.
   */
  shortfall?: number | null;
}

/**
 * A staff applicant triggered at WeekStart, awaiting the player's hire or
 * decline decision (CG-0MSTOATDU006UGAX).
 */
export interface PendingApplicant {
  /** The staff card template offered to the player. */
  card: StaffCard;
  /** Street-grid slot index where the business has a free employment slot. */
  targetSlotIndex: number;
}

/**
 * Lifecycle of one open storyline thread (MS-0MWZ7C4HQ001STL4).
 *
 * - `open` — the arc has opened and its fuse is running.
 * - `beat_due` — the fuse has run out; the arc's next beat takes the week's
 *   incident slot (immune to the ordinary draw and its avert rolls).
 * - `resolved` — the arc was defused before its fuse expired (priced
 *   interventions land in a later slice).
 * - `burned_out` — the fuse expired and the beat fired; the arc is over.
 */
export type StorylineThreadStatus = 'open' | 'beat_due' | 'resolved' | 'burned_out';

/**
 * Whether a run payoff is a reward (clean resolution) or a scar (burnout).
 *
 * MS-0MWZ7C7WH00578YD: the only two payoff kinds. Neither adds a loss path or
 * a score term — a perk/debuff is felt through income and reputation.
 */
export type RunPayoffKind = 'perk' | 'debuff';

/**
 * Declarative income shape: multiplies the income of one street row.
 *
 * `row === null` means the whole street, so shipped content can express a
 * street-wide perk/scar without a per-arc code path. Magnitudes are always
 * named constants (reputation is score), never inline literals.
 */
export interface RunPayoffIncomeShape {
  readonly type: 'income-multiplier';
  /** Street row the modifier applies to, or `null` for the whole street. */
  readonly row: number | null;
  /** Income multiplier (e.g. `1.1` for a perk, `0.9` for a scar). */
  readonly multiplier: number;
}

/** Declarative reputation shape: a flat reputation change applied each week. */
export interface RunPayoffReputationShape {
  readonly type: 'reputation-per-week';
  /** Signed reputation change applied once per week tick. */
  readonly amount: number;
}

/** Declarative grant shape: free storyline interventions (no action spent). */
export interface RunPayoffFreeInterventionShape {
  readonly type: 'free-intervention';
  /** Number of free interventions granted. */
  readonly grants: number;
}

/**
 * One declarative payoff shape (MS-0MWZ7C7WH00578YD AC6).
 *
 * Adding a new payoff is adding data (a {@link RunPayoffRecord} shape), not a
 * switch per arc: the engine interprets these three shapes generically.
 */
export type RunPayoffShape =
  | RunPayoffIncomeShape
  | RunPayoffReputationShape
  | RunPayoffFreeInterventionShape;

/**
 * One persisted run-scoped payoff (MS-0MWZ7C7WH00578YD).
 *
 * A clean arc resolution grants exactly one `perk`; a fuse expiry applies
 * exactly one `debuff`. Records are keyed by arc + kind, so resolving an arc a
 * second time can never stack a second copy of the same payoff.
 */
export interface RunPayoffRecord {
  /** Stable identity: `${arcId}:${kind}` (one payoff per arc per kind). */
  readonly id: string;
  /** The arc's `storylineId` (e.g. `storyline-tax`). */
  readonly arcId: string;
  /** Human-readable arc title (journal narration). */
  readonly arcTitle: string;
  /** Perk or debuff. */
  readonly kind: RunPayoffKind;
  /** Declarative effect shape. */
  readonly shape: RunPayoffShape;
  /** Week the payoff was granted. */
  readonly appliedWeek: number;
  /** Turn the payoff was granted. */
  readonly appliedTurn: number;
  /**
   * First turn the payoff takes effect. Always `appliedTurn + 1`, so a payoff
   * can never retroactively change the turn that produced it (AC1: applied
   * from the following week).
   */
  readonly effectiveFromTurn: number;
  /** Remaining free-intervention grants (`free-intervention` shape only). */
  usesRemaining?: number;
}

/**
 * One persisted storyline thread: the run-scoped record of an arc that has
 * opened (MS-0MWZ7C4HQ001STL4).
 *
 * Opening stays draw-determined: a thread is created when one of its arc's
 * cards is drawn, and its `openedWeek` is the week of that draw. The fuse then
 * advances by arithmetic only (one step per week tick, never consuming RNG).
 */
export interface StorylineThread {
  /** The arc's `storylineId` (e.g. `storyline-tax`). One thread per arc. */
  id: string;
  /**
   * Current stage label: `warning` while the fuse has weeks left, `crisis` in
   * the final week and after the deadline. Derived, but persisted so the
   * ledger and save/load read the same label the engine produced.
   */
  stage: string;
  /** Week the arc opened (the week its opening card was drawn). */
  openedWeek: number;
  /** Fuse length in weeks (documented default in the threads module). */
  fuseLength: number;
  /** Whole weeks elapsed since opening; one step per week tick. */
  weeksElapsed: number;
  /** Lifecycle status (see {@link StorylineThreadStatus}). */
  status: StorylineThreadStatus;
  /** Outcome label once the thread is closed (e.g. the chosen beat option). */
  outcome?: string;
}

/**
 * A dual-choice incident event awaiting the player's Accept / Reject decision
 * (CG-0MTSHG8RP008E128). Stored as a typed field on `MainStreetState`
 * (`pendingEventChoice`) so it survives save/load and undo of the choice.
 */
export interface PendingEventChoice {
  /** The choice event drawn from the incident deck (effect deferred). */
  event: EventCard;
  /**
   * The chosen option's label token, once made; null while the dialog is
   * showing. F3 (MS-0MV8KQL820077BOS AC3): the label IS the token — the
   * legacy lowercase 'accept'/'reject' tokens were removed. Legacy two-way
   * cards therefore store 'Accept' / 'Reject' (their compiled labels);
   * generalised storylines store the full authored label (e.g.
   * 'Investigate the ledger').
   */
  chosenOption: string | null;
  /** False while the dialog is pending; true after the choice is applied. */
  resolved: boolean;
  /**
   * Runtime snapshot of the compiled option list, captured when the
   * choice is drawn (`createPendingStorylineChoice`).  Callback `condition`s
   * are evaluated once, at draw time, and the resulting list is frozen: the
   * player selects from this snapshot at resolution time, so mutating state
   * between draw and resolution cannot change the presented options.
   *
   * Since F3 (MS-0MV8KQL820077BOS AC4) the snapshot's data fields (label,
   * candidate sets, effect policy) are carried through save/load and
   * undo/redo so an arbitrary option list round-trips without loss. Callback
   * functions (`condition` / `successorResolver`) are runtime-only: they are
   * kept by reference in memory snapshots and dropped from saved data (the
   * presenter-visible list itself is never lost).
   */
  options?: StorylineOption[];
}

/**
 * One seat's pending piggyback decision (F3 of epic MS-0MUYC47EL005Z69H).
 * Held on {@link PendingPiggyback} in seat order; each entry resolves
 * independently.
 */
export interface PendingPiggybackDecision {
  /** Owner index of the seat that must decide (never the acting seat). */
  seatId: number;
  /** The organiser event the acting seat played. */
  event: EventCard;
  /**
   * Cost the acting player ACTUALLY paid for the event (after any acting-seat
   * discounts) — the 150% join-fully baseline (epic Q2/Q3).
   */
  paidCost: number;
  /**
   * True when the seat chose to join fully, false when it kept the free-ride,
   * and null while the decision is still pending.
   */
  chosenJoin: boolean | null;
  /** True once the seat's tier (join-fully or free-ride) has been applied. */
  resolved: boolean;
}

/**
 * The set of pending piggyback decisions raised by one eligible organiser
 * event play (F3 of epic MS-0MUYC47EL005Z69H). Stored as the typed
 * `state.pendingPiggyback` field so it survives save/load and undo.
 */
export interface PendingPiggyback {
  /** Owner index of the seat that played the organiser event. */
  actingSeatId: number;
  /** The organiser event the acting seat played. */
  event: EventCard;
  /** Cost the acting player actually paid (150% join-fully baseline). */
  paidCost: number;
  /** One unresolved entry per other active seat, in seat order. */
  decisions: PendingPiggybackDecision[];
}

export interface MainStreetSerializedState {
  config: GameConfig;
  turn: number;
  week: number;
  year: number;
  phase: TurnPhase;
  streetGrid: (BusinessCard | CommunitySpaceCard | null)[];
  /** World grid dimensions for save/load (see MainStreetState). */
  streetGridCols: number;
  streetGridRows: number;
  /** Street-map camera state (zoom + pan). Defaults to {zoomLevel:1, focusX:0, focusY:0} for legacy. */
  streetCamera: StreetCameraState;
  market: MarketState;
  resourceBank: ResourceBank;
  /** Day-start coin snapshot for the per-turn net summary row (see MainStreetState). */
  weekStartCoins: number;
  /** Day-start reputation snapshot for the per-turn net summary row. */
  weekStartRep: number;
  /** Day-start score snapshot for the per-turn net summary row. */
  weekStartScore: number;
  /**
   * Per-turn economy history (see `MainStreetState.turnStatsHistory`).
   * Optional in the saved shape: absent on legacy saves, which load with `[]`.
   */
  turnStatsHistory?: TurnStatSnapshot[];
  decks: {
    business: BusinessCard[];
    communitySpace: CommunitySpaceCard[];
    event: EventCard[];
    upgrade: UpgradeCard[];
    staff: StaffCard[];
  };
  /** Discard piles snapshot (for save/restore) */
  discards: {
    business: BusinessCard[];
    communitySpace: CommunitySpaceCard[];
    event: EventCard[];
    upgrade: UpgradeCard[];
    staff: StaffCard[];
  };
  challengesCompleted: string[];
  activeChallenges: {
    challengeId: string;
    completed: boolean;
    /**
     * The seat that completed this challenge, persisted for per-seat credit
     * (MS-0MUWNTJIK009O6BZ). `null` for single-player / legacy completions
     * with no seat context; omitted (or `null`) while the challenge is
     * incomplete.
     */
    completedBySeatId?: number | null;
  }[];
  /** Face-down incident deck at the time of save (migrated from old incidentQueue by the loader). */
  incidentDeck: EventCard[];
  /**
   * The run's selected storyline (arc) ids (see
   * `MainStreetState.storylinePool`). Optional in the saved shape: absent on
   * legacy saves, which load with a selection re-derived deterministically
   * from `numericSeed` (MS-0MWZ7C3I7005JYQO AC4).
   */
  storylinePool?: string[];
  /**
   * Live storyline threads (see `MainStreetState.storylineThreads`). Optional
   * in the saved shape: absent on legacy saves, which load with an empty list
   * (MS-0MWZ7C4HQ001STL4 AC6) and the shipped behaviour.
   */
  storylineThreads?: StorylineThread[];
  /**
   * Run-scoped perks and debuffs (see `MainStreetState.runPayoffs`). Optional
   * in the saved shape: absent on legacy saves, which load with none active.
   */
  runPayoffs?: RunPayoffRecord[];
  /** Incident-draw balance limits + recent-draw history (see MainStreetState). */
  incidentBalance: IncidentBalanceState;
  gameResult: GameResult;
  endReason: EndReason;
  finalScore: number;
  seed: string;
  numericSeed: number;
  rngCalls: number;
  activityLog: LogEntry[];
  activeEffects: ActiveEffect[];
  /** Serialized hand cards (any mix of business, event, and upgrade cards). */
  hand: (BusinessCard | CommunitySpaceCard | EventCard | UpgradeCard)[];
  /** Maximum hand size at the time of save. */
  maxHandSize: number;
  /** Serialized discard pile. */
  discardPile: BusinessCard[];
  /** Serialized active staff cards. */
  staffCards: StaffCard[];
  /**
   * Checksum of the card-data.csv at the time this save was created.
   * Used to detect CSV changes between saves, triggering SVG regeneration.
   * Empty string indicates a legacy save before this field was added.
   */
  csvChecksum: string;
  /**
   * Raw content of the card-data.csv at the time this save was created.
   * Stored as a raw string so that if the game's card-data.csv changes
   * between save and load, the original CSV data can be recovered and
   * used to reconstruct card templates that match the saved state.
   * When card packs were active this holds the merged `base + packs` CSV.
   * Empty string indicates a legacy save before this field was added.
   */
  csvData: string;
  /**
   * Card packs that were active when this save was created (ids + versions).
   * Empty for base-content saves. On load, a pack recorded here that is no
   * longer installed/disabled produces a degradation warning; the game
   * refuses to resume only when a live card instance needs a missing template
   * (see `MainStreetCardPacks.findMissingLiveTemplateIds`).
   * Empty array indicates a legacy save before this field was added.
   */
  activePacks: ActiveMainStreetPack[];
  /**
   * Tracks which street grid slots have been sold. Length = GRID_SIZE.
   * true = card in this slot has been sold (non-functional).
   */
  soldSlots: boolean[];
  /** Remaining actions the player can take this turn. */
  actionsRemaining: number;
  /** Unused base actions banked from previous days (capped at 2). */
  bankedActions: number;
  /** Whether the once-per-turn staff peek has been used this turn. */
  peekUsedThisTurn: boolean;
  /** Top incident-deck card revealed by the most recent peek (null = none). */
  revealedPeekedCard: EventCard | null;
  /** Whether the once-per-turn Community Favour exchange has been used this turn. */
  favourUsedThisTurn: boolean;
  /** Same-week Investment event composite (CG-0MTFWBNL30043ZBM). */
  justMovedEventCardId: string | null;
  /**
   * Same-week upgrade composite tracking (CG-0MT3IYSRL001VVUP): cardId of
   * the upgrade just moved to hand this turn. `play-upgrade-from-hand`
   * checks this to decide whether the play is free.
   */
  justMovedUpgradeCardId?: string | null;
  /** Whether a business has been placed onto the street grid this turn (CG-0MTIOCBH400970OB). Gates Grand Opening Sale. */
  businessPlacedThisTurn?: boolean;
  /** Synergy types of the most recently placed card this turn (MS-0MVCS1NOH0074YY2); drives the dynamic Grand Opening synergy. Backfilled to null for legacy saves. */
  placedSynergiesThisTurn?: SynergyType[] | null;
  /** Number of market re-rolls taken this turn (MS-0MTR6ZRF5007PWNZ); drives the escalating refresh cost. Backfilled to 0 for legacy saves. */
  marketRefreshesThisTurn: number;
  /** Whether the Investor free market re-roll has been used this turn (MS-0MTISBYLS009936W). Backfilled to false for legacy saves. */
  investorFreeRerollUsedThisTurn: boolean;
  // ── Competitive (CG-0MT5X3GMA007EG30) ───────────────────────
  /** Per-player records; undefined in single-player saves. */
  players?: PlayerRecord[] | null;
  /** Owner-tagged street grid; undefined in single-player saves. */
  ownerTaggedGrid?: OwnerTaggedSlot[];
  /** Number of players; undefined in single-player saves. */
  playerCount?: number;
  /** Active player within the shared day (index into players[]). */
  activePlayerId?: number | null;
  /** Winning player in competitive mode (first-to-threshold). */
  competitiveWinnerId?: number | null;
  /** Pending staff applicant for the current day (CG-0MSTOATDU006UGAX). */
  pendingApplicant: PendingApplicant | null;
  /** Pending dual-choice incident event awaiting Accept/Reject (CG-0MTSHG8RP008E128). */
  pendingEventChoice: PendingEventChoice | null;
  /**
   * Pending piggyback decision set (F3 of epic MS-0MUYC47EL005Z69H). Absent /
   * null on older saves and when no decision is pending.
   */
  pendingPiggyback: PendingPiggyback | null;
  /**
   * Active bank loans (see `MainStreetState.loans`). Optional in the saved
   * shape: absent on pre-loan (schema v2) saves, which load with no loans.
   */
  loans?: ActiveLoan[];
  /**
   * Pending loan offer (see `MainStreetState.pendingLoanOffer`). Optional in
   * the saved shape: absent on pre-loan saves.
   */
  pendingLoanOffer?: PendingLoanOffer | null;
  /**
   * Per-source one-off attribution captured this turn
   * (MS-0MWBZDNH3006DXV7): plain-object projection (keyed by owner id as a
   * string) of `MainStreetState._oneOffAttribution`, so a mid-turn save
   * round-trips the captured market/event/favour/loan sources for the
   * closing. Absent on legacy saves (loads with no accumulator — the closing
   * falls back to the formula-only one-off tooltip).
   */
  oneOffAttribution?: Record<string, TurnOneOffAttribution> | null;
}

/** Record of a single milestone (tier unlock) achievement. */
export interface MilestoneRecord {
  /** Tier ID that was unlocked, e.g. 'tier-3'. */
  tierId: string;
  /** Which trigger path caused the unlock. */
  triggerType: 'reputation' | 'challenge';
  /** For reputation triggers: the reputation value at end-of-run. For challenge triggers: null. */
  reputationAtUnlock: number | null;
  /** For challenge triggers: the IDs of challenges completed that satisfied the condition. For reputation triggers: null. */
  challengeIdsAtUnlock: string[] | null;
  /** The final score of the run that triggered the unlock. */
  runFinalScore: number;
  /** The seed of the run that triggered the unlock. */
  runSeed: string;
  /** ISO 8601 timestamp when the milestone was achieved. */
  unlockedAt: string;
}

export interface MainStreetCampaignProgress {
  /** Schema version for forward-compatible deserialization. */
  schemaVersion: number;
  /** List of unlocked tier IDs, e.g. ['tier-1', 'tier-2']. Always includes 'tier-1'. */
  unlockedTiers: string[];
  /**
   * IDs of all cards unlocked via tier progression. Derived from unlockedTiers
   * at runtime, but persisted for fast lookup and offline validation.
   */
  unlockedCardIds: string[];
  /**
   * History of milestone achievements. Each entry records when a tier was
   * unlocked, which trigger path was used, and the run context.
   */
  milestoneHistory: MilestoneRecord[];
  /** Highest single-run reputation achieved across all runs. */
  persistentReputation: number;
  /** Highest final score achieved across all runs. */
  highestScore: number;
  /** Total number of completed runs (win or loss). */
  totalRuns: number;
  /** Total number of winning runs. */
  totalWins: number;
  /** ISO 8601 timestamp of the last update to this campaign data. */
  lastUpdatedAt: string;
  /** Whether the introductory tutorial has been completed by the player. */
  tutorialSeen?: boolean;
}

// ── Setup Options ───────────────────────────────────────────

/** Options for setting up a new Main Street game. */
export interface MainStreetSetupOptions {
  /** Seed string for deterministic RNG. If omitted, a random seed is generated. */
  seed?: string;
  /** Difficulty preset name. Defaults to 'Medium' if omitted. */
  difficulty?: DifficultyName;
  /**
   * Card IDs unlocked via campaign tier progression. When provided, deck builders
   * filter templates to include only cards whose IDs are in this list. When omitted,
   * the full card pool is used (non-campaign / backward-compatible mode).
   */
  unlockedCardIds?: string[];
  /**
   * Endless continuation beyond the win threshold (CG-0MTIILU5V006GCN4).
   *
   * When true, reaching `config.winThreshold` does NOT end the game.
   * The engine sets `endReason` to `score_threshold_continue` but keeps
   * `gameResult` as `playing` so the player can continue building.
   * Default: `false` (existing behaviour — threshold ends the game).
   * Overrides `config.endlessMode` from the difficulty preset when set.
   */
  endlessMode?: boolean;
  /**
   * Overrides the preset's `loansEnabled` (Bank Loans epic
   * MS-0MVL6DZI0000F6CG). Headless/simulation entry points pass `false` so
   * existing Monte Carlo / balance baselines stay byte-identical until a
   * simulation opts in (parent AC8). Human presets default `true`.
   */
  loansEnabled?: boolean;
}

