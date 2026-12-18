// The world: map, things in it, time, weather, bodies and the rulebook.
// Laws only - never behaviour. Everything here is deterministic given the seed,
// except where real life has chance (fire-lighting, hunting, food poisoning).
import { readFileSync } from "node:fs";

// ---------- seeded randomness ----------
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- map ----------
// x = east, z = south (three.js axes). North is -z.
type MapData = { step: number; min: number; n: number; sea_level: number; height: number[]; zone: string[] };
const ZONES: Record<string, string> = { s: "sea", b: "beach", v: "riverbed", k: "rocky", g: "grass" };

export class IslandMap {
  m: MapData;
  constructor(path: string) { this.m = JSON.parse(readFileSync(path, "utf8")); }
  idx(x: number, z: number) {
    const i = Math.round((x - this.m.min) / this.m.step), j = Math.round((z - this.m.min) / this.m.step);
    if (i < 0 || j < 0 || i >= this.m.n || j >= this.m.n) return -1;
    return j * this.m.n + i;
  }
  zone(x: number, z: number) { const k = this.idx(x, z); return k < 0 ? "sea" : ZONES[this.m.zone[k]]; }
  height(x: number, z: number) { const k = this.idx(x, z); return k < 0 ? this.m.sea_level - 5 : this.m.height[k]; }
  isLand(x: number, z: number) { return this.zone(x, z) !== "sea"; }
  cells(zone: string) {
    const out: { x: number; z: number }[] = [];
    for (let j = 0; j < this.m.n; j++) for (let i = 0; i < this.m.n; i++)
      if (ZONES[this.m.zone[j * this.m.n + i]] === zone) out.push({ x: this.m.min + i * this.m.step, z: this.m.min + j * this.m.step });
    return out;
  }
}

// ---------- geometry helpers ----------
export const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export function dirTo(from: { x: number; z: number }, to: { x: number; z: number }) {
  const a = Math.atan2(to.x - from.x, -(to.z - from.z)); // 0 = north, clockwise
  return DIRS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}
export function dirVector(d: string) {
  const i = DIRS.indexOf(d.toUpperCase()); if (i < 0) return null;
  const a = (i * Math.PI) / 4; return { x: Math.sin(a), z: -Math.cos(a) };
}

// ---------- things ----------
export type Feature = {
  id: string; kind: string; x: number; z: number;
  stock?: Record<string, number>;   // what can still be taken from it
  text?: string;                    // writing on it, or a description
  burnsUntil?: number;              // fires: in-world minute
  builtBy?: string;
};

const PROP_KIND: [RegExp, string][] = [
  [/^tree_small/, "tree"], [/^quiver_tree/, "quiver tree"], [/^namaqualand_boulder/, "boulder"],
  [/^dead_tree_trunk/, "fallen dead trunk"], [/^wild_rooibos/, "rooibos bush"],
];

export function loadFeatures(instancesPath: string, map: IslandMap, seed: number): Feature[] {
  const inst = JSON.parse(readFileSync(instancesPath, "utf8"));
  const feats: Feature[] = [];
  const count: Record<string, number> = {};
  const add = (kind: string, x: number, z: number, stock?: Record<string, number>) => {
    count[kind] = (count[kind] || 0) + 1;
    const f: Feature = { id: `${kind.replace(/ /g, "_")}#${count[kind]}`, kind, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, stock };
    feats.push(f); return f;
  };
  for (const [name, p] of Object.entries<any>(inst.props)) {
    const kind = PROP_KIND.find(([re]) => re.test(name))?.[1];
    if (!kind) continue; // grass & flowers are ground cover, described by zone
    for (const m of p.matrices) {
      const stock: Record<string, number> =
        kind === "tree" ? { branches: 8, sticks: 20, bark: 6 } :
        kind === "quiver tree" ? { bark: 4, sticks: 3 } :
        kind === "fallen dead trunk" ? { dry_wood: 12, sticks: 10 } :
        kind === "rooibos bush" ? { sticks: 6, rooibos_leaves: 20 } :
        kind === "boulder" ? { stones: 6 } : {};
      add(kind, m[12], m[14], stock);
    }
  }
  // Things the 3D island does not show yet (to be added there): edible num-num bushes,
  // mussel beds on the shore, and one freshwater spring in the dry riverbed.
  const r = rng(seed);
  const grass = map.cells("grass"), beach = map.cells("beach");
  for (let i = 0; i < 12; i++) { const c = grass[Math.floor(r() * grass.length)]; add("num-num bush", c.x + r(), c.z + r(), { berries: 30 }); }
  const shore = beach.filter(c => !map.isLand(c.x + 2, c.z) || !map.isLand(c.x - 2, c.z) || !map.isLand(c.x, c.z + 2) || !map.isLand(c.x, c.z - 2));
  for (let i = 0; i < 8; i++) { const c = shore[Math.floor(r() * shore.length)]; add("mussel bed", c.x, c.z, { mussels: 40, shells: 30 }); }
  const river = map.cells("riverbed").sort((a, b) => Math.abs(a.x + 30) - Math.abs(b.x + 30));
  const sp = add("spring", river[0].x, river[0].z, {});
  sp.text = "a small pool of clear fresh water seeping up between rocks in the dry riverbed";
  return feats;
}

// ---------- time & weather ----------
// One in-world day = 2 real hours. Day 1 starts at dawn (06:00) in spring.
export const DAY_MIN = 1440;
export const SEASONS = ["spring", "summer", "autumn", "winter"];
export function clock(t: number) {
  const total = t + 6 * 60; // t = minutes since dawn of day 1
  const day = Math.floor(total / DAY_MIN) + 1, mod = total % DAY_MIN;
  const hh = Math.floor(mod / 60), mm = Math.floor(mod % 60);
  const season = SEASONS[Math.floor((day - 1) / 14) % 4];
  const light = hh >= 6 && hh < 18;
  const part = hh < 5 ? "the middle of the night" : hh < 6 ? "just before dawn" : hh < 7 ? "dawn" : hh < 11 ? "morning" :
    hh < 13 ? "midday" : hh < 17 ? "afternoon" : hh < 18 ? "late afternoon, the sun is low" : hh < 19 ? "dusk" : "night";
  return { day, hh, mm, season, light, part, str: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}` };
}

export type Weather = { sky: "clear" | "cloudy" | "rain"; until: number };
export function nextWeather(w: Weather, t: number, r: () => number): Weather {
  if (t < w.until) return w;
  const season = clock(t).season;
  const pRain = season === "winter" ? 0.35 : season === "autumn" ? 0.25 : season === "spring" ? 0.18 : 0.08;
  const x = r();
  const sky = x < pRain ? "rain" : x < pRain + 0.3 ? "cloudy" : "clear";
  return { sky, until: t + 120 + Math.floor(r() * 360) };
}

// ---------- bodies ----------
export type Needs = { energy: number; satiety: number; hydration: number; warmth: number; health: number };
export type Agent = {
  id: string; model: string; name: string;
  x: number; z: number; alive: boolean; diedAt?: number;
  needs: Needs; inv: Record<string, number>;
  busyUntil: number; doing: string; sleeping: boolean; wakeAtDawn?: boolean;
  pending?: { kind: string; arg: any; until: number };
  events: string[];         // what this agent perceived since its last turn
  recent: string[];         // rolling short-term memory (its own view of events)
  notes: string[];          // remember()
  longterm: string[];       // nightly condensed memories
  lastResult: string; lastThought: string;
  consolidatedDay: number;
  sickUntil?: number;
  wantsDream?: boolean;
};

export function newAgent(id: string, model: string, name: string, x: number, z: number): Agent {
  return { id, model, name, x, z, alive: true, needs: { energy: 95, satiety: 85, hydration: 85, warmth: 90, health: 100 },
    inv: {}, busyUntil: 0, doing: "standing", sleeping: false, events: [], recent: [], notes: [], longterm: [],
    lastResult: "", lastThought: "", consolidatedDay: 0 };
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));

// per in-world hour; "100" is good for every need
export function tickNeeds(a: Agent, hours: number, ctx: { light: boolean; season: string; rain: boolean; nearFire: boolean; sheltered: boolean; working: boolean; t: number }) {
  if (!a.alive) return;
  const n = a.needs;
  const hot = ctx.season === "summer" && ctx.light;
  n.hydration -= hours * (hot ? 5.5 : 4) * (ctx.working ? 1.4 : 1) * (a.sleeping ? 0.5 : 1);
  n.satiety -= hours * 1.4 * (ctx.working ? 1.3 : 1) * (a.sleeping ? 0.6 : 1);
  if (a.sleeping) n.energy += hours * 9;
  else n.energy -= hours * (ctx.working ? 7 : 4.5) * (ctx.light ? 1 : 1.4);
  // warmth: drifts toward what the surroundings allow
  const seasonCold: Record<string, number> = { spring: 0, summer: 15, autumn: -10, winter: -30 };
  let target = (ctx.light ? 95 : 45) + seasonCold[ctx.season] - (ctx.rain && !ctx.sheltered ? 30 : 0) + (ctx.nearFire ? 45 : 0) + (ctx.sheltered && !ctx.light ? 25 : 0);
  target = Math.min(100, target);
  n.warmth += (target - n.warmth) * Math.min(1, hours * 0.25);
  // health: needs at zero hurt, a well-kept body heals
  const zeros = (n.hydration <= 0 ? 2 : 0) + (n.satiety <= 0 ? 0.6 : 0) + (n.warmth <= 15 ? 1.5 : 0) + (n.energy <= 0 ? 0.8 : 0);
  if (zeros) n.health -= hours * 2 * zeros;
  else if (n.hydration > 40 && n.satiety > 30 && n.warmth > 40) n.health += hours * (a.sleeping ? 2 : 0.8);
  if (a.sickUntil && ctx.t < a.sickUntil) n.health -= hours * 1.5;
  for (const k of Object.keys(n) as (keyof Needs)[]) n[k] = clamp(n[k]);
}

export function describeNeeds(n: Needs, sick: boolean) {
  const lvl = (v: number, words: string[]) => words[v > 80 ? 0 : v > 55 ? 1 : v > 30 ? 2 : v > 10 ? 3 : 4];
  const parts = [
    lvl(n.energy, ["Rested.", "A little tired.", "Tired.", "Exhausted.", "Collapsing from exhaustion."]),
    lvl(n.satiety, ["Not hungry.", "Getting hungry.", "Hungry.", "Very hungry, weak.", "Starving - your body is failing."]),
    lvl(n.hydration, ["Not thirsty.", "Thirsty.", "Very thirsty, mouth dry.", "Badly dehydrated, head pounding.", "Dying of thirst."]),
    lvl(n.warmth, ["Warm enough.", "A bit cool.", "Cold.", "Shivering hard.", "Dangerously cold."]),
    lvl(n.health, ["Healthy.", "Some aches.", "Hurt.", "Badly hurt.", "Close to death."]),
  ];
  if (sick) parts.push("Nauseous - something you ate is making you sick.");
  const warn: string[] = [];
  if (n.hydration < 30) warn.push("Without water soon your health will start to fall.");
  if (n.hydration <= 0 || n.satiety <= 0 || n.warmth <= 15 || n.energy <= 0) warn.push("Your health is falling right now.");
  return parts.join(" ") + (warn.length ? " " + warn.join(" ") : "");
}

// ---------- rulebook ----------
// gather: where each resource comes from, how long it takes with bare hands, and tools that help
export const GATHER: Record<string, { from: string[]; zone?: string[]; minutes: number; yield: [number, number]; needs?: string[]; helps?: string; chance?: number }> = {
  sticks: { from: ["tree", "fallen dead trunk", "rooibos bush", "quiver tree"], minutes: 5, yield: [2, 4] },
  branches: { from: ["tree"], minutes: 15, yield: [1, 1], helps: "stone_axe" },
  dry_wood: { from: ["fallen dead trunk"], minutes: 10, yield: [1, 2], helps: "stone_axe" },
  bark: { from: ["tree", "quiver tree"], minutes: 15, yield: [1, 2], helps: "sharp_stone" },
  stones: { from: ["boulder"], zone: ["riverbed", "rocky", "beach"], minutes: 4, yield: [1, 2] },
  dry_grass: { from: [], zone: ["grass", "rocky"], minutes: 5, yield: [2, 3] },
  grass_fibre: { from: [], zone: ["grass"], minutes: 10, yield: [2, 3], helps: "sharp_stone" },
  rooibos_leaves: { from: ["rooibos bush"], minutes: 5, yield: [3, 5] },
  berries: { from: ["num-num bush"], minutes: 10, yield: [4, 7] },
  roots: { from: [], zone: ["grass"], minutes: 30, yield: [1, 2], helps: "digging_stick" },
  mussels: { from: ["mussel bed"], minutes: 15, yield: [3, 5] },
  shells: { from: ["mussel bed"], zone: ["beach"], minutes: 5, yield: [1, 2] },
  fish: { from: [], zone: ["beach"], minutes: 60, yield: [1, 1], needs: ["spear"], chance: 0.35 },
  hare: { from: [], zone: ["grass", "rocky"], minutes: 90, yield: [1, 1], needs: ["spear|snare"], chance: 0.2 },
  water: { from: ["spring"], minutes: 2, yield: [1, 1], needs: ["shells"] },
};

// combine: goal word -> ingredients consumed, tools needed (kept), product
export const RECIPES: { goal: RegExp; name: string; use: Record<string, number>; tools?: string[]; make: Record<string, number>; minutes: number; chance?: number; note: string }[] = [
  { goal: /sharp|flake|knap|blade|cutting/, name: "sharp_stone", use: { stones: 2 }, make: { sharp_stone: 1, stones: 1 }, minutes: 15, chance: 0.75, note: "knapping one stone against another" },
  { goal: /cord|rope|string|twine/, name: "cord", use: { grass_fibre: 3 }, make: { cord: 1 }, minutes: 20, note: "twisting fibre into cord" },
  { goal: /digging/, name: "digging_stick", use: { sticks: 1 }, tools: ["sharp_stone"], make: { digging_stick: 1 }, minutes: 15, note: "sharpening a stick" },
  { goal: /spear/, name: "spear", use: { branches: 1 }, tools: ["sharp_stone"], make: { spear: 1 }, minutes: 40, note: "shaping a branch into a spear" },
  { goal: /axe/, name: "stone_axe", use: { branches: 1, sharp_stone: 1, cord: 1 }, make: { stone_axe: 1 }, minutes: 50, note: "hafting a sharp stone onto a branch" },
  { goal: /snare|trap/, name: "snare", use: { cord: 2, sticks: 2 }, make: { snare: 1 }, minutes: 25, note: "tying a snare" },
  { goal: /basket|bag|container/, name: "basket", use: { grass_fibre: 8 }, make: { basket: 1 }, minutes: 60, note: "weaving grass" },
  { goal: /tinder/, name: "tinder_bundle", use: { dry_grass: 2 }, make: { tinder_bundle: 1 }, minutes: 5, note: "rubbing dry grass into a tinder bundle" },
];

export const FOOD: Record<string, { satiety: number; hydration?: number; sick?: number; cooked?: string }> = {
  berries: { satiety: 3, hydration: 1 },
  roots: { satiety: 10, cooked: "cooked_roots" }, cooked_roots: { satiety: 14 },
  mussels: { satiety: 3, sick: 0.12, cooked: "cooked_mussels" }, cooked_mussels: { satiety: 4 },
  fish: { satiety: 12, sick: 0.15, cooked: "cooked_fish" }, cooked_fish: { satiety: 25 },
  hare: { satiety: 25, sick: 0.3, cooked: "cooked_hare" }, cooked_hare: { satiety: 45 },
  rooibos_leaves: { satiety: 0 },
};
