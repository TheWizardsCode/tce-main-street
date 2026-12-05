/**
 * Main Street: Civic Ledger narration and run-end epilogue
 * (MS-0MWZ7C5KG003EKSD)
 *
 * Unit coverage on the activity-log feed for the narration slice:
 *
 * - **AC3** — every thread stage change writes exactly one activity-log line
 *   (and none when the stage does not change); defusing a thread and burning
 *   one out each write a distinctive line.
 * - **AC4** — a run ending with unresolved threads produces exactly one
 *   epilogue journal row per open thread, and none when every thread settled.
 *   The epilogue is idempotent, so re-presenting the game over never duplicates
 *   a row.
 *
 * @module
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  advanceWeek,
  setupMainStreetGame,
  type MainStreetState,
} from '../../src/MainStreetState';
import { resolveIncident } from '../../src/MainStreetEngine';
import { loadTemplatesFromCsv, resetTemplatesToDefault } from '../../src/MainStreetCards';
import type { StorylineThread } from '../../src/MainStreetStateTypes';
import {
  applyThreadIntervention,
  registerStorylineOptions,
  resetStorylineRegistry,
} from '../../src/MainStreetStoryline';
import { openStorylineThread, storylineThreadStage } from '../../src/MainStreetStorylineThreads';
import {
  appendStorylineEpilogue,
  buildJournal,
  logStorylineStageChanges,
  STORY_UPDATE_PREFIX,
  storylineBurnoutLine,
  storylineEpilogueLines,
  storylineResolvedLine,
} from '../../src/MainStreetStorylineJournal';
import type { StorylineOption } from '../../src/MainStreetCardsTypes';

// ── Synthetic arc content ───────────────────────────────────

/**
 * A three-card synthetic arc (`storyline-int`): `evt-int-open` opens it,
 * `evt-int-beat` is the first escalated beat and `evt-int-next` the terminal
 * escalation. The escalated cards carry no options, so a beat resolved through
 * `resolveIncident` applies its effect immediately (no pending dialog).
 */
const SYNTHETIC_CSV = [
  'family,id,name,cost,tier,trigger,effect,target,coinDelta,reputationDelta,duration,effectType,multiplier,options,storylineId,storylineTitle',
  'event,evt-int-open,Arc Opening,0,1,Incident,Nothing,All,0,0,,,,Open|evt-int-beat,storyline-int,Intervention Arc',
  'event,evt-int-beat,Arc Beat,0,1,Incident,Lose 40 coins,All,-40,0,,,,,storyline-int,Intervention Arc',
  'event,evt-int-next,Arc Escalation,0,1,Incident,Nothing,All,0,0,,,,,storyline-int,Intervention Arc',
].join('\n');

const ARC = 'storyline-int';
const ARC_TITLE = 'Intervention Arc';

/** A state whose arc titles come from the shipped content (no synthetic arcs). */
function makePlainState(seed = 'narration-epilogue'): MainStreetState {
  return setupMainStreetGame({ seed, difficulty: 'Medium' });
}

function makeState(seed = 'narration-suite'): MainStreetState {
  const state = setupMainStreetGame({ seed, difficulty: 'Medium' });
  loadTemplatesFromCsv(SYNTHETIC_CSV);
  state.phase = 'MarketPhase';
  state.resourceBank.coins = 1000;
  state.resourceBank.reputation = 100;
  state.actionsRemaining = 4;
  return state;
}

function liveThread(id: string, weeksElapsed: number, fuseLength = 3): StorylineThread {
  return {
    id,
    stage: storylineThreadStage(weeksElapsed, fuseLength),
    openedWeek: 1,
    fuseLength,
    weeksElapsed,
    status: 'open',
  };
}

/** Log lines added since `before` (the tail of the append-only feed). */
function newLines(state: MainStreetState, before: number): string[] {
  return state.activityLog.slice(before).map((entry) => entry.text);
}

afterEach(() => {
  resetTemplatesToDefault();
  resetStorylineRegistry();
});

// ── AC3: stage-change narration ─────────────────────────────

describe('AC3 — a stage change writes exactly one activity-log line', () => {
  it('writes one line when the week tick escalates Warning → Crisis', () => {
    const state = makeState();
    state.storylineThreads = [liveThread(ARC, 1)]; // fuse 3, one week left after the tick
    const before = state.activityLog.length;

    advanceWeek(state);

    const lines = newLines(state, before);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(`${STORY_UPDATE_PREFIX}${ARC_TITLE}: Crisis — 1 week left on the fuse.`);
    // The escalation is journalled as an ordinary story-update row.
    const journal = buildJournal(state);
    expect(journal[0]!.storyline).toBe(ARC_TITLE);
    expect(journal[0]!.outcome).toContain('Crisis');
  });

  it('writes nothing when the stage does not change', () => {
    const state = makeState();
    state.storylineThreads = [liveThread(ARC, 0)]; // Warning → Warning
    const before = state.activityLog.length;

    advanceWeek(state);

    expect(newLines(state, before)).toEqual([]);
  });

  it('writes one line per changed thread, and none for a settled one', () => {
    const state = makeState();
    state.storylineThreads = [
      liveThread(ARC, 1),
      liveThread('storyline-other', 1),
      { ...liveThread('storyline-settled', 1), status: 'resolved' },
    ];
    const before = state.activityLog.length;

    advanceWeek(state);

    expect(newLines(state, before)).toHaveLength(2);
  });

  it('writes the same single line when an intervention advances the fuse', () => {
    const state = makeState();
    state.storylineThreads = [liveThread(ARC, 1)];
    registerStorylineOptions('evt-int-beat', [
      { label: 'Send Help', effectPolicy: 'skip', successorId: 'evt-int-next' },
    ] as StorylineOption[]);
    const before = state.activityLog.length;

    applyThreadIntervention(state, ARC, 'Send Help');

    const lines = newLines(state, before);
    const stageLines = lines.filter((line) => line.includes('Crisis — 1 week left'));
    expect(stageLines).toHaveLength(1);
  });

  it('does not narrate a stage change for an already-closed thread', () => {
    const state = makeState();
    state.storylineThreads = [{ ...liveThread(ARC, 1), status: 'burned_out' }];
    const before = state.activityLog.length;

    const written = logStorylineStageChanges(
      state,
      [{ ...liveThread(ARC, 1), status: 'open' }],
      state.storylineThreads,
    );

    expect(written).toEqual([]);
    expect(newLines(state, before)).toEqual([]);
  });
});

// ── AC3: distinctive resolution and burnout lines ───────────

describe('AC3 — resolving and burning out each write a distinctive line', () => {
  it('defusing a thread writes a settled-arc story update', () => {
    const state = makeState();
    state.storylineThreads = [liveThread(ARC, 1)];
    registerStorylineOptions('evt-int-beat', [
      { label: 'Bribe', effectPolicy: 'skip' },
    ] as StorylineOption[]);
    const before = state.activityLog.length;

    const result = applyThreadIntervention(state, ARC, 'Bribe');
    expect(result.outcome).toBe('resolved');

    const lines = newLines(state, before);
    expect(lines).toContain(storylineResolvedLine(ARC_TITLE, 'Bribe'));
    expect(
      lines.some((line) => line.startsWith(STORY_UPDATE_PREFIX) && line.includes('settled')),
    ).toBe(true);
    // The intervention line still names the option the player paid for.
    expect(lines.some((line) => line.includes('Bribe') && line.includes(ARC_TITLE))).toBe(true);
  });

  it('a burned-out fuse writes a distinctive story update naming the beat', () => {
    const state = makeState();
    state.storylineThreads = [liveThread(ARC, 3)]; // fuse run out → beat due
    state.incidentDeck.length = 0;
    const before = state.activityLog.length;

    resolveIncident(state);

    const lines = newLines(state, before);
    const burnout = lines.find((line) => line.includes('burned out'));
    // The crisis-stage beat is the arc's terminal escalated card.
    expect(burnout).toBe(storylineBurnoutLine(ARC_TITLE, 'Arc Escalation'));
    expect(burnout).toContain(ARC_TITLE);
    // The thread is closed as burned out and the journal carries the ending.
    expect(state.storylineThreads[0]!.status).toBe('burned_out');
    expect(buildJournal(state).some((row) => row.outcome.includes('burned out'))).toBe(true);
  });
});

// ── AC4: run-end epilogue ───────────────────────────────────

describe('AC4 — one epilogue journal row per thread still open at run end', () => {
  it('writes exactly one epilogue row per open thread', () => {
    const state = makePlainState();
    state.storylineThreads = [
      {
        ...openStorylineThread('storyline-tax', 5),
        weeksElapsed: 0,
      },
      {
        ...openStorylineThread('storyline-health', 6),
        weeksElapsed: 2,
      },
    ];
    const before = state.activityLog.length;

    const lines = appendStorylineEpilogue(state);

    expect(lines).toHaveLength(2);
    expect(newLines(state, before)).toEqual(lines);
    expect(lines[0]).toBe(
      `${STORY_UPDATE_PREFIX}Tax Troubles: the run ended with this arc at the Warning ` +
        'stage (3 weeks left on the fuse).',
    );
    expect(lines[1]).toContain('Public Health Crisis: the run ended with this arc at the Crisis');

    // Every epilogue line is a journal row.
    const epilogueRows = buildJournal(state).filter((row) => row.outcome.includes('the run ended'));
    expect(epilogueRows).toHaveLength(2);
  });

  it('writes nothing when every thread resolved or burned out', () => {
    const state = makePlainState();
    state.storylineThreads = [
      { ...openStorylineThread('storyline-tax', 5), status: 'resolved', outcome: 'Pay it' },
      { ...openStorylineThread('storyline-health', 6), status: 'burned_out', outcome: 'Crisis' },
    ];
    const before = state.activityLog.length;

    expect(storylineEpilogueLines(state)).toEqual([]);
    expect(appendStorylineEpilogue(state)).toEqual([]);
    expect(newLines(state, before)).toEqual([]);
  });

  it('is idempotent — re-presenting the game over never duplicates a row', () => {
    const state = makePlainState();
    state.storylineThreads = [openStorylineThread('storyline-tax', 5)];
    const before = state.activityLog.length;

    expect(appendStorylineEpilogue(state)).toHaveLength(1);
    expect(appendStorylineEpilogue(state)).toEqual([]);
    expect(newLines(state, before)).toHaveLength(1);
  });

  it('gives each of two equal-looking threads its own row', () => {
    const state = makePlainState();
    // Two different arcs with the same stage/fuse produce identical-looking
    // lines only if their titles match; this asserts the count-based
    // idempotency keeps one row per thread rather than one per line.
    state.storylineThreads = [
      openStorylineThread('storyline-tax', 5),
      openStorylineThread('storyline-tax', 5),
    ];
    expect(appendStorylineEpilogue(state)).toHaveLength(2);
    expect(appendStorylineEpilogue(state)).toEqual([]);
  });
});
