/**
 * Retry-runner recovery shape for a browser WebSocket drop
 * (RISE-0MX60G9UJ000DC68, feeding RISE-0MX5YLCIJ0051J4N).
 *
 * The browser project's Playwright/Chromium WebSocket is closed mid-run when
 * several agent sessions run suites on the same host. Vitest 4 reports that as
 * an **unhandled error that aborts the run before any per-file result exists**:
 *
 *   Test Files   (2)          <- empty passed count, total in parentheses
 *        Tests  1 passed (237)
 *       Errors  1 error
 *
 * `hasTransientRecoveryShape` (`core/scripts/vitest-run-with-retry.ts`) used to
 * recognise only an all-passed summary (`Test Files N passed (N)`) and an
 * attributable failed summary, so this third shape matched neither: the retry
 * never ran and the gate recorded a `test_failure` whose failure list was pure
 * `❯ <frame>` stack lines. This spec pins the recovery shape and — just as
 * importantly — that widening it never masks a genuine failure.
 *
 * Why this lives here and not only in core's own suite: the runner is shipped
 * by the `core` submodule, and **this repository's gate is the consumer**. A
 * future `core` pin that loses `ABORTED_FILE_SUMMARY_RE` must fail this repo's
 * own unit suite rather than quietly re-opening the defect at the dev-push
 * gate.
 *
 * The fixtures under `tests/infra/fixtures/browser-socket-drop/` are the
 * **verbatim** recorded stage output carried in by RISE-0MX60G67X003SDYN. The
 * spec imports the shipped runner and feeds it those recorded bytes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ABORTED_FILE_SUMMARY_RE,
  BROWSER_DROP_SIGNATURE,
  shouldAcceptBothAttempts,
  shouldRetryOnce,
  runWithRetry,
  type VitestRunResult,
} from '../../core/scripts/vitest-run-with-retry';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE_DIR = path.join(
  REPO_ROOT,
  'tests',
  'infra',
  'fixtures',
  'browser-socket-drop',
);

/**
 * The recorded stage output as the gate captures it: the suite command's
 * combined `stdout` and `stderr` (`run_suite` joins them exactly this way).
 */
function recordedDrop(): string {
  const stdout = fs.readFileSync(path.join(FIXTURE_DIR, 'stdout.txt'), 'utf8');
  const stderr = fs.readFileSync(path.join(FIXTURE_DIR, 'stderr.txt'), 'utf8');
  return `${stdout}\n${stderr}`;
}

/**
 * A genuine assertion failure block, in Vitest's own format. Its `AssertionError:`
 * line starts a new error block that carries no transient signature, so the
 * masking guard must refuse it however loudly the drop signature appears
 * elsewhere in the same output.
 */
const GENUINE_ASSERTION_BLOCK = [
  ' FAIL  |browser (chromium)| tests/main-street/MainStreetScene.browser.test.ts > turn flow > deals the opening hand',
  'AssertionError: expected 1 to be 2 // Object.is equality',
  ' ❯ tests/main-street/MainStreetScene.browser.test.ts:412:31',
  '',
].join('\n');

/** Collect the runner's verdict/diagnostic lines so outcomes are assertable. */
function captureWarnings(): { messages: string[]; warn: (msg: string) => void } {
  const messages: string[] = [];
  return { messages, warn: (msg: string) => messages.push(msg) };
}

/** A runner whose every attempt replays one captured output. */
function replay(output: string): {
  run: () => VitestRunResult;
  attempts: () => number;
} {
  let attempts = 0;
  return {
    run: () => {
      attempts += 1;
      return { status: 1, output };
    },
    attempts: () => attempts,
  };
}

describe('the pinned core ships the widened recovery shape', () => {
  it('exports the aborted file-summary shape the drop requires', () => {
    // The export itself is the pin: a `core` bump that drops it fails here.
    expect(ABORTED_FILE_SUMMARY_RE).toBeInstanceOf(RegExp);
    expect(ABORTED_FILE_SUMMARY_RE.test('Test Files   (2)')).toBe(true);
    expect(ABORTED_FILE_SUMMARY_RE.test('Test Files 17 passed (17)')).toBe(false);
  });

  it('carries the Vitest 4 aborted unhandled-error summary in the fixture', () => {
    const stdout = fs.readFileSync(path.join(FIXTURE_DIR, 'stdout.txt'), 'utf8');

    // The empty passed count is the whole point: `Test Files   (2)`.
    expect(stdout).toContain('Test Files   (2)');
    expect(stdout).toContain('Errors  1 error');
    // ... and no branch of the recovery shape can read it as an all-passed or
    // failed summary, which is why the drop used to escape the retry.
    expect(stdout).not.toMatch(/Test Files\s+\d+\s+passed \(\d+\)/);
    expect(stdout).not.toMatch(/Test Files\s+\d+\s+failed/);
  });

  it('carries the browser WebSocket drop signature in its unhandled-error block', () => {
    const stderr = fs.readFileSync(path.join(FIXTURE_DIR, 'stderr.txt'), 'utf8');

    expect(stderr).toContain(BROWSER_DROP_SIGNATURE);
    // The teardown RPC complaint rides in the SAME error block (a `Caused by:`
    // line, not a new `Error:` line), so attribution sees one block — the
    // recorded shape the runner must accept.
    expect(stderr).toContain('[birpc] rpc is closed, cannot call "createTesters"');
    expect(stderr).toContain('Unhandled Error');
  });
});

describe('the aborted unhandled-error shape is recoverable (AC2)', () => {
  it('classifies the recorded drop as transient-recoverable', () => {
    const output = recordedDrop();

    // The direct probe AC2 names: the shape predicate accepts the recorded
    // bytes, so the runner retries instead of reporting a code failure.
    expect(ABORTED_FILE_SUMMARY_RE.test(output)).toBe(true);
    expect(shouldRetryOnce(output)).toBe(true);
  });

  it('allows a both-attempts acceptance for the recorded drop', () => {
    expect(shouldAcceptBothAttempts(recordedDrop())).toBe(true);
  });

  it('retries once and accepts the run as green when both attempts drop', async () => {
    const replaying = replay(recordedDrop());
    const { messages, warn } = captureWarnings();

    const status = await runWithRetry(
      ['--project', 'browser'],
      replaying.run,
      warn,
    );

    expect(replaying.attempts()).toBe(2);
    expect(status).toBe(0);
    expect(messages.join('\n')).toContain(
      '[vitest-runner] attempts=2 status=0 outcome=accepted-transient',
    );
    expect(messages.join('\n')).toContain('[transient-accepted]');
  });
});

describe('the masking guard survives the widened shape (AC3)', () => {
  it('refuses a retry when a genuine assertion block rides along with the drop', () => {
    const output = `${recordedDrop()}\n${GENUINE_ASSERTION_BLOCK}`;

    expect(shouldRetryOnce(output)).toBe(false);
    expect(shouldAcceptBothAttempts(output)).toBe(false);
  });

  it('fails the run without retrying when a genuine failure shares the drop signature', async () => {
    const replaying = replay(`${recordedDrop()}\n${GENUINE_ASSERTION_BLOCK}`);
    const { messages, warn } = captureWarnings();

    const status = await runWithRetry(
      ['--project', 'browser'],
      replaying.run,
      warn,
    );

    expect(replaying.attempts()).toBe(1);
    expect(status).toBe(1);
    expect(messages.join('\n')).toContain(
      '[vitest-runner] attempts=1 status=1 outcome=failed',
    );
    expect(messages.join('\n')).not.toContain('accepted-transient');
  });

  it('refuses a retry when the abort summary carries no attributable error block', () => {
    // The drop signature is present but no error block relates to it, so there
    // is nothing to attribute: fail closed rather than retry blind.
    const output = [
      ' Test Files   (2)',
      '      Tests  1 passed (5)',
      '     Errors  1 error',
      `note: ${BROWSER_DROP_SIGNATURE}`,
      '',
    ].join('\n');

    expect(shouldRetryOnce(output)).toBe(false);
  });

  it('still refuses a genuine failure with no transient signature at all', () => {
    expect(shouldRetryOnce(GENUINE_ASSERTION_BLOCK)).toBe(false);
  });
});
