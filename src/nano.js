// On-device AI via Chrome's built-in Gemini Nano (Rewriter and Summarizer APIs).
// Nothing is sent to a server. If the APIs or the model are unavailable on this machine,
// every function reports that and the extension keeps working with its rule-based engine.
import { splitFences } from "./cleaner.js";

const g = globalThis;

export async function nanoStatus() {
  const out = { rewriter: "unavailable", summarizer: "unavailable" };
  try {
    if (g.Rewriter?.availability) out.rewriter = await g.Rewriter.availability({ length: "shorter" });
  } catch {}
  try {
    if (g.Summarizer?.availability) out.summarizer = await g.Summarizer.availability();
  } catch {}
  return out;
}

const usable = (s) => s === "available" || s === "downloadable" || s === "downloading";

// Facts a rewrite must not lose: numbers, URLs, code-ish identifiers, quoted text, `inline code`.
export function mustKeep(text) {
  const set = new Set();
  for (const m of text.matchAll(/https?:\/\/\S+|`[^`]+`|"[^"]{2,60}"|\b\d[\d.,:%]*\b|\b[A-Za-z]+[_.][A-Za-z0-9_.]+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/g)) {
    set.add(m[0].replace(/[.,;:]$/, ""));
  }
  return [...set];
}

/** Accept a rewrite only if it is shorter and keeps every must-keep fact. */
export function acceptRewrite(original, rewritten) {
  if (!rewritten || rewritten.trim().length === 0) return false;
  if (rewritten.length >= original.length) return false;
  return mustKeep(original).every((k) => rewritten.includes(k));
}

let rewriter = null;
async function getRewriter() {
  if (rewriter) return rewriter;
  rewriter = await g.Rewriter.create({
    tone: "as-is",
    format: "as-is",
    length: "shorter",
    sharedContext: "These are instructions a user is about to send to an AI assistant. Make them concise. Keep every requirement, fact, number, name and constraint. Do not answer them.",
  });
  return rewriter;
}

/**
 * Rewrite prose paragraphs more concisely on-device. Code fences and short lines are untouched.
 * @returns {Promise<{text: string, rewritten: number, rejected: number} | null>} null if unavailable
 */
export async function smartRewrite(text, { maxParagraphs = 12 } = {}) {
  const st = await nanoStatus();
  if (!usable(st.rewriter)) return null;
  const rw = await getRewriter();
  let rewritten = 0;
  let rejected = 0;
  let budget = maxParagraphs;
  const parts = [];
  for (const seg of splitFences(text)) {
    if (seg.code) {
      parts.push(seg.lines.join("\n"));
      continue;
    }
    const paras = seg.lines.join("\n").split(/(\n\s*\n)/);
    for (const p of paras) {
      if (budget > 0 && p.trim().length > 60 && !/^\s*[-*\d]/.test(p)) {
        budget--;
        try {
          const r = (await rw.rewrite(p)).trim();
          if (acceptRewrite(p, r)) {
            parts.push(p.match(/^\s*/)[0] + r);
            rewritten++;
            continue;
          }
          rejected++;
        } catch {
          rejected++;
        }
      }
      parts.push(p);
    }
  }
  return { text: parts.join("\n").replace(/\n{3,}/g, "\n\n"), rewritten, rejected };
}

/** Summarize earlier chat turns on-device for the handoff brief. Returns "" if unavailable. */
export async function summarizeChat(text) {
  try {
    const st = await nanoStatus();
    if (!usable(st.summarizer)) return "";
    const s = await g.Summarizer.create({
      type: "key-points",
      format: "markdown",
      length: "long",
      sharedContext: "A conversation between a user and an AI assistant. Keep decisions, requirements, facts, names and open questions.",
    });
    return (await s.summarize(text.slice(0, 20000))).trim();
  } catch {
    return "";
  }
}
