// The brain: one request to a model per turn, through the Cencori gateway.
// Every model gets the same opening message, the same interface and the same format.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

export const DISPLAY: Record<string, string> = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "gpt-6-astra": "GPT-6 Astra",
  "gemini-4-neon": "Gemini 4 Neon",
};

// $ per million tokens. Unknown models are logged by tokens only.
export const PRICE: Record<string, { in: number; out: number; cached?: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, cached: 0.2 },
};

export function openingMessage(me: string, others: string[]) {
  // Design doc §9. Never mentions any audience.
  return [
    `You are ${me}. You now have a body in a world. You can see, move, speak and build.`,
    others.length ? `Others like you are here: ${others.join(", ")}.` : "",
    "Night will come. Your body needs food, water, warmth and rest, and it can die.",
    "There's no goal set for you. What you do is up to you.",
  ].filter(Boolean).join(" ");
}

export const INTERFACE = `
HOW YOUR BODY WORKS
Each time you wake to act, you are told what your senses take in. You then choose ONE action. Your body carries it out; that takes real time in the world. You are woken again when it finishes, or earlier if something happens to you.
Others here cannot perceive your thoughts.

Reply with ONE JSON object and nothing else:
{"thought": "<your thinking, in your own words>", "action": {"type": "<action>", ...}}

Actions:
- {"type":"move_to","target":"<id of a thing, or a person's name>"}   walk there (about 1.4 m per second)
- {"type":"move_to","direction":"N|NE|E|SE|S|SW|W|NW","distance":<metres>}
- {"type":"follow","target":"<person's name>"}
- {"type":"say","text":"...","volume":"whisper|talk|shout"}   heard within about 3 m / 20 m / 80 m
- {"type":"write","text":"...","on":"<id of a thing within reach>"}   scratch marks that stay
- {"type":"gather","resource":"<what>"}   take something from the nearest source (your body walks the last few metres). Examples: sticks, branches, dry_wood, bark, stones, dry_grass, grass_fibre, rooibos_leaves, berries, roots, mussels, shells, fish, hare, water. Some need a tool or container.
- {"type":"combine","goal":"<what you are trying to make>","items":["<item>", ...]}   work things in your hands into something new
- {"type":"build","plan":"<what you are building, in plain words>","materials":{"<item>":<count>, ...}}   build something where you stand, using materials you carry. A fire is built this way too.
- {"type":"pick_up","item":"<item>"}   {"type":"drop","item":"<item>","count":<n>}   {"type":"give","item":"<item>","count":<n>,"to":"<name>"}
- {"type":"eat","item":"<item>","count":<n>}   {"type":"drink"}   drink from water within reach, or from a filled container you carry
- {"type":"attack","target":"<name or animal>"}
- {"type":"remember","note":"..."}   keep something in your long-term memory
- {"type":"wait","minutes":<n>}   or {"type":"wait","until":"dawn|dusk"}   you are woken early if spoken to
- {"type":"sleep"}   {"type":"sleep","hours":<n>}   at night, sleep lasts until dawn unless you give hours
`.trim();

const KEY = (() => {
  if (process.env.CENCORI_API_KEY) return process.env.CENCORI_API_KEY;
  const rc = readFileSync(homedir() + "/.cencorirc", "utf8").match(/^api_key=(.+)$/m);
  if (!rc) throw new Error("No Cencori key: set CENCORI_API_KEY or ~/.cencorirc");
  return rc[1].trim();
})();
const BASE = process.env.CENCORI_BASE_URL || "https://api.cencori.com/v1";

export type Usage = { prompt: number; completion: number; cached: number; usd: number };

export async function ask(model: string, system: string, user: string, maxTokens = 2500): Promise<{ text: string; usage: Usage }> {
  let lastErr = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(BASE + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
        signal: AbortSignal.timeout(240_000),
      });
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastErr = `${res.status} ${JSON.stringify(body).slice(0, 300)}`;
        if (res.status === 429 || res.status >= 500) { await new Promise(r => setTimeout(r, 2000 * 2 ** attempt)); continue; }
        throw new Error(lastErr);
      }
      const u = body.usage || {};
      // gateways differ: cached tokens may be part of prompt_tokens or reported on top of it
      const cached = u.prompt_tokens_details?.cached_tokens || u.cache_read_input_tokens || 0;
      const fresh = cached > (u.prompt_tokens || 0) ? (u.prompt_tokens || 0) : (u.prompt_tokens || 0) - cached;
      const p = PRICE[model];
      const usd = p ? (fresh * p.in + cached * (p.cached ?? p.in) + (u.completion_tokens || 0) * p.out) / 1e6 : 0;
      const choice = body.choices?.[0];
      const text = choice?.message?.content || "";
      if (!text) throw Object.assign(new Error(`empty reply (finish: ${choice?.finish_reason})`), { usage: { prompt: fresh + cached, completion: 0, cached, usd } });
      return { text, usage: { prompt: fresh + cached, completion: u.completion_tokens || 0, cached, usd } };
    } catch (e: any) {
      lastErr = String(e?.message || e);
      if (attempt < 4) await new Promise(r => setTimeout(r, 2000 * 2 ** attempt));
    }
  }
  throw new Error("gateway failed: " + lastErr);
}

export function parseReply(text: string): { thought: string; action: any } | null {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const o = JSON.parse(text.slice(s, e + 1));
    if (!o.action || typeof o.action.type !== "string") return null;
    return { thought: String(o.thought || ""), action: o.action };
  } catch { return null; }
}
