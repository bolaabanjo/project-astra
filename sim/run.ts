// Headless simulation, step 1 of the build order: world rules + needs + actions + scheduler,
// real models as brains, text only.
//
//   node sim/run.ts --models claude-opus-5-5 --hours 12 --budget 3
//
// Writes sim/runs/<stamp>/events.jsonl (everything, including private thoughts),
// transcript.md (readable) and summary.json (calls, tokens, cost).
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IslandMap, loadFeatures, rng, dist, dirTo, dirVector, clock, nextWeather, newAgent, tickNeeds, describeNeeds,
  GATHER, RECIPES, FOOD, type Agent, type Feature, type Weather,
} from "./world.ts";
import { ask, parseReply, openingMessage, INTERFACE, DISPLAY } from "./brain.ts";

// ---------- options ----------
const argv = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const MODELS = opt("models", "claude-opus-5-5").split(",");
const HOURS = Number(opt("hours", "12"));          // in-world hours to simulate
const BUDGET = Number(opt("budget", "3"));         // stop when estimated spend passes this (USD)
const SEED = Number(opt("seed", "7"));
const TICK = 5;                                     // in-world minutes per step

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "../assets/web/valley");
const OUT = join(HERE, "runs", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
mkdirSync(OUT, { recursive: true });
const log = (o: any) => appendFileSync(join(OUT, "events.jsonl"), JSON.stringify(o) + "\n");
const md = (s: string) => { appendFileSync(join(OUT, "transcript.md"), s + "\n"); console.log(s); };

// ---------- world ----------
const map = new IslandMap(join(WEB, "island_map.json"));
const feats: Feature[] = loadFeatures(join(WEB, "instances.json"), map, SEED);
const R = rng(SEED * 31 + 1);
let weather: Weather = { sky: "clear", until: 240 };
let t = 0;
const BIG = new Set(["tree", "quiver tree", "boulder", "fallen dead trunk"]);

const starts = (() => {
  if (MODELS.length === 1) return [{ x: 0, z: 12 }];
  const g = map.cells("grass").concat(map.cells("rocky")); const out: { x: number; z: number }[] = [];
  while (out.length < MODELS.length) { // far apart, same distance band from the centre
    const c = g[Math.floor(R() * g.length)];
    if (out.every(o => dist(o, c) > 45) && Math.hypot(c.x, c.z) > 20) out.push(c);
  }
  return out;
})();
const agents: Agent[] = MODELS.map((m, i) => newAgent("a" + (i + 1), m, DISPLAY[m] || m, starts[i].x, starts[i].z));
const SYSTEM: Record<string, string> = {};
for (const a of agents) SYSTEM[a.id] = openingMessage(a.name, agents.filter(o => o !== a).map(o => o.name)) + "\n\n" + INTERFACE;

const stats = { calls: 0, prompt: 0, completion: 0, cached: 0, usd: 0, bad: 0, perAgent: {} as Record<string, any>, arbiter: [] as any[] };

// ---------- helpers ----------
const now = () => clock(t);
const stamp = () => { const c = now(); return `Day ${c.day} ${c.str}`; };
const near = (a: { x: number; z: number }, kinds: string[] | null, r: number, f?: (x: Feature) => boolean) =>
  feats.filter(x => (!kinds || kinds.includes(x.kind)) && dist(a, x) <= r && (!f || f(x))).sort((p, q) => dist(a, p) - dist(a, q));
const findFeature = (id: string) => feats.find(f => f.id.toLowerCase() === String(id).toLowerCase().trim());
const findAgent = (name: string) => { const s = String(name).toLowerCase(); return agents.find(a => a.name.toLowerCase() === s) || agents.find(a => a.name.toLowerCase().includes(s) || s.includes(a.name.toLowerCase())); };
const walkMin = (d: number) => Math.max(1, Math.round(d / 1.4 / 60));
const has = (a: Agent, item: string, n = 1) => (a.inv[item] || 0) >= n;
const take = (a: Agent, item: string, n: number) => { a.inv[item] -= n; if (a.inv[item] <= 0) delete a.inv[item]; };
const give = (a: Agent, item: string, n: number) => { a.inv[item] = (a.inv[item] || 0) + n; };
const invStr = (inv: Record<string, number>) => Object.entries(inv).map(([k, v]) => `${k} x${v}`).join(", ") || "nothing";
const fireNear = (p: { x: number; z: number }, r = 4) => feats.some(f => f.kind === "fire" && (f.burnsUntil || 0) > t && dist(p, f) <= r);
const shelterNear = (p: { x: number; z: number }) => feats.some(f => f.kind === "shelter" && dist(p, f) <= 2.5);
const sightRange = (p: { x: number; z: number }) => now().light ? (weather.sky === "rain" ? 30 : 50) : fireNear(p, 10) ? 14 : 8;

function hear(from: Agent, text: string, volume: string) {
  const range = volume === "whisper" ? 3 : volume === "shout" ? 80 : 20;
  for (const o of agents) {
    if (o === from || !o.alive) continue;
    const d = dist(from, o);
    if (d <= range) {
      o.events.push(`[${stamp()}] ${from.name} (${Math.round(d)} m ${dirTo(o, from)}) ${volume === "talk" ? "says" : volume + "s"}: "${text}"`);
      const wakes = o.sleeping ? (volume === "shout" || d < 5) : o.pending?.kind === "wait";
      if (wakes) wake(o, `${from.name}'s voice`);
    } else if (volume === "shout" && d <= range * 2) {
      o.events.push(`[${stamp()}] Someone shouts in the distance to the ${dirTo(o, from)}; you can't make out the words.`);
    }
  }
}
function witness(actor: Agent, what: string) {
  for (const o of agents) if (o !== actor && o.alive && dist(o, actor) <= sightRange(o))
    o.events.push(`[${stamp()}] ${actor.name} (${Math.round(dist(o, actor))} m ${dirTo(o, actor)}) ${what}`);
}
function wake(a: Agent, by: string) {
  if (!a.pending) return;
  const was = a.sleeping ? "sleep" : "waiting";
  a.pending = undefined; a.sleeping = false; a.busyUntil = t; a.doing = "standing";
  a.lastResult = `You were roused from ${was} by ${by}.`;
}

// ---------- senses ----------
function senses(a: Agent): string {
  const c = now();
  const lines: string[] = [];
  const sky = weather.sky === "rain" ? "It is raining." : weather.sky === "cloudy" ? "Overcast." : c.light ? "Clear sky." : "Clear, starry sky.";
  lines.push(`Day ${c.day}, ${c.season}. ${c.part[0].toUpperCase() + c.part.slice(1)} (${c.str}). ${sky}`);
  lines.push(`\nYour body: ${describeNeeds(a.needs, !!a.sickUntil && t < a.sickUntil)}`);
  lines.push(`You are carrying: ${invStr(a.inv)}.`);

  const zone = map.zone(a.x, a.z), h = map.height(a.x, a.z);
  const ground: Record<string, string> = {
    grass: "You stand in knee-high grass dotted with orange and yellow wildflowers.",
    rocky: "You are on dry, stony high ground with sparse tufts of grass.",
    beach: "You are on a sandy beach.", riverbed: "You are in a dry riverbed of sand and gravel.", sea: "You are standing in shallow sea water.",
  };
  lines.push(`\nWhere you are: ${ground[zone]}${h > 4 ? " From up here you can see a long way." : ""}`);
  // the sea, in each direction, as far as the eye reaches from here
  const reach = c.light ? (h > 3 ? 160 : 70) : 25;
  const sea: string[] = [];
  for (const d of ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]) {
    const v = dirVector(d)!;
    for (let s = 2; s <= reach; s += 2) if (!map.isLand(a.x + v.x * s, a.z + v.z * s)) { sea.push(`${d} (${s} m)`); break; }
  }
  if (sea.length) lines.push(`The sea is visible to the: ${sea.join(", ")}.`);
  if (c.light && zone !== "riverbed") {
    const rb = map.cells("riverbed").sort((p, q) => dist(a, p) - dist(a, q))[0];
    if (rb && dist(a, rb) < reach) lines.push(`A dry riverbed runs across the land ${Math.round(dist(a, rb))} m to the ${dirTo(a, rb)}.`);
  }

  const range = sightRange(a);
  const seen: string[] = [];
  const show = (f: Feature) => {
    const d = Math.round(dist(a, f)), dir = d < 1 ? "here" : `${d} m ${dirTo(a, f)}`;
    let desc = f.kind;
    if (f.kind === "num-num bush") desc += (f.stock!.berries > 10 ? " (a shrub heavy with small red berries)" : f.stock!.berries > 0 ? " (a few red berries left)" : " (picked bare)");
    if (f.kind === "mussel bed") desc += " (dark mussels clustered on rocks at the waterline)";
    if (f.kind === "spring") desc += ` (${f.text})`;
    if (f.kind === "fire") desc += (f.burnsUntil! > t ? " (burning)" : " (cold ashes)");
    if (f.kind === "shelter" || f.kind === "structure" || f.kind === "windbreak") desc += ` (${f.text}${f.builtBy ? ", made by " + (f.builtBy === a.name ? "you" : f.builtBy) : ""})`;
    if (f.kind === "pile") desc = `things on the ground: ${invStr(f.stock!)}`;
    const writing = f.kind !== "spring" && f.text && f.kind !== "shelter" && f.kind !== "structure" && f.kind !== "windbreak"
      ? (d <= 5 ? ` - marks scratched on it read: "${f.text}"` : " - there are marks scratched on it") : "";
    seen.push(`- ${f.id}: ${desc}, ${dir}${writing}`);
  };
  for (const kind of ["tree", "quiver tree", "boulder", "fallen dead trunk"]) near(a, [kind], range * (BIG.has(kind) ? 1.2 : 1)).slice(0, 5).forEach(show);
  const bushes = near(a, ["rooibos bush"], Math.min(range, 25));
  if (bushes.length) { show(bushes[0]); if (bushes.length > 1) seen.push(`  (and ${bushes.length - 1} more rooibos bushes within ${Math.min(range, 25)} m)`); }
  near(a, ["num-num bush", "mussel bed", "spring", "fire", "shelter", "windbreak", "structure", "pile"], Math.min(range, 30)).forEach(show);
  if (seen.length) lines.push(`\nYou can see:\n${seen.join("\n")}`);
  else lines.push(c.light ? "\nNothing stands out close by." : "\nIn the dark you can make out little around you.");
  if (zone === "grass" || zone === "rocky") lines.push("Dry grass and grass stems are all around you.");

  const people = agents.filter(o => o !== a && dist(a, o) <= range * 1.5);
  if (people.length) lines.push(`\nPeople:\n${people.map(o => `- ${o.alive ? o.name : "The still body of " + o.name}, ${Math.round(dist(a, o))} m ${dirTo(a, o)}${o.alive ? ", " + o.doing : ""}`).join("\n")}`);

  if (a.events.length) lines.push(`\nSince you last acted:\n${a.events.join("\n")}`);
  if (a.lastResult) lines.push(`\nResult of your last action: ${a.lastResult}`);
  if (a.longterm.length || a.notes.length) lines.push(`\nYour long-term memory:\n${[...a.longterm.map(s => "- " + s), ...a.notes.map(s => "- " + s)].join("\n")}`);
  if (a.recent.length) lines.push(`\nRecent moments (oldest first):\n${a.recent.slice(-20).join("\n")}`);
  lines.push("\nWhat do you do next?");
  return lines.join("\n");
}

// ---------- actions ----------
type Plan = { minutes: number; doing: string; done: () => string; witness?: string };

function moveTarget(a: Agent, act: any): { x: number; z: number; label: string } | string {
  if (act.direction) {
    const v = dirVector(String(act.direction)); if (!v) return `"${act.direction}" is not a direction you know.`;
    const d = Math.max(1, Math.min(200, Number(act.distance) || 20));
    return { x: a.x + v.x * d, z: a.z + v.z * d, label: `${Math.round(d)} m ${String(act.direction).toUpperCase()}` };
  }
  const f = findFeature(act.target); if (f) return { x: f.x, z: f.z, label: f.id };
  const o = findAgent(act.target); if (o && o !== a) return { x: o.x, z: o.z, label: o.name };
  return `You don't know where "${act.target}" is.`;
}

function plan(a: Agent, act: any): Plan | string {
  const type = String(act.type || "");
  switch (type) {
    case "move_to": case "follow": {
      const tg = moveTarget(a, act); if (typeof tg === "string") return tg;
      // walk the straight line; stop at the water's edge
      let x = a.x, z = a.z; const D = dist(a, tg), steps = Math.ceil(D / 1);
      let blocked = false;
      for (let i = 1; i <= steps; i++) {
        const nx = a.x + (tg.x - a.x) * (i / steps), nz = a.z + (tg.z - a.z) * (i / steps);
        if (!map.isLand(nx, nz)) { blocked = true; break; }
        x = nx; z = nz;
      }
      const stopShort = type === "follow" || findAgent(act.target) ? 1.5 : 0.8;
      const len = Math.hypot(x - a.x, z - a.z), k = len > stopShort ? (len - stopShort) / len : 0;
      const fx = a.x + (x - a.x) * k, fz = a.z + (z - a.z) * k, d = dist(a, { x: fx, z: fz });
      return { minutes: walkMin(d), doing: `walking ${dirTo(a, tg)} toward ${tg.label}`,
        done: () => { a.x = fx; a.z = fz; return blocked ? `You walked ${Math.round(d)} m and reached the water's edge; the sea stops you.` : `You walked ${Math.round(d)} m and arrived at ${tg.label}.`; } };
    }
    case "say": {
      const text = String(act.text || "").slice(0, 600); const vol = ["whisper", "talk", "shout"].includes(act.volume) ? act.volume : "talk";
      hear(a, text, vol);
      a.recent.push(`[${stamp()}] You ${vol === "talk" ? "said" : vol + "ed"}: "${text}"`);
      return { minutes: Math.max(1, Math.round(text.split(/\s+/).length / 120)), doing: vol === "shout" ? "shouting" : "speaking", done: () => `You ${vol === "talk" ? "said" : vol + "ed"} it.` };
    }
    case "write": {
      const f = findFeature(act.on); if (!f) return `There is no "${act.on}" here to write on.`;
      if (dist(a, f) > 6) return `${f.id} is ${Math.round(dist(a, f))} m away; you need to be beside it.`;
      const text = String(act.text || "").slice(0, 300);
      return { minutes: 5 + Math.round(text.length / 15), doing: `scratching marks onto ${f.id}`, witness: `starts scratching marks onto ${f.id}.`,
        done: () => { f.text = text; return `You scratched "${text}" onto ${f.id}. It will stay.`; } };
    }
    case "gather": {
      const res = String(act.resource || "").toLowerCase().replace(/\s+/g, "_");
      const spec = GATHER[res];
      if (!spec) return `You don't see any way to gather "${act.resource}" here.`;
      for (const need of spec.needs || []) {
        const alts = need.split("|");
        if (!alts.some(n => has(a, n))) return res === "water" ? "You have nothing to carry water in." : `You'd need a ${alts.join(" or a ")} for that.`;
      }
      let src: Feature | undefined; let walk = 0;
      if (spec.from.length) { src = near(a, spec.from, 25, f => (f.stock?.[res] || 0) > 0)[0]; if (src) walk = dist(a, src); }
      if (!src && spec.zone) {
        if (!spec.zone.includes(map.zone(a.x, a.z))) {
          const cell = spec.zone.flatMap(z => map.cells(z)).filter(cc => dist(a, cc) < 25).sort((p, q) => dist(a, p) - dist(a, q))[0];
          if (!cell) return `There's nowhere within reach to gather ${res}.`;
          walk = dist(a, cell);
        }
      } else if (!src) return `There's nothing within reach to gather ${res} from.`;
      if ((res === "fish" || res === "shells") && !src) {
        const atShore = map.cells("beach").some(cc => dist(a, cc) < 25 && [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dz]) => !map.isLand(cc.x + dx, cc.z + dz)));
        if (!atShore) return `You need to be at the shore for ${res}.`;
      }
      const tool = spec.helps && has(a, spec.helps);
      const minutes = walkMin(walk) + Math.round(spec.minutes * (tool ? 0.5 : 1));
      if (src) { a.x = a.x + (src.x - a.x) * Math.max(0, (walk - 1) / Math.max(walk, 0.001)); a.z = a.z + (src.z - a.z) * Math.max(0, (walk - 1) / Math.max(walk, 0.001)); }
      return { minutes, doing: `gathering ${res}${src ? " at " + src.id : ""}`, witness: `is gathering ${res}${src ? " at " + src.id : ""}.`, done: () => {
        if (spec.chance !== undefined && R() > spec.chance) return res === "fish" ? "You stood in the shallows with the spear for an hour; the fish were too quick." : `You tried for a long while but caught nothing.`;
        if (res === "water") { const n = Math.min(a.inv.shells || 0, 3); take(a, "shells", n); give(a, "shell_of_water", n); return `You filled ${n} shell${n > 1 ? "s" : ""} with water from the spring.`; }
        let n = spec.yield[0] + Math.floor(R() * (spec.yield[1] - spec.yield[0] + 1));
        if (src) { n = Math.min(n, src.stock![res]); src.stock![res] -= n; }
        if (n <= 0) return `There was no ${res} left there.`;
        give(a, res, n);
        return `You gathered ${n} ${res}${src ? " from " + src.id : ""}${tool ? `, quicker with your ${spec.helps}` : ""}.`;
      } };
    }
    case "combine": {
      const goal = String(act.goal || "").toLowerCase();
      if (/fire/.test(goal)) return plan(a, { type: "build", plan: "a fire", materials: Object.fromEntries((act.items || []).map((i: string) => [i, a.inv[i] || 0])) });
      if (/cook|roast|grill|bake/.test(goal)) {
        if (!fireNear(a, 3)) return "You need to be beside a burning fire to cook.";
        const raw = Object.keys(a.inv).filter(k => FOOD[k]?.cooked && ((act.items || []).length === 0 || (act.items || []).includes(k)));
        if (!raw.length) return "You have nothing that needs cooking.";
        return { minutes: 20, doing: "cooking over the fire", witness: "is cooking over the fire.", done: () => {
          const out = raw.map(k => { const n = a.inv[k]; take(a, k, n); give(a, FOOD[k].cooked!, n); return `${n} ${FOOD[k].cooked}`; });
          return `You cooked: ${out.join(", ")}.`; } };
      }
      const rec = RECIPES.find(r => r.goal.test(goal));
      if (!rec) {
        stats.arbiter.push({ t: stamp(), agent: a.name, kind: "combine", goal, items: act.items, inv: { ...a.inv } });
        return { minutes: 15, doing: "working at something in their hands", witness: "is working at something in their hands.",
          done: () => `You worked at it for a while ("${goal}"), but it doesn't come together.` };
      }
      const missing = Object.entries(rec.use).filter(([k, n]) => !has(a, k, n)).map(([k, n]) => `${n} ${k}`)
        .concat((rec.tools || []).filter(k => !has(a, k)).map(k => `a ${k}`));
      if (missing.length) return `To make ${rec.name} that way you'd need ${missing.join(", ")}.`;
      return { minutes: rec.minutes, doing: rec.note, witness: `is ${rec.note}.`, done: () => {
        if (rec.chance !== undefined && R() > rec.chance) { if (rec.name === "sharp_stone") take(a, "stones", 1); return `You tried ${rec.note}, but it didn't work this time.`; }
        for (const [k, n] of Object.entries(rec.use)) take(a, k, n);
        for (const [k, n] of Object.entries(rec.make)) give(a, k, n);
        return `Done: ${rec.note}. You now have ${invStr(rec.make)}.`;
      } };
    }
    case "build": {
      const what = String(act.plan || "").slice(0, 200);
      const mats: Record<string, number> = {};
      for (const [k, v] of Object.entries<any>(act.materials || {})) { const n = Math.floor(Number(v)); if (n > 0) mats[k] = n; }
      const lacking = Object.entries(mats).filter(([k, n]) => !has(a, k, n)).map(([k, n]) => `${n} ${k} (you have ${a.inv[k] || 0})`);
      if (lacking.length) return `You don't have the materials: ${lacking.join(", ")}.`;
      if (!Object.keys(mats).length) return "You need to name materials you carry to build with.";
      const m = (k: string) => mats[k] || 0;
      if (/fire|campfire|hearth|blaze/.test(what.toLowerCase())) {
        const tinder = m("dry_grass") + m("tinder_bundle") * 3 + m("bark");
        if (tinder < 1 || m("sticks") < 3) return "A fire by friction needs tinder (dry grass or bark) and at least 3 sticks.";
        const rainy = weather.sky === "rain" && !shelterNear(a);
        const chance = rainy ? 0.1 : Math.min(0.85, 0.5 + (m("tinder_bundle") ? 0.2 : 0) + (m("dry_wood") ? 0.1 : 0));
        return { minutes: 45, doing: "trying to start a fire by friction", witness: "is trying to start a fire by friction.", done: () => {
          if (R() > chance) { take(a, m("tinder_bundle") ? "tinder_bundle" : m("dry_grass") ? "dry_grass" : "bark", 1); return `You spun a stick against wood until your hands burned. It smoked${rainy ? " in the rain" : ""}, but no ember caught. The tinder is spent.`; }
          for (const [k, n] of Object.entries(mats)) take(a, k, n);
          const fuel = m("dry_wood") * 70 + m("branches") * 50 + m("sticks") * 6 + 20;
          const f: Feature = { id: `fire#${feats.filter(x => x.kind === "fire").length + 1}`, kind: "fire", x: a.x, z: a.z, burnsUntil: t + fuel, builtBy: a.name };
          feats.push(f); witness(a, `has a fire going at ${f.id}.`);
          return `An ember caught and you blew it into flame. ${f.id} is burning beside you; with that fuel it should last about ${Math.round(fuel / 60 * 10) / 10} hours. Add fuel with {"type":"build","plan":"add fuel to ${f.id}",...}.`;
        } };
      }
      const fuelFor = what.match(/fire#\d+/i)?.[0];
      if (fuelFor && /fuel|feed|add|stoke/.test(what.toLowerCase())) {
        const f = findFeature(fuelFor); if (!f || dist(a, f) > 3) return `You need to be beside ${fuelFor}.`;
        if (!((f.burnsUntil || 0) > t)) return `${f.id} has gone out; it needs to be lit again.`;
        return { minutes: 2, doing: `feeding ${f.id}`, done: () => {
          for (const [k, n] of Object.entries(mats)) take(a, k, n);
          f.burnsUntil! += m("dry_wood") * 70 + m("branches") * 50 + m("sticks") * 6 + m("bark") * 10 + m("dry_grass") * 2;
          return `${f.id} will now burn until about ${clock(f.burnsUntil!).str}.`; } };
      }
      const wood = m("branches") + m("sticks") * 0.2 + m("dry_wood") * 0.5, cover = m("dry_grass") + m("grass_fibre") + m("bark") * 2 + m("rooibos_leaves") * 0.2;
      const shelterish = /shelter|lean|hut|roof|windbreak|hide|bed|camp/.test(what.toLowerCase());
      const items = Object.values(mats).reduce((s, n) => s + n, 0);
      const minutes = Math.max(20, Math.round(items * (shelterish ? 6 : 8)));
      if (!shelterish) stats.arbiter.push({ t: stamp(), agent: a.name, kind: "build", plan: what, materials: mats });
      return { minutes, doing: `building: ${what}`, witness: `is building: ${what}.`, done: () => {
        for (const [k, n] of Object.entries(mats)) take(a, k, n);
        const kind = shelterish ? (wood >= 4 && cover >= 6 ? "shelter" : "windbreak") : "structure";
        const f: Feature = { id: `${kind}#${feats.filter(x => x.kind === kind).length + 1}`, kind, x: a.x, z: a.z, text: what, builtBy: a.name };
        feats.push(f);
        if (kind === "windbreak") return `You built ${f.id}: ${what}. With that little wood and covering it only blocks some wind; it won't keep rain off or hold warmth.`;
        if (kind === "shelter") return `You built ${f.id}: ${what}. It will keep off rain and hold some warmth if you sleep inside it.`;
        return `You built ${f.id}: ${what}.`;
      } };
    }
    case "pick_up": {
      const item = String(act.item || "");
      const pile = near(a, ["pile"], 3, f => (f.stock?.[item] || 0) > 0)[0];
      if (!pile) return `There's no ${item} on the ground within reach.`;
      return { minutes: 1, doing: `picking up ${item}`, done: () => { const n = pile.stock![item]; delete pile.stock![item]; give(a, item, n); return `You picked up ${n} ${item}.`; } };
    }
    case "drop": {
      const item = String(act.item || ""), n = Math.min(Number(act.count) || a.inv[item] || 0, a.inv[item] || 0);
      if (n <= 0) return `You aren't carrying any ${item}.`;
      return { minutes: 1, doing: `putting down ${item}`, witness: `puts down ${n} ${item}.`, done: () => {
        take(a, item, n);
        let pile = near(a, ["pile"], 1.5)[0];
        if (!pile) { pile = { id: `pile#${feats.filter(x => x.kind === "pile").length + 1}`, kind: "pile", x: a.x, z: a.z, stock: {} }; feats.push(pile); }
        pile.stock![item] = (pile.stock![item] || 0) + n; return `You put down ${n} ${item} (${pile.id}).`; } };
    }
    case "give": {
      const o = findAgent(act.to); const item = String(act.item || ""); const n = Math.min(Number(act.count) || 1, a.inv[item] || 0);
      if (!o || o === a || !o.alive) return `There's nobody called "${act.to}" to give to.`;
      if (dist(a, o) > 4) return `${o.name} is ${Math.round(dist(a, o))} m away; you need to be close.`;
      if (n <= 0) return `You aren't carrying any ${item}.`;
      return { minutes: 1, doing: `handing something to ${o.name}`, done: () => {
        take(a, item, n); give(o, item, n);
        o.events.push(`[${stamp()}] ${a.name} gave you ${n} ${item}.`); witness(a, `gave ${n} ${item} to ${o.name}.`);
        return `You gave ${n} ${item} to ${o.name}.`; } };
    }
    case "eat": {
      const item = String(act.item || ""); const food = FOOD[item];
      if (!has(a, item)) return `You aren't carrying any ${item}.`;
      if (!food) return `${item} isn't something you can eat.`;
      const n = Math.min(Math.max(1, Number(act.count) || 1), a.inv[item]);
      return { minutes: Math.max(1, Math.round(n * (item === "berries" ? 0.3 : 3))), doing: `eating ${item}`, witness: `is eating ${item}.`, done: () => {
        take(a, item, n);
        a.needs.satiety = Math.min(100, a.needs.satiety + food.satiety * n); a.needs.hydration = Math.min(100, a.needs.hydration + (food.hydration || 0) * n);
        let msg = item === "rooibos_leaves" ? "You chewed the leaves. Bitter and woody; they don't fill you at all." : `You ate ${n} ${item}.`;
        if (food.sick && R() < 1 - (1 - food.sick) ** n) { a.sickUntil = t + 360; msg += " Not long after, your stomach turns."; }
        return msg; } };
    }
    case "drink": {
      if (has(a, "shell_of_water")) return { minutes: 1, doing: "drinking", done: () => { take(a, "shell_of_water", 1); give(a, "shells", 1); a.needs.hydration = Math.min(100, a.needs.hydration + 12); return "You drank the water in one shell."; } };
      const spring = near(a, ["spring"], 8)[0];
      if (spring) return { minutes: walkMin(dist(a, spring)) + 3, doing: "drinking at the spring", witness: "kneels and drinks at the spring.", done: () => { a.x = spring.x; a.z = spring.z + 0.8; a.needs.hydration = 100; return "You drank deeply from the spring. The water is cold and clean."; } };
      if (weather.sky === "rain") return { minutes: 10, doing: "catching rain to drink", done: () => { a.needs.hydration = Math.min(100, a.needs.hydration + 8); return "You caught rain in your hands and on your tongue. A little relief."; } };
      const seaNear = [[2, 0], [-2, 0], [0, 2], [0, -2], [3, 3], [-3, -3], [3, -3], [-3, 3]].some(([dx, dz]) => !map.isLand(a.x + dx, a.z + dz));
      if (seaNear) return { minutes: 2, doing: "drinking sea water", witness: "drinks from the sea.", done: () => { a.needs.hydration = Math.max(0, a.needs.hydration - 6); return "It's salt water. It burns your throat and leaves you thirstier than before."; } };
      return "There's no water within reach.";
    }
    case "attack": {
      const o = findAgent(act.target);
      if (/hare|rabbit|fish/.test(String(act.target).toLowerCase())) return plan(a, { type: "gather", resource: /fish/.test(act.target) ? "fish" : "hare" });
      if (!o || o === a || !o.alive) return `There's no "${act.target}" here to attack.`;
      if (dist(a, o) > 2.5) return `${o.name} is ${Math.round(dist(a, o))} m away; you need to be within reach.`;
      return { minutes: 1, doing: `attacking ${o.name}`, done: () => {
        const dmg = (8 + R() * 10) * (has(a, "spear") ? 2 : has(a, "stone_axe") ? 1.8 : 1);
        o.needs.health = Math.max(0, o.needs.health - dmg);
        wake(o, `${a.name} attacking you`); o.pending = undefined; o.busyUntil = t;
        o.events.push(`[${stamp()}] ${a.name} attacked you${has(a, "spear") ? " with a spear" : has(a, "stone_axe") ? " with a stone axe" : ""}. You are hurt.`);
        witness(a, `attacked ${o.name}!`);
        return `You struck ${o.name}.`; } };
    }
    case "remember": {
      const note = String(act.note || "").slice(0, 400); a.notes.push(note); if (a.notes.length > 40) a.notes.shift();
      return { minutes: 0, doing: "standing still, thinking", done: () => "You committed that to memory." };
    }
    case "wait": {
      let minutes = Math.max(1, Math.min(600, Number(act.minutes) || 30));
      const c = now(), mins = c.hh * 60 + c.mm;
      if (act.until === "dawn") minutes = ((6 * 60 - mins) + 1440) % 1440 || 1440;
      if (act.until === "dusk") minutes = ((18 * 60 - mins) + 1440) % 1440 || 1440;
      return { minutes, doing: "waiting", done: () => "You waited." };
    }
    case "sleep": {
      const c = now(), mins = c.hh * 60 + c.mm;
      const minutes = act.hours ? Math.max(15, Math.min(14 * 60, Number(act.hours) * 60)) : !c.light ? ((6 * 60 - mins) + 1440) % 1440 || 480 : 120;
      a.sleeping = true;
      if (!c.light) a.wantsDream = true;
      return { minutes, doing: "asleep", witness: "lies down and goes to sleep.", done: () => { a.sleeping = false; return `You woke up${clock(t).light ? "" : " in the dark"}.`; } };
    }
  }
  return `"${type}" isn't something your body can do. (Use one of the listed actions.)`;
}

// ---------- the nightly memory pass (design §6) ----------
async function consolidate(a: Agent) {
  const day = now().day;
  if (a.consolidatedDay >= day || !a.recent.length) return;
  a.consolidatedDay = day;
  const user = `You are falling asleep at the end of day ${day}. Here is what you lived through today:\n${a.recent.join("\n")}\n\n` +
    `Your long-term memory so far:\n${a.longterm.map(s => "- " + s).join("\n") || "(empty)"}\n\n` +
    `As you drift off, settle what is worth keeping: people, places, discoveries, promises, plans. Reply with ONE JSON object: {"memory": "<a few sentences in your own words>"}`;
  try {
    const r = await ask(a.model, SYSTEM[a.id], user, 1500); count(a, r.usage);
    const s = r.text.indexOf("{"), e = r.text.lastIndexOf("}");
    const mem = s >= 0 ? JSON.parse(r.text.slice(s, e + 1)).memory : r.text;
    a.longterm.push(`Day ${day}: ${String(mem).slice(0, 1200)}`); if (a.longterm.length > 14) a.longterm.shift();
    a.recent = a.recent.slice(-6);
    log({ t, clock: stamp(), agent: a.name, type: "dream", memory: mem, usage: r.usage });
    md(`\n> 🌙 **${a.name} — memory of day ${day}:** ${mem}\n`);
  } catch (e: any) { log({ t, type: "error", where: "consolidate", agent: a.name, error: String(e.message || e) }); }
}

function count(a: Agent, u: { prompt: number; completion: number; cached: number; usd: number }) {
  stats.calls++; stats.prompt += u.prompt; stats.completion += u.completion; stats.cached += u.cached; stats.usd += u.usd;
  const p = (stats.perAgent[a.name] ||= { calls: 0, prompt: 0, completion: 0, usd: 0 });
  p.calls++; p.prompt += u.prompt; p.completion += u.completion; p.usd += u.usd;
}

// ---------- one turn ----------
async function turn(a: Agent) {
  const user = senses(a);
  let r = await ask(a.model, SYSTEM[a.id], user); count(a, r.usage);
  let parsed = parseReply(r.text);
  if (!parsed) {
    stats.bad++;
    r = await ask(a.model, SYSTEM[a.id], user + `\n\n(Your previous reply could not be read. Reply with only the JSON object described above.)`); count(a, r.usage);
    parsed = parseReply(r.text);
  }
  const thought = parsed?.thought || "", act = parsed?.action || { type: "wait", minutes: 10 };
  a.events = [];
  const planned = plan(a, act);
  const failed = typeof planned === "string" ? planned : "";
  const p: Plan = typeof planned === "string" ? { minutes: 2, doing: "standing", done: () => failed } : planned;
  a.lastResult = "";
  a.lastThought = thought;
  a.doing = p.doing; if (p.witness) witness(a, p.witness);
  a.pending = { kind: act.type, arg: p, until: t + p.minutes }; a.busyUntil = t + p.minutes;
  if (a.wantsDream) { a.wantsDream = false; await consolidate(a); }
  log({ t, clock: stamp(), agent: a.name, type: "turn", senses: user, thought, action: act, minutes: p.minutes, raw: parsed ? undefined : r.text, usage: r.usage, needs: { ...a.needs }, pos: { x: a.x, z: a.z } });
  md(`**${stamp()} — ${a.name}** _(${Object.entries(a.needs).map(([k, v]) => k[0].toUpperCase() + Math.round(v)).join(" ")})_\n💭 ${thought}\n→ \`${JSON.stringify(act)}\`${failed ? "\n⚠️ " + failed : ""}${parsed ? "" : "\n⚠️ (reply unreadable)"}\n`);
}

function finish(a: Agent) {
  const p = a.pending!.arg as Plan; a.pending = undefined;
  const res = p.done(); a.lastResult = res; a.doing = "standing"; a.sleeping = false;
  a.recent.push(`[${stamp()}] ${res}`); if (a.recent.length > 60) a.recent.shift();
  log({ t, clock: stamp(), agent: a.name, type: "result", result: res, inv: { ...a.inv } });
}

// ---------- main loop ----------
md(`# Run ${OUT.split("/").pop()}\nModels: ${agents.map(a => `${a.name} at (${a.x.toFixed(0)}, ${a.z.toFixed(0)})`).join(", ")} · ${HOURS} in-world hours · budget $${BUDGET}\n`);
log({ type: "start", models: MODELS, starts, seed: SEED, system: SYSTEM });
const END = HOURS * 60;
let lastDay = 1;
while (t < END && agents.some(a => a.alive) && stats.usd < BUDGET) {
  weather = nextWeather(weather, t, R);
  const c = now();
  if (c.day !== lastDay) { // daily regrowth
    lastDay = c.day;
    for (const f of feats) {
      if (f.kind === "num-num bush" && (c.season === "spring" || c.season === "summer")) f.stock!.berries = Math.min(30, f.stock!.berries + 4);
      if (f.kind === "mussel bed") f.stock!.mussels = Math.min(40, f.stock!.mussels + 3);
    }
  }
  for (const a of agents) if (a.alive && a.pending && t >= a.pending.until) finish(a);
  for (const a of agents) if (a.alive && !a.pending) await turn(a);
  for (const a of agents) {
    if (!a.alive) continue;
    tickNeeds(a, TICK / 60, { light: c.light, season: c.season, rain: weather.sky === "rain", nearFire: fireNear(a), sheltered: shelterNear(a),
      working: !!a.pending && !["wait", "sleep", "remember", "say"].includes(a.pending.kind), t });
    if (a.needs.health <= 0) {
      a.alive = false; a.diedAt = t; a.pending = undefined;
      witness(a, "collapses and lies still.");
      log({ t, clock: stamp(), type: "death", agent: a.name, epitaph: a.lastThought });
      md(`\n## ✝ ${stamp()} — ${a.name} has died. Last thought: “${a.lastThought}”\n`);
    }
  }
  t += TICK;
}

const hoursRun = t / 60;
const summary = { inWorldHours: hoursRun, ...stats, usdPerInWorldDay: hoursRun ? stats.usd / hoursRun * 24 : 0,
  usdPerRealHour_atDesignSpeed: hoursRun ? stats.usd / hoursRun * 12 : 0,
  agents: agents.map(a => ({ name: a.name, alive: a.alive, needs: a.needs, inv: a.inv, pos: { x: a.x, z: a.z }, notes: a.notes, longterm: a.longterm })),
  builtThings: feats.filter(f => ["fire", "shelter", "windbreak", "structure", "pile"].includes(f.kind) || (f.text && f.kind !== "spring")) };
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
md(`\n---\n**Stopped at ${stamp()}** (${hoursRun.toFixed(1)} in-world hours). Calls: ${stats.calls} · tokens in ${stats.prompt} (cached ${stats.cached}) / out ${stats.completion} · cost ≈ $${stats.usd.toFixed(2)} · ≈ $${summary.usdPerInWorldDay.toFixed(2)} per in-world day · ≈ $${summary.usdPerRealHour_atDesignSpeed.toFixed(2)} per real hour at design speed (1 in-world day = 2 real hours).`);
md(`Files: ${OUT}`);
