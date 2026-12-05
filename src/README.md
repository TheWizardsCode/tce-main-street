# Main Street

Main Street now uses the shared **Screen Layout Language (SLL)** as its canonical layout source.

The street is a 10-slot grid rendered as **2 rows × 5 columns**; synergy adjacency is **8-way (Chebyshev)** — orthogonally *and* diagonally adjacent slots count as neighbors (CG-0MSP1HCAS00785MP).

## Synergy link tooltips

Hover a persistent synergy line (drawn between adjacent synergistic businesses) to see what that link does:

- **Shared type** — the synergy type the two cards have in common (the line's colour) plus both card names.
- **Per-link effect** — for EACH endpoint, the per-turn coin and/or reputation that one link contributes under the active difficulty multiplier (`config.synergyBonusPerNeighbor`). The coin value is the per-link marginal share (`effectiveBase × synergyCoinBonus × multiplier`), shown to at most one decimal; the engine rounds the card's total across all neighbours, so a per-link share is an approximation.
- **Reputation** flows from the neighbour (`synergyRepBonus`), so each endpoint's rep line reflects the other card's bonus.
- **Sold endpoints** earn nothing from the link but still anchor the synergy for the other card; the tooltip says so.
- **Opt-out cards** (e.g. the Pawn Shop) draw no line and show no tooltip.
- **Replay mode** shows no tooltip; the Settings → Show tooltips toggle suppresses all tooltips (via `TooltipManager`).

## Upgrade cards: hand-first economy (CG-0MT3IYSRL001VVUP)

Upgrade cards follow the business-card action economy — they are never a free second weekly action:

- **Click** a market upgrade → the card **moves to hand** for **1 weekly action** and rests unselected.
- **Play from hand** → click the upgrade, then a matching business. A **same-week** apply is a **free composite** (the move already spent the action); an upgrade **held from a previous week** costs **1 action** when applied.
- **Targeting highlights** (CG-0MUDA70FK003J8YL): while an upgrade is selected from hand, every occupied street slot is outlined — **green** for a business the upgrade can legally target (matching `targetBusiness` at `requiredLevel`, below `maxLevel`), **red** for one it cannot. Empty slots stay unhighlighted and are not clickable, and clicking an ineligible business shakes it back with feedback while the upgrade stays selected for a retry.
- **Drag** the upgrade from the market straight onto a matching business → **buy & apply now** for **1 action at the +50% premium** (`Math.ceil(cost * 1.5 * 2) / 2`), identical to business buy-and-place. Illegal drops snap back with feedback and spend nothing.
- When the action budget is spent the upgrade is dimmed and buying/playing it is rejected (unless a same-week composite is still pending).
- **Escape** cancels an in-progress upgrade (or business) targeting phase — the card stays in hand and the same-week composite stays free. Escape only opens Settings when nothing is being targeted.

Event cards moved the same way (each of move-to-hand / play-from-hand costs 1 action, CG-0MTFWBNL30043ZBM); refresh, sell, community favour and end-turn remain non-action operations. Market refresh is action-free but its coin cost **escalates within a turn** — 500, 750, 1000, then +250 each re-roll, reset at `WeekStart` (MS-0MTR6ZRF5007PWNZ); staff/specialization discounts apply to the escalated base, clamped at 0. While an **Investor** is employed, one re-roll per turn is **free** (`freeMarketRerollPerTurn`): coin-free and action-free, but it still advances the escalation counter, and the free draw is biased 75% toward the employing business's synergy types (`marketRelevanceBias`, MS-0MTISBYLS009936W). Business staff are hired **unassigned** into the staff pool and assigned afterwards from the staff surface (the action-free initial placement; MS-0MWE64C6B002V3SO); relocating an employed staff member to another business costs 1 action point.

**Discarding from hand** is **action-free but not free of reputation** (CG-0MTQ7KUVF009ELQK): select a hand card and click **[Discard]** (in the End Turn slot) to send it to its family discard pile. The discard deducts the card's listed coin `cost` from reputation, clamped at 0 (reputation never goes negative), applies to every family, and is not gated on affordability — a player may discard down to 0 reputation. 0-cost cards cost nothing. There is no confirmation dialog, and the discard is undoable.

## End-of-turn income: phased presentation (CG-0MT23O6W8003AXWJ)

Ending a turn with producing businesses on the street plays a **phased
income choreography** instead of a single fly-to-HUD burst:

- **Phases:** base → synergy → reputation → events → upcoming → collect,
  driven by `IncomeResult.phaseBreakdown` (`MainStreetAdjacency.ts`).
- **Synergy line flights (CG-0MTV6LZEA003YS3E):** `SlotPhaseBreakdown.baseIncome`
  excludes board-adjacency synergy (it is reported separately in
  `synergyBonus`); the synergy phase sends a coin stream in **both**
  directions along each synergy line — giver's clipped edge (`p1`) to
  receiver's clipped edge (`p2`), reusing the shared `synergyLineEndpoints`
  geometry — over `INCOME_FLIGHT_MS` (600ms) with a 60ms per-line stagger
  (`INCOME_FLIGHT_STAGGER_MS`). Each stream carries the receiver's
  per-neighbour share (split so shares sum exactly) and lands in its coin grid.
- **On-card coin grids** (`createCoinGrid`, `src/coin-grid.ts`)
  render each producing slot's contribution left-aligned on the card
  (starting at the card's left inset and growing rightwards), filling
  progressively; phase contributions fly in/out; the
  collection finale lands a `+total` pop at the HUD coins counter.
- **Upcoming routing (CG-0MUA1UH3A008M4BS):** the `upcoming` phase animates
  the end-of-turn Upcoming-card (incident/event) coin AND reputation deltas
  with one uniform sign rule — a card that gives flows **actor → HUD**, one
  that costs flows **HUD → actor** — where the actor is the affected business
  card when the effect is attached (`SpecificSynergy` / `RandomBusiness`),
  otherwise the Upcoming panel. Upcoming deltas never touch a business coin
  grid (it is reserved for credited income).
- **Pacing:** `INCOME_PHASE_GAP_MS` (2200ms) between **scheduled** phases.
  Empty phases are skipped (MS-0MUYT436C005B4QN): a phase with no non-zero
  contribution shows no label and consumes no gap, so the show compacts to the
  scheduled phases only (a fully non-empty show is still ≈11s). The turn
  controller defers the week start (250ms poll, 16s cap)
  until the show completes, so gameplay timing is unchanged; the street
  render is deferred via `refreshAllExceptStreet` while the show runs.
- **Tutorial:** the tutorial keeps the compact window-safe
  `animateIncomeCollection` fly-to-HUD (phased show is non-tutorial only),
  so tutorial/E2E pacing is untouched.
- **SFX:** per-action — `sfx-coin-pop` per count-out coin and flight,
  `sfx-income-positive` on collection, via the scene `SoundManager`.
- **Reduced motion:** grids/flights skipped, phase labels + final pop +
  income sound retained. **Headless/replay:** returns immediately
  (presentation-only, no state/transcript mutation).

## Community Favour (CG-0MSTOATDQ005XDET)

Main Street has a **Community Favour** resource exchange available once per turn during the market phase (a **FREE** action — it does **not** consume `actionsRemaining`):

- **coins → reputation:** spend `favourCoinsToRepCost` (default **200**) coins for **+1** reputation.
- **reputation → coins:** spend `favourRepToCoinsRepCost` (default **200**) reputation for `favourRepToCoinsCoinGain` (default **300**) coins.

Rules:
- **Once per turn:** `state.favourUsedThisTurn` gates the exchange; reset at each `WeekStart`.
- **MarketPhase only:** rejected outside the market phase.
- **Lossy round-trip:** 200 coins → 1 reputation, while 200 reputation → 300 coins, so the exchange cannot be arbitraged.
- **Configurable:** the three rates live on `GameConfig` and are tuned per-difficulty in `MainStreetDifficulty.ts` (defaults on all three presets).
- **UI:** two SLL-positioned buttons inside the **HUD strip**, between the Coins and Reputation readouts (`favourRepToCoinsButton` → `favourCoinsToRepButton`, left-to-right `[rep→coins][coins→rep]`; rendered in `MainStreetRenderer.refreshHud`). Each carries an i18n tooltip (`buildCoinsToRepTooltip` / `buildRepToCoinsTooltip`) describing the exact rate and the once-per-turn limit. They are disabled when the input resource is insufficient or the gate is spent.
- **HUD layout:** the HUD strip is **market-aligned** (spans `hudLeft`..`hudRight`, matching the market box edges), and the **actions-remaining counter** (`2 actions left (1 banked)`) lives in the action cluster directly above the End Turn / Cancel button rather than in the strip.
- **AI:** `enumerateLegalActions` includes the action when affordable and unused; `GreedyStrategy` uses it only when genuinely stalled (cannot afford the cheapest market card) with a reputation buffer, so it never dominates normal purchases.
- **Tutorial:** T15 (Community Favour) teaches the rep→coins exchange, which speeds up the $7 Library purchase under the 12-coin scenario budget; the tutorial starts with 12 coins so the exchange is available from the first week (the tutorial's two-turn plan-ahead flow budgets it, but it is not strictly required — the budget table comments in `TutorialScenario.ts` show the Library remains affordable without it).
- **Persistence:** `favourUsedThisTurn` is serialized with legacy-save backfill to `false`.

## Street map camera: zoom and pan (CG-0MTH9OVMC001V44E)

The street board is viewed through a **map-style camera** (`MainStreetMapView.ts`,
pure geometry/camera maths, plus the Phaser wiring in `MainStreetRenderer`).

- **Zoom levels.** Level 1 is the legacy framing (container scale `1`, identity
transform), so the pre-camera 10-slot layout is reproduced exactly. Each level
up zooms the map *out* by `scale = 1 / level` (max level 4 → 50 %/33 %/25 %).
- **Controls (always available).** Never gated by milestones, turns, or
resources: mouse wheel over the street band, the on-screen `−`/`+` controls at
the top-right of the street band, `+`/`-` keys, arrow keys to pan, and `0` to
reset the framing. Dragging the street backdrop pans while zoomed out.
- **Viewport clipping.** Only `streetContainer` is transformed; the street layer
is clipped to the street band, so HUD chrome (market, hand, log, challenges)
stays fixed and revealed neighbouring streets can never overdraw it.
Clipping is **renderer-aware** (`@ui/ContainerClip`): a `GeometryMask` on
the Canvas renderer, and a Phaser 4 **Mask filter** on WebGL. Phaser 4 made
`GameObject.setMask` a no-op under WebGL (it logs
`"not supported in WebGL"` and returns), so a bare `GeometryMask` silently
renders unclipped in any WebGL boot. `createContainerClip()` is the single
place that branches; the same helper clips the Activity Log scroll area and
the gym card-index list. The mask shape is drawn in **screen space** and does
not follow the clipped container, which is what keeps the street band fixed
while the map pans and zooms (identical to the Canvas mask semantics).
The helper lives in the engine (`@ui/ContainerClip`), so core-owned mask sites
(`HelpPanel`, `Overlay`, `SettingsPanel`, the gym help overlay) clip through the
same renderer-aware path — the whole clipping pipeline is renderer-aware, and
this repo no longer carries a local copy.
- **Lattice.** `scene.setStreetViewLattice(cols, rows)` sets how many street
cells the map displays (default `1×1`). Cells outside the playable board are
**view-only**; `scene.setStreetPlayableLattice(cols, rows)` grows the playable
board itself (re-indexing `state.streetGrid` by world position), so expanded
streets, shared seams and four-way intersections become placeable
(CG-0MTH9OW0H0005VKE). The board defaults to `1×1`, anchored at the legacy
layout origin, so the shipping game is unchanged unless a caller expands it.
Adjacent streets share their touching slot column/row, so a `3×3` lattice
collapses to 52 unique plots.
- **Node model (CG-0MTYMD2Q5008UXB9).** The map and the adjacency resolver share
one **planar seam-sharing** topology. Street cells are tiled with a stride of
`(STREET_COLS−1, STREET_ROWS−1) = (4, 1)`, so adjacent streets overlap on their
whole touching column/row and a four-way intersection is a single shared plot.
A `cols×rows` lattice therefore occupies a solid, hole-free rectangle of world
positions — `worldSlotCount(cols, rows) = ((STREET_COLS−1)·cols+1) ×
((STREET_ROWS−1)·rows+1)`, i.e. 10 / 18 / 15 / 27 / 39 / 52 for 1×1, 2×1, 1×2,
2×2, 3×2, 3×3 — and world indices are row-major over that rectangle (worldY
ascending, then worldX ascending). Because the world set is planar, 8-way
Chebyshev adjacency over world coordinates is exactly the visual adjacency the
player sees. `MainStreetMapView.mapSlotCount()` and
`MainStreetAdjacency.worldSlotCount()` are asserted equal in the contract
tests, so the rendered geometry and the gameplay adjacency can never drift
apart.
- **Shared street corners (player view).** Where four streets meet, the corner
plot is a **single plot holding one card** that belongs to all four streets at
once. A business on a shared corner earns synergy from matching neighbours in
every adjacent street (8-way / Chebyshev adjacency), and — because it is one
plot — it is selected, tooltipped, sold or closed **once**, from whichever
street you click it in. Shared seam plots (the row/column where two streets
overlap) behave the same way for the two streets they join, so a card there is
adjacent to neighbours on both sides of the seam.
- **Reduced motion.** Zoom transitions are skipped
(`settingsPanel.reducedMotion`), applying the new framing instantly.
- **Input.** Phaser applies container transforms to input hit testing, so slot
clicks and drag-drop keep working at any zoom/pan; `scene.getStreetSlotCenter()`
returns camera-transformed coordinates for animations.
- **Persistence (CG-0MTH9OWF2002YQQ3).** The camera (`streetCamera:
{ zoomLevel, focusX, focusY }`) and the grid dimensions
(`streetGridCols`/`streetGridRows`) are part of the serialized state, so a
checkpoint resume restores the same framing. The scene captures the live camera
into state before saving (`syncStreetCameraToState()`) and reapplies it after
resume (`syncStreetCameraFromState()`). Legacy saves without these fields load
as `1×1` with the default camera — the save schema version stays `1` because
`SaveLoadStore` rejects version mismatches; migration defaults provide backward
compatibility.

## Layout files and adapter

- Canonical layout JSON: `src/layouts/main-street.layout.json`
- Tutorial layout JSON: `src/layouts/main-street-tutorial.layout.json`
  - Defines 7 bounding-box zones for tutorial highlight areas (HUD, market, street, etc.)
  - Uses optional `w`/`h` dimensions on `NormalizedRect` for zone extents
  - Composed with the base layout via `composeResolvedLayouts()` in the tutorial system
  - The three zones the tutorial intentionally overrides (`hand`, `endTurnButton`,
    `incidentQueue`) are resolved through `reportTutorialLayoutIssue`
    (`src/scenes/tutorialLayoutIssues.ts`), which keeps those documented
    `Zone collision …` warnings quiet while still surfacing unexpected ones
    (MS-0MV26MOWT004ZCQC)
- Scene adapter: `src/scenes/MainStreetLayoutAdapter.ts`
- Renderer entrypoint: `src/scenes/MainStreetRenderer.ts`

`MainStreetRenderer.computeLayout()` computes legacy layout metrics first, then applies SLL zone overrides through `computeMainStreetLayoutWithSll(...)`.

## Migration behavior and fallback

Main Street uses `adaptLayoutWithFallback(...)` to keep migration safe:

- If SLL layout parsing/mapping succeeds, SLL-derived zone coordinates are used.
- If layout is missing/invalid or mapping fails, legacy `computeLayout` values are used.

This keeps existing gameplay and regression tests stable during rollout.

## Testing layout behavior

```bash
# Schema and mapping contracts
npx vitest run tests/ui/screen-layout-schema.test.ts tests/ui/screen-layout-mapping.test.ts --project unit

# Main Street browser/layout coverage
npx vitest run tests/main-street/MainStreetLayoutAnchors.browser.test.ts --project browser
npx vitest run tests/main-street/MainStreetScene.browser.test.ts --project browser

# Street map camera (zoom/pan, culling, camera-mapped input)
npx vitest run tests/main-street/map-view.test.ts --project unit
npx vitest run tests/main-street/camera-zoom.browser.test.ts --project browser

# Replay-based canonical resolution assertion
npx vitest run tests/e2e/replay-main-street.e2e.test.ts --project unit
```

## Hand layout prediction (single source of truth)

The player hand is rendered by a **single merged `HandView`** configured in
`MainStreetRenderer.createContainers`. One horizontal row holds any mix of
business and event cards up to `maxHandSize` total (base 3 per
`BASE_HAND_CAPACITY`, growable by **management-company** staff `handSlotsAdded`
only — business staff never grant hand slots, see the GDD Appendix D.4).
Event cards are no longer held in a
separate slot — a purchased Investment event simply joins the shared hand and
is played by clicking it during the Market phase.

**Hand capacity is per-seat in competitive play (MS-0MV8PX4DV003LTFP).** Each
seat carries its own `PlayerRecord.maxHandSize` (base 3 plus that seat's staff
`handSlotsAdded`). `bindCompetitiveSeat` copies it onto the shared
`state.maxHandSize` while the seat acts and `restoreCompetitiveSeat` writes it
back, so a staff hand-slot bonus applies only to the seat that employs the
staff — one seat's staff never enlarges another seat's hand. Single-player
behaviour is unchanged: the shared field is used directly.

- `handView` — the merged hand (centred on `handCenterX`, spacing `handCardW + 8`).
  `renderCard` dispatches on `card.family`: business cards render upgrade
  overlays and support the placing-from-hand flow; event cards show a tooltip
  and a play-event click (market phase only).

Market→hand buy-transfer animations target the **exact resting position** of the
purchased card via `HandView.getInsertionPosition(insertIndex)` — the single
source of truth for hand-layout prediction. This ensures the flying card lands
precisely where it will be rendered (the hand is re-centred on `handCenterX`
every time the hand size changes), instead of the old left-edge slot estimate
that caused a visible sideways snap when the hand re-rendered.

- `MainStreetScene.getBusinessHandInsertionPosition(insertIndex)` delegates to `handView`
  (`MainStreetTurnController.onBusinessCardClick` uses it with the append index = current hand length).
- `MainStreetScene.getEventHandInsertionPosition(insertIndex)` delegates to the same `handView`
  (`MainStreetTurnController.onEventCardClick` uses it with the append index = current hand length —
  events append to the shared hand like any other card).
- `MainStreetAnimator.getHandCardCenter()` is kept for backward compatibility only; buy transfers no
  longer use it.

Unit tests: `tests/main-street/buy-transfer-destination.test.ts` (destination equality for both buy
paths) and `tests/ui/handView.test.ts` (`getInsertionPosition` matches the rendered/computed layout).

## Removed UI symbols and the hand panel (MS-0MVPWQIPZ002PHPD, MS-0MVPWQLIH008R5M3, MS-0MVPWQK3U003DIR6)

The hand band is **bottom-anchored**: `handY` comes from the SLL `hand` zone's
`topLeft` anchor in `src/layouts/main-street.layout.json` (≈ 0.872 → 628 px at
1280×720), while the End Turn / Peek action row keeps its own `actionRow`
anchor so it is not dragged along. The hand renders on a persistent opaque
panel (`drawHandPanel()` in `src/scenes/MainStreetRendererStreet.ts`, named
`ms-hand-panel`): fill `PANEL_FILL` @ `PANEL_FILL_ALPHA`, 1 px `BOX_STROKE`
border, `BOX_RADIUS` corners, sized from the capacity row
(`maxSlots × (handCardW + HAND_SLOT_PITCH_PAD)`) and drawn at
`HAND_PANEL_DEPTH` (-100, behind the cards and ghost outlines). The market box
and the HUD strip share the same treatment through
`PANEL_FILL`/`PANEL_FILL_ALPHA`/`PANEL_STROKE_ALPHA` in
`src/scenes/MainStreetConstants.ts`.

### Staff Pile — management-company staff (MS-0MWBWKZ1G006IBH2)

The management company's own staff (no `employedAtSlot` link) are surfaced on a
**Staff Pile** in `src/scenes/MainStreetRendererStaffPile.ts`, drawn by
`drawStaffPile()` from the `refreshPlayerHand()` path:

- **Layout zone** — `staffPile` in `src/layouts/main-street.layout.json`
  (tutorial parity in `main-street-tutorial.layout.json`), resolved by
  `MainStreetLayoutAdapter` into `SceneLayout.staffPileX/Y/W/H`. In the
  bottom-right column above the End Turn row (MS-0MWE6AULW004EATJ).
  (`src/scenes/MainStreetConstants.ts` also holds the presentation constants:
  `STAFF_PILE_STACK_SIZE`, `STAFF_PILE_CARD_W/H`,
  `STAFF_PILE_*_OFFSET_*`, `STAFF_PILE_PANEL_PAD`, `STAFF_PILE_DEPTH`).
- **Contents** — a compact horizontal fan of small card faces (newest hire at
  the top/right, capped) and a count badge reporting the whole roster, all
  rendered with `mainStreetRenderCardSvg`.
- **Membership** — `selectManagementCompanyStaff()` in
  `src/MainStreetStaffBuffs.ts` (card type via `staffCardScope`), derived from
  `state.staffCards` on every refresh. Hidden entirely when the roster has no
  management-company members.
- **Depth and input** — `STAFF_PILE_DEPTH` (−200) sits below `HAND_PANEL_DEPTH`
  (−100), so a wide hand covers the pile rather than the pile covering a card;
  the hit area is clamped to the free band right of the capacity row so it
  never intercepts a hand-card click or drag.
- **Click hand-off** — pointer-down on the pile (the compact fan)
  calls `renderer.onOpenCompanyRoster`, wired by the scene composition
  root to `MainStreetScene.showCompanyRoster()`; the pile carries no roster
  logic. Opening the Company Roster (below) is the pile's only click action.
- **Tooltip** — `buildStaffPileTooltip()` in
  `src/scenes/MainStreetHudTooltips.ts` (management-company-only summary, i18n
  strings via `HUD_TOOLTIP_I18N_KEYS`/`HUD_TOOLTIP_STRINGS`, per-member lines
  from `formatStaffMemberLine()` in `src/MainStreetFormatting.ts`).
- **Tests** — `tests/main-street/staff-pile.test.ts`,
  `tests/main-street/staff-pile-renderer.test.ts`, and the `Staff Pile` cases in
  `tests/main-street/MainStreetScene.browser.test.ts`.

### Company Roster overlay — management-company team (MS-0MWC1T8K2000DWZA)

`src/MainStreetRoster.ts` is a pure, Phaser-free model. `buildCompanyRoster(state)`
returns the management-company rows (card type via `staffCardScope`, staff-hire order)
with the member's name, a shared role/benefit summary (`formatStaffRoleSummary` in
`src/MainStreetFormatting.ts`), the effective salary resolved through
`computeStaffSalaryCost(getSalaryScopeSkills(member), member.ongoingCost)`, and
the lay-off coins/reputation; `companyRosterIsEmpty(state)` reports the empty
team; `layOffReputationCost(salary)` is the `max(100, ceil(salary / 100) × 100)`
reputation rule `letGoStaffMember()` charges (×100 units — the GDD's pre-scale
"1 reputation" is the 100 floor).

`showCompanyRosterDialog()` in `src/scenes/MainStreetOverlayContent.ts` renders
one row per member with `[ Lay off ]`, a confirm step quoting the model's coin
and reputation cost, a footer member-count/total-salary, the explicit empty
state, and rebuilds in place after a lay-off (via `letGoStaffCommand()` through
the undo manager). Entry point: `MainStreetScene.showCompanyRoster()`, invoked by
the Staff Pile click hand-off. Tests:
`tests/main-street/company-roster.test.ts` (model) and
`tests/main-street/company-roster.browser.test.ts` (render + confirm + pile click).

These symbols no longer exist — do not reference them in new code or docs:

| Removed symbol | Replaced by |
|---|---|
| `MainStreetHint.ts` (hint subsystem, removed) | nothing — the hint feature is design intent only (`docs/dev/ai-strategy.md`) |
| `HintBar` / hint button (removed) | nothing — no action-bar hint slot is reserved |
| `instructionY` / `instructionText` (instruction line, removed) | `flashFeedback()` / `flashError()` / `flashConfirmation()` in `src/scenes/MainStreetFeedback.ts` (transient pop text above the hand band) |
| `hintButtonW` (removed) | — the action rect covers only the right-aligned End Turn button |

Tests: `tests/main-street/hand-panel.browser.test.ts`,
`tests/main-street/panel-opacity.browser.test.ts`,
`tests/main-street/hud-strip-layout.browser.test.ts`,
`tests/main-street/hand-bottom-anchor.browser.test.ts`,
`tests/main-street/feedback-pop-text.test.ts`,
`tests/main-street/hint-removal.browser.test.ts` and
`tests/main-street/hint-ui-doc-drift.test.ts` (docs↔code drift guard).

## Card Data CSV

> **Storylines.** The incident option-chain mechanic (`options`,
> `storylineId`, `storylineTitle`) is documented in full — model, lifecycle,
> AI policy, tooling and an authoring walkthrough — in
> [docs/game/storylines.md](../docs/game/storylines.md).
> The shipped arcs also run as **storyline threads**: a seeded arc pool
> (`storylinePool`), a fuse that advances into `warning`/`crisis` stages, due
> beats that take the incident slot (`storylineThreads`), priced MarketPhase
> interventions, and run perks/burnout scars (`runPayoffs`) — see
> [storylines.md §3](../docs/game/storylines.md#3-resolution-lifecycle).
> Tooling: `npm run validate:storylines` (static validator),
> `npm run storylines:graph` (graph/manifest export),
> `npm run storylines:graph:svg` (render the graph to SVG),
> `npm run storylines:author` (safe authoring helper).
>
> **Card relationship diagrams.** Synergies, staff eligibility, upgrade chains
> and community-space relationships are rendered by `npm run docs:diagrams` into
> `docs/dev/assets/` (drift-guarded with `--check`); see
> [docs/game/card-diagrams.md](../docs/game/card-diagrams.md).

All card template data is defined in a single CSV file:

- **File:** `src/card-data.csv`

> **Card packs (DLC).** The pool can be extended at runtime by installed card
> packs: a pack contributes extra rows in this **exact** header schema, merged
> into the base CSV before parsing (see `src/MainStreetCardPacks.ts`). The merge
> entry point is `mergeMainStreetCardPool()` → `loadTemplatesFromCsv()`; a pack
> whose header differs or whose card ids collide is rejected whole. See the core
> [Card Packs](../core/docs/DEVELOPER.md#card-packs) docs (and the
> `docs/dev/card-packs-runbook.md` lifecycle runbook they link) for authoring,
> building and gating a pack.
>
> The production pack is `main-street-residential-pack` (source under
> [`packs/`](../packs/README.md)). It is gated on the launcher's unified
> content-unlock store via `src/MainStreetContentUnlockGate.ts` — a
> `dlc:main-street:main-street-residential-pack` unlock entitles it in addition
> to the Steam-DLC status. `purchaseMainStreetCardPack()` performs the scoped
> dev/QA simulated purchase (`main-street-residential-pack-purchase`) and
> re-discovers the pool; the Card Packs listing wires it to a `[ Purchase ]`
> control on the locked row.

### How it works

The CSV is loaded at build time via Vite's `?raw` import suffix and parsed by
`@core-engine/CsvLoader` (`parseCsv`). The import and parsing happen in
`MainStreetCards.ts` at module load time:

```typescript
import cardDataRaw from './card-data.csv?raw';
import { parseCsv } from '@core-engine/CsvLoader';
const csvRows = parseCsv(cardDataRaw);
```

The parsed rows are then mapped into typed card template arrays (`BusinessCard`,
`CommunitySpaceCard`, `EventCard`/`DurationEventCard`, `UpgradeCard`, `StaffCard`)
with the appropriate field coercions (e.g. string → number for cost, pipe-separated
strings → `SynergyType[]` for synergy types).

### CSV column reference

The first row is the header. Columns common to all card families:

| Column | Type | Description |
|--------|------|-------------|
| `family` | string | Card family: `business`, `community-space`, `event`, `upgrade`, `staff` |
| `id` | string | Unique card template ID (e.g. `biz-bakery`, `evt-festival`) |
| `name` | string | Display name shown in-game |
| `description` | string | Flavour / effect description |
| `tier` | string | Progression tier: `1`–`12` (all families, including staff, are tier-assigned). Tier assignments are consumed by `MainStreetTiers.ts` to build `TIER_DEFINITIONS` arrays. |

#### Family-specific columns

**Business / Community Space** (`business`, `community-space`):

| Column | Type | Description |
|--------|------|-------------|
| `cost` | number | Coin cost to acquire |
| `baseIncome` | number | Base income per turn |
| `synergyTypes` | string | Pipe-separated synergy types: `Food | Culture | Commerce | Service | Entertainment | Health` |
| `upgradePath` | string | Upgrade family name (e.g. `Bakery`) or empty if unupgradeable |
| `maxLevel` | number | Maximum upgrade level (0 = unupgradeable) |
| `reputationPerTurn` | number | Reputation generated per turn (e.g. `0.2` for Clinic) |
| `synergyCoinBonus` | number | Coin synergy per matching neighbor as a fraction of base income (defaults to `0.5`, i.e. 50%; set `0` to exclude) |
| `synergyRepBonus` | number | Reputation synergy per matching neighbor (defaults to `0`) |

**Event** (`event`):

| Column | Type | Description |
|--------|------|-------------|
| `cost` | number | Purchase cost; `0` for Incident events (drawn automatically) |
| `trigger` | string | `Investment` (player-chosen) or `Incident` (automatic) |
| `target` | string | `All`, `SpecificSynergy`, or `RandomBusiness` |
| `targetSynergy` | string | Synergy type when `target` is `SpecificSynergy` |
| `coinDelta` | number | Coin change when the event resolves |
| `reputationDelta` | number | Reputation change when the event resolves |
| `effect` | string | Human-readable effect description |
| `options` | string | The **only** choice encoding: `label|cardA,cardB;label2|cardC` (`;`/`|`/`,` separators). A blank cell is a non-choice card; `label|` is a terminal option. Every CSV-authored option applies the event effect (`effectPolicy: 'apply'`, Q4=B); one seeded `state.rng()` draw picks the successor uniformly at resolution time. Choice-ness is derived from a non-empty list (the manifest's `isChoice` flag). Full grammar: [storylines.md §2](../docs/game/storylines.md#the-options-csv-column-arbitrary-multi-outcome-encoding). |
| `storylineId` | string | Storyline grouping key (e.g. `storyline-tax`). Descriptive metadata; also keys a run's thread record, its payoff profile and the arc pool. |
| `storylineTitle` | string | Storyline display name (e.g. `Tax Troubles`). |

Duration events (e.g. Flu Outbreak) also use:

| Column | Type | Description |
|--------|------|-------------|
| `duration` | number | Number of turns the effect lasts |
| `effectType` | string | Discriminator (e.g. `income-multiplier`) |
| `multiplier` | number | Scalar applied each turn (e.g. `0.8` for 80% income) |

**Upgrade** (`upgrade`):

| Column | Type | Description |
|--------|------|-------------|
| `cost` | number | Coin cost to apply the upgrade |
| `targetBusiness` | string | Name of the business this upgrade applies to |
| `incomeBonus` | number | Additional income per turn |
| `synergyRangeBonus` | number | Additional synergy range |
| `requiredLevel` | number | Minimum business level required (0 = base business) |
| `reputationBonus` | number | Additional reputation per turn |

**Staff** (`staff`):

| Column | Type | Description |
|--------|------|-------------|
| `cost` | number | Coin cost to acquire |
| `ongoingCost` | number | Per-turn coin cost after hiring |
| `handSlotsAdded` | number | Additional hand slots provided |
| `freeMarketRerollPerTurn` | boolean (`1`/empty) | When set, the staff member grants one coin-free, action-free market re-roll per turn while employed (the Investor, MS-0MTISBYLS009936W). Multiple such staff do not stack. |
| `marketRelevanceBias` | number (0–1) | Probability (per drawn slot) that the free re-roll's draw comes from cards relevant to the employing business's synergy types (the Investor's `0.75`). Only meaningful with `freeMarketRerollPerTurn`. |

### Job-applicant mechanic (CG-0MSTOATDU006UGAX)

A second staff mechanic runs alongside the **management-company staff**
described above: **job applicants** who are employed at a specific deployed
business and grant that business a passive specialization buff (per-business
employment).

- **Trigger:** at WeekStart each turn there is a chance `(reputation + income
  per turn)%` (capped at 15%) that a staff member applies for work. An
  applicant only targets a deployed business with a free employment slot.
- **Presentation:** the applicant card walks on from the **left** of the
  screen with Hire / Decline buttons (SLL-positioned, animated with SFX and
  reduced-motion fallbacks — AGENTS.md rule 8).
- **Hire:** free (no coins, no action), but adds an ongoing per-turn salary
  deducted during the income phase alongside other staff/community-space
  ongoing costs (clamped at 0 coins).
- **Decline / end-turn:** the card walks off to the right; an applicant left
  unresolved at end-of-turn auto-declines without blocking the turn.
- **Employment slots:** a business can employ one staff member per level
  (`level + 1` slots, minimum 1).
- **Manage Card staff rows (let-go / move):** open the **Manage Card** dialog
  on a street card (click it to sell/manage); a card that employs staff lists
  **one row per employed member**, each with its own `[ Move ]` and
  `[ Lay off ]`, plus the costs line `Move: 1 action · Lay off: 1 turn's
  salary + reputation`. `[ Lay off ]` opens a confirm step quoting **that
  member's** one turn's salary (clamped at 0) and the salary-scaled
  reputation cost; `[ Confirm ]` runs `letGoStaffCommand` through the undo
  stack (undoable, charged and logged as `Laid off <name> (−<coins> coins,
  −<reputation> reputation)`) and re-renders the rows in place, shrinking the
  panel as members leave. A card that employs nobody shows no staff section.
  The member's buff stops applying from the next income phase.

Engine functions: `resolveStaffApplicant`, `hireStaffApplicant`,
`declineStaffApplicant`, `letGoStaffMember`, `getEmploymentCapacity`,
`getEmployedStaffCountAt`, `canHireStaffApplicant` (all in
`MainStreetEngine.ts`). Scene wiring: `MainStreetScene.onHireApplicant` /
`onDeclineApplicant`, `MainStreetRenderer.refreshApplicant`,
`MainStreetAnimator.animateApplicantWalkOn/WalkOff/WalkIn`.

**Dev-only cheat (CG-0MTY9PB51008OG5A):** the Settings panel's Debug Tools
section (dev builds only) includes a **Staff Application** toggle. Turning it
on sets `state.forcedStaffApplicant = true`, which forces the applicant
trigger at every week start (bypassing the `min(income+rep, 15)%` RNG roll)
while still requiring an eligible business with a free employment slot. The
overlay shows the live computed chance. The flag is session-only (not
serialized) and is suppressed in tutorial/headless runs where
`state.suppressApplicant` is true.

**Dev-only cheat (MS-0MWNK8I6C001Q637):** the same Debug Tools section
also includes a **Near Infinite Money** toggle. Turning it on sets
`state.debugInfiniteMoney = true` and applies `applyInfiniteMoneyCheat`
(`MainStreetDebugCheats.ts`) immediately, then again at the start of every
turn from `executeWeekStart` — before the `weekStartCoins` day-start snapshot.
The helper sets every seat's coins to the shared `INFINITE_MONEY_COINS`
constant (**2,000**): `state.resourceBank.coins` in single-player, and every
`PlayerRecord.coins` plus the shared wallet in competitive play, keeping the
`EconomyLedger` in sync. It never touches reputation, score, or the win
threshold (2,000 is well below every difficulty's threshold, so the cheat
does not declare a win). Turning the toggle off stops re-application; normal
income/spending/bankruptcy rules resume from the next turn, and the flag is
session-only (never serialized). The overlay shows the live ON/OFF status and
the Settings entry's description tracks it.

### Editing the CSV

To add, remove, or modify cards, edit `card-data.csv` directly. The CSV is
re-parsed automatically during development (Vite HMR) when `MainStreetCards.ts`
is re-evaluated. After editing, verify with:

```bash
npm test
```

### CSV conventions

- Columns not applicable to a given card family are left empty.
- Multiple synergy types use pipe (`|`) as a separator.
- Multi-level upgrade chains are supported: set `requiredLevel` to the
  business level needed before the upgrade can be applied.
- Branching upgrades are supported: multiple `upgrade` rows may share the
  same `targetBusiness` and `requiredLevel`, giving the player a choice.
- Positive Incident events (events where `coinDelta + reputationDelta > 0`)
  receive more copies in the deck based on the `positiveIncidentMultiplier`
  parameter passed to `createEventDeck()`.

## Follow-up work

The tutorial overlay system (`MainStreetTutorialHints.ts`) currently uses `zoneToAnchor()` with
per-zone pixel-math to compute highlight bounding boxes. A follow-up work item tracks migrating
this to resolve zones directly through the composed SLL layout:

- **Adapt tutorial system to use layout description (CG-0MP7IZ4RK008065O)**
  - Will refactor `zoneToAnchor()` to use `composeResolvedLayouts(baseLayout, tutorialLayout)`
  - Replaces hardcoded pixel-math with SLL-resolved bounding boxes
  - Zone names align with those in `main-street-tutorial.layout.json`

## Milestone 5: Tutorial, Onboarding, and Game Selector Integration

Main Street Milestone 5 (CG-0MOY5TOJK008JFJM) adds a first-time player onboarding experience:

### Tutorial State and Persistence

- **Module:** `TutorialState.ts` — typed schema (`MainStreetTutorialStateV1`), localStorage persistence, eligibility logic.
- **Storage key:** `tce-main-street-tutorial-state`
- **Statuses:** `not_seen`, `skipped`, `completed`
- **Legacy bridge:** compatible with existing `campaign.tutorialSeen` flag.

### Tutorial Offer Modal

- **Module:** `scenes/TutorialOfferModal.ts` — first-launch modal with Start/Skip options.
- Blocks gameplay until player chooses Start or Skip.
- Replay mode and test harnesses can suppress via `disableTutorial` or `replayMode` flags.

### Action-Gated Tutorial Flow

- **Module:** `TutorialFlow.ts` — 25 step definitions (T1-T21, T23-T26) with pure progression controller (MS-0MT3JK16W006A66P merged the favour/bookshop day; MS-0MV4F04NN007H3DB removed the T22 banking day).
- Each step gates on a specific player action (confirm, select-business, place-business, end-turn, etc.)
- Invalid actions show: "Complete the highlighted step first."

### Help/Rules Panel

- 7 sections: How to Play, Card Types, Synergy and Placement, Staff & Specialization Skills (post-PRD addition), Turn Flow, Win/Loss Conditions, Tools.
- Line budgets: How to Play <= 11, Turn Flow <= 13, all others <= 8. (Post-PRD mechanics copy in How to Play and Turn Flow exceeds the default 8-line ceiling.)
- Each section uses concise English-only copy (author-controlled, newline-delimited, non-empty lines).

### Game Selector Integration

- Main Street registered with PRD-specified metadata in `main.ts` GAMES array.
- Tested via `tests/main-street/game-selector-integration.test.ts`.

### Deferred

- Optional statistics tracking deferred to future milestone (CG-0MPLR9E10003L6K6).
