# Main Street: Content Design and Progression

---

## 1. Card Pool / Content Inventory

The **Main Street** game uses three distinct card families. Below is the current inventory of cards used in the prototype. The list is intentionally small for rapid iteration; additional cards can be added as the design evolves.

### 1.1 Business Cards
| Name | Cost (coins) | Base Income (coins/turn) | Synergy Types | Upgrade Path | Description |
|------|--------------|--------------------------|----------------|--------------|-------------|
| Bakery | 300 | 230 | Food | Bakery → Patisserie | Provides warm pastries. Gains 50% of base income per adjacent Food business. |
| Diner | 300 | 230 | Food | Diner → Bistro | Serves quick meals. Gains 50% of base income per adjacent Food business. |
| Bookshop | 300 | 230 | Culture | Bookshop → Reader's Café | Sells books. Gains 50% of base income per adjacent Culture business. |
| Park | 2 | 1 | Entertainment | Park → Garden | Offers leisure. Gains 50% of base income per adjacent Entertainment business or community space. *(Culture→Entertainment retag, CG-0MT3IPFSF005KEFB; Park itself now lives in §1.2b as a community space.)* |
| Hardware Store | 300 | 230 | Service | Hardware Store → Home Improvement | Supplies tools. Gains 50% of base income per adjacent Service business. *(Commerce→Service retag, CG-0MT3IPFSF005KEFB — tool supply is a Service, gives T2 a second type.)* |
| Juice Bar | 500 | 350 | Food, Health | — | Fresh juices and smoothies. Bridges Food and Health synergies. *(Group A: first Health bridge.)* |
| Yoga Studio | 800 | 580 | Culture, Health | — | Calm practice space for mind and body. Bridges Culture and Health synergies. *(Group A.)* |
| Physiotherapist | 1000 | 700 | Health, Service | — | Recovery and rehabilitation care. Bridges Health and Service synergies; +60 rep/turn. *(Group A.)* |
| Tailor | 500 | 375 | Service | — | Custom tailoring and repairs. Gains 50% of base income per adjacent Service business. *(Group A.)* |
| Gym | 800 | 580 | Health | — | Fitness training for the whole street. Gains 50% of base income per adjacent Health business. *(Group A.)* |
| Dentist | 1200 | 870 | Health | — | Smiles for the whole street. Gains 50% of base income per adjacent Health business. *(Group A.)* |
| Toy Store | 500 | 375 | Commerce | — | Toys and games for young shoppers. Gains 50% of base income per adjacent Commerce business. *(Group A.)* |
| Music Store | 800 | 580 | Entertainment | — | Records and instruments for every taste. Gains 50% of base income per adjacent Entertainment business. *(Group A.)* |
| Delicatessen | 500 | 375 | Food | — | Fine meats and cheeses. Gains 50% of base income per adjacent Food business. *(Group A.)* |
| Craft Shop | 500 | 375 | Culture | — | Handmade goods by local makers. Gains 50% of base income per adjacent Culture business. *(Group A.)* |
| Charity Shop | 300 | 150 | Culture | — | Sells donated goods. Provides +60 reputation per turn. Gains 50% of base income per adjacent Culture business. *(Producer-added, MS-0MUAYBAHW007RMSL; tier 2, standalone, ongoing −75/turn.)* |
| Grand Hotel | 1600 | 1210 | Service | — | Premier lodging on Main Street. Gains 50% of base income per adjacent Service business; +120 rep/turn. *(Group A T5 flagship.)* |
| Teahouse | 700 | 495 | Food, Culture | — | Loose-leaf teas and quiet corners. Bridges Food and Culture synergies. *(Group A.)* |

### 1.2 Event Cards

Event cards are split into two trigger types:

- **Investment** events are purchased from the Investments market row, held by the player, and played (or auto-resolved) during the turn. They are generally positive.
- **Incident** events populate a hidden face-down incident deck and resolve automatically (top card revealed) during the end-of-turn Incident Phase. They are generally negative or disruptive.

| Name | Trigger | Effect |
|------|---------|--------|
| Local Festival | Investment | +200 coins to all Culture businesses and +100 reputation. |
| Health Carnival | Investment | +200 coins to all Health businesses and +100 reputation. |
| Food Tasting Tour | Investment | +200 coins to all Food businesses and +100 reputation. |
| Art Sale | Investment | +200 coins to all Culture businesses and +100 reputation. |
| Shopping Spree | Investment | +250 coins to all Commerce businesses. |
| Summer Fest | Investment | +200 coins to all Entertainment businesses and +100 reputation. |
| Service Week | Investment | +200 coins to all Service businesses and +100 reputation. |
| Tourist Season | Investment (duration) | All businesses generate 115% income for 3 turns. |
| Community Renovation | Investment (duration) | All reputation income boosted to 120% for 4 turns. |
| Graffiti | Incident | -100 coin to all businesses and -100 reputation. |
| Graffiti Art | Incident | +100 reputation. |
| Water Main Break | Incident | -200 coins per Service business. |
| Parking Enforcement | Incident | -100 coin per Commerce business. |
| Labor Shortage | Incident (duration) | All businesses generate 90% income for 3 turns. |
| Movie Premiere | Incident | +100 coin per Entertainment business and +100 reputation. |
| Free Health Screening | Incident | +100 reputation. |
| Farmers Market Day | Incident | +100 coin per Food business and +100 reputation. |
| Children's Story Hour | Incident | +100 reputation from a beloved story hour. |
| Street Cleaning | Incident | No effect. |
| Neighborhood Watch | Incident | -100 coin but +100 reputation. |
| Tax Audit | Incident | Lose 45% of your banked coins. |
| Rainy Day | Incident | -100 coin to all Food businesses this turn. |
| Community Award | Incident | Gain 200 reputation from community recognition. |
| Health Inspection | Incident | -200 coins per Food business and -100 reputation. |

**Deck composition:** 5 event templates × 3 copies = 15 cards total (3 Investment, 12 Incident). At game start, the Investments market row draws 1 Investment event and the incident deck is built from the Incident-trigger events, constraint-ordered so repeat-spacing/streak limits hold across the draw sequence (CG-0MSTOATDP000JNHH).

### 1.2a Storyline Choice Cards

Some incidents are **storyline choice cards**: they pause resolution and present an ordered option list, then queue the chosen option's successor card. They are grouped into named storylines by the `storylineId`/`storylineTitle` CSV columns. The full model, lifecycle, tooling and authoring walkthrough live in **[docs/game/storylines.md](./storylines.md)**.

Choice cards author an **arbitrary option list** through a single `options`
CSV column. The encoding is `label|cardA,cardB;label2|cardC`, where
`;` separates options, `|` separates a label from its candidate successor ids
and `,` separates candidates. A blank cell means the card is not a choice; an
empty candidate list (`label|`) is a terminal option that ends the chain. CSV
options always apply the incident's effect, and choice-ness is derived from a
non-empty option list (the manifest's `isChoice` flag). See
[the `options` column reference](./storylines.md#the-options-csv-column-arbitrary-multi-outcome-encoding)
for the full grammar and worked example.

The shipped storylines are:

| Storyline | Choice cards | Escalation |
|-----------|--------------|------------|
| Tax Troubles (`storyline-tax`) | Tax Audit, Error in Tax Return, Inquiry Commission | intentional cycle |
| Public Health Crisis (`storyline-health`) | Flu Outbreak | Pandemic |
| Economic Downturn (`storyline-economy`) | Economic Recession | Depression |
| Labour Unrest (`storyline-labor`) | Service Workers Strike | General Strike |
| Restaurant Renaissance (`storyline-restaurant`) | Popular Menu Item | Farm-to-Table Feature |

Authoring and validation: `npm run storylines:author` (safe add/link), `npm run validate:storylines` (static validator), `npm run storylines:graph` (graph/manifest export), `npm run storylines:graph:svg` (render the graph to a portable SVG).

**Threads are how arcs reach the street.** Setup draws a seeded pool of arcs
(`STORYLINE_POOL_SIZE` = 3) and composes the incident deck from their opening
cards. Drawing an opening card opens a **thread** with a 3‑week fuse; the stage
moves from `warning` to `crisis`, an expired fuse fires the arc's escalated beat
as that week's incident, and a live thread can be defused early with a priced
MarketPhase intervention. A clean resolution leaves a run‑long **perk** and a
burnout leaves a run‑long **scar**. The full thread model — supply, fuse, beats,
interventions, payoff, determinism and save format — is in
[storylines.md §3](./storylines.md#3-resolution-lifecycle).

### 1.2b Community Space Cards

Community-space cards are placed on the street grid like businesses but generate **reputation per turn** instead of income (some carry a small ongoing coin cost). They appear in the Development market row alongside businesses. *(Group B, CG-0MSQJ210I00491ZZ, grew this family from 2 to 8 cards.)*

| Name | Cost (coins) | Ongoing/turn | Synergy | Tier | Rep/turn | Description |
|------|--------------|--------------|---------|------|----------|-------------|
| Park | 150 | 40 | Entertainment | 1 | 20 | Offers leisure space. Provides +20 reputation per turn. Costs 40 coins per turn to run. Full Entertainment synergy participation. *(Culture→Entertainment retag, CG-0MT3IPFSF005KEFB; 40/turn running cost per CG-0MU9NW9EP003B1AK; re-priced 300→150 by MS-0MUR9IN7L0004TO5; +20 rep/turn added by MS-0MVRDGNFU001DDQW with pricing unchanged.)* |
| Playground | 300 | 20 | Entertainment | 3 | 20 | A safe place for kids to play. Costs 20 coins per turn to run. *(Group B; 20/turn running cost per MS-0MUMC6IVF0098WRL.)* |
| Community Garden | 350 | 10 | Entertainment | 4 | 40 | A shared community garden that hosts seasonal flower festivals. Costs 10 coins per turn to run. *(Group B; Food→Entertainment retag, CG-0MUNAQL870015WKF.)* |
| Town Fountain | 350 | 25 | Culture | 5 | 40 | A gathering spot around the fountain. Costs 25 coins per turn to run. *(Group B; 25/turn running cost per MS-0MUMC6IVF0098WRL.)* |
| Health Kiosk | 450 | 15 | Health | 8 | 60 | A walk-up health advice kiosk. Costs 15 coins per turn to run. *(Group B.)* |
| Community Shelter | 400 | 30 | Service | 3 | 60 | A warm shelter for those in need. Costs 30 coins per turn to run. *(Group B; retiered T6→T3 (CG-0MT5VZJLS000B8KI) as the neighbourhood amenity anchoring T3's Service leg; 30/turn running cost per MS-0MUMC6IVF0098WRL.)* |
| Library | 400 | 25 | Culture | 1 | 40 | Quiet community space for reading and learning. Costs 25 coins per turn to run. |
| Public Art | 600 | 25 | Culture, Entertainment | 12 | 80 | A vibrant public sculpture. Costs 25 coins per turn to run. Bridges Culture and Entertainment community spaces. *(Group B.)* |

> Costs above reflect the MS-0MUR9IN7L0004TO5 community-space repricing; reputation values reflect the ×4 retune (MS-0MUR9IMN60093HIE), except the Park which gained +20 rep/turn in MS-0MVRDGNFU001DDQW. Playground, Town Fountain and Community Shelter gained their running costs in MS-0MUMC6IVF0098WRL so every shipped community space now carries a non-zero `ongoingCost`.

> 12-tier expansion (CG-0MT3C744B009DS84): community-space cards are spread across 6 of the 12 tiers (8 cards cannot cover every tier; the Community Shelter retiered T6→T3, CG-0MT5VZJLS000B8KI); Park and Library are Tier-1 because the tutorial requires them in the tier-1 card pool.

> **Per-tier synergy balance (CG-0MT3IPFSF005KEFB):** across business + community-space cards, every tier spans ≥ 2 distinct synergy types, and no type's assignment count within a tier exceeds 2× any other type's count (bridge cards count once per type they carry). The three sparse tiers were stretched without new cards: T1 Park Culture→Entertainment, T2 Hardware Store Commerce→Service, T3 Arcade stays Entertainment with the Community Shelter retiered 6→3 (CG-0MT5VZJLS000B8KI) → Entertainment 2 / Service 1. The producer-added Charity Shop later adds T2 Culture (MS-0MUAYBAHW007RMSL) → Commerce 2 / Service 1 / Culture 1. See `card-catalog.md` "Synergy Type Coverage" and `tests/main-street/tier-synergy-balance.test.ts`.

### 1.3 Upgrade Cards
| Name | Target Business | Cost (coins) | Income Bonus | Synergy Range Bonus | Description |
|------|----------------|--------------|--------------|----------------------|-------------|
| Upgrade to Patisserie | Bakery | 300 | +100 | +1 | Turns a Bakery into a Patisserie, increasing income and allowing synergy with businesses two slots away. |
| Upgrade to Bistro | Diner | 300 | +100 | +1 | Turns a Diner into a Bistro with higher foot‑traffic. |
| Upgrade to Reader's Café | Bookshop | 300 | +100 | 0 | Transforms the Bookshop into a Reader's Café, blending books with café culture for +10 reputation per turn. |
| Upgrade to Smoothie Bar | Juice Bar | 400 | +100 | 0 | Turns a Juice Bar into a Smoothie Bar. *(Group E.)* |
| Upgrade to Wellness Retreat | Yoga Studio | 500 | +150 | +1 | Expands the Yoga Studio into a Wellness Retreat. *(Group E.)* |
| Upgrade to Fitness Center | Gym | 500 | +150 | +1 | Expands the Gym into a Fitness Center. *(Group E.)* |
| Upgrade to Dental Clinic | Dentist | 700 | +200 | +1 | Expands the Dentist into a Dental Clinic. *(Group E.)* |
| Upgrade to Bespoke Tailor | Tailor | 400 | +100 | 0 | Elevates the Tailor into a Bespoke Tailor. *(Group E.)* |
| Upgrade to Toy Warehouse | Toy Store | 400 | +100 | +1 | Scales the Toy Store into a Toy Warehouse. *(Group E.)* |
| Upgrade to Tea Lounge | Teahouse | 400 | +100 | 0 | Tea Lounge variant with +10 rep/turn. *(Group E.)* |
| Upgrade to Gourmet Deli | Delicatessen | 400 | +150 | 0 | Elevates the Delicatessen into a Gourmet Deli. *(Group E.)* |
| Upgrade to Adventure Park | Playground | 300 | 0 | 0 | Community-space upgrade; +5 rep/turn. *(Group E.)* |
| Upgrade to Orchard | Community Garden | 300 | 0 | 0 | Community-space upgrade; +5 rep/turn. *(Group E.)* |
| Upgrade to Grand Fountain | Town Fountain | 300 | 0 | 0 | Community-space upgrade; +5 rep/turn. *(Group E.)* |
| Upgrade to Health Center | Health Kiosk | 400 | 0 | 0 | Community-space upgrade; +5 rep/turn. *(Group E.)* |

---

### 1.4 Staff Cards

Staff are a hireable card family split into **two types**, defined once in [the-build-gdd.md](./the-build-gdd.md) (Appendix D.4): **business staff** are employed at a single business and their effects are scoped to that business and, where the card says so, its 8-way neighbours; **management-company staff** are employed by the player (the management company) and their effects are scoped to the hand, the action budget, the market and incident insight. A member's type is its **card type** (decided at design time, GDD D.4.2); a member carrying an `employedAtSlot` is *employed* business staff, a business-type member with none is *unassigned business staff* — never management-company staff — and only management-company staff expand hand capacity (MS-0MWE64C6B002V3SO). The table below is the **core management-company ladder** plus the Investor (business staff); the full roster of all 26 staff templates, with the shipped cost, salary, tier and type of every card, is in [card-catalog.md](./card-catalog.md) § *Staff Cards*. *(Group F, CG-0MSQJ7VL9009JHF4, grew this family from 3 to 7 cards.)*

| Name | Staff type | Cost | Ongoing/turn | Slots+ | Tier | Ability | Description |
|------|------------|------|--------------|--------|------|---------|-------------|
| Apprentice | Management-company | 200 | 50 | +1 | 1 | — | A budget hire who frees up a hand slot. *(Group F.)* |
| Assistant | Management-company | 300 | 100 | +1 | 2 | — | Hire an assistant to help manage your hand. |
| Manager | Management-company | 700 | 250 | +1 | 3 | +1 action/turn | A skilled manager keeps things organised. Adds +1 hand slot and an extra action per week. |
| Socialite | Management-company | 800 | 150 | +1 | 4 | +10 rep/turn | A charming socialite adds hand capacity and reputation. *(Group F.)* |
| Accountant | Management-company | 800 | 150 | +1 | 6 | refresh −100; tax 25% | Makes market refreshes cost 100 less and reduces Tax Audit losses to 25%. *(Group F; CG-0MTQ7W0ZX0059R3J; ×100 rescale CG-0MTKMGL66004I0PC.)* |
| Lookout | Management-company | 1000 | 200 | +1 | 7 | peek once/turn | Peek at the top incident-deck card once per turn. *(CG-0MSXOW6GN008ZSMN.)* |
| Director | Management-company | 1400 | 400 | +3 | 9 | +1 action/turn | An experienced director oversees your operations and grants an extra action per week. |
| Executive | Management-company | 2000 | 500 | +1 | 10 | +1 action/turn | An experienced executive adds +1 hand slot and grants an extra action per week, traded against hand capacity. *(Group F; MS-0MUYAEXBN008YC0J.)* |
| General Manager | Management-company | 2000 | 500 | +4 | 12 | +1 action/turn | Grants an extra action per week while employed. *(CG-0MSTOF1N5005PK2R.)* |
| Investor | Business | 1000 | 125 | — | 5 | Free re-roll/turn (75% relevance) | A savvy investor works the market. While employed at a business, grants one coin-free, action-free market re-roll per turn, biased 75% toward that business's synergy types; it advances the paid re-roll escalation counter. Generalist — serves every synergy type. *(MS-0MTISBYLS009936W.)* |

> 12-tier expansion (CG-0MT3C744B009DS84): the core staff card ladder is spread across 9 of the 12 tiers (the ladder alone cannot cover every tier); the tier tracks the cost ladder 200→2000. The remaining 16 staff cards — the specialization applicants and the business specialists, all **business staff** — are listed in [card-catalog.md](./card-catalog.md). The shipped values above are what the engine does today; the two-type target re-values the Assistant (+2 hand slots) and the Executive (+2 actions/turn, no hand slot) and re-scopes some business-staff effects, as recorded in the GDD Appendix D.4 deltas.

## 2. Recipes / Blueprints

Main Street does **not** feature crafting or combination mechanics. The game revolves around purchasing, placing, and upgrading business cards. Therefore, the **Recipes / Blueprints** section is **N/A** for this title.

---

## 3. Resource Economy

The core economic loop consists of two primary resources:

1. **Coins** – the spendable currency used to purchase Business, Event, and Upgrade cards from the market.
2. **Reputation** – a plain score count increased by completing challenges or by positive events. Reputation counts 1:1 at final‑score calculation (`finalScore = coins + reputation + challengeBonuses`).

**Flow of Resources**:
- At the start of each **WeekStart**, the player may spend coins to acquire cards.
- During the **Income Phase**, each placed Business generates `effectiveBase + synergyBonus` coins. Synergy is computed as a percentage of base income per matching adjacent Business sharing a Synergy Type: `synergyBonus = effectiveBase * synergyCoinBonus * bonusPerNeighbor * matchingNeighborCount`, where `synergyCoinBonus` defaults to 0.5 (50%) and `bonusPerNeighbor` is the difficulty preset multiplier (0.5 Easy / 0.35 Medium / 0.25 Hard, re-tuned by CG-0MSP26Q5N002EH8P).
- **Event Cards** may grant or remove coins/reputation immediately.
- **Upgrade Cards** increase future income and may extend synergy range.
- At the end of each turn, the player's **coin balance** and **reputation** are persisted in the **ResourceBank**.

---

## 4. Difficulty and Balance

The balancing methodology and targets for Main Street have been consolidated into a dedicated document. See [balancing-methodology.md](../dev/balancing-methodology.md) for the full methodology.

> **Migrated content**: Section 4 (Difficulty and Balance), 4.1 (Provisional Numeric Balance Targets), and 4.2 (Tuning Levers) have been moved to `balancing-methodology.md`. This section now serves as a cross-reference.

---

## 5. Scoring System

The final score is calculated at the end of the **week end** using the formula:

```
finalScore = resourceBank.coins + resourceBank.reputation + challengeBonus
```

- **Coins** contribute directly.
- **Reputation** counts 1:1 toward the final score.
- **Challenge Bonus** adds `10` points per completed challenge (e.g., *Foodie Row*, *Cultural District*).

Victory conditions (see Core Rules) require `finalScore >= winThreshold` (100 Easy / 120 Medium / 150 Hard) **or** all primary challenges completed.

---

## 6. Progression / Unlockables

Main Street features both **in‑run progression** and **meta‑progression** across runs.

### 6.1 In‑run Progression
- **Business Upgrades**: Spend coins to transform a Business (e.g., Bakery → Patisserie) increasing income and synergy range.
- **Challenges**: Dynamic objectives such as “Build a Foodie Row” provide immediate bonus points when satisfied.

### 6.2 Meta‑progression (Run‑to‑Run)
- After each run, players unlock new Business types from a larger pool, expanding the strategic palette for subsequent runs.
- Reputation carries over as a **persistent unlock tier**; reaching certain reputation milestones unlocks special Upgrade cards.
- A **Roguelike run structure** (one street per run) encourages repeated play to discover new combinations and improve the final score.

---

## 7. Replayability Hooks

To encourage multiple play‑throughs, Main Street incorporates:

- **Themed Street Challenges** (e.g., *Foodie Row*, *Cultural District*) that vary each run.
- **Event Cards with Meaningful Choices** (e.g., choose between a Festival that boosts Culture or a Market Fair that boosts Food).
- **Randomized Market** each turn, ensuring different acquisition opportunities.
- **Meta‑progression Unlocks** that gradually increase the card pool and upgrade options.

These hooks create emergent strategies while keeping the core loop short and satisfying.

---

*Document status*: AWAITING PRODUCER REVIEW.

*Prepared by*: `opencode` – implementation of work item **CG-0MM4RCE861AQ7PGW**.
