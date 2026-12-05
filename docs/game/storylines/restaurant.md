# Restaurant Renaissance

> Storyline `storyline-restaurant`. Part of the [Main Street storylines](../storylines.md) reference.

![Restaurant Renaissance storyline](../assets/storyline-graph-restaurant.svg)

## Events

| Event | Description | Trigger / tier / cost | Game-state impact | Choice routing |
|-------|-------------|-----------------------|-------------------|----------------|
| Farm-to-Table Feature (`evt-farm-table`) | Farm-to-table features earn 400 coins and 65 reputation. | Incident · tier 5 · cost 0 | +400 coins; +65 reputation | Accept: effect applies → chain ends · Reject: effect applies → Food Scandal |
| Food Scandal (`evt-food-scandal`) | Lose 400 coins and 150 reputation from a food-safety scandal. | Incident · tier 5 · cost 0 | −400 coins; −150 reputation | Accept: effect applies → chain ends · Reject: effect applies → Popular Menu Item |
| Popular Menu Item (`evt-popular-menu`) | A popular menu item earns 300 coins. | Incident · tier 4 · cost 0 | +300 coins | Accept: effect applies → chain ends · Reject: effect applies → Farm-to-Table Feature |
