/**
 * Storyline graph / manifest export (MS-0MUMP94S7008KTI0)
 *
 * AC1 — Export CLI: `--format mermaid` and `--format json` succeed against the
 *       shipped CSV and emit deterministic output.
 * AC2 — Committed artefact: generated graph/manifest is committed and
 *       regenerable via `npm run storylines:graph`.
 * AC3 — JSON schema: the emitted manifest validates against
 *       `schemas/main-street-storyline.schema.json` (ajv).
 * AC4 — Cycle marking: the shipped tax cycle is a marked cycle edge in both
 *       formats.
 * AC5 — Drift test: regenerating from `src/card-data.csv` matches the
 *       committed artefact byte-for-byte.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Ajv from 'ajv';

import {
  buildStorylineManifest,
  renderMermaid,
  renderStorylineDetailsMarkdown,
  serializeManifest,
  parseGraphArgs,
  type StorylineManifest,
} from '../../src/scripts/storyline-graph';
import { getEventTemplates, loadTemplatesFromCsv, resetTemplatesToDefault } from '../../src/MainStreetCards';
import { resetStorylineRegistry } from '../../src/MainStreetStoryline';
import type { EventCard } from '../../src/MainStreetCardsTypes';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const VITE_NODE_BIN = path.join(PROJECT_ROOT, 'node_modules', '.bin', 'vite-node');
const GRAPH_CLI = 'src/scripts/storyline-graph-cli.ts';
const MERMAID_ARTEFACT = path.join(PROJECT_ROOT, 'docs/dev/assets/storyline-graph.mmd');
const JSON_ARTEFACT = path.join(PROJECT_ROOT, 'docs/dev/assets/storyline-manifest.json');

/**
 * Shown in every drift-assertion failure so a stale graph/manifest is trivial
 * to fix without reading the source.
 */
const REGEN_GRAPH_HINT =
  'Committed storyline graph/manifest is stale — regenerate and commit it with:\n' +
  '  npm run storylines:graph -- --format mermaid\n' +
  '  npm run storylines:graph -- --format json';
const SCHEMA_PATH = path.join(PROJECT_ROOT, 'schemas/main-street-storyline.schema.json');

function makeEvent(overrides: Partial<EventCard> = {}): EventCard {
  return {
    family: 'event',
    id: 'evt-x',
    name: 'X',
    trigger: 'Incident',
    cost: 0,
    effect: 'x',
    target: 'All',
    coinDelta: -10,
    reputationDelta: 0,
    ...overrides,
  } as EventCard;
}

function runGraphCli(args: string[], timeoutMs = 180_000): { stdout: string; stderr: string; exitCode: number } {
  const res = spawnSync(VITE_NODE_BIN, [GRAPH_CLI, ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf-8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    env: { ...process.env },
  });
  return {
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    exitCode: res.status ?? (res.signal ? 1 : 0),
  };
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC1: deterministic build ────────────────────────────────

describe('AC1 — manifest build is deterministic', () => {
  it('two builds from the same cards are deeply equal and stable-ordered', () => {
    const cards = [
      makeEvent({ id: 'evt-b', options: 'Accept|;Reject|evt-c' }),
      makeEvent({ id: 'evt-a', options: 'Accept|evt-c;Reject|' }),
      makeEvent({ id: 'evt-c' }),
    ];
    const first = buildStorylineManifest(cards);
    const second = buildStorylineManifest([...cards].reverse());
    expect(first).toEqual(second);
    // Nodes and edges are sorted deterministically.
    expect(first.nodes.map((n) => n.id)).toEqual(['evt-a', 'evt-b', 'evt-c']);
  });

  it('contains no timestamp / wall-clock fields', () => {
    const manifest = buildStorylineManifest(getEventTemplates());
    const asText = JSON.stringify(manifest);
    expect(asText).not.toMatch(/\d{4}-\d{2}-\d{2}T/); // no ISO timestamps
  });

  it('serialises with a stable trailing newline', () => {
    const s = serializeManifest(buildStorylineManifest(getEventTemplates()));
    expect(s.endsWith('\n')).toBe(true);
    expect(s).not.toContain('generatedAt');
  });

  it('the shipped manifest records the option model with a random fan-out', () => {
    const manifest = buildStorylineManifest(getEventTemplates());
    // The migrated economy node (F6) exercises the multi-candidate fan-out.
    expect(manifest.edges.some((e) => e.random)).toBe(true);
    const recession = manifest.nodes.find((n) => n.id === 'evt-recession')!;
    expect(recession.options).toBeDefined();
    expect(recession.options.map((o) => o.label)).toEqual(['Accept', 'Reject']);
    expect(recession.options.find((o) => o.label === 'Reject')!.successorIds).toEqual([
      'evt-depression',
      'evt-general-strike',
    ]);
  });

  it('parses CLI args (format/out/check)', () => {
    expect(parseGraphArgs(['--format', 'json'])).toMatchObject({ format: 'json' });
    expect(parseGraphArgs(['--format', 'mermaid'])).toMatchObject({ format: 'mermaid' });
    expect(parseGraphArgs([])).toMatchObject({ format: 'mermaid' });
    expect(parseGraphArgs(['--format', 'json', '--check'])).toMatchObject({ format: 'json', check: true });
    expect(parseGraphArgs(['--out', 'x.json', '--format', 'json'])).toMatchObject({ out: 'x.json' });
  });
});

// ── F5 (MS-0MV8KQOPO007FIXY): arbitrary multi-outcome graph model ──

describe('F5 — arbitrary option/successor-set graph export', () => {
  const MULTI_COLUMNS = [
    'family','id','name','cost','baseIncome','synergyTypes','upgradePath','maxLevel',
    'reputationPerTurn','synergyCoinBonus','synergyRepBonus','description','tier','trigger',
    'effect','target','targetSynergy','coinDelta','reputationDelta','duration','effectType',
    'multiplier','targetBusiness','incomeBonus','synergyRangeBonus','requiredLevel',
    'reputationBonus','newDisplayName','ongoingCost','handSlotsAdded','refreshCostDiscount',
    'actionsPerTurn','peekOncePerTurn','upgradeCostDiscount','art_notes','options',
    'storylineId','storylineTitle',
  ];
  const quote = (v: string): string => (/[,"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const multiRow = (id: string, name: string, options?: string): string => {
    const row = new Map<string, string>([
      ['family', 'event'], ['id', id], ['name', name], ['cost', '0'], ['tier', '1'],
      ['trigger', 'Incident'], ['effect', 'Test'], ['target', 'All'], ['coinDelta', '0'],
      ['reputationDelta', '0'], ['storylineId', 'storyline-heist'], ['storylineTitle', 'Heist'],
    ]);
    if (options !== undefined) row.set('options', options);
    return MULTI_COLUMNS.map((c) => quote(row.get(c) ?? '')).join(',');
  };
  const OPTIONS_ENC = 'Negotiate|evt-yes,evt-settle;Walk away|;Escalate|evt-bad';
  const MULTI_CSV = [
    MULTI_COLUMNS.join(','),
    multiRow('evt-talk', 'Contract Talk', OPTIONS_ENC),
    multiRow('evt-yes', 'Deal'),
    multiRow('evt-settle', 'Settle'),
    multiRow('evt-bad', 'Revenge'),
  ].join('\n');

  function multiManifest(): StorylineManifest {
    loadTemplatesFromCsv(MULTI_CSV);
    return buildStorylineManifest(getEventTemplates());
  }

  it('records the option/successor-set shape on the node', () => {
    const node = multiManifest().nodes.find((n) => n.id === 'evt-talk')!;
    expect(node.optionCount).toBe(3);
    expect(node.options).toEqual([
      {
        label: 'Negotiate',
        successorIds: ['evt-yes', 'evt-settle'],
        effectPolicy: 'apply',
        cost: null,
        extraEffect: null,
        conditionalSuccessors: [],
      },
      {
        label: 'Walk away',
        successorIds: [],
        effectPolicy: 'apply',
        cost: null,
        extraEffect: null,
        conditionalSuccessors: [],
      },
      {
        label: 'Escalate',
        successorIds: ['evt-bad'],
        effectPolicy: 'apply',
        cost: null,
        extraEffect: null,
        conditionalSuccessors: [],
      },
    ]);
  });

  it('emits one edge per candidate with random-branch markers, plus a terminal edge', () => {
    const edges = multiManifest().edges.filter((e) => e.from === 'evt-talk');
    expect(edges).toHaveLength(4);
    const negotiate = edges.filter((e) => e.label === 'Negotiate');
    expect(negotiate.map((e) => e.to)).toEqual(['evt-yes', 'evt-settle']);
    expect(negotiate.every((e) => e.random)).toBe(true);
    expect(negotiate.map((e) => e.candidateIndex)).toEqual([0, 1]);
    // Terminal option: a single chain-end edge, never dangling or random.
    const walkAway = edges.find((e) => e.label === 'Walk away')!;
    expect(walkAway.to).toBeNull();
    expect(walkAway.random).toBe(false);
    // Single-candidate option is deterministic.
    const escalate = edges.find((e) => e.label === 'Escalate')!;
    expect(escalate.random).toBe(false);
    expect(escalate.candidateIndex).toBe(0);
  });

  it('renders random candidate edges as dotted arrows in mermaid', () => {
    const mermaid = renderMermaid(multiManifest());
    expect(mermaid).toMatch(/evt_talk -\.->\|Negotiate\| evt_yes/);
    expect(mermaid).toMatch(/evt_talk -\.->\|Negotiate\| evt_settle/);
    // Deterministic single-candidate edge stays solid.
    expect(mermaid).toMatch(/evt_talk -->\|Escalate\| evt_bad/);
    // Terminal option renders an explicit end node.
    expect(mermaid).toContain('evt_talk_Walk_away_end');
  });

  it('handles a terminal-only option list without dangling edges', () => {
    const csv = [
      MULTI_COLUMNS.join(','),
      multiRow('evt-talk', 'Contract Talk', 'Only|'),
      multiRow('evt-yes', 'Deal'),
    ].join('\n');
    loadTemplatesFromCsv(csv);
    const manifest = buildStorylineManifest(getEventTemplates());
    const edges = manifest.edges.filter((e) => e.from === 'evt-talk');
    expect(edges).toHaveLength(1);
    expect(edges[0].to).toBeNull();
  });
});

// ── Declarative option attributes (MS-0MX9ZA71U003OWJZ) ─────

describe('declarative option cost, extraEffect and conditionalSuccessors are exported', () => {
  it('carries the shipped cost, extra effect and ordered conditional rule', () => {
    const node = buildStorylineManifest(getEventTemplates()).nodes.find((n) => n.id === 'evt-tax-error')!;
    const accept = node.options.find((o) => o.label === 'Accept')!;
    expect(accept.cost).toEqual({ coins: 120 });
    expect(accept.extraEffect).toEqual({ reputation: 5 });
    expect(accept.conditionalSuccessors).toEqual([]);

    const reject = node.options.find((o) => o.label === 'Reject')!;
    expect(reject.cost).toBeNull();
    expect(reject.extraEffect).toBeNull();
    expect(reject.conditionalSuccessors).toEqual([
      { when: { field: 'reputation', op: '>=', value: 120 }, successorId: null },
    ]);
  });

  it('keeps cost/extraEffect keys sorted for deterministic output', () => {
    const columns = [
      'family', 'id', 'name', 'cost', 'trigger', 'effect', 'target', 'coinDelta',
      'reputationDelta', 'options', 'storylineId', 'storylineTitle',
    ];
    const quote = (value: string): string =>
      /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const cells: Record<string, string> = {
      family: 'event',
      id: 'evt-buy',
      name: 'Buy',
      cost: '0',
      trigger: 'Incident',
      effect: 'Test',
      target: 'All',
      coinDelta: '0',
      reputationDelta: '0',
      options: 'Pay|#cost=reputation:5,coins:10#extra=reputation:+2,coins:3',
      storylineId: 'storyline-x',
      storylineTitle: 'X',
    };
    const csv = [
      columns.join(','),
      columns.map((column) => quote(cells[column] ?? '')).join(','),
    ].join('\n');
    loadTemplatesFromCsv(csv);
    const option = buildStorylineManifest(getEventTemplates()).nodes[0]!.options[0]!;
    expect(Object.keys(option.cost!)).toEqual(['coins', 'reputation']);
    expect(Object.keys(option.extraEffect!)).toEqual(['coins', 'reputation']);
  });

  it('an option without declarative attributes exports nulls and an empty rule list', () => {
    const node = buildStorylineManifest(getEventTemplates()).nodes.find((n) => n.id === 'evt-tax')!;
    for (const option of node.options) {
      expect(option.cost).toBeNull();
      expect(option.extraEffect).toBeNull();
      expect(option.conditionalSuccessors).toEqual([]);
    }
  });

  it('annotates priced and state-conditional branches in the mermaid render', () => {
    const mermaid = renderMermaid(buildStorylineManifest(getEventTemplates()));
    expect(mermaid).toContain('evt_tax_error -->|Accept · pay 120 coins · gain +5 reputation|');
    expect(mermaid).toMatch(
      /evt_tax_error ==>\|Reject · when reputation ≥ 120 → chain ends\| evt_tax/,
    );
    // An unconditional, unpriced option is left unannotated.
    expect(mermaid).toMatch(/evt_tax -->\|Accept\|/);
  });

  it('annotates the per-event choice-routing detail cell', () => {
    const table = renderStorylineDetailsMarkdown(
      buildStorylineManifest(getEventTemplates()),
      'storyline-tax',
    );
    expect(table).toContain('Accept (pay 120 coins · gain +5 reputation): effect applies → chain ends');
    expect(table).toContain('Reject (when reputation ≥ 120 → chain ends): effect applies → Tax Audit');
  });

  it('the committed manifest carries the declarative attributes and validates against the schema', () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const committed = JSON.parse(fs.readFileSync(JSON_ARTEFACT, 'utf-8'));
    expect(validate(committed), JSON.stringify(validate.errors, null, 2)).toBe(true);
    const node = (committed as StorylineManifest).nodes.find((n) => n.id === 'evt-tax-error')!;
    expect(node.options.find((o) => o.label === 'Accept')!.cost).toEqual({ coins: 120 });
  });
});

// ── AC4: cycle marking ──────────────────────────────────────

describe('AC4 — every shipped arc loop is a marked cycle edge', () => {
  it('the manifest reports each arc loop and marks its cycle edges', () => {
    const manifest = buildStorylineManifest(getEventTemplates());
    // Each arc's escalation chain forms a deliberate loop back to its opening
    // card (the content rewiring MS-0MWZ7CA48008JDPJ makes every arc a loop,
    // and MS-0MX9Z9XZY002ADWV adds a distinct crisis beat), so the shipped
    // content has one three-card cycle per arc.
    expect(manifest.cycles).toHaveLength(5);
    expect(manifest.cycles.map((path) => [...path].sort())).toEqual(
      expect.arrayContaining([
        ['evt-flu-outbreak', 'evt-hospital-overflow', 'evt-pandemic'].sort(),
        ['evt-credit-crunch', 'evt-depression', 'evt-recession'].sort(),
        ['evt-citywalkout', 'evt-general-strike', 'evt-strike-service'].sort(),
        ['evt-farm-table', 'evt-food-scandal', 'evt-popular-menu'].sort(),
        ['evt-tax', 'evt-tax-error', 'evt-tax-inquiry'].sort(),
      ]),
    );

    const cycleNodes = new Set(manifest.cycles.flat());
    const cycleEdges = manifest.edges.filter((e) => e.cycle);
    // Each arc loop contributes one edge per participating card: five
    // three-card loops = 15 cycle edges.
    expect(cycleEdges.length).toBe(15);
    for (const edge of cycleEdges) {
      expect(cycleNodes).toContain(edge.from);
      expect(cycleNodes).toContain(edge.to);
    }
  });

  it('non-cycle storyline edges are not marked', () => {
    const manifest = buildStorylineManifest(getEventTemplates());
    // The recession's cross-arc fan-out to the labour arc is a plain link;
    // only the arc's own escalation → opening loop is a cycle edge.
    const crossArc = manifest.edges.find(
      (e) => e.from === 'evt-recession' && e.to === 'evt-general-strike',
    );
    expect(crossArc).toBeDefined();
    expect(crossArc!.cycle).toBe(false);
  });

  it('the mermaid output marks cycle edges with a thickened arrow', () => {
    const mermaid = renderMermaid(buildStorylineManifest(getEventTemplates()));
    // Cycle edges use `==>`.
    expect(mermaid).toMatch(/evt_tax ==>\|Reject\| evt_tax_inquiry/);
    expect(mermaid).toMatch(
      /evt_tax_inquiry ==>\|Accept · when coins ≥ 800 → chain ends\| evt_tax_error/,
    );
    expect(mermaid).toMatch(
      /evt_tax_error ==>\|Reject · when reputation ≥ 120 → chain ends\| evt_tax/,
    );
    // Non-cycle edges remain `-->` (the cross-arc fan-out is a plain link).
    expect(mermaid).toMatch(/evt_recession -\.->\|Reject\| evt_general_strike/);
  });

  it('the mermaid output renders choice cards as diamonds and plain cards as rounded', () => {
    const mermaid = renderMermaid(buildStorylineManifest(getEventTemplates()));
    expect(mermaid).toMatch(/evt_tax\{"Tax Audit/);
    expect(mermaid).toMatch(/evt_rainy\("Rainy Day/);
  });
});

// ── AC3: JSON schema ────────────────────────────────────────

describe('AC3 — manifest validates against the committed JSON schema', () => {
  it('the generated manifest is valid per the schema', () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const manifest = buildStorylineManifest(getEventTemplates());
    const ok = validate(manifest);
    expect(validate.errors, JSON.stringify(validate.errors, null, 2)).toBeNull();
    expect(ok).toBe(true);
  });

  it('the schema rejects a malformed manifest (missing nodes)', () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    expect(validate({ version: 1, source: 'x', storylineIds: [], edges: [], cycles: [] })).toBe(false);
  });

  it('the schema rejects an edge with an unknown extra property', () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const manifest = buildStorylineManifest(getEventTemplates()) as unknown as Record<string, unknown>;
    const bad = {
      ...manifest,
      edges: [{ from: 'a', label: 'Accept', to: null, cycle: false, extra: true }],
    };
    expect(validate(bad)).toBe(false);
  });
});

// ── AC2 + AC5: committed artefacts and drift ─────────────────

describe('AC2/AC5 — committed artefacts match the regenerated output', () => {
  it('the committed mermaid artefact matches regeneration', () => {
    expect(fs.existsSync(MERMAID_ARTEFACT)).toBe(true);
    const committed = fs.readFileSync(MERMAID_ARTEFACT, 'utf-8');
    const regenerated = renderMermaid(buildStorylineManifest(getEventTemplates()));
    expect(regenerated, REGEN_GRAPH_HINT).toBe(committed);
  });

  it('the committed JSON manifest matches regeneration', () => {
    expect(fs.existsSync(JSON_ARTEFACT)).toBe(true);
    const committed = fs.readFileSync(JSON_ARTEFACT, 'utf-8');
    const regenerated = serializeManifest(buildStorylineManifest(getEventTemplates()));
    expect(regenerated, REGEN_GRAPH_HINT).toBe(committed);
  });

  it('the committed manifest parses and carries the expected shape', () => {
    const manifest = JSON.parse(fs.readFileSync(JSON_ARTEFACT, 'utf-8')) as StorylineManifest;
    expect(manifest.version).toBe(1);
    expect(manifest.storylineIds).toEqual([
      'storyline-economy',
      'storyline-health',
      'storyline-labor',
      'storyline-restaurant',
      'storyline-tax',
    ]);
    expect(manifest.edges.length).toBe(31);
  });
});

// ── AC1: CLI end-to-end ─────────────────────────────────────

describe('AC1 — export CLI via vite-node', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tce-storyline-graph-'));

  it('writes a mermaid file to --out', () => {
    const out = path.join(tmpDir, 'graph.mmd');
    const res = runGraphCli(['--format', 'mermaid', '--out', out]);
    expect(res.exitCode).toBe(0);
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.readFileSync(out, 'utf-8')).toContain('flowchart TD');
  });

  it('writes a JSON manifest to --out', () => {
    const out = path.join(tmpDir, 'manifest.json');
    const res = runGraphCli(['--format', 'json', '--out', out]);
    expect(res.exitCode).toBe(0);
    const manifest = JSON.parse(fs.readFileSync(out, 'utf-8')) as StorylineManifest;
    expect(manifest.version).toBe(1);
  });

  it('--check exits 0 when the committed artefact is current', () => {
    const res = runGraphCli(['--format', 'json', '--check']);
    expect(res.exitCode).toBe(0);
  });

  it('--check exits non-zero when the artefact drifts', () => {
    const out = path.join(tmpDir, 'drifted.json');
    fs.writeFileSync(out, '{}\n', 'utf-8');
    const res = runGraphCli(['--format', 'json', '--out', out, '--check']);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain('drift');
  });
});
