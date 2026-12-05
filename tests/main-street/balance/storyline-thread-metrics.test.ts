/**
 * Storyline thread balance evidence — metric unit suite
 * (MS-0MWZ7CC4O001MW60).
 *
 * Covers the thread metrics added on top of the S1–S4 storyline analytics:
 *
 * - **T1** arc-open rate per selected arc,
 * - **T2** unresolved-at-run-end rate,
 * - **T3** fuse-stage (status/stage) distribution at run end,
 * - **T4** perk / burnout-debuff incidence,
 * - **T5** win-rate delta versus the pre-change baseline, and
 * - the loss-surface re-verification (`coins < 0` / `reputation <= 0` only).
 *
 * Every function is exercised over synthetic run summaries, and a small real
 * harness run proves the capture is wired and the loss surface holds. A final
 * block asserts the committed evidence file (`results/storyline-threads-
 * baseline.json`) is present and internally consistent.
 *
 * @module
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  computeArcOpenRate,
  computeUnresolvedAtEndRate,
  computeFuseStageDistribution,
  computePerkDebuffIncidence,
  computeStorylineThreadMetrics,
  computeWinRateDeltaVsBaseline,
  computeLossSurface,
  STORYLINE_WIN_RATE_BAND,
} from '../../../src/scripts/balance/engine/storyline-metrics';
import { runMonteCarlo, runAllCombinations } from '../../../src/MainStreetMonteCarlo';
import type { MonteCarloRunSummary } from '../../../src/MainStreetMonteCarlo';
import type { RunPayoffRecord, StorylineThread } from '../../../src/MainStreetStateTypes';

// ---------------------------------------------------------------------------
// Synthetic factories
// ---------------------------------------------------------------------------

/** Builds a persisted thread record with sensible defaults. */
function thread(overrides: Partial<StorylineThread> & { id: string }): StorylineThread {
  return {
    stage: 'warning',
    openedWeek: 5,
    fuseLength: 3,
    weeksElapsed: 0,
    status: 'open',
    ...overrides,
  };
}

/** Builds a persisted payoff record. */
function payoff(kind: 'perk' | 'debuff', arcId = 'storyline-tax'): RunPayoffRecord {
  return {
    id: `${arcId}:${kind}`,
    arcId,
    arcTitle: arcId,
    kind,
    shape: { type: 'income-multiplier', row: null, multiplier: kind === 'perk' ? 1.1 : 0.9 },
    appliedWeek: 5,
    appliedTurn: 5,
    effectiveFromTurn: 6,
  };
}

/**
 * Builds a Monte Carlo run summary. Arc/thread/payoff capture is omitted unless
 * the caller supplies it, so the graceful-degradation paths can be exercised.
 */
function makeRun(overrides: Partial<MonteCarloRunSummary> = {}): MonteCarloRunSummary {
  return {
    seed: 'test-001',
    result: 'win',
    endReason: 'score_threshold',
    finalScore: 150,
    finalCoins: 30,
    turns: 15,
    turnWhenGridHalf: null,
    turnWhenGridFull: null,
    noActionTurns: 0,
    cardsOwned: [],
    marketOffers: [],
    economyHistory: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// T1: arc-open rate
// ---------------------------------------------------------------------------
describe('computeArcOpenRate (T1)', () => {
  it('reports 100% when every selected arc opened', () => {
    const runs = [
      makeRun({
        seed: 'a',
        storylinePool: ['storyline-tax', 'storyline-health'],
        storylineThreads: [
          thread({ id: 'storyline-tax', status: 'resolved' }),
          thread({ id: 'storyline-health', status: 'burned_out' }),
        ],
      }),
    ];

    const result = computeArcOpenRate(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalRuns).toBe(1);
    expect(result.runsWithPool).toBe(1);
    expect(result.totalSelected).toBe(2);
    expect(result.totalOpened).toBe(2);
    expect(result.overallOpenRate).toBe(1);
    expect(result.meanRunOpenRate).toBe(1);
    expect(result.runsFullyOpen).toBe(1);
    expect(result.fullyOpenRate).toBe(1);
  });

  it('measures a partial pool and counts only selected arcs as opened', () => {
    const runs = [
      makeRun({
        seed: 'a',
        storylinePool: ['arc-a', 'arc-b', 'arc-c'],
        // One selected arc opened; a stray non-selected thread is ignored.
        storylineThreads: [thread({ id: 'arc-a' }), thread({ id: 'arc-x' })],
      }),
    ];

    const result = computeArcOpenRate(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalSelected).toBe(3);
    expect(result.totalOpened).toBe(1);
    expect(result.overallOpenRate).toBeCloseTo(1 / 3, 5);
    expect(result.runsFullyOpen).toBe(0);
    expect(result.perRun[0].openRate).toBeCloseTo(1 / 3, 5);
  });

  it('infers the selected set from opened threads when the pool field is absent', () => {
    const runs = [
      makeRun({
        seed: 'a',
        // no storylinePool
        storylineThreads: [thread({ id: 'arc-a' }), thread({ id: 'arc-b' })],
      }),
    ];

    const result = computeArcOpenRate(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalSelected).toBe(2);
    expect(result.totalOpened).toBe(2);
    expect(result.overallOpenRate).toBe(1);
  });

  it('excludes runs with an empty pool from the mean and fully-open rates', () => {
    const runs = [
      makeRun({ seed: 'no-pool', storylinePool: [], storylineThreads: [] }),
      makeRun({ seed: 'opened', storylinePool: ['arc-a'], storylineThreads: [thread({ id: 'arc-a' })] }),
    ];

    const result = computeArcOpenRate(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.runsWithPool).toBe(1);
    expect(result.meanRunOpenRate).toBe(1);
    expect(result.fullyOpenRate).toBe(1);
  });

  it('returns null when no run carries arc/thread capture', () => {
    expect(computeArcOpenRate([makeRun(), makeRun()])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// T2: unresolved-at-end rate
// ---------------------------------------------------------------------------
describe('computeUnresolvedAtEndRate (T2)', () => {
  it('counts `open` and `beat_due` as unresolved and the rest as settled', () => {
    const runs = [
      makeRun({
        storylineThreads: [
          thread({ id: 'a', status: 'open' }),
          thread({ id: 'b', status: 'beat_due' }),
          thread({ id: 'c', status: 'resolved' }),
          thread({ id: 'd', status: 'burned_out' }),
        ],
      }),
    ];

    const result = computeUnresolvedAtEndRate(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalThreads).toBe(4);
    expect(result.unresolvedThreads).toBe(2);
    expect(result.unresolvedRate).toBeCloseTo(0.5, 5);
    expect(result.resolvedThreads).toBe(1);
    expect(result.burnedOutThreads).toBe(1);
  });

  it('reports a zero rate when there are no threads', () => {
    const result = computeUnresolvedAtEndRate([makeRun({ storylineThreads: [] })]);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalThreads).toBe(0);
    expect(result.unresolvedRate).toBe(0);
  });

  it('returns null when no run carries thread capture', () => {
    expect(computeUnresolvedAtEndRate([makeRun()])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// T3: fuse-stage distribution
// ---------------------------------------------------------------------------
describe('computeFuseStageDistribution (T3)', () => {
  it('counts every lifecycle status and persisted stage', () => {
    const runs = [
      makeRun({
        storylineThreads: [
          thread({ id: 'a', status: 'open', stage: 'warning' }),
          thread({ id: 'b', status: 'beat_due', stage: 'crisis' }),
          thread({ id: 'c', status: 'resolved', stage: 'crisis' }),
          thread({ id: 'd', status: 'burned_out', stage: 'crisis' }),
        ],
      }),
      makeRun({
        storylineThreads: [thread({ id: 'e', status: 'open', stage: 'warning' })],
      }),
    ];

    const result = computeFuseStageDistribution(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalThreads).toBe(5);
    expect(result.byStatus).toEqual({ open: 2, beat_due: 1, resolved: 1, burned_out: 1 });
    expect(result.byStage).toEqual({ warning: 2, crisis: 3 });
  });

  it('returns zeroed status counts when there are no threads', () => {
    const result = computeFuseStageDistribution([makeRun({ storylineThreads: [] })]);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalThreads).toBe(0);
    expect(result.byStatus).toEqual({ open: 0, beat_due: 0, resolved: 0, burned_out: 0 });
    expect(result.byStage).toEqual({});
  });

  it('returns null when no run carries thread capture', () => {
    expect(computeFuseStageDistribution([makeRun()])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// T4: perk / debuff incidence
// ---------------------------------------------------------------------------
describe('computePerkDebuffIncidence (T4)', () => {
  it('counts runs and records by kind', () => {
    const runs = [
      makeRun({ seed: 'perk', runPayoffs: [payoff('perk')] }),
      makeRun({ seed: 'debuff', runPayoffs: [payoff('debuff')] }),
      makeRun({ seed: 'both', runPayoffs: [payoff('perk', 'arc-a'), payoff('debuff', 'arc-b')] }),
      makeRun({ seed: 'none', runPayoffs: [] }),
    ];

    const result = computePerkDebuffIncidence(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.totalRuns).toBe(4);
    expect(result.runsWithPerk).toBe(2);
    expect(result.runsWithDebuff).toBe(2);
    expect(result.perkIncidence).toBeCloseTo(0.5, 5);
    expect(result.debuffIncidence).toBeCloseTo(0.5, 5);
    expect(result.perkCount).toBe(2);
    expect(result.debuffCount).toBe(2);
  });

  it('returns null when no run carries payoff capture', () => {
    expect(computePerkDebuffIncidence([makeRun()])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Aggregate bundle
// ---------------------------------------------------------------------------
describe('computeStorylineThreadMetrics', () => {
  it('returns the full bundle for a complete capture', () => {
    const runs = [
      makeRun({
        storylinePool: ['arc-a'],
        storylineThreads: [thread({ id: 'arc-a', status: 'resolved' })],
        runPayoffs: [payoff('perk', 'arc-a')],
      }),
    ];

    const result = computeStorylineThreadMetrics(runs);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.arcOpen?.overallOpenRate).toBe(1);
    expect(result.unresolved?.unresolvedRate).toBe(0);
    expect(result.fuseStages?.totalThreads).toBe(1);
    expect(result.payoffs?.perkIncidence).toBe(1);
  });

  it('returns null for the payoff block when only thread capture is present', () => {
    const result = computeStorylineThreadMetrics([
      makeRun({ storylinePool: ['arc-a'], storylineThreads: [] }),
    ]);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.arcOpen).not.toBeNull();
    expect(result.payoffs).toBeNull();
  });

  it('returns null when no run carries any capture', () => {
    expect(computeStorylineThreadMetrics([makeRun()])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// T5: win-rate delta versus baseline
// ---------------------------------------------------------------------------
describe('computeWinRateDeltaVsBaseline (T5)', () => {
  it('reports a delta inside the default band', () => {
    const runs = [
      makeRun({ result: 'win' }),
      makeRun({ result: 'win' }),
      makeRun({ result: 'loss' }),
      makeRun({ result: 'loss' }),
    ];

    const result = computeWinRateDeltaVsBaseline(runs, 0.4);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.currentWinRate).toBeCloseTo(0.5, 5);
    expect(result.baselineWinRate).toBe(0.4);
    expect(result.delta).toBeCloseTo(0.1, 5);
    expect(result.band).toBe(STORYLINE_WIN_RATE_BAND);
    expect(result.withinBand).toBe(true);
  });

  it('flags a delta outside the band', () => {
    const runs = [makeRun({ result: 'win' }), makeRun({ result: 'win' })];
    const result = computeWinRateDeltaVsBaseline(runs, 0.2, 0.1);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.delta).toBeCloseTo(0.8, 5);
    expect(result.withinBand).toBe(false);
  });

  it('returns null with no runs', () => {
    expect(computeWinRateDeltaVsBaseline([], 0.5)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Loss-surface re-verification
// ---------------------------------------------------------------------------
describe('computeLossSurface', () => {
  it('is compliant for the shipped game loss reasons', () => {
    const result = computeLossSurface([
      makeRun({ result: 'loss', endReason: 'bankruptcy' }),
      makeRun({ result: 'loss', endReason: 'reputation_collapse' }),
      makeRun({ result: 'win', endReason: 'score_threshold' }),
    ]);
    expect(result.losses).toBe(2);
    expect(result.gameLossReasons).toEqual({ bankruptcy: 1, reputation_collapse: 1 });
    expect(result.unexpectedLossReasons).toEqual([]);
    expect(result.compliant).toBe(true);
  });

  it('counts the harness cap separately from game losses', () => {
    const result = computeLossSurface([
      makeRun({ result: 'loss', endReason: 'max_turns_cap' }),
    ]);
    expect(result.losses).toBe(1);
    expect(result.harnessCappedRuns).toBe(1);
    expect(result.gameLossReasons).toEqual({});
    expect(result.compliant).toBe(true);
  });

  it('flags a loss reason outside the game surface and the harness cap', () => {
    const result = computeLossSurface([
      makeRun({ result: 'loss', endReason: 'thread_burnout_kill' }),
    ]);
    expect(result.unexpectedLossReasons).toEqual(['thread_burnout_kill']);
    expect(result.compliant).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Harness capture + real loss surface
// ---------------------------------------------------------------------------
describe('harness capture and loss surface', () => {
  it('captures pool, threads and payoffs on every run summary', () => {
    const result = runMonteCarlo({
      seeds: ['threads-capture-1', 'threads-capture-2', 'threads-capture-3'],
      maxTurns: 30,
      strategy: 'greedy',
    });

    expect(result.runs).toHaveLength(3);
    for (const run of result.runs) {
      expect(Array.isArray(run.storylinePool)).toBe(true);
      expect(Array.isArray(run.storylineThreads)).toBe(true);
      expect(Array.isArray(run.runPayoffs)).toBe(true);
      // Every opened thread belongs to the selected pool, with no duplicates.
      const pool = new Set(run.storylinePool);
      const ids = (run.storylineThreads ?? []).map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(pool.has(id)).toBe(true);
    }
  }, 120_000);

  it('reports a compliant loss surface over a real harness batch', () => {
    const seeds = Array.from({ length: 8 }, (_, i) => `threads-loss-${i}`);
    const combinations = runAllCombinations({
      seeds,
      maxTurns: 60,
      strategies: ['greedy'],
      difficulties: ['Easy', 'Medium', 'Hard'],
    });

    for (const combo of combinations) {
      const loss = computeLossSurface(combo.runs);
      // The mechanic adds no loss path: only `coins < 0` / `reputation <= 0`
      // (plus the documented harness cap) may end a run.
      expect(loss.unexpectedLossReasons, `${combo.difficulty} unexpected loss reasons`).toEqual([]);
      expect(loss.compliant, `${combo.difficulty} loss surface`).toBe(true);
    }
  }, 180_000);
});

// ---------------------------------------------------------------------------
// Committed evidence file
// ---------------------------------------------------------------------------
describe('committed storyline thread balance evidence', () => {
  const evidencePath = resolve(process.cwd(), 'results/storyline-threads-baseline.json');

  interface EvidenceDocument {
    profile: { seeds: number; maxTurns: number; strategy: string };
    acceptance: { winRateBand: number; arcOpenShortfall: string };
    difficulties: Array<{
      difficulty: string;
      winRate: number;
      preThreadWinRate: number;
      winRateDelta: number;
      winRateBand: number;
      withinBand: boolean;
      arcOpen: { totalSelected: number; totalOpened: number; overallOpenRate: number } | null;
      unresolved: { totalThreads: number } | null;
      fuseStages: { totalThreads: number } | null;
      payoffs: { totalRuns: number } | null;
      lossSurface: { compliant: boolean; unexpectedLossReasons: string[] };
    }>;
  }

  function loadEvidence(): EvidenceDocument {
    return JSON.parse(readFileSync(evidencePath, 'utf-8')) as EvidenceDocument;
  }

  it('exists on the canonical profile and covers every difficulty', () => {
    const evidence = loadEvidence();
    expect(evidence.profile.seeds).toBe(200);
    expect(evidence.profile.maxTurns).toBe(60);
    expect(evidence.profile.strategy).toBe('greedy');
    expect(evidence.difficulties.map((d) => d.difficulty)).toEqual(['Easy', 'Medium', 'Hard']);
  });

  it('records every thread metric for each difficulty', () => {
    const evidence = loadEvidence();
    for (const d of evidence.difficulties) {
      expect(d.arcOpen, `${d.difficulty} arcOpen`).not.toBeNull();
      expect(d.unresolved, `${d.difficulty} unresolved`).not.toBeNull();
      expect(d.fuseStages, `${d.difficulty} fuseStages`).not.toBeNull();
      expect(d.payoffs, `${d.difficulty} payoffs`).not.toBeNull();
      expect(d.arcOpen!.totalOpened).toBeLessThanOrEqual(d.arcOpen!.totalSelected);
      expect(d.arcOpen!.overallOpenRate).toBeGreaterThanOrEqual(0);
      expect(d.arcOpen!.overallOpenRate).toBeLessThanOrEqual(1);
    }
  });

  it('keeps each difficulty inside the stated win-rate band', () => {
    const evidence = loadEvidence();
    expect(evidence.acceptance.winRateBand).toBe(STORYLINE_WIN_RATE_BAND);
    for (const d of evidence.difficulties) {
      expect(d.winRateBand).toBe(STORYLINE_WIN_RATE_BAND);
      expect(Math.abs(d.winRateDelta), `${d.difficulty} delta`).toBeLessThanOrEqual(d.winRateBand);
      expect(d.withinBand, `${d.difficulty} within band`).toBe(true);
    }
  });

  it('records a compliant loss surface for every difficulty', () => {
    const evidence = loadEvidence();
    for (const d of evidence.difficulties) {
      expect(d.lossSurface.unexpectedLossReasons, `${d.difficulty} unexpected`).toEqual([]);
      expect(d.lossSurface.compliant, `${d.difficulty} compliant`).toBe(true);
    }
  });

  it('records the arc-open shortfall explanation', () => {
    const evidence = loadEvidence();
    // Any shortfall from the 100% target must be explained, not silent.
    const allOpen = evidence.difficulties.every(
      (d) => d.arcOpen !== null && d.arcOpen.overallOpenRate === 1,
    );
    if (!allOpen) {
      expect(evidence.acceptance.arcOpenShortfall.length).toBeGreaterThan(0);
    }
  });
});
