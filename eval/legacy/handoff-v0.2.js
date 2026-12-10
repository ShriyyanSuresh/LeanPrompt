// Build a condensed "handoff brief" from a long chat so it can continue in a fresh chat.
// Long chats are expensive because the whole history is re-sent on every turn.
// Extractive by default (instant, offline); an on-device summary can replace the middle part.
import { clean } from "../../src/cleaner.js";

const firstSentences = (text, maxChars) => {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= maxChars) return t;
  const cut = t.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return (end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "")) + " …";
};

// Headings and the first line of bullets/numbered items: the skeleton of an assistant answer.
function skeleton(text, maxChars) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const keep = [];
  for (const l of lines) {
    if (l.startsWith("```")) break; // code is handled separately
    if (/^(#{1,6}\s|[-*•]\s|\d+[.)]\s)/.test(l)) keep.push(l.replace(/^#{1,6}\s/, "").slice(0, 160));
  }
  // Lead sentence = first plain line (headings and bullets are already in `keep`).
  const lead = lines.find((l) => !l.startsWith("```") && !/^(#{1,6}\s|[-*•]\s|\d+[.)]\s)/.test(l)) || "";
  const head = firstSentences(lead, 220);
  if (!head) return (keep.join("; ") || firstSentences(text, maxChars)).slice(0, maxChars);
  const body = keep.length ? head + " | " + keep.join("; ") : firstSentences(text, maxChars);
  return body.length > maxChars ? body.slice(0, maxChars).replace(/\s+\S*$/, "") + " …" : body;
}

function lastCodeBlock(text) {
  const m = [...text.matchAll(/```[\s\S]*?```/g)];
  return m.length ? m[m.length - 1][0] : "";
}

/**
 * @param {{role: "user"|"assistant", text: string}[]} messages  oldest first
 * @param {object} opts recentTurns: how many final messages to keep verbatim;
 *                      summary: optional on-device summary replacing the condensed middle
 * @returns {string} the brief to paste into a new chat
 */
export function buildHandoff(messages, { recentTurns = 2, summary = "", userChars = 400, assistantChars = 350 } = {}) {
  const msgs = messages.filter((m) => m.text && m.text.trim());
  if (!msgs.length) return "";
  const recent = msgs.slice(-recentTurns);
  const earlier = msgs.slice(0, Math.max(0, msgs.length - recentTurns));
  const goal = msgs.find((m) => m.role === "user");

  const out = [];
  out.push("I'm continuing an earlier conversation in a new chat. Here is the condensed context — please use it and continue.");
  if (goal) out.push(`\nOriginal goal: ${firstSentences(goal.text, 300)}`);

  if (earlier.length) {
    out.push("\nEarlier conversation (condensed):");
    if (summary) {
      out.push(summary.trim());
    } else {
      for (const m of earlier) {
        if (m.role === "user") out.push(`- Me: ${firstSentences(m.text, userChars)}`);
        else out.push(`  - You: ${skeleton(m.text, assistantChars)}`);
      }
    }
    const code = [...earlier].reverse().map((m) => lastCodeBlock(m.text)).find(Boolean);
    if (code && !recent.some((m) => m.text.includes(code))) {
      out.push("\nLatest code from earlier in the chat:");
      out.push(code);
    }
  }

  out.push("\nMost recent exchange (verbatim):");
  for (const m of recent) out.push(`${m.role === "user" ? "Me" : "You"}:\n${m.text.trim()}\n`);
  return clean(out.join("\n"), "lossless").text;
}
