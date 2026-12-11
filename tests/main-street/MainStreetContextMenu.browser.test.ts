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
import { isPrimaryButton, isSecondaryButton } from '../../src/MainStreetContextMenu';
import { canPlaceFromHand } from '../../src/MainStreetEngineCommands';
import { layOffReputationCost } from '../../src/MainStreetRoster';
import { ContextMenuSceneController, computeContextMenuPosition, suppressCanvasContextMenu } from '@ui';
import {
  createEventDeck,
  createStaffDeck,
  getBusinessTemplates,
  getEventTemplates,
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

/**
 * The shared engine's DOM overlay root for the most recently created scene.
 *
 * Every `ContextMenuSceneController` appends exactly one `[role="menu"]` root
 * to `document.body`, in creation order, and removes it on `destroy()`. Several
 * tests share one page, so an earlier test's (or an earlier scene instance's)
 * root can still be present; the current scene's controller is the one created
 * last, so its root is the **last** node — never the first painted one, which
 * would read a stale menu's position and content.
 */
function menuRoot(): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll('[role="menu"]')) as HTMLElement[];
  return nodes[nodes.length - 1] ?? null;
}

/** Whether the overlay is currently painted. */
function menuIsVisible(): boolean {
  const root = menuRoot();
  return !!root && root.style.display !== 'none';
}

/** The painted detail lines, split back into their reading order. */
function menuDetailLines(): string[] {
  const detail = menuRoot()?.firstElementChild as HTMLElement | null;
  const text = detail?.textContent ?? '';
  return text ? text.split('\n') : [];
}

/** The clamped viewport position the overlay wrote. */
function menuPosition(): { left: number; top: number } {
  const root = menuRoot();
  return {
    left: Number.parseFloat(root?.style.left ?? 'NaN'),
    top: Number.parseFloat(root?.style.top ?? 'NaN'),
  };
}

/** Map game-resolution coordinates to viewport (client) coordinates. */
function worldToClient(worldX: number, worldY: number): { x: number; y: number } {
  const canvas = document.querySelector('#game-container canvas') as HTMLCanvasElement;
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.x + (worldX / GAME_W) * rect.width,
    y: rect.y + (worldY / GAME_H) * rect.height,
  };
}

/**
 * Assert the menu opened at the cursor, subject to the engine's viewport clamp.
 *
 * The expected top-left is computed with the shared placement helper from the
 * pointer's client coordinates and the menu's measured size — exactly what the
 * overlay does — so an off-by-coordinate wiring bug (wrong pointer, wrong
 * canvas mapping) fails here even when the menu would be clamped.
 */
function expectMenuAtCursor(client: { x: number; y: number }): void {
  const root = menuRoot();
  expect(root).toBeTruthy();
  const expected = computeContextMenuPosition({
    screenX: client.x,
    screenY: client.y,
    menuWidth: (root as HTMLElement).offsetWidth,
    menuHeight: (root as HTMLElement).offsetHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  const position = menuPosition();
  // Sub-2px tolerance absorbs the overlay's integer rounding and the
  // fractional canvas rect used to derive the world→client pointer position.
  expect(Math.abs(position.left - expected.x), 'menu left at cursor').toBeLessThanOrEqual(2);
  expect(Math.abs(position.top - expected.y), 'menu top at cursor').toBeLessThanOrEqual(2);
}

/** A real secondary press/release over a card face, then the menu settles. */
async function rightClickAt(game: Phaser.Game, worldX: number, worldY: number): Promise<void> {
  dispatchMouse('mousedown', worldX, worldY, 2, 2);
  await pumpFrames(game, 4);
  dispatchMouse('mouseup', worldX, worldY, 2, 0);
  await pumpFrames(game, 2);
}

/** Wait for the shared controller to report an open menu. */
async function waitForMenuOpen(scene: Scene): Promise<void> {
  await waitForCondition(() => scene.contextMenuController?.isOpen === true, {
    label: 'context menu open',
  });
}

/** Dismiss any open menu so the next surface starts from a clean overlay. */
function resetMenu(scene: Scene): void {
  scene.contextMenuController?.dismiss?.();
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

/** A non-purchasable Incident event card (details-only menu). */
function makeIncidentEvent(id = 'ctx-incident'): any {
  const tpl = getEventTemplates().find((t) => t.trigger === 'Incident');
  if (!tpl) throw new Error('No Incident event template');
  return { ...tpl, id };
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
  // `state.pendingApplicant` is the authoritative live state (the engine's
  // offer/accept/decline commands write it) and the scene's renderer mirrors
  // it; set both so the menu model, which re-reads live state at build time,
  // resolves the same card the overlay paints.
  const pending = { card, targetSlotIndex: 0 };
  (scene.state as { pendingApplicant?: typeof pending | null }).pendingApplicant = pending;
  scene.pendingApplicant = pending;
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

  it('suppresses contextmenu on the canvas only and releases it', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    try {
      const release = suppressCanvasContextMenu(canvas);

      let onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(true);

      const onWindow = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      window.dispatchEvent(onWindow);
      expect(onWindow.defaultPrevented).toBe(false);

      release();
      onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(false);
    } finally {
      canvas.remove();
    }
  });

  it('attach() re-attaches cleanly and destroy() releases the supplied listener', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    try {
      const controller = new ContextMenuSceneController({
        dismissTooltip: () => { /* no tooltip in the unit context */ },
        onAction: () => { /* no actions */ },
      });
      controller.attach(canvas);
      controller.attach(canvas);
      let onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(true);

      controller.destroy();
      onCanvas = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(onCanvas);
      expect(onCanvas.defaultPrevented).toBe(false);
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
    const destroySpy = vi.spyOn(firstController, 'destroy');

    scene.scene.restart();
    await waitForScene(game, 'MainStreetScene');
    const restarted = getScene(game);
    await dismissBootModals(restarted);

    // The old scene's SHUTDOWN released its controller (and its canvas
    // listener) while the restarted scene attached a fresh one.
    expect(destroySpy).toHaveBeenCalled();
    expect(restarted.contextMenuController).toBeTruthy();
    expect(restarted.contextMenuController).not.toBe(firstController);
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

  it('face-down Incident deck: right-click opens the menu but changes no state and the native menu is suppressed', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    await pumpFrames(game, 6);

    const deck = incidentDeckCard(scene);
    const before = invariants(scene);

    await secondaryGestureAt(deck.x, deck.y);

    // The deck's right-click slice (MS-0MX5AGL9L006YTPZ) opens a details-only
    // menu; that is presentation-only, so no game state may change.
    expect(invariants(scene)).toEqual(before);
    expect(canvasContextMenuPrevented(deck.x, deck.y)).toBe(true);
    resetMenu(scene);
  });
});

describe('context menu: open at cursor and dismissal (MS-0MX5AGHG7002E19K)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  it('opens at the cursor over market, street, hand, applicant and staff-pile surfaces', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);

    // ── Market row ───────────────────────────────────────────
    const biz = makeBusiness('ctx-open-market');
    seedMarket(scene, [biz, makeEvent('ctx-open-event'), makeUpgrade('ctx-open-upgrade')]);
    await waitForMarketSettled(scene);
    const marketContainer = scene.marketContainer.getByName(
      `ms-market-card-${biz.id}`,
    ) as Phaser.GameObjects.Container;
    expect(marketContainer).toBeTruthy();
    const marketClient = worldToClient(marketContainer.x, marketContainer.y);
    await rightClickAt(game, marketContainer.x, marketContainer.y);
    await waitForMenuOpen(scene);
    expect(menuIsVisible()).toBe(true);
    expect(menuDetailLines().join('\n')).toContain(biz.name);
    expectMenuAtCursor(marketClient);
    resetMenu(scene);

    // ── Street (owned, opponent-owned and sold all share one target shape) ──
    seedStreet(scene, [
      { slot: 0, id: 'ctx-open-owned', ownerId: 0 },
      { slot: 1, id: 'ctx-open-opponent', ownerId: 1 },
      { slot: 2, id: 'ctx-open-sold', ownerId: 0, sold: true },
    ]);
    await pumpFrames(game, 6);
    for (const slot of [0, 1, 2]) {
      const centre = scene.getStreetSlotCenter(slot) as { x: number; y: number };
      const client = worldToClient(centre.x, centre.y);
      resetMenu(scene);
      await pumpFrames(game, 1);
      expect(scene.contextMenuController.isOpen, `closed before street slot ${slot}`).toBe(false);
      await rightClickAt(game, centre.x, centre.y);
      await waitForMenuOpen(scene);
      expect(menuDetailLines().length, `street slot ${slot}`).toBeGreaterThan(0);
      expect(
        menuDetailLines().join('\n'),
        `street slot ${slot} detail (expected ${(scene.state.streetGrid[slot] as any)?.name})`,
      ).toContain((scene.state.streetGrid[slot] as any)?.name);
      expectMenuAtCursor(client);
      // Owned, not-sold cards offer Sell + Close (MS-0MX5AGJ9L000K3TO); sold
      // and opponent-owned cards stay details-only.
      expect(
        menuRoot()?.querySelectorAll('button').length ?? 0,
        `street slot ${slot} menu actions`,
      ).toBe(slot === 0 ? 2 : 0);
      resetMenu(scene);
    }

    // ── Hand (business, upgrade and event) ───────────────────
    // The hand action slice (MS-0MX5AGIOF0060C0G) makes these menus actionable:
    // every hand card offers at least Discard, so this is no longer details-only.
    seedHand(scene, [
      makeBusiness('ctx-open-hand-biz'),
      makeUpgrade('ctx-open-hand-upgrade'),
      makeEvent('ctx-open-hand-event'),
    ]);
    await pumpFrames(game, 6);
    const handCentres = scene.msRenderer.handView.getCardCenters() as Array<{ x: number; y: number }>;
    expect(handCentres.length).toBe(3);
    for (const centre of handCentres) {
      const client = worldToClient(centre.x, centre.y);
      await rightClickAt(game, centre.x, centre.y);
      await waitForMenuOpen(scene);
      expect(menuDetailLines().length).toBeGreaterThan(0);
      expectMenuAtCursor(client);
      const buttons = menuRoot()?.querySelectorAll('button') ?? [];
      expect(buttons.length, 'hand menu actions').toBeGreaterThan(0);
      expect(
        Array.from(buttons).some((b) => b.textContent === 'Discard'),
        'every hand card offers Discard',
      ).toBe(true);
      resetMenu(scene);
    }

    // ── Staff Applicant overlay card ─────────────────────────
    const applicant = seedApplicant(scene);
    await pumpFrames(game, 6);
    const overlay = scene.applicantOverlayContainer as Phaser.GameObjects.Container;
    expect(overlay).toBeTruthy();
    const applicantClient = worldToClient(overlay.x, overlay.y);
    await rightClickAt(game, overlay.x, overlay.y);
    await waitForMenuOpen(scene);
    expect(menuDetailLines().join('\n')).toContain(applicant.name);
    expectMenuAtCursor(applicantClient);
    resetMenu(scene);

    // ── Staff Pile (aggregate summary today) ─────────────────
    scene.state.staffCards = [
      { ...makeStaff('ctx-open-mgmt-a'), handSlotsAdded: 1, employedAtSlot: undefined },
      { ...makeStaff('ctx-open-mgmt-b'), actionsPerTurn: 1, employedAtSlot: undefined },
    ];
    scene.state.actionsRemaining = 5;
    scene.refreshAll();
    await pumpFrames(game, 6);
    const pileHit = scene.staffPileHitArea as Phaser.GameObjects.Rectangle;
    expect(pileHit).toBeTruthy();
    const pileClient = worldToClient(pileHit.x, pileHit.y);
    await rightClickAt(game, pileHit.x, pileHit.y);
    await waitForMenuOpen(scene);
    expect(menuDetailLines().join('\n')).toContain('Management Company Staff');
    expectMenuAtCursor(pileClient);
    resetMenu(scene);
  });

  it('clamps fully inside the viewport at all four screen edges', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const controller = scene.contextMenuController;
    const content = {
      detailLines: ['Card details line one', 'Card details line two', 'Card details line three'],
      actions: [],
    };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const points = [
      { x: 0, y: 0 },
      { x: viewport.width, y: 0 },
      { x: 0, y: viewport.height },
      { x: viewport.width, y: viewport.height },
    ];
    for (const point of points) {
      controller.show({
        content,
        screenX: point.x,
        screenY: point.y,
        target: { surface: 'incident-deck' },
      });
      expect(controller.isOpen).toBe(true);
      const root = menuRoot();
      expect(root).toBeTruthy();
      const rect = (root as HTMLElement).getBoundingClientRect();
      expect(rect.left, `left @ ${point.x},${point.y}`).toBeGreaterThanOrEqual(0);
      expect(rect.top, `top @ ${point.x},${point.y}`).toBeGreaterThanOrEqual(0);
      expect(rect.right, `right @ ${point.x},${point.y}`).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(rect.bottom, `bottom @ ${point.x},${point.y}`).toBeLessThanOrEqual(viewport.height + 0.5);
      controller.dismiss();
    }
  });

  it('dismisses without changing state on Escape, outside clicks, blur, hidden, repaint and target leaving play', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-dismiss');
    seedMarket(scene, [biz, makeEvent('ctx-dismiss-event'), makeUpgrade('ctx-dismiss-upgrade')]);
    await waitForMarketSettled(scene);
    const container = scene.marketContainer.getByName(
      `ms-market-card-${biz.id}`,
    ) as Phaser.GameObjects.Container;
    expect(container).toBeTruthy();

    const canUndoBefore = scene.undoManager?.canUndo?.() ?? false;
    const logCountBefore = (scene.state.activityLog ?? []).length;
    const reopen = async (): Promise<void> => {
      await rightClickAt(game, container.x, container.y);
      await waitForMenuOpen(scene);
      expect(scene.contextMenuController.isOpen).toBe(true);
    };

    // Escape.
    await reopen();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(scene.contextMenuController.isOpen).toBe(false);

    // Outside left click.
    await reopen();
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 2, clientY: 2 }));
    expect(scene.contextMenuController.isOpen).toBe(false);

    // Outside right click.
    await reopen();
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2, clientX: 2, clientY: 2 }));
    expect(scene.contextMenuController.isOpen).toBe(false);

    // Window blur.
    await reopen();
    window.dispatchEvent(new Event('blur'));
    expect(scene.contextMenuController.isOpen).toBe(false);

    // Document hidden.
    await reopen();
    const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(scene.contextMenuController.isOpen).toBe(false);
    if (hiddenDescriptor) Object.defineProperty(document, 'hidden', hiddenDescriptor);

    // Board repaint.
    await reopen();
    scene.refreshAll();
    expect(scene.contextMenuController.isOpen).toBe(false);

    // The target card leaving play (removed from state, then repainted).
    await reopen();
    scene.state.market.cards = scene.state.market.cards.filter(c => c.id !== biz.id);
    scene.refreshAll();
    expect(scene.contextMenuController.isOpen).toBe(false);

    // A dismissal is presentation-only: no undo step and no transcript entry.
    expect(scene.undoManager?.canUndo?.() ?? false).toBe(canUndoBefore);
    expect((scene.state.activityLog ?? []).length).toBe(logCountBefore);
  });
});

describe('market-row context menu actions (MS-0MX5AGI2W004EJ4H)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  /** Right-click a market card container and return its single action button. */
  async function openMarketMenu(scene: Scene, cardId: string): Promise<HTMLButtonElement> {
    const container = scene.marketContainer.getByName(
      `ms-market-card-${cardId}`,
    ) as Phaser.GameObjects.Container;
    expect(container, `market container for ${cardId}`).toBeTruthy();
    await rightClickAt(scene.game as Phaser.Game, container.x, container.y);
    await waitForMenuOpen(scene);
    const buttons = menuRoot()?.querySelectorAll('button') ?? [];
    expect(buttons.length, 'exactly one menu action').toBe(1);
    return buttons[0] as HTMLButtonElement;
  }

  /** Choose a painted menu entry with a real DOM click. */
  function clickMenuAction(button: HTMLButtonElement): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  it('business: Take to hand moves it to the hand with one undo step and a transcript entry', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-act-market-biz');
    seedMarket(scene, [biz, makeEvent('ctx-act-filler-event'), makeUpgrade('ctx-act-filler-upgrade')]);
    await waitForMarketSettled(scene);

    const undoBefore = scene.undoManager.undoSize;
    const logBefore = (scene.state.activityLog ?? []).length;

    const button = await openMarketMenu(scene, biz.id);
    expect(button.textContent).toBe('Take to hand');
    clickMenuAction(button);

    await waitForCondition(
      () => scene.state.hand?.some((c: any) => c.id === biz.id),
      { label: 'market business taken to hand' },
    );
    expect(scene.state.market.cards.some((c: any) => c.id === biz.id)).toBe(false);
    expect(scene.contextMenuController.isOpen).toBe(false);
    // Exactly one undo step and one transcript entry, identical to a click.
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    const log = scene.state.activityLog ?? [];
    expect(log.length).toBe(logBefore + 1);
    expect(log[log.length - 1].text).toContain('Moved');
    expect(log[log.length - 1].text).toContain(biz.name);
  });

  it('staff: Hire employs the staff card with the same undo step as a left click', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const staff = makeStaff('ctx-act-market-staff');
    seedMarket(scene, [staff, makeBusiness('ctx-act-staff-filler'), makeEvent('ctx-act-staff-event')]);
    await waitForMarketSettled(scene);

    const undoBefore = scene.undoManager.undoSize;
    const button = await openMarketMenu(scene, staff.id);
    expect(button.textContent).toBe('Hire');
    clickMenuAction(button);

    await waitForCondition(
      () => scene.state.staffCards?.some((c: any) => c.id === staff.id),
      { label: 'market staff hired' },
    );
    expect(scene.state.market.cards.some((c: any) => c.id === staff.id)).toBe(false);
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
  });

  it('Incident event: details-only, no action buttons and no state change', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const incident = makeIncidentEvent('ctx-act-incident');
    seedMarket(scene, [incident, makeBusiness('ctx-act-incident-filler'), makeEvent('ctx-act-incident-event')]);
    await waitForMarketSettled(scene);

    const container = scene.marketContainer.getByName(
      `ms-market-card-${incident.id}`,
    ) as Phaser.GameObjects.Container;
    expect(container).toBeTruthy();

    const before = invariants(scene);
    await rightClickAt(game, container.x, container.y);
    await waitForMenuOpen(scene);

    expect(menuDetailLines().join('\n')).toContain(incident.name);
    expect(menuRoot()?.querySelectorAll('button').length ?? 0).toBe(0);
    expect(invariants(scene)).toEqual(before);
    resetMenu(scene);
  });

  it('rejection feedback: a stale request shows the same refusal the click shows', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-act-stale-biz');
    seedMarket(scene, [biz, makeEvent('ctx-act-stale-event'), makeUpgrade('ctx-act-stale-upgrade')]);
    await waitForMarketSettled(scene);

    const undoBefore = scene.undoManager.undoSize;
    const button = await openMarketMenu(scene, biz.id);
    expect(button.textContent).toBe('Take to hand');

    // The daily budget is spent by another action while the menu is open, so
    // the request is stale by the time the entry is chosen. The menu
    // dispatches through the same seam the left click uses, so that seam's own
    // gate supplies the refusal — the menu neither silently no-ops nor
    // swallows the feedback.
    scene.state.actionsRemaining = 0;
    scene.lastFeedback = undefined;
    clickMenuAction(button);

    expect(String(scene.lastFeedback?.text ?? '')).toContain('No actions remaining');
    expect(scene.lastFeedback?.kind).toBe('error');
    // Nothing changed: the card is still in the market and no undo step landed.
    expect(scene.state.market.cards.some((c: any) => c.id === biz.id)).toBe(true);
    expect(scene.undoManager.undoSize).toBe(undoBefore);
  });

  it('dimmed upgrade: the menu repeats the hover blocking reason (parent AC1)', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const upgrade = makeUpgrade('ctx-act-dimmed-upgrade');
    seedMarket(scene, [upgrade, makeBusiness('ctx-act-dimmed-filler'), makeEvent('ctx-act-dimmed-event')]);
    // Spend the daily action budget so the market row dims. The upgrade then
    // states WHY it is unavailable on hover; the menu must repeat that line
    // verbatim instead of presenting a shorter, contradictory tooltip.
    scene.state.actionsRemaining = 0;
    scene.refreshAll();
    await waitForMarketSettled(scene);

    const container = scene.marketContainer.getByName(
      `ms-market-card-${upgrade.id}`,
    ) as Phaser.GameObjects.Container;
    expect(container).toBeTruthy();
    const before = invariants(scene);

    await rightClickAt(game, container.x, container.y);
    await waitForMenuOpen(scene);

    const text = menuDetailLines().join('\n');
    expect(text).toContain(upgrade.name);
    expect(text).toContain('No actions remaining this week');
    // Dimmed and action-less, so the menu is details-only.
    expect(menuRoot()?.querySelectorAll('button').length ?? 0).toBe(0);
    expect(invariants(scene)).toEqual(before);
    resetMenu(scene);
  });

  it('omits the action entirely when the hand is full (never disabled)', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-act-full-biz');
    seedMarket(scene, [biz, makeEvent('ctx-act-full-event'), makeUpgrade('ctx-act-full-upgrade')]);
    // Fill the hand so the move-to-hand seam would reject the press.
    scene.state.hand = [
      makeBusiness('ctx-act-hand-a'),
      makeBusiness('ctx-act-hand-b'),
      makeBusiness('ctx-act-hand-c'),
    ];
    scene.refreshAll();
    await waitForMarketSettled(scene);

    const container = scene.marketContainer.getByName(
      `ms-market-card-${biz.id}`,
    ) as Phaser.GameObjects.Container;
    expect(container).toBeTruthy();
    const before = invariants(scene);

    await rightClickAt(game, container.x, container.y);
    await waitForMenuOpen(scene);

    // Details-only: the illegal action is absent, not offered disabled.
    expect(menuRoot()?.querySelectorAll('button').length ?? 0).toBe(0);
    expect(menuDetailLines().join('\n')).toContain(biz.name);
    expect(invariants(scene)).toEqual(before);
    resetMenu(scene);
  });
});

describe('street card context menu actions (MS-0MX5AGJ9L000K3TO)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  /** Right-click a street slot and return its painted menu buttons. */
  async function openStreetMenu(
    scene: Scene,
    slotIndex: number,
  ): Promise<HTMLButtonElement[]> {
    const centre = scene.getStreetSlotCenter(slotIndex) as { x: number; y: number };
    await rightClickAt(scene.game as Phaser.Game, centre.x, centre.y);
    await waitForMenuOpen(scene);
    return Array.from(menuRoot()?.querySelectorAll('button') ?? []) as HTMLButtonElement[];
  }

  /** The painted menu entry whose visible label is `label`. */
  function menuButtonByLabel(buttons: HTMLButtonElement[], label: string): HTMLButtonElement {
    const button = buttons.find((b) => b.textContent === label);
    if (!button) {
      throw new Error(
        `No menu entry "${label}" (painted: ${buttons.map((b) => b.textContent).join(', ')})`,
      );
    }
    return button;
  }

  /** Choose a painted menu entry with a real DOM click. */
  function clickMenuAction(button: HTMLButtonElement): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  it('own card: Sell leaves a sold marker, one undo step, transcript and the demolition animation, without opening Manage Card', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedStreet(scene, [{ slot: 0, id: 'ctx-street-act-sell', ownerId: 0 }]);
    await pumpFrames(game, 6);

    const biz = scene.state.streetGrid[0] as BusinessCard;
    const undoBefore = scene.undoManager.undoSize;
    const logBefore = (scene.state.activityLog ?? []).length;
    const manageCard = spyNoop(scene, 'onSellCard');
    // Spy through: the shared seam must run, and the assertion proves the menu
    // action routed through the same seam the dialog button uses.
    const sellSpy = vi.spyOn(scene, 'sellStreetSlot');

    const buttons = await openStreetMenu(scene, 0);
    expect(buttons.map((b) => b.textContent)).toEqual(['Sell', 'Close']);
    clickMenuAction(menuButtonByLabel(buttons, 'Sell'));

    await waitForCondition(() => scene.state.soldSlots[0] === true, {
      label: 'street card sold',
    });
    // The card stays on the grid as an inert sold marker.
    expect((scene.state.streetGrid[0] as BusinessCard).id).toBe(biz.id);
    expect(scene.contextMenuController.isOpen).toBe(false);
    // Exactly one undo step and a transcript entry, identical to the dialog.
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    const log = scene.state.activityLog ?? [];
    expect(log.length).toBe(logBefore + 2); // command log + dialog-parity sold line
    expect(log[log.length - 1].text).toContain('Sold');
    expect(log[log.length - 1].text).toContain('coins');
    // No Manage Card dialog was opened by the click.
    expect(manageCard).not.toHaveBeenCalled();
    // The animation seam ran (both entry points share it).
    expect(sellSpy).toHaveBeenCalledWith(0);
  }, 30_000);

  it('own card: Close removes it, frees the slot and consumes exactly one action', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedStreet(scene, [{ slot: 1, id: 'ctx-street-act-close', ownerId: 0 }]);
    await pumpFrames(game, 6);

    const actionsBefore = scene.state.actionsRemaining;
    const undoBefore = scene.undoManager.undoSize;

    const buttons = await openStreetMenu(scene, 1);
    expect(buttons.map((b) => b.textContent)).toEqual(['Sell', 'Close']);
    // Prove the menu action routes through the same seam as the dialog button.
    const closeSpy = vi.spyOn(scene, 'closeStreetSlot');
    clickMenuAction(menuButtonByLabel(buttons, 'Close'));

    await waitForCondition(() => scene.state.streetGrid[1] === null, {
      label: 'street card closed',
    });
    expect(closeSpy).toHaveBeenCalledWith(1);
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.state.actionsRemaining).toBe(actionsBefore - 1);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    // The freed slot is placeable again: a hand business may be placed there.
    const replacement = makeBusiness('ctx-street-act-replacement');
    scene.state.hand = [replacement];
    expect(canPlaceFromHand(scene.state, 0, 1).legal).toBe(true);
  }, 30_000);

  it('with no actions left Close is omitted while Sell remains (never disabled)', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedStreet(scene, [{ slot: 0, id: 'ctx-street-act-no-actions', ownerId: 0 }]);
    scene.state.actionsRemaining = 0;
    scene.refreshAll();
    await pumpFrames(game, 6);

    const before = invariants(scene);
    const buttons = await openStreetMenu(scene, 0);
    expect(buttons.map((b) => b.textContent)).toEqual(['Sell']);
    expect(invariants(scene)).toEqual(before);
    resetMenu(scene);
  }, 30_000);

  it('sold and opponent-owned cards are details-only with no state change and no undo step', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedStreet(scene, [
      { slot: 0, id: 'ctx-street-act-sold', ownerId: 0, sold: true },
      { slot: 1, id: 'ctx-street-act-opponent', ownerId: 1 },
    ]);
    await pumpFrames(game, 6);

    const before = invariants(scene);
    for (const slot of [0, 1]) {
      const buttons = await openStreetMenu(scene, slot);
      expect(buttons.length, `street slot ${slot} buttons`).toBe(0);
      expect(menuDetailLines().length).toBeGreaterThan(0);
      resetMenu(scene);
    }
    expect(invariants(scene)).toEqual(before);
  }, 30_000);
});

describe('hand card context menu actions (MS-0MX5AGIOF0060C0G)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  /** Right-click a hand card and return its painted menu buttons. */
  async function openHandMenu(scene: Scene, handIndex: number): Promise<HTMLButtonElement[]> {
    const centres = scene.msRenderer.handView.getCardCenters() as Array<{ x: number; y: number }>;
    const centre = centres[handIndex];
    expect(centre, `hand centre ${handIndex}`).toBeTruthy();
    await rightClickAt(scene.game as Phaser.Game, centre.x, centre.y);
    await waitForMenuOpen(scene);
    return Array.from(menuRoot()?.querySelectorAll('button') ?? []) as HTMLButtonElement[];
  }

  /** The painted menu entry whose visible label is `label`. */
  function menuButtonByLabel(buttons: HTMLButtonElement[], label: string): HTMLButtonElement {
    const button = buttons.find((b) => b.textContent === label);
    if (!button) {
      throw new Error(
        `No menu entry "${label}" (painted: ${buttons.map((b) => b.textContent).join(', ')})`,
      );
    }
    return button;
  }

  /** Choose a painted menu entry with a real DOM click. */
  function clickMenuAction(button: HTMLButtonElement): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  /** Build an event card from a template id (deterministic flat effect). */
  function makeEventById(id: string): any {
    const tpl = getEventTemplates().find((e) => e.id === id);
    if (!tpl) throw new Error(`No event template with id ${id}`);
    return { ...tpl, id };
  }

  /** Seed a hand AND a street business (the upgrade flow needs both). */
  function seedHandAndStreet(
    scene: Scene,
    hand: any[],
    street: Array<{ slot: number; card: any }>,
  ): void {
    for (let i = 0; i < scene.state.streetGrid.length; i += 1) {
      scene.state.streetGrid[i] = null;
      scene.state.soldSlots[i] = false;
    }
    scene.state.market.cards = [];
    scene.state.hand = hand;
    for (const entry of street) scene.state.streetGrid[entry.slot] = entry.card;
    scene.state.resourceBank.coins = 5000;
    scene.state.actionsRemaining = 5;
    scene.state.phase = 'MarketPhase';
    scene.state.uiPhase = 'market';
    scene.pendingHandIndex = null;
    scene.pendingHandJustMoved = false;
    scene.justMovedHandCardId = null;
    scene.justMovedUpgradeCardId = null;
    scene.refreshAll();
  }

  it('hand business: Place at Slot 2 places it at slot 1 with one undo step and the placement log entry', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-hand-ctx-place');
    seedHand(scene, [biz]);
    await pumpFrames(game, 6);

    const undoBefore = scene.undoManager.undoSize;
    const logBefore = (scene.state.activityLog ?? []).length;

    const buttons = await openHandMenu(scene, 0);
    // One Place at Slot per legal empty slot plus Discard; labels are 1-based.
    expect(buttons.filter((b) => (b.textContent ?? '').startsWith('Place at Slot')).length)
      .toBeGreaterThan(0);
    clickMenuAction(menuButtonByLabel(buttons, 'Place at Slot 2'));

    await waitForCondition(
      () => (scene.state.streetGrid[1] as any)?.id === biz.id,
      { label: 'hand business placed at slot 1' },
    );
    expect(scene.state.hand.some((c: any) => c.id === biz.id)).toBe(false);
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    const log = scene.state.activityLog ?? [];
    expect(log.length).toBe(logBefore + 1);
    expect(log[log.length - 1].text).toContain(biz.name);
    expect(log[log.length - 1].text).toContain('from hand');
  });

  it('hand business: Discard removes the card with the discard log entry', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-hand-ctx-discard');
    seedHand(scene, [biz]);
    await pumpFrames(game, 6);

    const undoBefore = scene.undoManager.undoSize;
    const logBefore = (scene.state.activityLog ?? []).length;

    const buttons = await openHandMenu(scene, 0);
    clickMenuAction(menuButtonByLabel(buttons, 'Discard'));

    await waitForCondition(
      () => !(scene.state.hand ?? []).some((c: any) => c.id === biz.id),
      { label: 'hand business discarded' },
    );
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    const log = scene.state.activityLog ?? [];
    expect(log.length).toBe(logBefore + 1);
    expect(log[log.length - 1].text).toContain('Discarded');
    expect(log[log.length - 1].text).toContain(biz.name);
  });

  it('hand upgrade: Apply to <business> levels the business up', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const upgrade = makeUpgrade('ctx-hand-ctx-upgrade');
    const target = makeBusiness('ctx-hand-ctx-upgrade-target');
    expect(upgrade.targetBusiness).toBe(target.name);
    seedHandAndStreet(scene, [upgrade], [{ slot: 2, card: target }]);
    await pumpFrames(game, 6);

    const undoBefore = scene.undoManager.undoSize;
    const buttons = await openHandMenu(scene, 0);
    clickMenuAction(menuButtonByLabel(buttons, `Apply to ${target.name}`));

    await waitForCondition(
      () => ((scene.state.streetGrid[2] as any)?.level ?? 0) > 0
        || scene.state.hand.every((c: any) => c.id !== upgrade.id),
      { label: 'hand upgrade applied to business' },
    );
    expect(scene.state.hand.some((c: any) => c.id === upgrade.id)).toBe(false);
    expect((scene.state.streetGrid[2] as any)?.level ?? 0).toBeGreaterThan(0);
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
  });

  it('held Investment event: Play resolves the effect', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const event = makeEventById('evt-community-garden');
    seedHand(scene, [event]);
    await pumpFrames(game, 6);

    const undoBefore = scene.undoManager.undoSize;
    const buttons = await openHandMenu(scene, 0);
    clickMenuAction(menuButtonByLabel(buttons, 'Play'));

    await waitForCondition(
      () => !(scene.state.hand ?? []).some((c: any) => c.id === event.id),
      { label: 'held Investment event played' },
    );
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
  });

  it('right-click then Escape changes no selection, pending hand index or UI phase', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const biz = makeBusiness('ctx-hand-ctx-escape');
    seedHand(scene, [biz]);
    await pumpFrames(game, 6);

    const before = invariants(scene);
    await openHandMenu(scene, 0);
    expect(scene.contextMenuController.isOpen).toBe(true);
    // The right-click itself must not disturb the hand selection (AC6).
    expect(scene.pendingHandIndex).toBeNull();
    expect(scene.uiPhase).toBe('market');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(invariants(scene)).toEqual(before);
    expect(scene.pendingHandIndex).toBeNull();
    expect(scene.uiPhase).toBe('market');
  });
});

describe('applicant card context menu actions (MS-0MX5AGJYC008UZ3B)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  interface DecisionSnapshot {
    staff: number;
    actions: number;
    coins: number;
    reputation: number;
    undo: number;
    log: number;
  }

  function decisionSnapshot(scene: Scene): DecisionSnapshot {
    return {
      staff: scene.state.staffCards.length,
      actions: scene.state.actionsRemaining,
      coins: scene.state.resourceBank.coins,
      reputation: scene.state.resourceBank.reputation,
      undo: scene.undoManager.undoSize,
      log: (scene.state.activityLog ?? []).length,
    };
  }

  /** The observable outcome of an applicant decision, for parity comparison. */
  function decisionOutcome(scene: Scene, before: DecisionSnapshot): Record<string, unknown> {
    return {
      staffDelta: scene.state.staffCards.length - before.staff,
      actionsDelta: scene.state.actionsRemaining - before.actions,
      coinsDelta: scene.state.resourceBank.coins - before.coins,
      reputationDelta: scene.state.resourceBank.reputation - before.reputation,
      undoDelta: scene.undoManager.undoSize - before.undo,
      logDelta: (scene.state.activityLog ?? []).length - before.log,
      employedAtSlot: scene.state.staffCards.length === before.staff + 1
        ? (scene.state.staffCards[scene.state.staffCards.length - 1] as { employedAtSlot?: number })
          .employedAtSlot
        : null,
      enginePending: (scene.state as { pendingApplicant?: unknown }).pendingApplicant ?? null,
      scenePending: scene.pendingApplicant ?? null,
      uiPhase: scene.uiPhase,
      overlayPresent: Boolean(scene.applicantOverlayContainer),
    };
  }

  /** Wait until the engine and scene agree the applicant decision landed. */
  async function awaitApplicantDecision(scene: Scene): Promise<void> {
    await waitForCondition(
      () => (scene.state as { pendingApplicant?: unknown }).pendingApplicant == null
        && scene.pendingApplicant == null
        && scene.uiPhase === 'market',
      { label: 'applicant decision applied' },
    );
    await pumpFrames(scene.game as Phaser.Game, 4);
  }

  /** Right-click the applicant card and return its painted menu buttons. */
  async function openApplicantMenu(scene: Scene): Promise<HTMLButtonElement[]> {
    const overlay = scene.applicantOverlayContainer as Phaser.GameObjects.Container;
    expect(overlay, 'applicant overlay').toBeTruthy();
    await rightClickAt(scene.game as Phaser.Game, overlay.x, overlay.y);
    await waitForMenuOpen(scene);
    return Array.from(menuRoot()?.querySelectorAll('button') ?? []) as HTMLButtonElement[];
  }

  /** The painted menu entry whose visible label is `label`. */
  function menuButtonByLabel(buttons: HTMLButtonElement[], label: string): HTMLButtonElement {
    const button = buttons.find((b) => b.textContent === label);
    if (!button) {
      throw new Error(
        `No menu entry "${label}" (painted: ${buttons.map((b) => b.textContent).join(', ')})`,
      );
    }
    return button;
  }

  /** Choose a painted menu entry with a real DOM click. */
  function clickMenuAction(button: HTMLButtonElement): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  /** Seed a fresh applicant with an empty roster so both paths start alike. */
  async function seedFreshApplicant(scene: Scene): Promise<StaffCard> {
    scene.state.staffCards = [];
    const card = seedApplicant(scene);
    await pumpFrames(scene.game as Phaser.Game, 6);
    return card;
  }

  it('opens at the cursor with the tooltip details and Hire / Decline actions', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const card = await seedFreshApplicant(scene);

    const overlay = scene.applicantOverlayContainer as Phaser.GameObjects.Container;
    const client = worldToClient(overlay.x, overlay.y);
    const buttons = await openApplicantMenu(scene);

    expect(menuIsVisible()).toBe(true);
    expect(menuDetailLines().length).toBeGreaterThan(0);
    expect(menuDetailLines().join('\n')).toContain(card.name);
    expectMenuAtCursor(client);
    expect(buttons.map((b) => b.textContent)).toEqual(['Hire', 'Decline']);
    // Opening the menu changes nothing by itself.
    expect(scene.state.pendingApplicant).not.toBeNull();
    expect(scene.applicantOverlayContainer).toBeTruthy();
    resetMenu(scene);
  }, 30_000);

  it('Hire applies exactly the same outcome as the overlay button', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);

    // ── Menu-driven hire ─────────────────────────────────────
    await seedFreshApplicant(scene);
    const menuBefore = decisionSnapshot(scene);
    const menuSeam = vi.spyOn(scene, 'onHireApplicant');
    const buttons = await openApplicantMenu(scene);
    clickMenuAction(menuButtonByLabel(buttons, 'Hire'));
    await awaitApplicantDecision(scene);
    expect(menuSeam).toHaveBeenCalledTimes(1);
    const menuOutcome = decisionOutcome(scene, menuBefore);
    menuSeam.mockRestore();

    // Employed at the applicant's target slot, action-free and free of charge.
    expect(menuOutcome.staffDelta).toBe(1);
    expect(menuOutcome.employedAtSlot).toBe(0);
    expect(menuOutcome.actionsDelta).toBe(0);
    expect(menuOutcome.coinsDelta).toBe(0);
    expect(menuOutcome.overlayPresent).toBe(false);
    expect(scene.contextMenuController.isOpen).toBe(false);

    // ── Button-driven hire (the unchanged entry point) ───────
    await seedFreshApplicant(scene);
    const buttonBefore = decisionSnapshot(scene);
    const buttonSeam = vi.spyOn(scene, 'onHireApplicant');
    const hireBg = applicantButton(scene, 'Hire').list[0] as Phaser.GameObjects.Rectangle;
    hireBg.emit('pointerdown', primaryPointer(0, 0));
    await awaitApplicantDecision(scene);
    expect(buttonSeam).toHaveBeenCalledTimes(1);
    const buttonOutcome = decisionOutcome(scene, buttonBefore);
    buttonSeam.mockRestore();

    // Identical state transition, undo step, transcript and animation result.
    expect(menuOutcome).toEqual(buttonOutcome);
  }, 30_000);

  it('Decline applies exactly the same outcome as the overlay button', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);

    // ── Menu-driven decline ──────────────────────────────────
    await seedFreshApplicant(scene);
    const menuBefore = decisionSnapshot(scene);
    const declineSeam = vi.spyOn(scene, 'onDeclineApplicant');
    const hireSeam = vi.spyOn(scene, 'onHireApplicant');
    const buttons = await openApplicantMenu(scene);
    clickMenuAction(menuButtonByLabel(buttons, 'Decline'));
    await awaitApplicantDecision(scene);
    expect(declineSeam).toHaveBeenCalledTimes(1);
    expect(hireSeam).not.toHaveBeenCalled();
    const menuOutcome = decisionOutcome(scene, menuBefore);
    declineSeam.mockRestore();
    hireSeam.mockRestore();

    // Decline is free and side-effect free.
    expect(menuOutcome.staffDelta).toBe(0);
    expect(menuOutcome.coinsDelta).toBe(0);
    expect(menuOutcome.reputationDelta).toBe(0);
    expect(menuOutcome.actionsDelta).toBe(0);
    expect(menuOutcome.overlayPresent).toBe(false);
    expect(scene.contextMenuController.isOpen).toBe(false);

    // ── Button-driven decline (the unchanged entry point) ────
    await seedFreshApplicant(scene);
    const buttonBefore = decisionSnapshot(scene);
    const buttonSeam = vi.spyOn(scene, 'onDeclineApplicant');
    const declineBg = applicantButton(scene, 'Decline').list[0] as Phaser.GameObjects.Rectangle;
    declineBg.emit('pointerdown', primaryPointer(0, 0));
    await awaitApplicantDecision(scene);
    expect(buttonSeam).toHaveBeenCalledTimes(1);
    const buttonOutcome = decisionOutcome(scene, buttonBefore);
    buttonSeam.mockRestore();

    expect(menuOutcome).toEqual(buttonOutcome);
  }, 30_000);
});

// ── Staff Pile member actions (MS-0MX5AGKLE0087H5E) ─────────

describe('Staff Pile member context menu (MS-0MX5AGKLE0087H5E)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  /** A management-company member (no employment) with the card-type marker. */
  function managementMember(id: string, name: string, ongoingCost: number): StaffCard {
    return {
      ...makeStaff(id),
      name,
      handSlotsAdded: 1,
      allowedBusinessTypes: [],
      specializationSkillIds: [],
      ongoingCost,
      employedAtSlot: undefined,
    };
  }

  /** The pile's per-member hit area for one live staff id. */
  function memberHit(scene: Scene, staffId: string): Phaser.GameObjects.Rectangle {
    const hit = (scene.staffPileMemberHitAreas ?? []).find(
      (candidate: Phaser.GameObjects.Rectangle) =>
        candidate.name === `ms-staff-pile-member-${staffId}`,
    );
    if (!hit) {
      const present = (scene.staffPileMemberHitAreas ?? []).map(
        (candidate: Phaser.GameObjects.Rectangle) => candidate.name,
      );
      throw new Error(`No pile hit area for ${staffId} (present: ${present.join(', ')})`);
    }
    return hit;
  }

  /**
   * Right-click one member face on its exposed left half.
   *
   * The fan overlaps by half a card, so the left half is the part of each face
   * not covered by the next (higher) face; the top-most face is uncovered as
   * well, so `x - 6` targets every member deterministically.
   */
  async function rightClickMember(scene: Scene, staffId: string): Promise<HTMLButtonElement[]> {
    const hit = memberHit(scene, staffId);
    await rightClickAt(scene.game as Phaser.Game, hit.x - 6, hit.y);
    await waitForMenuOpen(scene);
    return Array.from(menuRoot()?.querySelectorAll('button') ?? []) as HTMLButtonElement[];
  }

  function menuButtonByLabel(buttons: HTMLButtonElement[], label: string): HTMLButtonElement {
    const button = buttons.find((b) => b.textContent === label);
    if (!button) {
      throw new Error(
        `No menu entry "${label}" (painted: ${buttons.map((b) => b.textContent).join(', ')})`,
      );
    }
    return button;
  }

  function clickMenuAction(button: HTMLButtonElement): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  /** All overlay text objects (buttons and labels) currently painted. */
  function overlayTexts(scene: Scene): Phaser.GameObjects.Text[] {
    return (scene.overlayObjects ?? []).filter(
      (o: any) => typeof o?.text === 'string',
    ) as Phaser.GameObjects.Text[];
  }

  function overlayButton(scene: Scene, label: string): Phaser.GameObjects.Text {
    const button = overlayTexts(scene).find((o) => o.text === label);
    if (!button) {
      throw new Error(
        `Overlay button ${label} not found. Present: ${overlayTexts(scene).map((o) => o.text).join(', ')}`,
      );
    }
    return button;
  }

  it('right-click a member face opens that member\'s details and actions', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const alpha = managementMember('ctx-pile-a', 'Pile Alpha', 100);
    const beta = managementMember('ctx-pile-b', 'Pile Beta', 200);
    seedStreet(scene, [
      { slot: 0, id: 'ctx-pile-src' },
      { slot: 1, id: 'ctx-pile-dst' },
    ]);
    scene.state.staffCards = [alpha, beta];
    scene.state.actionsRemaining = 5;
    scene.state.uiPhase = 'market';
    scene.state.phase = 'MarketPhase';
    scene.refreshAll();
    await pumpFrames(game, 6);

    // ── Beta (the top-most, newest face) ─────────────────────
    const betaButtons = await rightClickMember(scene, beta.id);
    expect(menuIsVisible()).toBe(true);
    expect(menuDetailLines().join('\n')).toContain('Pile Beta');
    expect(menuDetailLines().join('\n')).not.toContain('Pile Alpha');
    // Management-company staff have no legal relocation destination, so the
    // member menu is Lay off + Open roster (never action-less, never disabled).
    expect(betaButtons.map((b) => b.textContent)).toEqual(['Lay off', 'Open roster']);
    resetMenu(scene);

    // ── Alpha (an earlier face) ──────────────────────────────
    const alphaButtons = await rightClickMember(scene, alpha.id);
    expect(menuDetailLines().join('\n')).toContain('Pile Alpha');
    expect(menuDetailLines().join('\n')).not.toContain('Pile Beta');
    expect(alphaButtons.map((b) => b.textContent)).toEqual(['Lay off', 'Open roster']);
    resetMenu(scene);

    // ── The band/badge keeps the aggregate summary (AC5) ─────
    const band = scene.staffPileHitArea as Phaser.GameObjects.Rectangle;
    await rightClickAt(game, band.x, band.y);
    await waitForMenuOpen(scene);
    expect(menuDetailLines().join('\n')).toContain('Management Company Staff');
    expect(menuDetailLines().join('\n')).toContain('Pile Alpha');
    expect(menuDetailLines().join('\n')).toContain('Pile Beta');
    expect(menuRoot()?.querySelectorAll('button').length ?? 0).toBe(0);
    resetMenu(scene);
  }, 30_000);

  it('Move to <business> relocates the member and charges exactly one action', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const member = managementMember('ctx-pile-move', 'Pile Mover', 0);
    seedStreet(scene, [
      { slot: 0, id: 'ctx-pile-move-src' },
      { slot: 1, id: 'ctx-pile-move-dst' },
    ]);
    scene.state.staffCards = [member];
    scene.state.actionsRemaining = 5;
    scene.state.uiPhase = 'market';
    scene.state.phase = 'MarketPhase';
    scene.uiPhase = 'market';
    scene.refreshAll();
    await pumpFrames(game, 6);

    // Paint the face while the member is still management-company, then make
    // it an employed relocation target from LIVE state without a repaint.
    // Management-company staff are never employed at a business (engine rule
    // MS-0MW3JXF6U00753LB), so this is the only way to drive the shared
    // relocation predicate through a real face press; the menu resolves the
    // member by live id at press time, exactly as it does in play.
    const hit = memberHit(scene, member.id);
    const live = scene.state.staffCards[0] as StaffCard;
    live.employedAtSlot = 0;
    (scene.state.streetGrid[0] as BusinessCard).employedStaff = [live];
    const actionsBefore = scene.state.actionsRemaining;
    const undoBefore = scene.undoManager.undoSize;
    const destination = scene.state.streetGrid[1] as BusinessCard;

    const buttons = await rightClickMember(scene, member.id);
    expect(buttons.map((b) => b.textContent)).toEqual([
      `Move to ${destination.name}`,
      'Lay off',
      'Open roster',
    ]);
    clickMenuAction(menuButtonByLabel(buttons, `Move to ${destination.name}`));

    await waitForCondition(() => (scene.state.staffCards[0] as StaffCard)?.employedAtSlot === 1, {
      label: 'pile member relocated',
    });
    expect(scene.state.actionsRemaining).toBe(actionsBefore - 1);
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    expect(scene.contextMenuController.isOpen).toBe(false);
  }, 30_000);

  it('Lay off shows the quoted confirm; Cancel changes nothing and Confirm executes', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const member = managementMember('ctx-pile-layoff', 'Pile Layoff', 150);
    seedStreet(scene, [{ slot: 0, id: 'ctx-pile-layoff-src' }]);
    scene.state.staffCards = [member];
    scene.state.resourceBank.coins = 1000;
    scene.state.resourceBank.reputation = 1000;
    scene.state.actionsRemaining = 5;
    scene.state.uiPhase = 'market';
    scene.state.phase = 'MarketPhase';
    scene.refreshAll();
    await pumpFrames(game, 6);

    // ── Cancel: quoted confirm, no state change ──────────────
    const undoBefore = scene.undoManager.undoSize;
    let buttons = await rightClickMember(scene, member.id);
    clickMenuAction(menuButtonByLabel(buttons, 'Lay off'));
    await pumpFrames(game, 2);
    const confirmText = overlayTexts(scene).map((o) => o.text).join('\n');
    expect(confirmText).toContain('Lay off Pile Layoff?');
    expect(confirmText).toContain("One turn's salary:");
    expect(confirmText).toContain('Reputation:');
    expect(overlayTexts(scene).map((o) => o.text)).toContain('[ Confirm ]');
    expect(overlayTexts(scene).map((o) => o.text)).toContain('[ Cancel ]');
    overlayButton(scene, '[ Cancel ]').emit('pointerdown');
    await pumpFrames(game, 2);
    expect(scene.state.staffCards.some((m: StaffCard) => m.id === member.id)).toBe(true);
    expect(scene.state.resourceBank.coins).toBe(1000);
    expect(scene.state.resourceBank.reputation).toBe(1000);
    expect(scene.undoManager.undoSize).toBe(undoBefore);

    // ── Confirm: the quoted transition runs, through the undo manager ──
    buttons = await rightClickMember(scene, member.id);
    clickMenuAction(menuButtonByLabel(buttons, 'Lay off'));
    await pumpFrames(game, 2);
    overlayButton(scene, '[ Confirm ]').emit('pointerdown');
    await waitForCondition(
      () => !scene.state.staffCards.some((m: StaffCard) => m.id === member.id),
      { label: 'pile member laid off' },
    );
    expect(scene.state.resourceBank.coins).toBe(1000 - 150);
    expect(scene.state.resourceBank.reputation).toBe(1000 - layOffReputationCost(150));
    expect(scene.undoManager.undoSize).toBe(undoBefore + 1);
    expect(
      (scene.state.activityLog ?? []).some((line: { text?: string }) =>
        (line.text ?? '').includes('Laid off Pile Layoff'),
      ),
    ).toBe(true);
    // The pile is rebuilt without the member and the context menu is closed.
    expect((scene.staffPileMemberHitAreas ?? []).length).toBe(0);
    expect(scene.contextMenuController.isOpen).toBe(false);
  }, 30_000);

  it('Open roster and a left-click on a member face share the roster hand-off', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    const member = managementMember('ctx-pile-roster', 'Pile Roster', 100);
    seedStreet(scene, [{ slot: 0, id: 'ctx-pile-roster-src' }]);
    scene.state.staffCards = [member];
    scene.state.actionsRemaining = 5;
    scene.state.uiPhase = 'market';
    scene.state.phase = 'MarketPhase';
    scene.refreshAll();
    await pumpFrames(game, 6);

    const openRoster = spyNoop(scene, 'showCompanyRoster');

    // Right-click the member face: the menu never opens the roster.
    const buttons = await rightClickMember(scene, member.id);
    expect(openRoster).not.toHaveBeenCalled();
    clickMenuAction(menuButtonByLabel(buttons, 'Open roster'));
    await pumpFrames(game, 2);
    expect(openRoster).toHaveBeenCalledTimes(1);
    expect(scene.contextMenuController.isOpen).toBe(false);

    // A left-click on the same face still opens the roster (AC5).
    const hit = memberHit(scene, member.id);
    hit.emit('pointerdown', primaryPointer(hit.x, hit.y));
    expect(openRoster).toHaveBeenCalledTimes(2);
  }, 30_000);
});

// ── Face-down Incident deck summary (MS-0MX5AGL9L006YTPZ) ──

/**
 * The face-down deck's right-click menu.
 *
 * The deck is a hidden pool: its menu may only report the remaining count. The
 * specs here drive real secondary-button DOM events over the deck back and pin
 * the details-only contract (no buttons, no undo step, no transcript entry),
 * every dismissal path and that a shrunk deck reports the new count — so a
 * future "helpful" reveal of an incident's name, effect or type fails loudly.
 */
describe('face-down Incident deck context menu (MS-0MX5AGL9L006YTPZ)', () => {
  let game: Phaser.Game | null = null;

  afterEach(() => {
    destroyGame(game);
    game = null;
    delete (globalThis as any).__CTX_GAME__;
  });

  /** The deck back's hit area (covers the drawn card back). */
  function deckHitArea(scene: Scene): Phaser.GameObjects.Rectangle {
    const hit = scene.incidentQueueContainer?.getByName?.(
      'ms-incident-deck-hit',
    ) as Phaser.GameObjects.Rectangle | undefined;
    if (!hit) throw new Error('Face-down Incident deck hit area not found');
    return hit;
  }

  /** Seed the face-down deck with `size` distinct incidents and repaint. */
  function seedIncidentDeck(scene: Scene, size: number): void {
    scene.state.incidentDeck = Array.from({ length: size }, (_, index) =>
      makeIncidentEvent(`ctx-deck-${index}`),
    );
    scene.refreshAll();
  }

  const NEUTRAL_LINES = (count: number): string[] => [
    'Incident deck',
    `Remaining: ${count} card${count === 1 ? '' : 's'}`,
    'Incidents stay hidden until they resolve — nothing about them is shown here.',
  ];

  it('opens a neutral details-only menu at the cursor with the remaining count', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedIncidentDeck(scene, 7);
    await pumpFrames(game, 6);

    const hit = deckHitArea(scene);
    const client = worldToClient(hit.x, hit.y);
    const canUndoBefore = scene.undoManager?.canUndo?.() ?? false;
    const logCountBefore = (scene.state.activityLog ?? []).length;
    const before = invariants(scene);

    await rightClickAt(game, hit.x, hit.y);
    await waitForMenuOpen(scene);

    expect(menuIsVisible()).toBe(true);
    expectMenuAtCursor(client);
    expect(menuDetailLines()).toEqual(NEUTRAL_LINES(7));
    // Details-only: zero action buttons, so no incident content can leak.
    expect(menuRoot()?.querySelectorAll('button').length ?? 0).toBe(0);
    // Presentation only: the deck keeps its size, no undo step, no transcript
    // entry and no state change at all.
    expect(scene.state.incidentDeck).toHaveLength(7);
    expect(invariants(scene)).toEqual(before);
    expect(scene.undoManager?.canUndo?.() ?? false).toBe(canUndoBefore);
    expect((scene.state.activityLog ?? []).length).toBe(logCountBefore);
    // The native browser menu stays suppressed over the deck back (AC7).
    expect(canvasContextMenuPrevented(hit.x, hit.y)).toBe(true);
    resetMenu(scene);
  }, 30_000);

  it('dismisses on Escape and an outside click, and a left-click on the deck does nothing', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedIncidentDeck(scene, 3);
    await pumpFrames(game, 6);

    const hit = deckHitArea(scene);
    const before = invariants(scene);

    // Escape.
    await rightClickAt(game, hit.x, hit.y);
    await waitForMenuOpen(scene);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(scene.contextMenuController.isOpen).toBe(false);

    // Outside left click.
    await rightClickAt(game, hit.x, hit.y);
    await waitForMenuOpen(scene);
    document.body.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 2, clientY: 2 }),
    );
    expect(scene.contextMenuController.isOpen).toBe(false);

    // There is no primary-button behaviour on the deck today: a left press
    // changes no state and never opens the menu.
    hit.emit('pointerdown', primaryPointer(hit.x, hit.y));
    expect(scene.contextMenuController.isOpen).toBe(false);
    expect(invariants(scene)).toEqual(before);
  }, 30_000);

  it('reports the new count after an incident resolves and the deck shrinks', async () => {
    game = await bootGame();
    (globalThis as any).__CTX_GAME__ = game;
    const scene = getScene(game);
    seedIncidentDeck(scene, 5);
    await pumpFrames(game, 6);

    const hit = deckHitArea(scene);
    await rightClickAt(game, hit.x, hit.y);
    await waitForMenuOpen(scene);
    expect(menuDetailLines()).toEqual(NEUTRAL_LINES(5));
    resetMenu(scene);

    // An incident resolves at end of turn: the front card leaves the deck and
    // the board repaints (which also dismisses the menu).
    scene.state.incidentDeck = scene.state.incidentDeck.slice(1);
    scene.refreshAll();
    await pumpFrames(game, 6);

    await rightClickAt(game, hit.x, hit.y);
    await waitForMenuOpen(scene);
    expect(menuDetailLines()).toEqual(NEUTRAL_LINES(4));
    resetMenu(scene);
  }, 30_000);
});
