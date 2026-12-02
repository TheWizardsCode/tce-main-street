/**
 * Main Street: right-button isolation and native-menu suppression
 * (MS-0MX5AGGUI0080HVB).
 *
 * This is the foundation slice of the right-click context-menu feature: it
 * proves secondary input is inert and the browser's native menu is suppressed
 * on the game canvas only, before any menu content is painted.
 *
 * The isolation cases drive REAL secondary-button DOM events through the
 * Phaser input pipeline over every agreed surface (market row, street
 * owned/opponent/sold, hand business/upgrade/event, Applicant card, Staff Pile
 * and the face-down Incident deck), then re-assert the primary paths are
 * unchanged. Where a surface's interactive object is not the topmost hit
 * target, the same gate is additionally exercised directly on that object so
 * the assertion cannot pass vacuously.
 *
 * @module tests/main-street/MainStreetContextMenu.browser
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import Phaser from 'phaser';

import { waitForScene } from '@core-tests/helpers/waitForScene';
import { dismissBootModals } from './helpers/bootModals';
import { pumpFrames, waitForCondition } from './helpers/browserWait';
import { TUTORIAL_STATE_STORAGE_KEY } from '../../src/TutorialState';
import {
  ContextMenuSceneController,
  isCanvasContextMenuSuppressed,
  isPrimaryButton,
  isSecondaryButton,
  suppressCanvasContextMenu,
} from '../../src/MainStreetContextMenu';
import {
  createEventDeck,
  createStaffDeck,
  getBusinessTemplates,
  getUpgradeTemplates,
  type BusinessCard,
  type StaffCard,
  type UpgradeCard,
} from '../../src/MainStreetCards';

const GAME_W = 1280;
const GAME_H = 720;
const TUTORIAL_SKIPPED = JSON.stringify({
  schemaVersion: 1,
  status: 'skipped',
  completedAt: null,
  lastStepId: null,
});

type Scene = Phaser.Scene & Record<string, any>;

/** Seed the tutorial-skipped state so no boot modal blocks hit-testing. */
function seedSkippedTutorial(): void {
  try {
    localStorage.clear();
    localStorage.setItem(TUTORIAL_STATE_STORAGE_KEY, TUTORIAL_SKIPPED);
  } catch {
    /* storage unavailable in some browser profiles */
  }
}

async function bootGame(): Promise<Phaser.Game> {
  seedSkippedTutorial();

  let container = document.getElementById('game-container');
  if (container) container.remove();
  container = document.createElement('div');
  container.id = 'game-container';
  document.body.appendChild(container);

  const { createMainStreetGame } = await import('../../src/createMainStreetGame');
  const game = createMainStreetGame({
    type: Phaser.CANVAS,
    parent: 'game-container',
    width: GAME_W,
    height: GAME_H,
  });
  await waitForScene(game, 'MainStreetScene');
  const scene = game.scene.getScene('MainStreetScene') as Scene;
  if (scene.settingsPanel) scene.settingsPanel._reducedMotion = true;
  await dismissBootModals(scene);
  await waitForBootSettled(scene);
  return game;
}

/**
 * Wait until the boot flow (deferred start + SVG prewarm refresh) has settled.
 *
 * Boot can rebuild the market and reset daily actions shortly after the scene
 * becomes active; seeding state before that races the rebuild. Require three
 * consecutive identical signatures so a late start cannot overwrite a seed.
 */
async function waitForBootSettled(scene: Scene): Promise<void> {
  const signature = (): string =>
    `${scene.uiPhase}|${scene.state.actionsRemaining}|${(scene.state.market?.cards ?? [])
      .map((c: any) => c.id)
      .join(',')}`;
  for (let i = 0; i < 40; i += 1) {
    const before = signature();
    await wait(300);
    if (signature() === before) {
      await wait(300);
      if (signature() === before) {
        await wait(300);
        if (signature() === before) return;
      }
    }
  }
}

function destroyGame(game: Phaser.Game | null): void {
  if (game) game.destroy(true, false);
  game = null;
  const container = document.getElementById('game-container');
  if (container) container.remove();
  try { localStorage.removeItem(TUTORIAL_STATE_STORAGE_KEY); } catch { /* ignore */ }
}

function getScene(game: Phaser.Game): Scene {
  return game.scene.getScene('MainStreetScene') as Scene;
}

/** Wait until the market row rendering has settled (no rebuild mid-gesture). */
async function waitForMarketSettled(scene: Scene): Promise<void> {
  const firstCard = (): Phaser.GameObjects.GameObject | undefined =>
    (scene.marketContainer?.list ?? []).find(
      (c: any) => c.name?.startsWith?.('ms-market-card-'),
    );
  for (let i = 0; i < 40; i += 1) {
    await wait(250);
    const now = firstCard();
    if (now === undefined) continue;
    await wait(250);
    if (firstCard() === now) return;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Dispatch a native DOM mouse event at canvas (world) coordinates. */
function dispatchMouse(
  type: 'mousedown' | 'mouseup' | 'mousemove' | 'contextmenu',
  worldX: number,
  worldY: number,
  button = 0,
  buttons = 0,
): boolean {
  const canvas = document.querySelector('#game-container canvas') as HTMLCanvasElement;
  expect(canvas).toBeTruthy();
  const rect = canvas.getBoundingClientRect();
  const clientX = rect.x + (worldX / GAME_W) * rect.width;
  const clientY = rect.y + (worldY / GAME_H) * rect.height;
  const event = new MouseEvent(type, {
    clientX,
    clientY,
    bubbles: true,
    cancelable: true,
    view: window,
    button,
    buttons,
  });
  return canvas.dispatchEvent(event);
}

/** True when a `contextmenu` on the game canvas was default-prevented. */
function canvasContextMenuPrevented(worldX = 10, worldY = 10): boolean {
  return dispatchMouse('contextmenu', worldX, worldY, 2, 2) === false;
}

/** A real secondary press/release at one point (no movement, so a click). */
async function secondaryClickAt(worldX: number, worldY: number): Promise<void> {
  dispatchMouse('mousedown', worldX, worldY, 2, 2);
  await wait(30);
  dispatchMouse('mouseup', worldX, worldY, 2, 0);
  await wait(30);
}

/** A real secondary press dragged beyond the click threshold, then released. */
async function secondaryDragAttemptAt(worldX: number, worldY: number): Promise<void> {
  dispatchMouse('mousedown', worldX, worldY, 2, 2);
  await wait(30);
  dispatchMouse('mousemove', worldX + 60, worldY + 60, 0, 2);
  await wait(30);
  dispatchMouse('mouseup', worldX + 60, worldY + 60, 2, 0);
  await wait(30);
}

/** True when both a real secondary click and a real secondary drag are inert. */
async function secondaryGestureAt(worldX: number, worldY: number): Promise<void> {
  await pumpFrames((globalThis as any).__CTX_GAME__ ?? null, 4);
  await secondaryClickAt(worldX, worldY);
  await secondaryDragAttemptAt(worldX, worldY);
}

const secondaryPointer = (): Record<string, unknown> => ({ button: 2, primaryDown: false });

function primaryPointer(x: number, y: number): Record<string, unknown> {
  return { button: 0, primaryDown: true, downX: x, downY: y, x, y };
}

/** Spy on a scene action without letting the real action mutate state. */
function spyNoop(object: any, method: string): any {
  return vi.spyOn(object, method).mockImplementation(() => undefined);
}

/** The interactive object inside a container (the thing a handler sits on). */
function tryInteractiveChild(container: Phaser.GameObjects.Container): Phaser.GameObjects.GameObject | null {
  const direct = (container.list ?? []).find((o: any) => o?.input?.enabled);
  if (direct) return direct;
  const scene = container.scene as any;
  return (scene?.input?._list ?? []).find(
    (o: any) => o?.parentContainer === container && o?.input?.enabled,
  ) ?? null;
}

function interactiveChild(container: Phaser.GameObjects.Container): Phaser.GameObjects.GameObject {
  const child = tryInteractiveChild(container);
  if (!child) throw new Error(`No interactive child in container ${container.name ?? '<unnamed>'}`);
  return child;
}

/** A real primary press/release at one point. */
async function primaryClickAt(worldX: number, worldY: number): Promise<void> {
  dispatchMouse('mousedown', worldX, worldY, 0, 1);
  await wait(30);
  dispatchMouse('mouseup', worldX, worldY, 0, 0);
  await wait(30);
}

/** State that no secondary gesture may change. */
function invariants(scene: Scene): Record<string, unknown> {
  return {
    actions: scene.state.actionsRemaining,
    coins: scene.state.resourceBank.coins,
    reputation: scene.state.resourceBank.reputation,
    handIds: (scene.state.hand ?? []).map((c: any) => c.id),
    marketIds: (scene.state.market?.cards ?? []).map((c: any) => c.id),
    streetIds: (scene.state.streetGrid ?? []).map((c: any) => c?.id ?? null),
    sold: [...(scene.state.soldSlots ?? [])],
    uiPhase: scene.uiPhase,
    selectedMarketId: scene.selectedMarketCardId ?? null,
    pendingHandIndex: scene.pendingHandIndex ?? null,
    overlayCount: (scene.overlayObjects ?? []).length,
    canUndo: scene.undoManager?.canUndo?.() ?? false,
    canRedo: scene.undoManager?.canRedo?.() ?? false,
    logCount: (scene.state.activityLog ?? []).length,
  };
}

function makeBusiness(id = 'ctx-biz', overrides: Partial<BusinessCard> = {}): BusinessCard {
  const tpl = getBusinessTemplates()[0];
  return {
    ...tpl,
    id,
    family: 'business',
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    appliedUpgrades: [],
    ...overrides,
  };
}

function makeUpgrade(id = 'ctx-upgrade', targetBusiness?: string): UpgradeCard {
  const tpl = getUpgradeTemplates()[0];
  return {
    ...tpl,
    id,
    family: 'upgrade',
    ...(targetBusiness ? { targetBusiness } : {}),
  };
}

function makeEvent(id = 'ctx-event'): any {
  return { ...createEventDeck(1)[0], id };
}

function makeStaff(id = 'ctx-staff'): StaffCard {
  return { ...createStaffDeck(1)[0], id };
}

/** Put three deterministic cards in the market row and re-render. */
function seedMarket(scene: Scene, cards: any[]): void {
  scene.state.market.cards = cards;
  scene.state.actionsRemaining = 5;
  scene.state.uiPhase = 'market';
  scene.state.phase = 'MarketPhase';
  scene.refreshAll();
}

/** Place a business card on a street slot and re-render. */
function seedStreet(
  scene: Scene,
  setup: { slot: number; id: string; sold?: boolean; ownerId?: number }[],
): void {
  scene.state.market.cards = [];
  scene.state.hand = [];
  for (let i = 0; i < scene.state.streetGrid.length; i += 1) {
    scene.state.streetGrid[i] = null;
    scene.state.soldSlots[i] = false;
  }
  for (const entry of setup) {
    scene.state.streetGrid[entry.slot] = makeBusiness(entry.id);
    if (entry.sold) scene.state.soldSlots[entry.slot] = true;
  }
  scene.state.ownerTaggedGrid = scene.state.streetGrid.map((card: any, index: number) => ({
    card,
    ownerId: card ? (setup.find((e) => e.slot === index)?.ownerId ?? 0) : null,
  }));
  scene.state.activePlayerId = 0;
  scene.state.actionsRemaining = 5;
  scene.state.uiPhase = 'market';
  scene.state.phase = 'MarketPhase';
  scene.refreshAll();
}

/** Put cards in the hand (and clear the street/market) and re-render. */
function seedHand(scene: Scene, cards: any[]): void {
  for (let i = 0; i < scene.state.streetGrid.length; i += 1) scene.state.streetGrid[i] = null;
  scene.state.market.cards = [];
  scene.state.hand = cards;
  scene.state.resourceBank.coins = 2000;
  scene.state.actionsRemaining = 5;
  scene.state.phase = 'MarketPhase';
  scene.state.uiPhase = 'market';
  scene.pendingHandIndex = null;
  scene.pendingHandJustMoved = false;
  scene.justMovedHandCardId = null;
  scene.justMovedUpgradeCardId = null;
  scene.refreshAll();
}

/** Present a staff applicant overlay. */
function seedApplicant(scene: Scene): StaffCard {
  const card: StaffCard = {
    ...makeStaff('ctx-applicant'),
    specializationSkillIds: ['skill-town-gossip'],
    ongoingCost: 100,
  };
  scene.state.streetGrid[0] = makeBusiness('ctx-applicant-biz');
  scene.state.actionsRemaining = 5;
  scene.state.phase = 'MarketPhase';
  scene.uiPhase = 'applicant';
  scene.pendingApplicant = { card, targetSlotIndex: 0 };
  scene.refreshAll();
  return card;
}

/** Find an applicant overlay button container by its label. */
function applicantButton(scene: Scene, label: string): Phaser.GameObjects.Container {
  const overlay = scene.applicantOverlayContainer as Phaser.GameObjects.Container;
  for (const child of overlay.list as Phaser.GameObjects.GameObject[]) {
    if (!(child instanceof Phaser.GameObjects.Container)) continue;
    const hasLabel = (child.list as Phaser.GameObjects.GameObject[]).some(
      (inner) => inner instanceof Phaser.GameObjects.Text && inner.text === label,
    );
    if (hasLabel) return child;
  }
  throw new Error(`Applicant button ${label} not found`);
}

/** The face-down Incident deck card container. */
function incidentDeckCard(scene: Scene): Phaser.GameObjects.Container {
  const container = (scene.incidentQueueContainer?.list ?? []).find(
    (o: any) => o instanceof Phaser.GameObjects.Container,
  ) as Phaser.GameObjects.Container | undefined;
  if (!container) throw new Error('Face-down Incident deck card not found');
  return container;
}

describe('right-button predicate and canvas suppression', () => {
  it('classifies primary, middle and secondary pointers from the shared predicate', () => {
    expect(isPrimaryButton({ button: 0 })).toBe(true);
    expect(isPrimaryButton({ button: 1 })).toBe(false);
    expect(isPrimaryButton({ button: 2 })).toBe(false);
    expect(isPrimaryButton(undefined)).toBe(true);
    expect(isPrimaryButton({ primaryDown: true })).toBe(true);
    expect(isPrimaryButton({ primaryDown: false })).toBe(false);

    expect(isSecondaryButton({ button: 2 })).toBe(true);
    expect(isSecondaryButton({ button: 0 })).toBe(false);
    expect(isSecondaryButton(undefined)).toBe(false);
    expect(isSecondaryButton({ primaryDown: false })).toBe(true);
  });

  it('suppresses contextmenu on the canvas only, once, and releases it', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    try {
      const first = suppressCanvasContextMenu(canvas);
      const second = suppressCanvasContextMenu(canvas);
      expect(isCanvasContextMenuSuppressed(canvas)).toBe(true);

      let onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(true);

      let onWindow = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      window.dispatchEvent(onWindow);
      expect(onWindow.defaultPrevented).toBe(false);

      // Releasing one of two references keeps suppression attached.
      first.release();
      onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(true);

      // Releasing the last reference removes the DOM listener.
      second.release();
      expect(isCanvasContextMenuSuppressed(canvas)).toBe(false);
      onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(false);
    } finally {
      canvas.remove();
    }
  });

  it('attach() is idempotent and destroy() releases every supplied listener', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    try {
      const controller = new ContextMenuSceneController();
      controller.attach(canvas);
      controller.attach(canvas);
      expect(controller.isAttached).toBe(true);
      expect(isCanvasContextMenuSuppressed(canvas)).toBe(true);

      controller.destroy();
      expect(controller.isAttached).toBe(false);
      expect(isCanvasContextMenuSuppressed(canvas)).toBe(false);

      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      canvas.remove();
    }
  });
});

describe('scene lifecycle: controller, suppression and restart', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  it('owns canvas suppression next to the tooltip manager and dismisses from refreshAll', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);

    expect(scene.contextMenuController).toBeTruthy();
    expect(scene.contextMenuController.isAttached).toBe(true);
    expect(canvasContextMenuPrevented()).toBe(true);

    const onWindow = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    window.dispatchEvent(onWindow);
    expect(onWindow.defaultPrevented).toBe(false);

    const dismiss = vi.spyOn(scene.contextMenuController, 'dismiss');
    scene.refreshAll();
    expect(dismiss).toHaveBeenCalled();
  });

  it('a scene restart releases the old listener and attaches exactly one new one', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const firstController = scene.contextMenuController;
    expect(firstController.isAttached).toBe(true);

    scene.scene.restart();
    await waitForScene(game, 'MainStreetScene');
    const restarted = getScene(game);
    await dismissBootModals(restarted);

    expect(firstController.isAttached).toBe(false);
    expect(restarted.contextMenuController).toBeTruthy();
    expect(restarted.contextMenuController).not.toBe(firstController);
    expect(restarted.contextMenuController.isAttached).toBe(true);
    expect(canvasContextMenuPrevented()).toBe(true);
  });
});

describe('secondary input is inert on every card surface', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  it('market business card: right-click and right-drag never select, buy or start a drag', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-market-biz');
    seedMarket(scene, [biz, makeEvent('ctx-market-event'), makeUpgrade('ctx-market-upgrade')]);
    await waitForMarketSettled(scene);

    const container = scene.marketContainer.getByName(`ms-market-card-${biz.id}`) as Phaser.GameObjects.Container;
    expect(container).toBeTruthy();

    const onClick = spyNoop(scene, 'onBusinessCardClick');
    const canPickUp = vi.spyOn(scene.msTurnController, 'canPickUpBusinessCard');
    const onDrop = vi.spyOn(scene.msTurnController, 'onDragDropBusiness');
    const before = invariants(scene);
    const origin = { x: container.x, y: container.y, depth: container.depth };

    await secondaryGestureAt(container.x, container.y);

    expect(invariants(scene)).toEqual(before);
    expect(onClick).not.toHaveBeenCalled();
    expect(canPickUp).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
    expect(container.x).toBe(origin.x);
    expect(container.y).toBe(origin.y);
    expect(container.depth).toBe(origin.depth);
    expect(canvasContextMenuPrevented(container.x, container.y)).toBe(true);

    // Direct gate check on the draggable container's release-click path.
    container.emit('pointerup', secondaryPointer());
    expect(onClick).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // Primary path is unchanged: a real left click selects and buys.
    await pumpFrames(game, 4);
    dispatchMouse('mousedown', container.x, container.y, 0, 1);
    await wait(30);
    dispatchMouse('mouseup', container.x, container.y, 0, 0);
    await waitForCondition(() => onClick.mock.calls.length > 0, { label: 'market buy click' });
    expect(onClick).toHaveBeenCalled();
  });

  it('market event and staff cards: right-click never selects or takes an action', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const event = makeEvent('ctx-market-event');
    const staff = makeStaff('ctx-market-staff');
    seedMarket(scene, [event, staff, makeBusiness('ctx-market-filler')]);
    await waitForMarketSettled(scene);

    const onEvent = spyNoop(scene, 'onEventCardClick');
    const onStaff = spyNoop(scene, 'onStaffCardClick');
    const before = invariants(scene);

    const eventContainer = scene.marketContainer.getByName(`ms-market-card-${event.id}`) as Phaser.GameObjects.Container;
    const staffContainer = scene.marketContainer.getByName(`ms-market-card-${staff.id}`) as Phaser.GameObjects.Container;
    expect(eventContainer).toBeTruthy();
    expect(staffContainer).toBeTruthy();
    await secondaryGestureAt(eventContainer.x, eventContainer.y);
    await secondaryGestureAt(staffContainer.x, staffContainer.y);

    expect(invariants(scene)).toEqual(before);
    expect(onEvent).not.toHaveBeenCalled();
    expect(onStaff).not.toHaveBeenCalled();

    // Direct gate check on the event card's click-only hit area.
    interactiveChild(eventContainer).emit('pointerdown', secondaryPointer());
    expect(onEvent).not.toHaveBeenCalled();
    expect(onStaff).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // Primary path is unchanged. Re-seed so the assertions run on the current
    // rendered cards (a prewarm refresh cannot leave a stale container).
    const event2 = makeEvent('ctx-market-event-primary');
    const staff2 = makeStaff('ctx-market-staff-primary');
    seedMarket(scene, [event2, staff2, makeBusiness('ctx-market-filler-primary')]);
    await waitForMarketSettled(scene);
    const eventContainer2 = scene.marketContainer.getByName(`ms-market-card-${event2.id}`) as Phaser.GameObjects.Container;
    const staffContainer2 = scene.marketContainer.getByName(`ms-market-card-${staff2.id}`) as Phaser.GameObjects.Container;
    expect(eventContainer2).toBeTruthy();
    expect(staffContainer2).toBeTruthy();
    await pumpFrames(game, 4);
    const eventHit2 = tryInteractiveChild(eventContainer2);
    const staffHit2 = tryInteractiveChild(staffContainer2);
    if (eventHit2) eventHit2.emit('pointerdown', primaryPointer(0, 0));
    else await primaryClickAt(eventContainer2.x, eventContainer2.y);
    if (staffHit2) staffHit2.emit('pointerdown', primaryPointer(0, 0));
    else await primaryClickAt(staffContainer2.x, staffContainer2.y);
    await waitForCondition(() => onEvent.mock.calls.length > 0, { label: 'market event primary click' });
    expect(onEvent).toHaveBeenCalled();
    await waitForCondition(() => onStaff.mock.calls.length > 0, { label: 'market staff primary click' });
    expect(onStaff).toHaveBeenCalled();
  });

  it('street owned, opponent and sold cards: right-click never sells or opens Manage Card', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedStreet(scene, [
      { slot: 0, id: 'ctx-street-owned', ownerId: 0 },
      { slot: 1, id: 'ctx-street-opponent', ownerId: 1 },
      { slot: 2, id: 'ctx-street-sold', ownerId: 0, sold: true },
    ]);
    await pumpFrames(game, 6);

    const onSell = spyNoop(scene, 'onSellCard');
    const before = invariants(scene);

    for (const slot of [0, 1, 2]) {
      const centre = scene.getStreetSlotCenter(slot) as { x: number; y: number };
      await secondaryGestureAt(centre.x, centre.y);
      expect(onSell).not.toHaveBeenCalled();
      expect(invariants(scene)).toEqual(before);
      expect(canvasContextMenuPrevented(centre.x, centre.y)).toBe(true);
    }

    // Direct gate check on the slot's interactive tooltip zone.
    const zone = scene.streetContainer.getByName('ms-business-slot-zone-0') as Phaser.GameObjects.Zone;
    expect(zone).toBeTruthy();
    zone.emit('pointerdown', secondaryPointer());
    expect(onSell).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // Primary path is unchanged: a left press offers the Manage Card dialog.
    zone.emit('pointerdown', primaryPointer(zone.x, zone.y));
    expect(onSell).toHaveBeenCalledWith(0);
  });

  it('hand business and upgrade cards: right-click never places, applies or drags', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-hand-biz');
    const upgrade = makeUpgrade('ctx-hand-upgrade');
    seedHand(scene, [biz, upgrade]);
    await pumpFrames(game, 6);

    const centres = scene.msRenderer.handView.getCardCenters() as Array<{ x: number; y: number }>;
    expect(centres.length).toBe(2);
    const sprites = scene.msRenderer.handView.getSprites() as Phaser.GameObjects.Container[];

    const onBusiness = spyNoop(scene, 'onHandBusinessCardClick');
    const onUpgrade = spyNoop(scene, 'onHandUpgradeCardClick');
    const canPickUp = vi.spyOn(scene.msTurnController, 'canPickUpHandCard');
    const onDrop = vi.spyOn(scene.msTurnController, 'onDragDropHandBusiness');
    const before = invariants(scene);

    await secondaryGestureAt(centres[0].x, centres[0].y);
    await secondaryGestureAt(centres[1].x, centres[1].y);

    expect(invariants(scene)).toEqual(before);
    expect(onBusiness).not.toHaveBeenCalled();
    expect(onUpgrade).not.toHaveBeenCalled();
    expect(canPickUp).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();

    // Direct gate check on the drag-threshold release-click handlers.
    sprites[0].emit('pointerup', secondaryPointer());
    sprites[1].emit('pointerup', secondaryPointer());
    expect(onBusiness).not.toHaveBeenCalled();
    expect(onUpgrade).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // Primary path is unchanged. Both actions are spied no-ops, so the two
    // real left clicks stay in the market phase and each reaches its handler.
    await pumpFrames(game, 4);
    await primaryClickAt(centres[0].x, centres[0].y);
    await primaryClickAt(centres[1].x, centres[1].y);
    await waitForCondition(
      () => onBusiness.mock.calls.length > 0 && onUpgrade.mock.calls.length > 0,
      { label: 'hand business and upgrade primary clicks' },
    );
    expect(onBusiness).toHaveBeenCalled();
    expect(onUpgrade).toHaveBeenCalled();
  });

  it('hand event card: right-click never selects the play/discard action bar', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const event = makeEvent('ctx-hand-event');
    seedHand(scene, [event]);
    await pumpFrames(game, 6);

    const [centre] = scene.msRenderer.handView.getCardCenters() as Array<{ x: number; y: number }>;
    const [sprite] = scene.msRenderer.handView.getSprites() as Phaser.GameObjects.Container[];
    const onEvent = spyNoop(scene, 'onHandEventCardClick');
    const before = invariants(scene);

    await secondaryGestureAt(centre.x, centre.y);
    expect(onEvent).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    interactiveChild(sprite).emit('pointerdown', secondaryPointer());
    expect(onEvent).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    interactiveChild(sprite).emit('pointerdown', primaryPointer(0, 0));
    expect(onEvent).toHaveBeenCalled();
  });

  it('Applicant card: right-click never hires or declines', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedApplicant(scene);
    await pumpFrames(game, 6);

    const overlay = scene.applicantOverlayContainer as Phaser.GameObjects.Container;
    expect(overlay).toBeTruthy();
    const onHire = spyNoop(scene, 'onHireApplicant');
    const onDecline = spyNoop(scene, 'onDeclineApplicant');
    const before = invariants(scene);

    // Real secondary gesture over the card's hover rect (hover-only surface).
    await secondaryGestureAt(overlay.x, overlay.y);
    expect(onHire).not.toHaveBeenCalled();
    expect(onDecline).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // The Hire / Decline buttons are gated too.
    const hireBg = applicantButton(scene, 'Hire').list[0] as Phaser.GameObjects.Rectangle;
    const declineBg = applicantButton(scene, 'Decline').list[0] as Phaser.GameObjects.Rectangle;
    hireBg.emit('pointerdown', secondaryPointer());
    declineBg.emit('pointerdown', secondaryPointer());
    expect(onHire).not.toHaveBeenCalled();
    expect(onDecline).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    // Primary path is unchanged.
    hireBg.emit('pointerdown', primaryPointer(0, 0));
    expect(onHire).toHaveBeenCalled();
  });

  it('Staff Pile: right-click never opens the Company Roster', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    scene.state.staffCards = [
      { ...makeStaff('ctx-mgmt-a'), employedAtSlot: undefined },
      { ...makeStaff('ctx-mgmt-b'), employedAtSlot: undefined },
    ];
    scene.state.actionsRemaining = 5;
    scene.refreshAll();
    await pumpFrames(game, 6);

    const hit = scene.staffPileHitArea as Phaser.GameObjects.Rectangle;
    expect(hit).toBeTruthy();
    const openRoster = spyNoop(scene, 'showCompanyRoster');
    const before = invariants(scene);

    await secondaryGestureAt(hit.x, hit.y);
    expect(openRoster).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    hit.emit('pointerdown', secondaryPointer());
    expect(openRoster).not.toHaveBeenCalled();
    expect(invariants(scene)).toEqual(before);

    hit.emit('pointerdown', primaryPointer(hit.x, hit.y));
    expect(openRoster).toHaveBeenCalled();
  });

  it('face-down Incident deck: right-click is inert and the native menu is suppressed', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    await pumpFrames(game, 6);

    const deck = incidentDeckCard(scene);
    const before = invariants(scene);

    await secondaryGestureAt(deck.x, deck.y);

    expect(invariants(scene)).toEqual(before);
    expect(canvasContextMenuPrevented(deck.x, deck.y)).toBe(true);
  });
});
