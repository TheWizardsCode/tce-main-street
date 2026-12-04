/**
 * Guard on `.pi/test-config.json`'s `timeoutPerCommand` (MS-0MVTEVJBH003GE8W).
 *
 * ## Semantics (confirmed from the framework source)
 *
 * `timeoutPerCommand` bounds **each** command listed in `suiteCommands`, not
 * the aggregate list: `run_tests.py` resolves
 * `timeout = args.timeout or suite_timeout_per_command(project_root) or 600`
 * and applies it inside `run_suite` per command. The same value bounds the
 * `git push` step as well (`implement.py:_resolve_test_timeout`), so raising
 * it widens the push window too — an accepted consequence recorded on the
 * work item.
 *
 * ## Why a floor rather than a bare constant
 *
 * The full suite measured **2846.6 s** on this host while loaded (2x
 * oversubscription, `/tmp/ms0mvpy2-full.log`) against a declared 1800 s. The
 * finish gate therefore killed a healthy suite and reported the kill as an
 * unparsed failure (`reason: unknown`, `failures: []`). The value must stay at
 * or above that measurement plus headroom; this module is the single source
 * of the floor so the config, the guard and the documentation cannot drift
 * apart (`docs/dev/testing.md`, `docs/dev/build-and-release.md`).
 *
 * @module tests/tooling/test-config-timeout-guard
 */

/** Measured worst-case full-suite runtime on a loaded host, in seconds. */
export const MEASURED_WORST_CASE_SECONDS = 2846.6;

/** Headroom required above the measured worst case. */
export const REQUIRED_HEADROOM_RATIO = 0.26;

/**
 * Lowest acceptable `timeoutPerCommand`, in seconds.
 *
 * 2846.6 s + 26 % = 3586.7 s, rounded up to a whole minute: **3600 s**. The
 * accompanying test proves this actually covers the measurement, so lowering
 * the constant (rather than only the config) still fails.
 */
export const MINIMUM_TIMEOUT_PER_COMMAND_SECONDS = 3600;

/** The retry runner every browser stage must execute (RISE-0MX60G67X003SDYN). */
export const BROWSER_RUNNER_INVOCATION =
  'core/scripts/vitest-run-with-retry.ts';

/**
 * The full suite this repo declares, pinned so a config edit cannot quietly
 * shrink it: four commands covering the Node unit/unit-cli suites plus the
 * three browser entry points.
 *
 * Every browser entry point routes through the retry runner with an explicit
 * inner wall-clock bound, so a dropped browser socket is retried once instead
 * of reddening an otherwise-green tree (RISE-0MX60G67X003SDYN). The bound is
 * 2400 s: the recorded soak envelope is 129-137 s per browser file and the
 * largest group runs nine, which stays below `timeoutPerCommand` 3600 s.
 */
export const EXPECTED_SUITE_COMMANDS = [
  'npm --silent test',
  'npx tsx core/scripts/vitest-run-with-retry.ts --project browser --timeout-ms 2400000 tests/main-street/MainStreetScene.browser.test.ts',
  'npx tsx core/scripts/vitest-run-with-retry.ts --project browser --timeout-ms 2400000 tests/e2e/main-street-no-console-errors.browser.test.ts',
  'npx tsx core/scripts/vitest-run-with-retry.ts --project browser --timeout-ms 2400000 tests/main-street/MainStreetContextMenu.browser.test.ts',
] as const;

/**
 * The named `groups` entries this repo declares. They are the targeted-scope
 * mechanism the finish gate prefers before falling back to the full suite, so
 * an edit to `timeoutPerCommand` must not drop any of them.
 *
 * Adding a group deliberately means adding it here too — the list is a
 * deliberate pin, not a mirror that updates itself. `help-settings-panels-browser`
 * is the worked example: MS-0MVWMDMLE007I8E1 added it to the config without
 * updating this pin, which failed the guard and was triaged as
 * MS-0MVZGAEF6004Q8XD. A concurrent fix then appended it a second time, so
 * duplicate names are rejected too (`Set` comparison in the test).
 * `event-choice-dialogs-browser` was added the other way round — pin and config
 * together (MS-0MVZNRBDJ001L19R) — so the two touched event-choice dialog
 * browser suites are selectable at last: they sat in no group, so neither the
 * pinned full suite nor changed scope ever ran them. `competitive-turn-summary`
 * followed the same pin-and-config-together route
 * (MS-0MVRNV9Y8008IKGK): the competitive Turn Summary engine/model/gate suites
 * and their browser overlay sit in no pre-existing group, so without it changed
 * scope would skip them entirely while the panel's own source files change.
 * `main-street-renderer-hud-layout` (MS-0MWCL3W0O0016P9K) follows the same
 * route for the five renderer/HUD/layout modules that sat in no group
 * (`MainStreetRendererStaffPile.ts`, `MainStreetHudTooltips.ts`,
 * `MainStreetFormatting.ts`, `MainStreetStaffBuffs.ts`,
 * `MainStreetLayoutAdapter.ts`) plus both layout fixtures (`src/layouts/**`)
 * and the two layout test files, so the changed-scope gate runs their own
 * suites instead of an unrelated group or the full suite.
 *
 * The fifteen `browser-retry-*` groups (MS-0MX4RNW9S000AGDF) close the
 * runner-routing gap: the changed-scope selector emits a plain
 * `vitest run <files>` command for any selected browser test file that no
 * group covers, which bypasses the retry runner's module-fetch retry and hang
 * bound. Each of the 107 browser test files is now listed by exactly one of
 * these bucket groups (<=9 files per bucket, so the 2400 s inner bound still
 * covers a contended run), so a browser change routes through the runner.
 * `tests/tooling/browser-runner-routing.test.ts` enforces the invariant and
 * fails when a new browser test file lands in no group.
 */
export const EXPECTED_GROUP_NAMES = [
  'hand-bottom-anchor-browser',
  'tutorial-browser',
  'main-street-hud-count',
  'deselect-toggle-browser',
  'hand-drag-post-refresh',
  'upgrade-drag-browser',
  'main-street-overlay-dialogs',
  'hand-panel-browser',
  'pedestrians-scene-visibility-browser',
  'loan-hud-browser',
  'help-settings-panels-browser',
  'event-choice-dialogs-browser',
  'webgl-clipping-browser',
  'competitive-turn-summary',
  'main-street-renderer-hud-layout',
  // Changed-scope browser runner-routing coverage (MS-0MX4RNW9S000AGDF).
  'browser-retry-full-suite-browser',
  'browser-retry-e2e',
  'browser-retry-boot-and-packs',
  'browser-retry-scene-lifecycle',
  'browser-retry-scene-overlays',
  'browser-retry-hud-and-log',
  'browser-retry-cards',
  'browser-retry-hand-and-clicks',
  'browser-retry-income-and-cash',
  'browser-retry-renderer-deferred',
  'browser-retry-game-over-and-turn',
  'browser-retry-staff-and-market',
  'browser-retry-upgrade-and-undo',
  'browser-retry-tutorial',
  'browser-retry-banner-and-events',
  // Import-graph hub coverage (MS-0MX9IMS13006ZNW9): the hub modules run the
  // bounded `suiteCommands` instead of an un-gateable 479-file browser bulk.
  'main-street-engine-core',
] as const;

/**
 * Import-graph hub modules whose changes map to a mass browser closure
 * (MS-0MX9IMS13006ZNW9, assumption A3).
 *
 * Each of these modules is imported (directly or transitively) by 479 test
 * files, 79 of them `*.browser.test.ts`. A change to one that matches no
 * group's `paths` makes the changed-scope selector union those files into one
 * plain `vitest run` command. Because the browser project is serial, 79
 * browser files at the recorded 9-137 s per file cannot fit the 3600 s
 * `timeoutPerCommand` budget, so the bulk command is un-gateable and must
 * never be produced.
 *
 * The list is incident-derived: it was measured on commit `0f4b81de`'s change
 * set (the incident behind MS-0MX9IMS13006ZNW9). A future module discovered to
 * map to a large browser closure is added to the covering group *and* to this
 * pin, so the guard never silently rots.
 */
export const EXPECTED_ENGINE_HUB_MODULES = [
  'src/MainStreetEngine.ts',
  'src/MainStreetEngineActions.ts',
  'src/MainStreetStoryline.ts',
  'src/MainStreetStorylineThreads.ts',
  'src/MainStreetEngineTypes.ts',
  'src/MainStreetCommands.ts',
] as const;

/** The shape of `.pi/test-config.json` this guard inspects. */
export interface TestConfigLike {
  timeoutPerCommand?: unknown;
  suiteCommands?: unknown;
  groups?: unknown;
}

/** Outcome of inspecting a config value. */
export interface Verdict {
  ok: boolean;
  message: string;
}

const PASS: Verdict = { ok: true, message: '' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headroomPercent(): number {
  return Math.round(REQUIRED_HEADROOM_RATIO * 100);
}

/**
 * Judge a config's `timeoutPerCommand` against the measured floor.
 *
 * Returns `{ ok: true, message: '' }` when the value leaves the suite enough
 * room, and a failing verdict naming the measurement, the headroom and the
 * floor otherwise.
 */
export function evaluateTimeoutPerCommand(config: TestConfigLike): Verdict {
  const value = config.timeoutPerCommand;
  const floor =
    `the full suite took ${MEASURED_WORST_CASE_SECONDS} s on a loaded host, ` +
    `so ${headroomPercent()} % headroom requires at least ` +
    `${MINIMUM_TIMEOUT_PER_COMMAND_SECONDS} s`;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return {
      ok: false,
      message:
        `timeoutPerCommand is missing or not a number in .pi/test-config.json ` +
        `(got ${JSON.stringify(value)}): ${floor}.`,
    };
  }

  if (value < MINIMUM_TIMEOUT_PER_COMMAND_SECONDS) {
    return {
      ok: false,
      message:
        `timeoutPerCommand ${value} s is below the measured floor: ${floor}. ` +
        'A lower value kills a healthy suite and reports the kill as a code failure.',
    };
  }

  return PASS;
}

/**
 * Assert the config's structural invariants survive an edit to
 * `timeoutPerCommand`: the four-command full suite and every pinned group.
 *
 * Returns an empty list when everything is present, otherwise one message per
 * problem found.
 */
export function structuralProblems(config: TestConfigLike): string[] {
  const problems: string[] = [];

  const suiteCommands = Array.isArray(config.suiteCommands)
    ? config.suiteCommands
    : null;
  if (suiteCommands === null) {
    problems.push(
      `suiteCommands must stay a list of the four full-suite commands ` +
        `(${EXPECTED_SUITE_COMMANDS.join(' | ')}).`,
    );
  } else if (
    suiteCommands.length !== EXPECTED_SUITE_COMMANDS.length ||
    EXPECTED_SUITE_COMMANDS.some((expected, index) => suiteCommands[index] !== expected)
  ) {
    problems.push(
      `suiteCommands must stay the four-command full suite ` +
        `(${EXPECTED_SUITE_COMMANDS.join(' | ')}), got ` +
        `${JSON.stringify(suiteCommands)}.`,
    );
  }

  if (!isRecord(config.groups)) {
    problems.push(
      `groups must stay an object with all ${EXPECTED_GROUP_NAMES.length} named ` +
        `groups (${EXPECTED_GROUP_NAMES.join(', ')}).`,
    );
    return problems;
  }

  const actualGroupNames = Object.keys(config.groups);
  const missing = EXPECTED_GROUP_NAMES.filter(
    (name) => !actualGroupNames.includes(name),
  );
  if (missing.length > 0) {
    problems.push(
      `groups lost ${missing.length} entr${missing.length === 1 ? 'y' : 'ies'} ` +
        `(${missing.join(', ')}); all ${EXPECTED_GROUP_NAMES.length} named groups ` +
        'must remain so targeted scope keeps working.',
    );
  }
  if (actualGroupNames.length !== EXPECTED_GROUP_NAMES.length) {
    problems.push(
      `groups must stay at ${EXPECTED_GROUP_NAMES.length} entries, got ` +
        `${actualGroupNames.length} (${actualGroupNames.join(', ')}).`,
    );
  }

  return problems;
}
