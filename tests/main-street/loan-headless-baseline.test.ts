import { describe, expect, it } from 'vitest';
import {
  LOAN_HEADLESS_BASELINE_STRATEGY,
  runEndTurnHeadlessBaseline,
  runMonteCarloHeadlessBaseline,
} from './helpers/loanHeadlessBaseline';

/**
 * Golden baseline of today's headless simulation aggregates (work item
 * MS-0MVPWS45N008PR0X, first slice of the Bank Loans epic
 * MS-0MVL6DZI0000F6CG).
 *
 * Purpose: prove the loan feature leaves loans-off simulations byte-identical
 * to the pre-loan numbers (parent AC8). The values below are captured from
 * the current dev HEAD **before any loan code touches the closing sequence**;
 * they must not drift. Once loans land, the loans-off comparison test
 * exercises the same helper and asserts the same aggregates — any drift is
 * attributable to the slice that introduced it (see the captured golden
 * values in this item's comments).
 *
 * Determinism: every run uses the fixed seed list from the helper; no
 * wall-clock time and no unseeded RNG are involved. The whole file completes
 * in the low single-digit seconds.
 *
 * Loans-disabled note: `loansEnabled` does not exist yet, so these runs are
 * loans-off by construction. When the flag lands it must default to `false`
 * for headless/simulation configs; the later comparison test asserts that.
 *
 * Re-pinned for the thread fuse and beat precedence
 * (MS-0MWZ7C4HQ001STL4): an opened arc's fuse now expires into a beat that
 * takes the week's incident slot, so seeded headless runs resolve different
 * incidents and end earlier than the pre-thread golden. The recorded values
 * were re-captured from the same fixed seed list; the loan feature's own
 * no-drift contract is unchanged.
 */
describe('loan headless determinism baseline (pre-loan golden record)', () => {
  it('plain endTurnHeadless loop matches the recorded baseline', () => {
    const aggregates = runEndTurnHeadlessBaseline();

    expect(aggregates.gamesPlayed).toBe(5);
    expect(aggregates.wins).toBe(0);
    expect(aggregates.losses).toBe(5);
    expect(aggregates.bankruptcies).toBe(5);
    expect(aggregates.meanTurns).toBeCloseTo(21.4, 6);
    expect(aggregates.meanFinalScore).toBeCloseTo(609.8, 6);
  });

  it(`Monte Carlo batch runner (${LOAN_HEADLESS_BASELINE_STRATEGY}) matches the recorded baseline`, () => {
    const aggregates = runMonteCarloHeadlessBaseline();

    expect(aggregates.gamesPlayed).toBe(5);
    expect(aggregates.wins).toBe(2);
    expect(aggregates.losses).toBe(3);
    expect(aggregates.bankruptcies).toBe(3);
    expect(aggregates.meanTurns).toBeCloseTo(14.4, 6);
    expect(aggregates.meanFinalScore).toBeCloseTo(6317, 6);
  });

  it('reproduces the same plain-loop results from a fresh state (seed determinism)', () => {
    const first = runEndTurnHeadlessBaseline();
    const second = runEndTurnHeadlessBaseline();
    expect(second).toEqual(first);
  });
});
