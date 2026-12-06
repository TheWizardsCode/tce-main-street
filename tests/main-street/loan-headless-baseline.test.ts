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
 *
 * Re-pinned again for run perks and burnout debuffs (MS-0MWZ7C7WH00578YD):
 * a resolved arc now grants a run-scoped perk and a burned-out arc applies a
 * lasting debuff, so headless micro-economy outcomes legitimately move while
 * the loans-off no-drift contract stays intact. Values re-captured from the
 * same fixed seed list.
 *
 * Re-pinned for the arc content rewiring (MS-0MWZ7CA48008JDPJ): the escalated
 * thread beats now present priced / state-conditional interventions, so a
 * seeded run that meets one resolves a choice instead of applying the plain
 * incident immediately and the micro-economy aggregates move with it. The
 * loans-off no-drift contract is unchanged; values re-captured from the same
 * fixed seed list.
 *
 * Re-pinned for the distinct crisis beat cards (MS-0MX9Z9XZY002ADWV): four new
 * incident templates enter the seeded incident pool, shifting every seeded
 * stream. The loans-off no-drift contract is unchanged; values re-captured
 * from the same fixed seed list.
 *
 * Re-pinned for the AI same-turn acquisition premium (MS-0MXAX1TY40051RS8): the
 * AI's `buy-business` now pays the player's composite price (+50% premium when
 * only one action remains), so the market-greedy harness cannot afford as many
 * early acquisitions and the seeded micro-economy ends earlier. Only the
 * Monte Carlo half moves; the plain `endTurnHeadless` loop (no actions) is
 * unchanged. Values re-captured from the same fixed seed list; the loans-off
 * no-drift contract is unchanged.
 */
describe('loan headless determinism baseline (pre-loan golden record)', () => {
  it('plain endTurnHeadless loop matches the recorded baseline', () => {
    const aggregates = runEndTurnHeadlessBaseline();

    expect(aggregates.gamesPlayed).toBe(5);
    expect(aggregates.wins).toBe(0);
    expect(aggregates.losses).toBe(5);
    expect(aggregates.bankruptcies).toBe(5);
    expect(aggregates.meanTurns).toBeCloseTo(11, 6);
    expect(aggregates.meanFinalScore).toBeCloseTo(337.2, 6);
  });

  it(`Monte Carlo batch runner (${LOAN_HEADLESS_BASELINE_STRATEGY}) matches the recorded baseline`, () => {
    const aggregates = runMonteCarloHeadlessBaseline();

    expect(aggregates.gamesPlayed).toBe(5);
    expect(aggregates.wins).toBe(0);
    expect(aggregates.losses).toBe(5);
    expect(aggregates.bankruptcies).toBe(5);
    expect(aggregates.meanTurns).toBeCloseTo(6, 6);
    expect(aggregates.meanFinalScore).toBeCloseTo(327.8, 6);
  });

  it('reproduces the same plain-loop results from a fresh state (seed determinism)', () => {
    const first = runEndTurnHeadlessBaseline();
    const second = runEndTurnHeadlessBaseline();
    expect(second).toEqual(first);
  });
});
