/**
 * The browser stage runs through the retry runner, and a pure browser drop is
 * never reported as a test failure (RISE-0MX60G67X003SDYN, mirroring
 * `tce-the-rising`'s `tests/infra/browser-suite-retry-routing.test.ts`).
 *
 * Two defects are pinned here, because fixing only one of them leaves the gate
 * red for a green tree:
 *
 * 1. **Routing.** `.pi/test-config.json` invoked every browser stage — the
 *    three browser `suiteCommands` entries and every `groups.*-browser` command
 *    — with `npx vitest run --project browser …` directly, so the retry-once
 *    policy and its browser-drop signature handling in
 *    `core/scripts/vitest-run-with-retry.ts` were dead code in this repo. They
 *    now route through the runner.
 * 2. **Classification.** With no retry runner in the pipeline, a dropped
 *    browser socket produced an unhandled-error summary whose only failure
 *    evidence was `❯ <frame>` stack lines, so the suite parser invented
 *    frame-named "failures" and the gate reported `test_failure` for a pure
 *    transport drop. Routed through the runner, the same recorded output is
 *    green after retry and its records land on `discarded_failures` — the
 *    `retry_discarded_failures` notice, never per-test failures.
 *
 * The evidence is the drop shape recorded by RISE-0MX4QPZJN0053X0S (cache entry
 * `3945fcc58062dc3202d9b2b5ec423fc2`), committed verbatim under
 * `tests/infra/fixtures/browser-socket-drop/`. The parser and classifier are
 * the real test-skill ones, imported in a subprocess exactly as the pre-push
 * hook and `implement.py finish` import them (never re-implemented here).
 *
 * Config-shape assertions always run; the behavioural proofs skip when the
 * framework install (and so the test skill) is absent.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE_DIR = path.join(
  REPO_ROOT,
  'tests',
  'infra',
  'fixtures',
  'browser-socket-drop',
);

/** The runner every browser-suite command must execute. */
const RUNNER_INVOCATION = 'core/scripts/vitest-run-with-retry.ts';

/** The inner wall-clock bound every routed browser stage carries. */
const BROWSER_TIMEOUT_MS = 2_400_000;

/** How the gate reports a retry-recovered stage (stable code). */
const RETRY_DISCARDED_NOTICE = 'retry_discarded_failures';

/** How the gate reports a genuine code failure. */
const TEST_FAILURE_KIND = 'test_failure';

interface TestConfig {
  timeoutPerCommand: number;
  suiteCommands: string[];
  groups?: Record<string, { commands: string[]; paths: string[] }>;
}

function readTestConfig(): TestConfig {
  return JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, '.pi', 'test-config.json'), 'utf8'),
  ) as TestConfig;
}

/**
 * Every browser stage command this repository declares, with its origin.
 *
 * A command counts as a browser stage when it names the `browser` project —
 * the shape the retry runner has to wrap. Nothing is listed by hand, so a new
 * group or suite entry is covered the moment it is declared.
 */
function declaredBrowserCommands(): { origin: string; command: string }[] {
  const config = readTestConfig();
  const declared: { origin: string; command: string }[] = [];

  config.suiteCommands.forEach((command, index) => {
    if (command.includes('--project browser')) {
      declared.push({ origin: `suiteCommands[${index}]`, command });
    }
  });

  for (const [name, group] of Object.entries(config.groups ?? {})) {
    group.commands.forEach((command, index) => {
      if (command.includes('--project browser')) {
        declared.push({ origin: `groups.${name}.commands[${index}]`, command });
      }
    });
  }

  return declared;
}

/** The recorded stage output as the gate captures it (stdout + stderr). */
function recordedDrop(): string {
  const stdout = fs.readFileSync(path.join(FIXTURE_DIR, 'stdout.txt'), 'utf8');
  const stderr = fs.readFileSync(path.join(FIXTURE_DIR, 'stderr.txt'), 'utf8');
  return `${stdout}\n${stderr}`;
}

/**
 * Resolve the test-skill runner the same way the pre-push hook does:
 * a vendored copy first, then the installed global copy.
 */
function resolveTestRunner(repoRoot: string): string | null {
  const candidates = [
    path.join(repoRoot, 'skill', 'test', 'scripts', 'run_tests.py'),
    path.join(
      os.homedir(),
      '.pi',
      'agent',
      'skills',
      'test',
      'scripts',
      'run_tests.py',
    ),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

const RUNNER = resolveTestRunner(REPO_ROOT);

/** Run a Python snippet against the installed test skill. */
function runPython(snippet: string, argv: string[], stdin = ''): unknown {
  const skillsRoot = path.resolve(path.dirname(RUNNER!), '..', '..');
  const result = spawnSync('python3', ['-c', snippet, skillsRoot, ...argv], {
    encoding: 'utf8',
    input: stdin,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) {
    throw new Error(
      `test-skill probe failed (status ${result.status}):\n${result.stderr}`,
    );
  }
  return JSON.parse(result.stdout.trim());
}

/** Ask the real skill how it resolves the repository's commands. */
const RESOLVE_SNIPPET = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from test.scripts.run_tests import changed_scope_selection, resolve_type_commands',
  'root = sys.argv[2]',
  'browser_test = sys.argv[3]',
  'selection = changed_scope_selection(root, base_ref="origin/dev", changed_files={browser_test})',
  'print(json.dumps({',
  '  "full": resolve_type_commands(root, test_type="full"),',
  '  "browser_group": {"commands": selection.commands,',
  '                    "group": (sorted(selection.group) if selection.group is not None else None),',
  '                    "reason": selection.reason},',
  '}))',
].join('\n');

interface ResolvedCommands {
  full: string[];
  browser_group: {
    commands: string[] | null;
    // A change set can match more than one declared group, so the skill
    // returns the matched group names as a set (serialised as a sorted list
    // by the probe).
    group: string[] | null;
    reason: string;
  };
}

/**
 * Ask the real skill to resolve a changed-scope selection for **every**
 * browser test file in the repo, and report any whose command would not run
 * through the retry runner (MS-0MX4RNW9S000AGDF).
 *
 * One probe call rather than one per file: `changed_scope_selection` is cheap
 * when a declared group matches, but spawning Python 107 times is not.
 */
const ALL_BROWSER_SNIPPET = [
  'import json, pathlib, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from test.scripts.run_tests import changed_scope_selection',
  'root = pathlib.Path(sys.argv[2])',
  // A ``__screenshots__`` directory can itself be named
  // ``*.browser.test.ts`` (Vitest screenshot artefacts); only real files are
  // test files, so filter directories out.
  'files = sorted(p.relative_to(root).as_posix() for p in root.glob("tests/**/*.browser.test.ts") if p.is_file())',
  'violations = []',
  'for file in files:',
  '    selection = changed_scope_selection(root, base_ref="origin/dev", changed_files={file})',
  '    commands = selection.commands or []',
  '    unrouted = [c for c in commands if ".browser.test.ts" in c and "vitest-run-with-retry" not in c]',
  '    if not commands or unrouted:',
  '        violations.append({"file": file, "reason": selection.reason, "commands": commands})',
  'print(json.dumps({"total": len(files), "violations": violations}))',
].join('\n');

interface BrowserSelectionReport {
  total: number;
  violations: { file: string; reason: string; commands: string[] | null }[];
}

/** A real browser test file that belongs to a declared group. */
function aBrowserTestFile(): string {
  // `hand-bottom-anchor-browser` declares this file in its `paths`, so a
  // changed-scope selection resolves the group's routed command rather than
  // the framework's file-level fallback (which is not config-driven).
  const relative = path.join(
    'tests',
    'main-street',
    'hand-bottom-anchor.browser.test.ts',
  );
  if (!fs.existsSync(path.join(REPO_ROOT, relative))) {
    throw new Error(`expected browser test file ${relative} is missing`);
  }
  return relative;
}

/**
 * Drive the recorded output through the real suite parser and gate classifier.
 *
 * The *routed* case appends the retry runner's verdict line for a both-attempts
 * recovery; the *unrouted* case is the same bytes without a verdict, which is
 * what this repository's gate saw before the routing fix.
 */
const CLASSIFY_SNIPPET = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from test.scripts.run_tests import NOTICE_RETRY_DISCARDED, parse_failures_with_retry_verdict',
  'from test.scripts.gate_reason import classify_gate_result',
  'mode = sys.argv[2]',
  'output = sys.stdin.read()',
  'if mode == "routed":',
  '    output += "\\n[vitest-runner] attempts=2 status=0 outcome=accepted-transient args=\\"--project browser\\"\\n"',
  'failures, discarded = parse_failures_with_retry_verdict(',
  '    "npx tsx core/scripts/vitest-run-with-retry.ts --project browser", output)',
  'result = {',
  '    "failures": failures,',
  '    "returncode": 0 if not failures else 1,',
  '    "exit_code": 0 if not failures else 1,',
  '    "discarded_failures": discarded,',
  '    "notice_code": NOTICE_RETRY_DISCARDED if discarded and not failures else "",',
  '}',
  'print(json.dumps({',
  '    "failure_names": [record["test_name"] for record in failures],',
  '    "discarded_names": [record["test_name"] for record in discarded],',
  '    "notice_code": result["notice_code"],',
  '    "notice_code_constant": NOTICE_RETRY_DISCARDED,',
  '    "gate_kind": classify_gate_result(result),',
  '}))',
].join('\n');

interface Classification {
  failure_names: string[];
  discarded_names: string[];
  notice_code: string;
  notice_code_constant: string;
  gate_kind: string;
}

function classifyRecordedDrop(mode: 'routed' | 'unrouted'): Classification {
  return runPython(CLASSIFY_SNIPPET, [mode], recordedDrop()) as Classification;
}

describe('browser suite commands route through the retry runner (AC1)', () => {
  it('declares at least the three browser suite stages plus grouped stages', () => {
    const origins = declaredBrowserCommands().map((entry) => entry.origin);
    const suiteEntries = origins.filter((origin) =>
      origin.startsWith('suiteCommands['),
    );

    expect(suiteEntries).toHaveLength(3);
    expect(origins.length).toBeGreaterThan(suiteEntries.length);
  });

  it('runs every declared browser stage through the core runner', () => {
    for (const { origin, command } of declaredBrowserCommands()) {
      expect(command, `${origin} must be declared`).not.toBe('');
      expect(command, `${origin} must invoke the retry runner`).toContain(
        RUNNER_INVOCATION,
      );
      expect(command, `${origin} must run the browser project`).toContain(
        '--project browser',
      );
      // No stage may reach vitest directly: a bare `vitest run` skips the
      // retry-once policy that makes a dropped socket recoverable.
      expect(command, `${origin} must not run vitest directly`).not.toMatch(
        /\bvitest run\b/,
      );
    }
  });

  it('carries the sized inner wall-clock bound on every browser stage', () => {
    for (const { origin, command } of declaredBrowserCommands()) {
      expect(command, `${origin} must bound the runner`).toContain(
        `--timeout-ms ${BROWSER_TIMEOUT_MS}`,
      );
    }
  });

  it('keeps the unit suite first in the full-suite declaration', () => {
    expect(readTestConfig().suiteCommands[0]).toBe('npm --silent test');
  });

  it('routes every group command that only runs browser files', () => {
    const config = readTestConfig();
    for (const [name, group] of Object.entries(config.groups ?? {})) {
      group.commands.forEach((command, index) => {
        const browserOnly =
          !command.includes('--project unit') &&
          group.paths.every((file) => file.endsWith('.browser.test.ts'));
        if (!browserOnly) return;
        expect(
          command,
          `groups.${name}.commands[${index}] runs browser files only and must use the runner`,
        ).toContain(RUNNER_INVOCATION);
      });
    }
  });

  it('keeps the outer command budget above the inner stage bound', () => {
    const config = readTestConfig();
    // The runner bounds a single browser stage at 2400 s (the recorded soak
    // envelope is 129-137 s per browser file and the largest group runs nine),
    // which must fit inside the gate's per-command budget.
    const browserBounds = declaredBrowserCommands()
      .map(({ command }) =>
        Number(/(?:--timeout-ms|--timeout-ms=)\s*(\d+)/.exec(command)?.[1] ?? '0'),
      )
      .filter((bound) => bound > 0);

    expect(browserBounds.length).toBe(declaredBrowserCommands().length);
    for (const bound of browserBounds) {
      expect(bound / 1000).toBeLessThan(config.timeoutPerCommand);
    }
  });
});

describe.skipIf(RUNNER === null)(
  'the resolved browser commands carry the runner (AC1, behavioural)',
  () => {
    it('resolves the full suite through the runner for every browser stage', () => {
      const resolved = runPython(RESOLVE_SNIPPET, [
        REPO_ROOT,
        aBrowserTestFile(),
      ]) as ResolvedCommands;

      const browserFull = resolved.full.filter((command) =>
        command.includes('--project browser'),
      );
      expect(browserFull.length).toBeGreaterThan(0);
      for (const command of browserFull) {
        expect(command).toContain(RUNNER_INVOCATION);
        expect(command).not.toMatch(/\bvitest run\b/);
      }
    });

    it('resolves a changed grouped browser test to its runner-routed group', () => {
      const resolved = runPython(RESOLVE_SNIPPET, [
        REPO_ROOT,
        aBrowserTestFile(),
      ]) as ResolvedCommands;

      const group = resolved.browser_group;
      expect(group.group).toEqual(['hand-bottom-anchor-browser']);
      expect(group.commands).not.toBeNull();

      const browserCommands = (group.commands ?? []).filter((command) =>
        command.includes('--project browser'),
      );
      expect(browserCommands.length).toBeGreaterThan(0);
      for (const command of browserCommands) {
        expect(command).toContain(RUNNER_INVOCATION);
        expect(command).not.toMatch(/\bvitest run\b/);
      }
    });

    it('routes the changed-scope selection of every browser test file through the runner (MS-0MX4RNW9S000AGDF)', () => {
      // The gap this pins: a browser test file no group covers was selected as
      // a plain `vitest run <file>` by the changed-scope gate, bypassing the
      // retry runner — so a transient module-fetch boot failure reddened the
      // gate for a green tree. Every file must now resolve to a routed
      // command, and this asserts it through the real skill, not a look-alike.
      const report = runPython(ALL_BROWSER_SNIPPET, [
        REPO_ROOT,
      ]) as BrowserSelectionReport;

      expect(report.total).toBeGreaterThan(50);
      expect(report.violations).toEqual([]);
    });
  },
);

describe.skipIf(RUNNER === null)(
  'a pure browser drop is never a test failure (AC5)',
  () => {
    it('classifies the recorded drop as a discarded transient, never a test failure', () => {
      const routed = classifyRecordedDrop('routed');

      // Green after retry: nothing reaches the per-test failure list, so the
      // suite result is green and the gate verdict is green.
      expect(routed.failure_names).toEqual([]);
      // The records are diagnostics on the stable retry-discarded notice.
      expect(routed.discarded_names.length).toBeGreaterThan(0);
      expect(routed.notice_code_constant).toBe(RETRY_DISCARDED_NOTICE);
      expect(routed.notice_code).toBe(RETRY_DISCARDED_NOTICE);
      expect(routed.gate_kind).not.toBe(TEST_FAILURE_KIND);
    });

    it('reproduces the reported defect when the stage is not routed (masking guard control)', () => {
      const unrouted = classifyRecordedDrop('unrouted');

      // Without the runner verdict the same bytes are read as frame-only
      // "failures" — the bug: a transport drop recorded as `test_failure`.
      expect(unrouted.failure_names.length).toBeGreaterThan(0);
      expect(unrouted.gate_kind).toBe(TEST_FAILURE_KIND);
    });

    it('reports the discard notice name as the stable machine-readable code', () => {
      expect(classifyRecordedDrop('routed').notice_code_constant).toBe(
        RETRY_DISCARDED_NOTICE,
      );
    });
  },
);
