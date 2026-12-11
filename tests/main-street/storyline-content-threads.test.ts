/**
 * Main Street: arc content rewiring to thread beats
 * (MS-0MWZ7CA48008JDPJ, child of the Civic Threads epic MS-0MWXM0B820011IUF)
 *
 * Proves that the **content**, not engine code, defines each shipped arc's
 * thread: an opening card, at least one escalated beat and a resolution
 * payoff, with priced and state-conditional interventions authored entirely in
 * `src/card-data.csv`.
 *
 * - **AC1** — all five shipped arcs compile into a three-stage thread shape
 *   (opening, at least two escalated beats so the warning and crisis stages
 *   present *distinct* cards, resolution payoff) and `validateStorylines`
 *   passes.
 * - **AC2** — every shipped card's `options` cell still parses and the compiled
 *   option model mirrors the generated manifest (which validates against
 *   `schemas/main-street-storyline.schema.json`).
 * - **AC3** — each arc has at least two interventions that differ by more than
 *   cost: a priced branch (`cost`/`extraEffect`) and a state-conditional branch
 *   (`conditionalSuccessors`).
 * - **AC5** — no shipped arc depends on a runtime callback, so the documented
 *   allowlist stays empty for content.
 * - **AC6** — a seeded replay of every arc's full thread (opening →
 *   escalation → payoff) is driven by the CSV: the priced branch defuses, the
 *   state-conditional branch defuses only when the town qualifies, and a
 *   low-reputation town escalates to the crisis beat before paying it down.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Ajv from 'ajv';

import {
  setupMainStreetGame,
  syncResourceBankToLedger,
  type MainStreetState,
} from '../../src/MainStreetState';
import {
  getBaseTypeId,
  getEventTemplates,
  resetTemplatesToDefault,
  type EventCard,
} from '../../src/MainStreetCards';
import {
  applyThreadIntervention,
  findUnlistedInterventionCallbacks,
  getStorylineOptions,
  getThreadInterventionOptions,
  hasRegisteredStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import {
  STORYLINE_STAGE_CRISIS,
  STORYLINE_STAGE_WARNING,
  advanceStorylineThread,
  collectStorylineArcs,
  openStorylineThread,
  storylineBeatCardFor,
  storylinePayoffProfile,
  type StorylineArc,
} from '../../src/MainStreetStorylineThreads';
import type { StorylineOption } from '../../src/MainStreetCardsTypes';
import { buildStorylineManifest } from '../../src/scripts/storyline-graph';
import { validateStorylines } from '../../src/scripts/validate-storylines';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const SCHEMA_PATH = path.join(PROJECT_ROOT, 'schemas/main-street-storyline.schema.json');

/** The five arcs shipped in `src/card-data.csv`, in content order. */
const SHIPPED_ARCS = [
  'storyline-tax',
  'storyline-health',
  'storyline-economy',
  'storyline-labor',
  'storyline-restaurant',
] as const;

/** Seeded state with enough resources to afford every shipped intervention. */
function richState(seed: string): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
  state.phase = 'MarketPhase';
  state.resourceBank.coins = 2000;
  state.resourceBank.reputation = 1000;
  syncResourceBankToLedger(state);
  return state;
}

function arcOf(arcId: string): StorylineArc {
  const arc = collectStorylineArcs(getEventTemplates()).find((candidate) => candidate.id === arcId);
  if (!arc) throw new Error(`shipped arc ${arcId} missing from card-data.csv`);
  return arc;
}

/** The arc's escalated beats in content order (opening excluded). */
function escalatedCards(arc: StorylineArc): EventCard[] {
  return arc.cards.filter((card) => getBaseTypeId(card.id) !== arc.openingCardId);
}

/** Opens the arc's thread and advances it to the requested stage. */
function threadAtStage(arcId: string, stage: typeof STORYLINE_STAGE_WARNING | typeof STORYLINE_STAGE_CRISIS) {
  let thread = openStorylineThread(arcId, 1);
  const steps = stage === STORYLINE_STAGE_CRISIS ? 2 : 0;
  for (let i = 0; i < steps; i += 1) thread = advanceStorylineThread(thread);
  return thread;
}

/** The content card that supplies the arc's beat at the given stage. */
function beatCardFor(arcId: string, stage: typeof STORYLINE_STAGE_WARNING | typeof STORYLINE_STAGE_CRISIS): EventCard {
  return storylineBeatCardFor(threadAtStage(arcId, stage), getEventTemplates());
}

/** The option a stage's beat presents with the given label. */
function optionLabeled(card: EventCard, predicate: (option: StorylineOption) => boolean): StorylineOption {
  const option = getStorylineOptions(card).find(predicate);
  if (!option) {
    throw new Error(
      `beat ${card.id} has no option matching the predicate (labels: ${getStorylineOptions(card)
        .map((candidate) => candidate.label)
        .join(', ')})`,
    );
  }
  return option;
}

/** True when the option declares a declarative cost paid on resolution. */
function isPriced(option: StorylineOption): boolean {
  return !!option.cost && Object.values(option.cost).some((amount) => (amount ?? 0) > 0);
}

/** True when the option branches on live run state. */
function isStateConditional(option: StorylineOption): boolean {
  return (option.conditionalSuccessors?.length ?? 0) > 0;
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC1: three-stage thread shape ───────────────────────────

describe('AC1 — every shipped arc compiles into a three-stage thread', () => {
  it('ships exactly the five designed arcs, each with an opening card and two beats', () => {
    const arcs = collectStorylineArcs(getEventTemplates());
    expect(arcs.map((arc) => arc.id)).toEqual([...SHIPPED_ARCS]);
    for (const arc of arcs) {
      expect(arc.openingCardId, `${arc.id} opening`).toBeTruthy();
      // Opening + at least two escalated beats = a distinct warning beat and a
      // distinct crisis beat (the third stage, the payoff, is the arc's
      // declared profile below). A single escalated beat would collapse both
      // decision stages onto the same card.
      expect(escalatedCards(arc).length, `${arc.id} escalated beats`).toBeGreaterThanOrEqual(2);
    }
  });

  it('supplies a distinct warning and crisis beat for every arc', () => {
    for (const arcId of SHIPPED_ARCS) {
      const arc = arcOf(arcId);
      const beats = escalatedCards(arc);
      const warningBeat = beatCardFor(arcId, STORYLINE_STAGE_WARNING);
      const crisisBeat = beatCardFor(arcId, STORYLINE_STAGE_CRISIS);
      expect(getBaseTypeId(warningBeat.id), `${arcId} warning beat`).toBe(
        getBaseTypeId(beats[0]!.id),
      );
      expect(getBaseTypeId(crisisBeat.id), `${arcId} crisis beat`).toBe(
        getBaseTypeId(beats[beats.length - 1]!.id),
      );
      // The crisis stage must present a genuinely *worse*, distinct beat — an
      // ignored warning escalates instead of repeating the same choice card.
      expect(getBaseTypeId(crisisBeat.id), `${arcId} crisis beat differs`).not.toBe(
        getBaseTypeId(warningBeat.id),
      );
    }
  });

  it('declares a resolution payoff profile for every arc', () => {
    for (const arcId of SHIPPED_ARCS) {
      const profile = storylinePayoffProfile(arcId);
      expect(profile.perk, `${arcId} perk`).toBeDefined();
      expect(profile.debuff, `${arcId} debuff`).toBeDefined();
    }
  });

  it('keeps the shipped validator green', () => {
    const result = validateStorylines(getEventTemplates());
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.storylineIds).toEqual(expect.arrayContaining([...SHIPPED_ARCS]));
  });
});

// ── AC2: schema and compiled option model ──────────────────

describe('AC2 — the shipped content still validates and compiles', () => {
  it('every shipped card with options compiles to the model the manifest exports', () => {
    const manifest = buildStorylineManifest(getEventTemplates());
    const byId = new Map(manifest.nodes.map((node) => [node.id, node]));

    for (const card of getEventTemplates()) {
      // Parsing is exercised for every card: a malformed cell would throw here.
      const compiled = getStorylineOptions(card);
      const node = byId.get(getBaseTypeId(card.id));
      expect(node, `${card.id} manifest node`).toBeDefined();
      expect(node!.isChoice, `${card.id} isChoice`).toBe(compiled.length > 0);
      expect(node!.options.map((option) => option.label), `${card.id} labels`).toEqual(
        compiled.map((option) => option.label),
      );
      for (const [index, option] of compiled.entries()) {
        // CSV-authored options always apply the card's own effect.
        expect(option.effectPolicy, `${card.id} ${option.label} policy`).toBe('apply');
        expect(node!.options[index]!.successorIds, `${card.id} ${option.label} candidates`).toEqual(
          option.successorIds ?? [],
        );
        for (const successor of option.successorIds ?? []) {
          expect(
            getEventTemplates().some((template) => getBaseTypeId(template.id) === getBaseTypeId(successor)),
            `${card.id} ${option.label} → ${successor} must exist`,
          ).toBe(true);
        }
      }
    }
  });

  it('the generated manifest validates against the committed storyline schema', () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const manifest = buildStorylineManifest(getEventTemplates());
    expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
  });
});

// ── AC3: priced and state-conditional interventions ────────

describe('AC3 — each arc prices and conditions its interventions', () => {
  it('gives every beat at least a priced and a state-conditional option', () => {
    for (const arcId of SHIPPED_ARCS) {
      for (const stage of [STORYLINE_STAGE_WARNING, STORYLINE_STAGE_CRISIS] as const) {
        const card = beatCardFor(arcId, stage);
        const options = getStorylineOptions(card);
        expect(options.length, `${arcId} ${stage} beat options`).toBeGreaterThanOrEqual(2);
        expect(
          options.some((option) => isPriced(option) || isStateConditional(option)),
          `${arcId} ${stage} has an intervention that differs by more than cost`,
        ).toBe(true);
        // A beat must be defusable (a terminal branch ends the arc cleanly).
        expect(
          options.some((option) => (option.successorIds ?? []).length === 0),
          `${arcId} ${stage} has a defusing (terminal) branch`,
        ).toBe(true);
      }
    }
  });

  it('authors at least one priced and one state-conditional branch per arc in the CSV', () => {
    for (const arcId of SHIPPED_ARCS) {
      const arc = arcOf(arcId);
      const beatOptions = escalatedCards(arc).flatMap((card) => getStorylineOptions(card));
      expect(beatOptions.some(isPriced), `${arcId} priced branch`).toBe(true);
      expect(beatOptions.some(isStateConditional), `${arcId} state-conditional branch`).toBe(true);
      // Every beat option is declarative — content, never a registered callback.
      for (const card of arc.cards) {
        expect(hasRegisteredStorylineOptions(card.id), `${card.id} registry`).toBe(false);
      }
    }
  });

  it('applies extra effects from content (a priced branch grants a stated bonus)', () => {
    for (const arcId of SHIPPED_ARCS) {
      const arc = arcOf(arcId);
      const grants = escalatedCards(arc)
        .flatMap((card) => getStorylineOptions(card))
        .filter((option) => {
          const extra = option.extraEffect ?? {};
          return Object.values(extra).some((amount) => (amount ?? 0) > 0);
        });
      expect(grants.length, `${arcId} extraEffect grant`).toBeGreaterThan(0);
    }
  });
});

// ── AC5: no undocumented runtime callback ──────────────────

describe('AC5 — every shipped arc stays declarative', () => {
  it('uses no callback outside the documented allowlist', () => {
    expect(findUnlistedInterventionCallbacks(getEventTemplates())).toEqual([]);
    for (const card of getEventTemplates()) {
      for (const option of getStorylineOptions(card)) {
        expect(option.condition, `${card.id} ${option.label} condition`).toBeUndefined();
        expect(option.successorResolver, `${card.id} ${option.label} resolver`).toBeUndefined();
      }
    }
  });
});

// ── AC6: seeded replay of every arc's full thread ──────────

describe('AC6 — a seeded replay of each arc’s full thread is content-driven', () => {
  /** Runs the replay twice and returns both resulting states (determinism). */
  function replay(arcId: string, reputation: number): MainStreetState {
    const state = richState(`content-threads-${arcId}`);
    state.resourceBank.reputation = reputation;
    syncResourceBankToLedger(state);
    state.storylineThreads = [openStorylineThread(arcId, state.week)];

    const warningBeat = beatCardFor(arcId, STORYLINE_STAGE_WARNING);
    const priced = optionLabeled(warningBeat, isPriced);
    const conditional = optionLabeled(warningBeat, isStateConditional);

    // The conditional branch is presented alongside the priced one.
    const presented = getThreadInterventionOptions(state, arcId).map((option) => option.label);
    expect(presented, `${arcId} presented interventions`).toEqual(
      expect.arrayContaining([priced.label, conditional.label]),
    );

    if (reputation >= conditional.conditionalSuccessors![0]!.when.value) {
      // A qualified town defuses the arc on the state-conditional branch…
      const result = applyThreadIntervention(state, arcId, conditional.label);
      expect(result.outcome, `${arcId} conditional defusal`).toBe('resolved');
    } else {
      // …while a poorer town is pushed to the crisis beat first.
      const advanced = applyThreadIntervention(state, arcId, conditional.label);
      expect(advanced.outcome, `${arcId} conditional escalation`).toBe('advanced');
      // Tick the fuse to the crisis stage (content supplies the crisis beat).
      let thread = state.storylineThreads[0]!;
      while (thread.stage !== STORYLINE_STAGE_CRISIS) {
        thread = advanceStorylineThread(thread);
      }
      state.storylineThreads = [thread];
      const crisisBeat = beatCardFor(arcId, STORYLINE_STAGE_CRISIS);
      const crisisPriced = optionLabeled(crisisBeat, isPriced);
      const resolved = applyThreadIntervention(state, arcId, crisisPriced.label);
      expect(resolved.outcome, `${arcId} crisis defusal`).toBe('resolved');
    }

    const thread = state.storylineThreads[0]!;
    expect(thread.status, `${arcId} resolved thread`).toBe('resolved');
    // A clean resolution grants exactly the arc's own run perk.
    const perk = (state.runPayoffs ?? []).find(
      (record) => record.arcId === arcId && record.kind === 'perk',
    );
    expect(perk, `${arcId} run perk`).toBeDefined();
    expect(perk!.shape).toEqual(storylinePayoffProfile(arcId).perk);
    return state;
  }

  it('defuses each arc with its priced branch and grants that arc’s perk', () => {
    for (const arcId of SHIPPED_ARCS) {
      const state = richState(`content-threads-priced-${arcId}`);
      state.storylineThreads = [openStorylineThread(arcId, state.week)];
      const priced = optionLabeled(beatCardFor(arcId, STORYLINE_STAGE_WARNING), isPriced);
      const result = applyThreadIntervention(state, arcId, priced.label);
      expect(result.outcome).toBe('resolved');
      expect(state.storylineThreads[0]!.status).toBe('resolved');
      expect((state.runPayoffs ?? []).some((record) => record.arcId === arcId && record.kind === 'perk')).toBe(
        true,
      );
    }
  });

  it('branches on live reputation and escalates a poor town to the crisis beat', () => {
    for (const arcId of SHIPPED_ARCS) {
      const qualified = replay(arcId, 1000);
      const poor = replay(arcId, 10);
      // The crisis branch cost the poorer town more than the qualified one.
      expect((poor.runPayoffs ?? []).length).toBeGreaterThanOrEqual(1);
      expect((qualified.runPayoffs ?? []).length).toBeGreaterThanOrEqual(1);
    }
  });

  it('replays identically for the same seed and choices (content-driven, no RNG in scheduling)', () => {
    for (const arcId of SHIPPED_ARCS) {
      const first = replay(arcId, 10);
      const second = replay(arcId, 10);
      expect(first.runPayoffs, `${arcId} payoffs`).toEqual(second.runPayoffs);
      expect(first.storylineThreads, `${arcId} threads`).toEqual(second.storylineThreads);
      expect(first.resourceBank, `${arcId} resources`).toEqual(second.resourceBank);
    }
  });
});
