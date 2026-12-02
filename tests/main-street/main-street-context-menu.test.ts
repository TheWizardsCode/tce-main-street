/**
 * Main Street: renderer-free context-menu model tests
 * (MS-0MX5AGHG7002E19K).
 *
 * The menu model is pure data: a {@link ContextMenuTarget} (event-time
 * indices, never card references) plus the live state produce the engine's
 * `{ detailLines, actions }` content. These specs pin:
 *
 * - detail reuse: each surface's lines equal the hover tooltip for that exact
 *   card instance, because both go through one composition source
 *   (`buildCardTooltipInfo` / `buildStreetBusinessTooltipInfo` /
 *   `buildStaffPileTooltip`);
 * - target resolution: indices re-read the live state at build time, so a
 *   shifted board can never feed the menu stale content;
 * - the details-only contract: every surface returns an empty action list.
 *
 * @module tests/main-street/main-street-context-menu
 */

import { describe, it, expect } from 'vitest';

import {
  buildCardContextMenu,
  tooltipDetailLines,
  resolvePointerScreenPoint,
  type ContextMenuTarget,
} from '../../src/MainStreetContextMenu';
import {
  buildCardTooltipInfo,
  formatSoldCardTooltip,
} from '../../src/MainStreetFormatting';
import {
  buildStaffPileTooltip,
  buildStreetBusinessTooltipInfo,
} from '../../src/scenes/MainStreetHudTooltips';
import { setupMainStreetGame } from '../../src/MainStreetState';
import {
  createEventDeck,
  createStaffDeck,
  getBusinessTemplates,
  getCommunitySpaceTemplates,
  getUpgradeTemplates,
  type BusinessCard,
  type StaffCard,
  type UpgradeCard,
} from '../../src/MainStreetCards';

// ── Fixture helpers ──────────────────────────────────────────

function makeBusiness(id = 'ctx-biz', templateIndex = 0): BusinessCard {
  const tpl = getBusinessTemplates()[templateIndex];
  return {
    ...tpl,
    id,
    family: 'business',
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    appliedUpgrades: [],
  } as BusinessCard;
}

function makeUpgrade(id = 'ctx-upgrade'): UpgradeCard {
  const tpl = getUpgradeTemplates()[0];
  return { ...tpl, id, family: 'upgrade' };
}

function makeEvent(id = 'ctx-event') {
  return { ...createEventDeck(1, undefined, () => 0)[0], id };
}

function makeStaff(id = 'ctx-staff'): StaffCard {
  return { ...createStaffDeck(1)[0], id, employedAtSlot: undefined };
}

function baseState() {
  const state = setupMainStreetGame({});
  state.market.cards = [];
  state.hand = [];
  for (let i = 0; i < state.streetGrid.length; i += 1) {
    state.streetGrid[i] = null;
    state.soldSlots[i] = false;
  }
  state.staffCards = [];
  state.pendingApplicant = null;
  return state;
}

/** Assert the menu is details-only (empty action list) for a target. */
function expectDetailsOnly(target: ContextMenuTarget, state: ReturnType<typeof baseState>): void {
  const menu = buildCardContextMenu(target, state);
  expect(menu.actions).toEqual([]);
  expect(menu.detailLines.length).toBeGreaterThan(0);
}

// ── Detail reuse: menu lines == hover-tooltip lines ─────────

describe('detail reuse per surface (AC2)', () => {
  it('market business: equals buildCardTooltipInfo with includeEventDetail', () => {
    const state = baseState();
    const card = makeBusiness('ctx-market-biz');
    state.market.cards = [card, makeEvent('ctx-filler-a'), makeUpgrade('ctx-filler-b')];

    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const expected = buildCardTooltipInfo(card, state.config, { includeEventDetail: true }, { state });
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected);
    expectDetailsOnly(target, state);
  });

  it('market Investment event: includes the coin/rep detail lines', () => {
    const state = baseState();
    const event = makeEvent('ctx-market-event');
    // A board-independent event (the SpecificSynergy family intentionally
    // suppresses the raw coin/rep detail line).
    (event as { target?: string }).target = 'All';
    state.market.cards = [event];

    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const expected = buildCardTooltipInfo(event, state.config, { includeEventDetail: true }, { state });
    const lines = tooltipDetailLines(target, state);
    expect(lines.join('\n')).toBe(expected);
    expect(lines.some(line => line.startsWith('Coins:'))).toBe(true);
    expectDetailsOnly(target, state);
  });

  it('hand business: equals buildCardTooltipInfo with default options', () => {
    const state = baseState();
    const card = makeBusiness('ctx-hand-biz');
    state.hand = [card];

    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const expected = buildCardTooltipInfo(card, state.config, {}, { state });
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected);
    expectDetailsOnly(target, state);
  });

  it('hand upgrade and event: equal their hover tooltips', () => {
    const state = baseState();
    const upgrade = makeUpgrade('ctx-hand-upgrade');
    const event = makeEvent('ctx-hand-event');
    state.hand = [upgrade, event];

    const upgradeLines = tooltipDetailLines({ surface: 'hand', index: 0 }, state);
    expect(upgradeLines.join('\n')).toBe(
      buildCardTooltipInfo(upgrade, state.config, {}, { state }),
    );
    expect(tooltipDetailLines({ surface: 'hand', index: 1 }, state).join('\n')).toBe(
      buildCardTooltipInfo(event, state.config, {}, { state }),
    );
    // Hand-held events omit the coin/rep detail lines (event detail is a
    // market-row concern).
    expect(tooltipDetailLines({ surface: 'hand', index: 1 }, state).some(l => l.startsWith('Coins:'))).toBe(false);
    expectDetailsOnly({ surface: 'hand', index: 0 }, state);
    expectDetailsOnly({ surface: 'hand', index: 1 }, state);
  });

  it('street business: equals the extracted street composer the hover uses', () => {
    const state = baseState();
    state.streetGrid[2] = makeBusiness('ctx-street-biz');

    const target: ContextMenuTarget = { surface: 'street', slotIndex: 2 };
    const expected = buildStreetBusinessTooltipInfo(state, 2);
    expect(expected).not.toBeNull();
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected as string);
    // The composed lines include the effective income / synergy / level /
    // manage contract (AC2 wording).
    const text = tooltipDetailLines(target, state).join('\n');
    expect(text).toContain('Income:');
    expect(text).toContain('Synergy:');
    expect(text).toContain('Level:');
    expect(text).toContain('Click to manage:');
    expectDetailsOnly(target, state);
  });

  it('sold street card: equals the sold-card tooltip', () => {
    const state = baseState();
    const biz = makeBusiness('ctx-street-sold');
    state.streetGrid[1] = biz;
    state.soldSlots[1] = true;

    const target: ContextMenuTarget = { surface: 'street', slotIndex: 1 };
    expect(tooltipDetailLines(target, state).join('\n')).toBe(formatSoldCardTooltip(biz));
    expectDetailsOnly(target, state);
  });

  it('community-space street card: composes through the same street composer', () => {
    const state = baseState();
    const card = {
      ...getCommunitySpaceTemplates()[0],
      id: 'ctx-community',
      family: 'community-space' as const,
    } as unknown as BusinessCard;
    state.streetGrid[0] = card;

    const text = tooltipDetailLines({ surface: 'street', slotIndex: 0 }, state).join('\n');
    expect(text).toContain('Community Space:');
    expect(text).not.toContain('Business:');
    expectDetailsOnly({ surface: 'street', slotIndex: 0 }, state);
  });

  it('applicant overlay: equals the applicant card tooltip', () => {
    const state = baseState();
    const staff = makeStaff('ctx-applicant');
    state.streetGrid[0] = makeBusiness('ctx-applicant-biz');
    state.pendingApplicant = { card: staff, targetSlotIndex: 0 };

    const target: ContextMenuTarget = { surface: 'applicant' };
    const expected = buildCardTooltipInfo(staff, state.config, {}, { state });
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected);
    expectDetailsOnly(target, state);
  });

  it('staff pile: equals the aggregate pile tooltip', () => {
    const state = baseState();
    const mgmtStaff = { ...makeStaff('ctx-mgmt-a'), handSlotsAdded: 1, actionsPerTurn: 1 };
    state.staffCards = [mgmtStaff];

    const target: ContextMenuTarget = { surface: 'staff-pile', memberIndex: 0 };
    const expected = buildStaffPileTooltip(state);
    expect(expected).not.toBeNull();
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected as string);
    expectDetailsOnly(target, state);
  });

  it('face-down incident deck is declared but not opened by this slice', () => {
    const state = baseState();
    const menu = buildCardContextMenu({ surface: 'incident-deck' }, state);
    expect(menu.detailLines).toEqual([]);
    expect(menu.actions).toEqual([]);
  });
});

// ── Target resolution (AC3): live state, never paint-time ──

describe('event-time target resolution (AC3)', () => {
  it('an out-of-range or empty slot yields no stale detail lines', () => {
    const state = baseState();
    expect(tooltipDetailLines({ surface: 'market', slotIndex: 0 }, state)).toEqual([]);
    expect(tooltipDetailLines({ surface: 'street', slotIndex: 3 }, state)).toEqual([]);
    expect(tooltipDetailLines({ surface: 'hand', index: 5 }, state)).toEqual([]);
    expect(tooltipDetailLines({ surface: 'applicant' }, state)).toEqual([]);
    expect(tooltipDetailLines({ surface: 'staff-pile', memberIndex: 0 }, state)).toEqual([]);
  });

  it('re-reads live state: a market shift after a paint resolves to the new card', () => {
    const state = baseState();
    const first = makeBusiness('ctx-market-first', 0);
    state.market.cards = [first];

    const before = tooltipDetailLines({ surface: 'market', slotIndex: 0 }, state).join('\n');
    expect(before).toContain(first.name);

    // The board shifts: slot 0 now holds a different card.
    const second = makeBusiness('ctx-market-second', 1);
    state.market.cards = [second];
    const after = tooltipDetailLines({ surface: 'market', slotIndex: 0 }, state).join('\n');
    expect(after).toContain(second.name);
    expect(after).not.toContain(first.name);
  });

  it('a card leaving play resolves to an empty (details-hidden) menu', () => {
    const state = baseState();
    state.hand = [makeBusiness('ctx-hand-gone')];
    expect(tooltipDetailLines({ surface: 'hand', index: 0 }, state).length).toBeGreaterThan(0);

    state.hand = [];
    expect(tooltipDetailLines({ surface: 'hand', index: 0 }, state)).toEqual([]);
    expect(tooltipDetailLines({ surface: 'street', slotIndex: 0 }, state)).toEqual([]);
  });
});

// ── Details-only contract (AC1/AC9) ─────────────────────────

describe('details-only menus', () => {
  it('every in-scope surface returns an empty action list', () => {
    const state = baseState();
    const biz = makeBusiness('ctx-only-biz');
    const event = makeEvent('ctx-only-event');
    const upgrade = makeUpgrade('ctx-only-upgrade');
    const staff = makeStaff('ctx-only-staff');
    state.market.cards = [biz, event, upgrade, staff];
    state.hand = [biz, event, upgrade];
    state.streetGrid[0] = biz;
    const managing = { ...makeStaff('ctx-only-mgmt'), handSlotsAdded: 1 };
    state.staffCards = [managing];
    state.pendingApplicant = { card: staff, targetSlotIndex: 0 };

    const targets: ContextMenuTarget[] = [
      { surface: 'market', slotIndex: 0 },
      { surface: 'market', slotIndex: 1 },
      { surface: 'market', slotIndex: 2 },
      { surface: 'market', slotIndex: 3 },
      { surface: 'street', slotIndex: 0 },
      { surface: 'hand', index: 0 },
      { surface: 'hand', index: 1 },
      { surface: 'hand', index: 2 },
      { surface: 'applicant' },
      { surface: 'staff-pile', memberIndex: 0 },
    ];
    for (const target of targets) {
      expect(buildCardContextMenu(target, state).actions, target.surface).toEqual([]);
    }
  });

  it('detail lines are plain strings in reading order (newline split)', () => {
    const state = baseState();
    state.market.cards = [makeBusiness('ctx-lines')];
    const menu = buildCardContextMenu({ surface: 'market', slotIndex: 0 }, state);
    const expected = buildCardTooltipInfo(
      state.market.cards[0], state.config, { includeEventDetail: true }, { state },
    );
    expect(menu.detailLines).toEqual(expected.split('\n'));
    expect(menu.detailLines.length).toBeGreaterThan(1);
  });
});

// ── Shared renderer helper (AC4 pointer mapping) ────────────

describe('resolvePointerScreenPoint', () => {
  it('prefers the native DOM event client coordinates', () => {
    expect(resolvePointerScreenPoint({ state: baseState() }, {
      x: 64,
      y: 32,
      event: { clientX: 400, clientY: 300 },
    })).toEqual({ x: 400, y: 300 });
  });

  it('falls back to canvas-mapped coordinates for event-less pointers', () => {
    const state = baseState();
    const host = {
      state,
      game: { canvas: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 640, height: 360 }) } },
      scale: { width: 1280, height: 720 },
    };
    expect(resolvePointerScreenPoint(host, { button: 2, x: 640, y: 360 }))
      .toEqual({ x: 10 + 320, y: 20 + 180 });
  });

  it('returns the pointer position when nothing is resolvable', () => {
    const state = baseState();
    expect(resolvePointerScreenPoint({ state }, { button: 2, x: 12, y: 34 })).toEqual({ x: 12, y: 34 });
  });
});
