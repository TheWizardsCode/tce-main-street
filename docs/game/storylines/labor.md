# Labour Unrest

> Storyline `storyline-labor`. Part of the [Main Street storylines](../storylines.md) reference.

![Labour Unrest storyline](../assets/storyline-graph-labor.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Citywide Walkout (`evt-citywalkout`) | Lose 700 coins and 150 reputation as the citywide walkout empties the street. | Incident · tier 4 · cost 0 | −700 coins; −150 reputation | Accept (pay 350 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Service Workers Strike |
| General Strike (`evt-general-strike`) | Lose 500 coins and 100 reputation from the general strike. | Incident · tier 12 · cost 0 | −500 coins; −100 reputation | Accept (pay 180 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Citywide Walkout |
| Service Workers Strike (`evt-strike-service`) | Service staff strike: -200 coins per Service business. | Incident · tier 7 · cost 0 | −200 coins; target: Service businesses | Accept: effect applies → chain ends · Reject: effect applies → General Strike |

### Storyline thread

Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.

#### Stages

The fuse lasts 3 weeks by default; the stage is `warning` until the final fuse week and `crisis` from then on.

| Stage | Beat card | Game-state impact |
|-------|-----------|-------------------|
| Opening (draw-determined) | Service Workers Strike (`evt-strike-service`) | −200 coins; target: Service businesses |
| Warning (before the final fuse week) | General Strike (`evt-general-strike`) | −500 coins; −100 reputation |
| Crisis (final fuse week) | Citywide Walkout (`evt-citywalkout`) | −700 coins; −150 reputation |

#### Interventions

A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).

| Beat | Option | Outcome |
|------|--------|---------|
| Warning | Accept | pay 180 coins; gain +10 reputation; ends the arc |
| Warning | Reject | defuses the thread when reputation ≥ 120; otherwise opens Citywide Walkout (`evt-citywalkout`) |
| Crisis | Accept | pay 350 coins; gain +10 reputation; ends the arc |
| Crisis | Reject | defuses the thread when reputation ≥ 120; otherwise opens Service Workers Strike (`evt-strike-service`) |

#### Payoff

A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.

- **Run perk (clean resolution):** +3 reputation each week for the rest of the run.
- **Burnout scar (fuse expiry):** -5 reputation each week for the rest of the run.
