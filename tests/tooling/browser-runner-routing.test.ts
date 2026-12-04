/**
 * Changed-scope browser gate: routing guard (MS-0MX4RNW9S000AGDF).
 *
 * The changed-scope gate reddened green trees because a browser test file
 * that no declared group covered was run with a plain `vitest run <files>`
 * command — no retry for Chromium's transient
 * `Failed to fetch dynamically imported module` boot failure, and no
 * wall-clock hang bound. The repo-local fix routes every browser test file
 * through a declared group whose commands already use the engine retry runner.
 *
 * This file pins both halves of the contract:
 *
 * 1. **The routing invariant** — `evaluateBrowserRouting` over this repo's
 *    real `.pi/test-config.json` plus every discovered
 *    `tests/**\/*.browser.test.ts` file reports no problems, and the
 *    evaluator is proven to reject the three ways the invariant can break
 *    (uncovered file, unrouted command, unbounded/over-budget command).
 * 2. **The masking contract** — the retry runner the group commands invoke
 *    retries a module-fetch-only failure once and returns the retry's green
 *    status, while a genuine assertion failure (even one accompanied by the
 *    module-fetch text) is never retried and never accepted.
 *
 * @module tests/tooling/browser-runner-routing.test
 */

import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MODULE_FETCH_SIGNATURE,
  parseRunnerArgs,
  runWithRetry,
  type VitestRunner,
} from '../../core/scripts/vitest-run-with-retry';
import {
  BROWSER_TEST_SUFFIX,
  commandArgs,
  evaluateBrowserRouting,
  evaluateChangedScopeRouting,
  innerBoundMs,
  listBrowserTestFiles,
  matchesAnyPathSpec,
  type BrowserRoutingConfig,
  type ChangedScopeRoutingConfig,
} from './browser-runner-routing';
import {
  BROWSER_RUNNER_INVOCATION,
  EXPECTED_ENGINE_HUB_MODULES,
  MINIMUM_TIMEOUT_PER_COMMAND_SECONDS,
} from './test-config-timeout-guard';

const REPO_ROOT = path.resolve(__dirname, '../..');
const CONFIG_PATH = path.join(REPO_ROOT, '.pi', 'test-config.json');

function readConfig(): ChangedScopeRoutingConfig {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ChangedScopeRoutingConfig;
}

/** The canonical template the dependent config child declares. */
const VALID_TEMPLATE = `npx tsx ${BROWSER_RUNNER_INVOCATION} {args} --timeout-ms 2400000`;

/** The browser test files this repo actually ships. */
const BROWSER_FILES = listBrowserTestFiles(REPO_ROOT);

// ── The repository config ────────────────────────────────────

describe('the repository config', () => {
  it('is tracked, so every fresh worktree inherits the routing groups', () => {
    expect(fs.existsSync(CONFIG_PATH)).toBe(true);
  });

  it('discovers the browser test files the guard is meant to cover', () => {
    // Anti-vacuity: an empty walk would make every assertion below pass
    // trivially while the gate stayed unprotected.
    expect(BROWSER_FILES.length).toBeGreaterThan(50);
    expect(BROWSER_FILES).toContain(
      'tests/main-street/cash-line-two-tone.browser.test.ts',
    );
    expect(BROWSER_FILES.every((file) => file.endsWith(BROWSER_TEST_SUFFIX))).toBe(
      true,
    );
  });

  it('covers every browser test file with a group that routes through the retry runner', () => {
    expect(evaluateBrowserRouting(readConfig(), BROWSER_FILES)).toEqual([]);
  });

  it('sizes every inner browser bound inside timeoutPerCommand', () => {
    const config = readConfig();
    const budgetSeconds = config.timeoutPerCommand as number;

    expect(budgetSeconds).toBeGreaterThanOrEqual(
      MINIMUM_TIMEOUT_PER_COMMAND_SECONDS,
    );

    const browserCommands = Object.values(
      config.groups as Record<string, { commands: string[] }>,
    )
      .flatMap((group) => group.commands)
      .filter((command) => command.includes(BROWSER_TEST_SUFFIX));

    expect(browserCommands.length).toBeGreaterThan(0);
    for (const command of browserCommands) {
      const bound = innerBoundMs(command);

      expect(bound).not.toBeNull();
      expect(bound! / 1000).toBeLessThan(budgetSeconds);
      expect(command).toContain(BROWSER_RUNNER_INVOCATION);
    }
  });

  it.fails('declares a vitestCommandTemplate that routes changed-scope commands through the retry runner', () => {
    // Red phase (repo test-first convention): `.pi/test-config.json` has no
    // `vitestCommandTemplate` yet, so passing no hub modules isolates the
    // template seam and the evaluation fails, naming the missing template.
    // The dependent config child (MS-0MX9JARMT006P7SJ) declares it and flips
    // this to a plain `it`; leaving it as `it.fails` afterwards fails the
    // suite, so the guard cannot go stale.
    expect(evaluateChangedScopeRouting(readConfig(), [])).toEqual([]);
  });

  it.fails('covers every pinned engine hub module with a declared group', () => {
    // Red phase: `MainStreetEngine`, `MainStreetEngineActions`,
    // `MainStreetStorylineThreads` and `MainStreetEngineTypes`'s closure
    // currently matches no group's `paths`. The canonical template is supplied
    // so the hub rule is isolated from the template rule; the config child
    // adds the `main-street-engine-core` group and flips this to a plain `it`.
    const config = readConfig();

    expect(
      evaluateChangedScopeRouting(
        { ...config, vitestCommandTemplate: VALID_TEMPLATE },
        EXPECTED_ENGINE_HUB_MODULES,
      ),
    ).toEqual([]);
  });

  it('pins all six incident-derived engine hub modules', () => {
    // Anti-vacuity: an empty pin would make the hub-coverage assertions pass
    // while the mass browser closure stayed un-routed.
    expect(EXPECTED_ENGINE_HUB_MODULES).toHaveLength(6);
    expect(new Set(EXPECTED_ENGINE_HUB_MODULES).size).toBe(6);
    for (const module of EXPECTED_ENGINE_HUB_MODULES) {
      expect(module).toMatch(/^src\/MainStreet.*\.ts$/);
    }
  });
});

// ── The guard actually guards ────────────────────────────────

describe('evaluateBrowserRouting', () => {
  const routed = (files: string[]): string =>
    `npx tsx ${BROWSER_RUNNER_INVOCATION} --project browser --timeout-ms 2400000 ${files.join(' ')}`;

  function fixture(overrides: Partial<BrowserRoutingConfig> = {}): BrowserRoutingConfig {
    return {
      timeoutPerCommand: 3600,
      groups: {
        'routed-browser': {
          commands: [routed(['tests/a.browser.test.ts'])],
          paths: ['tests/a.browser.test.ts'],
        },
      },
      ...overrides,
    };
  }

  it('accepts a fully routed config', () => {
    expect(evaluateBrowserRouting(fixture(), ['tests/a.browser.test.ts'])).toEqual([]);
  });

  it('rejects a browser test file no group covers', () => {
    const problems = evaluateBrowserRouting(fixture(), [
      'tests/a.browser.test.ts',
      'tests/orphan.browser.test.ts',
    ]);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('tests/orphan.browser.test.ts');
    expect(problems[0]).toContain('in no group');
  });

  it('rejects a browser command that bypasses the retry runner', () => {
    const problems = evaluateBrowserRouting(
      fixture({
        groups: {
          'plain-vitest': {
            commands: ['node_modules/.bin/vitest run tests/a.browser.test.ts'],
            paths: ['tests/a.browser.test.ts'],
          },
        },
      }),
      ['tests/a.browser.test.ts'],
    );

    expect(problems.some((problem) => problem.includes('bypasses the retry runner'))).toBe(
      true,
    );
    // The coverage rule also fails: the only covering group is not routed.
    expect(problems.some((problem) => problem.includes('do not name it'))).toBe(true);
  });

  it('rejects a routed command with no inner hang bound', () => {
    const problems = evaluateBrowserRouting(
      fixture({
        groups: {
          unbounded: {
            commands: [
              `npx tsx ${BROWSER_RUNNER_INVOCATION} --project browser tests/a.browser.test.ts`,
            ],
            paths: ['tests/a.browser.test.ts'],
          },
        },
      }),
      ['tests/a.browser.test.ts'],
    );

    expect(problems.some((problem) => problem.includes('hang bound'))).toBe(true);
  });

  it('rejects a routed command whose inner bound does not fit the outer budget', () => {
    const problems = evaluateBrowserRouting(
      fixture({
        timeoutPerCommand: 600,
        groups: {
          overlong: {
            commands: [routed(['tests/a.browser.test.ts'])],
            paths: ['tests/a.browser.test.ts'],
          },
        },
      }),
      ['tests/a.browser.test.ts'],
    );

    expect(problems.some((problem) => problem.includes('is not below timeoutPerCommand'))).toBe(
      true,
    );
  });

  it('rejects a browser group missing the --project browser filter', () => {
    const problems = evaluateBrowserRouting(
      fixture({
        groups: {
          unfiltered: {
            commands: [
              `npx tsx ${BROWSER_RUNNER_INVOCATION} --timeout-ms 2400000 tests/a.browser.test.ts`,
            ],
            paths: ['tests/a.browser.test.ts'],
          },
        },
      }),
      ['tests/a.browser.test.ts'],
    );

    expect(problems.some((problem) => problem.includes('--project browser'))).toBe(true);
  });

  it('rejects a config with no groups at all', () => {
    expect(evaluateBrowserRouting({ timeoutPerCommand: 3600 }, BROWSER_FILES)).toEqual([
      expect.stringContaining('must declare `groups`'),
    ]);
  });
});

// ── Changed-scope runner template and engine-hub coverage ────

describe('evaluateChangedScopeRouting', () => {
  function scopeFixture(
    overrides: Partial<ChangedScopeRoutingConfig> = {},
    hubPaths: readonly string[] = EXPECTED_ENGINE_HUB_MODULES,
  ): ChangedScopeRoutingConfig {
    return {
      timeoutPerCommand: 3600,
      vitestCommandTemplate: VALID_TEMPLATE,
      groups: {
        'engine-hub': {
          commands: ['npm --silent test'],
          paths: [...hubPaths],
        },
      },
      ...overrides,
    };
  }

  it('accepts a fully routed config covering every hub module', () => {
    expect(
      evaluateChangedScopeRouting(scopeFixture(), EXPECTED_ENGINE_HUB_MODULES),
    ).toEqual([]);
  });

  it('rejects a missing template with an actionable message', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({ vitestCommandTemplate: undefined }),
      EXPECTED_ENGINE_HUB_MODULES,
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('vitestCommandTemplate');
    expect(problems[0]).toContain(BROWSER_RUNNER_INVOCATION);
  });

  it('rejects a non-string template', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({ vitestCommandTemplate: 42 }),
      [],
    );

    expect(problems.some((problem) => problem.includes('not a string'))).toBe(true);
  });

  it('rejects a blank template', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({ vitestCommandTemplate: '   ' }),
      [],
    );

    expect(problems.some((problem) => problem.includes('blank'))).toBe(true);
  });

  it('rejects a template without the {args} placeholder', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({
        vitestCommandTemplate: `npx tsx ${BROWSER_RUNNER_INVOCATION} --timeout-ms 2400000`,
      }),
      [],
    );

    expect(problems.some((problem) => problem.includes('{args}'))).toBe(true);
  });

  it('rejects a template that does not name the retry runner', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({
        vitestCommandTemplate:
          'node_modules/.bin/vitest run {args} --timeout-ms 2400000',
      }),
      [],
    );

    expect(
      problems.some(
        (problem) =>
          problem.includes('retry runner') &&
          problem.includes(BROWSER_RUNNER_INVOCATION),
      ),
    ).toBe(true);
  });

  it('rejects a template that embeds --project (the selector injects it)', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({
        vitestCommandTemplate: `npx tsx ${BROWSER_RUNNER_INVOCATION} --project browser {args} --timeout-ms 2400000`,
      }),
      [],
    );

    expect(problems.some((problem) => problem.includes('must not embed `--project`'))).toBe(
      true,
    );
  });

  it('rejects a template with no inner hang bound', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({
        vitestCommandTemplate: `npx tsx ${BROWSER_RUNNER_INVOCATION} {args}`,
      }),
      [],
    );

    expect(problems.some((problem) => problem.includes('hang bound'))).toBe(true);
  });

  it('rejects a non-positive inner hang bound', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({
        vitestCommandTemplate: `npx tsx ${BROWSER_RUNNER_INVOCATION} {args} --timeout-ms 0`,
      }),
      [],
    );

    expect(problems.some((problem) => problem.includes('not positive'))).toBe(true);
  });

  it('rejects an inner bound at or above timeoutPerCommand', () => {
    const problems = evaluateChangedScopeRouting(
      scopeFixture({ timeoutPerCommand: 600 }),
      [],
    );

    expect(problems.some((problem) => problem.includes('not below timeoutPerCommand'))).toBe(
      true,
    );
  });

  it('rejects a pinned hub module no group covers', () => {
    const problems = evaluateChangedScopeRouting(scopeFixture(), [
      ...EXPECTED_ENGINE_HUB_MODULES,
      'src/MainStreetNewHub.ts',
    ]);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('src/MainStreetNewHub.ts');
    expect(problems[0]).toContain('no group');
  });

  it('rejects each hub module that drops out of every group paths', () => {
    for (const module of EXPECTED_ENGINE_HUB_MODULES) {
      const covered = EXPECTED_ENGINE_HUB_MODULES.filter((m) => m !== module);
      const problems = evaluateChangedScopeRouting(
        scopeFixture({}, covered),
        EXPECTED_ENGINE_HUB_MODULES,
      );

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(module);
    }
  });
});

// ── The template-produced argv reaches parseRunnerArgs intact ─

describe('the changed-scope template seam', () => {
  it('forwards --project browser and every file, and consumes the inner bound', () => {
    const files = [
      'tests/a.browser.test.ts',
      'tests/main-street/cash-line-two-tone.browser.test.ts',
    ];
    // Replay exactly what the changed-scope selector does: substitute
    // `{args}` with the bucket project flag plus the sorted file list.
    const command = VALID_TEMPLATE.replace(
      '{args}',
      `--project browser ${files.join(' ')}`,
    );
    // The runner receives the argv after `npx tsx <runner>`.
    const [launcher, tail] = command.split(BROWSER_RUNNER_INVOCATION);

    expect(launcher.trim()).toBe('npx tsx');

    const parsed = parseRunnerArgs(commandArgs(tail));

    // The bound is consumed by the runner, not forwarded to vitest…
    expect(parsed.timeoutMs).toBe(2400000);
    // …while the injected project and every selected file reach vitest.
    expect(parsed.forwarded).toEqual(['--project', 'browser', ...files]);
    expect(parsed.expectedFiles).toEqual([]);
    expect(parsed.expectProjectCoverage).toBe(false);
  });
});

describe('matchesAnyPathSpec', () => {
  it('matches a literal path', () => {
    expect(matchesAnyPathSpec('tests/a.browser.test.ts', ['tests/a.browser.test.ts'])).toBe(
      true,
    );
  });

  it('matches directory globs at any depth, including none', () => {
    expect(matchesAnyPathSpec('tests/a/x.browser.test.ts', ['tests/**/*.browser.test.ts'])).toBe(
      true,
    );
    expect(matchesAnyPathSpec('tests/x.browser.test.ts', ['tests/**/*.browser.test.ts'])).toBe(
      true,
    );
  });

  it('matches a single-segment wildcard without crossing a slash', () => {
    expect(matchesAnyPathSpec('tests/one/x.browser.test.ts', ['tests/*/x.browser.test.ts'])).toBe(
      true,
    );
    expect(matchesAnyPathSpec('tests/one/two/x.browser.test.ts', ['tests/*/x.browser.test.ts'])).toBe(
      false,
    );
  });

  it('keeps regex metacharacters in a spec literal', () => {
    expect(matchesAnyPathSpec('tests/a+b.browser.test.ts', ['tests/a+b.browser.test.ts'])).toBe(
      true,
    );
  });
});

// ── The runner the group commands invoke ─────────────────────

const PASS_OUTPUT = [
  ' Test Files  1 passed (1)',
  '      Tests  6 passed (6)',
].join('\n');

/** The recorded incident shape: the module can never be imported. */
const MODULE_FETCH_FAILURE_OUTPUT = [
  ' FAIL  |browser (chromium)| tests/main-street/cash-line-two-tone.browser.test.ts [ tests/main-street/cash-line-two-tone.browser.test.ts ]',
  'Error: Failed to import test file /repo/tests/main-street/cash-line-two-tone.browser.test.ts',
  `Caused by: TypeError: ${MODULE_FETCH_SIGNATURE}: http://localhost:63315/src/createMainStreetGame.ts`,
  '',
  ' Test Files  1 failed (1)',
  '      Tests  no tests',
].join('\n');

/** A genuine defect: the test does boot, and its assertion is wrong. */
const GENUINE_ASSERTION_OUTPUT = [
  ' FAIL  |browser (chromium)| tests/main-street/cash-line-two-tone.browser.test.ts > two-tone cash line',
  'AssertionError: expected undefined to be defined',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed (1)',
].join('\n');

/** Both classes in one run: the module-fetch signature plus a real failure. */
const MASKING_ATTEMPT_OUTPUT = [
  ' FAIL  |browser (chromium)| tests/main-street/cash-line-two-tone.browser.test.ts [ tests/main-street/cash-line-two-tone.browser.test.ts ]',
  'Error: Failed to import test file /repo/tests/main-street/cash-line-two-tone.browser.test.ts',
  `Caused by: TypeError: ${MODULE_FETCH_SIGNATURE}: http://localhost:63315/src/createMainStreetGame.ts`,
  '',
  ' FAIL  |browser (chromium)| tests/main-street/income-phase-animation.browser.test.ts > synergy phase',
  'AssertionError: expected 0 to be 3 // Object.is equality',
  '',
  ' Test Files  2 failed (2)',
  '      Tests  1 failed (1)',
].join('\n');

describe('the retry runner the browser groups invoke', () => {
  const args = [
    '--project',
    'browser',
    '--timeout-ms',
    '2400000',
    'tests/main-street/cash-line-two-tone.browser.test.ts',
  ];

  function sequenceRunner(
    outputs: Array<{ status: number; output: string }>,
  ): { runner: VitestRunner; attempts: () => number } {
    let calls = 0;
    return {
      runner: () => {
        const result = outputs[Math.min(calls, outputs.length - 1)];
        calls += 1;
        return result;
      },
      attempts: () => calls,
    };
  }

  it('retries a module-fetch boot failure once and returns the green retry', async () => {
    const messages: string[] = [];
    const { runner, attempts } = sequenceRunner([
      { status: 1, output: MODULE_FETCH_FAILURE_OUTPUT },
      { status: 0, output: PASS_OUTPUT },
    ]);

    const status = await runWithRetry(args, runner, (msg) => messages.push(msg), 2_400_000);
    const joined = messages.join('\n');

    expect(status).toBe(0);
    expect(attempts()).toBe(2);
    expect(joined).toContain('[retry]');
    expect(joined).toContain('attempts=2 status=0 outcome=retry-clean');
    // The verdict line carries the forwarded command, so a reader can see the
    // stage ran the browser project under its inner bound.
    expect(joined).toContain('--project browser --timeout-ms 2400000');
    expect(joined).toContain('tests/main-street/cash-line-two-tone.browser.test.ts');
  });

  it('never retries a genuine assertion failure (no masking of a real defect)', async () => {
    const messages: string[] = [];
    const { runner, attempts } = sequenceRunner([
      { status: 1, output: GENUINE_ASSERTION_OUTPUT },
      { status: 0, output: PASS_OUTPUT },
    ]);

    const status = await runWithRetry(args, runner, (msg) => messages.push(msg), 2_400_000);

    expect(status).toBe(1);
    expect(attempts()).toBe(1);
    expect(messages.join('\n')).toContain('attempts=1 status=1 outcome=failed');
  });

  it('refuses the retry when a real failure accompanies the module-fetch signature', async () => {
    const messages: string[] = [];
    const { runner, attempts } = sequenceRunner([
      { status: 1, output: MASKING_ATTEMPT_OUTPUT },
      { status: 0, output: PASS_OUTPUT },
    ]);

    const status = await runWithRetry(args, runner, (msg) => messages.push(msg), 2_400_000);
    const joined = messages.join('\n');

    expect(status).toBe(1);
    expect(attempts()).toBe(1);
    expect(joined).toContain('attempts=1 status=1 outcome=failed');
    expect(joined).not.toContain('[retry]');
  });

  it('keeps the failing status when the module-fetch failure persists on both attempts', async () => {
    const messages: string[] = [];
    const { runner, attempts } = sequenceRunner([
      { status: 1, output: MODULE_FETCH_FAILURE_OUTPUT },
      { status: 1, output: MODULE_FETCH_FAILURE_OUTPUT },
    ]);

    const status = await runWithRetry(args, runner, (msg) => messages.push(msg), 2_400_000);
    const joined = messages.join('\n');

    expect(status).toBe(1);
    expect(attempts()).toBe(2);
    expect(joined).toContain('outcome=retry-failed');
    expect(joined).not.toContain('outcome=accepted-transient');
  });
});
