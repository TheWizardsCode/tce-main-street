# Restaurant Renaissance

> Storyline `storyline-restaurant`. Part of the [Main Street storylines](../storylines.md) reference.

![Restaurant Renaissance storyline](../assets/storyline-graph-restaurant.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Farm-to-Table Feature (`evt-farm-table`) | Farm-to-table features earn 400 coins and 65 reputation. | Incident · tier 5 · cost 0 | +400 coins; +65 reputation | Accept (pay 120 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Food Scandal |
| Food Scandal (`evt-food-scandal`) | Lose 400 coins and 150 reputation from a food-safety scandal. | Incident · tier 5 · cost 0 | −400 coins; −150 reputation | Accept (pay 200 coins · gain +10 reputation): effect applies → chain ends · Reject (when reputation ≥ 120 → chain ends): effect applies → Popular Menu Item |
| Popular Menu Item (`evt-popular-menu`) | A popular menu item earns 300 coins. | Incident · tier 4 · cost 0 | +300 coins | Accept: effect applies → chain ends · Reject: effect applies → Farm-to-Table Feature |

### Storyline thread

Generated from `src/card-data.csv` and the declarative payoff profile — regenerate with `npm run storylines:graph:svg`.

#### Stages

The fuse lasts 3 weeks by default; the stage is `warning` until the final fuse week and `crisis` from then on.

| Stage | Beat card | Game-state impact |
|-------|-----------|-------------------|
| Opening (draw-determined) | Popular Menu Item (`evt-popular-menu`) | +300 coins |
| Warning (before the final fuse week) | Farm-to-Table Feature (`evt-farm-table`) | +400 coins; +65 reputation |
| Crisis (final fuse week) | Food Scandal (`evt-food-scandal`) | −400 coins; −150 reputation |

#### Interventions

A live thread can be steered during MarketPhase with the `intervene-thread` action: one action plus the chosen option's declared `cost` buys the current beat option early. Affordable options are presented; the branch is arithmetic over live `coins`/`reputation` (no draw).

| Beat | Option | Outcome |
|------|--------|---------|
| Warning | Accept | pay 120 coins; gain +10 reputation; ends the arc |
| Warning | Reject | defuses the thread when reputation ≥ 120; otherwise opens Food Scandal (`evt-food-scandal`) |
| Crisis | Accept | pay 200 coins; gain +10 reputation; ends the arc |
| Crisis | Reject | defuses the thread when reputation ≥ 120; otherwise opens Popular Menu Item (`evt-popular-menu`) |

#### Payoff

A clean resolution grants one run perk; a fuse expiry applies one burnout scar. Both are declarative shapes (never a new loss path or score term) and are effective from the turn after they are granted.

- **Run perk (clean resolution):** +10% street income for the rest of the run.
- **Burnout scar (fuse expiry):** -10% street income for the rest of the run.
