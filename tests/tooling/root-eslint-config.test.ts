/**
 * Guard: the launcher repository root must carry a runnable ESLint flat
 * config (MS-0MY691RON0053HES).
 *
 * ESLint was pinned as a project-local binary but had no root config, so the
 * `/skill:refactor` and `/skill:audit` lint passes were skipped as
 * `config_missing` and zero-finding reports were not evidence of lint quality.
 * These tests prove the root config exists, covers the launcher's TypeScript
 * sources, ignores the `core/` engine submodule and build artefacts, runs
 * without the config-missing fatal, actually reports findings for the rules it
 * enables, and is exposed through an `npm run lint` entry point.
 *
 * @module tests/tooling/root-eslint-config.test
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../..');
const CONFIG_PATH = path.join(REPO_ROOT, 'eslint.config.cjs');
const ESLINT_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'eslint');
const CORE_CONFIG_PATH = path.join(REPO_ROOT, 'core', 'eslint.config.cjs');

/** Substrings the lint runner treats as "no configuration file found". */
const CONFIG_MISSING_MARKERS = ["couldn't find config", 'no configuration file'];

function runEslintCli(args: string[]): {
  code: number;
  stdout: string;
  stderr: string;
} {
  try {
    const stdout = execFileSync(ESLINT_BIN, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: failure.status ?? 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}

describe('the root ESLint flat config', () => {
  it('exists at the repository root and exports a flat config array', () => {
    expect(fs.existsSync(CONFIG_PATH)).toBe(true);
    const config = require(CONFIG_PATH);
    expect(Array.isArray(config)).toBe(true);
    expect(config.length).toBeGreaterThan(0);
    // Flat config entries are plain objects (eslintrc-era configs are not
    // arrays and carry no `languageOptions`).
    expect(config.some((entry: unknown) => {
      return typeof entry === 'object' && entry !== null && 'ignores' in entry;
    })).toBe(true);
  });

  it('covers launcher sources and ignores the engine and build artefacts', async () => {
    // Pin the root config: without `overrideConfigFile` ESLint resolves the
    // nearest config per file, so a path inside `core/` would pick up the
    // engine's own `core/eslint.config.cjs` (which is the intended engine
    // behaviour and is covered separately below).
    const eslint = new ESLint({ cwd: REPO_ROOT, overrideConfigFile: CONFIG_PATH });

    for (const covered of [
      'src/CsvChecksum.ts',
      'tests/tooling/root-eslint-config.test.ts',
      'scripts/run-tests.ts',
      'main.ts',
      'vite.config.ts',
    ]) {
      expect(await eslint.isPathIgnored(path.join(REPO_ROOT, covered))).toBe(false);
    }

    for (const ignored of [
      'core/src/ai/AiStrategy.ts',
      'core/eslint.config.cjs',
      'dist/index.js',
      'tmp/probe.ts',
      'public/assets/generated.js',
      'env.d.ts',
      '.worklog/data.jsonl',
    ]) {
      expect(await eslint.isPathIgnored(path.join(REPO_ROOT, ignored))).toBe(true);
    }
  });

  it('parses TypeScript and reports findings for the rules it enables', async () => {
    const eslint = new ESLint({ cwd: REPO_ROOT });

    const [result] = await eslint.lintText(
      'const count: number = 1;\nconsole.log(count);\nexport { count };\n',
      { filePath: path.join(REPO_ROOT, 'tests', 'tooling', '__probe__.ts') },
    );
    expect(result.messages.some((m) => m.ruleId === 'no-console')).toBe(true);
    // A parse failure would surface as a fatal message instead of the rule hit.
    expect(result.fatalErrorCount).toBe(0);
  });

  it('keeps console output allowed in build scripts', async () => {
    const eslint = new ESLint({ cwd: REPO_ROOT });

    const [result] = await eslint.lintText('console.log("progress");\n', {
      filePath: path.join(REPO_ROOT, 'scripts', '__probe__.ts'),
    });
    expect(result.messages.filter((m) => m.ruleId === 'no-console')).toHaveLength(0);
    expect(result.fatalErrorCount).toBe(0);
  });

  it('runs the project-local eslint CLI from the repo root without the config-missing fatal', () => {
    const { code, stdout, stderr } = runEslintCli(['src/CsvChecksum.ts', '-f', 'json']);

    const combined = `${stderr}\n${stdout}`.toLowerCase();
    for (const marker of CONFIG_MISSING_MARKERS) {
      expect(combined).not.toContain(marker);
    }
    // 0 = clean, 1 = lint findings; 2 is eslint's fatal/config-missing exit.
    expect([0, 1]).toContain(code);

    const report = JSON.parse(stdout) as Array<{ filePath: string }>;
    expect(report).toHaveLength(1);
    expect(report[0].filePath).toBe(path.join(REPO_ROOT, 'src', 'CsvChecksum.ts'));
  });

  it('provides a canonical lint npm script using the root config', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.lint).toBe('eslint .');
  });

  it('leaves the engine submodule config intact and independent', async () => {
    expect(fs.existsSync(CORE_CONFIG_PATH)).toBe(true);
    const coreConfig = require(CORE_CONFIG_PATH);
    expect(Array.isArray(coreConfig)).toBe(true);
    const coreConfigSource = fs.readFileSync(CORE_CONFIG_PATH, 'utf8');
    expect(coreConfigSource).toContain('no-direct-sound-play');

    // Files inside `core/` resolve the engine config when linted from there,
    // while the root config ignores them when it is the one in force.
    const engineEslint = new ESLint({ cwd: path.join(REPO_ROOT, 'core') });
    expect(
      await engineEslint.isPathIgnored(
        path.join(REPO_ROOT, 'core', 'src', 'ai', 'AiStrategy.ts'),
      ),
    ).toBe(false);
    const rootEslint = new ESLint({
      cwd: REPO_ROOT,
      overrideConfigFile: CONFIG_PATH,
    });
    expect(
      await rootEslint.isPathIgnored(
        path.join(REPO_ROOT, 'core', 'src', 'ai', 'AiStrategy.ts'),
      ),
    ).toBe(true);

    // The root config must not extend or import the engine's config.
    const rootConfigSource = fs.readFileSync(CONFIG_PATH, 'utf8');
    expect(rootConfigSource).not.toMatch(/require\([^)]*core\/eslint/);
    expect(rootConfigSource).not.toMatch(/extends/);
  });
});