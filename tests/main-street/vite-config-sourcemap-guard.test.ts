/**
 * Sourcemap opt-out drift guard (MS-0MXI8V8NY009LX1T).
 *
 * `vite.config.ts` hard-codes `build.sourcemap: true`, so every build —
 * including the bundle served to a remote viewer via `npm run preview --host`
 * — emits `*.map` artefacts. Measured 2026-12-10: `index-*.js.map` is 16.5 MB
 * raw / 3.67 MB gz against 1.24 MB gz of app JS, and Chrome fetches the map
 * whenever DevTools is open; over a ~30 KB/s upload uplink the map routinely
 * dominates a remote page boot.
 *
 * The config now derives `build.sourcemap` from an explicit `SOURCEMAP` env
 * switch (default keeps today's behaviour: `true`; `SOURCEMAP=off` — set by
 * the `build:share` npm script — turns it off). Like the `server.warmup`
 * block, this is a LOCAL SURGICAL ADDITION that a re-scaffold of
 * `vite.config.ts` from the engine-owned template would drop, so these tests
 * read the real file (not a copy) and assert both halves:
 *
 * 1. the default (env unset) still yields `sourcemap: true`, so local/CI
 *    builds keep their debuggability;
 * 2. `SOURCEMAP=off` yields `sourcemap: false`, so the share build emits no
 *    maps — a regression to a hard-coded `true` fails this half.
 *
 * The expressions are extracted from the real config source and evaluated
 * against a mocked `process.env`, so a hard-coded literal, a renamed switch
 * or a missing derivation fails loudly instead of passing on a comment.
 *
 * @module tests/main-street/vite-config-sourcemap-guard
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const CONFIG_PATH = path.join(PROJECT_ROOT, 'vite.config.ts');
const CONFIG = fs.readFileSync(CONFIG_PATH, 'utf8');

/** Prose assertions must survive re-wrapping of long `//` comments. */
const CONFIG_PROSE = CONFIG.replace(/^\s*\/\/+/gm, ' ').replace(/\s+/g, ' ');

/**
 * Extract the declaration `const <name> = <expr>;` that gates the build
 * block's `sourcemap` value, plus the `sourcemap:` expression itself.
 *
 * Returns the raw source strings so the caller can evaluate them against a
 * mocked `process.env`; a missing derivation (e.g. a hard-coded
 * `sourcemap: true`) fails the evaluation tests rather than matching.
 */
function parseSourceMapDerivation(source: string): {
  declaration: { name: string; expression: string } | null;
  sourcemapExpression: string | null;
} {
  // Strip line comments first: the rationale comment above the switch
  // mentions `sourcemap: true` in prose and must not be parsed as code.
  const code = source.replace(/^\s*\/\/+.*$/gm, '');

  const buildIndex = code.indexOf('build: {');
  if (buildIndex === -1) return { declaration: null, sourcemapExpression: null };
  const buildBlock = code.slice(buildIndex, buildIndex + 2000);

  const sourcemapMatch = buildBlock.match(/sourcemap:\s*([^,\n]+),/);
  const sourcemapExpression = sourcemapMatch
    ? sourcemapMatch[1].trim()
    : null;

  // Resolve the identifier the sourcemap expression references (e.g. the
  // `!noSourceMap` case) to its `const <name> = <expr>;` declaration, so
  // an unrelated `process.env` constant cannot be mistaken for the switch.
  let declaration: { name: string; expression: string } | null = null;
  if (sourcemapExpression) {
    const identifier = sourcemapExpression.replace(/^!/, '').trim();
    if (/^\w+$/.test(identifier)) {
      const declarationMatch = code.match(
        new RegExp(`const\\s+${identifier}\\s*=\\s*([^;]*process\\.env[^;]*);`),
      );
      if (declarationMatch) {
        declaration = { name: identifier, expression: declarationMatch[1] };
      }
    }
  }
  return { declaration, sourcemapExpression };
}

/** Evaluate `expression` with a mocked `process.env` (no real env leakage). */
function evaluateWithEnv(
  expression: string,
  prelude: string,
  env: NodeJS.ProcessEnv,
): unknown {
  const fn = new Function(
    'process',
    `${prelude} return (${expression});`,
  );
  return fn({ env });
}

const { declaration, sourcemapExpression } = parseSourceMapDerivation(CONFIG);

describe('vite.config.ts — sourcemap opt-out (MS-0MXI8V8NY009LX1T)', () => {
  it('derives build.sourcemap from an env-gated switch, not a literal', () => {
    expect(
      declaration,
      'vite.config.ts must declare an env-gated constant for the sourcemap switch',
    ).not.toBeNull();
    expect(
      sourcemapExpression,
      'build.sourcemap must reference the gated constant',
    ).not.toBeNull();
    expect(sourcemapExpression).not.toMatch(/^(true|false)$/);
    expect(sourcemapExpression).toContain(declaration!.name);
  });

  it('keeps sourcemaps ON by default, so local/CI builds stay debuggable', () => {
    const prelude = `const ${declaration!.name} = (${declaration!.expression});`;
    expect(
      evaluateWithEnv(sourcemapExpression!, prelude, {}),
      'default build (SOURCEMAP unset) must keep sourcemap: true',
    ).toBe(true);
  });

  it('turns sourcemaps OFF when SOURCEMAP=off, so the share build emits no maps', () => {
    const prelude = `const ${declaration!.name} = (${declaration!.expression});`;
    expect(
      evaluateWithEnv(sourcemapExpression!, prelude, { SOURCEMAP: 'off' }),
      'SOURCEMAP=off must yield sourcemap: false',
    ).toBe(false);
  });

  it('ships a build:share script that sets the switch and builds', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf-8'),
    ) as { scripts?: Record<string, string> };
    const share = pkg.scripts?.['build:share'];
    expect(share, 'package.json must define a build:share script').toBeTruthy();
    expect(share).toContain('SOURCEMAP=off');
    expect(share).toContain('vite build');
  });

  it('documents the addition as a LOCAL SURGICAL ADDITION naming this work item', () => {
    expect(CONFIG_PROSE).toContain(
      'LOCAL SURGICAL ADDITION (MS-0MXI8V8NY009LX1T)',
    );
  });
});