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
  dispatchContextMenuAction,
  marketActions,
  handActions,
  streetActions,
  applicantActions,
  tooltipDetailLines,
  resolvePointerScreenPoint,
  isMarketContextMenuAction,
  isHandContextMenuAction,
  isStreetContextMenuAction,
  isApplicantContextMenuAction,
  isStaffPileContextMenuAction,
  staffPileActions,
  staffPileMoveActionId,
  STAFF_PILE_LAY_OFF_ACTION_ID,
  STAFF_PILE_OPEN_ROSTER_ACTION_ID,
  STAFF_PILE_MOVE_ACTION_PREFIX,
  APPLICANT_DECLINE_ACTION_ID,
  APPLICANT_HIRE_ACTION_ID,
  HAND_APPLY_ACTION_PREFIX,
  HAND_DISCARD_ACTION_PREFIX,
  HAND_PLACE_ACTION_PREFIX,
  HAND_PLAY_ACTION_PREFIX,
  MARKET_HIRE_ACTION_ID,
  MARKET_TAKE_TO_HAND_ACTION_ID,
  STREET_CLOSE_ACTION_ID,
  STREET_SELL_ACTION_ID,
  type ApplicantContextMenuAction,
  type CardContextMenuDispatchHost,
  type ContextMenuTarget,
  type HandContextMenuAction,
  type StreetContextMenuAction,
  type StaffPileContextMenuAction,
} from '../../src/MainStreetContextMenu';
import { canHireStaffApplicant, canPlaceFromHand } from '../../src/MainStreetEngineCommands';
import { canSellBusiness, canCloseBusiness } from '../../src/MainStreetMarket';
import { canActiveSeatActOnSlot } from '../../src/MainStreetAdjacencyOwner';
import {
  buildCardTooltipInfo,
  formatSoldCardTooltip,
} from '../../src/MainStreetFormatting';
import {
  buildIncidentDeckSummaryLines,
  buildMarketCardTooltipInfo,
  buildStaffPileMemberTooltipInfo,
  buildStaffPileTooltip,
  buildStreetBusinessTooltipInfo,
} from '../../src/scenes/MainStreetHudTooltips';
import { setupMainStreetGame } from '../../src/MainStreetState';
import {
  createEventDeck,
  createStaffDeck,
  getBusinessTemplates,
  getCommunitySpaceTemplates,
  getEventTemplates,
  getUpgradeTemplates,
  type BusinessCard,
  type EventCard,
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

function makeEvent(id = 'ctx-event'): EventCard {
  return { ...createEventDeck(1, undefined, () => 0)[0], id };
}

function makeIncidentEvent(id = 'ctx-incident'): EventCard {
  const tpl = getEventTemplates().find((t) => t.trigger === 'Incident');
  if (!tpl) throw new Error('No Incident event template');
  return { ...tpl, id };
}

function makeCommunitySpace(id = 'ctx-community'): BusinessCard {
  return {
    ...getCommunitySpaceTemplates()[0],
    id,
    family: 'community-space',
  } as unknown as BusinessCard;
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
    // The detail lines still carry an action in this slice; the menu is not
    // details-only for a legal market business.
    expect(buildCardContextMenu(target, state).actions).toHaveLength(1);
  });

  it('market dimmed upgrade: equals the shared market composer, including its blocking reason', () => {
    const state = baseState();
    const upgrade = makeUpgrade('ctx-market-dimmed-upgrade');
    state.market.cards = [upgrade];
    // Dimmed state: the daily action budget is spent, so the market renderer
    // paints the "dimmed + reason" tooltip for this card.
    state.actionsRemaining = 0;

    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const hover = buildMarketCardTooltipInfo(state, 0);
    expect(hover).not.toBeNull();
    expect(hover as string).toContain('No actions remaining this week');
    // The menu must not drop the blocking reason the hover shows — one
    // composition source, one reachable state (parent AC1).
    expect(tooltipDetailLines(target, state).join('\n')).toBe(hover as string);
    expect(buildCardContextMenu(target, state).detailLines.join('\n')).toBe(hover as string);
    // The action list is empty in the dimmed state, so this is a
    // details-only menu whose details still match the hover.
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
  });

  it('market upgrade with actions left: no blocking reason in either surface', () => {
    const state = baseState();
    const upgrade = makeUpgrade('ctx-market-ready-upgrade');
    state.market.cards = [upgrade];
    state.actionsRemaining = 2;

    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const hover = buildMarketCardTooltipInfo(state, 0);
    expect(hover).not.toBeNull();
    expect(hover as string).not.toContain('No actions remaining');
    expect(tooltipDetailLines(target, state).join('\n')).toBe(hover as string);
    expect(buildCardContextMenu(target, state).actions.map(a => a.id))
      .toEqual([MARKET_TAKE_TO_HAND_ACTION_ID]);
  });

  it('market dimmed business: the shared composer adds no upgrade-only reason', () => {
    const state = baseState();
    const card = makeBusiness('ctx-market-dimmed-biz');
    state.market.cards = [card];
    state.actionsRemaining = 0;

    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const hover = buildMarketCardTooltipInfo(state, 0);
    expect(hover).not.toBeNull();
    expect(hover as string).not.toContain('No actions remaining');
    expect(tooltipDetailLines(target, state).join('\n')).toBe(hover as string);
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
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
    expect(buildCardContextMenu(target, state).actions.map(a => a.id))
      .toEqual([MARKET_TAKE_TO_HAND_ACTION_ID]);
  });

  it('hand business: equals buildCardTooltipInfo with default options', () => {
    const state = baseState();
    const card = makeBusiness('ctx-hand-biz');
    state.hand = [card];

    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const expected = buildCardTooltipInfo(card, state.config, {}, { state });
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected);
    // The detail lines still match the tooltip; hand actions are appended by
    // the hand-action slice (covered below).
    const menu = buildCardContextMenu(target, state);
    expect(menu.detailLines.join('\n')).toBe(expected);
    expect(menu.actions.some(a => a.kind === 'discard')).toBe(true);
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
    // Hand actions now exist; the detail lines still equal the hover tooltip.
    expect(buildCardContextMenu({ surface: 'hand', index: 0 }, state).actions.some(a => a.kind === 'discard')).toBe(true);
    expect(buildCardContextMenu({ surface: 'hand', index: 1 }, state).actions.some(a => a.kind === 'discard')).toBe(true);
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
    // Action lists are covered by the street action model tests below; this
    // suite pins the detail half only.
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
  });

  it('applicant overlay: equals the applicant card tooltip', () => {
    const state = baseState();
    const staff = makeStaff('ctx-applicant');
    state.streetGrid[0] = makeBusiness('ctx-applicant-biz');
    state.pendingApplicant = { card: staff, targetSlotIndex: 0 };

    const target: ContextMenuTarget = { surface: 'applicant' };
    const expected = buildCardTooltipInfo(staff, state.config, {}, { state });
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected);
    // The slice adds Hire/Decline alongside the same tooltip details.
    expect(applicantIds(target, state)).toEqual([
      APPLICANT_HIRE_ACTION_ID,
      APPLICANT_DECLINE_ACTION_ID,
    ]);
  });

  it('staff pile: equals the aggregate pile tooltip', () => {
    const state = baseState();
    const mgmtStaff = { ...makeStaff('ctx-mgmt-a'), handSlotsAdded: 1, actionsPerTurn: 1 };
    state.staffCards = [mgmtStaff];

    const target: ContextMenuTarget = { surface: 'staff-pile' };
    const expected = buildStaffPileTooltip(state);
    expect(expected).not.toBeNull();
    expect(tooltipDetailLines(target, state).join('\n')).toBe(expected as string);
    expectDetailsOnly(target, state);
  });

  it('face-down incident deck: a neutral, count-only summary (MS-0MX5AGL9L006YTPZ)', () => {
    const state = baseState();
    const menu = buildCardContextMenu({ surface: 'incident-deck' }, state);
    expect(menu.detailLines).toEqual(buildIncidentDeckSummaryLines(state));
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
    expect(tooltipDetailLines({ surface: 'staff-pile' }, state)).toEqual([]);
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

// ── Market-row action model (MS-0MX5AGI2W004EJ4H) ───────────

/** A state with one market row, a live action budget and a full purse. */
function marketState(cards: any[]): ReturnType<typeof baseState> {
  const state = baseState();
  state.market.cards = cards;
  state.actionsRemaining = 5;
  state.resourceBank.coins = 9999;
  state.hand = [];
  return state;
}

function fillHand(state: ReturnType<typeof baseState>): void {
  state.hand = [
    makeBusiness('ctx-hand-fill-a'),
    makeBusiness('ctx-hand-fill-b'),
    makeBusiness('ctx-hand-fill-c'),
  ];
  expect(state.hand.length).toBeGreaterThanOrEqual(state.maxHandSize);
}

/** Assert one live action with the given stable id and typed dispatch data. */
function expectSingleAction(
  target: ContextMenuTarget,
  state: ReturnType<typeof baseState>,
  expected: { id: string; label: string; kind: 'take-to-hand' | 'hire'; cardId: string },
): void {
  const actions = buildCardContextMenu(target, state).actions;
  expect(actions).toHaveLength(1);
  const [action] = actions;
  // The helper is only used for market descriptors; narrow first so the
  // union member's typed data is readable.
  expect(isMarketContextMenuAction(action)).toBe(true);
  if (!isMarketContextMenuAction(action)) return;
  expect(action.id).toBe(expected.id);
  expect(action.label).toBe(expected.label);
  expect(action.surface).toBe('market');
  expect(action.cardId).toBe(expected.cardId);
  expect(action.kind).toBe(expected.kind);
  // Offered actions are always live: illegal ones are omitted, never disabled.
  expect(action.enabled).not.toBe(false);
}

describe('market-row action model', () => {
  it('business and community-space offer exactly Take to hand', () => {
    const biz = makeBusiness('ctx-act-biz');
    const cs = makeCommunitySpace('ctx-act-cs');
    const state = marketState([biz, cs]);

    expectSingleAction({ surface: 'market', slotIndex: 0 }, state, {
      id: MARKET_TAKE_TO_HAND_ACTION_ID,
      label: 'Take to hand',
      kind: 'take-to-hand',
      cardId: biz.id,
    });
    expectSingleAction({ surface: 'market', slotIndex: 1 }, state, {
      id: MARKET_TAKE_TO_HAND_ACTION_ID,
      label: 'Take to hand',
      kind: 'take-to-hand',
      cardId: cs.id,
    });
  });

  it('upgrade offers exactly Take to hand', () => {
    const upgrade = makeUpgrade('ctx-act-upgrade');
    const state = marketState([upgrade]);
    expectSingleAction({ surface: 'market', slotIndex: 0 }, state, {
      id: MARKET_TAKE_TO_HAND_ACTION_ID,
      label: 'Take to hand',
      kind: 'take-to-hand',
      cardId: upgrade.id,
    });
  });

  it('Investment event offers exactly Take to hand', () => {
    const event = makeEvent('ctx-act-investment');
    expect(event.trigger).toBe('Investment');
    const state = marketState([event]);
    expectSingleAction({ surface: 'market', slotIndex: 0 }, state, {
      id: MARKET_TAKE_TO_HAND_ACTION_ID,
      label: 'Take to hand',
      kind: 'take-to-hand',
      cardId: event.id,
    });
  });

  it('staff offers exactly Hire', () => {
    const staff = makeStaff('ctx-act-staff');
    const state = marketState([staff]);
    expectSingleAction({ surface: 'market', slotIndex: 0 }, state, {
      id: MARKET_HIRE_ACTION_ID,
      label: 'Hire',
      kind: 'hire',
      cardId: staff.id,
    });
  });

  it('Incident event offers no actions (details-only)', () => {
    const incident = makeIncidentEvent('ctx-act-incident');
    expect(incident.trigger).toBe('Incident');
    const state = marketState([incident]);

    expect(marketActions({ surface: 'market', slotIndex: 0 }, state)).toEqual([]);
    const menu = buildCardContextMenu({ surface: 'market', slotIndex: 0 }, state);
    expect(menu.actions).toEqual([]);
    expect(menu.detailLines.length).toBeGreaterThan(0);
  });

  it('omits every action when the daily budget is spent', () => {
    const biz = makeBusiness('ctx-act-spent-biz');
    const upgrade = makeUpgrade('ctx-act-spent-upgrade');
    const event = makeEvent('ctx-act-spent-event');
    const staff = makeStaff('ctx-act-spent-staff');
    const state = marketState([biz, upgrade, event, staff]);
    state.actionsRemaining = 0;

    for (let slotIndex = 0; slotIndex < state.market.cards.length; slotIndex += 1) {
      expect(
        marketActions({ surface: 'market', slotIndex }, state),
        `market slot ${slotIndex}`,
      ).toEqual([]);
    }
  });

  it('omits take-to-hand when the hand is full but still hires staff', () => {
    const biz = makeBusiness('ctx-act-full-biz');
    const upgrade = makeUpgrade('ctx-act-full-upgrade');
    const event = makeEvent('ctx-act-full-event');
    const staff = makeStaff('ctx-act-full-staff');
    const state = marketState([biz, upgrade, event, staff]);
    fillHand(state);

    for (const slotIndex of [0, 1, 2]) {
      expect(
        marketActions({ surface: 'market', slotIndex }, state),
        `hand-bound market slot ${slotIndex}`,
      ).toEqual([]);
    }
    // Staff are hired into the row, not the hand, so a full hand is no bar.
    expect(marketActions({ surface: 'market', slotIndex: 3 }, state).map(a => a.id))
      .toEqual([MARKET_HIRE_ACTION_ID]);
  });

  it('omits Hire when unaffordable but keeps the free Take to hand', () => {
    const biz = makeBusiness('ctx-act-poor-biz');
    const staff = makeStaff('ctx-act-poor-staff');
    const state = marketState([biz, staff]);
    state.resourceBank.coins = 0;

    // Take to hand is free and the card's cost is paid later, so a coin
    // shortage must not hide it (that would be a new rule).
    expect(marketActions({ surface: 'market', slotIndex: 0 }, state).map(a => a.id))
      .toEqual([MARKET_TAKE_TO_HAND_ACTION_ID]);
    // Hire charges coins now, so an unaffordable hire is omitted.
    expect(marketActions({ surface: 'market', slotIndex: 1 }, state)).toEqual([]);
  });

  it('only surfaces without an action slice stay details-only', () => {
    const state = baseState();
    const biz = makeBusiness('ctx-only-biz');
    const event = makeEvent('ctx-only-event');
    const upgrade = makeUpgrade('ctx-only-upgrade');
    const staff = makeStaff('ctx-only-staff');
    state.market.cards = [biz, event, upgrade, staff];
    state.actionsRemaining = 5;
    state.streetGrid[0] = biz;
    const managing = { ...makeStaff('ctx-only-mgmt'), handSlotsAdded: 1 };
    state.staffCards = [managing];
    state.pendingApplicant = { card: staff, targetSlotIndex: 0 };

    // The action slices have landed for every actionable surface; the Staff
    // Pile's aggregate badge/band and the face-down Incident deck stay
    // details-only by design, so they are the details-only contract's guard.
    const targets: ContextMenuTarget[] = [
      { surface: 'staff-pile' },
      { surface: 'incident-deck' },
    ];
    for (const target of targets) {
      expect(buildCardContextMenu(target, state).actions, target.surface).toEqual([]);
    }
  });
});

// ── Face-down Incident deck summary (MS-0MX5AGL9L006YTPZ) ──

/** A deck of `size` distinct incident cards. */
function incidentDeckOf(size: number): EventCard[] {
  return Array.from({ length: size }, (_, index) => makeIncidentEvent(`ctx-deck-${index}`));
}

describe('face-down Incident deck summary (MS-0MX5AGL9L006YTPZ)', () => {
  it('reports the remaining count with the correct singular/plural for 0, 1 and many', () => {
    const state = baseState();
    const cases: Array<{ size: number; countLine: string }> = [
      { size: 0, countLine: 'Remaining: 0 cards' },
      { size: 1, countLine: 'Remaining: 1 card' },
      { size: 7, countLine: 'Remaining: 7 cards' },
    ];
    for (const { size, countLine } of cases) {
      state.incidentDeck = incidentDeckOf(size);
      const lines = tooltipDetailLines({ surface: 'incident-deck' }, state);
      expect(lines, `deck size ${size}`).toEqual([
        'Incident deck',
        countLine,
        'Incidents stay hidden until they resolve — nothing about them is shown here.',
      ]);
      // The menu and the hover summary share the one count-only composer.
      expect(
        buildCardContextMenu({ surface: 'incident-deck' }, state).detailLines,
        `menu lines at deck size ${size}`,
      ).toEqual(lines);
    }
  });

  it('contains no string from any card in the deck (name, effect, target or id)', () => {
    const state = baseState();
    state.incidentDeck = [
      { ...makeIncidentEvent('ctx-deck-a'), name: 'Bank Audit', effect: 'Lose 200 coins', trigger: 'Incident' },
      { ...makeIncidentEvent('ctx-deck-b'), name: 'Street Fire', effect: 'Lose 150 reputation', trigger: 'Incident' },
    ];
    const lines = tooltipDetailLines({ surface: 'incident-deck' }, state);
    const text = lines.join('\n');

    for (const card of state.incidentDeck) {
      expect(text).not.toContain(card.name);
      expect(text).not.toContain(card.effect);
      expect(text).not.toContain(card.target);
      expect(text).not.toContain(card.id);
    }
    // `trigger` is deliberately not asserted: every incident's trigger is the
    // literal "Incident", which is also the deck's own family label in the
    // neutral title — its presence is not a leak. The exact-lines assertion
    // below is what pins "no per-card trigger/type line".
    expect(lines).toHaveLength(3);
    expect(lines[0]).not.toMatch(/\d/);
    expect(lines[2]).not.toMatch(/\d/);
    expect(lines[1]).toBe('Remaining: 2 cards');
  });

  it('offers zero actions in every state and dispatch is an explicit no-op', () => {
    const state = baseState();
    const target: ContextMenuTarget = { surface: 'incident-deck' };
    const { host, calls } = dispatchHost(state);
    for (const size of [0, 1, 4]) {
      state.incidentDeck = incidentDeckOf(size);
      expect(buildCardContextMenu(target, state).actions, `deck size ${size}`).toEqual([]);
      // The deck menu has no action ids, so any descriptor is foreign to it.
      expect(
        dispatchContextMenuAction({ id: 'incident-deck-reveal', label: 'Reveal' }, target, host),
      ).toBeNull();
      expect(calls, `no seam invoked at deck size ${size}`).toEqual([]);
    }
  });
});

// ── Market action dispatch translation (AC4) ────────────────

function dispatchHost(state: ReturnType<typeof baseState>) {
  const calls: Array<Record<string, unknown>> = [];
  const host: CardContextMenuDispatchHost = {
    state,
    onBusinessCardClick: (card) => { calls.push({ seam: 'onBusinessCardClick', card }); },
    onUpgradeCardClick: (card) => { calls.push({ seam: 'onUpgradeCardClick', card }); },
    onEventCardClick: (card) => { calls.push({ seam: 'onEventCardClick', card }); },
    onStaffCardClick: (card) => { calls.push({ seam: 'onStaffCardClick', card }); },
    pendingHandIndex: null,
    pendingHandJustMoved: false,
    uiPhase: 'market',
    justMovedHandCardId: null,
    onSlotClick: (slotIndex) => { calls.push({ seam: 'onSlotClick', slotIndex }); },
    applyHandUpgradeToSlot: (handIndex, slotIndex) => {
      calls.push({ seam: 'applyHandUpgradeToSlot', handIndex, slotIndex });
    },
    onPlayHeldEvent: (handIndex) => { calls.push({ seam: 'onPlayHeldEvent', handIndex }); },
    onDiscardHandCard: (handIndex) => { calls.push({ seam: 'onDiscardHandCard', handIndex }); },
    sellStreetSlot: (slotIndex) => { calls.push({ seam: 'sellStreetSlot', slotIndex }); },
    closeStreetSlot: (slotIndex) => { calls.push({ seam: 'closeStreetSlot', slotIndex }); },
    onHireApplicant: () => { calls.push({ seam: 'onHireApplicant' }); },
    onDeclineApplicant: () => { calls.push({ seam: 'onDeclineApplicant' }); },
    onMoveStaffClick: (staffId) => { calls.push({ seam: 'onMoveStaffClick', staffId }); },
    onMoveStaffDestinationClick: (slotIndex) => {
      calls.push({ seam: 'onMoveStaffDestinationClick', slotIndex });
    },
    showStaffLayOffConfirm: (staffId) => {
      calls.push({ seam: 'showStaffLayOffConfirm', staffId });
    },
    openCompanyRoster: () => { calls.push({ seam: 'openCompanyRoster' }); },
  };
  return { host, calls };
}

describe('market action dispatch translation', () => {
  it('maps Take to hand on business and community-space to onBusinessCardClick', () => {
    const biz = makeBusiness('ctx-dispatch-biz');
    const cs = makeCommunitySpace('ctx-dispatch-cs');
    const state = marketState([biz, cs]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(marketActions(target, state)[0], target, host))
      .toBe('onBusinessCardClick');
    expect(calls).toHaveLength(1);
    expect(calls[0].seam).toBe('onBusinessCardClick');
    expect((calls[0].card as BusinessCard).id).toBe(biz.id);

    const csTarget: ContextMenuTarget = { surface: 'market', slotIndex: 1 };
    expect(dispatchContextMenuAction(marketActions(csTarget, state)[0], csTarget, host))
      .toBe('onBusinessCardClick');
    expect((calls[1].card as BusinessCard).id).toBe(cs.id);
  });

  it('maps Take to hand on an upgrade to onUpgradeCardClick', () => {
    const upgrade = makeUpgrade('ctx-dispatch-upgrade');
    const state = marketState([upgrade]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(marketActions(target, state)[0], target, host))
      .toBe('onUpgradeCardClick');
    expect(calls).toHaveLength(1);
    expect(calls[0].seam).toBe('onUpgradeCardClick');
    expect((calls[0].card as UpgradeCard).id).toBe(upgrade.id);
  });

  it('maps Take to hand on an Investment event to onEventCardClick', () => {
    const event = makeEvent('ctx-dispatch-event');
    const state = marketState([event]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(marketActions(target, state)[0], target, host))
      .toBe('onEventCardClick');
    expect(calls).toHaveLength(1);
    expect(calls[0].seam).toBe('onEventCardClick');
    expect((calls[0].card as EventCard).id).toBe(event.id);
  });

  it('maps Hire to onStaffCardClick', () => {
    const staff = makeStaff('ctx-dispatch-staff');
    const state = marketState([staff]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(marketActions(target, state)[0], target, host))
      .toBe('onStaffCardClick');
    expect(calls).toHaveLength(1);
    expect(calls[0].seam).toBe('onStaffCardClick');
    expect((calls[0].card as StaffCard).id).toBe(staff.id);
  });

  it('returns null for a foreign id and calls no seam', () => {
    const biz = makeBusiness('ctx-dispatch-foreign');
    const state = marketState([biz]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(
      { id: 'some-other-action', label: 'Nope' },
      target,
      host,
    )).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the action and target surfaces disagree', () => {
    const biz = makeBusiness('ctx-dispatch-surface');
    const state = marketState([biz]);
    const action = marketActions({ surface: 'market', slotIndex: 0 }, state)[0];
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(action, { surface: 'hand', index: 0 }, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the card has left the market or the slot shifted', () => {
    const first = makeBusiness('ctx-dispatch-first');
    const second = makeBusiness('ctx-dispatch-second', 1);
    const state = marketState([first, second]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const action = marketActions(target, state)[0];
    const { host, calls } = dispatchHost(state);

    // The market shifted: slot 0 now holds a different card.
    state.market.cards = [second, first];
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);

    // The card left the market entirely.
    state.market.cards = [second];
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null for a hire descriptor aimed at a non-staff card', () => {
    const biz = makeBusiness('ctx-dispatch-forged');
    const state = marketState([biz]);
    const target: ContextMenuTarget = { surface: 'market', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);
    const forged = {
      id: MARKET_HIRE_ACTION_ID,
      label: 'Hire',
      surface: 'market' as const,
      cardId: biz.id,
      kind: 'hire' as const,
    };

    expect(dispatchContextMenuAction(forged, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });
});

// ── Detail lines ────────────────────────────────────────────

describe('detail lines', () => {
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

// ── Hand action model (MS-0MX5AGIOF0060C0G, AC1–AC4, AC7) ────

/** A state with the given hand, a live action budget and a full purse. */
function handState(cards: any[]): ReturnType<typeof baseState> {
  const state = baseState();
  state.hand = cards;
  state.resourceBank.coins = 9999;
  state.actionsRemaining = 5;
  return state;
}

/** Build the business a given upgrade targets, at the required level. */
function makeBusinessForUpgrade(id: string, upgrade: UpgradeCard): BusinessCard {
  const tpl = getBusinessTemplates().find((t) => t.name === upgrade.targetBusiness);
  if (!tpl) throw new Error(`No business template named ${upgrade.targetBusiness}`);
  return {
    ...tpl,
    id,
    family: 'business',
    level: upgrade.requiredLevel ?? 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    appliedUpgrades: [],
  } as BusinessCard;
}

/** The action kinds, in model order. */
function kinds(actions: readonly { kind?: string }[]): string[] {
  return actions.map((a) => a.kind as string);
}

describe('hand action model (AC1–AC4, AC7)', () => {
  it('business: one Place at Slot per legal empty slot, 1-based label / 0-based id, plus Discard', () => {
    const biz = makeBusiness('ctx-hand-place');
    const state = handState([biz]);
    // Occupy one slot so it must be omitted from the enumerated placements.
    state.streetGrid[0] = makeBusiness('ctx-hand-place-occupied');

    const actions = handActions({ surface: 'hand', index: 0 }, state);
    const places = actions.filter(
      (a): a is HandContextMenuAction => a.kind === 'place',
    );
    const expectedSlots: number[] = [];
    for (let slotIndex = 0; slotIndex < state.streetGrid.length; slotIndex += 1) {
      if (canPlaceFromHand(state, 0, slotIndex).legal) expectedSlots.push(slotIndex);
    }
    expect(expectedSlots.length).toBeGreaterThan(0);
    expect(places.map((a) => a.slotIndex)).toEqual(expectedSlots);
    // The occupied slot is omitted, never offered disabled.
    expect(places.some((a) => a.slotIndex === 0)).toBe(false);
    for (const place of places) {
      expect(place.id).toBe(`${HAND_PLACE_ACTION_PREFIX}-0-${place.slotIndex}`);
      expect(place.label).toBe(`Place at Slot ${(place.slotIndex as number) + 1}`);
      expect(place.handIndex).toBe(0);
      expect(place.cardId).toBe(biz.id);
      expect(place.surface).toBe('hand');
      expect(place.enabled).not.toBe(false);
      expect(isHandContextMenuAction(place)).toBe(true);
    }
    // Discard is always offered, and appends last.
    const last = actions[actions.length - 1];
    expect(last.id).toBe(`${HAND_DISCARD_ACTION_PREFIX}-0`);
    expect(kinds(actions).filter((k) => k === 'discard')).toEqual(['discard']);
  });

  it('omits unaffordable placements (never disabled) but keeps Discard', () => {
    const biz = makeBusiness('ctx-hand-place-poor'); // template cost is 300
    const state = handState([biz]);
    state.resourceBank.coins = 0;
    const actions = handActions({ surface: 'hand', index: 0 }, state);
    expect(actions.filter((a) => a.kind === 'place')).toEqual([]);
    expect(kinds(actions)).toEqual(['discard']);
  });

  it('community-space cards also offer Place at Slot', () => {
    const cs = makeCommunitySpace('ctx-hand-community');
    const state = handState([cs]);
    const places = handActions({ surface: 'hand', index: 0 }, state)
      .filter((a) => a.kind === 'place');
    expect(places.length).toBeGreaterThan(0);
    expect(places.every((a) => a.id.startsWith(`${HAND_PLACE_ACTION_PREFIX}-0-`))).toBe(true);
  });

  it('upgrade: one Apply to <business> per legal target, ineligible targets omitted, plus Discard', () => {
    const upgrade = makeUpgrade('ctx-hand-upgrade');
    const target = makeBusinessForUpgrade('ctx-hand-upgrade-target', upgrade);
    const different = makeBusiness('ctx-hand-upgrade-wrong', 1);
    const state = handState([upgrade]);
    state.streetGrid[2] = target;
    state.streetGrid[4] = different;

    const actions = handActions({ surface: 'hand', index: 0 }, state);
    const applies = actions.filter(
      (a): a is HandContextMenuAction => a.kind === 'apply',
    );
    expect(applies.map((a) => a.slotIndex)).toEqual([2]);
    const [apply] = applies;
    expect(apply.id).toBe(`${HAND_APPLY_ACTION_PREFIX}-0-2`);
    expect(apply.label).toBe(`Apply to ${target.name}`);
    expect(apply.handIndex).toBe(0);
    expect(apply.cardId).toBe(upgrade.id);
    expect(apply.surface).toBe('hand');
    expect(applies.some((a) => a.slotIndex === 4)).toBe(false);
    expect(actions[actions.length - 1].id).toBe(`${HAND_DISCARD_ACTION_PREFIX}-0`);
  });

  it('upgrade with no legal target still offers Discard (menu never actions-empty)', () => {
    const state = handState([makeUpgrade('ctx-hand-upgrade-alone')]);
    const actions = handActions({ surface: 'hand', index: 0 }, state);
    expect(kinds(actions)).toEqual(['discard']);
  });

  it('Investment event offers Play (gated) and Discard', () => {
    const event = makeEvent('ctx-hand-investment');
    expect(event.trigger).toBe('Investment');
    const state = handState([event]);
    const actions = handActions({ surface: 'hand', index: 0 }, state);
    expect(kinds(actions)).toEqual(['play', 'discard']);
    const play = actions[0] as HandContextMenuAction;
    expect(play.id).toBe(`${HAND_PLAY_ACTION_PREFIX}-0`);
    expect(play.label).toBe('Play');
    expect(play.handIndex).toBe(0);
    expect(play.cardId).toBe(event.id);
    expect(play.surface).toBe('hand');
  });

  it('omits Play when the event play is illegal but keeps Discard', () => {
    const event = makeEvent('ctx-hand-investment-blocked');
    const state = handState([event]);
    state.actionsRemaining = 0; // held from a prior week: play costs one action
    expect(handActions({ surface: 'hand', index: 0 }, state).map((a) => a.kind))
      .toEqual(['discard']);
  });

  it('Incident event offers Discard only', () => {
    const incident = makeIncidentEvent('ctx-hand-incident');
    expect(incident.trigger).toBe('Incident');
    const state = handState([incident]);
    const actions = handActions({ surface: 'hand', index: 0 }, state);
    expect(kinds(actions)).toEqual(['discard']);
    expect(actions[0].id).toBe(`${HAND_DISCARD_ACTION_PREFIX}-0`);
  });

  it('every hand card offers Discard, even with no legal target', () => {
    const state = handState([
      makeBusiness('ctx-hand-discard-biz'),
      makeUpgrade('ctx-hand-discard-up'),
      makeIncidentEvent('ctx-hand-discard-inc'),
    ]);
    for (let index = 0; index < state.hand.length; index += 1) {
      expect(
        handActions({ surface: 'hand', index }, state).some((a) => a.kind === 'discard'),
        `hand index ${index}`,
      ).toBe(true);
    }
  });

  it('an empty or shifted hand index yields no actions', () => {
    const state = handState([]);
    expect(handActions({ surface: 'hand', index: 0 }, state)).toEqual([]);
    state.hand = [makeBusiness('ctx-hand-shifted')];
    expect(handActions({ surface: 'hand', index: 3 }, state)).toEqual([]);
  });

  it('non-hand targets expose no hand actions', () => {
    const state = handState([makeBusiness('ctx-hand-surface')]);
    state.market.cards = [makeBusiness('ctx-hand-surface-market')];
    state.streetGrid[0] = makeBusiness('ctx-hand-surface-street');
    expect(handActions({ surface: 'market', slotIndex: 0 }, state)).toEqual([]);
    expect(handActions({ surface: 'street', slotIndex: 0 }, state)).toEqual([]);
  });

  it('buildCardContextMenu appends hand actions after the detail lines', () => {
    const biz = makeBusiness('ctx-hand-menu');
    const state = handState([biz]);
    const menu = buildCardContextMenu({ surface: 'hand', index: 0 }, state);
    expect(menu.detailLines.length).toBeGreaterThan(0);
    expect(menu.actions.some((a) => a.kind === 'place')).toBe(true);
    expect(menu.actions[menu.actions.length - 1].id).toBe(`${HAND_DISCARD_ACTION_PREFIX}-0`);
  });
});

// ── Hand action dispatch translation (AC5) ──────────────────

describe('hand action dispatch translation (AC5)', () => {
  it('Place at Slot arms the pending placement then calls onSlotClick', () => {
    const biz = makeBusiness('ctx-hand-dispatch-place');
    const state = handState([biz]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'place' && a.slotIndex === 1,
    );
    expect(action).toBeTruthy();
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(action as HandContextMenuAction, target, host))
      .toBe('onSlotClick');
    expect(host.pendingHandIndex).toBe(0);
    expect(host.pendingHandJustMoved).toBe(false);
    expect(host.uiPhase).toBe('placing-from-hand');
    expect(calls).toEqual([{ seam: 'onSlotClick', slotIndex: 1 }]);
  });

  it('Place at Slot flags a same-week composite as pendingHandJustMoved', () => {
    const biz = makeBusiness('ctx-hand-dispatch-same-week');
    const state = handState([biz]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'place' && a.slotIndex === 0,
    );
    expect(action).toBeTruthy();
    const { host } = dispatchHost(state);
    host.justMovedHandCardId = biz.id;
    dispatchContextMenuAction(action as HandContextMenuAction, target, host);
    expect(host.pendingHandIndex).toBe(0);
    expect(host.pendingHandJustMoved).toBe(true);
  });

  it('Apply to <business> calls applyHandUpgradeToSlot', () => {
    const upgrade = makeUpgrade('ctx-hand-dispatch-upgrade');
    const state = handState([upgrade]);
    state.streetGrid[2] = makeBusinessForUpgrade('ctx-hand-dispatch-upgrade-target', upgrade);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'apply',
    );
    expect(action).toBeTruthy();
    const { host, calls } = dispatchHost(state);
    expect(dispatchContextMenuAction(action as HandContextMenuAction, target, host))
      .toBe('applyHandUpgradeToSlot');
    expect(calls).toEqual([{ seam: 'applyHandUpgradeToSlot', handIndex: 0, slotIndex: 2 }]);
  });

  it('Play calls onPlayHeldEvent', () => {
    const event = makeEvent('ctx-hand-dispatch-event');
    const state = handState([event]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'play',
    );
    expect(action).toBeTruthy();
    const { host, calls } = dispatchHost(state);
    expect(dispatchContextMenuAction(action as HandContextMenuAction, target, host))
      .toBe('onPlayHeldEvent');
    expect(calls).toEqual([{ seam: 'onPlayHeldEvent', handIndex: 0 }]);
  });

  it('Discard calls onDiscardHandCard', () => {
    const biz = makeBusiness('ctx-hand-dispatch-discard');
    const state = handState([biz]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'discard',
    );
    expect(action).toBeTruthy();
    const { host, calls } = dispatchHost(state);
    expect(dispatchContextMenuAction(action as HandContextMenuAction, target, host))
      .toBe('onDiscardHandCard');
    expect(calls).toEqual([{ seam: 'onDiscardHandCard', handIndex: 0 }]);
  });

  it('returns null for a foreign id and calls no seam', () => {
    const state = handState([makeBusiness('ctx-hand-dispatch-foreign')]);
    const { host, calls } = dispatchHost(state);
    expect(dispatchContextMenuAction(
      { id: 'some-other-action', label: 'Nope' },
      { surface: 'hand', index: 0 },
      host,
    )).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the target surface, index or card disagrees', () => {
    const biz = makeBusiness('ctx-hand-dispatch-mismatch');
    const other = makeBusiness('ctx-hand-dispatch-mismatch-2', 1);
    const state = handState([biz, other]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'discard',
    ) as HandContextMenuAction;
    const { host, calls } = dispatchHost(state);

    // Surface mismatch.
    expect(dispatchContextMenuAction(action, { surface: 'market', slotIndex: 0 }, host)).toBeNull();
    // Target index mismatch.
    expect(dispatchContextMenuAction(action, { surface: 'hand', index: 1 }, host)).toBeNull();
    // The card left the hand and a different card occupies the index.
    state.hand = [other];
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the hand shifted so the target index holds a different card', () => {
    const first = makeBusiness('ctx-hand-dispatch-first');
    const second = makeBusiness('ctx-hand-dispatch-second', 1);
    const state = handState([first, second]);
    const target: ContextMenuTarget = { surface: 'hand', index: 0 };
    const action = handActions(target, state).find(
      (a): a is HandContextMenuAction => a.kind === 'discard',
    ) as HandContextMenuAction;
    const { host, calls } = dispatchHost(state);

    state.hand = [second, first];
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('classifies hand descriptors through the shared predicate', () => {
    const state = handState([makeBusiness('ctx-hand-dispatch-predicate')]);
    const action = handActions({ surface: 'hand', index: 0 }, state)[0];
    expect(isHandContextMenuAction(action)).toBe(true);
    expect(isMarketContextMenuAction(action)).toBe(false);
  });
});

// ── Street action model (MS-0MX5AGJ9L000K3TO, AC1–AC3, AC6) ──

/** A MarketPhase state holding one street card, a live budget and a purse. */
function streetState(
  slot: number,
  card: BusinessCard,
  options: { sold?: boolean; ownerId?: number | null } = {},
): ReturnType<typeof baseState> {
  const state = baseState();
  state.phase = 'MarketPhase';
  state.actionsRemaining = 5;
  state.resourceBank.coins = 9999;
  state.streetGrid[slot] = card;
  if (options.sold) state.soldSlots[slot] = true;
  if (options.ownerId !== undefined) {
    state.activePlayerId = 0;
    state.ownerTaggedGrid = state.streetGrid.map((occupant, index) => ({
      card: occupant,
      ownerId: index === slot ? options.ownerId ?? null : null,
    })) as NonNullable<ReturnType<typeof baseState>['ownerTaggedGrid']>;
  }
  return state;
}

/** The action ids a street target offers, in menu order. */
function streetIds(target: ContextMenuTarget, state: ReturnType<typeof baseState>): string[] {
  return streetActions(target, state).map((action) => action.id);
}

describe('street action model (AC1–AC3, AC6)', () => {
  it('an own, not-sold business offers Sell then Close with typed dispatch data', () => {
    const biz = makeBusiness('ctx-street-sellable');
    const state = streetState(2, biz);
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 2 };

    const actions = buildCardContextMenu(target, state).actions;
    expect(actions.map((a) => a.id)).toEqual([STREET_SELL_ACTION_ID, STREET_CLOSE_ACTION_ID]);

    const [sell, close] = actions as StreetContextMenuAction[];
    expect(sell.label).toBe('Sell');
    expect(sell.kind).toBe('sell');
    expect(sell.surface).toBe('street');
    expect(sell.slotIndex).toBe(2);
    expect(sell.cardId).toBe(biz.id);
    expect(sell.enabled).not.toBe(false);
    expect(isStreetContextMenuAction(sell)).toBe(true);

    expect(close.label).toBe('Close');
    expect(close.kind).toBe('close');
    expect(close.surface).toBe('street');
    expect(close.slotIndex).toBe(2);
    expect(close.cardId).toBe(biz.id);
    expect(close.enabled).not.toBe(false);
    expect(isStreetContextMenuAction(close)).toBe(true);

    // The model is exactly the shared predicates — no new legality rule.
    expect(streetIds(target, state)).toEqual([
      ...(canSellBusiness(state, 2, false).legal ? [STREET_SELL_ACTION_ID] : []),
      ...(canCloseBusiness(state, 2, false).legal ? [STREET_CLOSE_ACTION_ID] : []),
    ]);
  });

  it('a community-space street card offers the same two actions', () => {
    const cs = makeCommunitySpace('ctx-street-cs');
    const state = streetState(0, cs);
    expect(streetIds({ surface: 'street', slotIndex: 0 }, state))
      .toEqual([STREET_SELL_ACTION_ID, STREET_CLOSE_ACTION_ID]);
  });

  it('with no daily actions left Close is omitted while Sell remains (AC2)', () => {
    const state = streetState(1, makeBusiness('ctx-street-no-actions'));
    state.actionsRemaining = 0;

    // Close costs an action, so it is absent — never offered disabled.
    expect(streetIds({ surface: 'street', slotIndex: 1 }, state)).toEqual([STREET_SELL_ACTION_ID]);
    expect(canCloseBusiness(state, 1, false).legal).toBe(false);
    expect(canSellBusiness(state, 1, false).legal).toBe(true);
  });

  it('a zero-coin purse never hides Sell: the refund is not a gate (AC2)', () => {
    const state = streetState(0, makeBusiness('ctx-street-broke'));
    state.resourceBank.coins = 0;
    // The dialog shows the refund for a free sale; the menu must not hide the
    // entry just because the player is broke.
    expect(streetIds({ surface: 'street', slotIndex: 0 }, state))
      .toEqual([STREET_SELL_ACTION_ID, STREET_CLOSE_ACTION_ID]);
  });

  it('a sold street card is details-only (AC3)', () => {
    const state = streetState(1, makeBusiness('ctx-street-already-sold'), { sold: true });
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 1 };
    expect(streetActions(target, state)).toEqual([]);
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
    // Details still paint (the card is on the board as an inert marker).
    expect(buildCardContextMenu(target, state).detailLines.length).toBeGreaterThan(0);
  });

  it('an opponent-owned street card is details-only (AC3)', () => {
    const state = streetState(3, makeBusiness('ctx-street-opponent'), { ownerId: 1 });
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 3 };
    expect(streetActions(target, state)).toEqual([]);
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
    // Ownership, not the action list, is what removes the entries.
    expect(canActiveSeatActOnSlot(state, 3).legal).toBe(false);
  });

  it('an own, owner-tagged slot is actionable in competitive play (AC3)', () => {
    const state = streetState(0, makeBusiness('ctx-street-own-tagged'), { ownerId: 0 });
    expect(streetIds({ surface: 'street', slotIndex: 0 }, state))
      .toEqual([STREET_SELL_ACTION_ID, STREET_CLOSE_ACTION_ID]);
  });

  it('an empty, out-of-range or non-street target yields no actions', () => {
    const state = streetState(0, makeBusiness('ctx-street-empty-check'));
    expect(streetActions({ surface: 'street', slotIndex: 1 }, state)).toEqual([]);
    expect(streetActions({ surface: 'street', slotIndex: 99 }, state)).toEqual([]);
    expect(streetActions({ surface: 'market', slotIndex: 0 }, state)).toEqual([]);
  });
});

describe('street action dispatch translation (AC5)', () => {
  it('maps Sell and Close to the shared sellStreetSlot / closeStreetSlot seams', () => {
    const biz = makeBusiness('ctx-street-dispatch');
    const state = streetState(4, biz);
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 4 };
    const { host, calls } = dispatchHost(state);

    const [sell, close] = streetActions(target, state);
    expect(dispatchContextMenuAction(sell, target, host)).toBe('sellStreetSlot');
    expect(dispatchContextMenuAction(close, target, host)).toBe('closeStreetSlot');
    expect(calls).toEqual([
      { seam: 'sellStreetSlot', slotIndex: 4 },
      { seam: 'closeStreetSlot', slotIndex: 4 },
    ]);
  });

  it('returns null for a foreign id and calls no seam', () => {
    const state = streetState(0, makeBusiness('ctx-street-foreign'));
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 0 };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction({ id: 'street-demolish', label: 'Demolish' }, target, host))
      .toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the target surface, slot or card disagrees', () => {
    const biz = makeBusiness('ctx-street-mismatch');
    const state = streetState(0, biz);
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 0 };
    const action = streetActions(target, state)[0];
    const { host, calls } = dispatchHost(state);

    // Surface mismatch.
    expect(dispatchContextMenuAction(action, { surface: 'market', slotIndex: 0 }, host)).toBeNull();
    // Target slot mismatch.
    expect(dispatchContextMenuAction(action, { surface: 'street', slotIndex: 2 }, host)).toBeNull();
    // The pressed card left the slot and a different card now sits there.
    state.streetGrid[0] = makeBusiness('ctx-street-mismatch-other', 1);
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null for a forged descriptor whose id and kind disagree', () => {
    const biz = makeBusiness('ctx-street-forged');
    const state = streetState(1, biz);
    const target: ContextMenuTarget = { surface: 'street', slotIndex: 1 };
    const { host, calls } = dispatchHost(state);
    const forged = {
      id: STREET_SELL_ACTION_ID,
      label: 'Sell',
      surface: 'street' as const,
      slotIndex: 1,
      cardId: biz.id,
      kind: 'close' as const,
    };

    expect(dispatchContextMenuAction(forged, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('classifies street descriptors through the shared predicate', () => {
    const state = streetState(0, makeBusiness('ctx-street-predicate'));
    const [sell] = streetActions({ surface: 'street', slotIndex: 0 }, state);
    expect(isStreetContextMenuAction(sell)).toBe(true);
    expect(isMarketContextMenuAction(sell)).toBe(false);
    expect(isHandContextMenuAction(sell)).toBe(false);
  });
});

// ── Applicant action model (MS-0MX5AGJYC008UZ3B, AC1–AC6) ──

/** A MarketPhase state presenting a staff applicant at street slot 0. */
function applicantState(
  options: { pending?: boolean; slotFull?: boolean; targetSlotIndex?: number } = {},
): { state: ReturnType<typeof baseState>; card: StaffCard } {
  const state = baseState();
  state.phase = 'MarketPhase';
  state.actionsRemaining = 5;
  const card = makeStaff('ctx-applicant-action');
  const business = makeBusiness('ctx-applicant-action-biz');
  state.streetGrid[0] = business;
  if (options.slotFull) {
    // A level-0 business has one employment slot; filling it makes Hire
    // illegal (the predicate the overlay's Hire button path itself runs).
    const incumbent = { ...makeStaff('ctx-applicant-incumbent'), employedAtSlot: 0 };
    state.staffCards = [incumbent];
    (business as { employedStaff?: StaffCard[] }).employedStaff = [incumbent];
  }
  if (options.pending !== false) {
    state.pendingApplicant = { card, targetSlotIndex: options.targetSlotIndex ?? 0 };
  }
  return { state, card };
}

/** The action ids an applicant target offers, in menu order. */
function applicantIds(
  target: ContextMenuTarget,
  state: ReturnType<typeof baseState>,
): string[] {
  return applicantActions(target, state).map((action) => action.id);
}

describe('applicant action model (AC1–AC2, AC5–AC6)', () => {
  it('a pending applicant offers Hire then Decline with typed dispatch data', () => {
    const { state, card } = applicantState();
    const target: ContextMenuTarget = { surface: 'applicant' };

    const actions = buildCardContextMenu(target, state).actions;
    expect(actions.map((a) => a.id)).toEqual([
      APPLICANT_HIRE_ACTION_ID,
      APPLICANT_DECLINE_ACTION_ID,
    ]);

    const [hire, decline] = actions as ApplicantContextMenuAction[];
    expect(hire.label).toBe('Hire');
    expect(hire.kind).toBe('hire');
    expect(hire.surface).toBe('applicant');
    expect(hire.cardId).toBe(card.id);
    expect(hire.enabled).not.toBe(false);
    // No positional index: the pending applicant is resolved from live state.
    expect(hire).not.toHaveProperty('slotIndex');
    expect(hire).not.toHaveProperty('handIndex');
    expect(isApplicantContextMenuAction(hire)).toBe(true);

    expect(decline.label).toBe('Decline');
    expect(decline.kind).toBe('decline');
    expect(decline.surface).toBe('applicant');
    expect(decline.cardId).toBe(card.id);
    expect(decline.enabled).not.toBe(false);
    expect(isApplicantContextMenuAction(decline)).toBe(true);

    // The model is exactly the shared predicate plus the always-legal decline.
    expect(canHireStaffApplicant(state)).toBe(true);
    expect(applicantIds(target, state)).toEqual([
      APPLICANT_HIRE_ACTION_ID,
      APPLICANT_DECLINE_ACTION_ID,
    ]);
  });

  it('omits Hire when the target slot has filled up, keeping Decline (AC2)', () => {
    const { state } = applicantState({ slotFull: true });
    const target: ContextMenuTarget = { surface: 'applicant' };

    expect(canHireStaffApplicant(state)).toBe(false);
    // Hire is absent — never offered disabled.
    expect(applicantIds(target, state)).toEqual([APPLICANT_DECLINE_ACTION_ID]);
    expect(buildCardContextMenu(target, state).actions.map((a) => a.id))
      .toEqual([APPLICANT_DECLINE_ACTION_ID]);
    // Details still paint (the applicant card is still presented).
    expect(buildCardContextMenu(target, state).detailLines.length).toBeGreaterThan(0);
  });

  it('offers no actions when no applicant is pending (AC5)', () => {
    const { state } = applicantState({ pending: false });
    const target: ContextMenuTarget = { surface: 'applicant' };

    // The overlay is not rendered, so there is no target to press.
    expect(applicantActions(target, state)).toEqual([]);
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
    expect(tooltipDetailLines(target, state)).toEqual([]);
  });

  it('never leaks applicant actions into another surface (AC5)', () => {
    const { state } = applicantState();
    const otherTargets: ContextMenuTarget[] = [
      { surface: 'market', slotIndex: 0 },
      { surface: 'hand', index: 0 },
      { surface: 'street', slotIndex: 0 },
      { surface: 'staff-pile' },
      { surface: 'incident-deck' },
    ];
    for (const target of otherTargets) {
      expect(applicantActions(target, state), target.surface).toEqual([]);
      const ids = buildCardContextMenu(target, state).actions.map((a) => a.id);
      expect(ids.filter((id) => id.startsWith('applicant-')), target.surface).toEqual([]);
    }
    // And the applicant surface offers nothing for a non-applicant target.
    expect(applicantActions({ surface: 'market', slotIndex: 0 }, state)).toEqual([]);
  });

  it('keeps stable ids and rejects a forged descriptor whose id and kind disagree', () => {
    const { state, card } = applicantState();
    const target: ContextMenuTarget = { surface: 'applicant' };
    const [hire, decline] = applicantActions(target, state);

    expect(hire.id).toBe('applicant-hire');
    expect(decline.id).toBe('applicant-decline');
    expect(isApplicantContextMenuAction(hire)).toBe(true);
    expect(isApplicantContextMenuAction(decline)).toBe(true);
    // The shared predicates stay disjoint across slices.
    expect(isMarketContextMenuAction(hire)).toBe(false);
    expect(isHandContextMenuAction(hire)).toBe(false);
    expect(isStreetContextMenuAction(hire)).toBe(false);

    const forged = {
      id: APPLICANT_HIRE_ACTION_ID,
      label: 'Hire',
      surface: 'applicant' as const,
      cardId: card.id,
      kind: 'decline' as const,
    };
    expect(isApplicantContextMenuAction(forged)).toBe(false);
    const { host, calls } = dispatchHost(state);
    expect(dispatchContextMenuAction(forged, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('applicant action dispatch translation (AC3–AC4)', () => {
  it('maps Hire and Decline to the overlay button seams', () => {
    const { state } = applicantState();
    const target: ContextMenuTarget = { surface: 'applicant' };
    const { host, calls } = dispatchHost(state);

    const [hire, decline] = applicantActions(target, state);
    expect(dispatchContextMenuAction(hire, target, host)).toBe('onHireApplicant');
    expect(dispatchContextMenuAction(decline, target, host)).toBe('onDeclineApplicant');
    // Exactly the seams the overlay's own buttons call — no duplicated command.
    expect(calls).toEqual([
      { seam: 'onHireApplicant' },
      { seam: 'onDeclineApplicant' },
    ]);
  });

  it('returns null for a foreign id and calls no seam (AC3)', () => {
    const { state } = applicantState();
    const target: ContextMenuTarget = { surface: 'applicant' };
    const { host, calls } = dispatchHost(state);

    expect(dispatchContextMenuAction(
      { id: 'applicant-promote', label: 'Promote' },
      target,
      host,
    )).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the pending applicant changed or cleared (AC3)', () => {
    const { state, card } = applicantState();
    const target: ContextMenuTarget = { surface: 'applicant' };
    const action = applicantActions(target, state)[0];
    const { host, calls } = dispatchHost(state);

    // Surface mismatch.
    expect(dispatchContextMenuAction(action, { surface: 'market', slotIndex: 0 }, host)).toBeNull();
    // The pending applicant was replaced by a different card.
    state.pendingApplicant = { card: { ...card, id: 'ctx-applicant-action-other' }, targetSlotIndex: 0 };
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    // The applicant is no longer pending.
    state.pendingApplicant = null;
    expect(dispatchContextMenuAction(action, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });
});

// ── Staff Pile member actions (MS-0MX5AGKLE0087H5E) ─────────

/**
 * A management-company member: the card-type marker (`handSlotsAdded`) with no
 * assignment. Pile membership is derived from that marker, never from a save
 * field.
 */
function managementMember(id: string, overrides: Partial<StaffCard> = {}): StaffCard {
  return {
    ...makeStaff(id),
    handSlotsAdded: 1,
    allowedBusinessTypes: [],
    ongoingCost: 100,
    ...overrides,
  };
}

/**
 * A member the shared relocation predicate accepts: employed at slot 0 and a
 * generalist (empty `allowedBusinessTypes`), with a second business on the
 * street so slot 1 is a legal destination.
 *
 * The engine never actually employs a management-company member (MS-0MW3JXF6U00753LB),
 * so this fixture exists to exercise the model's derivation/dispatch branch
 * that the ACs require; the pile's normal-play members have no legal
 * destination and therefore no move entry.
 */
function movableMemberState(id = 'ctx-pile-movable') {
  const state = baseState();
  state.actionsRemaining = 5;
  state.streetGrid[0] = makeBusiness('ctx-pile-src');
  state.streetGrid[1] = makeBusiness('ctx-pile-dst');
  const member: StaffCard = {
    ...managementMember(id),
    employedAtSlot: 0,
  };
  state.staffCards = [member];
  ((state.streetGrid[0] as BusinessCard).employedStaff as StaffCard[]) = [member];
  return { state, member };
}

describe('Staff Pile member actions (MS-0MX5AGKLE0087H5E)', () => {
  it('describes the pressed member, not the whole payroll', () => {
    const state = baseState();
    const a = managementMember('ctx-pile-a', { name: 'Pile Alpha' });
    const b = managementMember('ctx-pile-b', { name: 'Pile Beta' });
    state.staffCards = [a, b];

    const memberLines = tooltipDetailLines(
      { surface: 'staff-pile', staffId: b.id },
      state,
    );
    expect(memberLines.join('\n')).toContain('Pile Beta');
    expect(memberLines.join('\n')).not.toContain('Pile Alpha');
    expect(memberLines).toEqual(
      (buildStaffPileMemberTooltipInfo(state, b.id) as string).split('\n'),
    );

    // The aggregate summary stays reachable on the badge/band target.
    const aggregate = tooltipDetailLines({ surface: 'staff-pile' }, state);
    expect(aggregate.join('\n')).toBe(buildStaffPileTooltip(state) as string);
    expect(aggregate.join('\n')).toContain('Pile Alpha');
    expect(aggregate.join('\n')).toContain('Pile Beta');
  });

  it('resolves a missing member id to no detail lines and no actions', () => {
    const state = baseState();
    state.staffCards = [managementMember('ctx-pile-only')];
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: 'ctx-pile-gone' };
    expect(tooltipDetailLines(target, state)).toEqual([]);
    expect(staffPileActions(target, state)).toEqual([]);
    expect(buildCardContextMenu(target, state).actions).toEqual([]);
  });

  it('offers Lay off then Open roster when no destination is legal', () => {
    const state = baseState();
    const member = managementMember('ctx-pile-no-dest');
    state.staffCards = [member];
    state.actionsRemaining = 5;
    state.streetGrid[0] = makeBusiness('ctx-pile-biz');

    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const actions = staffPileActions(target, state);
    // Management-company staff are never employed at a business, so the shared
    // predicate yields no destination and no Move entry is painted.
    expect(actions.map(a => a.id)).toEqual([
      STAFF_PILE_LAY_OFF_ACTION_ID,
      STAFF_PILE_OPEN_ROSTER_ACTION_ID,
    ]);
    expect(actions.map(a => a.label)).toEqual(['Lay off', 'Open roster']);
    // Never action-less where an action exists.
    expect(buildCardContextMenu(target, state).actions).toHaveLength(2);
  });

  it('offers one Move per legal destination, then Lay off and Open roster', () => {
    const { state, member } = movableMemberState();
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };

    const actions = staffPileActions(target, state);
    expect(actions.map(a => a.id)).toEqual([
      staffPileMoveActionId(1),
      STAFF_PILE_LAY_OFF_ACTION_ID,
      STAFF_PILE_OPEN_ROSTER_ACTION_ID,
    ]);
    const move = actions[0];
    expect(move.label).toBe(`Move to ${(state.streetGrid[1] as BusinessCard).name}`);
    expect(move.kind).toBe('move');
    expect(move.surface).toBe('staff-pile');
    expect(move.staffId).toBe(member.id);
    expect(move.slotIndex).toBe(1);
    // The source slot is not offered as a destination.
    expect(actions.some(a => a.slotIndex === 0)).toBe(false);
    // The model's entries satisfy the shared descriptor guard.
    for (const action of actions) expect(isStaffPileContextMenuAction(action)).toBe(true);
  });

  it('omits Move when the daily action budget is spent', () => {
    const { state, member } = movableMemberState();
    state.actionsRemaining = 0;
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    expect(staffPileActions(target, state).map(a => a.id)).toEqual([
      STAFF_PILE_LAY_OFF_ACTION_ID,
      STAFF_PILE_OPEN_ROSTER_ACTION_ID,
    ]);
  });

  it('keeps stable ids and rejects a forged id/kind pair', () => {
    const { state, member } = movableMemberState();
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const [move, layOff, openRoster] = staffPileActions(target, state);

    expect(move.id).toBe(`${STAFF_PILE_MOVE_ACTION_PREFIX}-1`);
    expect(layOff.id).toBe('pile-lay-off');
    expect(openRoster.id).toBe('pile-open-roster');

    const forgedMove = { ...move, id: 'pile-move-2' };
    expect(isStaffPileContextMenuAction(forgedMove)).toBe(false);
    const forgedLayOff = { ...layOff, id: STAFF_PILE_OPEN_ROSTER_ACTION_ID };
    expect(isStaffPileContextMenuAction(forgedLayOff)).toBe(false);
    const forgedKind = { ...openRoster, kind: 'lay-off' as const };
    expect(isStaffPileContextMenuAction(forgedKind)).toBe(false);
    // Disjoint from every other slice's guard.
    expect(isMarketContextMenuAction(openRoster)).toBe(false);
    expect(isHandContextMenuAction(openRoster)).toBe(false);
    expect(isStreetContextMenuAction(openRoster)).toBe(false);
    expect(isApplicantContextMenuAction(openRoster)).toBe(false);
  });
});

describe('Staff Pile action dispatch translation (MS-0MX5AGKLE0087H5E AC4)', () => {
  it('maps Move to the relocation seams, charging the destination once', () => {
    const { state, member } = movableMemberState();
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const { host, calls } = dispatchHost(state);
    const [move] = staffPileActions(target, state);

    expect(dispatchContextMenuAction(move, target, host)).toBe('onMoveStaffDestinationClick');
    expect(calls).toEqual([
      { seam: 'onMoveStaffClick', staffId: member.id },
      { seam: 'onMoveStaffDestinationClick', slotIndex: 1 },
    ]);
  });

  it('maps Lay off and Open roster to their shared seams', () => {
    const state = baseState();
    const member = managementMember('ctx-pile-seams');
    state.staffCards = [member];
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const { host, calls } = dispatchHost(state);
    const [layOff, openRoster] = staffPileActions(target, state);

    expect(dispatchContextMenuAction(layOff, target, host)).toBe('showStaffLayOffConfirm');
    expect(dispatchContextMenuAction(openRoster, target, host)).toBe('openCompanyRoster');
    expect(calls).toEqual([
      { seam: 'showStaffLayOffConfirm', staffId: member.id },
      { seam: 'openCompanyRoster' },
    ]);
  });

  it('returns null for a foreign id, a member mismatch, a stale member or a stale destination', () => {
    const { state, member } = movableMemberState();
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const { host, calls } = dispatchHost(state);
    const [move] = staffPileActions(target, state);

    // Foreign id.
    expect(dispatchContextMenuAction(
      { id: 'pile-promote', label: 'Promote' },
      target,
      host,
    )).toBeNull();
    // Non-Staff-Pile target.
    expect(dispatchContextMenuAction(move, { surface: 'market', slotIndex: 0 }, host)).toBeNull();
    // Aggregate badge/band target carries no member.
    expect(dispatchContextMenuAction(move, { surface: 'staff-pile' }, host)).toBeNull();
    // A repaint rebuilt the fan for a different member.
    const otherMemberAction: StaffPileContextMenuAction = {
      ...move,
      staffId: 'ctx-pile-other',
    };
    expect(dispatchContextMenuAction(otherMemberAction, target, host)).toBeNull();
    // The member left the company after the menu was painted.
    state.staffCards = [];
    expect(dispatchContextMenuAction(move, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('returns null when the destination is no longer legal at dispatch time', () => {
    const { state, member } = movableMemberState();
    const target: ContextMenuTarget = { surface: 'staff-pile', staffId: member.id };
    const { host, calls } = dispatchHost(state);
    const [move] = staffPileActions(target, state);

    // The destination business was removed between paint and choose.
    state.streetGrid[1] = null;
    expect(dispatchContextMenuAction(move, target, host)).toBeNull();
    expect(calls).toEqual([]);
  });
});
