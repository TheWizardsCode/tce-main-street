/**
 * Balance Analysis Engine — barrel file.
 *
 * Re-exports all public functions from engine sub-modules.
 *
 * @module
 */

export { median, iqr, gini, hhi, confidenceInterval } from './statistics';
export type { IqrResult, ConfidenceIntervalResult } from './statistics';

export { captureBaseline, loadBaseline, validateBaseline } from './baseline';
export type { Baseline, BaselineMetadata, LoadBaselineResult } from './baseline';

export {
  computePickRate,
  computeWinRateDelta,
  computeCostToIncomeRatio,
  computePayback,
  computeSynergyUtilization,
  computeUpgradeAdoption,
  computeEventImpactScore,
  computeSurvivalRate,
} from './card-metrics';
export type {
  PickRateResult,
  WinRateDeltaResult,
  CostToIncomeInput,
  PaybackInput,
  PaybackResult,
  SynergyUtilizationResult,
  UpgradeAdoptionResult,
  EventImpactResult,
  SurvivalRateResult,
  CardDeltas,
} from './card-metrics';

export {
  computeWinRateByStrategyDifficulty,
  computeScoreDistribution,
  computeEconomyHealth,
  buildSynergyTypeMap,
  computeSynergyDiversity,
  computeLossModeDecomposition,
  computeCardUsageDiversity,
  computeTurnByTurnSnapshots,
  computeTrapCardPrevalence,
} from './global-metrics';
export type {
  WinRateMatrixEntry,
  ScoreDistributionResult,
  EconomyHealthResult,
  SynergyDiversityResult,
  LossModeDecompositionResult,
  CardUsageDiversityResult,
  TurnByTurnSnapshotsResult,
  TrapCardPrevalenceResult,
  CardMetricSummary,
} from './global-metrics';

export {
  SYNERGY_DOMINANCE_THRESHOLD,
  assembleSynergyDiversityReport,
  buildSynergyDiversityEntry,
  findDominantTypes,
  formatDominanceWarnings,
  formatSynergyDiversityJson,
  formatSynergyDiversityMarkdown,
} from './synergy-diversity';
export type {
  DominanceFinding,
  SynergyDiversityProfile,
  SynergyDiversityReport,
  SynergyDiversityReportEntry,
  SynergyDiversityRuns,
} from './synergy-diversity';

export {
  KNOWN_STORYLINE_IDS,
  computeStorylineFireFrequency,
  computeChainDepthStats,
  computeCycleStats,
  computeChoiceWinRateDelta,
  STORYLINE_WIN_RATE_BAND,
  STORYLINE_UNRESOLVED_STATUSES,
  STORYLINE_GAME_LOSS_REASONS,
  STORYLINE_HARNESS_CAP_REASON,
  computeArcOpenRate,
  computeUnresolvedAtEndRate,
  computeFuseStageDistribution,
  computePerkDebuffIncidence,
  computeStorylineThreadMetrics,
  computeWinRateDeltaVsBaseline,
  computeLossSurface,
} from './storyline-metrics';
export type {
  StorylineFireStat,
  StorylineFireFrequencyResult,
  StorylineChainDepthStat,
  ChainDepthStatsResult,
  StorylineCycleStat,
  CycleStatsResult,
  ChoiceWinRateDeltaResult,
  ArcOpenRunStat,
  ArcOpenRateResult,
  UnresolvedAtEndResult,
  FuseStageDistributionResult,
  PerkDebuffIncidenceResult,
  StorylineThreadMetricsResult,
  WinRateDeltaVsBaselineResult,
  LossSurfaceResult,
} from './storyline-metrics';

export { compareMetrics } from './comparison';
export type {
  ComparisonEntry,
  ComparisonSummary,
  ComparisonMeta,
  ComparisonReport,
} from './comparison';
