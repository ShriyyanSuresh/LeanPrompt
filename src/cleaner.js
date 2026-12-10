// LeanPrompt cleanup engine.
// Pure functions, no DOM: shared by the content script, the popup and the Node tests.
//
// Levels:
//   "lossless"   - only changes that cannot alter meaning (whitespace, invisible chars, exact repeats)
//   "standard"   - lossless + removal of content an LLM cannot use (web UI boilerplate, base64 blobs, tracking params)
//   "aggressive" - standard + tightening of filler phrases in the user's own prose (shown in a preview, never silent)
//
// Code is protected: fenced ``` blocks are only touched by the lossless rules that are safe for code
// (trailing whitespace, excess blank lines, invisible characters), and leading indentation is never changed.

export const LEVELS = ["lossless", "standard", "aggressive"];

const INVISIBLE_RE = /[​‌‍⁠﻿­]/g;
const NBSP_RE = /[   ]/g;

// Whole-line UI labels that come along when copying from web pages or chat UIs.
const BOILERPLATE_LINES = new Set(
  [
    "skip to content", "skip to main content", "skip to navigation", "jump to content",
    "accept all cookies", "accept cookies", "reject all", "cookie settings", "manage cookies", "cookie preferences",
    "advertisement", "sponsored", "ad",
    "share", "share this", "share this article", "tweet", "pin it", "email", "print",
    "subscribe", "subscribe now", "sign in", "sign up", "log in", "login", "register",
    "read more", "show more", "show less", "see more", "load more", "continue reading",
    "copy code", "copy", "copied!", "edit", "reply", "like", "back to top", "menu", "close",
    "open in app", "listen", "listen to this article", "follow", "download",
    "was this helpful?", "related articles", "you may also like", "recommended for you",
  ].map((s) => s.toLowerCase())
);

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src|ref_url|_hsenc|_hsmi|yclid|si)$/i;

// Filler phrases at the start of a sentence -> replacement (aggressive level only).
const FILLER_RULES = [
  // greetings and pleasantries that open a message
  [/^\s*(?:hi|hello|hey)(?: there)?[!,.]+\s*(?=\S)/i, ""], // "Hi!", "Hello," (not "Hello world")
  [/\bi hope (?:you(?:'re| are)|you're|this finds you) (?:doing )?(?:well|good|great)[.!]*\s*/gi, ""],
  [/\b(?:could|can|would) you (?:please |kindly )?help me (?:to )?understand\b/gi, "explain"],
  [/\bi(?:'d| would) (?:really |greatly |truly )?appreciate (?:it )?if you could (also )?(?=\w)/gi, (m, also) => (also ? "also " : "")],
  [/\b(?:could|can|would) you (?:please |kindly )?(?:help me )?(?=\w)/gi, ""],
  [/\bi was wondering if you could (?=\w)/gi, ""],
  [/\bi would (?:really )?like you to (?=\w)/gi, ""],
  [/\bi want you to (?=\w)/gi, ""],
  [/\bplease (?:kindly )?(?=\w)/gi, ""],
  [/\bkindly (?=\w)/gi, ""],
  [/\s*\bthanks?(?: you)? (?:so much |very much )?in advance[.!]*/gi, ""],
  [/\bas an ai language model,?\s*/gi, ""],
  [/\bit is (?:very |really )?important (?:to note |that you )?(?:that )?/gi, ""],
  [/\bin order to\b/gi, "to"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bat this point in time\b/gi, "now"],
  [/\bfor the purpose of\b/gi, "for"],
];

function bump(changes, rule, n = 1) {
  if (n > 0) changes[rule] = (changes[rule] || 0) + n;
}

// Split text into segments: { code: bool, text }. A fenced block includes its fence lines.
export function splitFences(text) {
  const lines = text.split("\n");
  const segs = [];
  let buf = [];
  let inCode = false;
  let fence = null;
  const flush = (code) => {
    if (buf.length) segs.push({ code, lines: buf });
    buf = [];
  };
  for (const line of lines) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (!inCode && m) {
      flush(false);
      inCode = true;
      fence = m[1][0].repeat(m[1].length);
      buf.push(line);
    } else if (inCode && m && line.trim().startsWith(fence)) {
      buf.push(line);
      flush(true);
      inCode = false;
      fence = null;
    } else {
      buf.push(line);
    }
  }
  flush(inCode); // an unclosed fence is still treated as code
  return segs;
}

function stripTracking(url, changes) {
  try {
    const u = new URL(url);
    let removed = 0;
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) {
        u.searchParams.delete(key);
        removed++;
      }
    }
    if (!removed) return url;
    bump(changes, "tracking parameters removed from links", removed);
    let out = u.toString();
    if (!url.endsWith("/") && out.endsWith("/") && u.pathname === "/" && !u.search && !u.hash) out = out.slice(0, -1);
    return out;
  } catch {
    return url;
  }
}

function looksLikeCode(line) {
  return /[{}();=<>\[\]]|^\s*(def|class|import|from|return|const|let|var|function|if|for|while)\b/.test(line);
}

function looksTabular(line) {
  return (line.match(/\S {2,}\S/g) || []).length >= 2 || line.includes("\t");
}

function cleanProseLines(lines, level, changes) {
  const out = [];
  for (let raw of lines) {
    let line = raw;

    if (level !== "lossless") {
      const t = line.trim().toLowerCase();
      if (t && BOILERPLATE_LINES.has(t)) {
        bump(changes, "web/UI boilerplate lines removed");
        continue;
      }
      // data URIs and long base64 blobs: unusable by the model, very expensive in tokens
      line = line.replace(/data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{200,}/g, (m, mime) => {
        bump(changes, "base64 blobs replaced");
        return `data:${mime};base64,[${Math.round((m.length * 3) / 4 / 1024)} KB omitted]`;
      });
      line = line.replace(/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{600,}={0,2}(?![A-Za-z0-9+/])/g, (m) => {
        if (!/[0-9]/.test(m) || !/[A-Z]/.test(m) || !/[a-z]/.test(m)) return m; // not base64-like
        bump(changes, "base64 blobs replaced");
        return `[base64 blob, ${Math.round((m.length * 3) / 4 / 1024)} KB omitted]`;
      });
      line = line.replace(/https?:\/\/[^\s<>"')\]]+/g, (url) => stripTracking(url, changes));
    }

    // collapse runs of spaces inside a prose line (never the indentation, never code or columns)
    const indent = line.match(/^[ \t]*/)[0];
    const body = line.slice(indent.length);
    if (/ {2,}/.test(body) && !looksLikeCode(body) && !looksTabular(body)) {
      const collapsed = body.replace(/ {2,}/g, " ");
      bump(changes, "extra spaces collapsed", body.length - collapsed.length > 0 ? 1 : 0);
      line = indent + collapsed;
    }

    // long decorative separators
    if (/^\s*([-=_*~─━═·•#])\1{9,}\s*$/.test(line)) {
      bump(changes, "long separator lines shortened");
      line = line.trim()[0].repeat(3);
    }

    if (level === "aggressive" && !looksLikeCode(line)) {
      let tight = line;
      for (const [re, rep] of FILLER_RULES) tight = tight.replace(re, rep);
      if (tight !== line) {
        // re-capitalise a sentence start we may have exposed
        tight = tight.replace(/(^|[.!?]\s+)([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace(/ {2,}/g, " ");
        bump(changes, "filler phrases tightened");
        line = tight;
      }
    }
    out.push(line);
  }
  return collapseRepeats(out, changes);
}

// 3+ identical consecutive non-empty lines -> one line plus a count (typical of logs).
function collapseRepeats(lines, changes) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i] && lines[i].trim() !== "") j++;
    const n = j - i;
    if (n >= 3) {
      out.push(`${lines[i]} [repeated ${n}x]`);
      bump(changes, "repeated lines collapsed", n - 1);
    } else {
      for (let k = i; k < j; k++) out.push(lines[k]);
    }
    i = j;
  }
  return out;
}

function collapseBlankLines(lines, changes) {
  const out = [];
  let blanks = 0;
  for (const l of lines) {
    if (l.trim() === "") {
      blanks++;
      if (blanks > 1) {
        bump(changes, "extra blank lines removed");
        continue;
      }
      out.push("");
    } else {
      blanks = 0;
      out.push(l);
    }
  }
  return out;
}

/**
 * Clean text for sending to an LLM.
 * @returns {{text: string, changes: Record<string, number>}}
 */
export function clean(input, level = "standard") {
  if (!LEVELS.includes(level)) level = "standard";
  const changes = {};
  let text = String(input ?? "");

  const nl = text.replace(/\r\n?/g, "\n");
  text = nl;

  const inv = text.match(INVISIBLE_RE);
  if (inv) {
    bump(changes, "invisible characters removed", inv.length);
    text = text.replace(INVISIBLE_RE, "");
  }
  const nb = text.match(NBSP_RE);
  if (nb) {
    bump(changes, "non-breaking spaces normalised", nb.length);
    text = text.replace(NBSP_RE, " ");
  }

  const segs = splitFences(text);
  const outLines = [];
  for (const seg of segs) {
    let lines = seg.lines.map((l) => {
      const t = l.replace(/[ \t]+$/, "");
      if (t.length !== l.length) bump(changes, "trailing whitespace trimmed");
      return t;
    });
    if (!seg.code) lines = cleanProseLines(lines, level, changes);
    outLines.push(...lines);
  }

  let out = collapseBlankLines(outLines, changes).join("\n");
  const trimmed = out.replace(/^\n+/, "").replace(/\n+$/, "");
  out = trimmed;

  return { text: out, changes };
}

/** Human-readable summary of a changes object, biggest first. */
export function summarize(changes) {
  return Object.entries(changes)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${v} ${v === 1 ? k.replace(/\b(phrases|lines|blobs|characters|spaces|parameters)\b/, (w) => w.slice(0, -1)) : k}`);
}
