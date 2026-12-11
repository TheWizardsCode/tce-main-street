/**
 * Storyline Metrics Engine (S1–S4).
 *
 * Implements storyline-level balance analytics as pure computation functions
 * accepting typed Monte Carlo run summaries and returning typed structured
 * output. The metrics mirror the existing global (G1–G8) and card (M1–M7)
 * families and extend them with storyline coverage:
 *
 * - **S1** Fire frequency — how many runs feature each storyline.
 * - **S2** Chain depth — how far each storyline chain progresses.
 * - **S3** Cycle frequency — how often a chain returns to an earlier card.
 * - **S4** Choice win-rate delta — Accept vs Reject win-rate differential.
 *
 * All functions degrade gracefully by returning `null` when no run summary
 * carries a `storylineEvents` field (consistent with M2/M4/M6 and G3/G4/G6/G7).
 *
 * @module
 */

import type { MonteCarloRunSummary, StorylineEventRecord } from '../../../MainStreetMonteCarlo';
import type { StorylineThread, StorylineThreadStatus } from '../../../MainStreetStateTypes';
import { median } from './statistics';

// =========================================================================
// Shared helpers
// =========================================================================

/**
 * The five storylines shipped in `docs/dev/assets/storyline-manifest.json`.
 * Reported explicitly so a storyline that never fires appears with a zero
 * fire frequency rather than being omitted.
 */
export const KNOWN_STORYLINE_IDS: readonly string[] = [
  'storyline-economy',
  'storyline-health',
  'storyline-labor',
  'storyline-restaurant',
  'storyline-tax',
];

/** Storyline bucket used for events whose card has no `storylineId`. */
const UNGROUPED = 'ungrouped';

/** Strips a card instance serial suffix (`-\d+$`) to recover the template ID. */
function stripSerial(id: string): string {
  return id.replace(/-\d+$/, '');
}

/**
 * Returns true when any run summary carries a `storylineEvents` field.
 *
 * A present (even empty) array means storyline capture was wired for the run
 * batch; absence means the summaries predate Phase 2 analytics and the
 * storyline metrics return `null`.
 */
function hasStorylineData(runs: readonly MonteCarloRunSummary[]): boolean {
  return runs.some(run => Array.isArray(run.storylineEvents));
}

/** Returns the storyline events recorded for a run (empty when absent). */
function eventsOf(run: MonteCarloRunSummary): readonly StorylineEventRecord[] {
  return run.storylineEvents ?? [];
}

/** Bucket key for an event: its storyline id, or `ungrouped`. */
function bucketOf(event: StorylineEventRecord): string {
  return event.storylineId ?? UNGROUPED;
}

// =========================================================================
// S1: Storyline Fire Frequency
// =========================================================================

/** Fire-frequency statistics for a single storyline. */
export interface StorylineFireStat {
  /** Storyline grouping key. */
  storylineId: string;
  /** Number of runs in which the storyline fired at least once. */
  runCount: number;
  /** Share of all runs featuring the storyline (0 to 1). */
  runPercentage: number;
  /** Total number of storyline events across all runs. */
  eventCount: number;
}

/** Result for S1 (Storyline Fire Frequency). */
export interface StorylineFireFrequencyResult {
  /** Total number of runs analysed. */
  totalRuns: number;
  /** Per-storyline fire statistics, keyed by storyline id. */
  byStoryline: Record<string, StorylineFireStat>;
  /** Number of known storylines that fired in at least one run. */
  storylinesCovered: number;
}

/**
 * Computes S1: Storyline Fire Frequency.
 *
 * For each storyline reports how many runs featured it and what percentage of
 * runs that represents, derived from the run summaries' `storylineEvents`.
 * All five known storylines are always present (zeroed when they never fired).
 *
 * @param runs - Monte Carlo run summaries with (optional) `storylineEvents`.
 * @returns Fire-frequency result, or `null` when no run carried storyline data.
 */
export function computeStorylineFireFrequency(
  runs: readonly MonteCarloRunSummary[],
): StorylineFireFrequencyResult | null {
  if (!hasStorylineData(runs)) return null;

  const totalRuns = runs.length;
  const byStoryline: Record<string, StorylineFireStat> = {};
  const runsPerStoryline = new Map<string, Set<number>>();

  const ensureStat = (id: string): StorylineFireStat => {
    if (!byStoryline[id]) {
      byStoryline[id] = { storylineId: id, runCount: 0, runPercentage: 0, eventCount: 0 };
    }
    return byStoryline[id];
  };
  const ensureRuns = (id: string): Set<number> => {
    let set = runsPerStoryline.get(id);
    if (!set) {
      set = new Set<number>();
      runsPerStoryline.set(id, set);
    }
    return set;
  };

  // Seed the known storylines so they always appear (even at zero).
  for (const id of KNOWN_STORYLINE_IDS) ensureStat(id);

  runs.forEach((run, runIndex) => {
    for (const event of eventsOf(run)) {
      const id = bucketOf(event);
      ensureStat(id).eventCount++;
      ensureRuns(id).add(runIndex);
    }
  });

  for (const [id, set] of runsPerStoryline) {
    ensureStat(id).runCount = set.size;
  }
  for (const stat of Object.values(byStoryline)) {
    stat.runPercentage = totalRuns > 0 ? stat.runCount / totalRuns : 0;
  }

  const storylinesCovered = Object.values(byStoryline).filter(s => s.runCount > 0).length;

  return { totalRuns, byStoryline, storylinesCovered };
}

// =========================================================================
// S2: Chain Depth
// =========================================================================

/** Chain-depth statistics for a single storyline. */
export interface StorylineChainDepthStat {
  /** Storyline grouping key. */
  storylineId: string;
  /** Mean recorded chain depth across all of the storyline's events. */
  meanDepth: number;
  /** Median recorded chain depth across all of the storyline's events. */
  medianDepth: number;
  /** Maximum recorded chain depth (longest chain reached). */
  maxDepth: number;
  /** Number of events contributing to the distribution. */
  eventCount: number;
  /** Number of runs contributing to the distribution. */
  runCount: number;
}

/** Result for S2 (Chain Depth Statistics). */
export interface ChainDepthStatsResult {
  /** Per-storyline depth distributions, keyed by storyline id. */
  byStoryline: Record<string, StorylineChainDepthStat>;
}

/**
 * Computes S2: Chain Depth Statistics.
 *
 * Collects every recorded `chainDepth` per storyline (root = 1, each successor
 * +1) across runs and reports the mean, median, and maximum depth. Storylines
 * that never fired are omitted.
 *
 * @param runs - Monte Carlo run summaries with (optional) `storylineEvents`.
 * @returns Depth distribution result, or `null` when no run carried storyline data.
 */
export function computeChainDepthStats(
  runs: readonly MonteCarloRunSummary[],
): ChainDepthStatsResult | null {
  if (!hasStorylineData(runs)) return null;

  const depths = new Map<string, number[]>();
  const runCounts = new Map<string, Set<number>>();

  runs.forEach((run, runIndex) => {
    for (const event of eventsOf(run)) {
      const id = bucketOf(event);
      let list = depths.get(id);
      if (!list) {
        list = [];
        depths.set(id, list);
      }
      list.push(event.chainDepth);

      let set = runCounts.get(id);
      if (!set) {
        set = new Set<number>();
        runCounts.set(id, set);
      }
      set.add(runIndex);
    }
  });

  const byStoryline: Record<string, StorylineChainDepthStat> = {};
  for (const [id, list] of depths) {
    byStoryline[id] = {
      storylineId: id,
      meanDepth: list.reduce((sum, v) => sum + v, 0) / list.length,
      medianDepth: median(list),
      maxDepth: Math.max(...list),
      eventCount: list.length,
      runCount: runCounts.get(id)?.size ?? 0,
    };
  }

  return { byStoryline };
}

// =========================================================================
// S3: Cycle Detection
// =========================================================================

/** Cycle statistics for a single storyline. */
export interface StorylineCycleStat {
  /** Storyline grouping key. */
  storylineId: string;
  /** Total cycle occurrences (chain revisits) across all runs. */
  cycleCount: number;
  /** Number of runs in which the storyline cycled at least once. */
  runsWithCycle: number;
  /** Share of all runs in which the storyline cycled (0 to 1). */
  cycleFrequency: number;
  /** Mean number of cycles per run for this storyline. */
  cyclesPerRun: number;
}

/** Result for S3 (Cycle Statistics). */
export interface CycleStatsResult {
  /** Per-storyline cycle statistics, keyed by storyline id. */
  byStoryline: Record<string, StorylineCycleStat>;
  /** Total cycle occurrences across every storyline. */
  totalCycles: number;
  /** Share of runs featuring at least one cycle in any storyline (0 to 1). */
  cycleFrequencyPerRun: number;
}

/**
 * Detects cycles within one run's ordered events, grouped per storyline.
 *
 * A chain continues while each event's base ID equals the successor queued by
 * the previous event; any other event starts a fresh chain. A cycle occurrence
 * is a chain transition that revisits a base event ID already seen in the
 * current chain — e.g. the shipped `evt-tax → evt-tax-inquiry → evt-tax-error
 * → evt-tax` loop. Returns the number of such revisits per storyline.
 */
function detectCyclesByStoryline(
  events: readonly StorylineEventRecord[],
): Map<string, number> {
  const grouped = new Map<string, StorylineEventRecord[]>();
  for (const event of events) {
    const id = bucketOf(event);
    let list = grouped.get(id);
    if (!list) {
      list = [];
      grouped.set(id, list);
    }
    list.push(event);
  }

  const cycles = new Map<string, number>();
  for (const [id, list] of grouped) {
    let occurrences = 0;
    let visited = new Set<string>();
    let expectedSuccessor: string | null = null;

    for (const event of list) {
      if (event.baseEventId !== expectedSuccessor) {
        // Not a continuation — begin a fresh chain.
        visited = new Set<string>();
      }
      if (visited.has(event.baseEventId)) occurrences++;
      visited.add(event.baseEventId);
      expectedSuccessor = event.successorId;
    }

    if (occurrences > 0) cycles.set(id, occurrences);
  }

  return cycles;
}

/**
 * Computes S3: Cycle Statistics.
 *
 * Detects and counts chain revisits per storyline and per run, and reports the
 * fraction of runs in which any cycle occurred.
 *
 * @param runs - Monte Carlo run summaries with (optional) `storylineEvents`.
 * @returns Cycle statistics, or `null` when no run carried storyline data.
 */
export function computeCycleStats(
  runs: readonly MonteCarloRunSummary[],
): CycleStatsResult | null {
  if (!hasStorylineData(runs)) return null;

  const byStoryline: Record<string, StorylineCycleStat> = {};
  const runsWithAnyCycle = new Set<number>();
  let totalCycles = 0;

  runs.forEach((run, runIndex) => {
    const cycles = detectCyclesByStoryline(eventsOf(run));
    if (cycles.size === 0) return;
    runsWithAnyCycle.add(runIndex);

    for (const [id, occurrences] of cycles) {
      if (!byStoryline[id]) {
        byStoryline[id] = {
          storylineId: id,
          cycleCount: 0,
          runsWithCycle: 0,
          cycleFrequency: 0,
          cyclesPerRun: 0,
        };
      }
      byStoryline[id].cycleCount += occurrences;
      byStoryline[id].runsWithCycle += 1;
      totalCycles += occurrences;
    }
  });

  const totalRuns = runs.length;
  for (const stat of Object.values(byStoryline)) {
    stat.cycleFrequency = totalRuns > 0 ? stat.runsWithCycle / totalRuns : 0;
    stat.cyclesPerRun = totalRuns > 0 ? stat.cycleCount / totalRuns : 0;
  }

  return {
    byStoryline,
    totalCycles,
    cycleFrequencyPerRun: totalRuns > 0 ? runsWithAnyCycle.size / totalRuns : 0,
  };
}

// =========================================================================
// S4: Choice Win-Rate Delta
// =========================================================================

/** Result for S4 (Choice Win-Rate Delta). */
export interface ChoiceWinRateDeltaResult {
  /** Base event ID the delta was computed for. */
  eventId: string;
  /** Win-rate delta: `winRateWhenAccept - winRateWhenReject`. */
  value: number;
  /** Win rate of runs whose first choice for the event was Accept. */
  winRateWhenAccept: number;
  /** Win rate of runs whose first choice for the event was Reject. */
  winRateWhenReject: number;
  /** Number of runs whose first choice for the event was Accept. */
  acceptRuns: number;
  /** Number of runs whose first choice for the event was Reject. */
  rejectRuns: number;
}

/**
 * Computes S4: Choice Win-Rate Delta for a single storyline choice event.
 *
 * Runs are classified by the **first** recorded choice for the event (a run
 * can revisit an event in a cycle); the differential is
 * `winRateWhenAccept - winRateWhenReject`, mirroring the M2 win-rate delta
 * pattern. Returns a zeroed result when the event never appeared.
 *
 * @param runs - Monte Carlo run summaries with (optional) `storylineEvents`.
 * @param eventId - Event template ID (serial suffix tolerated, e.g. `'evt-tax-0'`).
 * @returns Choice win-rate delta, or `null` when no run carried storyline data.
 */
export function computeChoiceWinRateDelta(
  runs: readonly MonteCarloRunSummary[],
  eventId: string,
): ChoiceWinRateDeltaResult | null {
  if (!hasStorylineData(runs)) return null;

  const baseId = stripSerial(eventId);
  let acceptRuns = 0;
  let acceptWins = 0;
  let rejectRuns = 0;
  let rejectWins = 0;

  for (const run of runs) {
    const first = eventsOf(run).find(event => event.baseEventId === baseId);
    if (!first) continue;

    const choice = first.choice.toLowerCase();
    if (choice === 'accept') {
      acceptRuns++;
      if (run.result === 'win') acceptWins++;
    } else if (choice === 'reject') {
      rejectRuns++;
      if (run.result === 'win') rejectWins++;
    }
  }

  const winRateWhenAccept = acceptRuns > 0 ? acceptWins / acceptRuns : 0;
  const winRateWhenReject = rejectRuns > 0 ? rejectWins / rejectRuns : 0;

  return {
    eventId: baseId,
    value: winRateWhenAccept - winRateWhenReject,
    winRateWhenAccept,
    winRateWhenReject,
    acceptRuns,
    rejectRuns,
  };
}

// =========================================================================
// T1–T5: Thread (arc) metrics (MS-0MWZ7CC4O001MW60)
// =========================================================================

/**
 * Absolute win-rate band (as a fraction) a difficulty's mean win rate may
 * move away from the pre-change baseline.
 *
 * Tunable balance constant: it mirrors the Monte Carlo regression guardrail's
 * `winRate ±0.25` tolerance (see `monte-carlo-guardrails.test.ts`), so the
 * evidence run and the guardrail agree on what "inside the band" means. A
 * tighter band is a deliberate producer decision, never an implicit default.
 */
export const STORYLINE_WIN_RATE_BAND = 0.25;

/** Thread statuses that are still live at run end (unresolved). */
export const STORYLINE_UNRESOLVED_STATUSES: readonly StorylineThreadStatus[] = [
  'open',
  'beat_due',
];

/** Loss end reasons that are the shipped game loss surface. */
export const STORYLINE_GAME_LOSS_REASONS: readonly string[] = [
  'bankruptcy',
  'reputation_collapse',
];

/**
 * The harness-only turn-cap reason. A run still `playing` when the harness
 * bound is reached is recorded as a loss by the summary, but it is not a game
 * loss path — the game itself imposed no limit (CG-0MSLXJCHH001DLIO).
 */
export const STORYLINE_HARNESS_CAP_REASON = 'max_turns_cap';

/** True when any run summary carries thread/arc capture. */
function hasThreadData(runs: readonly MonteCarloRunSummary[]): boolean {
  return runs.some(
    (run) => Array.isArray(run.storylineThreads) || Array.isArray(run.storylinePool),
  );
}

/** True when any run summary carries payoff capture. */
function hasPayoffData(runs: readonly MonteCarloRunSummary[]): boolean {
  return runs.some((run) => Array.isArray(run.runPayoffs));
}

/** Thread records captured for a run (empty when absent). */
function threadsOf(run: MonteCarloRunSummary): readonly StorylineThread[] {
  return run.storylineThreads ?? [];
}

/**
 * Per-run arc-open statistics.
 *
 * `selected` is the seeded pool size; `opened` is how many of those arcs have
 * a thread record at run end. A run with no selected arcs reports `openRate`
 * 0 and is excluded from the mean/fully-open rates (there is nothing to open).
 */
export interface ArcOpenRunStat {
  /** Run seed. */
  seed: string;
  /** Number of arcs selected for the run. */
  selected: number;
  /** Number of selected arcs that opened during the run. */
  opened: number;
  /** `opened / selected`, or 0 when nothing was selected. */
  openRate: number;
}

/** Result for the arc-open rate metric. */
export interface ArcOpenRateResult {
  /** Total number of run summaries analysed. */
  totalRuns: number;
  /** Runs that selected at least one arc. */
  runsWithPool: number;
  /** Sum of selected arcs across runs. */
  totalSelected: number;
  /** Sum of opened selected arcs across runs. */
  totalOpened: number;
  /** `totalOpened / totalSelected` (0 when nothing was selected). */
  overallOpenRate: number;
  /** Mean per-run open rate over runs with a non-empty pool. */
  meanRunOpenRate: number;
  /** Runs in which every selected arc opened. */
  runsFullyOpen: number;
  /** `runsFullyOpen / runsWithPool` (0 when no run selected an arc). */
  fullyOpenRate: number;
  /** Per-run statistics, in input order. */
  perRun: ArcOpenRunStat[];
}

/**
 * Computes the arc-open rate: how many of the seeded pool's arcs actually
 * opened within the run.
 *
 * A selected arc "opens" once it has a thread record (its opening card was
 * drawn). Selection is read from `storylinePool`; when a run lacks the pool
 * field but carries threads, the opened threads are treated as the selected
 * set. Returns `null` when no run carries arc/thread capture.
 *
 * @param runs - Monte Carlo run summaries with optional thread capture.
 */
export function computeArcOpenRate(
  runs: readonly MonteCarloRunSummary[],
): ArcOpenRateResult | null {
  if (!hasThreadData(runs)) return null;

  const perRun: ArcOpenRunStat[] = [];
  let runsWithPool = 0;
  let totalSelected = 0;
  let totalOpened = 0;
  let runsFullyOpen = 0;
  let openRateSum = 0;

  for (const run of runs) {
    const threads = threadsOf(run);
    const openedIds = new Set(threads.map((thread) => thread.id));
    const selectedIds =
      run.storylinePool !== undefined
        ? run.storylinePool
        : threads.map((thread) => thread.id);
    const selected = selectedIds.length;
    const opened = selectedIds.filter((id) => openedIds.has(id)).length;
    const openRate = selected > 0 ? opened / selected : 0;

    perRun.push({ seed: run.seed, selected, opened, openRate });

    if (selected === 0) continue;
    runsWithPool++;
    totalSelected += selected;
    totalOpened += opened;
    openRateSum += openRate;
    if (opened === selected) runsFullyOpen++;
  }

  return {
    totalRuns: runs.length,
    runsWithPool,
    totalSelected,
    totalOpened,
    overallOpenRate: totalSelected > 0 ? totalOpened / totalSelected : 0,
    meanRunOpenRate: runsWithPool > 0 ? openRateSum / runsWithPool : 0,
    runsFullyOpen,
    fullyOpenRate: runsWithPool > 0 ? runsFullyOpen / runsWithPool : 0,
    perRun,
  };
}

/** Result for the unresolved-at-run-end metric. */
export interface UnresolvedAtEndResult {
  /** Total thread records at run end across runs. */
  totalThreads: number;
  /** Threads still live (`open` or `beat_due`) at run end. */
  unresolvedThreads: number;
  /** `unresolvedThreads / totalThreads` (0 when there are no threads). */
  unresolvedRate: number;
  /** Threads defused cleanly (`resolved`). */
  resolvedThreads: number;
  /** Threads whose fuse expired (`burned_out`). */
  burnedOutThreads: number;
}

/**
 * Computes the share of opened threads still unresolved at run end.
 *
 * Unresolved means `open` or `beat_due`: the arc opened but neither a clean
 * resolution nor a burnout settled it before the run stopped. Returns `null`
 * when no run carries thread capture.
 *
 * @param runs - Monte Carlo run summaries with optional thread capture.
 */
export function computeUnresolvedAtEndRate(
  runs: readonly MonteCarloRunSummary[],
): UnresolvedAtEndResult | null {
  if (!runs.some((run) => Array.isArray(run.storylineThreads))) return null;

  let totalThreads = 0;
  let unresolvedThreads = 0;
  let resolvedThreads = 0;
  let burnedOutThreads = 0;

  for (const run of runs) {
    for (const thread of threadsOf(run)) {
      totalThreads++;
      if (STORYLINE_UNRESOLVED_STATUSES.includes(thread.status)) unresolvedThreads++;
      else if (thread.status === 'resolved') resolvedThreads++;
      else if (thread.status === 'burned_out') burnedOutThreads++;
    }
  }

  return {
    totalThreads,
    unresolvedThreads,
    unresolvedRate: totalThreads > 0 ? unresolvedThreads / totalThreads : 0,
    resolvedThreads,
    burnedOutThreads,
  };
}

/** Fuse-stage distribution of every thread at run end. */
export interface FuseStageDistributionResult {
  /** Total thread records at run end across runs. */
  totalThreads: number;
  /** Thread counts by lifecycle status (every status present, zeroed). */
  byStatus: Record<StorylineThreadStatus, number>;
  /** Thread counts by persisted stage label (`warning` / `crisis`). */
  byStage: Record<string, number>;
}

/**
 * Computes the fuse-stage distribution of threads at run end.
 *
 * Reports both the lifecycle `status` and the persisted `stage` label
 * (`warning` / `crisis`), so the evidence shows whether threads were still
 * counting down, due, defused or burned out when the run stopped. Returns
 * `null` when no run carries thread capture.
 *
 * @param runs - Monte Carlo run summaries with optional thread capture.
 */
export function computeFuseStageDistribution(
  runs: readonly MonteCarloRunSummary[],
): FuseStageDistributionResult | null {
  if (!runs.some((run) => Array.isArray(run.storylineThreads))) return null;

  const byStatus: Record<StorylineThreadStatus, number> = {
    open: 0,
    beat_due: 0,
    resolved: 0,
    burned_out: 0,
  };
  const byStage: Record<string, number> = {};
  let totalThreads = 0;

  for (const run of runs) {
    for (const thread of threadsOf(run)) {
      totalThreads++;
      byStatus[thread.status] = (byStatus[thread.status] ?? 0) + 1;
      byStage[thread.stage] = (byStage[thread.stage] ?? 0) + 1;
    }
  }

  return { totalThreads, byStatus, byStage };
}

/** Result for the perk/debuff incidence metric. */
export interface PerkDebuffIncidenceResult {
  /** Total number of runs analysed. */
  totalRuns: number;
  /** Runs that ended with at least one perk active. */
  runsWithPerk: number;
  /** Runs that ended with at least one burnout debuff active. */
  runsWithDebuff: number;
  /** `runsWithPerk / totalRuns` (0 when there are no runs). */
  perkIncidence: number;
  /** `runsWithDebuff / totalRuns` (0 when there are no runs). */
  debuffIncidence: number;
  /** Total perk records across runs. */
  perkCount: number;
  /** Total debuff records across runs. */
  debuffCount: number;
}

/**
 * Computes perk and burnout-debuff incidence across runs.
 *
 * A run counts once per kind regardless of how many arcs granted it.
 * Returns `null` when no run carries payoff capture.
 *
 * @param runs - Monte Carlo run summaries with optional payoff capture.
 */
export function computePerkDebuffIncidence(
  runs: readonly MonteCarloRunSummary[],
): PerkDebuffIncidenceResult | null {
  if (!hasPayoffData(runs)) return null;

  let runsWithPerk = 0;
  let runsWithDebuff = 0;
  let perkCount = 0;
  let debuffCount = 0;

  for (const run of runs) {
    const payoffs = run.runPayoffs ?? [];
    const perks = payoffs.filter((payoff) => payoff.kind === 'perk');
    const debuffs = payoffs.filter((payoff) => payoff.kind === 'debuff');
    if (perks.length > 0) runsWithPerk++;
    if (debuffs.length > 0) runsWithDebuff++;
    perkCount += perks.length;
    debuffCount += debuffs.length;
  }

  return {
    totalRuns: runs.length,
    runsWithPerk,
    runsWithDebuff,
    perkIncidence: runs.length > 0 ? runsWithPerk / runs.length : 0,
    debuffIncidence: runs.length > 0 ? runsWithDebuff / runs.length : 0,
    perkCount,
    debuffCount,
  };
}

/** Aggregate of every thread metric available for a run batch. */
export interface StorylineThreadMetricsResult {
  /** Arc-open rate, or `null` when no run carries arc/thread capture. */
  arcOpen: ArcOpenRateResult | null;
  /** Unresolved-at-end rate, or `null` when no run carries thread capture. */
  unresolved: UnresolvedAtEndResult | null;
  /** Fuse-stage distribution, or `null` when no run carries thread capture. */
  fuseStages: FuseStageDistributionResult | null;
  /** Perk/debuff incidence, or `null` when no run carries payoff capture. */
  payoffs: PerkDebuffIncidenceResult | null;
}

/**
 * Computes the full thread-metric bundle for a run batch.
 *
 * Returns `null` when no run carries any arc, thread or payoff capture; a
 * partial capture yields the metrics it can support and `null` for the rest.
 *
 * @param runs - Monte Carlo run summaries with optional thread capture.
 */
export function computeStorylineThreadMetrics(
  runs: readonly MonteCarloRunSummary[],
): StorylineThreadMetricsResult | null {
  if (!hasThreadData(runs) && !hasPayoffData(runs)) return null;

  return {
    arcOpen: computeArcOpenRate(runs),
    unresolved: computeUnresolvedAtEndRate(runs),
    fuseStages: computeFuseStageDistribution(runs),
    payoffs: computePerkDebuffIncidence(runs),
  };
}

/** Win-rate delta of a run batch versus a pre-change baseline. */
export interface WinRateDeltaVsBaselineResult {
  /** Number of runs analysed. */
  totalRuns: number;
  /** Current win rate (0 to 1). */
  currentWinRate: number;
  /** Pre-change baseline win rate (0 to 1). */
  baselineWinRate: number;
  /** `currentWinRate - baselineWinRate` (signed). */
  delta: number;
  /** Permitted absolute delta (see {@link STORYLINE_WIN_RATE_BAND}). */
  band: number;
  /** True when `|delta| <= band`. */
  withinBand: boolean;
}

/**
 * Compares a run batch's win rate against a pre-change baseline.
 *
 * Returns `null` when there are no runs to evaluate. The band defaults to
 * {@link STORYLINE_WIN_RATE_BAND} and may be overridden per difficulty when a
 * producer records a different acceptance band.
 *
 * @param runs           - Monte Carlo run summaries.
 * @param baselineWinRate - Pre-change baseline win rate (0 to 1).
 * @param band           - Permitted absolute delta (default 0.25).
 */
export function computeWinRateDeltaVsBaseline(
  runs: readonly MonteCarloRunSummary[],
  baselineWinRate: number,
  band: number = STORYLINE_WIN_RATE_BAND,
): WinRateDeltaVsBaselineResult | null {
  if (runs.length === 0) return null;

  const currentWinRate = runs.filter((run) => run.result === 'win').length / runs.length;
  const delta = currentWinRate - baselineWinRate;

  return {
    totalRuns: runs.length,
    currentWinRate,
    baselineWinRate,
    delta,
    band,
    withinBand: Math.abs(delta) <= band,
  };
}

/** Loss-surface verification for a run batch. */
export interface LossSurfaceResult {
  /** Total runs analysed. */
  totalRuns: number;
  /** Runs recorded as a loss. */
  losses: number;
  /** Game-loss end reasons and how often each occurred. */
  gameLossReasons: Record<string, number>;
  /** Runs ended by the harness turn cap while the game was still playing. */
  harnessCappedRuns: number;
  /** Loss reasons that are neither a game loss nor the harness cap. */
  unexpectedLossReasons: string[];
  /** True when no unexpected loss reason occurred. */
  compliant: boolean;
}

/**
 * Re-verifies the shipped loss surface on a run batch.
 *
 * The only game loss paths are `coins < 0` (`bankruptcy`) and
 * `reputation <= 0` after turn 1 (`reputation_collapse`). A run still playing
 * at the harness turn cap is counted separately as `harnessCappedRuns` — the
 * cap is a harness bound, not a game loss path. Any other loss reason is
 * reported as unexpected and makes the surface non-compliant.
 *
 * @param runs - Monte Carlo run summaries.
 */
export function computeLossSurface(
  runs: readonly MonteCarloRunSummary[],
): LossSurfaceResult {
  const gameLossReasons: Record<string, number> = {};
  let losses = 0;
  let harnessCappedRuns = 0;
  const unexpectedLossReasons = new Set<string>();

  for (const run of runs) {
    if (run.result !== 'loss') continue;
    losses++;
    if (STORYLINE_GAME_LOSS_REASONS.includes(run.endReason)) {
      gameLossReasons[run.endReason] = (gameLossReasons[run.endReason] ?? 0) + 1;
    } else if (run.endReason === STORYLINE_HARNESS_CAP_REASON) {
      harnessCappedRuns++;
    } else {
      unexpectedLossReasons.add(run.endReason);
    }
  }

  return {
    totalRuns: runs.length,
    losses,
    gameLossReasons,
    harnessCappedRuns,
    unexpectedLossReasons: [...unexpectedLossReasons],
    compliant: unexpectedLossReasons.size === 0,
  };
}
