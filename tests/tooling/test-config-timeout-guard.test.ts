/**
 * Guard: `.pi/test-config.json` must keep `timeoutPerCommand` at or above the
 * measured loaded-host worst case (MS-0MVTEVJBH003GE8W).
 *
 * The finish gate bounds **each** `suiteCommands` entry — and the `git push`
 * step — by `timeoutPerCommand`. At 1800 s it killed a healthy full suite that
 * measured 2846.6 s on a loaded host and reported the kill as a code failure
 * (`reason: unknown`, `failures: []`). This test fails when the value is
 * lowered below the documented floor, and proves the guard actually guards by
 * running the same evaluation over fixture configs at 1800 s (fails) and
 * 3600 s (passes).
 *
 * The evaluation logic lives in `./test-config-timeout-guard` so the floor,
 * the measurement and the headroom are stated once.
 *
 * @module tests/tooling/test-config-timeout-guard.test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BROWSER_RUNNER_INVOCATION,
  EXPECTED_GROUP_NAMES,
  EXPECTED_SUITE_COMMANDS,
  MEASURED_WORST_CASE_SECONDS,
  MINIMUM_TIMEOUT_PER_COMMAND_SECONDS,
  REQUIRED_HEADROOM_RATIO,
  evaluateTimeoutPerCommand,
  structuralProblems,
  type TestConfigLike,
} from './test-config-timeout-guard';

const REPO_ROOT = path.resolve(__dirname, '../..');
const CONFIG_RELATIVE_PATH = path.join('.pi', 'test-config.json');
const CONFIG_PATH = path.join(REPO_ROOT, CONFIG_RELATIVE_PATH);

function readConfig(configPath: string = CONFIG_PATH): TestConfigLike {
  return JSON.parse(fs.readFileSync(configPath, 'utf8')) as TestConfigLike;
}

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'test-config-timeout-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

describe('the repository config', () => {
  it('sets timeoutPerCommand at or above the measured floor', () => {
    expect(evaluateTimeoutPerCommand(readConfig())).toEqual({ ok: true, message: '' });
  });

  it('is tracked, so every fresh worktree inherits the same value', () => {
    // `implement.py finish` reads `<worktree>/.pi/test-config.json`; a fresh
    // worktree only inherits tracked files.
    expect(fs.existsSync(CONFIG_PATH)).toBe(true);
    expect(readConfig().timeoutPerCommand).toBe(
      MINIMUM_TIMEOUT_PER_COMMAND_SECONDS,
    );
  });

  it('keeps the four-command full suite and every pinned named group', () => {
    const config = readConfig();

    expect(structuralProblems(config)).toEqual([]);
    expect(config.suiteCommands).toEqual([...EXPECTED_SUITE_COMMANDS]);
    expect(Object.keys(config.groups as Record<string, unknown>)).toHaveLength(
      EXPECTED_GROUP_NAMES.length,
    );
  });

  it('pins exactly the groups the config declares, with no duplicates', () => {
    // A duplicate name inflates the pinned count and reports the config as
    // one group short — the shape that landed on dev twice
    // (MS-0MVZGAEF6004Q8XD). Compare as sets so order stays free.
    const declared = Object.keys(readConfig().groups as Record<string, unknown>);

    expect([...new Set(EXPECTED_GROUP_NAMES)]).toEqual([...EXPECTED_GROUP_NAMES]);
    expect([...declared].sort()).toEqual([...EXPECTED_GROUP_NAMES].sort());
  });

  it('runs exactly the bounded suiteCommands for the engine-hub group', () => {
    // AC2: the hub group must not drift from the deliberately bounded full
    // suite. A hub change runs this group, so widening it here (or narrowing
    // suiteCommands) must fail rather than silently changing the gate budget.
    const groups = readConfig().groups as Record<string, { commands: string[] }>;

    expect(groups['main-street-engine-core']).toBeDefined();
    expect(groups['main-street-engine-core'].commands).toEqual([
      ...EXPECTED_SUITE_COMMANDS,
    ]);
  });
});

describe('the pinned browser stages', () => {
  it('routes every pinned browser entry point through the retry runner', () => {
    // The pin is what the guard compares against, so a partial routing edit
    // has to fail here first: every browser entry point names the runner and
    // no browser entry point reaches vitest directly (RISE-0MX60G67X003SDYN).
    const browserCommands = EXPECTED_SUITE_COMMANDS.filter((command) =>
      command.includes('--project browser'),
    );

    expect(browserCommands).toHaveLength(3);
    for (const command of browserCommands) {
      expect(command).toContain(BROWSER_RUNNER_INVOCATION);
      expect(command).not.toMatch(/\bvitest run\b/);
    }
  });

  it('sizes every pinned inner bound inside timeoutPerCommand', () => {
    const config = readConfig();
    const budgetSeconds = config.timeoutPerCommand as number;

    for (const command of EXPECTED_SUITE_COMMANDS) {
      if (!command.includes('--project browser')) continue;
      const bound = Number(/--timeout-ms\s+(\d+)/.exec(command)?.[1] ?? '0');

      expect(bound).toBeGreaterThan(0);
      // Seconds, because `timeoutPerCommand` is declared in seconds.
      expect(bound / 1000).toBeLessThan(budgetSeconds);
    }
  });
});

describe('the documented floor', () => {
  it('covers the measured worst case with the required headroom', () => {
    expect(MEASURED_WORST_CASE_SECONDS).toBeCloseTo(2846.6, 1);
    expect(MINIMUM_TIMEOUT_PER_COMMAND_SECONDS).toBeGreaterThanOrEqual(
      MEASURED_WORST_CASE_SECONDS * (1 + REQUIRED_HEADROOM_RATIO),
    );
  });

  it('is stated in whole minutes so the documented value is unambiguous', () => {
    expect(MINIMUM_TIMEOUT_PER_COMMAND_SECONDS % 60).toBe(0);
  });
});

describe('evaluateTimeoutPerCommand', () => {
  it('fails a config still at the stale 1800 s value, naming the measurement and the floor', () => {
    const verdict = evaluateTimeoutPerCommand({ timeoutPerCommand: 1800 });

    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('1800');
    expect(verdict.message).toContain('2846.6');
    expect(verdict.message).toContain('26 %');
    expect(verdict.message).toContain('3600');
  });

  it('passes a config at the floor', () => {
    expect(
      evaluateTimeoutPerCommand({
        timeoutPerCommand: MINIMUM_TIMEOUT_PER_COMMAND_SECONDS,
      }),
    ).toEqual({ ok: true, message: '' });
  });

  it('passes a config above the floor', () => {
    expect(evaluateTimeoutPerCommand({ timeoutPerCommand: 7200 }).ok).toBe(true);
  });

  it('fails when timeoutPerCommand is absent', () => {
    const verdict = evaluateTimeoutPerCommand({});

    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('missing');
  });

  it('fails when timeoutPerCommand is not a number', () => {
    expect(evaluateTimeoutPerCommand({ timeoutPerCommand: '3600' }).ok).toBe(false);
    expect(
      evaluateTimeoutPerCommand({ timeoutPerCommand: Number.NaN }).ok,
    ).toBe(false);
  });
});

describe('guarding a fixture config on disk', () => {
  function writeFixture(config: TestConfigLike): string {
    const configPath = path.join(temporaryDirectory(), 'test-config.json');
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf8');
    return configPath;
  }

  it('rejects a fixture at 1800 s', () => {
    const configPath = writeFixture({
      ...readConfig(),
      timeoutPerCommand: 1800,
    });

    expect(evaluateTimeoutPerCommand(readConfig(configPath)).ok).toBe(false);
  });

  it('accepts a fixture at 3600 s', () => {
    const configPath = writeFixture({
      ...readConfig(),
      timeoutPerCommand: 3600,
    });

    expect(evaluateTimeoutPerCommand(readConfig(configPath))).toEqual({
      ok: true,
      message: '',
    });
  });
});

describe('structuralProblems', () => {
  const baseConfig = (): TestConfigLike => readConfig();

  it('reports a dropped full-suite command', () => {
    const config = baseConfig();
    const problems = structuralProblems({
      ...config,
      suiteCommands: (config.suiteCommands as string[]).slice(0, 2),
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('four-command full suite');
  });

  it('reports a partial suite even when the command count is unchanged', () => {
    const problems = structuralProblems({
      ...baseConfig(),
      suiteCommands: ['npm --silent test', 'npx vitest run --project unit', 'true'],
    });

    expect(problems[0]).toContain('four-command full suite');
    expect(problems[0]).toContain('MainStreetScene.browser.test.ts');
  });

  it('reports a dropped named group', () => {
    const config = baseConfig();
    const groups = { ...(config.groups as Record<string, unknown>) };
    delete groups['loan-hud-browser'];

    const problems = structuralProblems({ ...config, groups });

    expect(problems.some((problem) => problem.includes('loan-hud-browser'))).toBe(true);
  });

  it('reports an extra group added to the config but not to the pin', () => {
    // The regression this guard caught on dev (MS-0MVZGAEF6004Q8XD): a config
    // edit added a group without adding it to EXPECTED_GROUP_NAMES, so the
    // count check — not only the missing-name check — has to fire.
    const config = baseConfig();
    const groups = {
      ...(config.groups as Record<string, unknown>),
      'unpinned-new-browser': { commands: ['true'], paths: [] },
    };

    const problems = structuralProblems({ ...config, groups });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      `got ${EXPECTED_GROUP_NAMES.length + 1}`,
    );
    expect(problems[0]).toContain('unpinned-new-browser');
  });

  it('reports a missing groups object', () => {
    const problems = structuralProblems({ ...baseConfig(), groups: undefined });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('groups must stay an object');
  });

  it('reports a dropped fourth command', () => {
    const config = baseConfig();
    const problems = structuralProblems({
      ...config,
      suiteCommands: (config.suiteCommands as string[]).slice(0, 3),
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('four-command full suite');
    expect(problems[0]).toContain('MainStreetContextMenu.browser.test.ts');
  });
});
