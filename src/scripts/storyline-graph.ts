/**
 * Storyline graph / manifest export
 *
 * Generates a deterministic, machine-readable picture of the shipped storyline
 * graph from the typed CSV model (MS-0MUMP94S7008KTI0):
 *
 *  - `--format mermaid` → a Mermaid flowchart (committed as
 *    `docs/dev/assets/storyline-graph.mmd`).
 *  - `--format json`    → a storyline manifest (committed as
 *    `docs/dev/assets/storyline-manifest.json`) that validates against
 *    `schemas/main-street-storyline.schema.json`.
 *
 * Determinism: all ordering is derived from sorted card ids and there is no
 * RNG, timestamp or wall-clock input — regenerating from the same CSV always
 * produces byte-identical output (AC1, AC5).
 *
 * Cycles are a first-class shape (approved decision 2026-09-29): cycle edges
 * are marked in both formats (AC4).
 *
 * @module
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

import type { DurationEventCard, EventCard, StorylineOption } from '../MainStreetCardsTypes';
import { getBaseTypeId, getEventTemplates } from '../MainStreetCards';
import { CARD_TIER_MAP } from '../MainStreetCardsTemplates';
import { getStorylineOptions, registerStorylineOptions } from '../MainStreetStoryline';
import type { StorylineResourcesDelta } from '@story-line';
import { parseStorylineOptionsEncoding } from '@story-line';
import {
  STORYLINE_FUSE_LENGTH,
  collectStorylineArcs,
  describeRunPayoffShape,
  storylinePayoffProfile,
} from '../MainStreetStorylineThreads';
import { findCycles } from './validate-storylines';

// ── Manifest types ──────────────────────────────────────────

export interface StorylineGraphNode {
  /** Base card id (no instance serial). */
  readonly id: string;
  /** Display name. */
  readonly name: string;
  /** Storyline id, or null when the card is not part of a storyline. */
  readonly storylineId: string | null;
  /** Storyline title, or null. */
  readonly storylineTitle: string | null;
  /**
   * True when the card presents a choice. **Derived**: true exactly when the
   * compiled option list (CSV `options` or a registered option list) is
   * non-empty. The field matches the core manifest contract (`isChoice`), which
   * renamed the retired core boolean.
   */
  readonly isChoice: boolean;
  /** Number of options (0 for plain incidents). */
  readonly optionCount: number;
  /** Ordered labelled option list (arbitrary multi-outcome model); empty for plain incidents. */
  readonly options: readonly StorylineGraphOption[];
  /** Net coin effect (informational). */
  readonly coinDelta: number;
  /** Net reputation effect (informational). */
  readonly reputationDelta: number;
  /** When the event resolves: `Incident` (auto-drawn) or `Investment`. */
  readonly trigger: string;
  /** Human-readable effect text shown to the player. */
  readonly effect: string;
  /** Effect scope (`All`, `SpecificSynergy`, `RandomBusiness`). */
  readonly target: string;
  /** Synergy targeted when `target` is `SpecificSynergy`, else null. */
  readonly targetSynergy: string | null;
  /** Card cost (informational). */
  readonly cost: number;
  /** Severity/availability tier, or null when unknown. */
  readonly tier: number | null;
  /** Signed fraction of banked coins (e.g. `-0.45`), or null when absent. */
  readonly coinPercentDelta: number | null;
  /** Duration in turns for duration-based events, or null. */
  readonly duration: number | null;
  /** Duration discriminator (e.g. `income-multiplier`), or null. */
  readonly effectType: string | null;
  /** Duration scalar (e.g. `0.8` for 80% income), or null. */
  readonly multiplier: number | null;
}

/**
 * One declarative threshold condition on a resource, as exported in the
 * manifest. Pure data (field / operator / value) so it round-trips through
 * JSON without executable callbacks.
 */
export interface StorylineGraphCondition {
  /** Declared resource the condition tests. */
  readonly field: string;
  /** Comparison applied between the current resource and `value`. */
  readonly op: '>=' | '<=' | '>' | '<' | '==';
  /** Numeric threshold the current resource is compared against. */
  readonly value: number;
}

/**
 * One ordered declarative successor rule, as exported in the manifest.
 * `successorId: null` ends the chain when the rule matches.
 */
export interface StorylineGraphConditionalSuccessor {
  /** Condition evaluated against the current resources at resolution time. */
  readonly when: StorylineGraphCondition;
  /** Successor card id pushed when the rule matches; `null` ends the chain. */
  readonly successorId: string | null;
}

export interface StorylineGraphOption {
  /** Option label, e.g. "Negotiate". */
  readonly label: string;
  /**
   * Ordered candidate successor base card ids (the option's candidate set).
   * Empty = terminal option — the chain ends after it is chosen. The engine
   * draws one candidate uniformly at random at resolution time.
   */
  readonly successorIds: readonly string[];
  /** Whether the event's own effect applies. */
  readonly effectPolicy: 'apply' | 'skip';
  /**
   * Declared affordability cost, keyed by resource (keys sorted for
   * determinism), or `null` when the option declares none.
   */
  readonly cost: Readonly<Record<string, number>> | null;
  /**
   * Declared resource gain applied on resolution, keyed by resource (keys
   * sorted for determinism), or `null` when the option declares none.
   */
  readonly extraEffect: Readonly<Record<string, number>> | null;
  /**
   * Ordered declarative successor rules (first match wins at resolution time;
   * they consume no RNG draw). Empty when the option declares none.
   */
  readonly conditionalSuccessors: readonly StorylineGraphConditionalSuccessor[];
}

export interface StorylineGraphEdge {
  /** Source base card id. */
  readonly from: string;
  /** Source option label. */
  readonly label: string;
  /** Target base card id, or null when the chain ends. */
  readonly to: string | null;
  /**
   * True when this edge is one of several random-branch candidates of the
   * same option (the option's candidate set has more than one entry) — all
   * such edges share `from` + `label` and differ in `candidateIndex`.
   */
  readonly random: boolean;
  /** 0-based index of this candidate within its option's candidate set. */
  readonly candidateIndex: number;
  /** True when this edge participates in a cycle. */
  readonly cycle: boolean;
  /** Whether the source event's own effect applies when this option is chosen. */
  readonly effectPolicy: 'apply' | 'skip';
}

export interface StorylineManifest {
  /** Manifest schema version. */
  readonly version: number;
  /** Generator provenance (deterministic — no timestamp). */
  readonly source: string;
  /** Sorted list of storyline ids present. */
  readonly storylineIds: readonly string[];
  /** Sorted graph nodes. */
  readonly nodes: readonly StorylineGraphNode[];
  /** Sorted graph edges. */
  readonly edges: readonly StorylineGraphEdge[];
  /** Detected cycles (first-class); each entry is a cycle path of base ids. */
  readonly cycles: readonly (readonly string[])[];
}

// ── Build ───────────────────────────────────────────────────

/** Compares two strings for deterministic (codepoint) ordering. */
function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reads the duration-based fields from a (possibly) `DurationEventCard`. */
function eventDurationFields(card: EventCard): {
  duration: number | null;
  effectType: string | null;
  multiplier: number | null;
} {
  const duration = card as DurationEventCard;
  return {
    duration: typeof duration.duration === 'number' ? duration.duration : null,
    effectType: typeof duration.effectType === 'string' ? duration.effectType : null,
    multiplier: typeof duration.multiplier === 'number' ? duration.multiplier : null,
  };
}

/** Reads a card's numeric tier from the CSV tier map, or null when unknown. */
function cardTier(baseId: string): number | null {
  const raw = CARD_TIER_MAP.get(baseId);
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * Normalises a sparse declarative resource delta into a key-sorted record.
 *
 * Keys are sorted so the manifest is deterministic regardless of the order the
 * CSV cell happened to name them, and a delta with no entries becomes `null`
 * (an authored-but-empty attribute is the same as none).
 */
function manifestResourceDelta(
  delta: StorylineResourcesDelta | undefined,
): Record<string, number> | null {
  if (!delta) return null;
  const keys = Object.keys(delta)
    .filter((key) => delta[key] !== undefined)
    .sort(byString);
  if (keys.length === 0) return null;
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = delta[key] as number;
  return out;
}

/** Copies an option's ordered conditional-successor rules into manifest form. */
function manifestConditionalRules(
  option: StorylineOption,
): StorylineGraphConditionalSuccessor[] {
  return (option.conditionalSuccessors ?? []).map((rule) => ({
    when: { field: rule.when.field, op: rule.when.op, value: rule.when.value },
    successorId: rule.successorId,
  }));
}

/**
 * Builds the storyline manifest from a list of event cards.
 *
 * @param cards Event templates (shipped CSV or a fixture).
 * @param opts  Optional token registry for storylines declared outside the CSV.
 * @returns A deterministic manifest.
 */
export function buildStorylineManifest(
  cards: readonly EventCard[],
  opts: { getOptions?: (card: EventCard) => StorylineOption[] } = {},
): StorylineManifest {
  const optionGetter = opts.getOptions ?? ((c: EventCard) => getStorylineOptions(c));

  // De-duplicate by base id, keeping the first occurrence; sort for stability.
  const byBase = new Map<string, EventCard>();
  for (const card of cards) {
    const base = getBaseTypeId(card.id);
    if (!byBase.has(base)) byBase.set(base, card);
  }
  const bases = [...byBase.keys()].sort(byString);

  const storylineIds = new Set<string>();
  const nodes: StorylineGraphNode[] = [];
  const edges: StorylineGraphEdge[] = [];

  /** Candidate successor base ids for an option (set > legacy single). */
  const candidateTargets = (option: StorylineOption): string[] => {
    if (option.successorIds != null && option.successorIds.length > 0) {
      return option.successorIds.map((id) => getBaseTypeId(id));
    }
    if (option.successorId) return [getBaseTypeId(option.successorId)];
    return [];
  };

  for (const base of bases) {
    const card = byBase.get(base)!;
    if (card.storylineId) storylineIds.add(card.storylineId);
    const options = optionGetter(card);
    const isChoice = options.length > 0;

    nodes.push({
      id: base,
      name: card.name,
      storylineId: card.storylineId ?? null,
      storylineTitle: card.storylineTitle ?? null,
      isChoice,
      optionCount: options.length,
      options: options.map((option) => ({
        label: option.label,
        successorIds: candidateTargets(option),
        effectPolicy: option.effectPolicy,
        cost: manifestResourceDelta(option.cost),
        extraEffect: manifestResourceDelta(option.extraEffect),
        conditionalSuccessors: manifestConditionalRules(option),
      })),
      coinDelta: card.coinDelta,
      reputationDelta: card.reputationDelta,
      trigger: card.trigger,
      effect: card.effect,
      target: card.target,
      targetSynergy: card.targetSynergy ?? null,
      cost: card.cost,
      tier: cardTier(base),
      coinPercentDelta: card.coinPercentDelta ?? null,
      ...eventDurationFields(card),
    });

    for (const option of options) {
      const targets = candidateTargets(option);
      if (targets.length === 0) {
        // Terminal option (empty candidate set / no successor): a single
        // chain-end edge — never a dangling link.
        edges.push({
          from: base,
          label: option.label,
          to: null,
          random: false,
          candidateIndex: 0,
          cycle: false, // marked after cycle detection below
          effectPolicy: option.effectPolicy,
        });
        continue;
      }
      // One edge per candidate so random branches of the same option are
      // visible; `random` + `candidateIndex` distinguish the branches.
      targets.forEach((to, candidateIndex) => {
        edges.push({
          from: base,
          label: option.label,
          to,
          random: targets.length > 1,
          candidateIndex,
          cycle: false, // marked after cycle detection below
          effectPolicy: option.effectPolicy,
        });
      });
    }
  }

  // ── Cycle detection (over the choice graph) ──
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.to) continue;
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }
  const cycles = findCycles(adjacency)
    .map((cycle) => [...cycle].sort(byString))
    .sort((a, b) => byString(a.join('|'), b.join('|')));

  // A cycle edge is any edge whose endpoints both lie on the same cycle path.
  const cycleNodeSets = cycles.map((c) => new Set(c));
  const markedEdges = edges.map((edge) => {
    const to = edge.to;
    if (!to) return edge;
    const inCycle = cycleNodeSets.some((set) => set.has(edge.from) && set.has(to));
    return inCycle ? { ...edge, cycle: true } : edge;
  });

  // Deterministic edge ordering: from, then label, then candidate index
  // (declaration order within the option's candidate set), then target.
  markedEdges.sort((a, b) => {
    const from = byString(a.from, b.from);
    if (from !== 0) return from;
    const label = byString(a.label, b.label);
    if (label !== 0) return label;
    if (a.candidateIndex !== b.candidateIndex) return a.candidateIndex - b.candidateIndex;
    return byString(a.to ?? '', b.to ?? '');
  });

  return {
    version: 1,
    source: 'Generated from src/card-data.csv via the typed storyline model (deterministic).',
    storylineIds: [...storylineIds].sort(byString),
    nodes,
    edges: markedEdges,
    cycles,
  };
}

/** Serialises a manifest to stable, pretty-printed JSON (trailing newline). */
export function serializeManifest(manifest: StorylineManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// ── Mermaid rendering ───────────────────────────────────────

/** Escapes a Mermaid node label (quotes + angle brackets). */
function mermaidId(base: string): string {
  // Mermaid ids must be simple; replace characters that break the grammar.
  return base.replace(/[^A-Za-z0-9_]/g, '_');
}

/** Formats a key-sorted resource delta as readable prose (`+5 reputation, 120 coins`). */
function describeDeltaValue(delta: Readonly<Record<string, number>>): string {
  return Object.entries(delta)
    .map(([key, value]) => `${value >= 0 ? '+' : ''}${value} ${key}`)
    .join(', ');
}

/** Formats one declarative condition as prose (`reputation ≥ 120`). */
function describeManifestCondition(when: StorylineGraphCondition): string {
  const op =
    when.op === '>=' ? '≥' : when.op === '<=' ? '≤' : when.op === '==' ? '=' : when.op;
  return `${when.field} ${op} ${when.value}`;
}

/**
 * Describes an option's declared cost, extra effect and conditional branches
 * as one concise annotation (`pay 120 coins · gain +5 reputation · when
 * reputation ≥ 120 → chain ends`), or `''` when it declares none.
 *
 * @param option   The option from a manifest node.
 * @param nameById Display names for conditional-branch targets.
 * @returns The annotation, or `''`.
 */
export function describeOptionBranch(
  option: StorylineGraphOption,
  nameById: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [];
  if (option.cost) {
    parts.push(`pay ${describeDeltaValue(option.cost).replace(/\+/g, '')}`);
  }
  if (option.extraEffect) {
    parts.push(`gain ${describeDeltaValue(option.extraEffect)}`);
  }
  for (const rule of option.conditionalSuccessors) {
    const target =
      rule.successorId === null
        ? 'chain ends'
        : (nameById.get(rule.successorId) ?? rule.successorId);
    parts.push(`when ${describeManifestCondition(rule.when)} → ${target}`);
  }
  return parts.join(' · ');
}

/**
 * Escapes the characters that break a Mermaid edge-label grammar.
 *
 * Only the generated annotation is escaped: the hand-authored option label is
 * carried verbatim (it never contains a comparison operator).
 */
function mermaidAnnotation(annotation: string): string {
  return annotation.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Renders the storyline graph as a Mermaid flowchart.
 *
 * Choice cards render as diamonds, plain incidents as rounded rectangles.
 * Edges are labelled with the option label; cycle edges use a thickened
 * (\`==>\`) arrow so intentional cycles are visible at a glance (AC4).
 * Deterministic: node and edge order follow the manifest's sorted order.
 */
export function renderMermaid(manifest: StorylineManifest): string {
  const lines: string[] = [];
  lines.push('%%{ init: { "flowchart": { "curve": "basis" } } }%%');
  lines.push('flowchart TD');

  // Nodes — each box shows the name/id plus a brief description and the
  // mechanical game-state impact, so a diagram is readable on its own.
  for (const node of manifest.nodes) {
    const id = mermaidId(node.id);
    const label = nodeLabel(node);
    if (node.isChoice) {
      lines.push(`  ${id}{"${label}"}`);
    } else {
      lines.push(`  ${id}("${label}")`);
    }
  }
  lines.push('');

  // Edges
  const nameById = new Map(manifest.nodes.map((node) => [node.id, node.name]));
  const optionByNodeAndLabel = new Map<string, StorylineGraphOption>();
  for (const node of manifest.nodes) {
    for (const option of node.options) {
      optionByNodeAndLabel.set(`${node.id}\u0000${option.label}`, option);
    }
  }
  for (const edge of manifest.edges) {
    // Random-branch edges (multiple candidates of the same option) render as
    // dotted arrows so the viewer sees they are draw-time random choices;
    // deterministic (single-candidate) edges stay solid. Cycle edges keep the
    // thickened arrow and take precedence for visibility.
    const arrow = edge.cycle ? '==>' : edge.random ? '-.->' : '-->';
    const from = mermaidId(edge.from);
    // Surface the option's declarative cost / extra effect / conditional
    // branch next to its label so priced and state-gated paths are visible
    // in the diagram, not only in the CSV cell.
    const option = optionByNodeAndLabel.get(`${edge.from}\u0000${edge.label}`);
    const annotation = option ? describeOptionBranch(option, nameById) : '';
    const label = annotation
      ? `${edge.label} · ${mermaidAnnotation(annotation)}`
      : edge.label;
    if (edge.to) {
      const to = mermaidId(edge.to);
      lines.push(`  ${from} ${arrow}|${label}| ${to}`);
    } else {
      // Terminal option — render an explicit end node so the shape is visible.
      const endId = `${from}_${edge.label.replace(/[^A-Za-z0-9_]/g, '_')}_end`;
      lines.push(`  ${endId}(["end"])`);
      lines.push(`  ${from} ${arrow}|${label}| ${endId}`);
    }
  }

  // Cycle legend (informational)
  if (manifest.cycles.length > 0) {
    lines.push('');
    lines.push('  %% Intentional cycle(s):');
    for (const cycle of manifest.cycles) {
      lines.push(`  %% ${cycle.join(' -> ')} -> ${cycle[0]}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

// ── Per-storyline views (MS-0MUNB54KU005084C reopened) ───────

/**
 * Restricts a manifest to a single storyline's cards (its parent incident and
 * the chain it links to). Used to render one readable diagram per storyline
 * (one parent box per page) instead of the unreadable combined graph.
 *
 * @param manifest    The full storyline manifest.
 * @param storylineId The storyline id to keep (e.g. `storyline-tax`).
 * @returns A manifest containing only that storyline's nodes, edges and cycles.
 */
export function filterManifestByStoryline(
  manifest: StorylineManifest,
  storylineId: string,
): StorylineManifest {
  const nodeIds = new Set(
    manifest.nodes.filter((node) => node.storylineId === storylineId).map((node) => node.id),
  );
  const nodes = manifest.nodes.filter((node) => nodeIds.has(node.id));
  const edges = manifest.edges.filter(
    (edge) => nodeIds.has(edge.from) && (edge.to === null || nodeIds.has(edge.to)),
  );
  const cycles = manifest.cycles.filter((cycle) => cycle.every((id) => nodeIds.has(id)));
  return { ...manifest, storylineIds: [storylineId], nodes, edges, cycles };
}

/** A standalone incident (not part of any storyline chain). */
export interface StandaloneIncident {
  readonly id: string;
  readonly name: string;
}

/**
 * Returns the incidents that belong to no storyline chain (no storyline id and
 * no graph edges). These are listed as a compact index rather than drawn as
 * boxes — the box layout is what made the combined graph unreadable.
 *
 * @param manifest The full storyline manifest.
 * @returns The standalone incidents, in manifest (sorted) order.
 */
export function buildStandaloneIncidentIndex(
  manifest: StorylineManifest,
): StandaloneIncident[] {
  const linked = new Set<string>();
  for (const edge of manifest.edges) {
    linked.add(edge.from);
    if (edge.to) linked.add(edge.to);
  }
  return manifest.nodes
    .filter((node) => !node.storylineId && !linked.has(node.id))
    .map((node) => ({ id: node.id, name: node.name }));
}

/**
 * Renders the standalone-incident index as a committed Markdown document.
 *
 * @param incidents The standalone incidents (from `buildStandaloneIncidentIndex`).
 * @returns A deterministic Markdown document (trailing newline).
 */
export function renderIncidentIndexMarkdown(
  incidents: readonly StandaloneIncident[],
): string {
  const lines = [
    '# Main Street: standalone incidents',
    '',
    '> Generated from `src/card-data.csv` by `npm run storylines:graph:svg`. These',
    '> incidents are not part of any storyline chain, so they are listed here as a',
    '> compact index rather than drawn as boxes in the storyline diagrams.',
    '',
    '| Incident | Card id |',
    '|----------|---------|',
  ];
  for (const incident of incidents) {
    lines.push(`| ${incident.name.replace(/\|/g, '\\|')} | \`${incident.id}\` |`);
  }
  return `${lines.join('\n')}\n`;
}

// ── Per-event detail tables (MS-0MUNB54KU005084C reopened) ──

/** Formats a signed number with a typographic minus sign. */
function signed(value: number): string {
  return value >= 0 ? `+${value}` : `−${Math.abs(value)}`;
}

/** Escapes a value for use in a Markdown table cell. */
function tableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Formats an event's mechanical game-state impact as a compact string for a
 * diagram box (e.g. `−300 coins · −100 rep`).
 *
 * @param node The event node from the manifest.
 * @returns A compact impact string, or an empty string when there is none.
 */
export function describeEventImpactCompact(node: StorylineGraphNode): string {
  const parts: string[] = [];
  if (node.coinPercentDelta !== null) {
    const pct = Math.round(Math.abs(node.coinPercentDelta) * 100);
    parts.push(`${node.coinPercentDelta < 0 ? '−' : '+'}${pct}% coins`);
  } else if (node.coinDelta !== 0) {
    parts.push(`${signed(node.coinDelta)} coins`);
  }
  if (node.reputationDelta !== 0) {
    parts.push(`${signed(node.reputationDelta)} rep`);
  }
  if (node.duration !== null && node.multiplier !== null) {
    parts.push(`×${node.multiplier} income · ${node.duration} turns`);
  }
  if (node.targetSynergy) {
    parts.push(`target: ${node.targetSynergy}`);
  }
  return parts.join(' · ');
}

/**
 * Returns a brief (first-sentence, length-capped) form of an event's effect
 * text for display inside a diagram box.
 *
 * @param effect The card's `effect` text.
 * @param max    Maximum length before truncation.
 * @returns The brief description, or an empty string when there is none.
 */
export function briefEventDescription(effect: string, max = 64): string {
  const trimmed = effect.trim();
  if (!trimmed) return '';
  const stop = trimmed.indexOf('. ');
  const first = stop >= 0 ? trimmed.slice(0, stop + 1) : trimmed;
  return first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Builds a multi-line Mermaid node label: name, id, brief description and the
 * compact game-state impact.
 *
 * @param node The event node.
 * @returns The `<br/>`-joined label.
 */
export function nodeLabel(node: StorylineGraphNode): string {
  const lines = [node.name, node.id];
  const brief = briefEventDescription(node.effect);
  if (brief) lines.push(brief);
  const impact = describeEventImpactCompact(node);
  if (impact) lines.push(impact);
  return lines.join('<br/>');
}

/**
 * Formats an event's mechanical game-state impact as a compact, readable
 * string (coin/reputation deltas and duration-based multipliers).
 *
 * @param node The event node from the manifest.
 * @returns A human-readable impact summary.
 */
export function describeEventImpact(node: StorylineGraphNode): string {
  const parts: string[] = [];

  if (node.coinPercentDelta !== null) {
    const pct = Math.round(Math.abs(node.coinPercentDelta) * 100);
    const sign = node.coinPercentDelta < 0 ? '−' : '+';
    const nominal = node.coinDelta !== 0 ? ` (nominal ${signed(node.coinDelta)} coins)` : '';
    parts.push(`${sign}${pct}% of banked coins${nominal}`);
  } else if (node.coinDelta !== 0) {
    parts.push(`${signed(node.coinDelta)} coins`);
  }

  if (node.reputationDelta !== 0) {
    parts.push(`${signed(node.reputationDelta)} reputation`);
  }

  if (node.duration !== null && node.multiplier !== null) {
    const scope = node.targetSynergy ? `${node.targetSynergy} businesses` : 'all businesses';
    const turns = node.duration === 1 ? 'turn' : 'turns';
    parts.push(`${scope} income ×${node.multiplier} for ${node.duration} ${turns}`);
  } else if (node.targetSynergy) {
    parts.push(`target: ${node.targetSynergy} businesses`);
  }

  return parts.length > 0 ? parts.join('; ') : 'No direct coin/reputation change';
}

/**
 * Describes how an event routes through its options (apply vs skip, the
 * successor, and any declarative cost / extra effect / conditional branch),
 * or that it resolves immediately when it has no choice.
 *
 * @param node     The event node.
 * @param edges    All manifest edges (filtered to this node's outgoing edges).
 * @param nameById Display names for successor ids.
 * @returns A readable routing summary.
 */
export function describeChoiceRouting(
  node: StorylineGraphNode,
  edges: readonly StorylineGraphEdge[],
  nameById: ReadonlyMap<string, string>,
): string {
  const outgoing = edges.filter((edge) => edge.from === node.id);
  if (outgoing.length === 0) return 'Resolves immediately (no choice)';
  return outgoing
    .map((edge) => {
      const action = edge.effectPolicy === 'apply' ? 'effect applies' : 'effect skipped';
      const target = edge.to ? (nameById.get(edge.to) ?? edge.to) : 'chain ends';
      const option = node.options.find((candidate) => candidate.label === edge.label);
      const annotation = option ? describeOptionBranch(option, nameById) : '';
      const detail = annotation ? ` (${annotation})` : '';
      return `${edge.label}${detail}: ${action} → ${target}`;
    })
    .join(' · ');
}

/**
 * Renders the per-event detail table for one storyline: one row per event with
 * its descriptive text, trigger/tier/cost, mechanical impact and choice routing.
 *
 * @param manifest    The full storyline manifest.
 * @param storylineId The storyline to render.
 * @returns A deterministic Markdown table (trailing newline).
 */
export function renderStorylineDetailsMarkdown(
  manifest: StorylineManifest,
  storylineId: string,
  cards: readonly EventCard[] = getEventTemplates(),
): string {
  const nameById = new Map(manifest.nodes.map((node) => [node.id, node.name]));
  const nodes = manifest.nodes.filter((node) => node.storylineId === storylineId);
  const lines = [
    '| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |',
    '|-------|-------------|-----------------------|-------------------|----------------|',
  ];
  for (const node of nodes) {
    const routing = describeChoiceRouting(node, manifest.edges, nameById);
    const meta = `${node.trigger} · tier ${node.tier ?? '—'} · cost ${node.cost}`;
    lines.push(
      `| ${tableCell(`${node.name} (\`${node.id}\`)`)} | ${tableCell(node.effect)} | ${tableCell(meta)} | ${tableCell(describeEventImpact(node))} | ${tableCell(routing)} |`,
    );
  }
  lines.push('');
  lines.push(renderStorylineThreadMarkdown(storylineId, cards, nameById));
  return `${lines.join('\n')}\n`;
}

// ── Per-storyline thread section (MS-0MWZ7CB2O004D8CC) ──────

/** Formats one declarative resource delta as readable prose (`120 coins, +5 reputation`). */
function describeDelta(delta: StorylineResourcesDelta | undefined): string {
  if (!delta) return '';
  return Object.entries(delta)
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .map(([key, value]) => `${value >= 0 ? '+' : ''}${value} ${key}`)
    .join(', ');
}

/** Formats a declarative condition as prose (`reputation ≥ 120`). */
function describeCondition(when: StorylineGraphCondition): string {
  return describeManifestCondition(when);
}

/**
 * Describes one option's outcome for the interventions table: its cost, extra
 * effect, conditional branch and fallback successor, all read from the parsed
 * CSV option (never invented).
 */
function describeInterventionOutcome(
  option: StorylineOption,
  nameById: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [];
  if (option.cost && Object.keys(option.cost).length > 0) {
    parts.push(`pay ${describeDelta(option.cost).replace(/\+/g, '')}`);
  }
  if (option.extraEffect && Object.keys(option.extraEffect).length > 0) {
    parts.push(`gain ${describeDelta(option.extraEffect)}`);
  }
  const fallback =
    option.successorIds && option.successorIds.length > 0
      ? option.successorIds.length === 1
        ? `opens ${nameById.get(option.successorIds[0]!) ?? option.successorIds[0]} (\`${option.successorIds[0]}\`)`
        : `randomly opens ${option.successorIds
            .map((id) => `${nameById.get(id) ?? id} (\`${id}\`)`)
            .join(' or ')}`
      : option.successorId
        ? `opens ${nameById.get(option.successorId) ?? option.successorId} (\`${option.successorId}\`)`
        : 'ends the arc';
  for (const rule of option.conditionalSuccessors ?? []) {
    const outcome =
      rule.successorId === null
        ? 'defuses the thread'
        : `opens ${nameById.get(rule.successorId) ?? rule.successorId} (\`${rule.successorId}\`)`;
    parts.push(`${outcome} when ${describeCondition(rule.when)}`);
  }
  // The conditional branch(es) override the fallback only when they match, so
  // the fallback outcome is always the otherwise branch.
  const conditional = parts.length > 0 && (option.conditionalSuccessors ?? []).length > 0;
  parts.push(conditional ? `otherwise ${fallback}` : fallback);
  return parts.join('; ');
}

/** One stage row (opening, warning or crisis) for the thread section. */
interface ThreadStageRow {
  readonly label: string;
  readonly card: EventCard;
  /** Escalated beats carry the arc's interventions; the opening card does not. */
  readonly isBeat: boolean;
}

/**
 * Renders the per-storyline thread section: its stages, interventions and
 * payoff, derived from the shipped content and the declarative payoff profile.
 *
 * Deterministic and content-derived: the warning/crisis beats follow the same
 * content-order rule as `storylineBeatCardFor` (first escalated card = warning,
 * last escalated card = crisis), and the interventions are the parsed beat
 * `options` cells. The section is committed and drift-guarded with the rest of
 * the per-storyline document (`storyline-graph-svg.test.ts`).
 *
 * @param storylineId The storyline to describe.
 * @param cards       Content cards (defaults to the shipped templates).
 * @param nameById    Display names for successor ids (defaults to the nodes).
 * @returns A Markdown `### Storyline thread` section (no trailing newline).
 */
export function renderStorylineThreadMarkdown(
  storylineId: string,
  cards: readonly EventCard[] = getEventTemplates(),
  nameById: ReadonlyMap<string, string> = new Map(
    buildStorylineManifest(cards)
      .nodes.filter((node) => node.storylineId === storylineId)
      .map((node) => [node.id, node.name] as const),
  ),
): string {
  const arc = collectStorylineArcs(cards).find((candidate) => candidate.id === storylineId);
  if (!arc || arc.openingCardId === null) {
    return `### Storyline thread\n\nThis arc has no opening card in the current content set, so it cannot be selected or opened.`;
  }
  const nodeById = new Map(
    buildStorylineManifest(cards)
      .nodes.filter((node) => node.storylineId === storylineId)
      .map((node) => [node.id, node] as const),
  );
  const byBase = new Map<string, EventCard>();
  for (const card of arc.cards) {
    const base = getBaseTypeId(card.id);
    if (!byBase.has(base)) byBase.set(base, card);
  }
  const opening = byBase.get(arc.openingCardId)!;
  const escalated = arc.cards
    .map((card) => byBase.get(getBaseTypeId(card.id))!)
    .filter((card, i, all) => all.indexOf(card) === i)
    .filter((card) => getBaseTypeId(card.id) !== arc.openingCardId);
  const warningBeat = escalated[0] ?? null;
  const crisisBeat = escalated.length > 1 ? escalated[escalated.length - 1]! : null;

  const stages: ThreadStageRow[] = [
    { label: 'Opening (draw-determined)', card: opening, isBeat: false },
  ];
  if (warningBeat) {
    stages.push({ label: 'Warning (before the final fuse week)', card: warningBeat, isBeat: true });
  }
  if (crisisBeat) {
    stages.push({ label: 'Crisis (final fuse week)', card: crisisBeat, isBeat: true });
  }

  const lines: string[] = [];
  lines.push('### Storyline thread');
  lines.push('');
  lines.push(
    'Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.',
  );
  lines.push('');
  lines.push('#### Stages');
  lines.push('');
  lines.push(
    `The fuse lasts ${STORYLINE_FUSE_LENGTH} weeks by default; the stage is \`warning\` until the final fuse week and \`crisis\` from then on.`,
  );
  lines.push('');
  lines.push('| Stage | Beat card | Game-state impact |');
  lines.push('|-------|-----------|-------------------|');
  for (const stage of stages) {
    const node = nodeById.get(getBaseTypeId(stage.card.id));
    lines.push(
      `| ${tableCell(stage.label)} | ${tableCell(`${stage.card.name} (\`${getBaseTypeId(stage.card.id)}\`)`)} | ${tableCell(node ? describeEventImpact(node) : '—')} |`,
    );
  }
  lines.push('');
  lines.push('#### Interventions');
  lines.push('');
  const beats = stages.filter((stage) => stage.isBeat);
  if (beats.length === 0) {
    lines.push('This arc has no escalated beat, so it offers no interventions.');
  } else {
    lines.push(
      "A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).",
    );
    lines.push('');
    lines.push('| Beat | Option | Outcome |');
    lines.push('|------|--------|---------|');
    beats.forEach((beat, index) => {
      const beatLabel = index === 0 ? 'Warning' : 'Crisis';
      let options: StorylineOption[];
      try {
        options = parseStorylineOptionsEncoding<unknown>(beat.card.options ?? '');
      } catch {
        options = [];
      }
      for (const option of options) {
        lines.push(
          `| ${beatLabel} | ${tableCell(option.label)} | ${tableCell(describeInterventionOutcome(option, nameById))} |`,
        );
      }
    });
  }
  lines.push('');
  lines.push('#### Payoff');
  lines.push('');
  const profile = storylinePayoffProfile(storylineId);
  lines.push(
    'A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.',
  );
  lines.push('');
  lines.push(`- **Run perk (clean resolution):** ${describeRunPayoffShape(profile.perk)}.`);
  lines.push(`- **Burnout scar (fuse expiry):** ${describeRunPayoffShape(profile.debuff)}.`);
  return lines.join('\n');
}

// ── CLI ─────────────────────────────────────────────────────

export interface StorylineGraphCliOptions {
  readonly format: 'mermaid' | 'json';
  readonly out?: string;
  readonly check?: boolean;
}

/** Parses CLI args for the graph exporter. */
export function parseGraphArgs(argv: readonly string[]): StorylineGraphCliOptions {
  const fmtIdx = argv.indexOf('--format');
  const rawFormat = fmtIdx >= 0 ? argv[fmtIdx + 1] : 'mermaid';
  const format = rawFormat === 'json' ? 'json' : 'mermaid';
  const outIdx = argv.indexOf('--out');
  const out = outIdx >= 0 ? argv[outIdx + 1] : undefined;
  return { format, out, check: argv.includes('--check') };
}

const DEFAULT_MERMAID_OUT = 'docs/dev/assets/storyline-graph.mmd';
const DEFAULT_JSON_OUT = 'docs/dev/assets/storyline-manifest.json';

/**
 * Runs the export CLI: builds the manifest and either writes the artefact or
 * (with `--check`) compares it against the committed file for drift.
 *
 * @returns Process exit code (0 = success / no drift, 1 = drift).
 */
export function runGraphCli(argv: readonly string[] = process.argv.slice(2)): number {
  const opts = parseGraphArgs(argv);
  const manifest = buildStorylineManifest(getEventTemplates());
  const content = opts.format === 'mermaid' ? renderMermaid(manifest) : serializeManifest(manifest);
  const defaultOut = opts.format === 'mermaid' ? DEFAULT_MERMAID_OUT : DEFAULT_JSON_OUT;
  const outPath = resolve(process.cwd(), opts.out ?? defaultOut);

  if (opts.check) {
    if (!existsSync(outPath)) {
      process.stderr.write(`storyline-graph: missing committed artefact ${outPath}\n`);
      return 1;
    }
    const existing = readFileSync(outPath, 'utf-8');
    if (existing !== content) {
      process.stderr.write(
        `storyline-graph: drift detected in ${outPath} — regenerate with ` +
          `\`npm run storylines:graph -- --format ${opts.format}\`\n`,
      );
      return 1;
    }
    process.stdout.write(`storyline-graph: ${outPath} is up to date\n`);
    return 0;
  }

  writeFileSync(outPath, content, 'utf-8');
  process.stdout.write(`storyline-graph: wrote ${outPath}\n`);
  return 0;
}

// Re-exported so callers/tests can seed an explicit option registry before
// exporting (storylines declared outside the CSV).
export { registerStorylineOptions };
