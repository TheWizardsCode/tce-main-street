# Tax Troubles

> Storyline `storyline-tax`. Part of the [Main Street storylines](../storylines.md) reference.

![Tax Troubles storyline](../assets/storyline-graph-tax.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Tax Audit (`evt-tax`) | Lose 45% of your banked coins. | Incident · tier 1 · cost 0 | −45% of banked coins (nominal −300 coins) | Accept: effect applies → chain ends · Reject: effect applies → Inquiry Commission |
| Error in Tax Return (`evt-tax-error`) | Lose 200 coins to paperwork errors. | Incident · tier 1 · cost 0 | −200 coins | Accept (pay 120 coins · gain +5 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Tax Audit |
| Inquiry Commission (`evt-tax-inquiry`) | Lose 600 coins and 100 reputation to the inquiry. | Incident · tier 2 · cost 0 | −600 coins; −100 reputation | Accept (when coins ≥ 800 → chain ends): effect applies → Error in Tax Return · Reject (pay 250 coins · gain +10 reputation): effect applies → chain ends |

### Storyline thread

Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.

#### Stages

The fuse lasts 3 weeks by default; the stage is `warning` until the final fuse week and `crisis` from then on.

| Stage | Beat card | Game-state impact |
|-------|-----------|-------------------|
| Opening (draw-determined) | Tax Audit (`evt-tax`) | −45% of banked coins (nominal −300 coins) |
| Warning (before the final fuse week) | Error in Tax Return (`evt-tax-error`) | −200 coins |
| Crisis (final fuse week) | Inquiry Commission (`evt-tax-inquiry`) | −600 coins; −100 reputation |

#### Interventions

A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).

| Beat | Option | Outcome |
|------|--------|---------|
| Warning | Accept | pay 120 coins; gain +5 reputation; ends the arc |
| Warning | Reject | defuses the thread when reputation ≥ 120; otherwise opens Tax Audit (`evt-tax`) |
| Crisis | Accept | defuses the thread when coins ≥ 800; otherwise opens Error in Tax Return (`evt-tax-error`) |
| Crisis | Reject | pay 250 coins; gain +10 reputation; ends the arc |

#### Payoff

A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.

- **Run perk (clean resolution):** +10% street income for the rest of the run.
- **Burnout scar (fuse expiry):** -10% street income for the rest of the run.
