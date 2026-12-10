// Build a condensed "handoff brief" from a long chat so it can continue in a fresh chat.
// Long chats are expensive because the whole history is re-sent on every turn.
//
// v0.3 is extractive and works offline:
//   - your own messages are kept almost whole (they hold the requirements);
//   - each earlier answer keeps its lead sentence plus the sentences that carry facts and
//     decisions (numbers, names, identifiers, "must/use/decided/because…"), in their original order;
//   - every code block survives, deduplicated so only the latest version of each function,
//     class or file is kept;
//   - pinned messages and the last exchange are kept word for word;
//   - the whole brief is fitted to a token budget, tightening prose before it ever drops code.
// An on-device summary can replace the condensed answers; code, pins and the last exchange stay.
import { clean, splitFences } from "./cleaner.js";

const approx = (t) => Math.ceil(String(t).length / 3.8);

// ---------- prose units ----------

const LIST_RE = /^(#{1,6}\s|[-*•]\s|\d+[.)]\s)/;
const FILLER_RE =
  /^(great|good|excellent|nice) (question|idea|point)|^(sure|certainly|absolutely|of course|got it|okay|ok)\b[!,.]?|^(i hope|hope) (this|that) helps|^(let me know|feel free|happy to help)|^here('s| is| are) (a|an|the|some|how|what)\b.{0,40}:$/i;
// Words that mark a decision, requirement, owner or cause (strong) or advice in general (weak).
const STRONG_CUE_RE =
  /\b(decided|decision|chose|chosen|we'll|we will|let's|go with|going with|settled|switch(ed)? to|must|never|always|don't|do not|required?|requirement|deadline|owns?|owner|responsible|assigned|instead|because|fix(ed)?|caused?|root cause|agreed)\b/i;
const WEAK_CUE_RE =
  /\b(should|shouldn't|use|using|avoid|ensure|make sure|only|prefer(red)?|limit|max(imum)?|min(imum)?|version|error|bug|important|note|todo|next step|recommend(ed)?|default|contact)\b/i;
// Concrete facts: numbers, URLs, `code`, file names, identifiers, ALLCAPS, proper names mid-sentence.
const FACT_RE =
  /https?:\/\/\S+|`[^`\n]+`|\b\d[\d.,:%]*\b|\b[\w-]+\.(py|js|mjs|ts|tsx|jsx|java|go|rs|rb|php|json|ya?ml|toml|md|sql|sh|css|html|env|txt|csv|ipynb)\b|\b[A-Za-z]+[_.][A-Za-z0-9_.]+\b|\b[\w-]+(?:\/[\w.-]+)+\/?|\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z]{2,}[A-Z0-9_]*\b|(?<=[a-z,;] )[A-Z][a-z]+(?: [A-Z][a-z]+)*/g;

// Split prose into units: list items and headings stay whole, paragraphs split into sentences.
function proseUnits(text) {
  const units = [];
  for (const para of text.split(/\n\s*\n/)) {
    for (const line of para.split("\n")) {
      const l = line.trim();
      if (!l) continue;
      if (LIST_RE.test(l)) units.push({ text: l, list: true, heading: /^#{1,6}\s/.test(l) });
      else for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(*])/)) if (s.trim()) units.push({ text: s.trim() });
    }
  }
  return units;
}

// Common sentence openers; any other capitalised first word is probably a name.
const OPENERS = new Set(
  "a an the this that these those there here it its we you i they he she if for in on at to by with as so but and or also then when while after before because since though although once first next finally however instead otherwise now note yes no each every all some most many both either use make add run set keep try let do don't avoid never always only just what why how which who where step option".split(" ")
);
function countFacts(t) {
  const facts = new Set(t.match(FACT_RE) || []);
  const first = (t.match(/^[*_"'(]*([A-Z][a-z]+)/) || [])[1];
  if (first && !OPENERS.has(first.toLowerCase()) && !/(ing|ed|ly|ies|es)$/.test(first)) facts.add(first);
  return facts.size;
}

function scoreUnit(u, lead) {
  const t = u.text;
  if (FILLER_RE.test(t)) return -5;
  const facts = countFacts(t);
  let s = Math.min(facts, 4) * 1.5 + (STRONG_CUE_RE.test(t) ? 2 : WEAK_CUE_RE.test(t) ? 0.75 : 0);
  if (!facts) s -= 1.25; // general advice without specifics
  if (lead) s += 2.5; // the first real sentence usually states the answer
  if (u.list) s += 0.6; // list items are an answer's skeleton
  return s;
}

const squash = (t) => t.replace(/\s+/g, " ").trim();
function clip(t, max) {
  const s = squash(t);
  return s.length <= max ? s : s.slice(0, max).replace(/\s+\S*$/, "") + " …";
}

/** Keep the most informative units of a message within `maxChars`, in their original order. */
export function condense(text, maxChars, seen = new Set()) {
  const prose = splitFences(text)
    .filter((seg) => !seg.code)
    .map((seg) => seg.lines.join("\n"))
    .join("\n\n");
  if (squash(prose).length <= maxChars) return squash(prose.replace(/^#{1,6}\s/gm, ""));
  const units = proseUnits(prose);
  const lead = units.findIndex((u) => !FILLER_RE.test(u.text) && !u.heading);
  const key = (u) => u.text.toLowerCase().replace(/\W+/g, " ").trim();
  const ranked = units.map((u, i) => ({ i, s: seen.has(key(u)) ? -9 : scoreUnit(u, i === lead), len: Math.min(u.text.length, 300) + 2 })).sort((a, b) => b.s - a.s || a.i - b.i);
  const keep = new Set();
  let used = 0;
  for (const r of ranked) {
    if (r.s <= 0) break;
    if (used + r.len > maxChars && keep.size) continue;
    keep.add(r.i);
    used += r.len;
  }
  const out = [];
  let gap = false;
  units.forEach((u, i) => {
    if (!keep.has(i)) return void (gap = out.length > 0);
    seen.add(key(u));
    out.push((gap ? "… " : "") + clip(u.text.replace(/^#{1,6}\s/, ""), 300));
    gap = false;
  });
  return out.join(" ");
}

// ---------- code ----------

const CODE_NAME_RES = [
  /(?:^|\n)\s*(?:#|\/\/|--|<!--)\s*(?:file(?:name)?:?\s*)?([\w./-]+\.\w{1,5})\b/i, // "# app/main.py"
  /\b(?:async\s+)?def\s+(\w+)/,
  /\bclass\s+(\w+)/,
  /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/,
  /\b(?:const|let|var)\s+(\w+)\s*=/,
  /\bcreate\s+(?:table|view|index)\s+(?:if\s+not\s+exists\s+)?([\w."]+)/i,
  /\b(?:interface|type|struct|enum|fn|func)\s+(\w+)/,
];

// A stable identity for a code block so later versions replace earlier ones.
export function codeKey(block) {
  const body = block.replace(/^\s*```[^\n]*\n?/, "").replace(/```\s*$/, "");
  for (const re of CODE_NAME_RES) {
    const m = body.match(re);
    if (m) return m[1].toLowerCase();
  }
  return squash(body).slice(0, 80);
}

function codeBlocks(text) {
  return splitFences(text)
    .filter((s) => s.code)
    .map((s) => s.lines.join("\n").trim())
    .filter((b) => b.split("\n").length > 2 || b.length > 12);
}

// Fit a code block into `max` chars by keeping its head and tail (never rewording a line).
function fitCode(block, max) {
  if (block.length <= max) return block;
  const lines = block.split("\n");
  const fence = lines[0];
  const body = lines.slice(1, -1);
  let head = [];
  let tail = [];
  let used = fence.length + 40;
  for (let a = 0, b = body.length - 1; a <= b; ) {
    const next = head.length <= tail.length * 2 ? body[a] : body[b];
    if (used + next.length + 1 > max) break;
    used += next.length + 1;
    if (head.length <= tail.length * 2) head.push(body[a++]);
    else tail.unshift(body[b--]);
  }
  const omitted = body.length - head.length - tail.length;
  return [fence, ...head, `… [${omitted} line${omitted === 1 ? "" : "s"} omitted by LeanPrompt — ask me to paste them if needed] …`, ...tail, "```"].join("\n");
}

// ---------- brief ----------

/**
 * @param {{role: "user"|"assistant", text: string}[]} messages  oldest first
 * @param {object} opts
 *   recentTurns  how many final messages to keep verbatim (default 2)
 *   pinned       indexes (into `messages`) to keep verbatim
 *   summary      optional on-device summary that replaces the condensed answers
 *   maxTokens    target size of the brief (default: 22% of the chat, between 1,500 and 8,000)
 *   count        token counter (defaults to an estimate)
 * @returns {string} the brief to paste into a new chat
 */
export function buildHandoff(messages, opts = {}) {
  const count = opts.count || approx;
  const all = messages.map((m, idx) => ({ ...m, idx })).filter((m) => m.text && m.text.trim());
  if (!all.length) return "";
  const full = all.reduce((n, m) => n + count(m.text), 0);
  const maxTokens = opts.maxTokens || Math.min(8000, Math.max(1500, Math.round(full * 0.22)));

  let brief = "";
  let scale = 1;
  for (let attempt = 0; attempt < 7; attempt++) {
    brief = compose(all, opts, scale);
    if (count(brief) <= maxTokens) break;
    scale *= 0.72;
  }
  return brief;
}

function compose(all, { recentTurns = 2, pinned = [], summary = "" }, scale) {
  const pins = new Set(pinned);
  const recent = all.slice(-Math.max(1, recentTurns));
  const recentIdx = new Set(recent.map((m) => m.idx));
  const earlier = all.filter((m) => !recentIdx.has(m.idx));
  const pinnedMsgs = earlier.filter((m) => pins.has(m.idx));
  const userChars = Math.round(900 * scale);
  const assistantChars = Math.round(650 * scale);
  const codeBudget = Math.round(9000 * Math.max(scale, 0.25));

  const out = ["I'm continuing an earlier conversation in a new chat. Here is the condensed context — please use it and continue from where we left off."];
  const goal = all.find((m) => m.role === "user");
  if (goal && !recentIdx.has(goal.idx) && !pins.has(goal.idx)) out.push(`\nOriginal goal: ${condense(goal.text, Math.max(300, userChars))}`);

  if (earlier.length) {
    out.push("\nEarlier conversation (condensed):");
    if (summary) out.push(summary.trim());
    else {
      const seen = new Set();
      for (const m of earlier) {
        if (pins.has(m.idx) || m === goal) continue;
        const gist = condense(m.text, m.role === "user" ? userChars : assistantChars, seen);
        const hasCode = codeBlocks(m.text).length > 0;
        if (!gist && !hasCode) continue;
        const note = hasCode ? (gist ? " [code below]" : "[code below]") : "";
        out.push(m.role === "user" ? `- Me: ${gist}${note}` : `  - You: ${gist}${note}`);
      }
    }

    // Latest version of every code block not already in the verbatim parts.
    const verbatimText = [...recent, ...pinnedMsgs].map((m) => m.text).join("\n");
    const verbatimKeys = new Set([...recent, ...pinnedMsgs].flatMap((m) => codeBlocks(m.text).map(codeKey)));
    const latest = new Map(); // key -> block (later wins, insertion order = first appearance)
    for (const m of earlier) {
      if (pins.has(m.idx)) continue;
      for (const b of codeBlocks(m.text)) {
        const k = codeKey(b);
        latest.delete(k);
        latest.set(k, b);
      }
    }
    const blocks = [...latest].filter(([k, b]) => !verbatimKeys.has(k) && !verbatimText.includes(b)).map(([, b]) => b);
    if (blocks.length) {
      // Newest first get the budget; print in chronological order.
      let left = codeBudget;
      const kept = new Map();
      for (const b of [...blocks].reverse()) {
        if (left < 200) break;
        const fitted = fitCode(b, Math.max(600, Math.min(left, Math.round(4000 * Math.max(scale, 0.3)))));
        kept.set(b, fitted);
        left -= fitted.length;
      }
      const dropped = blocks.length - kept.size;
      out.push(`\nCode so far (latest version of each block${dropped ? `; ${dropped} older block${dropped === 1 ? "" : "s"} left out` : ""}):`);
      for (const b of blocks) if (kept.has(b)) out.push(kept.get(b));
    }
  }

  if (pinnedMsgs.length) {
    out.push("\nPinned messages (verbatim):");
    for (const m of pinnedMsgs) out.push(`${m.role === "user" ? "Me" : "You"}:\n${m.text.trim()}\n`);
  }

  out.push("\nMost recent exchange (verbatim):");
  for (const m of recent) out.push(`${m.role === "user" ? "Me" : "You"}:\n${m.text.trim()}\n`);
  return clean(out.join("\n"), "lossless").text;
}
