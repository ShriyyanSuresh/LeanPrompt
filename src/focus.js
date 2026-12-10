// Focus mode: keep only the parts of a long paste that are relevant to the user's question.
// Pure lexical ranking (BM25) so it runs instantly and offline. Lossy by design: only used
// from the preview, never silently.
import { splitFences } from "./cleaner.js";

const STOP = new Set(
  ("a an the and or but if then else of to in on at for from by with without about into over under is are was were be been being " +
    "do does did done have has had i you he she it we they me my your our their this that these those there here what which who whom " +
    "why how when where can could should would will shall may might must not no yes so as than too very just also only please help " +
    "explain tell show give make want need like get got its it's im i'm dont don't doesnt doesn't")
    .split(/\s+/)
);

/** Words for ranking: lowercase, split identifiers (camelCase, snake_case, dotted), drop stopwords. */
export function terms(text) {
  const out = [];
  const raw = String(text).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  for (const w of raw.split(/[^a-z0-9]+/)) {
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w); // light stemming
  }
  return out;
}

/** Split context into rankable chunks. Code fences stay whole; prose splits on blank lines;
 *  very long blocks (logs) split into windows of `windowLines` lines. */
export function chunk(text, windowLines = 8) {
  const chunks = [];
  for (const seg of splitFences(text)) {
    if (seg.code) {
      chunks.push({ text: seg.lines.join("\n"), code: true });
      continue;
    }
    let para = [];
    const flush = () => {
      if (!para.length) return;
      for (let i = 0; i < para.length; i += windowLines) chunks.push({ text: para.slice(i, i + windowLines).join("\n"), code: false });
      para = [];
    };
    for (const line of seg.lines) {
      if (line.trim() === "") flush();
      else {
        if (/^#{1,6}\s/.test(line)) flush(); // markdown headings start a new section
        para.push(line);
      }
    }
    flush();
  }
  return chunks.filter((c) => c.text.trim());
}

function bm25Scores(chunks, query, k1 = 1.4, b = 0.75) {
  const docs = chunks.map((c) => terms(c.text));
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.length, 0) / Math.max(1, N) || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
  const q = [...new Set(terms(query))];
  return docs.map((d) => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) || 0) + 1);
    let s = 0;
    for (const t of q) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      s += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgdl));
    }
    return s;
  });
}

const SIGNAL_RE = /\b(error|exception|fail(ed|ure)?|fatal|panic|traceback|warn(ing)?|denied|timeout|refused|undefined|null|nan|cannot|unable|invalid)\b/i;

/**
 * Keep the chunks most relevant to `question`, in original order.
 * @param {string} context  the long pasted material
 * @param {string} question what the user wants to know
 * @param {object} opts     keepRatio: fraction of chunks to keep (min 3); minChunks
 * @returns {{text: string, kept: number, total: number, omittedLines: number}}
 */
export function focus(context, question, { keepRatio = 0.35, minChunks = 3 } = {}) {
  const chunks = chunk(context);
  const total = chunks.length;
  if (total <= minChunks || !terms(question).length) {
    return { text: context, kept: total, total, omittedLines: 0 };
  }
  const scores = bm25Scores(chunks, question);
  // small boosts: error-looking lines matter for debugging questions; first chunk gives orientation
  chunks.forEach((c, i) => {
    if (SIGNAL_RE.test(c.text)) scores[i] += 0.6;
  });
  scores[0] += 0.4;

  const keepN = Math.max(minChunks, Math.ceil(total * keepRatio));
  const ranked = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
  const keep = new Set(ranked.slice(0, keepN).filter(([s]) => s > 0).map(([, i]) => i));
  keep.add(0);

  const out = [];
  let gap = 0;
  let omittedLines = 0;
  chunks.forEach((c, i) => {
    if (keep.has(i)) {
      if (gap) out.push(`[… ${gap} line${gap === 1 ? "" : "s"} omitted by LeanPrompt Focus …]`);
      gap = 0;
      out.push(c.text);
    } else {
      const n = c.text.split("\n").length;
      gap += n;
      omittedLines += n;
    }
  });
  if (gap) out.push(`[… ${gap} line${gap === 1 ? "" : "s"} omitted by LeanPrompt Focus …]`);
  return { text: out.join("\n\n"), kept: keep.size, total, omittedLines };
}

/**
 * Split an editor draft into (question, context): the user's own short request vs. the pasted bulk.
 * Heuristic: the question is the shortest-paragraph block that contains "?" or an imperative,
 * preferring the first or last paragraph; everything else is context.
 */
export function splitQuestion(draft) {
  const text = String(draft);
  // Prefer paragraph blocks; rich chat editors often drop blank lines, so fall back to lines.
  let parts = text.split(/\n\s*\n/);
  let sep = "\n\n";
  if (parts.length < 2) {
    parts = text.split("\n");
    sep = "\n";
  }
  if (parts.length < 2) return { question: "", context: text };
  const cand = [0, parts.length - 1]
    .map((i) => ({ i, p: parts[i].trim() }))
    .filter(({ p }) => p.length > 0 && p.length < 600 && !p.startsWith("```") && !/^#{1,6}\s/.test(p));
  cand.sort((a, b) => Number(/\?/.test(b.p)) - Number(/\?/.test(a.p)) || a.p.length - b.p.length);
  // A question typed right under (or above) a paste often shares its paragraph: rich editors join
  // them with a single line break. If no whole paragraph is a question, try the first/last line.
  if (sep === "\n\n" && (!cand.length || !/\?/.test(cand[0].p))) {
    const lines = text.split("\n");
    for (const li of [lines.length - 1, 0]) {
      const line = lines[li].trim();
      if (line.length > 0 && line.length < 300 && /\?/.test(line) && !/^#{1,6}\s/.test(line) && !line.startsWith("```")) {
        return {
          question: line,
          context: lines.filter((_, i) => i !== li).join("\n").trim(),
          questionFirst: li === 0,
        };
      }
    }
  }
  if (!cand.length) return { question: "", context: text };
  const qi = cand[0].i;
  return {
    question: parts[qi].trim(),
    context: parts.filter((_, i) => i !== qi).join(sep),
    questionFirst: qi === 0,
  };
}
