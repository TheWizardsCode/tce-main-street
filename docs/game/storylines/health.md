# Public Health Crisis

> Storyline `storyline-health`. Part of the [Main Street storylines](../storylines.md) reference.

![Public Health Crisis storyline](../assets/storyline-graph-health.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Flu Outbreak (`evt-flu-outbreak`) | All businesses generate 80% income for 5 turns. Duration reduced by Clinic/Medical Center. | Incident · tier 9 · cost 100 | all businesses income ×0.8 for 5 turns | Accept: effect applies → chain ends · Reject: effect applies → Pandemic |
| Hospital Overflow (`evt-hospital-overflow`) | Lose 350 coins and 120 reputation as the hospitals overflow. | Incident · tier 2 · cost 0 | −350 coins; −120 reputation | Accept (pay 250 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Flu Outbreak |
| Pandemic (`evt-pandemic`) | All businesses generate 60% income for 7 turns. Duration reduced by Clinic/Medical Center. | Incident · tier 6 · cost 100 | all businesses income ×0.6 for 7 turns | Accept (pay 150 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Hospital Overflow |

### Storyline thread

Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.

#### Stages

The fuse lasts 3 weeks by default; the stage is `warning` until the final fuse week and `crisis` from then on.

| Stage | Beat card | Game-state impact |
|-------|-----------|-------------------|
| Opening (draw-determined) | Flu Outbreak (`evt-flu-outbreak`) | all businesses income ×0.8 for 5 turns |
| Warning (before the final fuse week) | Pandemic (`evt-pandemic`) | all businesses income ×0.6 for 7 turns |
| Crisis (final fuse week) | Hospital Overflow (`evt-hospital-overflow`) | −350 coins; −120 reputation |

#### Interventions

A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).

| Beat | Option | Outcome |
|------|--------|---------|
| Warning | Accept | pay 150 coins; gain +10 reputation; ends the arc |
| Warning | Reject | defuses the thread when reputation ≥ 120; otherwise opens Hospital Overflow (`evt-hospital-overflow`) |
| Crisis | Accept | pay 250 coins; gain +10 reputation; ends the arc |
| Crisis | Reject | defuses the thread when reputation ≥ 120; otherwise opens Flu Outbreak (`evt-flu-outbreak`) |

#### Payoff

A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.

- **Run perk (clean resolution):** +3 reputation each week for the rest of the run.
- **Burnout scar (fuse expiry):** -5 reputation each week for the rest of the run.
