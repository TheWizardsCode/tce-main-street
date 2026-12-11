/**
 * Main Street: Game-Over Summary Model (pure)
 *
 * Phaser-free model that turns committed game state into the content the
 * three-column Game Over overlay renders (epic MS-0MUWDL0V40041USM, children
 * MS-0MUWE6MSQ006DEZ4 and MS-0MVSHZ1JU0083ASL):
 *
 * - {@link formatEndReason} — a plain-language end-reason headline derived
 *   from `state.endReason`, naming the failing seat in competitive mode.
 * - {@link buildGameOverPlayerRows} — one row per player (single-player
 *   synthesises the sole `Player` row from the shared wallet), reusing the
 *   competitive scoreboard model and adding failure/elimination badges.
 * - {@link buildGameOverChallengeSummary} — the run's completed / active
 *   challenges.
 * - {@link buildGameOverStatSeries} — the five end-of-game graph series
 *   (profit, cash, businesses, staff, reputation at end of turn) plus the
 *   final cash figure, derived from the persisted `turnStatsHistory`.
 *
 * Read-only contract: nothing here mutates `state`, and there is no Phaser
 * import, so the model is unit-testable in a plain Node environment.
 *
 * @module src/scenes/MainStreetGameOverSummary
 */

import type { EndReason, MainStreetState, PlayerRecord, TurnStatSnapshot } from '../MainStreetState';
import { getSeatDisplayLabel } from '../MainStreetAdjacencyOwner';
import {
  buildCompetitiveScoreboard,
  type CompetitiveScoreboardBadge,
  type CompetitiveScoreboardRow,
} from './MainStreetCompetitiveScoreboard';

// ── End-reason headline ───────────────────────────────────────

/**
 * Plain-language headlines for every non-null `EndReason`. The `Record` type
 * is the compile-time exhaustiveness guard — a new reason fails the build
 * until it is given a headline.
 */
const END_REASON_HEADLINES: Record<Exclude<EndReason, null>, string> = {
  score_threshold: 'Score threshold reached',
  score_threshold_continue: 'Score threshold reached — enter endless mode to continue',
  turn_limit_victory: 'Turn limit survived',
  bankruptcy: 'Bankruptcy',
  reputation_collapse: 'Reputation collapse',
  last_standing: 'Last standing',
  last_standing_continue: 'Last standing — continuing solo',
  turn_exhaustion: 'Turn limit exhausted',
};

/** True when the state carries a competitive `players[]` roster. */
function isCompetitive(state: MainStreetState): boolean {
  return (state.players?.length ?? 0) > 0;
}

/**
 * True while an unresolved bankruptcy bailout loan offer is open
 * (MS-0MVPWSBLG006YMBA): the run has **not** been declared lost — the seat
 * must accept a loan or decline first — so the game-over panel must never be
 * presented in that window. The closing resumes through the loan dialog and
 * only presents the summary after a decline (or when no offer is open).
 *
 * Read-only and Phaser-free so the turn-flow guard can use it directly.
 */
export function hasOpenBailoutOffer(
  state: Pick<MainStreetState, 'pendingLoanOffer'>,
): boolean {
  return state.pendingLoanOffer != null;
}

/**
 * Formats the plain-language end-reason headline for the overlay.
 *
 * For per-seat failures (`bankruptcy`, `reputation_collapse`) in competitive
 * mode the headline names the player concerned (preferring the human seat),
 * e.g. `Bankruptcy — You` or `Reputation collapse — AI 1`. Single-player and
 * non-failure reasons return the bare headline.
 */
export function formatEndReason(state: MainStreetState): string {
  const reason = state.endReason;
  // `null` (still playing) and any legacy/unknown value fall back gracefully
  // rather than rendering `undefined`; unknown values keep the historic
  // underscore→space rendering.
  if (reason == null) return 'Game over';

  const headline = (END_REASON_HEADLINES as Record<string, string>)[reason]
    ?? String(reason).replace(/_/g, ' ');
  if (
    (reason === 'bankruptcy' || reason === 'reputation_collapse') &&
    isCompetitive(state)
  ) {
    const label = failingSeatLabel(state, reason);
    if (label) return `${headline} — ${label}`;
  }
  return headline;
}

/** Finds the display label of the seat that hit `kind`, preferring the human. */
function failingSeatLabel(
  state: MainStreetState,
  kind: CompetitiveScoreboardBadge['kind'],
): string | null {
  const matching = buildGameOverPlayerRows(state).filter((row) => row.badge?.kind === kind);
  const human = matching.find((row) => row.isHuman);
  return (human ?? matching[0])?.label ?? null;
}

// ── Per-player rows ───────────────────────────────────────────

/**
 * Builds one badge per failing / eliminated seat.
 *
 * Priority is cause-before-consequence: a seat that is both bankrupt and
 * eliminated is flagged `Bankrupt` (the cause), a reputation-collapsed seat is
 * flagged `Reputation collapse`, and a seat merely marked `eliminated` is
 * flagged `Eliminated`. Reputation collapse only applies after turn 1, matching
 * the engine's {@link checkCompetitiveSeatFailure} semantics (reputation
 * legitimately starts at 0 on turn 1).
 */
function badgeForWallet(
  coins: number,
  reputation: number,
  eliminated: boolean,
  turn: number,
): CompetitiveScoreboardBadge | undefined {
  if (coins < 0) return { kind: 'bankruptcy', label: 'Bankrupt' };
  if (turn > 1 && reputation <= 0) {
    return { kind: 'reputation_collapse', label: 'Reputation collapse' };
  }
  if (eliminated) return { kind: 'eliminated', label: 'Eliminated' };
  return undefined;
}

/** Badge for a competitive `PlayerRecord`. */
function badgeForPlayer(
  player: PlayerRecord,
  turn: number,
): CompetitiveScoreboardBadge | undefined {
  return badgeForWallet(player.coins, player.reputation, player.eliminated === true, turn);
}

/** Synthesises the sole `Player` row for a single-player state. */
function singlePlayerRow(state: MainStreetState): CompetitiveScoreboardRow {
  const { coins, reputation } = state.resourceBank;
  return {
    playerId: 0,
    label: getSeatDisplayLabel(0),
    coins: Math.round(coins),
    reputation: Math.round(reputation),
    score: Math.round(state.finalScore),
    isHuman: true,
    isActive: false,
    badge: badgeForWallet(coins, reputation, false, state.turn),
  };
}

/**
 * Builds the left-column player rows for the Game Over overlay.
 *
 * Competitive states reuse {@link buildCompetitiveScoreboard} (reading each
 * `PlayerRecord` directly, never the shared scratch bank) and attach a
 * failure/elimination badge. Single-player states have no `players[]`, so the
 * one `Player` row is synthesised from the shared wallet and `finalScore`.
 */
export function buildGameOverPlayerRows(state: MainStreetState): CompetitiveScoreboardRow[] {
  const players = state.players;
  if (players && players.length > 0) {
    return buildCompetitiveScoreboard(state).map((row) => {
      const player = players[row.playerId];
      return player ? { ...row, badge: badgeForPlayer(player, state.turn) } : row;
    });
  }
  return [singlePlayerRow(state)];
}

// ── Challenge summary ─────────────────────────────────────────

/** One active challenge with its completion state. */
export interface GameOverChallengeItem {
  title: string;
  completed: boolean;
}

/**
 * One seat's challenge breakdown (competitive mode).
 *
 * Derived from `ActiveChallenge.completedBySeatId`; lists only the challenges
 * attributed to this seat, in engine order.
 */
export interface GameOverChallengeSeatBreakdown {
  /** Owner index (index into `state.players`). */
  playerId: number;
  /** Display label: `You` for the human seat, `AI <n>` for AI seats. */
  label: string;
  /** True when this seat is controlled by the human. */
  isHuman: boolean;
  /** Ids of the challenges this seat completed, in engine order. */
  completedChallengeIds: string[];
  /** Titles of the challenges this seat completed, in engine order. */
  completedTitles: string[];
}

/** The run's challenge completion summary. */
export interface GameOverChallengeSummary {
  /** Active challenges (title + completion) in engine order. */
  items: GameOverChallengeItem[];
  /** Number of active challenges completed. */
  completedCount: number;
  /** Total active challenges for the run. */
  totalCount: number;
  /** Ids of every challenge completed during the run. */
  completedChallengeIds: string[];
  /**
   * Per-seat challenge breakdown in competitive mode: one entry per seat, each
   * listing only the challenges attributed to that seat. Absent in
   * single-player mode, which retains the run-global single-list format.
   */
  seats?: GameOverChallengeSeatBreakdown[];
}

/**
 * Builds the run's challenge summary.
 *
 * The `items` / `completedCount` / `totalCount` / `completedChallengeIds`
 * fields remain run-global (the union of every completion). In competitive
 * mode the summary additionally carries a `seats` breakdown derived from
 * `ActiveChallenge.completedBySeatId`, so each seat is credited only with its
 * own completions (MS-0MUWNTJIK009O6BZ, Q1 = B / Q3 = A). Single-player runs
 * have no seat context and omit `seats`, retaining the historic single-list
 * format.
 */
export function buildGameOverChallengeSummary(state: MainStreetState): GameOverChallengeSummary {
  const active = state.activeChallenges ?? [];
  const items = active.map((entry) => ({
    title: entry.challenge.title,
    completed: entry.completed,
  }));
  const summary: GameOverChallengeSummary = {
    items,
    completedCount: items.filter((item) => item.completed).length,
    totalCount: items.length,
    completedChallengeIds: [...(state.challengesCompleted ?? [])],
  };

  if (isCompetitive(state)) {
    summary.seats = buildCompetitiveScoreboard(state).map((row) => {
      const completed = active.filter(
        (entry) => entry.completed && entry.completedBySeatId === row.playerId,
      );
      return {
        playerId: row.playerId,
        label: row.label,
        isHuman: row.isHuman,
        completedChallengeIds: completed.map((entry) => entry.challenge.id),
        completedTitles: completed.map((entry) => entry.challenge.title),
      };
    });
  }

  return summary;
}

// ── End-of-game stat series ───────────────────────────────────

/**
 * One point in an end-of-game stat series: the turn number and the value at
 * the end of that turn. Consumed by the stats column's charts
 * (MS-0MVSHYY1900266X3 AC5).
 */
export interface StatSeriesPoint {
  /** 1-based turn number the value was measured at the end of. */
  turn: number;
  /** The measured value. */
  value: number;
}

/** The five end-of-game graph series exposed to the stats column. */
export type StatSeriesKey =
  | 'profit'
  | 'cash'
  | 'businesses'
  | 'staff'
  | 'reputation';

/** A labelled, ordered series of per-turn points. */
export interface StatSeries {
  /** Stable machine key (`profit`, `cash`, ...). */
  key: StatSeriesKey;
  /** Human-readable chart title / axis label. */
  label: string;
  /** One point per recorded turn, in ascending turn order. */
  points: StatSeriesPoint[];
}

/** The pure model the Game Over stats column renders. */
export interface GameOverStatSeries {
  /** Net coins per turn (`coins − weekStartCoins`). */
  profit: StatSeries;
  /** Coins at the end of each turn. */
  cash: StatSeries;
  /** Non-null street-grid businesses at the end of each turn. */
  businesses: StatSeries;
  /** Employed staff at the end of each turn. */
  staff: StatSeries;
  /** Reputation at the end of each turn. */
  reputation: StatSeries;
  /**
   * Final cash figure for the Summary column: the last recorded turn's coins,
   * falling back to the live `resourceBank.coins` for an empty history.
   */
  finalCash: number;
}

/** Chart titles for each series (also used as axis/legend labels). */
const STAT_SERIES_LABELS: Record<StatSeriesKey, string> = {
  profit: 'Profit per turn',
  cash: 'Cash at end of turn',
  businesses: 'Businesses at end of turn',
  staff: 'Staff at end of turn',
  reputation: 'Reputation at end of turn',
};

/** Builds one labelled series from the history and a value extractor. */
function buildStatSeries(
  history: readonly TurnStatSnapshot[],
  key: StatSeriesKey,
  select: (snapshot: TurnStatSnapshot) => number,
): StatSeries {
  return {
    key,
    label: STAT_SERIES_LABELS[key],
    points: history.map((snapshot) => ({ turn: snapshot.turn, value: select(snapshot) })),
  };
}

/**
 * Builds the five end-of-game stat series plus the final cash figure from the
 * run's committed `turnStatsHistory` (MS-0MVAMU6OM008GJPV AC4/AC5).
 *
 * Pure and Phaser-free: it never mutates `state`, and an empty history yields
 * five empty series with `finalCash` derived from the live wallet, so the
 * overlay renders gracefully for legacy saves and runs that ended before any
 * turn was recorded.
 */
export function buildGameOverStatSeries(state: MainStreetState): GameOverStatSeries {
  const history = state.turnStatsHistory ?? [];
  const last = history.length > 0 ? history[history.length - 1] : null;
  return {
    profit: buildStatSeries(history, 'profit', (s) => s.profit),
    cash: buildStatSeries(history, 'cash', (s) => s.coins),
    businesses: buildStatSeries(history, 'businesses', (s) => s.businesses),
    staff: buildStatSeries(history, 'staff', (s) => s.staff),
    reputation: buildStatSeries(history, 'reputation', (s) => s.reputation),
    finalCash: last ? last.coins : state.resourceBank.coins,
  };
}
