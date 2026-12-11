/**
 * Guard on the changed-scope gate's browser runner routing
 * (MS-0MX4RNW9S000AGDF).
 *
 * ## Why this guard exists
 *
 * The changed-scope gate in the test skill issues plain
 * `vitest run <files>` commands for any selected test file that no declared
 * group in `.pi/test-config.json` covers. For a browser test file that
 * command bypasses the engine retry runner
 * (`core/scripts/vitest-run-with-retry.ts`), so the repo's known transient
 * boot failure — Chromium's
 * `TypeError: Failed to fetch dynamically imported module: …
 * /src/createMainStreetGame.ts` (CG-0MVNDK56G007C1U7) — reddens the gate for
 * a green tree, with no retry and no wall-clock bound.
 *
 * The fix the work item accepts is the repo-local route: every browser test
 * file is named by a declared group whose `commands` already invoke the retry
 * runner (`--project browser --timeout-ms <n>`), and the changed-scope
 * selector honours declared group commands. This module is the single place
 * that states the invariant, so the config and the guard cannot drift apart.
 *
 * ## What is asserted
 *
 * 1. **Every browser test file is group-covered.** Each
 *    `tests/**\/*.browser.test.ts` file appears in some group's `paths` (a
 *    literal or `*`/`**` glob spec) whose commands name it.
 * 2. **No browser command bypasses the runner.** Any group command naming a
 *    browser test file must invoke `BROWSER_RUNNER_INVOCATION`, filter with
 *    `--project browser`, and carry an inner `--timeout-ms` that is positive
 *    and strictly below `timeoutPerCommand` (the outer gate budget).
 *
 * A repo-local gap remained after the `browser-retry-*` buckets landed
 * (`MS-0MX4RNW9S000AGDF`): a *source* change that maps to browser tests by
 * convention/import-graph but matches no group's `paths` still fell back to
 * the file-level plain command, and the incident behind `MS-0MX9IMS13006ZNW9`
 * showed it selecting 479 files, 79 of them browser files. Two layers now
 * close it, and both are pinned in this module:
 *
 * 1. **The repo-declared runner template** (`MS-0MX94D6YF0090Z3A`) — the
 *    `vitestCommandTemplate` in `.pi/test-config.json` routes every file-level
 *    selection through the retry runner, and
 * 2. **the `main-street-engine-core` hub group** — the import-graph hub modules
 *    match a declared group that runs the bounded `suiteCommands`, so their
 *    mass browser closure is never unioned into a plain command.
 *
 * The template contract is enforced by `evaluateCommandTemplate` and the hub
 * coverage by `evaluateChangedScopeRouting`; see `docs/dev/testing.md`.
 *
 * @module tests/tooling/browser-runner-routing
 */

import fs from 'node:fs';
import path from 'node:path';

import { BROWSER_RUNNER_INVOCATION } from './test-config-timeout-guard';

/** Suffix that marks a Vitest **browser** project test file. */
export const BROWSER_TEST_SUFFIX = '.browser.test.ts';

/** Directories never walked when discovering browser test files. */
const PRUNED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.worklog',
  'results',
  // Vitest screenshot artefacts live in a directory named after the test file
  // (so it can look like a `*.browser.test.ts`); never treat it as test code.
  '__screenshots__',
]);

/** The shape of `.pi/test-config.json` this guard inspects. */
export interface BrowserRoutingConfig {
  timeoutPerCommand?: unknown;
  groups?: unknown;
}

/** A resolved group: declared name plus its usable commands and paths. */
export interface RoutingGroup {
  name: string;
  commands: string[];
  paths: string[];
}

/** True when *file* is a browser project test file. */
export function isBrowserTestFile(file: string): boolean {
  return file.endsWith(BROWSER_TEST_SUFFIX);
}

/**
 * Every browser test file under ``<root>/tests`` as a sorted list of
 * repo-relative POSIX paths. Discovery is filesystem-based so a newly added
 * browser test cannot slip past the guard by being absent from a pinned list.
 */
export function listBrowserTestFiles(root: string): string[] {
  const found: string[] = [];

  const walk = (directory: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return; // missing tests/ directory: nothing to assert
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!PRUNED_DIRECTORIES.has(entry.name)) walk(absolute);
        continue;
      }
      if (!entry.isFile() || !isBrowserTestFile(entry.name)) continue;
      found.push(path.relative(root, absolute).split(path.sep).join('/'));
    }
  };

  walk(path.join(root, 'tests'));
  return found.sort();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** Resolve the config's groups into a name-sorted list of usable groups. */
export function resolveGroups(config: BrowserRoutingConfig): RoutingGroup[] {
  if (!isRecord(config.groups)) return [];
  const groups: RoutingGroup[] = [];
  for (const name of Object.keys(config.groups).sort()) {
    const spec = config.groups[name];
    if (!isRecord(spec)) continue;
    groups.push({
      name,
      commands: stringList(spec.commands),
      paths: stringList(spec.paths),
    });
  }
  return groups;
}

/**
 * Compile a group `paths` spec into an anchored regular expression.
 *
 * Supports the two wildcards the selector's own spec language uses: `**`
 * (any depth, including none) and `*` / `?` (within one path segment).
 * Everything else is literal, so `.` and `+` in a file name stay literal.
 */
export function specToRegExp(spec: string): RegExp {
  const escaped = spec.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const body = escaped
    .replace(/\*\*\//g, '\u0000') // `**/` → zero or more directories
    .replace(/\*\*/g, '\u0001') // remaining `**` → any characters
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${body}$`);
}

/** True when *file* matches any of *specs* (literal equality or glob). */
export function matchesAnyPathSpec(file: string, specs: readonly string[]): boolean {
  return specs.some((spec) => (spec === file ? true : specToRegExp(spec).test(file)));
}

/** Split a shell command into argument tokens (no shell expansion). */
export function commandArgs(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean);
}

/** The inner `--timeout-ms` bound in milliseconds, or `null` when absent. */
export function innerBoundMs(command: string): number | null {
  const match = /--timeout-ms[=\s]+(\d+)/.exec(command);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Judge a test config against the browser runner-routing invariant.
 *
 * Returns an empty list when every browser test file is covered by a
 * runner-routed group and no browser command bypasses the runner, otherwise
 * one actionable message per problem found.
 *
 * *browserFiles* is injected so the guard can be exercised against fixtures
 * without touching the filesystem.
 */
export function evaluateBrowserRouting(
  config: BrowserRoutingConfig,
  browserFiles: readonly string[],
): string[] {
  const problems: string[] = [];

  if (!isRecord(config.groups)) {
    return [
      '.pi/test-config.json must declare `groups` so browser test files can be routed through the retry runner.',
    ];
  }

  const budgetSeconds =
    typeof config.timeoutPerCommand === 'number' &&
    Number.isFinite(config.timeoutPerCommand)
      ? config.timeoutPerCommand
      : null;
  const groups = resolveGroups(config);

  // Rule 1 — no group command may reach a browser test file without the runner.
  for (const group of groups) {
    for (const command of group.commands) {
      if (!command.includes(BROWSER_TEST_SUFFIX)) continue;

      const label = `group '${group.name}' command`;
      if (!command.includes(BROWSER_RUNNER_INVOCATION)) {
        problems.push(
          `${label} names a browser test file but bypasses the retry runner ` +
            `(${BROWSER_RUNNER_INVOCATION}): ${command}`,
        );
        continue;
      }
      if (/\bvitest run\b/.test(command)) {
        problems.push(
          `${label} invokes vitest directly instead of through the retry runner: ${command}`,
        );
      }
      if (!/--project[=\s]+browser\b/.test(command)) {
        problems.push(`${label} must filter with \`--project browser\`: ${command}`);
      }
      const bound = innerBoundMs(command);
      if (bound === null) {
        problems.push(
          `${label} must carry a positive inner \`--timeout-ms\` hang bound: ${command}`,
        );
      } else if (budgetSeconds !== null && bound / 1000 >= budgetSeconds) {
        problems.push(
          `${label} inner bound ${bound / 1000} s is not below timeoutPerCommand ${budgetSeconds} s: ${command}`,
        );
      }
    }
  }

  // Rule 2 — every browser test file must be covered by a routed group.
  for (const file of browserFiles) {
    const covering = groups.filter((group) => matchesAnyPathSpec(file, group.paths));
    if (covering.length === 0) {
      problems.push(
        `${file} is in no group's \`paths\`, so the changed-scope gate emits a plain ` +
          '`vitest run` command that bypasses the retry runner and its hang bound. ' +
          'Add it to a browser group whose command routes through ' +
          `${BROWSER_RUNNER_INVOCATION}.`,
      );
      continue;
    }
    const routed = covering.some((group) =>
      group.commands.some(
        (command) =>
          commandArgs(command).includes(file) &&
          command.includes(BROWSER_RUNNER_INVOCATION),
      ),
    );
    if (!routed) {
      problems.push(
        `${file} is covered only by groups whose commands do not name it through the ` +
          `retry runner (covering groups: ${covering.map((g) => `'${g.name}'`).join(', ')}).`,
      );
    }
  }

  return problems;
}

// ── Changed-scope runner template (MS-0MX94D6YF0090Z3A) ──────

/**
 * The placeholder a repo-declared `vitestCommandTemplate` replaces with the
 * per-bucket `--project <project> <files>` argument string. Kept in sync with
 * the test skill's `VITEST_ARGS_PLACEHOLDER` (`run_tests.py`).
 */
export const VITEST_ARGS_PLACEHOLDER = '{args}';

/** The shape of `.pi/test-config.json` this guard inspects. */
export interface ChangedScopeRoutingConfig extends BrowserRoutingConfig {
  /** Repo-declared changed-scope runner template (MS-0MX94D6YF0090Z3A). */
  vitestCommandTemplate?: unknown;
}

/**
 * The inner `--timeout-ms` value in a command template, or `null` when it is
 * absent or not a finite number.
 *
 * Distinct from `innerBoundMs` (which treats a non-positive value as absent)
 * so the caller can report "absent" and "non-positive" separately.
 */
export function templateBoundMs(template: string): number | null {
  const match = /--timeout-ms(?:=|\s+)(-?\d+(?:\.\d+)?)/.exec(template);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Judge a repo-declared `vitestCommandTemplate` against the changed-scope
 * routing contract.
 *
 * Returns an empty list when the template is present and well formed, or one
 * actionable message per problem. Each reject path names a distinct fix: the
 * seam exists so a config edit cannot silently re-introduce a plain
 * `vitest run` command, an embedded `--project` (the selector injects it per
 * bucket) or an inner bound that cannot fit the outer `timeoutPerCommand`.
 */
export function evaluateCommandTemplate(
  template: unknown,
  timeoutPerCommand: unknown,
): string[] {
  const label = '`.pi/test-config.json` `vitestCommandTemplate`';

  if (typeof template !== 'string') {
    return [
      `${label} is missing or not a string (got ${JSON.stringify(template)}). ` +
        `Declare a template such as \`npx tsx ${BROWSER_RUNNER_INVOCATION} ` +
        `${VITEST_ARGS_PLACEHOLDER} --timeout-ms 2400000\` so every changed-scope ` +
        'vitest command routes through the retry runner.',
    ];
  }
  if (template.trim() === '') {
    return [
      `${label} is blank. Declare a template naming ${BROWSER_RUNNER_INVOCATION} ` +
        `and carrying the \`${VITEST_ARGS_PLACEHOLDER}\` placeholder.`,
    ];
  }

  const problems: string[] = [];

  if (!template.includes(VITEST_ARGS_PLACEHOLDER)) {
    problems.push(
      `${label} must contain the \`${VITEST_ARGS_PLACEHOLDER}\` placeholder for the ` +
        `selected files (got: ${template}).`,
    );
  }
  if (!template.includes(BROWSER_RUNNER_INVOCATION)) {
    problems.push(
      `${label} must invoke the retry runner (${BROWSER_RUNNER_INVOCATION}); a plain ` +
        `\`vitest run\` command bypasses the transient retry and the hang bound ` +
        `(got: ${template}).`,
    );
  }
  if (/--project\b/.test(template)) {
    problems.push(
      `${label} must not embed \`--project\`; the changed-scope selector injects ` +
        `\`--project browser|unit\` per bucket (got: ${template}).`,
    );
  }

  const bound = templateBoundMs(template);
  if (bound === null) {
    problems.push(
      `${label} must carry a positive inner \`--timeout-ms\` hang bound so a stalled ` +
        `run cannot hang the gate (got: ${template}).`,
    );
  } else if (bound <= 0) {
    problems.push(
      `${label} inner \`--timeout-ms\` ${bound} ms is not positive (got: ${template}).`,
    );
  } else {
    const budgetSeconds =
      typeof timeoutPerCommand === 'number' && Number.isFinite(timeoutPerCommand)
        ? timeoutPerCommand
        : null;
    if (budgetSeconds === null) {
      problems.push(
        '`timeoutPerCommand` must be a number of seconds so the template\'s inner bound ' +
          `can be checked (got ${JSON.stringify(timeoutPerCommand)}).`,
      );
    } else if (bound / 1000 >= budgetSeconds) {
      problems.push(
        `${label} inner bound ${bound / 1000} s is not below timeoutPerCommand ` +
          `${budgetSeconds} s (got: ${template}).`,
      );
    }
  }

  return problems;
}

/**
 * Judge the changed-scope gate's routing contract (MS-0MX9IMS13006ZNW9).
 *
 * Two independent gaps produced the incident's un-routed 479-file bulk command:
 *
 * 1. **The template seam** — without a `vitestCommandTemplate`, the selector's
 *    file-level fallback emits a plain `vitest run <files>` command that
 *    bypasses the retry runner. `evaluateCommandTemplate` pins the template.
 * 2. **Engine-hub coverage** — an import-graph hub that no group's `paths`
 *    covers makes the selector union its whole browser closure into that plain
 *    command. Each pinned hub module must match some group's `paths`, so a hub
 *    change runs a bounded declared group instead.
 *
 * *hubModules* is injected so the guard can be exercised against fixtures (and
 * so the template rule can be tested in isolation with an empty list).
 *
 * Returns an empty list when the config routes every changed-scope command, or
 * one actionable message per problem found.
 */
export function evaluateChangedScopeRouting(
  config: ChangedScopeRoutingConfig,
  hubModules: readonly string[],
): string[] {
  const problems = evaluateCommandTemplate(
    config.vitestCommandTemplate,
    config.timeoutPerCommand,
  );

  const groups = resolveGroups(config);
  for (const module of hubModules) {
    const covering = groups.filter((group) => matchesAnyPathSpec(module, group.paths));
    if (covering.length === 0) {
      problems.push(
        `${module} is an import-graph hub that maps to a mass browser closure but matches ` +
          "no group's `paths`, so the changed-scope gate emits an un-routed plain " +
          '`vitest run` command. Add it to a group whose commands route through ' +
          `${BROWSER_RUNNER_INVOCATION}.`,
      );
    }
  }

  return problems;
}
