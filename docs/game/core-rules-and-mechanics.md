# Main Street: Core Rules and Mechanics

---

## 1. Game Overview

**Main Street** is a single‑player, turn‑based tableau card game built on the **Tableau Card Engine**. The player takes the role of a town planner revitalising a small main street by purchasing and placing business cards in a 10‑slot street grid. Each turn represents one week. Adjacent (including diagonally adjacent) businesses generate synergy bonuses, earn coins, and increase the town’s reputation. The game ends when a win or loss condition is met (default presets impose **no turn limit**; a turn limit is opt-in via an explicit `maxTurns` config — CG-0MSLXJCHH001DLIO). The design prioritises a fast‑to‑prototype core loop while delivering reusable engine components (grid, adjacency resolver, market, resource bank).

---

## 1.1 Time and Terminology

Main Street uses a single time model: **one turn = one week** of in-world time.
The annual calendar advances one week per turn (`state.week` / `state.year`),
and the HUD renders `Week W · Year Y`.

Canonical vocabulary — use these terms consistently in code, docs, tutorials,
and all user-facing text:

| Term | Meaning |
|------|---------|
| **Turn** | The atomic unit of play; the activity-log header is `Turn N`. |
| **Week** | The in-world duration of one turn. Write "this week" / "next week". |
| **WeekStart** | The phase that opens a turn and composes the action budget. |

**Do not** use "day", "today", "tomorrow", "overnight", or "same-week" as
synonyms for a turn. Non-turn uses of "day" are fine where they are proper
names (e.g. *Day Spa*, *Rainy Day*, *Volunteer Day*, *Farmers Market Day*,
*St Brigid's Day*, *May Day / Bealtaine*).

This rule is enforced by `scripts/check-terminology-guards.sh`; run it before
committing changes to player-facing text or docs.

---

## 2. Core Concepts

| Concept | Definition |
|---------|------------|
| **Slot** | A single cell in the 10‑slot **Street Grid** (rendered as a 2‑row × 5‑column layout) where a Business card may be placed. Slots are indexed 0‑9.
| **Business Card** | A card representing a shop or service. It has a cost, a base income, one or more **Synergy Types**, and optional **Upgrade Paths**.
| **Synergy Type** | A tag (e.g., *Food*, *Culture*, *Commerce*) that determines adjacency bonuses. When two adjacent businesses — orthogonally or **diagonally adjacent** (8‑way / Chebyshev adjacency, default range 1) — share a synergy type and are of **different base types** (different template IDs), each gains a **Synergy Bonus** equal to a percentage of its own effective base income per matching neighbor. The per-card synergy rate defaults to 50% (0.5) and is configurable via `synergyCoinBonus`. Same-type adjacent businesses do not receive synergy from each other.
| **Market** | The face‑up cards the player may purchase each turn. A single row of exactly **3 cards** (CG-0MSTOATDT009BRX2): 1–2 Business/Community‑Space cards, 0–1 Upgrade, 0–1 Investment event (combinations 2B+1U, 2B+1E, or 1B+1U+1E). Incidents are not purchasable; they populate a hidden face‑down **Incident Deck** instead (CG-0MSTOATDP000JNHH).
| **Resource Bank** | Holds the player's **Coins** (currency) and **Reputation** (plain score count). Coins start at 8 and Reputation starts at 3.
| **Turn** | A full week consisting of several phases (see Section 5). Turn number increments after the **week end**.
| **Event Card** | A card that triggers a one‑off effect (e.g., Festival, Tax, Storm). **Investment** events are taken from the single market row (**1 action**, no coins at take) and held until played (cost at play); **Incident** events resolve automatically from the face-down incident deck (CG-0MSTOATDP000JNHH).
| **Incident Deck** | A hidden face‑down deck of Incident cards (card back + remaining count only). Each turn the top card is revealed and resolved at the end of the turn; when the deck is exhausted, resolved events are reshuffled back in with the order rebuilt constraint‑aware (repeat‑spacing / streak limits, CG-0MSTOATDP000JNHH). A **management-company** staff member with the peek ability (`staff-lookout`, the Lookout) can look at the top card once per turn as an action.
| **Upgrade Card** | A card that modifies a specific Business card (e.g., upgrade a Bakery to a Patisserie, increasing income and synergy range).
| **Challenge** | A optional meta‑goal (e.g., *Build a Foodie Row*) that grants a bonus score at the end of the game if satisfied. The catalogue spans 6 categories: synergy, placement, resource, upgrade, cross-cutting and the newer **economic** category (MS-0MUI7ZJK8003HY9J), which currently holds the single **Serial Seller** challenge (sell 3+ street businesses in one game). Progress-capable challenges (e.g. Serial Seller) declare a `progress()` provider and the challenge HUD renders `<current>/<target>` (e.g. `2/3`) on their row.

---

## 3. Card Types and Anatomy

### 3.1 Business Card

| Field | Type | Description |
|-------|------|-------------|
| **Name** | string | Human‑readable title (e.g., *Bakery*). |
| **Cost** | number (coins) | Purchase price from the market. |
| **Base Income** | number (coins per turn) | Income generated each **WeekStart** before synergy. |
| **Synergy Types** | string[] | One or more tags that interact with adjacent cards (e.g., `Food`). |
| **Upgrade Path** | string (optional) | Identifier of the Upgrade card that can transform this business. |
| **Max Level** | number (optional) | Number of upgrade steps (default 1). |
| **Reputation Per Turn** | number (optional) | Reputation contributed each turn during IncomePhase (e.g., Clinic provides +160 rep/turn). Default 0. |
| **Ongoing Cost** | number (coins per turn) | Per‑turn running cost deducted each **IncomePhase** for business cards placed on the street grid. Cards held in hand are not charged (CG-0MTC31LN3000UHDY); sold cards are not charged either (CG-0MU3VH7QW006A2XA). Defaults to 0 for cards without a CSV value. Mirrors the StaffCard/CommunitySpaceCard `ongoingCost` mechanic. |
| **Description** | string | Flavor text and any special rules. |

> **Business ongoing costs are deducted in the IncomePhase.** Business cards with `ongoingCost > 0` **placed on the street grid** have their total running cost deducted from coins each turn, alongside staff and community-space costs (CG-0MSVYPEZ90085SHE). Business cards held in the player's hand are not yet active and do **not** incur running costs (CG-0MTC31LN3000UHDY), and **sold** street cards are excluded from the deduction entirely (CG-0MU3VH7QW006A2XA) — a sold card is an inert synergy anchor, so it neither earns nor costs. The deduction is **clamped at 0 coins** — the player is never driven below zero — and both the deduction and any shortfall are logged to the activity log.

**Example Business Card (JSON‑like)**
```json
{
  "name": "Bakery",
  "cost": 3,
  "baseIncome": 2,
  "synergyTypes": ["Food"],
  "upgradePath": "Bakery→Patisserie",
  "description": "Provides warm pastries. Gains {SYNERGY_RATE} of base income per adjacent Food business."
}
```

> **Display note:** Business/community-space synergy descriptions use the `{SYNERGY_RATE}` token, resolved at render time to the **effective percentage** — the card's `synergyCoinBonus` (default 0.5) × the difficulty preset multiplier `synergyBonusPerNeighbor` (Easy 0.5 / Medium 0.35 / Hard 0.25, re-tuned by CG-0MSP26Q5N002EH8P). For example, a default-rate Bakery shows 25% on Easy, 17.5% on Medium, and 12.5% on Hard. Event-card effects ("+100 coins per X business") are genuine `coinDelta` effects and always remain absolute; reputation synergy (`synergyRepBonus`) also remains absolute by design.

### 3.2 Event Card

| Field | Type | Description |
|-------|------|-------------|
| **Name** | string | Title of the event (e.g., *Local Festival*). |
| **Trigger** | enum {`Investment`, `Incident`} | When the event resolves. **Investment** events are player‑bought (generally positive) and held until played. **Incident** events happen automatically (generally negative). |
| **Effect** | string (DSL) | Human‑readable description of the effect (e.g., `+200 coins to all Food businesses`). |
| **Target** | enum {`All`, `SpecificSynergy`, `RandomBusiness`} | Scope of the effect. |
| **Piggyback-eligible** | boolean (optional) | When `true`, this Investment event is an "organiser" card (festivals, fairs, celebrations) that lets every other active seat in competitive mode (N ≥ 2) piggyback: an automatic 50% free-ride share of the rewards, with an optional join-fully upgrade (150% of the paid cost for 100% of the rewards). Defaults to absent (not eligible) for backward compatibility — see §6.1. |

**Example Event Card**
```json
{
  "name": "Local Festival",
  "trigger": "Investment",
  "effect": "+200 coins to all Culture businesses and +100 reputation.",
  "target": "SpecificSynergy",
  "piggybackable": true
}
```

### 3.3 Upgrade Card

| Field | Type | Description |
|-------|------|-------------|
| **Name** | string | Title (e.g., *Upgrade to Patisserie*). |
| **Target Business** | string | Exact name of the business this upgrade applies to. |
| **Cost** | number (coins) | Purchase price from the market. |
| **Income Bonus** | number (coins) | Additional income added to the base income after upgrade. |
| **Reputation Bonus** | number (optional) | Additional reputation contributed each turn (e.g., Medical Center provides +10 rep/turn). Default 0. |
| **Synergy Range Bonus** | number (optional) | Extends the adjacency range for synergy (e.g., from 1 slot to 2 slots). |
| **Description** | string | Flavor text. |

**Example Upgrade Card**
```json
{
  "name": "Upgrade to Patisserie",
  "targetBusiness": "Bakery",
  "cost": 4,
  "incomeBonus": 1,
  "synergyRangeBonus": 1,
  "description": "Turns a Bakery into a Patisserie, increasing income and allowing synergy with businesses two slots away."
}
```

### 3.4 Community Space Card

Community space cards (e.g. Park, Library) are a separate card family (`community-space`) placed on the street grid alongside business cards. They share the same mechanical behavior as businesses (grid placement, synergy bonuses, upgrade path, level tracking) but are classified differently for thematic clarity.

| Field | Type | Description |
|-------|------|-------------|
| **Name** | string | Human‑readable title (e.g., *Library*). |
| **Cost** | number (coins) | Purchase price from the market. |
| **Base Income** | number (coins per turn) | Income generated each **IncomePhase** before synergy. Some community spaces earn no income at all (e.g. Library `baseIncome = 0`). |
| **Ongoing Cost** | number (coins per turn) | Per‑turn running cost deducted each **IncomePhase** (e.g. Library costs 25 coins/turn to run). Defaults to 0. Mirrors the StaffCard `ongoingCost` mechanic. |
| **Reputation Per Turn** | number (optional) | Reputation contributed each turn during IncomePhase (e.g. Library provides +40 rep/turn). Default 0. |
| **Synergy Types** | string[] | One or more tags that interact with adjacent cards (e.g., `Culture`). |
| **Upgrade Path** | string (optional) | Identifier of the Upgrade card that can transform this community space. |
| **Max Level** | number (optional) | Number of upgrade steps (default 1). |
| **Description** | string | Flavor text and any special rules. |

> **Ongoing costs are deducted in the IncomePhase.** Community spaces with `ongoingCost > 0` have their total running cost deducted from coins each turn (after income is credited, alongside staff card costs). Sold community-space cards are excluded from the deduction (CG-0MU3VH7QW006A2XA). The deduction is **clamped at 0 coins** — the player is never driven below zero — and both the deduction and any shortfall are logged to the activity log.

---

## 4. Game State Model

The engine maintains a single **GameState** object with the following fields (illustrated in TypeScript for reference):

```ts
interface GameState {
  turn: number; // starts at 1
  phase: TurnPhase; // WeekStart | MarketPhase | InvestmentResolution | IncomePhase | IncidentPhase | EndCheck
  streetGrid: (BusinessCard | CommunitySpaceCard | null)[]; // length = GRID_SIZE (default 10)
  market: {
    cards: (BusinessCard | CommunitySpaceCard | UpgradeCard | EventCard)[]; // single row, exactly 3 slots
  };
  incidentDeck: EventCard[];  // Face-down incident deck; top card reveals and resolves at end of turn
  resourceBank: {
    coins: number; // start = 8
    reputation: number; // start = 3
  };
  decks: {
    business: BusinessCard[];
    communitySpace: CommunitySpaceCard[];
    event: EventCard[];    // Contains both Investment and Incident cards
    upgrade: UpgradeCard[];
  };
  hand: (BusinessCard | CommunitySpaceCard | UpgradeCard | EventCard)[]; // merged hand: any mix, up to maxHandSize
  maxHandSize: number;                 // starts at 3, growable via management-company staff handSlotsAdded (no hard cap); per-seat in competitive play (bound seat's own capacity)
  challengesCompleted: string[]; // IDs of achieved challenges
  marketRefreshesThisTurn: number;     // re-rolls made this turn; drives the escalating paid cost, reset at WeekStart (MS-0MTR6ZRF5007PWNZ)
  investorFreeRerollUsedThisTurn: boolean; // per-turn Investor free re-roll gate, reset at WeekStart (MS-0MTISBYLS009936W)
}
```

**Key components**
- **Grid<T>** – generic NxM grid (used here as 1x10), now using the reusable `@core-engine` `Grid` type.
- **AdjacencyResolver** – computes synergy bonuses based on shared `synergyTypes` and proximity (8‑way / Chebyshev adjacency: orthogonal **and diagonal** neighbors at default range 1, extendable by upgrades) via `@core-engine/SpatialRules`.
- **Market** – a single row of 3 face‑up cards drawn from the Business, Community Space, Upgrade, and Event (Investment‑trigger) decks, always with ≥1 Business/Community‑Space card. The row is refilled at week start; taking a card to hand costs **1 action** (CG-0MSTOF1N5005PK2R businesses, CG-0MTFWBNL30043ZBM events) but no coins, and the listed cost is paid when the card is played or placed.
- **Incident Deck** – hidden face-down deck of Incident cards, order rebuilt constraint-aware at build/reshuffle (CG-0MSTOATDP000JNHH). The top card reveals and resolves each turn during IncidentPhase; when the deck runs out, resolved events are shuffled back in.
- **ActiveEffect System** – some events (e.g. `evt-flu-outbreak`) create duration-based modifiers instead of one-shot deltas. ActiveEffects are tracked in `state.activeEffects: ActiveEffect[]` and decay each turn during EndCheck. See [ActiveEffect System](#-activeeffect-system) below.
- **ResourceBank** – tracks `coins` (start 8) and `reputation` (start 3). Reputation can increase during the IncomePhase via `reputationPerTurn` from certain Health-synergy cards (e.g. Clinic provides +160 rep/turn). Reputation also counts 1:1 toward the final score (`finalScore = coins + reputation + challengeBonuses`).

### Spatial API migration note

Main Street stores the street as a 10-slot row-major array rendered as a 2x5 `Grid` and calls `neighbors()` from `@core-engine/SpatialRules` with **Chebyshev distance (8-way adjacency)** — diagonally adjacent slots count at every range (CG-0MSP1HCAS00785MP). Default range 1 checks all 8 surrounding slots; `synergyRangeBonus` upgrades expand the radius as larger 8-way squares.

**Expanded lattice — city-block grid (CG-0MT5Y1X5T001M4S6).** The 10-slot board is the `1×1` case of a general city-block grid of `5×2` street cells. Each street **owns its own ten plots** — neighbouring streets never share a plot — so street cells are tiled at a stride of exactly `(STREET_COLS, STREET_ROWS) = (5, 2)` and the world grid is the solid rectangle `worldSlotCount(cols, rows) = (STREET_COLS·cols) × (STREET_ROWS·rows)` (10 / 20 / 20 / 40 / 60 / 90 for 1×1, 2×1, 1×2, 2×2, 3×2, 3×3), with world indices ordered row-major (worldY, then worldX). **Roads** are a purely visual layer drawn in the gaps between street blocks (see below); they never consume world slots. Because the world set is a contiguous rectangle, 8-way Chebyshev adjacency over world coordinates is exactly the adjacency the player sees — including across a road, so the plot on one street's edge is adjacent to the neighbouring street's edge plot and cross-street synergy still works. `MainStreetAdjacency`, `MainStreetState` and the map renderer (`MainStreetMapView`) share this single model.

> **History:** the lattice previously shared each street's touching seam with its neighbour (a "planar seam-sharing" model, 10/18/15/27/39/52 plots, in which a four-way intersection collapsed to one shared card slot). That merged adjacent streets into a single solid block of plots, so it was replaced by the city-block grid above; the shared-seam model and its save format were removed rather than migrated.

**Map camera and zoom (CG-0MTH9OVMC001V44E).** The street is viewed through a **map-style camera**, and zoom is **always available** — it is never gated by milestones, turns, or resources. Controls: the mouse wheel over the street band, the on-screen `−` / `+` controls, the `+` / `-` keys, the arrow keys to pan, and `0` to reset the framing. Zoom level 1 is the legacy 10-slot framing; each level out scales the map by `1 / level` (maximum level 4). **Zooming out auto-grows the displayed lattice** — level *N* grows it to `(2N−1)×(2N−1)` street cells — so the neighbouring streets are actually revealed and rendered as the player zooms out (CG-0MT5Y1X5T001M4S6). The view lattice only ever grows: zooming back in keeps the revealed streets, and the camera rect (through `visibleMapSlots()`) culls whatever is off-screen, so a larger-than-needed lattice never renders extra streets. A restored camera at a higher zoom level (checkpoint/load) re-grows the lattice the same way, so a save taken while zoomed out rehydrates with its neighbouring streets visible. Only the street layer is transformed — the HUD (market, hand, log, challenges) stays fixed and the map is clipped to the street band, so revealed streets can never overdraw the HUD. `scene.setStreetViewLattice(cols, rows)` sets how many street cells the map displays manually (extra cells are view-only); `scene.setStreetPlayableLattice(cols, rows)` grows the **playable** board itself, re-indexing `state.streetGrid` by world position so placed cards, sold flags and ownership tags survive. The playable board defaults to `1×1`, so the shipping game is unchanged unless a caller expands it — zooming out reveals neighbouring streets as **view-only** cells until the playable board is expanded.

**Roads (CG-0MT5Y1X5T001M4S6).** A road band is drawn between every pair of adjacent streets, plus a band along each outer edge, so the board reads as a grid of streets in rows and columns rather than one solid block of plots. Each band is a grey rectangle (`ROAD_COLOUR`) with a dashed white centre line down its middle (`ROAD_MARKING_COLOUR`, `ROAD_DASH_PERIOD` / `ROAD_DASH_LENGTH`), with a **single thickness in both directions** (`roadBandThickness` = `ROAD_BAND_RATIO` of the smaller plot pitch, ≈57px at the canonical layout) and drawn into the camera-transformed street layer by `MainStreetRenderer.drawStreetRoads()` from `MainStreetMapView.mapRoadBands()`. The street band the map is clipped to (`streetViewportRect`) is the street's plot area **plus one road band on every side**, and the street block is shifted right by one road band in the SLL adapter so the **whole road ring is visible at the default 1× zoom** on all four edges (the village sits 20px from the left edge otherwise, less than one road). Because that band is exactly tangent to a neighbouring street's plot edge, viewport culling treats a zero-area (tangent) overlap as off-screen. Roads are decoration only: they never occupy a world slot and never affect adjacency, income or synergy. The road grid grows with the lattice as the camera zooms out.

---

## 5. Turn / Round Structure

The turn follows a deterministic state‑machine that repeats each week. The diagram below is a Mermaid **state diagram** that doubles as a flowchart for designers and developers.

```mermaid
stateDiagram-v2
    [*] --> WeekStart
    WeekStart --> MarketPhase: Show market (single 3-card row, always ≥1 business)
    MarketPhase --> ActionPhase: Player purchases/places/upgrades (+ play held Investment)
    ActionPhase --> InvestmentResolution: Auto‑resolve held Investment if not played
    InvestmentResolution --> IncomePhase: Collect Base Income + Synergy Bonuses
    IncomePhase --> IncidentPhase: Reveal and resolve top of incident deck
    IncidentPhase --> EndCheck: Loan repayment, bailout offer, then win/loss
    EndCheck --> WeekStart: Loop to next turn
```

**Phase details**
1. **WeekStart** – Increment `turn` counter, reset the per-turn flags — including the Investor free-re-roll gate (`investorFreeRerollUsedThisTurn`) and the re-roll escalation counter (`marketRefreshesThisTurn`) — and refill the single market row.
2. **MarketPhase** – The market shows one 3‑card row (1–2 Business/Community‑Space, 0–1 Upgrade, 0–1 Investment event). Taking a card to hand costs **1 action** (bounded additionally by hand capacity); the card's cost is paid when placed/played (cost‑at‑play).
3. **ActionPhase** – The player resolves purchases:
   - **Buy Business** → `resourceBank.coins -= cost` → place card into a chosen empty slot.
   - **Buy Upgrade** → `resourceBank.coins -= cost` → apply upgrade effects to the targeted Business.
   - **Take Event (Investment)** → add the event card to the player's hand for **1 action** (bounded by `maxHandSize`). The player may play it during MarketPhase via a `play-event` action, paying its cost then.
   - **Play Event (from hand)** → resolve an Investment event card from the hand immediately and remove it. In competitive mode (N ≥ 2) a piggyback-eligible organiser event additionally raises one pending piggyback decision per other active seat (see §6.1).
4. **InvestmentResolution** – Reserved phase; Investment events are **not** auto‑resolved here. Unplayed events persist in the hand until the player plays them during a later MarketPhase.
5. **IncomePhase** – For each placed Business, compute:
   - `totalIncome = roundInt((effectiveBase + synergyBonus) × duplicateFactor)`, where `effectiveBase = (baseIncome + incomeBonus) × sameTypePenalty` and `synergyBonus = effectiveBase × synergyCoinBonus × synergyBonusPerNeighbor × N`. Synergy uses a percentage-based formula: each matching neighbor (8‑way adjacent, including diagonal) contributes a percentage of the source business's effective base income, scaled by the difficulty preset multiplier. Synergy is only earned from adjacent neighbors of **different base types** (template IDs). Same-type adjacent businesses: synergy is nullified (0 contribution), and base income (including any income bonus from upgrades) is reduced to **60%**; the street-wide duplicate factor (see *Market Saturation (Duplicate Businesses)* below) stacks multiplicatively on top.
   - `resourceBank.coins += totalIncome`.
   - `totalReputationPerTurn` is calculated from all placed cards (some Health-synergy cards like the Clinic provide `reputationPerTurn`). Upgrades may also contribute `reputationBonus`. Synergy reputation from adjacent neighbors is only earned from **different-type** businesses; same-type neighbors contribute 0 reputation synergy.
   - `resourceBank.reputation += totalReputationPerTurn`.
   - **Ongoing costs** (staff cards, community-space cards, and business cards **placed on the street grid** with `ongoingCost > 0` — e.g. the Library's 25 coins/turn; business cards held in hand are not charged, CG-0MTC31LN3000UHDY) are deducted from coins after income. Deductions are clamped at 0 coins (the player is never driven below zero) and logged.

   > **Card display shows the effective totals (MS-0MW6H9A47001B1QT).** Every card face and hover tooltip shows the per-turn income and reputation the engine actually credits for that instance — base + upgrade bonus + adjacent synergy + duplicate factor + staff bonuses — resolved through the shared read-only `computeEffectiveCardValues()`. The tooltip also breaks the total into its components, so a placed card can never display stale base-only figures. Staff bonuses are folded in read-only (the adjacency caches `currentIncome` / `currentReputationPerTurn` are never mutated). A hand/market instance has no board position, so position-dependent modifiers (synergy, the same-type penalty, slot-bound staff buffs) are zero, while its upgrade bonus and duplicate/saturation factor still apply — the instance counts itself once when deriving its own saturation factor.

### Market Saturation (Duplicate Businesses)

When two or more businesses of the same base type occupy the **same street**, each earns a reduced share of its usual coin income:

| Copies on Street | Income Factor |
|-------------------|---------------|
| 1                 | 1 (full)      |
| 2                 | 2/3           |
| 3                 | 1/2           |
| 4+                | 1/3           |

The factor applies to the business's **total coin income** — base after the adjacent same-type 60% penalty plus adjacency synergy — and the two penalties stack **multiplicatively**: `totalIncome = roundInt((effectiveBase + synergyBonus) × duplicateFactor)`. The factor is a coin-income rule only: **reputation is not affected**.

**Street scoping.** "Same street" means the same 5×2 street cell: the default 1×1 board is a single street, so all ten plots saturate together. Duplicates on different streets do not interact. Community-space cards are excluded from both the count and the factor. **Sold businesses still count toward saturation** — a sold card earns no income itself (so it is excluded from the factor), but it keeps its type saturated on the street.

   > **Per-seat credits and per-seat income presentation (competitive).** In
   > human-vs-AI games the IncomePhase runs for **every** seat and credits that
   > seat's own `PlayerRecord.coins` / `.reputation` (`applyCompetitiveIncome`),
   > never the shared `resourceBank`; single-player's one wallet is unchanged
   > (`applyIncome`). The end-of-turn animation mirrors that ownership: each
   > slot carries its owning seat (`SlotPhaseBreakdown.ownerId`) and every
   > HUD-bound income flight resolves its destination through
   > `flightTargetFor` — the human seat's coins/reputation land on the shared
   > HUD counters, an AI seat's land on its own competitive-scoreboard summary
   > anchor (the documented stopgap until a real AI bank exists), and only the
   > human seat moves or pops the shared HUD totals. This is presentation only:
   > it never changes the economy, the closing order (Income → Incident →
   > EndCheck) or the credited totals. See
   > `docs/game/ux-visual-audio.md` → *HUD resource anchors — single source of
   > truth for flight destinations* and *End-of-turn income presentation*.
6. **IncidentPhase** – Reveal and resolve the top card of the face‑down incident deck. The player knows only how many incidents remain (card back + count); the revealed card's effect posts to the activity log. When the deck is exhausted, resolved events are reshuffled back in with the order rebuilt constraint‑aware (CG-0MSTOATDP000JNHH).
7. **EndCheck** – Apply the scheduled repayment to every active loan (§5.1), offer a bailout loan to a seat at `coins < 0` with no active loan (the closing pauses on the offer), then evaluate win/loss conditions.
8. Loop back to **WeekStart** for the next turn.

The turn ends when either:
- The player meets a **Win Condition** (Section 7), **or**
- A **Loss Condition** (Section 8) triggers.

Default presets impose **no turn limit** (CG-0MSLXJCHH001DLIO): a player who keeps coins >= 0 and reputation > 0 can pass turns indefinitely without winning — passive play simply never reaches the score threshold. Configs that explicitly set `maxTurns` additionally end the turn when `turn >= maxTurns` (via the turn-limit victory/exhaustion paths below).

### 5.1 Bank loans (credit, repayment and bailout)

A loan converts future income into present coins: the principal is credited to the
borrower's wallet immediately and repaid as a fixed per-turn amount until the term
expires (Bank Loans epic MS-0MVL6DZI0000F6CG). Loans exist so that one bad week does
not end a run — the bankruptcy bailout below offers one *before* the loss is declared.

**Loan menu.** The menu is configuration data (`config.loanOptions`,
`config.loansEnabled`, `config.loanInterestRate`). The `Easy` / `Medium` / `Hard` presets
enable loans at a flat **10 %** interest rate; headless / simulation configs default
`loansEnabled` to `false`, so existing Monte Carlo and balance baselines are unchanged
until a simulation opts in. The default menu:

| Option | Principal | Term | Per-turn repayment | Total repayment |
|--------|-----------|------|--------------------|-----------------|
| Small | 300 coins | 3 weeks | 110 coins | 330 coins |
| Medium | 600 coins | 6 weeks | 110 coins | 660 coins |
| Large | 1000 coins | 10 weeks | 110 coins | 1100 coins |

**Repayment maths.** Flat interest over the whole term — no compounding and no interest
charged on the outstanding balance:

```
totalRepayment   = round(principal × (1 + loanInterestRate))
perTurnRepayment = round(totalRepayment / termTurns)
```

So the seed's worked example, **600 over 6 turns**, gives `round(600 × 1.10) = 660` total
→ `round(660 / 6) = 110` per week. All three default options happen to land on
110 coins/week, making the menu a pure duration-versus-size trade-off (config data, so
re-balancing is an edit rather than a code change).

**Rules.**

- **No action cost.** Taking a loan is not an action-type operation: it never decrements
  the weekly action budget or the banked reserve (§6.0). The `takeLoan` command is
  legal in the **MarketPhase**, and — through the explicit `allowDuringClosing` opt-in
  only — during the acting seat's own deferred-closing pause (the End of Turn summary
  window, MS-0MVXYCIU00053HL1). Every other rule in this section still applies there.
- **Two entry points.** Mid-game, the **[ Bank Loan ]** button on the End of Turn
  summary opens the loan selector: one row per `config.loanOptions` entry with its
  per-turn and total repayment, plus Cancel. The button is enabled only when
  `config.loansEnabled` is `true` and the seat holds no active loan; otherwise it is
  disabled with a reason-specific hint (loans disabled, no configured options, or the
  outstanding obligation). Taking a loan there costs no action point and does not
  advance the day — **[ Next Turn ]** remains the only way to resume the closing. The
  bailout dialog below is the second entry point. The single-player End of Turn panel
  offers the button to the acting seat; the competitive per-seat Turn Summary panel
  offers it to the **human seat only** (same rules: loans enabled, no active loan on
  that seat, a configured menu), with the take booked to that seat via an explicit
  `ownerId` — never to the round-robin `activePlayerId` (MS-0MW4YUHOU00474HZ). AI
  seats keep the bailout-only policy and never get a proactive loan affordance.
- **One active loan per player.** A seat that already holds an active loan cannot take
  or accept another; the attempt is rejected with a clear, user-facing reason and no
  resource change. Debt never stacks.
- **Unconditional per-turn repayment.** At the end of every turn in which a seat holds
  an active loan, the closing sequence (after income, ongoing costs and the incident,
  ahead of the end-condition checks) debits exactly `perTurnRepayment` through the
  existing `EconomyLedger` / `resourceBank` sync path and writes one `loss`
  activity-log row. The deduction is **never clamped**: a payment larger than the
  wallet leaves `coins < 0`, and the ordinary bankruptcy path of §8 decides the outcome
  (a seat already repaying simply goes bankrupt). The deduction is recorded as a one-off
  expense in the turn's net summary row, the loan is retired after `termTurns`
  payments, and no further deductions occur.
- **Visible obligation.** Accepting a loan logs the amount, term and per-turn
  repayment, and while the loan is active the HUD shows what is still owed —
  `Loan: 110 coins/turn, 6 turns left` (compact `Loan: 110/turn, 6 left` on the
  competitive scoreboard) — so the debt burden is never hidden.
- **First instalment timing.** A loan accepted during a closing — the bailout offer,
  or the End of Turn summary's mid-game selector — pays its first instalment on the
  **next** turn, so accepting a loan can never immediately re-bankrupt the seat it
  just rescued.
- **The offer states the shortfall.** The bailout dialog names the exact amount the
  seat is short of this turn's costs (`max(0, -coins)` on the balance the bankruptcy
  test used — the projected closing balance on the deferred path), snapshotted on the
  offer so a save taken mid-offer restores the same figure (MS-0MVZC1DAS001C8LF).
  It excludes the first instalment, which is charged next turn.
- **Each option states its coverage.** Every option row says whether its principal
  closes the gap or how many coins the seat would still be short after taking it, and
  when **no** presented option is large enough the dialog warns that any of these
  loans still leaves the seat below zero and the run ends.
- **The log row agrees.** The activity-log row written when the offer is raised states
  the shortfall in coins, so the log and the dialog can never disagree.

**Payoff notification.** A loan retired by its final scheduled repayment is announced **once
per retired loan**: immediately after the closing animations and before the End of Turn
summary (or before the next week, where that summary gate is skipped), a congratulation
states that the seat is **debt free**, that the weekly amount is **no longer deducted**
and the **total repaid** over the term (MS-0MW1ZJDVE000MUID). It is **presentation-only**:
nothing about it is written to or read from a save, and it changes no wallet, activity-log
row, ledger entry or RNG draw — no state mutation and no RNG consumption — so a no-loan or
`loansEnabled: false` turn is unchanged, and a resumed/deferred closing never announces the
same payoff twice. A closing that pauses first on an event-choice dialog or on a bankruptcy
bailout offer still delivers the congratulation once the pause resolves and the run
continues (MS-0MW4887R4007XPGJ); a declined bailout ends the run, so game over wins. The dialog is suppressed
in `replayMode` / headless runs, and in competitive play only the **human seat** sees it —
an AI seat's payoff changes nothing on screen. A closing that ends the run in a win or a
loss presents the game-over overlay instead, so a congratulation never pre-empts the final
result. See `docs/game/ux-visual-audio.md` → *Loan payoff congratulation dialog*.

**Bankruptcy bailout.** In the closing sequence, *before* the bankruptcy / seat-failure
declaration, a seat that would fail on `coins < 0` **and holds no active loan** is
offered a loan instead of losing:

- the closing pauses on a pending offer (`state.pendingLoanOffer`), mirroring the
  `pendingEventChoice` / `pendingPiggyback` deferred-closing pattern;
- accepting any menu option credits the principal and the paused closing completes —
  the seat keeps playing;
- declining, or already holding an active loan, preserves today's bankruptcy behaviour;
- **at most one offer per seat per turn**, so a decline converges to game over in a
  single pass and no offer loop is possible;
- the competitive opening-day solvency grace wins: a competitive seat cannot be
  bankrupted on turn 1, so it is never offered a bailout there (§8);
- `loansEnabled: false` is a hard no-op — no offer, no repayment, no log row — keeping
  loans-off headless closings byte-identical.

**AI policy (producer decisions Q3 = A, Q5 = A).** AI seats are **bailout-only**: an AI
seat at `coins < 0` with no active loan auto-accepts the **largest** option (longest term
as the deterministic tie-break) and is not eliminated; an AI seat that already holds a
loan is eliminated exactly as before. AI seats never take proactive (non-bailout) loans.
Headless turn execution (`endTurnHeadless`, Monte Carlo, balance runs) resolves a pending
offer deterministically with the same policy, so simulations never stall.

---

## 6. Core Actions

### 6.0 Action Economy (weekly action budget)

Each week (MarketPhase) the player has a base of **one action**, plus one more per **action-granting management-company staff member** employed — the **Manager**, **Director**, **Executive** and **General Manager** each grant `actionsPerTurn: 1` (MS-0MTQ7S5EJ008MWD0, MS-0MUYAEXBN008YC0J, CG-0MSTOF1N5005PK2R) — plus any **banked** actions carried over from previous weeks (CG-0MT3IOPZB005LNAR). The budget resets at **WeekStart**; spending it blocks further action-type operations until the next week. The remaining budget is shown in the HUD action counter (banked count shown as `(N banked)` when non-zero).

> **Out of actions — the Auto advance turn setting (MS-0MW1ZDI8Z006GPFY).**
> When the player spends their last action point and the spending action's
> animations and audio have completed, the game reacts **at most once per
> turn** (a once-per-turn latch reset at WeekStart):
>
> - With the **Auto advance turn** setting **on** (Settings panel toggle,
>   persisted in `localStorage` under `tce-main-street-auto-advance-turn`,
>   default **off**), the turn ends automatically — the identical code path
>   as clicking **End Turn** (same phase flow, income/incident/event-choice
>   resolution, turn-summary presentation and save/checkpoint behaviour).
> - With the setting **off** (the default), the same moment presents a *No
>   Actions Left* dialog that explains the player is out of actions, that
>   some kinds of employed staff grant extra action points, and that they
>   must press **End Turn** to break for the weekend. The dialog offers
>   **[ End Turn ]** (the same `endTurn()` path), a **[ Dismiss ]**
>   affordance that returns the player to the market phase (the action-free
>   operations that remain — selling, researching, discarding from hand,
>   opening the journal — stay reachable), and an unchecked
>   `[ ] Automatically end my turn when I run out of actions` checkbox that
>   turns the setting on immediately.
>
> Guards: the trigger never fires mid-animation/audio, never during the
> tutorial unless the current tutorial step allows `end-turn`, never while it
> is not the human seat's turn in competitive play, and never in `uiPhase`
> values where End Turn is not offered (`placing-from-hand`,
> `event-selected`, `applicant`).

> **Staff effects follow the two-type model (GDD Appendix D.4).** Every staff
> member is exactly one of two types, and the type decides what it may affect.
> **Business staff** are employed at a single business (recorded as
> `employedAtSlot`) and their effects are scoped to that business and, where the
> role says so, its 8-way neighbours. **Management-company staff** are employed
> by the player — the management company — and their effects are scoped to the
> player's turn. Action points and hand slots are **player-scope** effects, so
> **only management-company staff grant them**: `actionsPerTurn` and
> `handSlotsAdded` are management-company-only card fields, and a business-staff
> template carries neither. Business staff therefore never change the weekly
> action budget or the hand capacity — they change what one business earns,
> costs or lends its neighbours. Classification follows **card type**, and
> effect scope keys on **assignment**: a member carrying an `employedAtSlot` is
> business staff, and a business-type member with no `employedAtSlot` is
> *unassigned business staff* — never management-company staff — until the
> player assigns it to a business (MS-0MWE64C6B002V3SO). A **new** business-staff
> hire is only allowed when a legal destination business already exists; with
> nowhere to work the hire is refused. Management-company staff never carry an
> `employedAtSlot` and need no destination. The full model, the role
> roster and the expected gameplay outcomes are in `the-build-gdd.md`
> Appendix D.4; the per-card types are in `card-catalog.md` § *Staff Cards*.
>
> **Shipped value vs. the two-type target.** All four action-granting cards ship
> `actionsPerTurn: 1`, which is what the engine charges today. The two-type model
> re-values the **Executive** to **+2 actions/turn** and drops its shipped hand
> slot, while the Manager, Director and General Manager keep +1 action/turn; that
> re-valuation is an implementation follow-up recorded in `the-build-gdd.md`
> D.4.4/D.4.7 and `card-catalog.md` § *Staff Cards*, not a change to the shipped
> rules described here.

**Week-start composition.** At WeekStart the weekly budget is:

```
1 base + staff actionsPerTurn bonus + banked actions (capped at 2)
```

- The **base action banks**: any unused base action at end of week is banked, up to a **bank cap of 2**.
- **Management-company staff actions never bank.** Staff-derived actions (e.g. the Manager's, Director's, Executive's or General Manager's +1 `actionsPerTurn`) are **consumed first** and are not bankable — an idle action-granting-staff week banks exactly 1 (the base), not 2.
- Spending during the week draws down the combined budget (base + staff + banked share one counter).
- **Banked is consumed 1-per-action.** Every action-type operation decrements the banked reserve by 1 (floor 0) alongside the weekly counter (CG-0MTCP7F9S009HARC) — banked actions are spent as the player acts, so a banked week grants only its carried-over actions, never an endless reserve. Premium same-week placements (which replace the action with a +50% coin charge) do **not** consume the bank.
- **No expiry:** banked actions persist indefinitely across weeks until spent. They reset to 0 only on a new game.
- At week end, at most **1** action can bank (only the base portion), so reaching the cap takes two idle weeks; overflow beyond the cap is discarded.

> **Competitive play (human vs AI, MS-0MUVUPWHD0032CU4).** In a shared day the
> banked reserve is a **single collective pool**: each seat's daily budget is
> its bank-free base (`actionBudget = 1 + management-company staff actions`) **plus** the
> currently-remaining `bankedActions`, added when the seat is bound
> (`bindCompetitiveSeat`). Spending by one seat draws the shared pool down, so
> the next seat receives base + the *remaining* bank rather than a stale
> day-start snapshot. At the shared closing, one unused base action banks
> (cap 2). The bank belongs to the **human player**: it is topped up from the
> human seat's own unused base action only, so an AI seat's unused action never
> keeps the bank alive after the human spends their full budget, and the bank
> clears the following day. `restoreCompetitiveSeat` strips the bank back out
> so `actionBudget` stays the seat's base budget. Single-player banking is
> unchanged.

> **Per-seat hand capacity in competitive play (MS-0MV8PX4DV003LTFP).** Hand
> capacity is **per seat**: each seat's maximum hand size is its own
> (`PlayerRecord.maxHandSize`, base 3 plus that seat's **management-company**
> staff `handSlotsAdded`). `bindCompetitiveSeat` copies the acting seat's
> capacity onto the shared working `state.maxHandSize` and
> `restoreCompetitiveSeat` writes it back, so a management-company staff card's
> hand-slot bonus applies **only to the employing seat** — one seat's staff never
> enlarges another seat's hand. Single-player behaviour is unchanged (the shared
> `maxHandSize` is used directly).

> **Follow-ups:** Tutorial coverage of banking is tracked in CG-0MT3JK16W006A66P; a banking-aware AI strategy (deliberate hoarding) in CG-0MT3JMGA60091J8W.

**Action-type operations (spend the weekly action):**

| Operation | Cost | Notes |
|-----------|------|-------|
| Move a market card to hand | 1 action | Free of coins; pays the listed cost when placed. |
| Take an Investment event to hand | 1 action | Free of coins; pays the event's listed cost when played. An event moved and played on the **same week** is the 1-action total composite below. |
| Play a held Investment event | 1 action | Pays the event's listed cost at play. A **same-week** play of the event just moved to hand that week is a **free composite** (the move already spent the action); an event held from a previous week costs **1 action**. |
| Play a card from hand to the street | 1 action | Pays the card's listed cost at placement. A hand card may be placed by **dragging it onto an empty slot** (the same gesture as the market row — MS-0MV76HVE4007AOO0), which reuses the click-path placement pricing (same-week composite premium applies at 0 actions). |
| Direct buy-and-place (market→street) | 1–2 actions | Skips the hand; pays **+50%** over the listed cost (`Math.ceil(cost * 1.5 * 2) / 2`) when the move leaves **no action** for the placement (same pricing as the click composite). Triggered by dragging a market card straight onto a street slot. On a Golden Mile 2-action week the placement instead consumes the remaining action at **listed cost** — drag is never cheaper than click. Upgrade cards use the same gesture, dropping onto the business they target (CG-0MT3IYSRL001VVUP): with **2 actions** remaining the upgrade drag charges the **discounted listed cost** and consumes **both** actions (drag + placement, no premium dialog); with **1 action** it charges the discount-first **+50% premium** and consumes 1 action, preceded by the premium explainer dialog. A vetoed or rejected upgrade drag states why in the instruction text (MS-0MVKT3TZF0091IHC). |
| Apply a hand upgrade to a business | 1 action | Pays the discounted upgrade cost at apply. A held upgrade may be applied by **dragging it onto an eligible business** (MS-0MV76HVE4007AOO0) — same gesture as the market buy-and-play, but priced from hand: a same-week upgrade (just moved to hand this week) applies **free** (no second action); one held from a previous week costs **1 action**. The drag reuses the click path's undoable `playUpgradeFromHandCommand` and level-up burst. |
| Hire a staff card | 1 action | From the general market row. Hiring **business staff** requires that at least one business the acting seat may employ at matches `allowedBusinessTypes`, has a free employment slot and, in competitive play, is owned by the acting seat; **if there is nowhere for the member to work the hire is refused** — nothing is spent and the card stays in the row (MS-0MWE64C6B002V3SO). When a legal destination exists the hire joins the player's staff pool **unassigned** — there is no hire-time destination step; the member earns no business-scope benefit until the player assigns it to a business from the staff surface (*Assign to business*, the **action-free initial placement**). While unassigned it is labelled *unassigned business staff* (never management-company staff) and its salary is still charged. Hiring **management-company staff** joins the company immediately with no destination requirement and no placement step. Both types add their ongoing salary to the IncomePhase deduction. |
| Close a business/community-space card | 1 action | **No refund.** Removes the card from the street entirely (slot → `null`, card → discard pile) so the slot can be re-filled in a later week. **Damages reputation** (`−(cardReputationPerTurn × closeReputationMultiplier)`, default multiplier 20, floored at 0; MS-0MURC6XO8005W57D): closing a reputation-positive card is a penalty, closing a nuisance (negative per-turn reputation, e.g. the Pawn Shop) is a boost. Only non-sold cards can be closed. Selling the *same* card is free but leaves an inert sold card occupying the slot (see below). In competitive play the acting seat must own the card (see the ownership note below). |
| Relocate an employed **business staff** member | 1 action | Moves a hired **business staff** member already employed at one business to another business (MS-0MUOSUKUC004G2VO). The **initial placement** (assigning an unassigned member from the staff surface) stays free; only relocating an already-employed member costs an action. Respects `allowedBusinessTypes`, employment capacity and (in competitive play) slot ownership, is atomic with a successful move, and is undoable. **Management-company staff are never placed or relocated**, so no relocation cost ever applies to them. |

> **Relocating staff costs exactly one action (MS-0MUOSUKUC004G2VO, parent AC4).** All staff relocation is action-gated: moving an employed member to a different business consumes **1 action point**, whatever the business-staff card. Only **business staff** can be relocated at all — **management-company staff** are hired into the company and never carry an `employedAtSlot`, so placement and relocation do not apply to them and no action is ever charged for one. The move is validated by `canMoveStaffOnBusiness` — the member must already be employed elsewhere, the destination must match `allowedBusinessTypes`, it must have a free employment slot (`max(1, level + 1)` capacity, mirroring the engine's `getEmploymentCapacity`) and, in competitive play, it must be a business the acting seat owns — and is exposed by the player-facing `moveStaffCommand`, which consumes the action atomically with a successful move so an illegal attempt spends nothing. `placeStaffOnBusiness` stays action-free and reusable; the action is charged at the command layer via `isStaffRelocation`. Assigning an unassigned member (the *Assign to business* action from the staff surface) is the action-free initial placement; only relocating an already-employed member is charged (MS-0MWE64C6B002V3SO). The move is undoable and the previous employment is restored on undo.

> **Competitive ownership gates staff employment (MS-0MWBCWLZY001EA3W, MS-0MWBCWVYC007F6VJ, MS-0MWBCX7MS00960BH).** In competitive play the acting seat may only employ or relocate staff at a business it owns: `canPlaceStaffOnBusiness` (and therefore `canMoveStaffOnBusiness`) rejects an opponent-owned destination with the shared `That business belongs to <seat>.` reason via `canActiveSeatActOnSlot`, and every employment write path (`hireStaffApplicant`, `placeStaffOnBusiness`, `moveStaffOnBusiness`) defensively refuses to persist a cross-seat employment. A walk-on applicant is only ever targeted at one of the acting seat's own businesses that has a free employment slot, and an opponent's businesses never raise the applicant chance (`computeApplicantChance`) or widen the applicant type pool (`resolveStaffApplicant`), so the player is never offered a specialist they cannot employ. A save written before this gate that still records player staff at another seat's business is repaired on load: the member is released (removed from that business's `employedStaff`, kept as the player's hired staff) and the release is logged in the activity log. Single-player play is unchanged because the ownership gate is a no-op without an owner-tagged grid.

> **Hand-drag: click-select then drag (MS-0MVK4E5M00021XEY).** Clicking a hand
> card arms the placing-from-hand selection; a drag started on **that same
> card** continues the selection and resolves through the normal click-path
> command (`playBusinessFromHandCommand` / `playUpgradeFromHandCommand`).
> Pickup stays vetoed for a **different** hand card while another is selected,
> and **event cards in hand are click-only** — they keep the select-then-act
> `[Play]` / `[Discard]` flow and are never draggable. Supported hand-drag
> families are **business**, **community-space** and **upgrade**. Hand
> registrations survive every refresh path (a market-only refresh never strips
> them); see `docs/game/ux-visual-audio.md` § *Hand-drag gesture* for the
> registration invariant.
>
> **Legality before action spend (MS-0MUUDWIXG009IB0W).** An action-type move is
> validated by a **non-mutating legality predicate before any mutation**, and
> action consumption is **atomic with a successful operation** — a move that
> cannot complete never spends an action. Concretely:
>
> - The UI runs the relevant predicate (affordability, occupancy, target
>   eligibility, tutorial gating — e.g. `canPlaceFromHand`,
>   `canPlayUpgradeFromHand`, `canPurchaseBusiness`, `canDropBusinessCard`,
>   `canDropUpgradeCard`, `canDropHandCard` (hand-origin drags,
>   MS-0MV76HVE4007AOO0)) **before** it clears the selection, sets
>   `uiPhase = 'animating'`, starts the card-transfer animation or executes the
>   undoable command. An illegal attempt plays the standard illegal-move
>   feedback (ILLEGAL_MOVE SFX + shake + instruction-text reason) and leaves the
>   action budget, coins, hand and grid untouched, with the selection retained
>   so the player can immediately pick another target.
> - Command execution goes through the undo manager, which only pushes a command
>   after its forward step succeeds. `snapshotAction.do()` restores the
>   pre-action budget (`actionsRemaining` / `bankedActions`) when the wrapped
>   operation throws, so a failed command never leaves a spent action behind.
>   The engine `executeAction` path restores on failure the same way — the two
>   layers now share identical restore-on-failure semantics.
> - No failed attempt leaves the scene stuck in `uiPhase === 'animating'`; every
>   transfer completion path (success or error) returns to `uiPhase = 'market'`.

**Free operations (never consume an action):**

- Market research/refresh — costs coins (see the escalating cost note below).
- **Investor free market re-roll** — while an Investor is employed and its once-per-turn free re-roll is unused, this re-roll is coin-free and action-free (MS-0MTISBYLS009936W). It advances the paid escalation counter and does not stack across multiple Investors.
- Selling a business — **free**, and the card **stays on the grid** as an inert *sold* marker (no income/reputation for itself, **no ongoing/running cost** — sold cards are excluded from the IncomePhase ongoing-cost deduction (CG-0MU3VH7QW006A2XA) — but still a synergy anchor for its neighbours; the slot stays occupied). Refund formula (CG-0MT5XO7DI0066QCT): `Math.ceil((card.cost + totalUpgradeCost) * 1.5) + Math.max(0, currentIncome − effectiveBase) + Math.max(0, currentReputationPerTurn − (repPerTurn + reputationBonus))` where `effectiveBase = (baseIncome + incomeBonus) × (hasAdjacentSameType ? 0.6 : 1)` (with `currentIncome` the card's cached income **after** the street-wide duplicate factor, MS-0MVYG50V1007W8BP), and the 1.5× is the same +50% buy-and-place premium; applies to business **and** community-space cards; synergy comps are 0 when undefined and never negative.
  The sell dialog and activity log show the breakdown (base, synergy income, synergy rep).
- Hint (still 1/week)
- Ending the turn

> **Market research (re-roll) cost (MS-0MTR6ZRF5007PWNZ).** Researching the market is action-free but costs coins. The first re-roll of a turn costs **500**, the second **750**, the third **1000**, and each subsequent re-roll 250 more. The escalation **resets at WeekStart** alongside the other per-turn gates. Any staff or specialization refresh-cost discount (the Accountant's `refreshCostDiscount`, the Negotiator specialization skill) is subtracted from the escalated base and the total is clamped at 0, so a re-roll can never cost less than zero. `refreshCostDiscount` is a **player-scope** field, so under the two-type model it belongs to **management-company** staff; the IT Specialist's shipped street-wide discount was re-scoped to +1 synergy range for its own business by the two-type redesign (`the-build-gdd.md` D.4.3/D.4.8, `card-catalog.md` § *Staff Cards*, MS-0MW3JXF6U00753LB). The **Research** button label, its tooltip and the `canRefreshMarket()` legality check all read the same centralised `refreshMarketCost()`, and the button is disabled with the "not enough coins" reason when the current escalated price is unaffordable. The per-turn re-roll count participates in undo/redo and save/load, so reloading mid-turn preserves the escalated price.

> **Investor: free market re-roll and 75% relevance bias (MS-0MTISBYLS009936W).** While at least one **Investor** (`staff-investor`) is **employed** at a business, the player may perform **one coin-free, action-free market re-roll per turn** — the *free re-roll*. It discards the visible row and refills it exactly like a paid research, but charges no coins and consumes no action. It is gated by a per-turn flag (`investorFreeRerollUsedThisTurn`) reset at **WeekStart** alongside the other per-turn gates. Once used, further re-rolls fall back to the normal **paid** `refreshMarket` path.
>
> **Relevance bias.** The free re-roll is **biased**: each drawn slot has a **75% chance** (the Investor's `marketRelevanceBias = 0.75`) of being drawn from the pool of cards *relevant* to the business the Investor is employed at, with the remaining probability drawn fully at random. Relevance is a **shared synergy type**: businesses and community spaces match on any of their `synergyTypes`; an Investment event matches when it has no `targetSynergy` (it applies to all businesses) or its `targetSynergy` is in the set; staff match when their `allowedBusinessTypes` intersect the set (generalist staff, including the Investor, are relevant to every hosting business); upgrades are never relevant (they target a business by name) and are always drawn at random. The bias applies **per drawn slot**, not as a single row-level roll, and falls back to the fully random pool when the relevant pool is exhausted. The market's **≥1 business** composition rule is preserved on both paths. Only the free re-roll is biased — the paid `refreshMarket` and end-of-week `cycleMarketCards` paths stay fully random.
>
> **Single source of truth for cost; no stacking; determinism.** `refreshMarketCost()` remains authoritative for the **paid** path, and the free re-roll does **not** bypass it: it **advances the shared per-turn escalation counter** (`marketRefreshesThisTurn`), so the next paid re-roll of the turn costs the escalated price (500 → 750 → 1000 → …). Multiple employed Investors do **not** stack — still exactly one free re-roll per turn. The free re-roll is undoable, and the gate plus the escalation counter participate in save/load, so reloading mid-turn preserves both availability and the escalated next price. The biased draw uses the seeded `state.rng`, so the same seed produces the same row (determinism holds).

> Discarding from hand (CG-0MTQ7KUVF009ELQK): **action-free, but not free of reputation.** Select a hand card and click **[Discard]** (in the End Turn slot) to discard it to its family discard pile. The discard deducts the card's listed coin `cost` from reputation, **clamped at 0** (reputation never goes negative). It applies to every family — business, community-space, upgrade and event — and a 0-cost card costs nothing. The discard is **not** gated on affordability: a player with less reputation than the card's cost may still discard, down to 0. There is no confirmation dialog. The discard is undoable (hand, discard pile and reputation are all restored).

> Upgrade and event actions (CG-0MT3IYSRL001VVUP, CG-0MTFWBNL30043ZBM): taking an **upgrade** or **Investment event** from the market into hand, and playing either from hand, each consume **1 action** — they are action-type operations, not free operations. They are listed in the action-economy table above.

> Cancelling a pending selection (CG-0MT3IYSRL001VVUP): after selecting a hand card the next street click places (business) or applies (upgrade) it. Pressing **Escape** cancels that targeting and returns to the market phase; the card stays in hand and the weekly action already spent on the move is unaffected, so re-selecting and playing it later the same week still costs no second action. Escape only toggles the Settings panel when no targeting is in progress. Re-clicking the already-selected card also cancels — a re-click on the selected hand card (business, upgrade or held event) deselects it and returns to market exactly like the action-bar **Cancel** button (MS-0MV767QTO008JUDJ); a re-click on an already-selected market (Development row) card clears its selection without triggering the card's action.

> Sell price (CG-0MT5XO7DI0066QCT): the sell refund mirrors the buy-and-place premium (1.5× purchase + upgrades) and adds the card's current synergy value, so emergency cash reflects what the card actually earns on the grid. A card with no synergies still recovers more than before (`/2 → ×1.5`); a well-synergised card recovers coins **plus** rep-derived value automatically. The breakdown is visible before the player confirms.

> Close vs Sell (CG-0MT5XT7K3005IBBV): clicking a non-sold street card opens a **Manage Card** dialog with **[Sell] [Close] [Cancel]**. **Sell** is free and keeps the sold card on the grid as an inert synergy anchor (the slot remains occupied permanently). **Close** costs **1 action and no coins**, removes the card to the discard pile, recalculates its neighbours **without** the removed card's synergy, and frees the slot for a future placement. Sold cards cannot be closed — once sold, the only way past that slot is a future "clear sold card" capability (not yet implemented).

> **Close damages reputation (MS-0MURC6XO8005W57D).** Closing also applies a
> reputation consequence so removing a card is never free: the player's
> reputation changes by `−(cardReputationPerTurn × closeReputationMultiplier)`
> and is **floored at 0** (the Discard precedent, CG-0MTQ7KUVF009ELQK).
> `cardReputationPerTurn` is the card's **effective** per-turn contribution on
> the grid — the cached `currentReputationPerTurn` (synergy and upgrades
> included) plus any per-business staff skill buffs, matching what the income
> phase credits to that slot. `closeReputationMultiplier` is a per-difficulty
> `GameConfig` lever (default **20**). Consequently closing a
> reputation-positive card is a penalty (a Café at +20 → **−400**) while
> closing a nuisance card is a **boost** (the Pawn Shop at −10 → **+200**).
> Undo restores the reputation (the command pre-snapshot captures the resource
> bank), redo re-applies it, and the activity log shows the change via
> `describeEventEffects`/`classifyEffect` (e.g. `Closed Café from slot 2 (no
> refund, 1 action, -400 rep)`). The AI factors the reputation cost into its
> close scoring, closing a nuisance card only when the reputation gain clears
> the card's lost income.

> **Ownership in competitive play (MS-0MUV9P89G0061SRA).** In human-vs-AI
> competitive games the shared street is owner-tagged (`ownerTaggedGrid`). A
> seat may only **sell, close or upgrade a business it owns**; a cross-owner
> attempt mutates no state. Clicking an opponent-owned occupied slot blocks the
> **Manage Card** dialog and shows an ownership-specific illegal-move message
> (e.g. *"That business belongs to AI 1."*). The rule is enforced in a single
> legality layer (`canActiveSeatActOnSlot`, consulted by
> `canSellBusiness`/`sellBusiness`, `canCloseBusiness`/`closeBusiness`, the
> upgrade legality/execution paths, and the legacy `sellFromTableau` path), so
> the UI, AI and headless flows cannot diverge. A permitted sell credits the
> acting seat's wallet (the acting seat is the slot owner). Single-player states
> carry no `ownerTaggedGrid`, so the gate is a no-op there.

> Same-week composite pricing (CG-0MT24X0SX007RLHN): clicking a market card (move-to-hand, 1 action) and then placing it on an empty slot the same turn is a **single purchase**. If the move consumed the weekly action (0 actions left), the placement charges the **+50% premium** (`Math.ceil(cost * 1.5 * 2) / 2`) and consumes **no additional action**; an explainer dialog fires first (Proceed commits, Cancel aborts with no cost, "Don't show this again" persists the preference). If an action **remains** (Golden Mile 2-action weeks), the placement consumes it at **listed cost**. A card left in hand and placed in a **later** week costs that week's action at listed cost, with no dialog. Business, community-space **and upgrade** cards are priced identically (the market→business upgrade drag resolves the same parity: ≥ 2 actions → discounted listed cost + the placement action, no dialog; ≤ 1 action → discount-first premium + 1 action + explainer, MS-0MVKT3TZF0091IHC). **AI seats obey the same rule** (MS-0MXAX1TY40051RS8): the single-turn market→street `buy-business` acquisition resolves the pre-consumption action count exactly as the player's drag does — ≥ 2 actions → consumes 2 actions at the discount-first listed cost; ≤ 1 action → consumes 1 action at the discount-first +50% premium. The AI never has a cheaper acquisition path than the player.

---

| Action | Description | Preconditions | Result |
|--------|-------------|---------------|--------|
| **Buy Business** | Spend coins to acquire a Business card from the market and place it on an empty slot. | Market contains Business card; `resourceBank.coins >= cost`; at least one empty slot. | Business placed; coins deducted; slot becomes occupied. |
| **Buy Upgrade** | Move an Upgrade card from the market to the hand (the upgrade is then **applied from hand** by clicking the card and then the target business). | Market contains Upgrade card targeting a placed Business at the required level; hand has room. | Upgrade appended to hand; the weekly action is spent on the move (the same-week application is then a free composite; an upgrade held from a previous week costs 1 action when applied). |
| **Buy Event** | Take an Investment event card from the market into the hand for **1 action** (no coins at take; cost is paid when the event is executed from hand). | Market contains Investment event card; hand has room (`hand.length < maxHandSize`); at least 1 action remaining. | Event appended to hand; the weekly action is spent; **no coins deducted** at take time. Player pays the event's listed cost when it is played during MarketPhase. There is **no limit on the number of event cards** in hand — only hand capacity (`maxHandSize`) applies. |
| **Play Event (from hand)** | Play an Investment event card from the hand during MarketPhase. | Player holds an Investment event card in hand; current phase is MarketPhase. | Event resolved and removed from hand. |
| **Place Business** | Choose an empty slot and put the purchased Business card there. | Business card in hand; slot is empty. | Card is now part of `streetGrid`. |
| **Resolve Event** | Apply the effect described on an Event card. | Event card active. | Game state mutated per effect (coins, reputation, temporary modifiers). |
| **End Turn** | Transition to the next phase/state. | All desired actions for the week are complete. | Turn counter increments, flow moves to week end or next WeekStart. |

### 6.1 Piggyback mechanic (competitive, human vs AI)

**Epic:** MS-0MUYC47EL005Z69H — *Add a mechanic that will allow the player to
piggyback on some actions of other players* (e.g. when the AI organises a Local
Festival the player may join fully by paying 150% of the festival's cost for
100% of its rewards, or keep the automatic 50% spill-over for free).

Town-wide "organiser" events thematically belong to the whole town, so in
competitive play (N ≥ 2) the acting player's eligible Investment event is
**shared**: every **other non-eliminated seat** automatically receives a **50%
free-ride share** of the event's rewards, and is offered the single choice to
**join fully** by co-funding the event:

| Option | Cost | Reward |
|--------|------|--------|
| **Join fully** (opt-in) | **150%** of the cost the acting player actually paid, paid from the piggybacker's own coins; **no action point is spent** | **100%** of the event's rewards |
| **Free-ride** (automatic default) | Nothing | **50%** of the event's rewards, granted automatically |

- **Free-ride is automatic.** There is no "decline everything" option and no
  prompt to refuse it — every other active seat always receives the 50% share;
  the only decision is whether to pay to upgrade 50% → 100%.
- **No action cost.** Joining fully spends coins only
  (`round(1.5 × paidCost)`); the piggybacker's action budget and the shared
  banked-action pool are untouched, and the acting player's own action
  consumption is unchanged.
- **Own-board reward baseline.** Rewards (coins + reputation) are computed on
  the **piggybacker's own board** by the same per-owner event math as
  `applyCompetitiveEventEffects` — `SpecificSynergy` rewards count the owner's
  own matching businesses, and the per-owner reputation multiplier and staff
  mitigation apply — then scaled ×1.0 (join fully) / ×0.5 (free-ride).
  Integer-only economy: scaled rewards are rounded to whole coins/reputation.
- **Cost baseline is the paid cost.** The 150% charge is computed from the
  amount the acting player **actually paid** at play time (after any discounts
  the acting seat holds), not the card's nominal listed cost.
- **Unaffordable join is never charged.** When a piggybacker cannot afford the
  150% charge the join-fully option is unavailable, nothing is deducted
  (never a partial charge), and the automatic 50% free-ride applies instead.
- **Acting player and decks unaffected.** The acting player's own reward and
  the shared market/incident decks are byte-for-byte unchanged by piggyback
  decisions; N > 2 decisions resolve independently per seat in seat order with
  no additional RNG draws (deterministic replay).
- **Persistent.** An unresolved piggyback decision set (`state.pendingPiggyback`)
  survives save/load (null default for older saves) and pauses the shared
  closing (`TurnResult.piggybackPending`) until every seat's tier is applied —
  no share is silently dropped.

**Eligibility — per-card opt-in, competitive only:**

- The mechanic applies **only in competitive mode (N ≥ 2)**; single-player
  (N = 1) has no other players and is unchanged — no share, no prompt, no pause.
- Only **Investment-trigger organiser events** flagged in `src/card-data.csv`
  (`EventCard.piggybackable`) are eligible; Incidents, non-flagged Investments,
  purchases, upgrades and staff hires never raise a piggyback decision.
- **Eligible cards (16):** Local Festival, Wellness Fair, Block Party, Harvest
  Festival, Book Fair, Garden Party, Festival Season, Health Carnival, Summer
  Fest, St Brigid's Day, St Patrick's Day, Easter, May Day / Bealtaine,
  Lughnasadh, Samhain / Halloween, Christmas.

**Engine behaviour:** when an eligible event is played, the engine raises one
pending piggyback decision per other active seat after the acting player's
effects resolve, then pauses the shared day until each seat resolves (join fully
or free-ride). AI seats resolve via the deterministic join-fully policy in
`MainStreetEngineScoring` (see `docs/dev/ai-strategy.md` §Piggyback
join-fully policy); the human seat is offered the choice through the interactive
prompt.

---

## 7. Win Conditions

The game is considered **won** when **any** of the following conditions are satisfied **at the end of a week end**:

1. **Score Threshold** – `finalScore >= winThreshold` where `winThreshold` is difficulty-scaled (**10 000** Easy / **12 000** Medium / **15 000** Hard):
   ```ts
   finalScore = resourceBank.coins + resourceBank.reputation + challengeBonus;
   // challengeBonus = sum of 10 points per completed Challenge.
   ```

   > **Competitive effective win threshold (MS-0MUZH6V7C0091SGE).** In a
   > human-vs-AI game each seat races toward the **effective win threshold**:
   > the base difficulty value above divided by the number of seats
   > (`state.playerCount`, human + AI) and rounded to the **nearest 50** —
   > `effectiveWinThreshold(state) = Math.round(baseWinThreshold / playerCount / 50) * 50`.
   > The first seat whose per-owner score reaches it is declared the winner
   > (`competitiveWinnerId`, `endReason = 'score_threshold'`); the endless
   > continuation (`score_threshold_continue`) and both AI planning horizons
   > (`aiPlanningHorizon` / `aiCompetitivePlanningHorizon`) use the same
   > derived value, so the AI plans toward the target it is actually racing.
   > Worked values for the Easy base (10 000):
   >
   > | Players (P, human + AI) | Effective target |
   > |---:|---:|
   > | 2 | 5 000 |
   > | 3 | 3 350 |
   > | 4 | 2 500 |
   >
   > The Medium base (12 000) scales to 6 000 / 4 000 / 3 000 and the Hard
   > base (15 000) to 7 500 / 5 000 / 3 750 for P = 2 / 3 / 4. **Single-player
   > is unchanged**: with no `playerCount` the divisor is 1 and every base
   > preset is already a multiple of 50, so the effective target is the base
   > value. The base difficulty presets themselves are never modified; the
   > effective value is derived at consumption time.
2. **Turn Limit Victory** *(opt-in)* – Only when a config explicitly sets `maxTurns` (e.g. `maxTurns: 20`): the player reaches `turn >= maxTurns` with a **positive reputation** (`reputation > 0`) and **coins >= 0**; the final score is then evaluated against the threshold. If the threshold is not met, the game ends as a loss.
3. **Last Standing** *(competitive only, MS-0MUVBH589001L7NL)* – In a human-vs-AI game, when every AI seat has been eliminated (see Section 8), the human is declared the winner as *last standing* (`competitiveWinnerId` resolved via the seat whose `controller === 'human'`, `endReason = 'last_standing'`). The win is offered with an explicit **Continue solo** opt-in; accepting resumes play (`gameResult = 'playing'`, `endReason = 'last_standing_continue'`) with scoring continuing toward the threshold, mirroring endless-mode `score_threshold_continue`. Continuing solo **resets the win target to the base `config.winThreshold`** (MS-0MVWNXEX5006E7AT): the surviving human is the only seat still playing, so the competitive division by the original roster no longer applies and the resumed game must reach the undivided single-player target. Declining leaves the game at the win result. With multiple AI seats the win is declared only once the **last** AI is eliminated.

> **Completing challenges is not a win (MS-0MVAZH5OD000Q6E4).** Clearing
> every active challenge awards the per-challenge bonus (`challengeBonus`
> above, `challengeBonusPoints` per completion) but **never ends the game** —
> in single-player or competitive play the match continues until the score
> threshold (or an opt-in turn limit / a loss condition). A full challenge
> sweep is a scoring milestone, not a sudden end-of-game.

All win conditions are **deterministic** given the same seed, ensuring testability.

> **Challenge evaluation timing (CG-0MU37CKRR008252I).** Challenges are
> evaluated after **every** action — business placement, purchase, upgrade,
> event play, staff hire, favour exchange, and so on — not only at the end of
> the turn. A satisfied challenge is marked complete immediately (tracker,
> activity log, score bonus, and celebration VFX/SFX), and a completed
> challenge is never re-completed. The end-of-turn **EndCheck** still evaluates
> challenges as a **safety net**, so completions caused by the closing phases
> (Income / Incident) are caught before win/loss is determined. Undoing the
> action that completed a challenge prompts a warning and, if confirmed,
> revokes the completion (tracker, log, and score bonus all revert together).
>
> **Per-seat challenge credit in competitive play (MS-0MUWNTJIK009O6BZ).** In
> human-vs-AI games the challenge pool is **shared** (Q1 = B), but each
> completion is attributed to the seat whose action satisfied it
> (`ActiveChallenge.completedBySeatId`). `updateCompetitiveScores` awards the
> difficulty-scaled `challengeBonusPoints` **only** to the credited seat
> (Q2 = A), and a challenge is never re-completed or re-credited to another
> seat once a seat has achieved it. In competitive mode the Game Over summary
> presents a **per-seat** challenge breakdown, and the celebration, HUD and
> Steam achievements surface only the **human** seat's completions (Q3 = A).
> Single-player / legacy runs have no seat context and retain the run-global
> pool and single-list summary unchanged.
>
> **Challenge catalogue and live progress (MS-0MUI7ZJK8003HY9J).** The pool
> has **13 templates** across **6 categories**: the original five (synergy,
> placement, resource, upgrade, cross-cutting) keep at least 2 templates each,
> plus a single **economic** challenge, **Serial Seller** (`ch-serial-seller`, "Sell
> 3 or more businesses in a single game"), which completes when the cumulative
> count of sold street businesses (`state.soldSlots` true-entries) reaches 3.
> Only street/tableau sales via the **Manage Card → Sell** dialog count; hand
> sales and the legacy `sellFromTableau` path do not (Q6 = A). A challenge may
> declare an optional `progress(state)` provider; when present the HUD tracker
> appends `<current>/<target>` (e.g. `2/3`) to the row, updating live after each
> action. Challenges without a provider render exactly as before. Progress and
> completion are captured in undo/redo command snapshots, so undoing a sale
> reverts both the count and any completion it caused, and redo re-applies them
> exactly once.

---

## 8. Loss Conditions

The game ends in **loss** if **any** of the following occur **immediately after a phase**:

- **Bankruptcy** – `resourceBank.coins < 0`.
- **Reputation Collapse** – `resourceBank.reputation <= 0` (the town is considered abandoned).
- **Turn Exhaustion Without Victory** *(opt-in)* – Only when a config explicitly sets `maxTurns`: `turn >= maxTurns` is reached and none of the win conditions in Section 7 are met.

Loss conditions are evaluated at the end of the **Night Income** phase before checking win conditions, guaranteeing a clear order of evaluation.

> **Per-seat evaluation in competitive play (MS-0MUVBH589001L7NL).** In
> human-vs-AI games each seat's own `PlayerRecord.coins` / `.reputation` is
> authoritative — the shared `resourceBank` is only a scratch mirror of the
> **last-acting** seat (written by `bindCompetitiveSeat` and left in place by
> `restoreCompetitiveSeat`), so it must never be read for a game-over
> decision. The thresholds are the same as single-player: **bankruptcy is
> `coins < 0`** (there is **no** `coins == 0` end condition) and
> **reputation collapse is `reputation <= 0` after turn 1**. A failing
> **human** seat ends the game with the existing loss reasons
> (`bankruptcy` / `reputation_collapse`). A failing **AI** seat instead marks
> that seat `eliminated`, removes it from turn rotation and AI action
> enumeration, and closes its owned businesses/community spaces — each card is
> moved to the discard pile, its `ownerTaggedGrid` ownership cleared, and its
> neighbours recalculated so the cancelled cards no longer contribute income,
> reputation or synergy. The closure is a direct grid/discard operation with
> **no action cost and no wallet change**. Single-player (`N = 1`, no
> `players[]`) keeps the existing `checkImmediateLoss` behaviour exactly.
>
> **First shared day is never decided by debt (MS-0MVJNFESC005QJ41).** A
> competitive seat cannot be bankrupted on **turn 1**: if the opening day's
> closing (ongoing costs plus the day's incident) would leave a seat with
> negative coins, `applyFirstSharedDaySolvencyGrace` writes the debt off to
> `0` and logs `First-day grace: <n> coin debt written off`. The seat keeps
> everything it bought and simply starts the next day with an empty purse;
> bankruptcy elimination applies from **turn 2** onwards unchanged. Because the
> grace resolves the debt, no bankruptcy bailout loan is offered on turn 1
> either (§5.1). This
> mirrors the existing turn-1 grace for reputation collapse and prevents a
> match being decided on its opening day (the reported "the AI went bankrupt
> in the first turn" after `[ Play Again ]`). The AI driver additionally
> keeps a difficulty-gated **liquidity reserve**
> (`competitiveAiReserveCoins`: Easy 50 %, Medium 35 %, Hard 25 % of the
> preset's starting coins) so an AI seat stops buying before it is one
> incident away from bankruptcy; the reserve only limits the seat's spendable
> view and is never charged.

> **Bankruptcy bailout before the loss (MS-0MVL6DZI0000F6CG).** A seat with
> `coins < 0` and **no active loan** is offered a bank loan instead of losing:
> the closing pauses on the offer, and declining it (or already holding a loan)
> leaves today's bankruptcy outcome unchanged. See §5.1 for the menu, the
> repayment schedule and the AI policy.

---

## 9. Randomness and Information

| Aspect | Random Source | Visibility |
|--------|----------------|------------|
| **Market Draw** | Seeded RNG draws from the Business, Community Space, Upgrade, and Event decks to fill a single 3‑card market row (always ≥1 Business/Community‑Space card; 0–1 Upgrade; 0–1 Investment event). | Face‑up – player sees all options before taking.
| **Event Cards** | Incident events populate a hidden face-down incident deck (card back + remaining count only, CG-0MSTOATDP000JNHH); the top card is revealed and resolved at the end of each turn. Investment events appear in the single market row and are taken to hand (**1 action**) and held until played (cost paid at play). | Incidents: face-down deck (count only). Investments: face-up in market, then held.
| **Challenge Generation** | Fixed set defined in `challenges.md`; no randomness.
| **RNG Seed** | Determined by the **Game Engine** on startup (`Math.seedrandom(seedString)`). | The seed is displayed on the title screen for reproducibility.

All randomness is **deterministic** when the same seed is used, enabling automated testing of the core loop.

---

## Activity Log (Effective Deltas and Per-Turn Net)

Every resource-mutating action appends an entry to the activity log showing its **effective (post-mitigation) coin and reputation deltas** (CG-0MT5W7UJJ0065MEZ):

- Enriched entries append a compact delta description built by `describeEventEffects` — e.g. `(+200 coins, +100 rep)`, `(-100 coins)`, `(+100 rep)`, or `(no effect)` — computed from the resources actually changed (after discounts, clamps, multipliers, and event resolution).
- Entry colour classification (`gain` / `loss` / `neutral`) is derived by `classifyEffect` from the same effective net (coins + rep), so a mixed exchange colours consistently with its net effect.
- Examples: purchases, upgrades, sells, staff hire/layoff, ongoing-cost deductions (including the clamped `Insufficient coins for ...` shortfall), market refreshes, Community Favour exchanges, events played from hand (cost *plus* resolved effects), investments, incident resolutions, and loan repayments (`Loan repayment: -110 coins (5 turns left)`, §5.1) — the repayment is unconditional (never clamped), so its row can leave the seat at negative coins.

Each completed turn ends with a **per-turn net summary row** — `Turn <n> net: <effective deltas>` — comparing the resource bank against a **week-start snapshot** taken at the beginning of `executeWeekStart`. The snapshot is persisted with saves (legacy saves fall back to the current resources), and the net row is emitted even when the game ends prematurely — in that case it is written **before** the `Game Over` / `Bankruptcy` banner so the summary precedes the loss entry. When both are present, the net row always precedes the game-over entry; on a normal turn it is the final log entry.

The log **render** is deferred during the end-of-turn closing so entries appear only after the upcoming/phase UI, and the deferral flag (`logDeferredUntilPhaseComplete`) is reset on every scene creation — an interrupted closing must never leave the Activity Log blank across a scene restart (MS-0MURBOD2E009SOM2, MS-0MV14JDUG000E1V6).

### Source: Game Events feed

The Activity Log is produced through the Game Events feed (MS-0MW1ZHBPK006M8YS). `addLog(...)` / `addLogShared(...)` publish a typed `activity-log` event on the scene's `GameEventEmitter` (`window.__GAME_EVENTS__`), and a single subscriber bound at scene creation is the **only writer** of `state.activityLog` — no other code path appends a row (`appendActivityLogEntry` in `src/MainStreetStateLog.ts`; a guard test pins this). The payload is the exact `LogEntry` the log stores, so the dev **Game Events** overlay and the `GlobalEventBuffer` show one `activity-log` event per row in emission order — the overlay explains every log row and the two cannot drift.

When no scene channel is live (headless Monte Carlo, unit tests, the tutorial scenario) `addLog` falls back to appending the row directly through the same single writer: every row is still logged and nothing is thrown. The log remains the authoritative, undoable, serialised record — undo/redo restores it from snapshots and saves round-trip it unchanged — while the feed stays an append-only session audit trail (an undone row is not retracted from the overlay).

### Filtering (All / You / AI)

In competitive (multi-seat) games the Activity Log can be filtered by seat
through the All / You / AI control row beneath the title bar. The filter is
**presentation-only and session-only** — it never mutates `state.activityLog`
and is never persisted to save data (MS-0MW3PFRV6003LJLD,
MS-0MW3PFSMB002EIY6):

- **Selection.** `scene.logFilter` holds the active value of type `LogFilter`
  (`'all' | 'human' | 'ai'`). It defaults to **All** (`'all'`) — every entry
  visible — and resets to `'all'` on every scene creation / new game, in the
  same lifecycle reset block as the other per-session log state
  (`MainStreetLifecycleManagerLifecycle`).
- **What each bucket matches.** `'all'` matches every entry. `'human'`
  (**You**) matches only entries seat-attributed to the human seat. `'ai'`
  (**AI**) matches entries attributed to **any** AI seat — the predicate
  groups every AI seat into a single bucket (`entry.seatId !==
  humanSeatId`). A roster with no human-controlled seat (`findHumanSeatId`
  returns `-1`) leaves both seat buckets empty: nothing seat-attributed
  matches You or AI, and the call never throws.
- **Entries that stay visible under every filter** (producer decision Q2 = A):
  genuinely shared / turn-level entries carry no seat attribution, so turn
  headers, the per-turn net summary, incidents, market refresh/deal-in, week
  start and game-over entries are never hidden by You or AI.
- **Empty state.** A filter that matches no entries at all — not even shared
  ones — renders the single line `No activity for this filter` instead of a
  blank panel (`LOG_EMPTY_FILTER_MESSAGE`).
- **Competitive-only availability.** The controls are shown only when the
  roster has 2+ seats (`shouldShowLogFilterControls`); single-player,
  single-seat and tutorial games render the log exactly as before, with no
  filter row and no vertical space taken (producer decision Q3 = A).

**Seat attribution.** An entry carries seat fields (`seatId`, `seatLabel`,
`seatColour`) only when it is attributable to a competitive seat
(`MainStreetStateLog`): `addLog` stamps the acting seat
(`state.activePlayerId`, or an explicit seat via the explicit-seat overload
for per-owner phase paths) when the roster has 2+ seats and the seat has a
persisted colour, while genuinely shared / turn-level entries use the named
`addLogShared` opt-out — turn header, per-turn net summary, incident draw,
market refresh/deal-in, week start, game over, tutorial/help lines and the
turn-level economy rows (staff / community-space / business ongoing-cost
deductions) — and never carry seat fields (MS-0MW3PFQ4L0046Q3K).

### Per-Turn Stat History (`turnStatsHistory`)

The Game Over overlay's stats graphs are fed by a persisted per-turn series, kept separate from the free-text activity log (MS-0MVAMU6OM008GJPV):

- **Shape.** `TurnStatSnapshot { turn, coins, reputation, score, profit, businesses, staff }`, stored in `MainStreetState.turnStatsHistory` — one entry per closed turn, in ascending turn order.
- **When recorded.** The shared closing tail (`appendTurnNetRow` → `recordTurnStats`) records exactly one snapshot per completed turn on **every** closing path: the legacy single-player tail (`runSinglePlayerTurnClosing`, including its immediate-loss early exit), the deferred-mutation tail (`finishDeferredTurnClosing`, including its immediate-loss early exit) and the competitive shared-day closing. Recording is keyed by `turn`, so a repeated call for the same turn appends nothing.
- **Field definitions.** `coins` / `reputation` are the closing wallet values (in competitive mode, the **human seat's** `PlayerRecord`, resolved via `findHumanSeatId`, never an AI seat's); `profit` is the turn's net coin delta measured against the `weekStartCoins` day-start snapshot (the same definition as the `Turn <n> net:` log row above); `businesses` counts non-null `streetGrid` entries; `staff` is the active staff count; `score` is the shared `finalScore`.
- **Persistence.** `turnStatsHistory` is serialised in `MainStreetSerializedState` and restored by `deserializeMainStreetState`. Legacy saves that predate the field load with an empty history (`[]`) — no crash and no fabricated data — and malformed entries are dropped defensively.
- **UI.** The pure overlay model (`buildGameOverStatSeries`) turns the series into the five end-of-game graphs and the final cash-at-end-of-turn figure (see the UX notes, *Game-over panel*).

**Competitive scope (working assumption):** the recorded series describes the **human seat's** trajectory only. Per-seat multi-series graphs, or a strictly human-owned `businesses` / per-seat `profit` figure, are a separate producer-confirmed decision tracked as an Open Question on MS-0MVAMU6OM008GJPV.

---

## End-of-Turn Turn Summary Ledger and Tooltips

When a closing's presentation finishes, the **Turn Summary** panel renders one
player's committed end-of-turn figures as a profit/loss statement
(MS-0MW6GZKZZ006PLLO). Every line is a presentation of data the engine already
committed — building or reading the summary mutates no state, consumes no RNG
and changes no save ordering.

### Where the ledger comes from

- **Single player** projects `TurnResult.turnLedger`, built by `buildTurnLedger`
  in `src/MainStreetEngineTurnClosing.ts`.
- **Competitive** projects `TurnResult.playerRoundLedger`
  (`CompetitiveRoundLedger`), whose per-seat `OwnerRoundLedger` rows carry the
  same income/expense subtotals.
- The Phaser-free projection lives in `src/scenes/MainStreetTurnSummary.ts`
  (`buildPLProjection`, `buildPLTabs`); the tooltip copy lives in
  `src/scenes/MainStreetTurnSummaryTooltips.ts`.

### How each row is calculated

| Row | Committed value | Per-item detail (tooltip breakdown) |
| --- | --- | --- |
| Base income | `TurnLedger.incomeByPhase.base` | one line per contributing business, from `IncomeResult.breakdown[].baseIncome` (`SlotIncome`); zero contributions are omitted |
| Synergy income | `TurnLedger.incomeByPhase.synergy` | one line per contributing business, from `IncomeResult.breakdown[].synergyBonus`; zero contributions are omitted |
| Reputation income | `TurnLedger.incomeByPhase.reputation` | one line per contributing business, from `IncomeResult.phaseBreakdown.perSlotBreakdown[].repBonus`; zero contributions are omitted |
| Event income | `TurnLedger.incomeByPhase.events` | one line per business (its `phaseBreakdown.perSlotBreakdown[].eventDeltas` summed), then one indented `name: ±n` line per committed event effect; a business with no effects and a zero sum is omitted, one whose effects net to zero is kept so its effects stay visible |
| Staff wages | `TurnLedger.ongoingCosts.staff` | one line per `state.staffCards` member with the engine's `computeStaffSalaryCost(getSalaryScopeSkills(card), card.ongoingCost)` charge; where the Operations Manager discount applies, an indented `Base:` line (the card's `ongoingCost`) plus one indented line per named modifier (`Operations Manager: +n`), so `base + sum(modifiers)` equals the charged salary |
| Community costs | `TurnLedger.ongoingCosts.community` | one line per placed, unsold community space with its base `ongoingCost` (its only modifier is the street-wide reduction) |
| Business costs | `TurnLedger.ongoingCosts.business` | one line per placed, unsold business card with its base `ongoingCost` (hand cards are not charged; sold cards are excluded) |
| Total income / Total operating expenses | the section's committed subtotal | one line per contributing section line with its signed amount, reconciling to the committed subtotal (never a re-sum); a section with no lines keeps "The sum of the lines above." |
| Incident | `TurnLedger.incidentCoinChange` / `incidentRepChange` | the resolved `TurnResult.incident.name`, its **description** (the card's authored `effect` prose, e.g. "Lose 45% of your banked coins.") and its committed coin/reputation effect — shown inline in the Summary tab's Events section and the per-player Incident row; the tooltip adds an `Effect: …` description line, then an indented `Base:` line and one indented line per named modifier (incident damage reductions, Brand Ambassador reputation multiplier), so `base + sum(modifiers)` equals the committed deltas; a closing with no incident shows "No incident was resolved this turn." |
| One-off | `TurnLedger.oneOffDeltas` | per-source attribution (`TurnLedger.oneOffBreakdown`, MS-0MWBZDNH3006DXV7): one line per source — market purchase, market sale, event play, Community Favour, loan repayment / bank loan / bailout — with its signed amount (and `Coins X, Rep Y` when the source moved reputation); the reconciliation formula stays beneath as a checksum. A legacy/turn without attribution falls back to the formula only (below) |
| Net profit/loss | `netCoinChange` / `netRepChange` / `netScoreChange` | the reconciliation identity below |
| Reputation change | the net reputation row | the income, incident and one-off reputation constituents that sum to the net change |
| Score change | the net score row | explanatory prose only (the projection carries no challenge-level detail) |
| Closing coins | `day-start snapshot + net` | day-start balance, net change and closing balance lines |
| Closing reputation / score | `day-start snapshot + net` | explanatory context |
| Businesses owned | `TurnLedger.businessesOwned` | the business names (one per line) rather than only the count |

The per-card ongoing-cost breakdowns are derived from the committed
`streetGrid` / `staffCards` with the **same** helpers the engine uses. Each item
line carries the card's **base** charge; staff items additionally carry the
Operations Manager salary discount as a named modifier. The tooltip then
reconciles the base per-item sum to the committed category total, including the
street-wide Cost Cutter reduction (a `Street-wide reduction` line) and any
available-coins clamp (a `Limited by available coins` line), so
`sum(items) + reduction + clamp == total`.

### Incident description (MS-0MX5V3SFW0041GK0)

Every place the Turn Summary shows the resolved incident — the Summary tab's
**Events** section, each per-player tab's **Incident** row (body and tooltip),
and the supplementary **"Incident drawn"** context line — shows the incident's
**name**, its **description** and its **impact** (the committed
coin/reputation delta). The description is the resolved `EventCard.effect`
prose carried through the model (`TurnSummary.incidentDescription` /
`CompetitiveTurnSummary.incidentDescription` / `SummaryEventRow.description`);
it is a presentation of the card's authored text, never invented or recomputed.
It is optional everywhere: a legacy/hand-built ledger or summary without a
description simply omits the description line, and a closing with no incident
keeps its existing empty states (`No incident this day.` / `No incident was
resolved this turn.`). Long descriptions word-wrap inside the fixed panel width
rather than overflowing it.

### Tooltip format (multi-line)

Every tooltip is a **multi-line** block, not a comma-joined summary. The first
line repeats the row label and its committed signed amount; each contributing
item then gets its own line, with any explanation indented beneath the item it
explains:

```text
Staff wages: -95
  Ana the Analyst: -70
    Base: -90
    Operations Manager: +20
  Bo the Broker: -45
    Base: -45
Street-wide reduction: +15
Limited by available coins: +5
Total: -95
```

- **Item lines** are `Name: ±n` — one contributing business, staff member,
  community space or business card per line. Amounts are signed in the row's own
  convention (income positive, costs negative).
- **Indented explanation lines** sit beneath their item: `Base: ±n` plus one
  `Modifier: ±n` line per named modifier (staff, incident), or one
  `Effect: ±n` line per committed event effect (Event income).
- **Reconciliation lines** close an expense tooltip: `Street-wide reduction:
  +n` and `Limited by available coins: +n` when they apply, then `Total: ±n`,
  so the displayed items always add up to the committed category total.
- **Total rows** enumerate the section's contributing lines instead of "The sum
  of the lines above"; **incident**, **one-off** and **net** rows show their
  base-plus-modifier or reconciliation formula; **context rows** show either
  their numeric derivation or (for score change) the explanatory prose.
- Multi-line content fits the existing tooltip width; no dialog re-layout is
  involved.

### The reconciliation identities

- Statement: `income.total + expenses.total + incident.coins + oneOff.coins ==
  net.coins` — the ledger's own identity.
- One-off: `oneOff = net − income − expenses − incident`.

### One-off attribution (MS-0MWBZDNH3006DXV7)

The one-off row now explains itself. As the turn plays, the engine captures
per-source deltas into a transient, checkpoint-safe accumulator
(`_oneOffAttribution`, reset each WeekStart):

- **market purchases** — businesses / community spaces / upgrades / staff
  bought or placed during the MarketPhase (cost at play from the market or
  from hand, +50% premium included);
- **market sales** — sell refunds (grid or hand);
- **event plays** — Investment events played during the MarketPhase (net of
  the play cost, staff mitigation and reputation scaling);
- **Community Favour** — the exchange's signed coin/reputation effect;
- **loan effects** — a bank loan taken in the MarketPhase (`loan-taken`), an
  accepted bailout (`loan-bailout`) and the closing's scheduled repayments
  (`loan-repayment`).

`buildTurnLedger` maps those sources to labelled entries
(`TurnLedger.oneOffBreakdown`) and asserts they sum to the authoritative
residual `oneOffDeltas.coins` **within a 1-coin rounding tolerance** (the
last entry absorbs any drift). The tooltip lists one signed amount per source
on its own line (`Market purchase: −120`, `Market sale: +80`) with the
reconciliation formula kept beneath as a checksum. Competitive seats get the
same per-source list through `OwnerRoundLedger.oneOffBreakdown` (parity across
all tabs).

### One-off fallback (documented choice)

Where the engine has **no per-source data** — a legacy/hand-built ledger, a
mid-turn save from before this feature, or a turn whose residual includes coin
movements outside the tracked sources — the ledger carries no
`oneOffBreakdown` and the tooltip degrades to the reconciliation formula that
produces the residual:
`one-off = net − income − expenses − incident`. Attribution is never invented:
if the captured sources do not reconcile to the residual within tolerance, the
breakdown is omitted rather than shown wrong.

### Tooltip interaction and styling

Each statement row and each supplementary context row carries an explanation
tooltip attached with the shared `attachHudTooltipZone` helper
(`core/src/ui/Renderer/index.ts`), so it shows on **hover** (desktop) and on
**tap** (touch), and dismisses on mouse-out or a second tap. Content is built
**lazily** from the projection on hover/tap, so unhovered rows cost nothing. The
tooltips reuse the scene's `TooltipManager` styling (dark background, readable
font) and never attach to the panel's tabs, `[ Next Turn ]` or `[ Bank Loan ]`,
so they cannot intercept a control press. All copy resolves through the shared
`t()` / `registerLocale` i18n system, with English defaults registered at module
load and overridable by any registered locale.

Competitive closings render the same tooltips for the selected seat's tab: each
seat's income breakdown comes from its own `TurnResult.playerIncome` entry, and
switching tabs redraws the whole statement with that seat's content. Where a
seat's ledger carries no per-item income detail (an older or hand-built
`CompetitiveRoundLedger`), the tooltip shows the committed category total with
an explanatory note instead of a wrong or empty breakdown; competitive expense
lines stay category-total only, because `OwnerRoundLedger` carries no per-card
cost detail (deliberate scope decision, follow-up `MS-0MWBZDVCH008P8X5`).

---

## Flowchart Summary

Below is a high‑level flowchart that captures the complete game loop, useful for documentation and onboarding of new developers.

```mermaid
flowchart TD
    Start((Start Game)) --> TurnStart[Turn Start]
    TurnStart --> Market[Show Market: single 3-card row]
    Market --> Actions[Player Actions]
    Actions --> ResolveInvestment[Resolve Held Investment]
    ResolveInvestment --> Income[Collect Income & Synergy]
    Income[Collect Income & Synergy
⚠ Same-type: base×0.6, no synergy · duplicates: ×2/3, 1/2, 1/3] --> Incident[Reveal & Resolve Top of Incident Deck]
    Incident --> EndCheck{Win/Loss Check}
    EndCheck -->|Win| EndWin((Victory))
    EndCheck -->|Loss| EndLoss((Defeat))
    EndCheck -->|Continue| TurnStart
```

---

## 9. ActiveEffect System (Duration-Based Modifiers)

Certain events (e.g., `evt-flu-outbreak`) create **ActiveEffect** instances that modify game parameters over multiple turns instead of applying one-shot coin/reputation deltas.

### ActiveEffect Data Structure

Each ActiveEffect tracks:
- **`effectType`** – discriminator (e.g. `income-multiplier`)
- **`multiplier`** – scalar applied (e.g. `0.8` for 80% income)
- **`turnsRemaining`** – number of turns before the effect expires
- **`sourceEventId`** – the card/event ID that created the effect
- **`description`** – human-readable summary for logging/UI

### Storage

ActiveEffects are stored in `state.activeEffects: ActiveEffect[]` (part of `MainStreetState`). The array is serialized/deserialized for save/load; missing field in old saves defaults to `[]`.

### Turn Flow

1. **IncomePhase** – `applyIncome()` checks `state.activeEffects` for `income-multiplier` effects and applies the multiplier per-slot *before* the reputation multiplier.
2. **EndCheck** – `decayActiveEffects()` decrements `turnsRemaining` on all active effects. Effects that reach 0 are removed and logged.

### Example: Flu Outbreak (`evt-flu-outbreak`)

- **Trigger**: Incident (automatic reveal from the face-down incident deck)
- **Base duration**: 5 turns
- **Effect**: All businesses generate 80% income (0.8× multiplier)
- **Duration reduction**: If a Clinic (`biz-clinic`) is on the street grid, duration → 3 turns. If a Medical Center (`upg-medical-center`) is present, duration → 2 turns. Only the stronger reduction applies.
- **Minimum duration**: 1 turn (floor)
- **Income application**: The 0.8× multiplier is applied to each slot's base + synergy income *before* the reputation coin multiplier.

### Extensibility

The ActiveEffect system is designed for future duration-based events. New effect types can be added by using a new `effectType` string and implementing the corresponding modifier in the relevant game computation function.

---

**Document status**: AWAITING PRODUCER REVIEW.

*Prepared by*: `opencode` – implementation of work item **CG-0MM4RC1K81JU4U5D**.
