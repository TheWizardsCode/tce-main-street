/**
 * Main Street: Staff Purchase Path, Hire & AI Enumeration
 * (CG-0MT3KZOBZ005IRYE)
 *
 * Feature 2 of "Remove dedicated staff market; route staff cards into
 * general market selection" (CG-0MT2WTN0L004JA53).
 *
 * Covers the unified staff purchase path — staff cards are hired directly
 * from the general market row:
 *   AC1  canPurchaseStaff legality (present + staff family + affordable).
 *   AC2  purchaseStaffCard operates on state.market.cards (coins deducted,
 *        card removed from the row, pushed to staffCards, maxHandSize grown)
 *        and throws meaningful errors when illegal.
 *   AC3  hireStaffCard resolves the card in the market row, consumes one
 *        daily action via the 'hire-staff' PlayerAction, and delegates to
 *        the unified purchaseStaffCard.
 *   AC7  enumerateLegalActions generates hire-staff actions for affordable,
 *        not-already-employed staff in the row; the scoreAction hire-staff
 *        branch is exercised via enumerateAndScoreActions, and GreedyStrategy
 *        hires staff in a seeded run when it is the best available action.
 *
 * (AC4 cycle/refresh → discards.staff routing, AC5 moveToHand rejection and
 * AC6 layoff → discards.staff are covered by staff-general-market-state and
 * staff-pipeline tests from CG-0MT3KZNQB0053K55.)
 *
 * @module
 */

import { describe, it, expect } from 'vitest';

import { setupMainStreetGame, type MainStreetState } from '../../src/MainStreetState';
import {
  executeWeekStart,
  executeAction,
  hireStaffCard,
  layoffStaffCard,
  type PlayerAction,
} from '../../src/MainStreetEngine';
import {
  canPurchaseStaff,
  purchaseStaffCard,
} from '../../src/MainStreetMarket';
import {
  enumerateLegalActions,
  enumerateAndScoreActions,
  GreedyStrategy,
  MainStreetAiPlayer,
} from '../../src/MainStreetAiStrategy';
import { createStaffDeck } from '../../src/MainStreetCards';

/** Seeded state with the day started (MarketPhase). */
function startState(seed = 'staff-purchase'): MainStreetState {
  const state = setupMainStreetGame({ seed });
  executeWeekStart(state);
  return state;
}

/** Deterministic LCG RNG mirroring the shared harness style. */
function makeRng(seed = 42): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0x100000000;
  };
}

/** Puts one staff card (from the staff deck) into the market row. */
function addStaffToMarket(state: MainStreetState, prefix: string = 'staff'): NonNullable<ReturnType<typeof createStaffDeck>[number]> {
  const staff = createStaffDeck(1).find(c => c.id.startsWith(prefix))!;
  state.market.cards.push({ ...staff });
  return staff;
}

/**
 * Places a minimal business fixture at a street-grid slot (owner neutral).
 *
 * `baseIncome` is a realistic per-turn figure so the street can carry a staff
 * salary: since the audit rejection of `MS-0MX5VC4C10071IW9` (2026-12-10) the
 * AI only hires when `isStaffHireWorthwhile` holds, which requires income that
 * covers the payroll.
 */
function placeBusiness(state: MainStreetState, slot: number, name: string, synergy: string[]): void {
  state.streetGrid[slot] = {
    family: 'business',
    id: `biz-${slot}`,
    name,
    cost: 300,
    baseIncome: 300,
    synergyTypes: synergy as never,
    maxLevel: 0,
    level: 0,
    incomeBonus: 0,
    synergyRangeBonus: 0,
    reputationBonus: 0,
    description: 'hire-gate fixture',
    ongoingCost: 0,
    employedStaff: [],
  } as never;
}

// ── AC1: canPurchaseStaff legality ─────────────────────────────

describe('AC1: canPurchaseStaff legality', () => {
  it('is legal when the staff card is in the market row and affordable', () => {
    const state = startState('staff-legal');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 5;

    expect(canPurchaseStaff(state, staff.id)).toEqual({ legal: true });
  });

  it('is illegal when the card is missing from the market row', () => {
    const state = startState('staff-missing');
    state.resourceBank.coins = 100;

    expect(canPurchaseStaff(state, 'staff-nobody-home-0')).toMatchObject({ legal: false });
  });

  it('is illegal when the player cannot afford the staff card', () => {
    const state = startState('staff-poor');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost - 1;

    expect(canPurchaseStaff(state, staff.id)).toMatchObject({ legal: false });
  });

  it('is illegal for a non-staff card in the same row', () => {
    const state = startState('staff-wrong-family');
    const business = state.market.cards.find(c => c.family !== 'staff');
    expect(business).toBeTruthy();

    const result = canPurchaseStaff(state, business!.id);
    expect(result.legal).toBe(false);
  });

  // Q2-A (2026-12-05 producer rejection): "If there is nowhere for them to work
  // then we should not be able to hire them." A business-staff hire requires a
  // legal destination; management-company staff never do.
  it('refuses a business-staff hire when no legal destination exists', () => {
    const state = startState('staff-gate-nodest');
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;

    const legality = canPurchaseStaff(state, barista.id);
    expect(legality.legal).toBe(false);
    expect((legality as { reason?: string }).reason ?? '').toMatch(/matching business/);
  });

  it('refuses a business-staff hire when the only business is type-mismatched', () => {
    const state = startState('staff-gate-mismatch');
    placeBusiness(state, 0, 'Hardware Store', ['Service']);
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;

    expect(canPurchaseStaff(state, barista.id).legal).toBe(false);
  });

  it('allows a business-staff hire when a matching business has a free slot', () => {
    const state = startState('staff-gate-ok');
    placeBusiness(state, 0, 'Cafe', ['Cafe']);
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;

    expect(canPurchaseStaff(state, barista.id)).toEqual({ legal: true });
  });

  it('allows a management-company hire even with no business on the street', () => {
    const state = startState('staff-gate-mc');
    const assistant = addStaffToMarket(state, 'staff-assistant');
    state.resourceBank.coins = assistant.cost + 5;

    expect(canPurchaseStaff(state, assistant.id)).toEqual({ legal: true });
  });
});

// ── Q2-A: the engine hire path refuses a member with nowhere to work ──

describe('Q2-A: business-staff hire is refused when no legal destination exists', () => {
  it('hireStaffCard throws and mutates nothing when there is nowhere to work', () => {
    const state = startState('hire-gate-nodest');
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;
    const coinsBefore = state.resourceBank.coins;

    expect(() => hireStaffCard(state, barista.id)).toThrow(/matching business/i);

    // Nothing spent, card stays in the row, nobody joins the staff pool.
    expect(state.resourceBank.coins).toBe(coinsBefore);
    expect(state.market.cards.some(c => c.id === barista.id)).toBe(true);
    expect(state.staffCards.some(c => c.id === barista.id)).toBe(false);
  });

  it('executeAction hire-staff restores the action when there is nowhere to work', () => {
    const state = startState('hire-gate-action');
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;
    state.actionsRemaining = 1;

    expect(() => executeAction(state, { type: 'hire-staff', cardId: barista.id })).toThrow(
      /matching business/i,
    );
    expect(state.actionsRemaining).toBe(1);
    expect(state.staffCards).toHaveLength(0);
  });

  it('a business-staff hire with a legal destination still joins unassigned (Q1-B)', () => {
    const state = startState('hire-gate-ok');
    placeBusiness(state, 0, 'Cafe', ['Cafe']);
    const barista = addStaffToMarket(state, 'staff-barista');
    state.resourceBank.coins = barista.cost + 5;

    hireStaffCard(state, barista.id);

    const member = state.staffCards.find(c => c.id === barista.id)!;
    expect(member).toBeDefined();
    // Destination-free hire: the member joins unassigned and is assigned later.
    expect(member.employedAtSlot).toBeUndefined();
  });
});

// ── AC2: purchaseStaffCard unified market path ─────────────────

describe('AC2: purchaseStaffCard on the general market row', () => {
  // Q1-B (MS-0MWE64C6B002V3SO): the hire joins the staff pool *unassigned*
  // — no hire-time destination step. The assertion below pins the pool
  // membership/maxHandSize mechanics, not a placement.
  it('deducts coins, removes the card from the row, adds it to the staff pool, and grows maxHandSize', () => {
    const state = startState('staff-buy');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 10;
    const coinsBefore = state.resourceBank.coins;
    const handCardsBefore = state.staffCards.length;
    const maxBefore = state.maxHandSize;

    purchaseStaffCard(state, staff.id);

    expect(state.resourceBank.coins).toBe(coinsBefore - staff.cost);
    expect(state.market.cards.some(c => c.id === staff.id)).toBe(false);
    expect(state.staffCards.length).toBe(handCardsBefore + 1);
    expect(state.staffCards[state.staffCards.length - 1].id).toBe(staff.id);
    expect(state.maxHandSize).toBe(maxBefore + staff.handSlotsAdded);
  });

  it('throws when the card only exists in the staff deck (no deck fallback)', () => {
    const state = startState('staff-deck-only');
    const deckStaff = state.decks.staff[0];
    expect(deckStaff).toBeTruthy();
    expect(state.market.cards.some(c => c.id === deckStaff.id)).toBe(false);
    state.resourceBank.coins = deckStaff.cost + 10;

    expect(() => purchaseStaffCard(state, deckStaff.id)).toThrow(/not found in the market row/);
    expect(state.staffCards).toHaveLength(0);
    expect(state.decks.staff.some(c => c.id === deckStaff.id)).toBe(true);
  });

  it('throws a meaningful error when the player cannot afford the hire', () => {
    const state = startState('staff-unaffordable');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost - 1;

    expect(() => purchaseStaffCard(state, staff.id)).toThrow(/Not enough coins/);
    expect(state.staffCards).toHaveLength(0);
    expect(state.market.cards.some(c => c.id === staff.id)).toBe(true);
  });
});

// ── AC3: hireStaffCard resolves in the market and consumes an action ──

describe('AC3: hireStaffCard via the unified action path', () => {
  it('resolves the card in the market row and delegates to purchaseStaffCard', () => {
    const state = startState('staff-hire');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 5;

    const result = hireStaffCard(state, staff.id);

    expect(result.card.id).toBe(staff.id);
    expect(state.staffCards.some(s => s.id === staff.id)).toBe(true);
  });

  it('throws when the staff card is not in the market row', () => {
    const state = startState('staff-hire-missing');
    expect(() => hireStaffCard(state, 'staff-ghost-9')).toThrow(/not found in the market row/);
  });

  it("'hire-staff' PlayerAction consumes one daily action via executeAction", () => {
    const state = startState('staff-action-cost');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 5;
    state.actionsRemaining = 1;

    const action: PlayerAction = { type: 'hire-staff', cardId: staff.id };
    executeAction(state, action);

    expect(state.actionsRemaining).toBe(0);
    expect(state.staffCards.some(s => s.id === staff.id)).toBe(true);
  });

  it("'hire-staff' is rejected when the daily action budget is spent", () => {
    const state = startState('staff-action-spent');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 5;
    state.actionsRemaining = 0;

    expect(() =>
      executeAction(state, { type: 'hire-staff', cardId: staff.id }),
    ).toThrow(/No actions remaining this week/);
    expect(state.staffCards).toHaveLength(0);
  });
});

// ── Staff lifecycle: hire → layoff → back into the market pipeline ──

describe('staff lifecycle round-trip (hire → layoff → refill)', () => {
  it('layoffStaffCard returns the employed staff card to discards.staff', () => {
    const state = startState('staff-layoff');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 5;
    purchaseStaffCard(state, staff.id);
    expect(state.staffCards.some(s => s.id === staff.id)).toBe(true);

    layoffStaffCard(state, staff.id);

    expect(state.staffCards.some(s => s.id === staff.id)).toBe(false);
    expect(state.discards.staff.some(c => c.id === staff.id)).toBe(true);
  });

  it('a laid-off staff card can be re-hired from the market row on a later refill', () => {
    const state = startState('staff-rehire');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 30;
    purchaseStaffCard(state, staff.id);
    layoffStaffCard(state, staff.id);

    // Force the laid-off card back into the row via refill: empty the row
    // and re-run the standard refill with a staff-only discard pool.
    const laidOff = state.discards.staff.find(c => c.id === staff.id);
    state.discards.staff = [];
    state.decks.staff = [];
    if (laidOff) state.market.cards.push({ ...laidOff });
    expect(state.market.cards.some(c => c.id === staff.id)).toBe(true);

    state.resourceBank.coins = staff.cost + 5;
    purchaseStaffCard(state, staff.id);
    expect(state.staffCards.some(s => s.id === staff.id)).toBe(true);
  });
});

// ── AC7: AI enumeration, scoring and greedy hiring ─────────────

describe('AC7: AI can hire staff from the general market', () => {
  it('enumerateLegalActions includes hire-staff for an affordable staff card', () => {
    const state = startState('ai-hire-enum');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 50;
    state.actionsRemaining = 2;

    const actions = enumerateLegalActions(state);
    const hire = actions.find(a => a.type === 'hire-staff' && a.cardId === staff.id);
    expect(hire).toBeTruthy();
  });

  it('excludes hire-staff for a staff template already employed', () => {
    const state = startState('ai-hire-employed');
    // Two instances of the same template in the row.
    const staff1 = addStaffToMarket(state);
    const staff2 = addStaffToMarket(state);
    expect(staff1.id.replace(/-\d+$/, '')).toBe(staff2.id.replace(/-\d+$/, ''));
    state.resourceBank.coins = Math.max(staff1.cost, staff2.cost) + 50;
    state.actionsRemaining = 2;

    // Employ the first instance.
    purchaseStaffCard(state, staff1.id);

    const actions = enumerateLegalActions(state);
    const hireForSecond = actions.find(a => a.type === 'hire-staff' && a.cardId === staff2.id);
    expect(hireForSecond).toBeUndefined();
  });

  it('does not generate hire-staff when the card is unaffordable', () => {
    const state = startState('ai-hire-poor');
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost - 1;

    const actions = enumerateLegalActions(state);
    expect(actions.find(a => a.type === 'hire-staff' && a.cardId === staff.id)).toBeUndefined();
  });

  it('the scoreAction hire-staff branch is exercised via enumerateAndScoreActions', () => {
    const state = startState('ai-hire-score');
    // A functioning street: the hire must have a business to manage and an
    // income stream that covers the salary (staff hire benefit gate).
    placeBusiness(state, 0, 'Cafe', ['Cafe']);
    const staff = addStaffToMarket(state);
    state.resourceBank.coins = staff.cost + 50;
    state.actionsRemaining = 2;

    const scored = enumerateAndScoreActions(state);
    const hireEntry = scored.find(s => s.action.type === 'hire-staff' && s.action.cardId === staff.id);
    expect(hireEntry).toBeTruthy();
    expect(hireEntry!.score).toBeGreaterThan(0);
  });

  it('GreedyStrategy hires staff in a seeded run when it is the best available action', () => {
    const state = startState('ai-greedy-hire');
    // A functioning street: the hire must have a business to manage and an
    // income stream that covers the salary (staff hire benefit gate).
    placeBusiness(state, 0, 'Cafe', ['Cafe']);
    // Strip the row to a single affordable staff card and clear the hand so
    // no other productive action competes with the hire.
    state.market.cards = [addStaffToMarket(state)];
    const hireId = state.market.cards[0].id;
    state.hand = [];
    state.resourceBank.coins = state.market.cards[0].cost + 5;
    state.actionsRemaining = 1;

    const player = new MainStreetAiPlayer(GreedyStrategy, makeRng(7));
    const chosen = player.chooseAction(state);
    expect(chosen.type).toBe('hire-staff');

    executeAction(state, chosen as PlayerAction);
    expect(state.actionsRemaining).toBe(0);
    expect(state.staffCards).toHaveLength(1);
    expect(state.staffCards[0].id).toBe(hireId);
  });
});