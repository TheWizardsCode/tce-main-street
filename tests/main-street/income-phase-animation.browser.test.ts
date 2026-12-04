/**
 * Browser tests for the phased income animation (CG-0MTDEAA2J001EFEF).
 *
 * Verifies `MainStreetAnimator.animateIncomePhases()` end-to-end on a live
 * Main Street scene: phase ordering (base → synergy → reputation → events →
 * upcoming → collect), on-card coin grids populated per phase and collected
 * to the HUD, Upcoming-panel effect line reveals during the event phase,
 * reduced-motion text-only progression, non-blocking error swallowing, and
 * the replay/headless exemption.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import Phaser from 'phaser';

import { destroyGameNow } from './helpers/teardown';
import { waitForScene } from '@core-tests/helpers/waitForScene';
import { getBusinessTemplates } from '../../src/MainStreetCards';
import type { BusinessCard } from '../../src/MainStreetCards';
import type { SlotPhaseBreakdown } from '../../src/MainStreetAdjacency';
import type { IncomePhaseKey } from '../../src/scenes/MainStreetAnimator';
import {
  COIN_GRID_FULL_KEY,
  COIN_GRID_HALF_KEY,
} from '../../src/coin-grid';

async function bootGame(): Promise<Phaser.Game> {
  let container = document.getElementById('game-container');
  if (container) container.remove();
  container = document.createElement('div');
  container.id = 'game-container';
  document.body.appendChild(container);

  const { createMainStreetGame } = await import('../../src/createMainStreetGame');
  const game = createMainStreetGame({ type: Phaser.CANVAS, parent: 'game-container' });
  await waitForScene(game, 'MainStreetScene');
  return game;
}

function destroyGame(game: Phaser.Game | null): void {
  // Synchronous loop-stop teardown (CG-0MUE2U21C0007BKL):
  // `game.destroy()` only *schedules* teardown, so a lingering loop under CPU
  // contention starves the next test's input processing and its synthetic
  // pointer events never reach the handler (MS-0MX4QYMOS0010CNL).
  destroyGameNow(game);
}

async function waitForCondition(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

/**
 * Wait until the rendered card container for a street slot is non-null and has
 * not been replaced for `stableMs`.
 *
 * The scene recreates street card containers on the deferred post-prewarm
 * `refreshAll()` (a few hundred ms after boot), so capturing a container before
 * that render settles yields a stale reference — or attaches an animation grid
 * to a container that is about to be destroyed.
 */
async function waitForStableSlotCard(
  scene: Phaser.Scene & { streetContainer?: Phaser.GameObjects.Container },
  slotIndex: number,
  stableMs = 300,
  timeoutMs = 5000,
): Promise<Phaser.GameObjects.Container> {
  const start = performance.now();
  let last = slotCard(scene, slotIndex);
  let lastChangedAt = performance.now();
  while (performance.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const current = slotCard(scene, slotIndex);
    if (current !== last) {
      last = current;
      lastChangedAt = performance.now();
    }
    if (current && performance.now() - lastChangedAt >= stableMs) return current;
  }
  if (last) return last;
  throw new Error(`Timed out waiting for slot ${slotIndex} card to stabilise.`);
}

function makeBiz(id: string, name: string, baseIncome: number): BusinessCard {
  const tpl = getBusinessTemplates()[0];
  return {
    family: 'business',
    ...tpl,
    id,
    name,
    level: 1,
    baseIncome,
    ongoingCost: 0.75,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    appliedUpgrades: [],
  };
}

/** Recursively collect coin-grid icons (full/half textures) under a container. */
function coinIconsUnder(container: Phaser.GameObjects.Container): Phaser.GameObjects.Image[] {
  const icons: Phaser.GameObjects.Image[] = [];
  for (const child of container.list) {
    if (child instanceof Phaser.GameObjects.Image) {
      const tex = (child as Phaser.GameObjects.Image & { texture?: { key?: string } }).texture;
      if (tex?.key === COIN_GRID_FULL_KEY || tex?.key === COIN_GRID_HALF_KEY) {
        icons.push(child as Phaser.GameObjects.Image);
      }
    }
    if (child instanceof Phaser.GameObjects.Container) {
      icons.push(...coinIconsUnder(child));
    }
  }
  return icons;
}

/** The rendered card container for a street slot (or null). */
function slotCard(
  scene: Phaser.Scene & { streetContainer?: Phaser.GameObjects.Container },
  slotIndex: number,
): Phaser.GameObjects.Container | null {
  for (const obj of scene.streetContainer?.list ?? []) {
    const candidate = obj as Phaser.GameObjects.Container & { getData?: (k: string) => unknown };
    if (candidate.getData?.('streetSlotIndex') === slotIndex) return candidate;
  }
  return null;
}

/** Standard two-slot phase data with all phases contributing. */
function makePhaseData(): SlotPhaseBreakdown[] {
  return [
    {
      slotIndex: 0,
      businessName: 'Cafe',
      baseIncome: 3,
      synergyBonus: 1,
      repBonus: 0.5,
      eventDeltas: [],
      upcomingDeltas: [],
    },
    {
      slotIndex: 1,
      businessName: 'Bakery',
      baseIncome: 2,
      synergyBonus: 0,
      repBonus: 0.25,
      eventDeltas: [],
      upcomingDeltas: [],
    },
  ];
}

describe('Main Street phased income animation', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
  });

  it('runs non-empty phases in order base → synergy → reputation → collect, skipping empty events/upcoming', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    state.streetGrid[1] = makeBiz('bakery-biz', 'Bakery', 2);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    await waitForCondition(() => slotCard(scene as never, 0) !== null);

    const order: IncomePhaseKey[] = [];
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (data: SlotPhaseBreakdown[], opts: {
        phaseGapMs: number;
        onPhase: (phase: IncomePhaseKey, index: number) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(makePhaseData(), {
      phaseGapMs: 1500,
      onPhase: (phase) => {
        order.push(phase);
      },
    });

    // incomeCollectionActive is set while the choreography runs.
    await waitForCondition(() => (scene.incomeCollectionActive as boolean) === true);

    await waitForCondition(() => order.includes('collect'), 12_000);
    // `makePhaseData()` has no event/upcoming deltas, so those empty phases are
    // skipped outright (MS-0MUYT436C005B4QN): no phase event is reported for them.
    expect(order).toEqual(['base', 'synergy', 'reputation', 'collect']);

    // The flag clears once collection completes.
    await waitForCondition(() => (scene.incomeCollectionActive as boolean) === false, 6000);
  });

  it('skips an empty phase: no label is shown and only scheduled phases are reported', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    // A single card with base income only — every other phase is empty.
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    await waitForCondition(() => slotCard(scene as never, 0) !== null);

    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: { phaseGapMs: number }) => void;
      showIncomePhaseLabel: (label: string, color: number) => void;
    };
    const labels: string[] = [];
    const labelSpy = vi.spyOn(msAnimator, 'showIncomePhaseLabel').mockImplementation((label: string) => {
      labels.push(label);
    });

    const order: IncomePhaseKey[] = [];
    msAnimator.animateIncomePhases(
      [{
        slotIndex: 0,
        businessName: 'Cafe',
        baseIncome: 3,
        synergyBonus: 0,
        repBonus: 0,
        eventDeltas: [],
        upcomingDeltas: [],
      }],
      { phaseGapMs: 300, onPhase: (phase) => order.push(phase) },
    );

    await waitForCondition(() => order.includes('collect'), 6000);
    // Only the base phase (the sole non-empty one) is labelled/reported.
    expect(order).toEqual(['base', 'collect']);
    expect(labels).toEqual(['Base income']);
    labelSpy.mockRestore();
  });

  it('counts base coins out onto card grids and collects them to the HUD', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    const card = await waitForStableSlotCard(scene as never, 0);

    const seen: { phase: IncomePhaseKey; recordedAt: number }[] = [];
    const data = makePhaseData();
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: {
        phaseGapMs: number;
        onPhase: (p: IncomePhaseKey) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(data, {
      phaseGapMs: 1500,
      onPhase: (phase) => {
        seen.push({ phase, recordedAt: performance.now() });
      },
    });

    // After the base phase's count-out completes, slot 0's card shows coins.
    await waitForCondition(() => seen.some((e) => e.phase === 'base') && performance.now() - seen[0].recordedAt > 700, 6000);
    expect(coinIconsUnder(card).length).toBeGreaterThan(0);

    // Once collection begins and finishes, no coin icons remain on the cards.
    await waitForCondition(() => (scene.incomeCollectionActive as boolean) === false, 15_000);
    expect(coinIconsUnder(card).length).toBe(0);
  });

  it('shows animated Upcoming-panel effect lines during the event phase', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;

    // Active income-multiplier effect + per-slot event deltas in phase data.
    (scene.state as { activeEffects: Array<{
      effectType: string; multiplier: number; turnsRemaining: number;
      sourceEventId: string; description: string;
    }> }).activeEffects = [
      { effectType: 'income-multiplier', multiplier: 0.8, turnsRemaining: 2, sourceEventId: 'ev-flu', description: 'Flu Outbreak' },
    ];

    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    await waitForCondition(() => slotCard(scene as never, 0) !== null);

    const data = makePhaseData();
    data[0].eventDeltas = [{ cardId: 'ev-flu', name: 'Flu Outbreak', delta: -1.2 }];

    const seen: IncomePhaseKey[] = [];
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: {
        phaseGapMs: number;
        onPhase: (p: IncomePhaseKey) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(data, {
      phaseGapMs: 1500,
      onPhase: (phase) => {
        seen.push(phase);
      },
    });

    // After the events phase starts, the Upcoming panel contains an animated
    // line: a text whose content includes the effect description and the
    // "New" suffix the reveal helper appends.
    await waitForCondition(() => seen.includes('events') && seen.includes('collect'), 12_000);
    const queue = (scene.incidentQueueContainer as Phaser.GameObjects.Container).list;
    const texts = queue.filter(
      (obj): obj is Phaser.GameObjects.Text => obj instanceof Phaser.GameObjects.Text,
    );
    // The animated reveal splits the line into per-letter text objects; join
    // them so the full phrase (description + "New" suffix) can be asserted.
    const joined = texts.map((t) => t.text).join('');
    expect(joined.includes('Flu Outbreak')).toBe(true);
    expect(joined.includes('New')).toBe(true);

    // Valid phases completed despite the negative event delta; the solo
    // card forms no synergy pair and there are no upcoming deltas, so both
    // empty phases are skipped.
    expect(seen).toEqual(['base', 'reputation', 'events', 'collect']);
  });

  it('reduced motion keeps the phase/text progression but never shows coins', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    // A second adjacent card is required for the synergy phase to be
    // non-empty: the phase emptiness predicate derives flights from the
    // placed cards (MS-0MUYT436C005B4QN), not from the phase-data bonus alone.
    state.streetGrid[1] = makeBiz('bakery-biz', 'Bakery', 2);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    const card = await waitForCondition(() => slotCard(scene as never, 0) !== null).then(() => slotCard(scene as never, 0)!);

    // Force the reduced-motion preference.
    (scene.settingsPanel as { _reducedMotion: boolean } | undefined)!._reducedMotion = true;

    const order: IncomePhaseKey[] = [];
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: {
        phaseGapMs: number;
        onPhase: (p: IncomePhaseKey) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(makePhaseData(), {
      phaseGapMs: 200,
      onPhase: (phase) => {
        order.push(phase);
      },
    });

    await waitForCondition(() => (scene.incomeCollectionActive as boolean) === false, 8000);
    // Reduced motion does not reintroduce empty phases: events/upcoming are
    // still skipped (MS-0MUYT436C005B4QN).
    expect(order).toEqual(['base', 'synergy', 'reputation', 'collect']);
    // No coin icons ever rendered (text progression only, AC8).
    expect(coinIconsUnder(card).length).toBe(0);
  });

  it('is non-blocking: unknown slots are skipped, and no game state is mutated', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as {
      streetGrid: Array<BusinessCard | null>;
      resourceBank: { coins: number };
    };
    state.streetGrid[1] = makeBiz('bakery-biz', 'Bakery', 2);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    await waitForCondition(() => slotCard(scene as never, 1) !== null);
    const coinsBefore = state.resourceBank.coins;

    const order: IncomePhaseKey[] = [];
    const data = makePhaseData();
    // Slot 99 has no rendered card — must be skipped without throwing.
    data[0].slotIndex = 99;
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: {
        phaseGapMs: number;
        onPhase: (p: IncomePhaseKey) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(data, {
      phaseGapMs: 200,
      onPhase: (phase) => {
        order.push(phase);
      },
    });

    // The choreography completes and never touches the bank. Only slot 1
    // resolves to a card (slot 99 is skipped), and its repBonus (0.25) rounds
    // to zero icons, so base is the only non-empty phase; the empty
    // synergy/reputation/events/upcoming phases are skipped.
    await waitForCondition(() => order.includes('collect'), 8000);
    expect(order).toEqual(['base', 'collect']);
    expect(state.resourceBank.coins).toBe(coinsBefore);
  });

  it('replay/headless mode renders nothing and records no phases', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 3);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    await waitForCondition(() => slotCard(scene as never, 0) !== null);

    (scene as unknown as { replayMode: boolean }).replayMode = true;
    const order: IncomePhaseKey[] = [];
    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: {
        phaseGapMs: number;
        onPhase: (p: IncomePhaseKey) => void;
      }) => void;
    };
    msAnimator.animateIncomePhases(makePhaseData(), {
      phaseGapMs: 50,
      onPhase: (phase) => {
        order.push(phase);
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(order).toEqual([]);
    expect(scene.incomeCollectionActive as boolean).toBe(false);
  });

  it('runs bidirectional synergy-line flights that land coins on both cards (CG-0MTV6LZEA003YS3E)', async () => {
    game = await bootGame();
    const scene = game.scene.getScene('MainStreetScene') as Phaser.Scene & Record<string, unknown>;
    const state = scene.state as { streetGrid: Array<BusinessCard | null> };
    // Two different-type businesses sharing a synergy type → one synergy pair
    // (slots 0 and 1 are orthogonally adjacent).
    state.streetGrid[0] = makeBiz('cafe-biz', 'Cafe', 200);
    state.streetGrid[1] = makeBiz('bakery-biz', 'Bakery', 200);
    (scene as unknown as { refreshAll: () => void }).refreshAll();

    const card0 = await waitForStableSlotCard(scene as never, 0);
    const card1 = await waitForStableSlotCard(scene as never, 1);

    // Base 0 so only the synergy phase contributes coins; each direction
    // carries 50 (one icon) to the facing card's grid.
    const data: SlotPhaseBreakdown[] = [
      { slotIndex: 0, businessName: 'Cafe', baseIncome: 0, synergyBonus: 50, repBonus: 0, eventDeltas: [], upcomingDeltas: [] },
      { slotIndex: 1, businessName: 'Bakery', baseIncome: 0, synergyBonus: 50, repBonus: 0, eventDeltas: [], upcomingDeltas: [] },
    ];

    const msAnimator = scene.msAnimator as {
      animateIncomePhases: (d: SlotPhaseBreakdown[], o: { phaseGapMs: number }) => void;
    };
    // The base phase is empty here and is skipped outright
    // (MS-0MUYT436C005B4QN), so the synergy phase starts at t=0 and its
    // 600 ms flight lands at 600 ms. A gap of 1600 ms keeps both coins
    // observable before the collect phase clears the grids (production uses
    // the much larger INCOME_PHASE_GAP_MS, so this is test-only pacing).
    msAnimator.animateIncomePhases(data, { phaseGapMs: 1600 });

    // The synergy flights land one coin on BOTH cards via the two directional
    // line flights.
    await waitForCondition(
      () => coinIconsUnder(card0).length > 0 && coinIconsUnder(card1).length > 0,
      8000,
    );
    expect(coinIconsUnder(card0).length).toBeGreaterThan(0);
    expect(coinIconsUnder(card1).length).toBeGreaterThan(0);

    // Collection clears both grids at the end of the choreography.
    await waitForCondition(() => (scene.incomeCollectionActive as boolean) === false, 15_000);
    expect(coinIconsUnder(card0).length).toBe(0);
    expect(coinIconsUnder(card1).length).toBe(0);
  });
});