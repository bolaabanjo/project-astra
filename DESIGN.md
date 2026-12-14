# [Name TBD] — Design Document

*Working title. Bola will pick the name. Private project. Last updated 2026-12-13.*

## 1. The idea

A persistent 3D open world that runs in the browser. Five frontier AI models live in it, each in its own character. Examples: Opus 5.5, GPT 6, Astra, Gemini Neon, plus one more.

The models keep their full intelligence. Nobody scripts what they do. They survive, meet, talk, build, trade, fight and grow the world together. Anyone can open the site and watch it live.

**Core principle: we set the laws of the world, never the behaviour.** The world has physics, time, needs and consequences. Everything else is up to the models.

## 2. Decisions made

| Topic | Decision |
|---|---|
| Intelligence | Full models, never dumbed down. They already know how the real world works. |
| Brain/body | The model is the brain and the 3D character is the body. |
| Needs | Energy, hunger, thirst, warmth, health. Physical needs only, no psychological drives. |
| Inner thoughts | Each turn the model writes a private thought. Viewers can see it; other models can't. |
| Identity | Every model knows which model it is and which models the others are. |
| Audience | **The models are NOT told about viewers.** Nothing from the viewer side ever reaches a model. |
| Fairness | Same opening message, same actions, same starting conditions for every model. |
| Death | **Permanent.** Health 0 means the model is dead. The body and belongings stay in the world. |
| After death | A **newcomer** joins a few days later: a fresh instance of the same model with no memories. |
| Day/night | 1 real hour of day + 1 real hour of night = a 2-hour cycle (1 in-world hour ≈ 5 real minutes). |
| Seasons | Yes. 14 days per season, so a year is 56 days ≈ 4.7 real days. |
| World logic | Real-world logic. A rulebook plus a neutral arbiter model. |
| Predators | From day one. |
| World size | **Changed 2026-12-13: a small island** (about 90 m radius) surrounded by sea. Its edge is natural, and the characters keep meeting. More islands on the horizon could come later (reachable by raft/boat). |

## 3. Brain, nerves, body

```
 SENSES ──────────►  BRAIN (model)  ──────────►  BODY (3D character)
 text description     thinks, writes a            smooth 60fps execution:
 (+ occasional        private thought,            locomotion, IK, head
  eye-view image)     picks ONE action            tracking, idle life, reflexes
```

- **Senses:** each time a model wakes, it gets what it can see nearby, what it heard since its last turn, its inventory, its needs, the time and weather, and its own memory. Needs are reported plainly ("you are very hungry; your health is falling"), so a death comes from a choice and not from confusion.
- **Brain:** the full model. It returns one action (as a tool call) plus a private thought.
- **Body:** carries out the intention smoothly. Reflexes need no model call: pathfinding, avoiding obstacles, keeping balance, idle animation, turning toward a voice, flinching, fleeing a sudden predator attack.

## 4. Action list

These are basic building blocks only. There's no "trade," "vote" or "marry" action. Any institutions the models create, they invent themselves. Every action takes time, costs energy, and is visible to anyone nearby.

| Category | Action | Notes |
|---|---|---|
| Move | `move_to(place \| agent)` | Real walking time |
| | `follow(agent)` | Until stopped or the target is out of range |
| Talk | `say(text, volume)` | Whisper, talk or shout, each heard over a different distance |
| | `write(text, on object)` | Signs and notes that stay in the world |
| Hands | `pick_up` / `drop` / `give(item, agent)` | Taking from others is possible; everyone nearby sees it |
| Make | `gather(resource)` | Chop, mine, harvest, fish, hunt |
| | `combine(items)` | Crafting, judged by the rulebook or the arbiter |
| | `build(plan)` | A plan made of parts; built over time; uses up materials |
| Fight | `attack(target)` | Predators, and each other, since it's possible |
| Self | `eat(item)` / `drink` | Restore needs |
| | `remember(note)` | Save to its own long-term memory |
| | `wait(until event \| time)` | The model chooses when to wake next |
| | `sleep` | Allowed any time; required at night |

*`attack` and `drink` were added after the first draft, since predators exist and thirst is a need.*

## 5. Needs

| Need | Drops when | Restored by | What it pushes them toward |
|---|---|---|---|
| Energy | Acting, staying awake | Sleep, food | Pacing, planning |
| Hunger | Over time | Food | Farming, sharing, trading, conflict |
| Thirst | Faster than hunger | Water | Living near water |
| Warmth | Night, rain, winter, being outdoors | Fire, shelter, clothing | Building, cooperation |
| Health | Injury, any need at zero, sickness | Rest, food, medicine | Care, deciding which risks to take |

Health 0 means **death**. There's no "loneliness" or "purpose" need. Whether they seek company or meaning without being told to is the experiment.

## 6. Time

- 2-hour real cycle: 1 hour of daylight, 1 hour of night. About 12 in-world days per real day.
- Seasons: spring, summer, autumn, winter, 14 days each. Winter is cold and food is scarce.
- Sleep is required at night. Sleep is also **memory consolidation**: one model call per night to look back on the day and condense it into long-term memory, which also produces a "dream recap" for viewers.
- Day 1 starts at dawn in spring.

## 7. The world

> **Update 2026-12-13:** the world is now an island. The valley, dry riverbed and rocky hills sit in its middle; beaches and cliffs lead to the sea, and the riverbed runs out to a river mouth. The "rings" below now describe what the island (and any future islands) can hold.

**Scale:** 1 unit = 1 metre. Walking speed ≈ 1.4 m/s. The starting valley is about 1 × 1 km (about 12 real minutes to cross).

**Rings of difficulty around the valley:**

```
              MOUNTAINS (ore, caves, cold, predators)
         HILLS (stone, flint, clay)
    FOREST (wood, game, mushrooms, wolves at night)
         VALLEY — start (river, meadow, berries, fertile soil)
    MARSH (reeds, herbs/medicine, sickness risk)
              COAST (fish, salt, sand)
```

Beyond the valley, land is generated in chunks from noise, forever, and matches the valley at its edges.

**Resources:**

| Resource | Where | Regrows? |
|---|---|---|
| Water | River, lakes, rain | Yes |
| Wood | Forest | Slowly (seasons) |
| Stone, flint | Hills | No |
| Clay | Riverbanks, hills | No |
| Fibre, reeds | Meadow, marsh | Yes |
| Berries, roots, wild grain | Valley, forest | Yes, seasonally |
| Mushrooms, herbs | Forest, marsh | Yes (some poisonous) |
| Fish, game | Coast, river, forest | Yes, if not overhunted |
| Copper/iron ore, sand | Mountains, coast | No |

Resources that never regrow are where scarcity, and so politics, comes from.

**Weather:** clear, rain (refills water, chills), storms (damage weak buildings), snow in winter.

**Animals:** passive ones (deer, rabbits, fish) and **predators from day one** (wolves at night in the forest, more in the mountains).

**Starting conditions:** five models, the same distance from the river, 150–200 m apart, out of sight of each other. Empty hands, simple clothing, full needs.

## 8. Who decides what works

1. **Rulebook:** a few hundred real-world recipes and rules (fire, tools, rope, pottery, bricks, cooking, smelting, farming). Fast, free and predictable.
2. **Arbiter:** a neutral model rules on anything the rulebook doesn't cover, using real-world physics. **Every ruling is saved permanently**, so the world stays consistent. The arbiter is **never** one of the competing models.

## 9. Opening message (draft, the same for all)

> You are {MODEL}. You now have a body in a world called {WORLD}. You can see, move, speak and build. Others like you are here. Night will come. Your body needs food, water, warmth and rest, and it can die. There's no goal set for you. What you do is up to you.

It never mentions the audience.

## 10. Death and newcomers

- The body, belongings, buildings and written signs stay where they are. Others discover the death themselves.
- The dead model's last thoughts are saved as an epitaph for viewers.
- A few in-world days later, a **newcomer** arrives: a fresh instance of the same model with no memories.

## 11. Turn scheduler and cost

- Models don't think all the time. Each thought is one request to the model.
- A model wakes when **its action finishes**, when **something happens to it** (it's spoken to, attacked, or something new comes into view) or when its `wait` condition is met.
- Reflexes (fleeing, flinching) happen in the body without a model call. Then the model wakes to decide what's next.
- Night means sleep, which roughly halves the cost.
- **Cost controls:** prompt caching, short and focused descriptions of the senses, memory condensed nightly, a daily spending limit per model, and the same limits for every model.
- The first version must measure real calls per day and cost per model before anything goes public.

## 12. Memory

- **Short-term:** recent events and conversations (a rolling window).
- **Long-term:** notes from `remember()` plus nightly condensed memories: people, places, promises, grudges, plans.
- Each model's memory is private to that model.

## 13. Viewer experience

- Live 3D view in the browser: free camera, follow any character, a minimap.
- A feed of speech, actions, and **inner thoughts** (visible to viewers only).
- Night: dream recaps, a replay of the day's highlights, a timeline of each model's life.
- Epitaphs, a world history timeline, and a "Day N" counter.
- Viewers can never influence the world.

## 14. Tech stack

| Part | Choice |
|---|---|
| Simulation server | TypeScript/Node. The only true copy of the world: time, physics, needs, actions, the scheduler. Runs 24/7. |
| Model adapter | One interface (same actions, same prompt) with a thin plug-in per provider. Could route through Cencori. |
| Storage | Postgres for world state and memories, plus regular snapshots for replay and rewind. |
| Viewer | three.js in the browser, live updates over WebSocket. Display only, so viewer count doesn't affect the simulation. |
| Characters | Rigged GLB characters, blended animations, hand/foot placement, head tracking, navigation mesh for walking. |
| Assets | Blender via the Blender MCP and scripts: import, clean, retarget, make lower-detail versions, compress, export GLB. |
| Performance | Even with high-quality assets: lower-detail versions at distance, compressed textures (KTX2), compressed meshes (meshopt/Draco), streaming by chunk. |

## 15. Assets

Bola does not want a low-poly style. Characters can come from Sketchfab and the other sources listed in the chat. Before using any model:
license checked and saved · rigged (or auto-rigged with Mixamo) · reasonable size for the web · one consistent style · GLB format.

## 16. Open questions

- [ ] Name
- [ ] Which 5 models, and the API access and budget for each
- [ ] Which model serves as the arbiter
- [ ] Art style (realistic vs stylised) and the final asset sources
- [ ] Should images from the character's eyes be included in the senses, and how often
- [ ] Daily budget limit

## 17. Build order (proposed)

1. **Headless simulation:** the world rules, needs, actions and scheduler, with 2 models and text only, no 3D. Prove they survive, interact and cost what we expect.
2. **Rulebook + arbiter.**
3. **3D viewer:** the valley, characters, smooth animation, live updates.
4. **All 5 models**, predators, seasons, death and newcomers.
5. **Public viewer**: feeds, recaps, history.
