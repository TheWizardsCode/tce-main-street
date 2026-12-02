# Main Street test notes

## Determinism & seed-parity guards (MS-0MWZ7C1C500284E1)

Determinism is a hard invariant: seeded replay, the parity gates and Monte
Carlo comparability all depend on the *main RNG stream's* exact call sequence.
A new consumer that shuffles a deck, weights a draw, averts an incident or
selects a storyline candidate silently perturbs every seeded comparison. These
guards pin the **consumption contract** — call counts, stream independence and
byte-identical serialized state for fixed seeds — never random *values* a
future refactor may legitimately change. They were green on creation and act
as regression guards: if one fails, an RNG consumer changed and must be
deliberately re-pinned (below).

| Guard | Lives in | What it pins |
|---|---|---|
| Seed-parity fixtures (AC1) | `storyline-behaviour-parity.test.ts` + `fixtures/seed-parity.golden.json` | For three fixed seeds: `rngCalls` after setup and after one full turn, plus sha256 digests of the serialized state at both points; same-seed runs must be byte-identical |
| Start-week stream isolation (AC2) | `storyline-rng-guards.test.ts` | The start-week roll comes from the dedicated derived stream (`numericSeed ^ 0x9e3779b9`, `MainStreetStateSetup.ts`), not the main stream; perturbing the derived stream leaves the main stream's first ten values unchanged |
| Storyline resolution call counts (AC3) | `storyline-rng-guards.test.ts` | A candidate-set option consumes exactly one `rng()` call per chosen option; a single-successor option consumes none |
| Incident draw call counts (AC4) | `incident-deck.test.ts` | `resolveIncident` consumes zero `rng()` calls without avert-roll staff (Risk Manager / Health & Safety Inspector) and exactly one when employed (the single probability-reduction roll) |

### How the guards work

- **Per-purpose derived streams.** `setupMainStreetGame` derives the start
  week from `createSeededRng((numericSeed ^ 0x9e3779b9) >>> 0)` so the roll
  never touches `state.rng()` (the main stream). Any future per-purpose stream
  (arc-pool selection, thread fuse) must copy this precedent: its own mixer
  salt, its own `createSeededRng` instance, zero main-stream draws, and a
  spike test proving the main stream's first N values are unchanged.
- **Call counts, not values.** The guards wrap `state.rng` with a counter (or
  read `state.rngCalls`) and assert on the *number* of draws. The golden
  fixtures digest the serialized state (`JSON.stringify(serializeMainStreetState)`)
  so any byte drift — including a `rngCalls` change — fails loudly.
- **Byte-identical replay.** Two same-seed runs must produce identical
  serialized state after setup *and* after a full turn; the golden pins the
  absolute consume count so a deterministic-but-changed sequence still fails.

### When to extend them

- **New RNG consumer** (a shuffle, weighted draw, avert roll, candidate pick):
  add a call-count pin for it, and add your seed to `PARITY_SEEDS`/the golden
  if it runs during setup or the turn flow. A consumer that needs its own
  stream must follow the derived-stream precedent and ship its isolation
  spike test *before* it lands (this item exists precisely to catch that).
- **Intentional consumption change** (deliberate rebalance of draws): update
  `fixtures/seed-parity.golden.json` in the *same* work item that changes the
  code, regenerate with the discovery pattern below, and state the change in
  the PR/commit. The guard's job is to make the change visible and deliberate,
  not to block it.
- **New fixed seeds**: extend `PARITY_SEEDS` in `storyline-behaviour-parity.test.ts`
  and re-run to discover the golden values, then pin them.

To regenerate the golden values (red → read → pin):

```bash
# temporarily add a small throwing test that prints the actual values
python3 $(skill_path test)/scripts/run_tests.py --type unit --scope changed --force
# write the printed values into fixtures/seed-parity.golden.json, delete the
# temporary test, and re-run until green
```

## Card test framework (unit integration)

`tests/main-street/cards/` verifies every card in `src/card-data.csv` against
real engine play states and records per-card pass/fail results back into the
CSV (`unitTestStatus` / `unitTestFailReason`). Adding a card requires only a
definition entry in `tests/main-street/cards/definitions/index.ts` — no
framework changes.

- Registry / runner: `tests/main-street/cards/CardTestRegistry.ts`
- Definitions: `tests/main-street/cards/definitions/`
- Meta-tests: `tests/main-street/cards/unit/CardTestFramework.test.ts`
- Full documentation: [`docs/dev/card-test-framework.md`](../../docs/dev/card-test-framework.md)

Run just the card suite:

```bash
# Unit integration
npx vitest run --project unit tests/main-street/cards/unit/CardIntegration.test.ts

# Browser integration (real MainStreetScene, headless Chromium)
npm run test:browser
```

## Market Offer Engine — Extraction Parity Tests

`market-extraction-parity.test.ts` (CG-0MPWZ5R1M001MZ3B) locks in current Main Street
market behavior before the `MarketOfferEngine` is extracted into `src/card-system`.
These tests serve as the regression oracle during migration.

### Covered scenarios

| Category | Functions under test | Count |
|---|---|---|
| Market row retrieval | `findTargetBusinessSlot`, `getAffordableUpgradeCards` | 10 |
| Positive-path buy eligibility | `canPurchaseBusiness`, `canPurchaseUpgrade`, `canPurchaseEvent` | 3 |
| Negative-path buy eligibility | `canPurchaseBusiness`, `canPurchaseUpgrade`, `canPurchaseEvent`, `canRefreshMarket` | 12 |
| Positive-path purchase results | `purchaseBusiness`, `purchaseUpgrade`, `purchaseEvent`, `refreshMarket` | 5 |
| Invalid row/slot selection | `purchaseBusiness`, `purchaseUpgrade`, `purchaseEvent`, `refreshMarket` | 7 |
| Refill policy — incident queue | `refillIncidentQueue` | 5 |
| Refill policy — exhaustion | `refillMarket` (single-row refill) | 3 |
| Refill policy — reshuffle from discard | `reshuffleIfNeeded` (business/upgrade/event decks) | 5 |
| Multi-turn integration | `executeWeekStart`, `processEndOfTurn`, `executeAction` | 7 |

**Total: 57 tests**

### Known gaps

- These tests use Main Street's current implementation as the oracle; they do not yet validate
  against a future `src/card-system/MarketOfferEngine` module (follow-up work).
- Audio/feedback side effects of market operations are not covered here (see
  `GymAudioFeedback.test.ts`).
- Browser-level UI rendering of the market is covered by separate layout tests.

## Activity Log rendering tests

The Activity Log has three complementary suites:

- `activity-log.test.ts` (unit) — log entry content, order and classification.
- `activity-log-deferred-rendering.test.ts` (unit) — the deferred-render timing
  contract (MS-0MURBOD2E009SOM2): entries accumulated during end-of-turn closing
  render only after the upcoming/phase UI.
- `activity-log-rendering.browser.test.ts` (browser) — real `MainStreetScene`
  scroll bounds, auto-scroll and content regression coverage, including the
  blank-log restart repro for MS-0MV14JDUG000E1V6.

Browser tests must be run **explicitly**, because `npm test` runs only the
`unit` Vitest project — `*.browser.test.ts` files are excluded from that
command. Route the run through the gate runner (retry-once + drop
classification, see `docs/dev/testing.md`):

```bash
npx tsx core/scripts/vitest-run-with-retry.ts --project browser --timeout-ms 2400000 \
  tests/main-street/activity-log-rendering.browser.test.ts
```

Assertion-helper note: a Phaser `Text` game object stores its rendered string in
`.text` directly. Use `renderedLogTexts(scene)` (which filters to `Text` objects
and reads `.text`); the older helper read that property twice, which is always
`undefined` and silently verified nothing.

Deferral contract (MS-0MURBOD2E009SOM2 / MS-0MV14JDUG000E1V6): `refreshLog`
suppresses rendering while `logDeferredUntilPhaseComplete` is set so closing
entries appear after the phase UI. The flag is scene-instance state and is reset
by `createScene()`, so an interrupted closing can never leave the log blank
across a scene restart.

## Boot modals in browser tests

Every browser suite that boots the real `MainStreetScene` and then dispatches
synthetic pointer events (`mousedown`/`mouseup`, drags) must dismiss the
blocking pre-game modals first by calling `dismissBootModals(scene)` from
[`helpers/bootModals.ts`](helpers/bootModals.ts) after `waitForScene`. The
tutorial offer is pre-skipped in test setup, so the boot flow proceeds to the
"New Game" mode selector: a full-screen interactive backdrop (depth 200) that
hit-tests above the street slots under Phaser's `topOnly` input mode. Until it
is dismissed, a synthetic click on a slot is absorbed by the backdrop and
`onSlotClick` is never reached. This was the root cause of the
`click-place.browser.test.ts` regression (MS-0MV1HARL5007KCAU).

## Layout regression maintenance

The browser test `MainStreetLayoutAnchors.browser.test.ts` asserts explicit numeric bounds for:

- Activity Log placement (upper-right, within viewport)
- End Turn button placement (lower-right, within viewport)
- Non-overlap ordering (End Turn below Activity Log)

If an intentional UX/layout redesign changes these zones:

1. Update the expected bounds in `MainStreetLayoutAnchors.browser.test.ts`.
2. Re-run:

```bash
npx vitest run tests/main-street/MainStreetLayoutAnchors.browser.test.ts --project browser
```

3. Run full validation before commit:

```bash
npm run build
npm test
```

## Replay assertion maintenance

`tests/e2e/replay-main-street.e2e.test.ts` asserts canonical screenshot dimensions for replay output (1280x720).
If replay resolution intentionally changes, update that assertion and mention the change in the work item/PR summary.
