/**
 * Storyline documentation drift guard (MS-0MUMP968H005MXZY)
 *
 * **Engine reference headings are not a cross-repo contract**
 * (MS-0MVMNO29Z009SF6O). Dev builds compose the engine *dev tip*
 * (`engine:sync` follows `core` dev), so the Markdown headings of
 * `core/docs/core-engine/story-line.md` are engine prose that can be renamed
 * at any time — the seam section has already moved once
 * (`## Engine adapter` → `## Authoring seams (content, manifest, validator,
 * author)`). Pinning heading text therefore reddens this game's suite for a
 * change the game does not depend on. The AC5b guard instead asserts the
 * *semantic* anchors the game genuinely consumes — the seam API symbols
 * (`createStorylineSystem`, the `@story-line` package), the `GymStorylineScene`
 * consumer, the documented section topics, and the links resolving — and is
 * proven rename-tolerant by a fixture test. Do not re-pin headings here.
 *
 * Guards the canonical storyline doc against drift:
 *
 * AC1 — The canonical doc exists and covers every required section.
 * AC2 — `src/README.md` and `content-design-and-progression.md` reference the
 *       doc and list the new CSV columns/scripts.
 * AC3 — The documented chain examples match `src/card-data.csv`.
 * AC4 — An authoring checklist is present.
 * AC5 — The core-engine extraction path / migration notes are documented.
 * AC6 — The roadmap links each deferred work item.
 * AC7 — This test fails when either the doc or the CSV drifts.
 *
 * @module
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { getEventTemplates, resetTemplatesToDefault } from '../../src/MainStreetCards';
import { compileStorylineFromEvent, getStorylineOptions } from '../../src/MainStreetStoryline';
import {
  collectStorylineArcs,
  describeRunPayoffShape,
  storylinePayoffProfile,
} from '../../src/MainStreetStorylineThreads';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DOC_PATH = path.join(PROJECT_ROOT, 'docs/game/storylines.md');
const README_PATH = path.join(PROJECT_ROOT, 'src/README.md');
const CONTENT_DOC_PATH = path.join(PROJECT_ROOT, 'docs/game/content-design-and-progression.md');
const CSV_PATH = path.join(PROJECT_ROOT, 'src/card-data.csv');
const SCHEMA_PATH = path.join(PROJECT_ROOT, 'schemas/main-street-storyline.schema.json');
const MANIFEST_PATH = path.join(PROJECT_ROOT, 'docs/dev/assets/storyline-manifest.json');
const STORYLINES_DIR = path.join(PROJECT_ROOT, 'docs/game/storylines');

/** The five shipped arcs and their per-arc document slugs. */
const SHIPPED_ARCS = [
  { slug: 'tax', id: 'storyline-tax' },
  { slug: 'health', id: 'storyline-health' },
  { slug: 'economy', id: 'storyline-economy' },
  { slug: 'labor', id: 'storyline-labor' },
  { slug: 'restaurant', id: 'storyline-restaurant' },
] as const;

function read(file: string): string {
  return fs.readFileSync(file, 'utf-8');
}

/**
 * The five retired choice identifiers, assembled at runtime.
 *
 * Spelled with concatenation on purpose: the legacy-identifier guard
 * (`legacy-choice-identifiers.test.ts`) sweeps `tests/` for these literals and
 * this file must assert their *absence* without re-introducing them. A single
 * literal here would fail that guard.
 */
const RETIRED_CHOICE_TOKENS = [
  'has' + 'Choices',
  'acceptNext' + 'CardId',
  'rejectNext' + 'CardId',
  'choiceClarity' + 'Labels',
  'ChoiceClarity' + 'Labels',
];

/** Fails when *text* re-introduces any retired choice identifier. */
function expectNoRetiredTokens(text: string, label: string): void {
  for (const token of RETIRED_CHOICE_TOKENS) {
    expect(
      text.includes(token),
      `${label} re-introduces the retired choice identifier \`${token}\``,
    ).toBe(false);
  }
}

const DOC = () => read(DOC_PATH);

/** Parses the documented shipped-graph table (section 7.2). */
function parseDocumentedChains(doc: string): Array<{
  id: string;
  name: string;
  storylineId: string;
  acceptNext: string[];
  rejectNext: string[];
}> {
  const rows: ReturnType<typeof parseDocumentedChains> = [];
  for (const line of doc.split('\n')) {
    // Match rows like:
    //   | `evt-tax` | Tax Audit | storyline-tax | — | `evt-tax-inquiry` |
    // or a fan-out cell: | — | `evt-depression, evt-general-strike` |
    const m = line.match(
      /^\|\s*`(evt-[^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(—|[^|]+?)\s*\|\s*(—|[^|]+?)\s*\|/,
    );
    if (!m) continue;
    const unquote = (v: string): string[] => {
      const t = v.trim();
      if (t === '—' || t === '') return [];
      return t
        .replace(/`/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
    };
    rows.push({
      id: m[1],
      name: m[2].trim(),
      storylineId: m[3].trim(),
      acceptNext: unquote(m[4]),
      rejectNext: unquote(m[5]),
    });
  }
  return rows;
}

resetTemplatesToDefault();

describe('AC1 — canonical doc exists and covers the required sections', () => {
  it('docs/game/storylines.md exists', () => {
    expect(fs.existsSync(DOC_PATH)).toBe(true);
  });

  it('covers concepts, data model, lifecycle, AI, tooling, walkthrough, checklist, extraction and roadmap', () => {
    const doc = DOC();
    const requiredHeadings = [
      '## 1. Concepts',
      '## 2. Data model and CSV columns',
      '## 3. Resolution lifecycle',
      '## 4. AI policy',
      '## 5. Tooling',
      '## 6. Cycles are a first-class shape',
      '## 7. Authoring walkthrough',
      '## 8. Authoring checklist',
      '## 9. Core-engine extraction path',
      '## 10. Roadmap',
    ];
    for (const heading of requiredHeadings) {
      expect(doc, `missing heading ${heading}`).toContain(heading);
    }
  });

  it('documents the options-only storyline CSV columns', () => {
    const doc = DOC();
    for (const col of ['options', 'storylineId', 'storylineTitle']) {
      expect(doc, `missing column ${col}`).toContain(`\`${col}\``);
    }
    expect(doc).toContain('isChoice');
    // The three retired columns must stay gone (options-only contract).
    expectNoRetiredTokens(doc, 'docs/game/storylines.md');
  });

  it('documents the cost-aware presented-list AI policy (§4)', () => {
    const doc = DOC();
    const start = doc.indexOf('## 4. AI policy');
    const end = doc.indexOf('## 5. Tooling');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const policy = doc.slice(start, end);
    // The AI scores only the draw-time filtered list and projects the core
    // option fields (cost / extraEffect) into its value; pinned by the
    // `cost-aware scoring` cases in MainStreetAiEventChoice.test.ts.
    expect(policy).toContain('presented option list');
    expect(policy).toContain('getPendingStorylineOptions');
    expect(policy).toContain('getStorylineOptions');
    expect(policy).toContain('`cost`');
    expect(policy).toContain('`extraEffect`');
    expect(policy).toContain('REPUTATION_SEVERITY_SCALE');
    expect(policy).toMatch(/lowest\s+index/);
  });

  it('documents undo/redo, save/load and the transcript shape', () => {
    const doc = DOC();
    expect(doc).toContain('Undo/redo');
    expect(doc).toContain('Save/load');
    expect(doc).toContain("type: 'event-choice'");
  });
});

describe('AC3 — documented chains match src/card-data.csv', () => {
  it('every documented row matches the shipped CSV (and vice versa)', () => {
    const documented = parseDocumentedChains(DOC());
    expect(documented.length).toBeGreaterThanOrEqual(7);

    const byId = new Map(getEventTemplates().map((t) => [t.id, t]));
    for (const row of documented) {
      const card = byId.get(row.id);
      expect(card, `documented card ${row.id} missing from CSV`).toBeDefined();
      expect(card!.name, `name drift for ${row.id}`).toBe(row.name);
      expect(card!.storylineId ?? null, `storylineId drift for ${row.id}`).toBe(row.storylineId);
      // F6: the doc table lists each option's candidate successor set
      // (Accect/Reject labels); compare against the compiled option model.
      const options = compileStorylineFromEvent(card!).compiledOptions;
      const accept = options.find((o) => o.label === 'Accept')?.successorIds ?? [];
      const reject = options.find((o) => o.label === 'Reject')?.successorIds ?? [];
      expect(accept, `Accept candidates drift for ${row.id}`).toEqual(row.acceptNext);
      expect(reject, `Reject candidates drift for ${row.id}`).toEqual(row.rejectNext);
    }
  });

  it('documents every shipped choice card', () => {
    const documentedIds = new Set(parseDocumentedChains(DOC()).map((r) => r.id));
    const shippedChoiceIds = getEventTemplates()
      .filter((t) => t.id.startsWith('evt-') && getStorylineOptions(t).length > 0)
      .map((t) => t.id);
    expect(shippedChoiceIds.length).toBe(15);
    for (const id of shippedChoiceIds) {
      expect(documentedIds.has(id), `choice card ${id} is not documented`).toBe(true);
    }
  });

  it('the documented storyline ids exist in the CSV', () => {
    const csv = read(CSV_PATH);
    for (const row of parseDocumentedChains(DOC())) {
      expect(csv).toContain(row.storylineId);
    }
  });

  it('the compiled option model matches the documented accept/reject semantics', () => {
    // Documents says: Accept = option 0, Reject = option 1; every CSV option
    // carries effectPolicy 'apply' (Q4=B).
    const card = getEventTemplates().find((t) => t.id === 'evt-tax-error')!;
    const compiled = compileStorylineFromEvent(card);
    expect(compiled.compiledOptions[0]).toMatchObject({ label: 'Accept', effectPolicy: 'apply' });
    expect(compiled.compiledOptions[1]).toMatchObject({ label: 'Reject', effectPolicy: 'apply' });
  });
});

describe('AC2 — cross-references in README and content-design doc', () => {
  it('src/README.md references the doc, the CSV columns and the scripts', () => {
    const readme = read(README_PATH);
    expect(readme).toContain('docs/game/storylines.md');
    expect(readme).toContain('`options`');
    expect(readme).toContain('storylineId');
    expect(readme).toContain('storylineTitle');
    expect(readme).toContain('validate:storylines');
    expect(readme).toContain('storylines:graph');
    expect(readme).toContain('storylines:author');
    expectNoRetiredTokens(readme, 'src/README.md');
  });

  it('content-design-and-progression.md references the doc and lists the storylines', () => {
    const content = read(CONTENT_DOC_PATH);
    expect(content).toContain('storylines.md');
    expect(content).toContain('storyline-tax');
    expect(content).toContain('storyline-health');
    expect(content).toContain('storyline-economy');
    expect(content).toContain('storyline-labor');
    expect(content).toContain('storyline-restaurant');
    expect(content).toContain('`options`');
    expectNoRetiredTokens(content, 'docs/game/content-design-and-progression.md');
  });
});

describe('AC1b — schema and manifest carry the derived isChoice flag only', () => {
  it('the schema requires the derived isChoice flag on every node', () => {
    const schema = JSON.parse(read(SCHEMA_PATH)) as {
      definitions: { node: { required: string[]; properties: Record<string, unknown> } };
    };
    expect(schema.definitions.node.required).toContain('isChoice');
    expect(schema.definitions.node.properties.isChoice).toMatchObject({ type: 'boolean' });
    for (const token of RETIRED_CHOICE_TOKENS) {
      expect(
        schema.definitions.node.required,
        `schema still requires the retired field \`${token}\``,
      ).not.toContain(token);
      expect(
        Object.keys(schema.definitions.node.properties),
        `schema still declares the retired field \`${token}\``,
      ).not.toContain(token);
    }
    expectNoRetiredTokens(read(SCHEMA_PATH), 'schemas/main-street-storyline.schema.json');
  });

  it('every committed manifest node derives isChoice from its option list', () => {
    const manifest = JSON.parse(read(MANIFEST_PATH)) as {
      nodes: Array<{ id: string; isChoice: boolean; options: unknown[] }>;
    };
    expect(manifest.nodes.length).toBeGreaterThan(0);
    for (const node of manifest.nodes) {
      expect(typeof node.isChoice, `node ${node.id} is missing isChoice`).toBe('boolean');
      expect(node.isChoice, `node ${node.id} isChoice does not match its options`).toBe(
        node.options.length > 0,
      );
    }
    expectNoRetiredTokens(read(MANIFEST_PATH), 'docs/dev/assets/storyline-manifest.json');
  });

  it('every relative markdown link in the canonical doc resolves', () => {
    const doc = DOC();
    const linkRe = /\]\((\.\.?\/[^)#]+)(#[^)]*)?\)/g;
    let m: RegExpExecArray | null;
    let checked = 0;
    while ((m = linkRe.exec(doc)) !== null) {
      const target = path.resolve(path.dirname(DOC_PATH), m[1]);
      expect(fs.existsSync(target), `broken link ${m[1]}`).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('AC4 — authoring checklist', () => {
  it('contains a pass/fail checklist for adding a storyline', () => {
    const doc = DOC();
    expect(doc).toContain('## 8. Authoring checklist');
    expect(doc).toMatch(/- \[ \]/); // markdown checkbox
    expect(doc).toContain('validate:storylines');
  });
});

describe('AC5 — core-engine extraction path documented', () => {
  it('documents the seam functions and migration notes', () => {
    const doc = DOC();
    expect(doc).toContain('compileStorylineFromEvent');
    expect(doc).toContain('resolveStorylineOption');
    expect(doc).toContain('pushChainCard');
    expect(doc).toContain('resolveEventOption');
    expect(doc).toContain('Migration notes');
  });
});

const CORE_DOC_REF = 'core/docs/core-engine/story-line.md';
const CORE_DOC_PATH = path.join(PROJECT_ROOT, CORE_DOC_REF);

/**
 * Seam-API symbols the game genuinely depends on in the engine reference.
 *
 * These are the contract, not Markdown headings: dev builds compose the engine
 * dev tip, so the engine may rename any heading at any time
 * (MS-0MVMNO29Z009SF6O). Removing any of these anchors is real breakage.
 */
const REQUIRED_CORE_SYMBOLS = ['createStorylineSystem', '@story-line', 'GymStorylineScene'];

/**
 * Section topics the reference must keep documenting. Each is matched as a
 * keyword anywhere in the document (prose as well as headings), so a heading
 * rename is a no-op while dropping a topic entirely still fails the guard.
 */
const REQUIRED_CORE_TOPICS = ['API', 'validation', 'authoring', 'adapter', 'Gym'];

/**
 * Checks the engine's story-line reference against the game-side contract.
 *
 * Heading text is deliberately **not** checked: headings are engine prose, not
 * a cross-repo contract (MS-0MVMNO29Z009SF6O).
 *
 * @param coreDoc - Markdown content of the engine reference (live file or fixture).
 * @param file - Path used in failure messages, so a fixture failure is attributable.
 * @returns One message per missing anchor; `[]` means the contract holds.
 */
function checkCoreReferenceContract(coreDoc: string, file: string = CORE_DOC_REF): string[] {
  const missing: string[] = [];
  for (const symbol of REQUIRED_CORE_SYMBOLS) {
    if (!coreDoc.includes(symbol)) {
      missing.push(`${file}: missing seam-API anchor \`${symbol}\``);
    }
  }
  const lower = coreDoc.toLowerCase();
  for (const topic of REQUIRED_CORE_TOPICS) {
    if (!lower.includes(topic.toLowerCase())) {
      missing.push(`${file}: missing section topic "${topic}"`);
    }
  }
  return missing;
}

/**
 * Simulates an engine-side heading rename by rewriting every Markdown heading.
 *
 * The rename fixture is derived from the live reference rather than committed
 * as a copy, so it can never go stale as the engine's prose evolves.
 */
function renameAllHeadings(doc: string): string {
  let n = 0;
  return doc.replace(/^#{1,6}\s+.*$/gm, () => `## Renamed section ${(n += 1)}`);
}

describe('AC5b — core story-line reference contract (semantic anchors, not headings)', () => {
  it('the core dev reference exists and satisfies the seam-API contract', () => {
    expect(fs.existsSync(CORE_DOC_PATH), `missing ${CORE_DOC_REF}`).toBe(true);
    const missing = checkCoreReferenceContract(read(CORE_DOC_PATH));
    expect(missing, 'core story-line reference no longer documents the seam API').toEqual([]);
  });

  it('tolerates an engine-side rename of every section heading (fixture)', () => {
    const renamedFixture = renameAllHeadings(read(CORE_DOC_PATH));
    // Prove the fixture really exercises the renames this guard used to pin.
    expect(renamedFixture).not.toContain('## Authoring seams');
    expect(renamedFixture).not.toContain('## Engine adapter');
    expect(renamedFixture).toContain('## Renamed section 1');
    expect(
      checkCoreReferenceContract(renamedFixture, 'fixture: renamed headings'),
      'a heading rename must not break the contract check',
    ).toEqual([]);
  });

  it('still fails when a seam-API anchor disappears (negative fixture)', () => {
    const brokenFixture = read(CORE_DOC_PATH).replace(/createStorylineSystem/g, 'renamedFactory');
    expect(checkCoreReferenceContract(brokenFixture, 'fixture: missing symbol')).toEqual([
      'fixture: missing symbol: missing seam-API anchor `createStorylineSystem`',
    ]);
  });

  it('still fails when a documented section topic disappears (negative fixture)', () => {
    const brokenFixture = read(CORE_DOC_PATH).replace(/[Vv]alidation/g, 'scrutiny');
    expect(checkCoreReferenceContract(brokenFixture, 'fixture: missing topic')).toContain(
      'fixture: missing topic: missing section topic "validation"',
    );
  });

  it('the core reference is linked from the core developer docs and the Gym index', () => {
    expect(read(path.join(PROJECT_ROOT, 'core/docs/DEVELOPER.md'))).toContain(
      'core-engine/story-line.md',
    );
    expect(read(path.join(PROJECT_ROOT, 'core/docs/gym/GYM_INDEX.md'))).toContain(
      'core-engine/story-line.md',
    );
  });

  it('the Main Street doc links to the core reference and describes the modules as adapters', () => {
    const doc = DOC();
    expect(doc).toContain(`[\`@story-line\`](../../${CORE_DOC_REF})`);
    expect(doc).toContain('mainStreetStorylineEngineAdapter');
    expect(doc).toContain('mainStreetStorylineUiAdapter');
    expect(doc).toContain('thin adapters');
  });

  it('the core reference link resolves', () => {
    const target = path.resolve(path.dirname(DOC_PATH), `../../${CORE_DOC_REF}`);
    expect(fs.existsSync(target), `broken link to ${CORE_DOC_REF}`).toBe(true);
  });
});

describe('AC6 — roadmap links deferred work items', () => {
  it('lists each deferred work item id in the roadmap', () => {
    const doc = DOC();
    for (const id of [
      'MS-0MUNB4ZXQ0081EX7',
      'MS-0MUNB54KU005084C',
      'MS-0MUNB58TK0025CB9',
      'MS-0MUNB5D7K001GH19',
    ]) {
      expect(doc, `roadmap missing ${id}`).toContain(id);
    }
  });

  it('documents the tooling commands that the roadmap ideas build on', () => {
    const doc = DOC();
    for (const cmd of ['validate:storylines', 'storylines:graph', 'storylines:author']) {
      expect(doc).toContain(cmd);
    }
  });
});

describe('AC7 — drift guard fails on drift', () => {
  it('the parser detects a mutated documented link', () => {
    // Mutate the chains-table row specifically (the same id also appears in
    // the §1 storyline table, so a naive global replace would be ambiguous).
    const mutated = DOC().replace(
      /(\|\s*`evt-tax`\s*\|\s*Tax Audit\s*\|[^|]*\|\s*—\s*\|\s*)`evt-tax-inquiry`(\s*\|)/,
      '$1`evt-tax-WRONG`$2',
    );
    const documented = parseDocumentedChains(mutated);
    const byId = new Map(getEventTemplates().map((t) => [t.id, t]));
    const tax = documented.find((r) => r.id === 'evt-tax')!;
    expect(tax.rejectNext).toEqual(['evt-tax-WRONG']);
    // And that mutated value does NOT match the compiled CSV option model.
    const compiled = compileStorylineFromEvent(byId.get('evt-tax')!);
    const reject = compiled.compiledOptions.find((o) => o.label === 'Reject')?.successorIds ?? [];
    expect(reject).not.toEqual(tax.rejectNext);
  });
});

describe('AC8 — the thread model is documented end to end', () => {
  it('documents arc supply, fuse, beats, interventions, payoff, determinism and save fields', () => {
    const doc = DOC();
    for (const heading of [
      '### 3.1 Arc supply and pool selection',
      '### 3.2 Storyline threads: fuse and beat precedence',
      '### 3.3 Priced, state-aware interventions',
      '### 3.4 Civic Ledger HUD and narration',
      '### 3.5 Run payoff: perks and burnout scars',
      '### 3.6 Saved state and determinism',
    ]) {
      expect(doc, `missing thread section ${heading}`).toContain(heading);
    }
    // The durable mechanic identifiers: the pool constant and stream, the fuse,
    // the persisted save fields and the three payoff shapes.
    for (const token of [
      'STORYLINE_POOL_SIZE',
      'STORYLINE_POOL_MIXER',
      'STORYLINE_FUSE_LENGTH',
      'storylinePool',
      'storylineThreads',
      'runPayoffs',
      'warning',
      'crisis',
      'income-multiplier',
      'reputation-per-week',
      'free-intervention',
    ]) {
      expect(doc, `thread doc missing \`${token}\``).toContain(token);
    }
    // The payoff rules the producer fixed: no new loss path, no new score term.
    expect(doc).toMatch(/No new loss path and no new score term/i);
    expect(doc).toMatch(/never a new loss path or\s+score term/i);
  });

  it('each per-arc page documents its stages, interventions and payoff from the shipped CSV', () => {
    const cards = getEventTemplates();
    const arcs = collectStorylineArcs(cards);
    for (const { slug, id } of SHIPPED_ARCS) {
      const arc = arcs.find((candidate) => candidate.id === id);
      expect(arc, `no shipped arc ${id}`).toBeDefined();
      expect(arc!.openingCardId, `${id} has no opening card`).not.toBeNull();
      const doc = read(path.join(STORYLINES_DIR, `${slug}.md`));
      expect(doc, `${slug}.md missing thread section`).toContain('### Storyline thread');
      expect(doc, `${slug}.md missing stages`).toContain('#### Stages');
      expect(doc, `${slug}.md missing interventions`).toContain('#### Interventions');
      expect(doc, `${slug}.md missing payoff`).toContain('#### Payoff');
      // Every card of the arc (opening + escalated beats) is documented.
      for (const card of arc!.cards) {
        expect(doc, `${slug}.md missing arc card \`${card.id}\``).toContain(`\`${card.id}\``);
      }
      // The declarative payoff profile is reproduced verbatim, so the page can
      // never describe a payoff the engine does not grant.
      const profile = storylinePayoffProfile(id);
      expect(doc, `${slug}.md perk drift`).toContain(describeRunPayoffShape(profile.perk));
      expect(doc, `${slug}.md scar drift`).toContain(describeRunPayoffShape(profile.debuff));
    }
  });

  it('reproduces the beat intervention costs from the CSV (row-for-row)', () => {
    // The tax warning beat's priced Accept branch costs 120 coins; the crisis
    // beat's Reject branch costs 250 coins (src/card-data.csv).
    const taxDoc = read(path.join(STORYLINES_DIR, 'tax.md'));
    expect(taxDoc).toContain('pay 120 coins');
    expect(taxDoc).toContain('pay 250 coins');
    // The state-conditional branch is documented as a reputation threshold.
    expect(taxDoc).toContain('reputation ≥ 120');
  });
});
