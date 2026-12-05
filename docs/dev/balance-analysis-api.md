# Balance Analysis Library — API Reference

> **Location:** `scripts/balance/`
>
> **Status:** Phase 2 — Core Library Implementation Complete
>
> This document describes every public export in the Balance Analysis Library. Each module is documented with its purpose, function signatures, type definitions, and usage examples.

---

## Table of Contents

1. [Engine Module Index](#engine-module-index)
2. [Statistics (`engine/statistics.ts`)](#engine-statistics)
3. [Card Metrics (`engine/card-metrics.ts`)](#engine-card-metrics)
4. [Global Metrics (`engine/global-metrics.ts`)](#engine-global-metrics)
5. [Synergy Diversity Report (`engine/synergy-diversity.ts`)](#engine-synergy-diversity)
6. [Storyline Metrics (`engine/storyline-metrics.ts`)](#engine-storyline-metrics)
7. [Storyline Thread Metrics](#engine-storyline-thread-metrics)
8. [Comparison (`engine/comparison.ts`)](#engine-comparison)
9. [Baseline (`engine/baseline.ts`)](#engine-baseline)
10. [Guardrail Thresholds (`guards/thresholds.ts`)](#guards-thresholds)

---

## Engine Module Index

**File:** `scripts/balance/engine/index.ts`

Barrel file that re-exports all public functions and types from engine sub-modules. Import from here:

```ts
import {
  median, iqr, gini,
  computePickRate, computeWinRateDelta,
  computeScoreDistribution,
  compareMetrics,
  captureBaseline,
  // ... etc
} from '../../scripts/balance/engine';
```

---

## `engine/statistics.ts` {#engine-statistics}

Fundamental statistical helpers for balance analysis. All functions are pure, typed, and handle edge cases (empty arrays, single elements, negative values).

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `median(data)` | `number` | Median of a sorted numeric array. Handles odd/even length, empty (NaN), single-element. |
| `iqr(data)` | `IqrResult` | First quartile, third quartile, and IQR using exclusive method. |
| `gini(data)` | `number` | Gini coefficient (0 = perfect equality, 1 = perfect inequality). Throws on negatives. |
| `hhi(shares)` | `number` | Herfindahl-Hirschman Index (0–10000). Sums of squared shares × 10000. |
| `confidenceInterval(data, z)` | `ConfidenceIntervalResult` | { lower, upper, marginOfError } for given z-score. |

### Types

```ts
interface IqrResult { q1: number; q3: number; iqr: number }
interface ConfidenceIntervalResult { lower: number; upper: number; marginOfError: number }
```

### Examples

```ts
median([1, 3, 5]);              // 3
iqr([1, 2, 3, 4, 5]);           // { q1: 1.5, q3: 4.5, iqr: 3 }
gini([1, 1, 1]);                 // 0 (perfect equality)
hhi([0.5, 0.3, 0.2]);           // 3800 (2500 + 900 + 400)
confidenceInterval([0,1,1,1,0], 1.96); // { lower, upper, marginOfError }
```

---

## `engine/card-metrics.ts` {#engine-card-metrics}

Per-card micro metrics (M1–M7). Each function accepts a card ID and an array of `MonteCarloRunSummary` objects (which may include Phase 1 extended fields). Functions depending on Phase 1 data return `null` when the required field is absent.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `computePickRate(cardId, runs)` | `PickRateResult \| null` | M1: purchases / market appearances. |
| `computeWinRateDelta(cardId, runs)` | `WinRateDeltaResult \| null` | M2: winRate(owned) − winRate(not owned). |
| `computeCostToIncomeRatio(input)` | `number` | M3: cost / baseIncome. Infinity for zero income. |
| `computeSynergyUtilization(cardId, runs)` | `SynergyUtilizationResult \| null` | M4: actual synergy / max possible synergy. |
| `computeUpgradeAdoption(upgradeId, parentId, runs)` | `UpgradeAdoptionResult \| null` | M5: upgrades / parent purchases. |
| `computeEventImpactScore(cardId, runs, fallback?)` | `EventImpactResult` | M6: avg(coinDelta + repDelta). |
| `computeSurvivalRate(cardId, runs)` | `SurvivalRateResult \| null` | M7: wins(owned) / runs(owned). |

### Types

```ts
interface PickRateResult { value: number; purchases: number; appearances: number }
interface WinRateDeltaResult { value: number; winRateWhenOwned: number; winRateWhenNotOwned: number; ownedRuns: number; notOwnedRuns: number }
interface CostToIncomeInput { cost: number; baseIncome: number }
interface SynergyUtilizationResult { value: number; actualBonuses: number; maxPossibleBonuses: number }
interface UpgradeAdoptionResult { value: number; parentPurchases: number; upgrades: number }
interface EventImpactResult { value: number; occurrences: number; reputationWeight: number }
interface SurvivalRateResult { value: number; ownedRuns: number; wins: number }
interface CardDeltas { coinDelta: number; reputationDelta: number }
```

### Phase 1 Dependencies

| Metric | Required Field | Behaviour When Absent |
|--------|---------------|----------------------|
| M1 (Pick Rate) | `marketOffers` | Returns `null` |
| M2 (Win-Rate Delta) | `cardsOwned` | Returns `null` |
| M4 (Synergy Util.) | `incomeBreakdown` | Returns `null` |
| M5 (Upgrade Adopt.) | `cardsOwned` | Returns `null` |
| M7 (Survival Rate) | `cardsOwned` | Returns `null` |
| M3, M6 | None (static / fallback) | Always works |

### Examples

```ts
import { computePickRate } from '../../scripts/balance/engine';

const runs: MonteCarloRunSummary[] = [
  { seed: 's1', result: 'win', ..., cardsOwned: ['biz-bakery'], marketOffers: ['biz-bakery', 'biz-cafe'] },
  { seed: 's2', result: 'loss', ..., cardsOwned: ['biz-cafe'], marketOffers: ['biz-bakery', 'biz-cafe'] },
];

const pr = computePickRate('biz-bakery', runs);
// { value: 0.5, purchases: 1, appearances: 2 }

const delta = computeWinRateDelta('biz-bakery', runs);
// { value: 0.5, winRateWhenOwned: 1, winRateWhenNotOwned: 0.5, ownedRuns: 1, notOwnedRuns: 1 }
```

---

## `engine/global-metrics.ts` {#engine-global-metrics}

Macro-level global metrics (G1–G8). Functions depending on Phase 1 data return `null` when required fields are absent. Static metrics (G1, G2, G5) work immediately.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `computeWinRateByStrategyDifficulty(runs, labels)` | `WinRateMatrixEntry` | G1: Win rate for a strategy × difficulty cell. |
| `computeScoreDistribution(runs)` | `ScoreDistributionResult` | G2: Full score statistics (median, mean, Q1, Q3, IQR, stdDev, min, max). |
| `computeEconomyHealth(runs)` | `EconomyHealthResult \| null` | G3: avgCoins/turn, bankruptcy rate, tightness index. |
| `buildSynergyTypeMap()` | `Record<string, string[]>` | Builds card ID → synergy types from the active business and community-space templates. |
| `computeSynergyDiversity(runs, synergyTypeMap)` | `SynergyDiversityResult \| null` | G4: HHI of synergy type shares across final grids; `synergyTypeMap` is `Record<string, readonly string[]>`. |
| `computeLossModeDecomposition(runs)` | `LossModeDecompositionResult` | G5: bankruptcy/reputation/timeout shares. |
| `computeCardUsageDiversity(runs)` | `CardUsageDiversityResult \| null` | G6: Gini coefficient of card frequencies in won runs. |
| `computeTurnByTurnSnapshots(runs)` | `TurnByTurnSnapshotsResult \| null` | G7: avg coins/rep/score per turn trajectory. |
| `computeTrapCardPrevalence(cardMetrics)` | `TrapCardPrevalenceResult \| null` | G8: cards with winRateDelta < −10% AND pickRate > 20%. |

### Types

```ts
interface WinRateMatrixEntry { strategy: string; difficulty: string; winRate: number; wins: number; totalRuns: number }
interface ScoreDistributionResult { median: number; mean: number; q1: number; q3: number; iqr: number; min: number; max: number; stdDev: number }
interface EconomyHealthResult { avgCoinsPerTurn: number; bankruptcyRate: number; economyTightnessIndex: number }
interface SynergyDiversityResult { hhi: number; synergyTypeShares: Record<string, number> }
interface LossModeDecompositionResult { totalLosses: number; shares: { bankruptcy: number; reputation_collapse: number; turn_exhaustion: number }; counts: {...} }
interface CardUsageDiversityResult { value: number; wonRuns: number; uniqueCards: number }
interface TurnSnapshot { turn: number; avgCoins: number; avgReputation: number; avgScore: number; sampleSize: number }
interface TurnByTurnSnapshotsResult { averages: TurnSnapshot[] }
interface CardMetricSummary { cardId: string; winRateDelta: number | null; pickRate: number | null }
interface TrapCardPrevalenceResult { trapCardCount: number; trapCardIds: string[]; trapCardImpact: number }
```

### Multi-type synergy and `finalGrid`

G4 depends on two Phase 1 contracts:

- **`MonteCarloRunSummary.finalGrid`** — optional `string[]` capturing the
  **template** card IDs of the non-null street-grid slots at run end
  (single-player `simulateSeed`, and `CompetitiveRunSummary` from the shared
  grid). Optional for backward compatibility with stored summaries and
  fixtures; absent means G4 returns `null`. Runtime deck instances append an
  instance counter (`biz-spa-0`); the capture strips it so consumers always
  see the template ID.
- **`buildSynergyTypeMap()`** — `Record<string, string[]>`, built from
  `getBusinessTemplates()` and `getCommunitySpaceTemplates()`; each card maps
  to its full `synergyTypes` list (empty for cards without synergy types).

`computeSynergyDiversity()` counts **every** synergy type a card provides: a
multi-type card with types `A` and `B` contributes +1 to `A` and +1 to `B`, so
the HHI denominator is the total number of synergy-type occurrences (not the
number of cards). Unknown card IDs fall back to the `Unknown` type. Shares are
`count / totalTypeOccurrences`; HHI is `Σ share² × 10000`.

### Examples

```ts
const runs = [
  { seed: 's1', result: 'win', finalScore: 180, ... },
  { seed: 's2', result: 'loss', finalScore: 80, endReason: 'bankruptcy', ... },
];

// G1
const wr = computeWinRateByStrategyDifficulty(runs, { strategy: 'greedy', difficulty: 'medium' });
// { strategy: 'greedy', difficulty: 'medium', winRate: 0.5, wins: 1, totalRuns: 2 }

// G2
const sd = computeScoreDistribution(runs);
// { median: 130, mean: 130, min: 80, max: 180, ... }

// G5
const lm = computeLossModeDecomposition(runs);
// { totalLosses: 1, shares: { bankruptcy: 1, reputation_collapse: 0, turn_exhaustion: 0 }, counts: {...} }

// G4 (multi-type aware)
const synergyTypeMap = buildSynergyTypeMap();
const g4 = computeSynergyDiversity(runs, synergyTypeMap);
// { hhi: 2800, synergyTypeShares: { Food: 0.4, Commerce: 0.2, ... } }
// A card with ['Food', 'Culture'] adds +1 to each type.
```

---

## `engine/synergy-diversity.ts` {#engine-synergy-diversity}

Pure helpers behind the G4 synergy-diversity report CLI
(`scripts/balance/synergy-diversity-report.ts`). The CLI runs the canonical
Monte Carlo profile and writes
[`docs/dev/assets/synergy-diversity-report.md`](assets/synergy-diversity-report.md).

A synergy type is **dominant** when its share of synergy-type occurrences in a
difficulty is **strictly greater than 40%** (`share > 0.40`); exactly 40% is
not dominant. Findings are reported on stderr and in the markdown table.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `SYNERGY_DOMINANCE_THRESHOLD` | `0.4` | Dominance threshold (strictly greater than). |
| `findDominantTypes(shares, threshold?)` | `string[]` | Sorted types whose share exceeds the threshold. |
| `buildSynergyDiversityEntry(difficulty, runs, map, threshold?)` | `SynergyDiversityReportEntry` | G4 entry for one difficulty. |
| `assembleSynergyDiversityReport(entries, threshold?)` | `{ entries, dominance }` | Assembles entries and derives dominance findings. |
| `formatDominanceWarnings(findings, threshold?)` | `string[]` | One warning line per finding. |
| `formatSynergyDiversityMarkdown(report, threshold?)` | `string` | Markdown summary table plus warnings. |
| `formatSynergyDiversityJson(report)` | `string` | Stable JSON representation. |

### Types

```ts
interface DominanceFinding { difficulty: string; synergyType: string; share: number }
interface SynergyDiversityReportEntry { difficulty: string; runs: number; hhi: number; synergyTypeShares: Record<string, number>; dominantTypes: string[] }
interface SynergyDiversityProfile { seeds: number; seedPrefix: string; maxTurns: number; strategy: string }
interface SynergyDiversityReport { label: string; generatedAt: string; commitSha: string | null; profile: SynergyDiversityProfile; entries: SynergyDiversityReportEntry[]; dominance: DominanceFinding[] }
interface SynergyDiversityRuns { difficulty: string; runs: readonly MonteCarloRunSummary[] }
```

### CLI

```bash
# Canonical profile (200 seeds, 60 turns, greedy, Easy/Medium/Hard)
npm run balance:synergy-diversity-report

# Explicit profile; --difficulty filters (omit it for all three difficulties)
npx vite-node src/scripts/balance/synergy-diversity-report.ts \
  --seeds 200 --maxTurns 40 --difficulty Medium --json

# Optional JSON artefact alongside the default markdown output
npx vite-node src/scripts/balance/synergy-diversity-report.ts \
  --out docs/dev/assets/synergy-diversity-report.json
```

Outputs: JSON on stdout with `--json` (and to `--out` when supplied); markdown
summary table to `--md-out` (default
`docs/dev/assets/synergy-diversity-report.md`); one stderr warning line per
dominance finding.

---

## `engine/storyline-metrics.ts` {#engine-storyline-metrics}

Storyline coverage analytics (S1–S4). Each function accepts an array of
`MonteCarloRunSummary` objects whose `storylineEvents` field is populated by
the Monte Carlo harness (one record per storyline event-choice resolution).
All four functions return `null` when no run summary carries a
`storylineEvents` field, matching the graceful-degradation pattern of
M2/M4/M6 and G3/G4/G6/G7.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `computeStorylineFireFrequency(runs)` | `StorylineFireFrequencyResult \| null` | S1: runs and percentage featuring each storyline. |
| `computeChainDepthStats(runs)` | `ChainDepthStatsResult \| null` | S2: mean / median / max chain depth per storyline. |
| `computeCycleStats(runs)` | `CycleStatsResult \| null` | S3: chain-revisit frequency per storyline and per run. |
| `computeChoiceWinRateDelta(runs, eventId)` | `ChoiceWinRateDeltaResult \| null` | S4: accept − reject win-rate delta for a choice event. |
| `KNOWN_STORYLINE_IDS` | `readonly string[]` | The five shipped storylines (always reported by S1). |

### Types

```ts
interface StorylineFireStat { storylineId: string; runCount: number; runPercentage: number; eventCount: number }
interface StorylineFireFrequencyResult { totalRuns: number; byStoryline: Record<string, StorylineFireStat>; storylinesCovered: number }
interface StorylineChainDepthStat { storylineId: string; meanDepth: number; medianDepth: number; maxDepth: number; eventCount: number; runCount: number }
interface ChainDepthStatsResult { byStoryline: Record<string, StorylineChainDepthStat> }
interface StorylineCycleStat { storylineId: string; cycleCount: number; runsWithCycle: number; cycleFrequency: number; cyclesPerRun: number }
interface CycleStatsResult { byStoryline: Record<string, StorylineCycleStat>; totalCycles: number; cycleFrequencyPerRun: number }
interface ChoiceWinRateDeltaResult { eventId: string; value: number; winRateWhenAccept: number; winRateWhenReject: number; acceptRuns: number; rejectRuns: number }
```

### Definitions

- **Chain depth** — the 1-based position of an event within its successor
  chain (root = 1). The harness derives it at capture time: an event whose base
  ID matches the successor queued by the previous event of the same storyline
  continues that chain; otherwise it starts a new chain at depth 1.
- **Cycle occurrence** — a chain transition that revisits a base event ID
  already seen in the current chain (e.g. the shipped
  `evt-tax → evt-tax-inquiry → evt-tax-error → evt-tax` loop).
- **Choice win-rate delta** — a run is classified by its **first** recorded
  choice for the event; `value = winRateWhenAccept − winRateWhenReject`.

### Examples

```ts
import {
  computeStorylineFireFrequency,
  computeChainDepthStats,
  computeCycleStats,
  computeChoiceWinRateDelta,
} from '../../scripts/balance/engine';

const fire = computeStorylineFireFrequency(result.runs);
// { totalRuns: 200, byStoryline: { 'storyline-tax': { runCount: 84, runPercentage: 0.42, eventCount: 96 }, ... }, storylinesCovered: 5 }

const depth = computeChainDepthStats(result.runs);
// { byStoryline: { 'storyline-tax': { meanDepth: 2.1, medianDepth: 2, maxDepth: 7, ... } } }

const cycles = computeCycleStats(result.runs);
// { byStoryline: { 'storyline-tax': { cycleCount: 12, runsWithCycle: 9, cycleFrequency: 0.045, ... } }, totalCycles: 12, cycleFrequencyPerRun: 0.045 }

const delta = computeChoiceWinRateDelta(result.runs, 'evt-tax');
// { eventId: 'evt-tax', value: 0.08, winRateWhenAccept: 0.61, winRateWhenReject: 0.53, acceptRuns: 84, rejectRuns: 40 }
```

---

## `engine/storyline-metrics.ts` — Thread metrics {#engine-storyline-thread-metrics}

Enhanced Storylines / Civic Threads balance evidence (T1–T5,
MS-0MWZ7CC4O001MW60). These metrics read the arc/thread/payoff capture the
Monte Carlo harness adds to each `MonteCarloRunSummary`:
`storylinePool` (selected arc ids), `storylineThreads` (persisted thread
records at run end) and `runPayoffs` (perks and burnout debuffs active at run
end). Each function returns `null` when no run summary carries the field it
needs, matching the S1–S4 graceful-degradation pattern. The mechanic each field
captures is documented in
[storylines.md §3](../game/storylines.md#3-resolution-lifecycle); the payoff
shapes are described in
[§3.5](../game/storylines.md#35-run-payoff-perks-and-burnout-scars-ms-0mwz7c7wh00578yd).

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `computeArcOpenRate(runs)` | `ArcOpenRateResult \| null` | T1: share of selected arcs that opened. |
| `computeUnresolvedAtEndRate(runs)` | `UnresolvedAtEndResult \| null` | T2: share of opened threads still `open`/`beat_due` at run end. |
| `computeFuseStageDistribution(runs)` | `FuseStageDistributionResult \| null` | T3: threads by lifecycle status and stage at run end. |
| `computePerkDebuffIncidence(runs)` | `PerkDebuffIncidenceResult \| null` | T4: runs and records carrying a perk or debuff. |
| `computeStorylineThreadMetrics(runs)` | `StorylineThreadMetricsResult \| null` | T1–T4 bundle (partial capture yields nulls per block). |
| `computeWinRateDeltaVsBaseline(runs, baseline, band?)` | `WinRateDeltaVsBaselineResult \| null` | T5: current − pre-change win rate with band check. |
| `computeLossSurface(runs)` | `LossSurfaceResult` | Re-verifies the shipped loss surface. |
| `STORYLINE_WIN_RATE_BAND` | `number` | Default absolute win-rate band (`0.25`). |

### Types

```ts
interface ArcOpenRunStat { seed: string; selected: number; opened: number; openRate: number }
interface ArcOpenRateResult {
  totalRuns: number; runsWithPool: number; totalSelected: number; totalOpened: number;
  overallOpenRate: number; meanRunOpenRate: number; runsFullyOpen: number; fullyOpenRate: number;
  perRun: ArcOpenRunStat[];
}
interface UnresolvedAtEndResult {
  totalThreads: number; unresolvedThreads: number; unresolvedRate: number;
  resolvedThreads: number; burnedOutThreads: number;
}
interface FuseStageDistributionResult {
  totalThreads: number;
  byStatus: Record<'open' | 'beat_due' | 'resolved' | 'burned_out', number>;
  byStage: Record<string, number>;
}
interface PerkDebuffIncidenceResult {
  totalRuns: number; runsWithPerk: number; runsWithDebuff: number;
  perkIncidence: number; debuffIncidence: number; perkCount: number; debuffCount: number;
}
interface WinRateDeltaVsBaselineResult {
  totalRuns: number; currentWinRate: number; baselineWinRate: number;
  delta: number; band: number; withinBand: boolean;
}
interface LossSurfaceResult {
  totalRuns: number; losses: number; gameLossReasons: Record<string, number>;
  harnessCappedRuns: number; unexpectedLossReasons: string[]; compliant: boolean;
}
```

### Definitions and acceptance bands

- **Arc-open rate** — a selected arc opens when its opening card is drawn, so
  `opened` counts selected arcs with a thread record at run end. The target is
  **100% of selected arcs within the run** (parent AC1/AC6). On the canonical
  200-seed / 60-turn greedy profile the measured rate is well below 100%, and
  the shortfall is **recorded and explained, not tuned away**: the opening week
  is draw-determined from a once-shuffled incident deck of ~117 cards, while a
  winning run resolves only ~10–11 incidents, so openings beyond that horizon
  are never drawn. Pool size and fuse length cannot change a card's draw
  position; forcing 100% would require scheduling openings, which parent AC1
  explicitly forbids.
- **Unresolved at run end** — threads whose status is `open` or `beat_due`.
  `resolved` and `burned_out` are settled.
- **Fuse-stage distribution** — the run-end counts by lifecycle `status` and by
  the persisted `stage` label (`warning` / `crisis`).
- **Perk / debuff incidence** — the share of runs ending with at least one
  `perk` / `debuff` payoff record; a run counts once per kind.
- **Win-rate band** — each difficulty's mean win rate must stay within
  **±0.25 absolute** of the pre-change baseline
  (`STORYLINE_WIN_RATE_BAND`). The band mirrors the Monte Carlo regression
  guardrail tolerance (`monte-carlo-guardrails.test.ts`), so the evidence run
  and the guardrail agree on what "inside the band" means. The pre-change
  reference is the canonical greedy snapshot captured before the seeded
  arc-pool/thread mechanic (source commit `4001972c…`).
- **Loss surface** — the only game loss paths remain `coins < 0`
  (`bankruptcy`) and `reputation <= 0` after turn 1 (`reputation_collapse`).
  Runs stopped by the harness turn cap (`max_turns_cap`) are counted separately
  and are not a game loss path. Any other loss reason makes the surface
  non-compliant.

### Evidence run

Generate the committed evidence file with:

```bash
npm run balance:thread-metrics
# → results/storyline-threads-baseline.json (canonical 200 seeds / 60 turns / greedy)
```

The file records, per difficulty: current vs pre-change win rate and delta,
arc-open, unresolved-at-end, fuse-stage distribution, perk/debuff incidence and
loss-surface verification. It is a reviewed balance artefact, not a runtime
output — the `.gitignore` keeps `results/*` ignored except for this file.

---

## `engine/comparison.ts` {#engine-comparison}

Diff/comparison engine that compares current computed metrics against a committed baseline, computes absolute and percentage deltas, evaluates each against guardrail thresholds, and produces a structured JSON report.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `compareMetrics(current, baseline, thresholds?)` | `ComparisonReport` | Compare current vs baseline metrics with guardrail evaluation. |

### Types

```ts
interface ComparisonEntry {
  metric: string;
  label: string;
  current: number;
  baseline: number;
  delta: number;
  deltaPct: number;
  status: 'pass' | 'flag' | 'fail';
  severity: string;
}
interface ComparisonSummary { passed: number; flagged: number; failed: number; overall: 'pass' | 'flag' | 'fail' }
interface ComparisonMeta { timestamp: string; currentCount: number; baselineCount: number }
interface ComparisonReport { meta: ComparisonMeta; summary: ComparisonSummary; comparisons: ComparisonEntry[] }
```

### Edge Cases

- **Zero baseline:** `deltaPct` returns `Infinity` (positive delta) or `-Infinity` (negative delta).
- **Both zero:** `deltaPct` returns `0`.
- **Empty inputs:** Returns an empty report (`overall: 'pass'`) rather than crashing.
- **Non-overlapping keys:** Only metrics present in both `current` and `baseline` are compared.
- **Unknown metrics:** Metrics not found in thresholds get `status: 'pass'` with `severity: 'info'`.

### Example

```ts
const current = { winRate_greedy_medium: 50, medianScore_greedy_medium: 140 };
const baseline = { winRate_greedy_medium: 45, medianScore_greedy_medium: 130 };
const report = compareMetrics(current, baseline);
// {
//   meta: { timestamp: '...', currentCount: 2, baselineCount: 2 },
//   summary: { passed: 2, flagged: 0, failed: 0, overall: 'pass' },
//   comparisons: [
//     { metric: 'winRate_greedy_medium', current: 50, baseline: 45, delta: 5, deltaPct: 11.11, status: 'pass', ... },
//     { metric: 'medianScore_greedy_medium', current: 140, baseline: 130, delta: 10, deltaPct: 7.69, status: 'pass', ... },
//   ]
// }
```

---

## `engine/baseline.ts` {#engine-baseline}

Baseline capture, validation, and loading utilities. A baseline is a committed snapshot of Monte Carlo results representing the "known good" balance state.

### Exports

| Function | Returns | Description |
|----------|---------|-------------|
| `captureBaseline(metrics, runs, metadata)` | `Baseline` | Creates a typed baseline from Monte Carlo results. |
| `loadBaseline(json)` | `LoadBaselineResult` | Parses and validates a JSON string into a `Baseline`. |
| `validateBaseline(value)` | `value is Baseline` | Structural type guard for baseline shape. |

### Types

```ts
interface BaselineMetadata { strategy: string; difficulty: string }
interface Baseline {
  tag: string;
  timestamp: string;
  strategy: string;
  difficulty: string;
  metrics: MonteCarloMetrics;
  runs: MonteCarloRunSummary[];
}
type LoadBaselineResult = { success: true; baseline: Baseline } | { success: false; error: string };
```

### Example

```ts
const baseline = captureBaseline(metrics, runs, {
  strategy: 'greedy', difficulty: 'medium', tag: 'v1.0',
});
const json = JSON.stringify(baseline, null, 2);
// Saved to docs/dev/assets/baselines/v1.0.json

// Later...
const loaded = loadBaseline(json);
if (loaded.success) {
  console.log(loaded.baseline.tag); // 'v1.0'
}
```

---

## `guards/thresholds.ts` {#guards-thresholds}

Guardrail threshold definitions and evaluation engine. Defines the balance guardrails from PRD §3.3 and provides a function to evaluate a set of computed metrics against these thresholds.

### Exports

| Export | Type | Description |
|--------|------|-------------|
| `GUARDRAIL_THRESHOLDS` | `Record<string, GuardrailThreshold>` | Built-in threshold definitions for all strategy × difficulty combinations. |
| `evaluateGuardrails(metrics, thresholds?)` | `GuardrailResult` | Evaluates metrics against thresholds, returns per-metric status and overall assessment. |

### Types

```ts
type ThresholdSeverity = 'critical' | 'warning' | 'info';
type GuardrailStatus = 'pass' | 'flag' | 'fail';

interface GuardrailThreshold {
  metric: string;
  label: string;
  min: number;
  max: number;
  severity: ThresholdSeverity;
}

interface PerMetricGuardrailResult {
  metric: string; label: string;
  value: number; min: number; max: number;
  severity: ThresholdSeverity;
  status: GuardrailStatus;
  breached: boolean;
}

interface GuardrailResult {
  passed: number; flagged: number; failed: number;
  overall: 'pass' | 'flag' | 'fail';
  perMetric: PerMetricGuardrailResult[];
}
```

### Severity Model

| Severity | Breach Behaviour | Overall Impact |
|----------|-----------------|----------------|
| `critical` | Status `fail` | Overall `fail` |
| `warning` | Status `flag` | Overall `flag` |
| `info` | Status `flag` | Overall `flag` |

### Example

```ts
import { evaluateGuardrails, GUARDRAIL_THRESHOLDS } from '../../scripts/balance/guards/thresholds';

const result = evaluateGuardrails({
  winRate_greedy_medium: 55,  // within 45-75 → pass
  medianScore_greedy_medium: 110, // below 120 → flag (warning)
});
// { passed: 1, flagged: 1, failed: 0, overall: 'flag', ... }
```

---

## Index of All Public Exports

| Module | Exports |
|--------|---------|
| `engine/statistics` | `median`, `iqr`, `gini`, `hhi`, `confidenceInterval` |
| | `IqrResult`, `ConfidenceIntervalResult` |
| `engine/card-metrics` | `computePickRate`, `computeWinRateDelta`, `computeCostToIncomeRatio`, `computeSynergyUtilization`, `computeUpgradeAdoption`, `computeEventImpactScore`, `computeSurvivalRate` |
| | `PickRateResult`, `WinRateDeltaResult`, `CostToIncomeInput`, `SynergyUtilizationResult`, `UpgradeAdoptionResult`, `EventImpactResult`, `SurvivalRateResult`, `CardDeltas` |
| `engine/global-metrics` | `computeWinRateByStrategyDifficulty`, `computeScoreDistribution`, `computeEconomyHealth`, `buildSynergyTypeMap`, `computeSynergyDiversity`, `computeLossModeDecomposition`, `computeCardUsageDiversity`, `computeTurnByTurnSnapshots`, `computeTrapCardPrevalence` |
| | `WinRateMatrixEntry`, `ScoreDistributionResult`, `EconomyHealthResult`, `SynergyDiversityResult`, `LossModeDecompositionResult`, `CardUsageDiversityResult`, `TurnByTurnSnapshotsResult`, `TrapCardPrevalenceResult`, `CardMetricSummary` |
| `engine/synergy-diversity` | `SYNERGY_DOMINANCE_THRESHOLD`, `findDominantTypes`, `buildSynergyDiversityEntry`, `assembleSynergyDiversityReport`, `formatDominanceWarnings`, `formatSynergyDiversityMarkdown`, `formatSynergyDiversityJson` |
| | `DominanceFinding`, `SynergyDiversityReportEntry`, `SynergyDiversityProfile`, `SynergyDiversityReport`, `SynergyDiversityRuns` |
| `engine/storyline-metrics` | `computeStorylineFireFrequency`, `computeChainDepthStats`, `computeCycleStats`, `computeChoiceWinRateDelta`, `KNOWN_STORYLINE_IDS`, `computeArcOpenRate`, `computeUnresolvedAtEndRate`, `computeFuseStageDistribution`, `computePerkDebuffIncidence`, `computeStorylineThreadMetrics`, `computeWinRateDeltaVsBaseline`, `computeLossSurface`, `STORYLINE_WIN_RATE_BAND` |
| | `StorylineFireStat`, `StorylineFireFrequencyResult`, `StorylineChainDepthStat`, `ChainDepthStatsResult`, `StorylineCycleStat`, `CycleStatsResult`, `ChoiceWinRateDeltaResult`, `ArcOpenRunStat`, `ArcOpenRateResult`, `UnresolvedAtEndResult`, `FuseStageDistributionResult`, `PerkDebuffIncidenceResult`, `StorylineThreadMetricsResult`, `WinRateDeltaVsBaselineResult`, `LossSurfaceResult` |
| `engine/comparison` | `compareMetrics` |
| | `ComparisonEntry`, `ComparisonSummary`, `ComparisonMeta`, `ComparisonReport` |
| `engine/baseline` | `captureBaseline`, `loadBaseline`, `validateBaseline` |
| | `Baseline`, `BaselineMetadata`, `LoadBaselineResult` |
| `guards/thresholds` | `evaluateGuardrails`, `GUARDRAIL_THRESHOLDS` |
| | `GuardrailThreshold`, `GuardrailStatus`, `GuardrailResult`, `PerMetricGuardrailResult`, `ThresholdSeverity` |
