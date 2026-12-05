# Economic Downturn

> Storyline `storyline-economy`. Part of the [Main Street storylines](../storylines.md) reference.

![Economic Downturn storyline](../assets/storyline-graph-economy.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Credit Crunch (`evt-credit-crunch`) | Lose 400 coins and 120 reputation as credit dries up. | Incident · tier 3 · cost 0 | −400 coins; −120 reputation | Accept (pay 300 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Economic Recession |
| Depression (`evt-depression`) | All businesses generate 50% income for 5 turns. | Incident · tier 9 · cost 100 | all businesses income ×0.5 for 5 turns | Accept (pay 150 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Credit Crunch |
| Economic Recession (`evt-recession`) | All businesses generate 70% income for 4 turns. Duration reduced by Clinic/Medical Center. | Incident · tier 9 · cost 100 | all businesses income ×0.7 for 4 turns | Accept: effect applies → chain ends · Reject: effect applies → Depression · Reject: effect applies → General Strike |

### Storyline thread

Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.

#### Stages

The fuse lasts 3 weeks by default; the stage is `warning` until the final fuse week and `crisis` from then on.

| Stage | Beat card | Game-state impact |
|-------|-----------|-------------------|
| Opening (draw-determined) | Economic Recession (`evt-recession`) | all businesses income ×0.7 for 4 turns |
| Warning (before the final fuse week) | Depression (`evt-depression`) | all businesses income ×0.5 for 5 turns |
| Crisis (final fuse week) | Credit Crunch (`evt-credit-crunch`) | −400 coins; −120 reputation |

#### Interventions

A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).

| Beat | Option | Outcome |
|------|--------|---------|
| Warning | Accept | pay 150 coins; gain +10 reputation; ends the arc |
| Warning | Reject | defuses the thread when reputation ≥ 120; otherwise opens Credit Crunch (`evt-credit-crunch`) |
| Crisis | Accept | pay 300 coins; gain +10 reputation; ends the arc |
| Crisis | Reject | defuses the thread when reputation ≥ 120; otherwise opens Economic Recession (`evt-recession`) |

#### Payoff

A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.

- **Run perk (clean resolution):** 1 free intervention (no action spent).
- **Burnout scar (fuse expiry):** -10% street income for the rest of the run.
