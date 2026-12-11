#!/usr/bin/env tsx
/**
 * Storyline thread balance evidence report (MS-0MWZ7CC4O001MW60).
 *
 * Runs the Monte Carlo harness on the shipped canonical profile (200 seeds,
 * 60-turn cap, greedy) and reports the Enhanced Storylines/thread metrics
 * alongside the win-rate delta against the pre-change baseline:
 *
 * - arc-open rate per selected arc (and per-run),
 * - unresolved-at-run-end rate,
 * - fuse-stage distribution at run end,
 * - perk / burnout-debuff incidence,
 * - loss-surface verification (`coins < 0` / `reputation <= 0` after turn 1),
 * - mean win rate per difficulty versus the pre-change baseline, with the
 *   recorded acceptance band.
 *
 * The output is a compact JSON evidence file (no per-run payloads) written to
 * `results/storyline-threads-baseline.json` and intended to be committed.
 *
 * Usage:
 *   npx vite-node src/scripts/balance/thread-metrics-report.ts
 *   npx vite-node src/scripts/balance/thread-metrics-report.ts --seeds 200 --out results/storyline-threads-baseline.json
 *
 * ## Pre-change baseline
 *
 * `PRE_THREAD_BASELINE` records the canonical greedy snapshot captured before
 * the seeded arc-pool / thread mechanic landed (source commit `4001972c`,
 * `docs/dev/assets/monte-carlo-baseline.json` at that commit). The committed
 * asset was regenerated during the epic, so the pre-change figures are pinned
 * here with their source commit rather than read from the mutable asset.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { runAllCombinations } from '../../MainStreetMonteCarlo';
import type { CombinationResult } from '../../MainStreetMonteCarlo';
import type { DifficultyName } from '../../MainStreetDifficulty';
import { currentCommitShaFull } from './baseline-blocks';
import {
  STORYLINE_WIN_RATE_BAND,
  computeArcOpenRate,
  computeUnresolvedAtEndRate,
  computeFuseStageDistribution,
  computePerkDebuffIncidence,
  computeWinRateDeltaVsBaseline,
  computeLossSurface,
} from './engine/storyline-metrics';

/** Difficulty preset used by the canonical profile. */
const DIFFICULTIES: DifficultyName[] = ['Easy', 'Medium', 'Hard'];

/**
 * Canonical pre-change greedy snapshot, captured before the seeded arc-pool
 * and thread mechanic landed.
 *
 * Source: `docs/dev/assets/monte-carlo-baseline.json` at commit
 * `4001972c26beb1295dc89ab96ea5a70e8f20e311` (generated 2026-10-15).
 */
const PRE_THREAD_BASELINE = {
  sourceCommitSha: '4001972c26beb1295dc89ab96ea5a70e8f20e311',
  generatedAt: '2026-10-15T10:55:45.528Z',
  seeds: 200,
  maxTurns: 60,
  strategy: 'greedy',
  winRateByDifficulty: {
    Easy: 0.715,
    Medium: 0.605,
    Hard: 0.27,
  } as Record<DifficultyName, number>,
};

interface CliArgs {
  seeds: number;
  maxTurns: number;
  out: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args = [...argv];
  const get = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx === -1 ? undefined : args[idx + 1];
  };
  const seeds = Number.parseInt(get('--seeds') ?? '200', 10);
  const maxTurns = Number.parseInt(get('--max-turns') ?? get('--maxTurns') ?? '60', 10);
  const out = get('--out') ?? 'results/storyline-threads-baseline.json';
  if (!Number.isFinite(seeds) || seeds <= 0) throw new Error('--seeds must be a positive integer');
  if (!Number.isFinite(maxTurns) || maxTurns <= 0) {
    throw new Error('--max-turns must be a positive integer');
  }
  return { seeds, maxTurns, out };
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(resolve(filePath)), { recursive: true });
}

/** One difficulty's evidence block. */
interface DifficultyEvidence {
  difficulty: DifficultyName;
  winRate: number;
  preThreadWinRate: number;
  winRateDelta: number;
  winRateBand: number;
  withinBand: boolean;
  arcOpen: Omit<NonNullable<ReturnType<typeof computeArcOpenRate>>, 'perRun'> | null;
  unresolved: ReturnType<typeof computeUnresolvedAtEndRate>;
  fuseStages: ReturnType<typeof computeFuseStageDistribution>;
  payoffs: ReturnType<typeof computePerkDebuffIncidence>;
  lossSurface: ReturnType<typeof computeLossSurface>;
}

/** The committed evidence document. */
interface ThreadMetricsEvidence {
  source: string;
  generatedAt: string;
  commitSha: string | null;
  profile: { seeds: number; maxTurns: number; strategy: string; seedPrefix: string };
  preThreadBaseline: typeof PRE_THREAD_BASELINE;
  acceptance: {
    winRateBand: number;
    winRateBandRationale: string;
    arcOpenTarget: string;
    arcOpenShortfall: string;
  };
  difficulties: DifficultyEvidence[];
}

/**
 * Explains why the measured arc-open rate is below 100% on the canonical
 * profile.
 *
 * The opening week is draw-determined (parent AC1): a selected arc opens when
 * its opening card is drawn from the once-shuffled incident deck, never on a
 * scheduled week. The shipped deck holds ~117 incident cards while a winning
 * greedy run resolves only ~10–11 incidents, so an opening card past that
 * horizon is not reached. The pool size and fuse length cannot change a card's
 * draw position; making 100% hold would require scheduling/placing openings,
 * which parent AC1 explicitly forbids. The measured rate is therefore recorded
 * and explained rather than tuned away.
 */
function arcOpenShortfallNote(overallRate: number): string {
  return (
    `Measured overall arc-open rate ${(overallRate * 100).toFixed(1)}% ` +
    '(selected arc openings drawn within the run). Opening is draw-determined ' +
    'from the once-shuffled incident deck (~117 cards) while a winning run ' +
    'resolves ~10–11 incidents, so openings beyond that horizon are not drawn. ' +
    'Pool size and fuse length cannot change draw position; forcing 100% would ' +
    'require scheduling openings, which parent AC1 forbids. Recorded and ' +
    'explained, not silently accepted.'
  );
}

function buildEvidence(parsed: CliArgs, combinations: CombinationResult[]): ThreadMetricsEvidence {
  const difficulties: DifficultyEvidence[] = combinations.map((combo) => {
    const preThread = PRE_THREAD_BASELINE.winRateByDifficulty[combo.difficulty];
    const winRateDelta = computeWinRateDeltaVsBaseline(combo.runs, preThread, STORYLINE_WIN_RATE_BAND);
    const arc = computeArcOpenRate(combo.runs);
    const arcOpen = arc
      ? (() => {
          const { perRun: _perRun, ...aggregate } = arc;
          return aggregate;
        })()
      : null;
    return {
      difficulty: combo.difficulty,
      winRate: combo.metrics.winRate,
      preThreadWinRate: preThread,
      winRateDelta: winRateDelta?.delta ?? 0,
      winRateBand: STORYLINE_WIN_RATE_BAND,
      withinBand: winRateDelta?.withinBand ?? false,
      arcOpen,
      unresolved: computeUnresolvedAtEndRate(combo.runs),
      fuseStages: computeFuseStageDistribution(combo.runs),
      payoffs: computePerkDebuffIncidence(combo.runs),
      lossSurface: computeLossSurface(combo.runs),
    };
  });

  const totalSelected = difficulties.reduce((sum, d) => sum + (d.arcOpen?.totalSelected ?? 0), 0);
  const totalOpened = difficulties.reduce((sum, d) => sum + (d.arcOpen?.totalOpened ?? 0), 0);
  const overallArcOpen = totalSelected > 0 ? totalOpened / totalSelected : 0;

  return {
    source: 'Generated by src/scripts/balance/thread-metrics-report.ts (runAllCombinations)',
    generatedAt: new Date().toISOString(),
    commitSha: currentCommitShaFull() ?? null,
    profile: {
      seeds: parsed.seeds,
      maxTurns: parsed.maxTurns,
      strategy: PRE_THREAD_BASELINE.strategy,
      seedPrefix: 'mc-balance',
    },
    preThreadBaseline: PRE_THREAD_BASELINE,
    acceptance: {
      winRateBand: STORYLINE_WIN_RATE_BAND,
      winRateBandRationale:
        'Absolute win-rate band of ±0.25 per difficulty, matching the Monte Carlo ' +
        'regression guardrail tolerance (monte-carlo-guardrails.test.ts). Tightening ' +
        'it is a deliberate producer decision, never an implicit default.',
      arcOpenTarget:
        '100% of selected arcs open within the run (parent AC1/AC6 target).',
      arcOpenShortfall: arcOpenShortfallNote(overallArcOpen),
    },
    difficulties,
  };
}

function formatHuman(evidence: ThreadMetricsEvidence): string {
  const lines: string[] = [];
  lines.push('═══════════════════════════════════════════════════════════');
  lines.push('  Storyline thread balance evidence');
  lines.push(`  Generated: ${evidence.generatedAt}`);
  lines.push(`  Commit:    ${evidence.commitSha ?? 'unknown'}`);
  lines.push(
    `  Profile:   ${evidence.profile.seeds} seeds, ${evidence.profile.maxTurns} turns, ${evidence.profile.strategy}`,
  );
  lines.push('═══════════════════════════════════════════════════════════');
  for (const d of evidence.difficulties) {
    lines.push('');
    lines.push(`── ${d.difficulty} ──`);
    lines.push(
      `  win rate ${d.winRate.toFixed(3)} vs pre-change ${d.preThreadWinRate.toFixed(3)} ` +
        `(Δ ${d.winRateDelta >= 0 ? '+' : ''}${d.winRateDelta.toFixed(3)}, band ±${d.winRateBand}) ` +
        `${d.withinBand ? 'IN BAND' : 'OUT OF BAND'}`,
    );
    if (d.arcOpen) {
      lines.push(
        `  arc-open  ${(d.arcOpen.overallOpenRate * 100).toFixed(1)}% overall, ` +
          `${(d.arcOpen.fullyOpenRate * 100).toFixed(1)}% of runs fully open ` +
          `(${d.arcOpen.totalOpened}/${d.arcOpen.totalSelected})`,
      );
    }
    if (d.unresolved) {
      lines.push(
        `  unresolved at end ${(d.unresolved.unresolvedRate * 100).toFixed(1)}% ` +
          `(${d.unresolved.unresolvedThreads}/${d.unresolved.totalThreads})`,
      );
    }
    if (d.fuseStages) {
      lines.push(
        `  fuse stages  resolved ${d.fuseStages.byStatus.resolved}, ` +
          `burned_out ${d.fuseStages.byStatus.burned_out}, ` +
          `open ${d.fuseStages.byStatus.open}, beat_due ${d.fuseStages.byStatus.beat_due}`,
      );
    }
    if (d.payoffs) {
      lines.push(
        `  payoffs   perk ${(d.payoffs.perkIncidence * 100).toFixed(1)}% of runs, ` +
          `debuff ${(d.payoffs.debuffIncidence * 100).toFixed(1)}% of runs`,
      );
    }
    lines.push(
      `  loss surface ${d.lossSurface.compliant ? 'COMPLIANT' : 'NON-COMPLIANT'} ` +
        `(game losses ${JSON.stringify(d.lossSurface.gameLossReasons)}, ` +
        `harness-capped ${d.lossSurface.harnessCappedRuns})`,
    );
  }
  lines.push('');
  lines.push('Arc-open note:');
  lines.push(`  ${evidence.acceptance.arcOpenShortfall}`);
  lines.push('');
  return lines.join('\n');
}

function main(): void {
  const parsed = parseArgs(process.argv.slice(2));
  const seeds = Array.from({ length: parsed.seeds }, (_, i) => `mc-balance-${i}`);
  const combinations = runAllCombinations({
    seeds,
    maxTurns: parsed.maxTurns,
    strategies: ['greedy'],
    difficulties: DIFFICULTIES,
  });
  const evidence = buildEvidence(parsed, combinations);
  ensureParentDir(parsed.out);
  writeFileSync(resolve(parsed.out), `${JSON.stringify(evidence, null, 2)}\n`, 'utf-8');
  process.stdout.write(`${formatHuman(evidence)}\n`);
  process.stdout.write(`Evidence written to ${parsed.out}\n`);
}

main();
