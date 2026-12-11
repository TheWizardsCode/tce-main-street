/**
 * Main Street: storyline thread narration (MS-0MWZ7C5KG003EKSD).
 *
 * Pure log-line helpers for the **Civic Ledger** layer: the activity-log line
 * written when a thread's stage changes, the distinctive lines for a clean
 * resolution and a burnout, and the run-end epilogue rows for threads the run
 * ended with still open.
 *
 * Every line reuses the shipped story-update prefix (`STORY_UPDATE_PREFIX`), so
 * no new log channel is introduced and `buildJournal` surfaces the narration as
 * ordinary journal rows. The shapes of the existing story-update rows (choice
 * outcomes and payoff/scar rows) are unchanged — this narration is additive.
 *
 * Kept in its own leaf module (no storyline-adapter import) so the week tick in
 * `MainStreetStateSetup` can call it without pulling the story-line adapter into
 * the state-setup import graph.
 *
 * @module
 */

import type { MainStreetState, StorylineThread } from './MainStreetStateTypes';
import { getEventTemplates } from './MainStreetCards';
import { STORY_UPDATE_PREFIX } from '@story-line';
import { addLogShared } from './MainStreetStateLog';
import { CIVIC_LEDGER_STAGE_LABELS, type CivicLedgerRow } from './MainStreetCivicLedger';
import {
  isStorylineThreadLive,
  storylinePoolTitles,
  storylineThreadStage,
  storylineWeeksRemaining,
} from './MainStreetStorylineThreads';

//
// Every line below reuses the shipped story-update prefix, so no new log
// channel is introduced and `buildJournal` surfaces these lines as ordinary
// journal rows. They are additive: the shapes of the existing story-update
// rows (choice outcomes and payoff/scar rows) are unchanged.

/** One story-update line: `<prefix><arc title>: <outcome>`. */
function storyArcLine(arcTitle: string, outcome: string): string {
  const title = arcTitle.trim() || 'Storyline';
  return `${STORY_UPDATE_PREFIX}${title}: ${outcome}`;
}

/** Human-readable arc title, falling back to the arc id when content is gone. */
export function storylineArcTitle(arcId: string): string {
  return storylinePoolTitles(getEventTemplates(), [arcId])[0] ?? arcId;
}

/**
 * Journal/log line for a thread's stage change (Warning → Crisis).
 *
 * One line per changed thread per week tick. It records the new stage and the
 * fuse position, so the escalation reads as part of the story rather than as
 * an unexplained colour change in the HUD.
 */
export function storylineStageChangeLine(row: CivicLedgerRow): string {
  const weeks = row.weeksRemaining;
  const fuse =
    weeks === 0
      ? 'the fuse has run out'
      : `${weeks} week${weeks === 1 ? '' : 's'} left on the fuse`;
  return storyArcLine(row.arcTitle, `${row.stageLabel} — ${fuse}.`);
}

/** Journal/log line for a thread defused ahead of its fuse (a clean resolution). */
export function storylineResolvedLine(arcTitle: string, outcomeLabel: string): string {
  const ending = outcomeLabel.trim() || 'resolved';
  return storyArcLine(arcTitle, `${ending} — the arc is settled.`);
}

/** Journal/log line for a thread whose fuse expired (burnout). */
export function storylineBurnoutLine(arcTitle: string, beatName: string): string {
  const ending = beatName.trim() || 'the crisis landed';
  return storyArcLine(arcTitle, `${ending} — the fuse ran out and the arc burned out.`);
}

/**
 * Journal/log line for a thread the run ended with still unresolved.
 *
 * The epilogue exists so an unfinished arc reads as a story ending rather than
 * as missing content: it names the stage the town left it in and how much fuse
 * was still on the clock.
 */
export function storylineEpilogueLine(row: CivicLedgerRow): string {
  const weeks = row.weeksRemaining;
  const fuse =
    weeks === 0
      ? 'the fuse had already run out'
      : `${weeks} week${weeks === 1 ? '' : 's'} left on the fuse`;
  return storyArcLine(
    row.arcTitle,
    `the run ended with this arc at the ${row.stageLabel} stage (${fuse}).`,
  );
}

/**
 * The live-thread rows the stage-change and epilogue narration work from.
 *
 * Shares {@link buildCivicLedgerRows} with the HUD panel, so a narrated stage
 * can never disagree with the row the player sees.
 */
function liveThreadRows(
  threads: readonly StorylineThread[],
): CivicLedgerRow[] {
  const live = threads.filter(isStorylineThreadLive);
  if (live.length === 0) return [];
  const titles = storylinePoolTitles(getEventTemplates(), live.map((thread) => thread.id));
  const titlesById = new Map(
    live.map((thread, index) => [thread.id, titles[index] ?? thread.id] as const),
  );
  return live.map((thread) => {
    const stage = storylineThreadStage(thread.weeksElapsed, thread.fuseLength);
    return {
      arcId: thread.id,
      arcTitle: titlesById.get(thread.id) ?? thread.id,
      stage,
      stageLabel: CIVIC_LEDGER_STAGE_LABELS[stage],
      weeksRemaining: storylineWeeksRemaining(thread),
      status: thread.status,
    };
  });
}

/**
 * Writes exactly one activity-log line for every thread whose stage changed.
 *
 * Called from the two places a fuse can advance: the weekly tick
 * (`advanceWeek`) and a priced intervention that advances a thread. Comparing
 * the before/after stage pairs keeps the narration exactly-once: a thread whose
 * stage is unchanged writes nothing.
 *
 * @returns The lines written (empty when no stage changed).
 */
export function logStorylineStageChanges(
  state: MainStreetState,
  before: readonly StorylineThread[],
  after: readonly StorylineThread[],
): string[] {
  const changed = after.filter((thread) => {
    const previous = before.find((candidate) => candidate.id === thread.id);
    if (!previous || !isStorylineThreadLive(thread)) return false;
    const previousStage = storylineThreadStage(previous.weeksElapsed, previous.fuseLength);
    const nextStage = storylineThreadStage(thread.weeksElapsed, thread.fuseLength);
    return previousStage !== nextStage;
  });
  if (changed.length === 0) return [];

  const rowsById = new Map(liveThreadRows(changed).map((row) => [row.arcId, row] as const));
  const lines: string[] = [];
  for (const thread of changed) {
    const row = rowsById.get(thread.id);
    if (!row) continue;
    const line = storylineStageChangeLine(row);
    addLogShared(state, line, 'neutral');
    lines.push(line);
  }
  return lines;
}

/** One epilogue line per live thread (see {@link storylineEpilogueLine}). */
export function storylineEpilogueLines(state: MainStreetState): string[] {
  return liveThreadRows(state.storylineThreads ?? []).map(storylineEpilogueLine);
}

/**
 * Writes the run-end story epilogue: one journal line per thread still open
 * when the run ends.
 *
 * Idempotent per line: a thread whose epilogue line is already on the log is
 * not written again, so a re-presented game-over (a resumed closing, a
 * repeated presentation path) cannot duplicate rows. With every thread
 * resolved or burned out it writes nothing at all.
 *
 * @returns The lines written by this call (empty when nothing was owed).
 */
export function appendStorylineEpilogue(state: MainStreetState): string[] {
  const owed = storylineEpilogueLines(state);
  if (owed.length === 0) return [];

  // Count matching log lines so two threads that happen to produce the same
  // line still each get their own row.
  const seen = new Map<string, number>();
  for (const entry of state.activityLog ?? []) {
    seen.set(entry.text, (seen.get(entry.text) ?? 0) + 1);
  }

  const written: string[] = [];
  for (const line of owed) {
    const remaining = seen.get(line) ?? 0;
    if (remaining > 0) {
      seen.set(line, remaining - 1);
      continue;
    }
    addLogShared(state, line, 'neutral');
    written.push(line);
  }
  return written;
}
