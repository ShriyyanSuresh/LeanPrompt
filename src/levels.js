// One place that turns a draft into its trimmed version for a given level.
// Used by the extension's preview and by the evaluation, so the eval measures exactly what ships.
import { clean, summarize } from "./cleaner.js";
import { focus, splitQuestion } from "./focus.js";

export const RULE_LEVELS = ["lossless", "standard", "aggressive", "focus"];

/**
 * @param {string} original  the full draft
 * @param {string} level     lossless | standard | aggressive | focus
 * @param {object} opts      focusQuestion (optional override), keepRatio
 * @returns {{text: string, notes: string[], question?: string}}
 */
export function applyLevel(original, level, { focusQuestion = "", keepRatio = 0.35 } = {}) {
  if (level !== "focus") {
    const res = clean(original, level);
    return { text: res.text, notes: summarize(res.changes) };
  }
  const auto = splitQuestion(original);
  const userQ = focusQuestion.trim();
  const question = userQ || auto.question;
  if (!question) return { text: original, notes: ["Type what you want to know in “Focus on” to use Focus."] };
  // If the detected question is part of the draft, keep it verbatim and focus the rest around it.
  const qInDraft = auto.question && original.includes(auto.question) && (!userQ || userQ === auto.question);
  const context = qInDraft ? auto.context : original;
  const f = focus(clean(context, "standard").text, question, { keepRatio });
  const text = qInDraft ? (auto.questionFirst ? `${auto.question}\n\n${f.text}` : `${f.text}\n\n${auto.question}`) : f.text;
  const notes =
    f.total > f.kept
      ? [`kept ${f.kept} of ${f.total} sections most relevant to “${question.slice(0, 80)}”`, `${f.omittedLines} lines omitted`]
      : ["Text is too short to focus — nothing omitted."];
  return { text, notes, question };
}

// Is a trim worth offering? Short, already-lean prompts ("Explain AI to me") save nothing,
// so the Trim button should not appear for them. A trim is worth it when it saves at least
// `bigSaved` tokens, or at least `minSaved` tokens and `minPct`% of the draft.
// Focus is considered for longer drafts that contain a question.
export const WORTH = { minSaved: 3, minPct: 10, bigSaved: 50, focusMinTokens: 400 };

export function isWorth(before, saved) {
  if (!before || saved <= 0) return false;
  return saved >= WORTH.bigSaved || (saved >= WORTH.minSaved && (saved / before) * 100 >= WORTH.minPct);
}

export function trimWorth(text, count, { keepRatio = 0.35 } = {}) {
  const before = text && text.trim() ? count(text) : 0;
  if (!before) return { worth: false, saved: 0, pct: 0, level: null, before: 0 };
  let best = { saved: before - count(applyLevel(text, "aggressive").text), level: "aggressive" };
  if (before >= WORTH.focusMinTokens) {
    const f = applyLevel(text, "focus", { keepRatio });
    if (f.question) {
      const saved = before - count(f.text);
      if (saved > best.saved) best = { saved, level: "focus" };
    }
  }
  const pct = Math.round((best.saved / before) * 100);
  const worth = isWorth(before, best.saved);
  return { worth, saved: Math.max(0, best.saved), pct: Math.max(0, pct), level: best.level, before };
}
