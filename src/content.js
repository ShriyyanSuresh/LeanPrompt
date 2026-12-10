// LeanPrompt content script (v0.4)
// - token badge with a whole-chat meter and the tokens saved in this chat
// - site check: notices when a site changes its layout and LeanPrompt can no longer read it
// - paste cleanup with Undo
// - Trim preview: Lossless / Standard / Aggressive / Focus / Smart (on-device AI)
// - "Continue in a new chat" handoff for long conversations
// Runs on chatgpt.com, claude.ai and gemini.google.com. Everything happens locally.
import { clean, summarize } from "./cleaner.js";
import { splitQuestion } from "./focus.js";
import { applyLevel, trimWorth, isWorth } from "./levels.js";
import { buildHandoff } from "./handoff.js";
import { smartRewrite, summarizeChat, nanoStatus } from "./nano.js";
import { siteFor, readConversation, pageKind, diagnose } from "./sites.js";
import { count, loadTokenizer, isExact } from "./tokenize.js";
import { getSettings, saveSettings, recordSaving, undoSaving, setHealth } from "./settings.js";

const HOST = location.hostname.replace(/^www\./, "");
const SITE = siteFor(HOST);
const EDITOR_SELECTORS = [
  "#prompt-textarea", // ChatGPT before Dec 2026
  'div.ProseMirror[contenteditable="true"]', // ChatGPT (Dec 2026) and Claude
  'rich-textarea div[contenteditable="true"]', // Gemini
  'div.ql-editor[contenteditable="true"]',
  "main textarea",
];
const PENDING_KEY = "pendingHandoff";
const SITE_NAMES = { "chatgpt.com": "ChatGPT", "chat.openai.com": "ChatGPT", "claude.ai": "Claude", "gemini.google.com": "Gemini" };
const SITE_NAME = SITE_NAMES[HOST] || HOST;
const VERSION = (() => {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return "dev";
  }
})();

let settings = null;
let editor = null;
let reentrant = false; // true while we dispatch our own synthetic paste
let nano = { rewriter: "unavailable", summarizer: "unavailable" };

// ---------- helpers ----------

const fmt = (n) => n.toLocaleString("en-US");
const kfmt = (n) => (n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + "k" : fmt(n));
const pct = (a, b) => (a > 0 ? Math.round(((a - b) / a) * 100) : 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nanoUsable = (s) => s === "available" || s === "downloadable" || s === "downloading";

function isEditable(el) {
  return el && (el.tagName === "TEXTAREA" || el.isContentEditable);
}

// Code blocks in answers can be editable (ChatGPT renders them with CodeMirror).
// They are not the chat box: never clean pastes into them or count them as the prompt.
const CODE_EDITOR = ".cm-editor, [data-code-block], pre";
function composerFrom(target) {
  if (!(target instanceof Element) || target.closest(CODE_EDITOR) || target.closest("#leanprompt-root")) return null;
  return target.closest('[contenteditable="true"]') || (target.tagName === "TEXTAREA" ? target : null);
}

function findEditor() {
  for (const sel of EDITOR_SELECTORS) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el.closest('[contenteditable="true"]') || el;
  }
  const a = document.activeElement;
  return isEditable(a) && !a.closest(CODE_EDITOR) ? a.closest('[contenteditable="true"]') || a : null;
}

// Plain-text view of the editor that round-trips with a plain-text paste:
// rich editors (ProseMirror, Quill) store one <p> per line, so join blocks with a single "\n".
const BLOCK_RE = /^(P|DIV|PRE|H[1-6]|LI|UL|OL|BLOCKQUOTE)$/;
function editorText(el) {
  if (!el) return "";
  if (el.tagName === "TEXTAREA") return el.value;
  const blocks = [...el.children];
  if (blocks.length && blocks.every((b) => BLOCK_RE.test(b.tagName))) {
    return blocks.map((b) => (b.tagName === "PRE" ? b.textContent : b.innerText).replace(/\n$/, "")).join("\n");
  }
  return el.innerText.replace(/\n$/, "");
}

// Insert text at the current selection the way the site's editor expects.
// Rich editors (ProseMirror/TipTap, Quill) accept a synthetic paste and call preventDefault on it;
// some apply the change a moment later, so we trust the "handled" signal rather than an instant DOM diff.
async function insertText(el, text) {
  el.focus();
  if (el.tagName === "TEXTAREA") {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    const { selectionStart: s, selectionEnd: e, value } = el;
    setter.call(el, value.slice(0, s) + text + value.slice(e));
    el.selectionStart = el.selectionEnd = s + text.length;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  let handled = false;
  try {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    reentrant = true;
    handled = !el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  } finally {
    reentrant = false;
  }
  if (!handled) document.execCommand("insertText", false, text);
  await sleep(60); // let the editor finish rendering before anyone reads it back
  return true;
}

function selectAll(el) {
  el.focus();
  if (el.tagName === "TEXTAREA") return el.select();
  const r = document.createRange();
  r.selectNodeContents(el);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

// Rich editors pick up DOM selection changes asynchronously (selectionchange),
// so wait until the editor has seen the select-all before inserting.
function nextSelectionChange(timeout = 150) {
  return new Promise((resolve) => {
    const done = () => {
      document.removeEventListener("selectionchange", done);
      clearTimeout(t);
      setTimeout(resolve, 0);
    };
    const t = setTimeout(done, timeout);
    document.addEventListener("selectionchange", done);
  });
}

async function replaceAll(el, text) {
  const waiting = nextSelectionChange();
  selectAll(el);
  if (el.tagName !== "TEXTAREA") await waiting;
  await insertText(el, text);
}

// ---------- UI (inside a shadow root so site CSS can't interfere) ----------

const host = document.createElement("div");
host.id = "leanprompt-root";
host.style.cssText = "all: initial; position: fixed; z-index: 2147483646; top: 0; left: 0;";
const root = host.attachShadow({ mode: "open" });
root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  button { cursor: pointer; border: 0; border-radius: 999px; font-size: 12px; }
  .badge { position: fixed; display: none; align-items: center; gap: 6px; padding: 4px 5px 4px 10px;
    background: #111827; color: #f9fafb; border-radius: 999px; font-size: 12px; line-height: 1;
    box-shadow: 0 2px 8px rgba(0,0,0,.25); user-select: none; }
  .badge b { font-weight: 600; font-variant-numeric: tabular-nums; }
  .badge .chat { color: #9ca3af; display: none; }
  .badge .chat.warn { color: #fbbf24; }
  .badge .saved { color: #34d399; display: none; }
  .badge button { background: #10b981; color: #052e1f; padding: 4px 10px; font-weight: 600; }
  .badge button:hover { background: #34d399; }
  .badge button.newchat { background: #fbbf24; color: #3b2300; display: none; }
  .toast { position: fixed; right: 20px; bottom: 20px; max-width: 400px; display: none; padding: 12px 14px;
    background: #111827; color: #f9fafb; border-radius: 12px; font-size: 13px; line-height: 1.4; box-shadow: 0 8px 24px rgba(0,0,0,.3); }
  .toast .row { display: flex; gap: 8px; margin-top: 8px; }
  .toast button { background: #374151; color: #f9fafb; padding: 5px 12px; }
  .toast button.primary { background: #10b981; color: #052e1f; font-weight: 600; }
  .toast small { color: #9ca3af; display: block; margin-top: 4px; }
  .overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: none; align-items: center; justify-content: center; }
  .modal { width: min(960px, 94vw); max-height: 88vh; display: flex; flex-direction: column; background: #fff; color: #111827;
    border-radius: 14px; box-shadow: 0 20px 50px rgba(0,0,0,.35); overflow: hidden; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid #e5e7eb; flex-wrap: wrap; }
  .head h2 { margin: 0; font-size: 16px; }
  .levels { display: flex; gap: 6px; flex-wrap: wrap; }
  .levels button { background: #f3f4f6; color: #111827; padding: 6px 12px; }
  .levels button.on { background: #111827; color: #fff; }
  .levels button[hidden] { display: none; }
  .focusq { display: none; gap: 8px; align-items: center; padding: 10px 18px 0; font-size: 13px; }
  .focusq input { flex: 1; font: inherit; padding: 6px 10px; border: 1px solid #d1d5db; border-radius: 8px; }
  .stats { padding: 10px 18px; font-size: 13px; color: #374151; display: flex; gap: 18px; flex-wrap: wrap; }
  .stats b { color: #047857; }
  .changes { padding: 0 18px 8px; font-size: 12px; color: #6b7280; min-height: 16px; }
  .panes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 0 18px; min-height: 0; flex: 1; }
  .pane { display: flex; flex-direction: column; min-height: 0; }
  .pane label { font-size: 12px; color: #6b7280; margin: 4px 0; }
  .pane pre { margin: 0; flex: 1; overflow: auto; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px;
    padding: 10px; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word; max-height: 46vh; }
  .foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 14px 18px; border-top: 1px solid #e5e7eb; margin-top: 12px; }
  .foot .left { font-size: 11px; color: #9ca3af; max-width: 55%; }
  .foot .btns { display: flex; gap: 8px; }
  .foot button { padding: 8px 16px; font-size: 13px; background: #f3f4f6; color: #111827; }
  .foot button.primary { background: #10b981; color: #052e1f; font-weight: 600; }
  .foot button:disabled { opacity: .5; cursor: default; }
  .opt { font-size: 12px; color: #374151; display: flex; gap: 6px; align-items: center; }
  .opt select { font: inherit; padding: 2px 4px; border: 1px solid #d1d5db; border-radius: 6px; }
  .hopts { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
  .hpanes { grid-template-columns: minmax(200px, 1fr) 2fr; }
  .pins { flex: 1; overflow: auto; max-height: 46vh; border: 1px solid #e5e7eb; border-radius: 8px; background: #f9fafb; }
  .pins label { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-bottom: 1px solid #eef0f3; font-size: 12px; line-height: 1.35; color: #374151; cursor: pointer; margin: 0; }
  .pins label:hover { background: #f3f4f6; }
  .pins label.recent { color: #9ca3af; cursor: default; }
  .pins .who { font-weight: 600; min-width: 30px; color: #111827; }
  .pins .tok { margin-left: auto; color: #9ca3af; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pins .empty { padding: 10px; font-size: 12px; color: #9ca3af; }
  textarea.brief { flex: 1; min-height: 46vh; max-height: 46vh; resize: none; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px;
    padding: 10px; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; color: #111827; }
  @media (max-width: 720px) { .hpanes { grid-template-columns: 1fr; } .pins { max-height: 20vh; } textarea.brief { min-height: 30vh; } }
</style>
<div class="badge"><span>≈ <b class="count">0</b> tokens</span><span class="chat"></span><span class="saved" title="Tokens LeanPrompt saved in this chat (this tab)"></span><button class="newchat" title="Continue this long chat in a new one with a condensed summary">New chat</button><button class="trim" title="Preview a leaner version (Alt+Shift+L)">Trim</button></div>
<div class="toast"><div class="msg"></div><small class="detail"></small><div class="row"><button class="undo">Undo</button><button class="primary ok">OK</button></div></div>
<div class="overlay trimview">
  <div class="modal" role="dialog" aria-label="LeanPrompt preview">
    <div class="head"><h2>LeanPrompt preview</h2>
      <div class="levels">
        <button data-level="lossless" title="Only changes that cannot alter meaning">Lossless</button>
        <button data-level="standard" title="Also removes web/UI boilerplate, base64 blobs, tracking params">Standard</button>
        <button data-level="aggressive" title="Also tightens filler phrases in your own wording">Aggressive</button>
        <button data-level="focus" title="Keep only the parts of a long paste relevant to your question">Focus</button>
        <button data-level="smart" title="Rewrite your wording more concisely with on-device AI (Gemini Nano)" hidden>Smart ✦</button>
      </div>
    </div>
    <div class="focusq"><span>Focus on:</span><input class="fq" placeholder="What do you want to know from the pasted text?"></div>
    <div class="stats"></div>
    <div class="changes"></div>
    <div class="panes">
      <div class="pane"><label>Before</label><pre class="before"></pre></div>
      <div class="pane"><label>After</label><pre class="after"></pre></div>
    </div>
    <div class="foot"><span class="left note"></span><div class="btns"><button class="cancel">Cancel</button><button class="primary apply">Apply</button></div></div>
  </div>
</div>
<div class="overlay handoffview">
  <div class="modal" role="dialog" aria-label="Continue in a new chat">
    <div class="head"><h2>Continue in a new chat</h2>
      <div class="hopts">
        <label class="opt">Keep last <select class="hrecent"><option value="1">1</option><option value="2" selected>2</option><option value="4">4</option><option value="6">6</option></select> messages word for word</label>
        <label class="opt hsum-wrap" hidden><input type="checkbox" class="hsum"> Summarize with on-device AI</label>
      </div>
    </div>
    <div class="stats hstats"></div>
    <div class="changes">Keeps your messages, the facts and decisions from each answer, the latest version of every code block, anything you pin, and the last messages word for word.</div>
    <div class="panes hpanes">
      <div class="pane"><label>Pin messages to keep word for word</label><div class="pins"></div></div>
      <div class="pane"><label>Brief to paste into the new chat <span class="edited" hidden>· edited</span></label><textarea class="brief" spellcheck="false"></textarea></div>
    </div>
    <div class="foot"><span class="left">Nothing is sent automatically — you review it in the new chat before sending. You can edit the brief here first.</span><div class="btns"><button class="hcancel">Cancel</button><button class="hcopy">Copy</button><button class="primary hopen">Open new chat &amp; paste</button></div></div>
  </div>
</div>`;

const $ = (s) => root.querySelector(s);
const badge = $(".badge");
const toast = $(".toast");
const trimView = $(".trimview");
const handoffView = $(".handoffview");

// ---------- tokens saved in this chat ----------
// Kept in page memory only (never stored), keyed by the chat's URL path.
const chatSaved = new Map();
let currentPath = location.pathname;

function savedHere() {
  return chatSaved.get(location.pathname) || 0;
}
function addSavedHere(tokens) {
  if (tokens !== 0) chatSaved.set(location.pathname, Math.max(0, savedHere() + tokens));
}
// A fresh chat gets its own URL once the first message is sent: carry its savings across.
// The sites show the sent message before the URL changes, so go by the page kind, not by messages.
// ChatGPT (Dec 2026) goes "/" -> "/c/local-chatgpt:<tmp>" -> "/c/<id>", so keep following the
// chain for a short while after the first move.
let carriedAt = 0;
function trackPath() {
  if (location.pathname === currentPath) return;
  const from = currentPath;
  currentPath = location.pathname;
  const leavingFresh = pageKind(HOST, from) === "new" || Date.now() - carriedAt < 20000;
  const fresh = leavingFresh && pageKind(HOST, currentPath) === "conversation";
  if (fresh && chatSaved.has(from) && !chatSaved.has(currentPath)) {
    chatSaved.set(currentPath, chatSaved.get(from));
    chatSaved.delete(from);
    carriedAt = Date.now();
  } else carriedAt = 0;
}

// ---------- badge + chat meter ----------

let countTimer = 0;
function scheduleCount() {
  clearTimeout(countTimer);
  countTimer = setTimeout(updateBadge, 200);
}

const msgCache = new Map(); // text -> tokens
function conversationTokens() {
  const msgs = readConversation(HOST);
  let total = 0;
  for (const m of msgs) {
    let n = msgCache.get(m.text);
    if (n === undefined) {
      n = count(m.text);
      if (isExact()) msgCache.set(m.text, n);
    }
    total += n;
  }
  return { total, messages: msgs.length };
}

// Only offer Trim when it would actually save something (cached per draft text).
let worthCache = { key: "", value: null };
function draftWorth(text) {
  const key = (isExact() ? "x" : "a") + text;
  if (worthCache.key !== key) worthCache = { key, value: trimWorth(text, count, { keepRatio: settings?.focusKeepRatio || 0.35 }) };
  return worthCache.value;
}

let chatInfo = { total: 0, messages: 0 };
function updateBadge() {
  if (!settings?.showBadge || !editor || !editor.isConnected) {
    badge.style.display = "none";
    return;
  }
  const text = editorText(editor);
  const n = text.trim() ? count(text) : 0;
  $(".count").textContent = fmt(n);
  const chat = $(".chat");
  const warn = chatInfo.total >= (settings.chatWarnTokens || 20000);
  if (chatInfo.messages > 0) {
    chat.style.display = "inline";
    chat.textContent = `· chat ${kfmt(chatInfo.total)}`;
    chat.classList.toggle("warn", warn);
    chat.title = `${fmt(chatInfo.total)} tokens in ${chatInfo.messages} messages are re-sent with every new message`;
  } else chat.style.display = "none";
  const saved = $(".saved");
  const here = savedHere();
  saved.style.display = here > 0 ? "inline" : "none";
  saved.textContent = here > 0 ? `· saved ${kfmt(here)}` : "";
  $(".newchat").style.display = warn && SITE ? "inline-block" : "none";
  const worth = n > 0 ? draftWorth(text) : null;
  const trimBtn = $(".trim");
  trimBtn.style.display = worth?.worth ? "inline-block" : "none";
  if (worth?.worth) trimBtn.title = `Preview a leaner version: about ${fmt(worth.saved)} fewer tokens (−${worth.pct}%) · Alt+Shift+L`;
  const show = n > 0 || warn;
  badge.style.display = show ? "flex" : "none";
  if (!show) return;
  const r = editor.getBoundingClientRect();
  const width = badge.offsetWidth || 200;
  badge.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, r.right - width))}px`;
  // Prefer just above the editor; if that's off-screen use below it; always keep it in the viewport.
  let top = r.top - 34;
  if (top < 8) top = Math.min(r.bottom + 6, innerHeight - 40);
  badge.style.top = `${Math.max(8, Math.min(innerHeight - 40, top))}px`;
}

setInterval(() => {
  trackPath();
  if (!settings?.showBadge || document.hidden) return;
  const next = conversationTokens();
  if (next.total !== chatInfo.total || next.messages !== chatInfo.messages) {
    chatInfo = next;
    scheduleCount();
  }
}, 2500);

for (const b of [".trim", ".newchat"]) $(b).addEventListener("mousedown", (e) => e.preventDefault());
$(".trim").addEventListener("click", () => openPreview());
$(".newchat").addEventListener("click", () => openHandoff());

// ---------- toast ----------

let toastTimer = 0;
let undoState = null;

function showToast(msg, detail, undo) {
  $(".msg").textContent = msg;
  $(".detail").textContent = detail || "";
  $(".undo").style.display = undo ? "" : "none";
  undoState = undo || null;
  toast.style.display = "block";
  clearTimeout(toastTimer);
  toastMs = undo ? 20000 : 10000; // give people time to reach Undo
  toastTimer = setTimeout(hideToast, toastMs);
}
let toastMs = 10000;
// Hovering the notice keeps it open.
toast.addEventListener("mouseenter", () => clearTimeout(toastTimer));
toast.addEventListener("mouseleave", () => {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 4000);
});
function hideToast() {
  toast.style.display = "none";
  undoState = null;
}
$(".ok").addEventListener("click", hideToast);
// Toast buttons must not steal keyboard focus from the chat box.
for (const b of [".ok", ".undo"]) $(b).addEventListener("mousedown", (e) => e.preventDefault());
$(".undo").addEventListener("click", async () => {
  if (!undoState) return hideToast();
  const { el, original, prior, post, saved, kind } = undoState;
  if (editorText(el) !== post) {
    showToast("LeanPrompt: the text changed since then, so use Ctrl+Z to undo instead.");
    return;
  }
  // Locate what our insert changed by diffing the editor text before and after it.
  let a = 0;
  while (a < prior.length && a < post.length && prior[a] === post[a]) a++;
  let b = 0;
  while (b < prior.length - a && b < post.length - a && prior[prior.length - 1 - b] === post[post.length - 1 - b]) b++;
  await replaceAll(el, post.slice(0, a) + original + post.slice(post.length - b));
  if (saved > 0) {
    undoSaving(HOST, saved, kind);
    addSavedHere(-saved);
  }
  hideToast();
  scheduleCount();
});

// ---------- paste interception ----------

document.addEventListener(
  "paste",
  (e) => {
    if (reentrant || !settings?.autoCleanPaste) return;
    const el = composerFrom(e.target);
    if (!el) return;
    const original = e.clipboardData?.getData("text/plain") || "";
    if (original.length < settings.minPasteChars) return;
    if (e.clipboardData.types.includes("Files")) return; // leave file/image pastes alone

    const level = settings.pasteLevel === "lossless" ? "lossless" : "standard"; // pastes are never reworded
    const res = clean(original, level);
    const changes = res.changes;
    // Keep a line break the paste starts or ends with, so it doesn't run into the text around it.
    const cleaned = (/^\r?\n/.test(original) ? "\n" : "") + res.text + (/\r?\n$/.test(original) && !res.text.endsWith("\n") ? "\n" : "");
    const before = count(original);
    const after = count(cleaned);
    const saved = before - after;
    if (saved < 10 && pct(before, after) < 5) return; // not worth interrupting

    e.preventDefault();
    e.stopImmediatePropagation();
    editor = el;
    (async () => {
      const prior = editorText(el);
      await insertText(el, cleaned);
      const post = editorText(el);
      recordSaving(HOST, saved, "paste");
      addSavedHere(saved);
      showToast(
        `LeanPrompt trimmed your paste: ${fmt(before)} → ${fmt(after)} tokens (−${pct(before, after)}%)`,
        summarize(changes).slice(0, 3).join(" · "),
        { el, original, prior, post, saved, kind: "paste" }
      );
      scheduleCount();
    })();
  },
  true
);

// ---------- Trim preview ----------

let previewLevel = "aggressive";
let previewResult = null;
let renderSeq = 0;

async function computeLevel(original, level) {
  if (level === "smart") {
    const base = clean(original, "aggressive");
    const r = await smartRewrite(base.text);
    if (!r) return { text: base.text, notes: ["On-device AI is not available on this computer; showing Aggressive."] };
    return { text: r.text, notes: [...summarize(base.changes), `${r.rewritten} paragraph(s) rewritten on-device`, r.rejected ? `${r.rejected} rewrite(s) rejected for dropping facts` : ""].filter(Boolean) };
  }
  return applyLevel(original, level, { focusQuestion: $(".fq").value, keepRatio: settings.focusKeepRatio || 0.35 });
}

async function renderPreview() {
  const seq = ++renderSeq;
  const original = editorText(editor);
  root.querySelectorAll(".levels button").forEach((b) => b.classList.toggle("on", b.dataset.level === previewLevel));
  $(".focusq").style.display = previewLevel === "focus" ? "flex" : "none";
  if (previewLevel === "focus" && !$(".fq").value) $(".fq").value = splitQuestion(original).question;
  $(".before").textContent = original;
  if (previewLevel === "smart") {
    $(".after").textContent = "Rewriting on your device…";
    $(".apply").disabled = true;
  }
  const res = await computeLevel(original, previewLevel);
  if (seq !== renderSeq) return; // a newer render started
  const before = count(original);
  const after = count(res.text);
  previewResult = { original, cleaned: res.text, before, after };
  $(".stats").innerHTML = `<span>Before: <strong>${fmt(before)}</strong> tokens</span><span>After: <strong>${fmt(after)}</strong> tokens</span><span>Saved: <b>${fmt(before - after)} (−${pct(before, after)}%)</b></span>`;
  $(".changes").textContent = res.notes.length ? "Changes: " + res.notes.join(" · ") : "Nothing to trim at this level.";
  $(".after").textContent = res.text;
  $(".apply").disabled = res.text === original;
  $(".note").textContent =
    (isExact() ? "GPT-4o tokenizer; Claude/Gemini counts are close approximations." : "Estimated counts (tokenizer loading).") +
    (previewLevel === "focus" ? " Focus omits text — check the After pane." : " Code blocks are never reworded.");
}

async function openPreview() {
  editor = editor && editor.isConnected ? editor : findEditor();
  if (!editor || !editorText(editor).trim()) {
    showToast("LeanPrompt: type or paste a prompt first, then press Trim.");
    return;
  }
  await loadTokenizer();
  const worth = draftWorth(editorText(editor));
  if (!worth.worth) {
    showToast("This prompt is already lean — trimming wouldn't save tokens.", "The Trim button only appears when there's something worth trimming.");
    return;
  }
  previewLevel = settings?.optimizeLevel || "aggressive";
  if (previewLevel === "smart" && !nanoUsable(nano.rewriter)) previewLevel = "aggressive";
  // Open on a level that actually saves something: the remembered level if it does, otherwise the best one.
  if (previewLevel !== "smart") {
    const draft = editorText(editor);
    const before = count(draft);
    const saved = before - count(applyLevel(draft, previewLevel, { keepRatio: settings.focusKeepRatio || 0.35 }).text);
    if (!isWorth(before, saved)) previewLevel = worth.level;
  }
  $(".fq").value = "";
  trimView.style.display = "flex";
  renderPreview();
}
function closePreview() {
  trimView.style.display = "none";
  editor?.focus();
}

root.querySelectorAll(".levels button").forEach((b) =>
  b.addEventListener("click", () => {
    previewLevel = b.dataset.level;
    saveSettings({ optimizeLevel: previewLevel }).then((s) => (settings = s));
    renderPreview();
  })
);
let fqTimer = 0;
$(".fq").addEventListener("input", () => {
  clearTimeout(fqTimer);
  fqTimer = setTimeout(renderPreview, 250);
});
$(".cancel").addEventListener("click", closePreview);
trimView.addEventListener("click", (e) => e.target === trimView && closePreview());
$(".apply").addEventListener("click", async () => {
  const r = previewResult;
  closePreview();
  if (!r || r.cleaned === r.original) return;
  await replaceAll(editor, r.cleaned);
  const post = editorText(editor);
  recordSaving(HOST, r.before - r.after, "optimize");
  addSavedHere(r.before - r.after);
  showToast(`Applied: ${fmt(r.before)} → ${fmt(r.after)} tokens (−${pct(r.before, r.after)}%)`, "", {
    el: editor,
    original: r.original,
    prior: "",
    post,
    saved: r.before - r.after,
    kind: "optimize",
  });
  scheduleCount();
});

// ---------- Continue in a new chat ----------

let handoffBrief = "";
let handoffMsgs = [];
const pinned = new Set(); // indexes into handoffMsgs, for this page only
let handoffSeq = 0;

function renderPins() {
  const recentN = Number($(".hrecent").value) || 2;
  const box = $(".pins");
  box.textContent = "";
  if (!handoffMsgs.length) {
    box.innerHTML = '<div class="empty">No conversation found on this page.</div>';
    return;
  }
  handoffMsgs.forEach((m, i) => {
    const isRecent = i >= handoffMsgs.length - recentN;
    const row = document.createElement("label");
    row.className = isRecent ? "recent" : "";
    row.title = isRecent ? "Already kept word for word" : m.text.slice(0, 600);
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = isRecent || pinned.has(i);
    cb.disabled = isRecent;
    cb.addEventListener("change", () => {
      cb.checked ? pinned.add(i) : pinned.delete(i);
      renderHandoff();
    });
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = m.role === "user" ? "Me" : "AI";
    const txt = document.createElement("span");
    const plain = m.text.replace(/^#{1,6}\s+/gm, "").replace(/\s+/g, " ");
    txt.textContent = plain.slice(0, 90) + (plain.length > 90 ? "…" : "");
    const tok = document.createElement("span");
    tok.className = "tok";
    tok.textContent = kfmt(count(m.text));
    row.append(cb, who, txt, tok);
    box.appendChild(row);
  });
}

function renderHandoffStats() {
  const full = conversationTokens().total;
  const brief = count(handoffBrief);
  const savedLine =
    brief < full
      ? `<span>Saved per message: <b>${fmt(full - brief)} (−${pct(full, brief)}%)</b></span>`
      : `<span>This chat is still short, so a new chat won't save tokens yet.</span>`;
  $(".hstats").innerHTML = `<span>Current chat: <strong>${fmt(full)}</strong> tokens re-sent every turn</span><span>New chat starts with: <strong>${fmt(brief)}</strong></span>${savedLine}`;
  $(".hopen").disabled = $(".hcopy").disabled = !handoffBrief.trim();
}

async function renderHandoff() {
  const seq = ++handoffSeq;
  const recentTurns = Number($(".hrecent").value) || 2;
  const useSummary = $(".hsum").checked;
  renderPins();
  let summary = "";
  if (useSummary && handoffMsgs.length > recentTurns) {
    $(".brief").value = "Summarizing on your device…";
    const middle = handoffMsgs.slice(0, -recentTurns).filter((m, i) => !pinned.has(i));
    summary = await summarizeChat(middle.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`).join("\n\n"));
    if (seq !== handoffSeq) return;
  }
  handoffBrief = buildHandoff(handoffMsgs, { recentTurns, pinned: [...pinned], summary, count });
  $(".edited").hidden = true;
  $(".brief").value = handoffBrief || "No conversation found on this page.";
  renderHandoffStats();
}

async function openHandoff() {
  await loadTokenizer();
  handoffMsgs = readConversation(HOST);
  for (const i of [...pinned]) if (i >= handoffMsgs.length) pinned.delete(i);
  $(".hsum-wrap").hidden = !nanoUsable(nano.summarizer);
  handoffView.style.display = "flex";
  renderHandoff();
}
function closeHandoff() {
  handoffView.style.display = "none";
}
$(".hsum").addEventListener("change", renderHandoff);
$(".hrecent").addEventListener("change", renderHandoff);
let editTimer = 0;
$(".brief").addEventListener("input", () => {
  handoffBrief = $(".brief").value;
  $(".edited").hidden = false;
  clearTimeout(editTimer);
  editTimer = setTimeout(renderHandoffStats, 200);
});
// Keys typed in the brief belong to the brief, not to the site's shortcuts.
$(".brief").addEventListener("keydown", (e) => e.key !== "Escape" && e.stopPropagation());
$(".hcancel").addEventListener("click", closeHandoff);
handoffView.addEventListener("click", (e) => e.target === handoffView && closeHandoff());
$(".hcopy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(handoffBrief);
  $(".hcopy").textContent = "Copied ✓";
  setTimeout(() => ($(".hcopy").textContent = "Copy"), 1500);
});
$(".hopen").addEventListener("click", async () => {
  if (!handoffBrief.trim() || !SITE) return;
  const saved = Math.max(0, conversationTokens().total - count(handoffBrief));
  await chrome.storage.local.set({ [PENDING_KEY]: { host: HOST, text: handoffBrief, ts: Date.now(), saved } });
  location.href = SITE.newChatUrl;
});

// Runs on every page load: if we just came from "Open new chat", paste the brief.
async function deliverPendingHandoff() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const { [PENDING_KEY]: p } = await chrome.storage.local.get(PENDING_KEY);
  if (!p || p.host !== HOST || Date.now() - p.ts > 3 * 60 * 1000) return;
  for (let i = 0; i < 40; i++) {
    const el = findEditor();
    if (el && readConversation(HOST).length === 0) {
      await chrome.storage.local.remove(PENDING_KEY);
      editor = el;
      el.focus();
      await insertText(el, p.text);
      recordSaving(HOST, p.saved || 0, "handoff");
      addSavedHere(p.saved || 0);
      showToast("LeanPrompt pasted the condensed context. Review it, then send.", `About ${fmt(p.saved || 0)} fewer tokens per message than the old chat.`);
      scheduleCount();
      return;
    }
    await sleep(250);
  }
}

// ---------- site check ----------
// Sites change their markup without notice. Instead of silently showing nothing, check that the
// chat box can be found on chat pages and that messages can be read in existing conversations.
// A problem must show up on two checks in a row (pages load slowly), then the popup shows it and
// the user is told once. Nothing leaves the browser.
const PROBLEM_TEXT = {
  editor: `LeanPrompt can't find the chat box on this ${SITE_NAME} page. ${SITE_NAME} may have changed its layout, so LeanPrompt stays hidden here until it's updated.`,
  messages: `LeanPrompt can't read the messages on this ${SITE_NAME} page. ${SITE_NAME} may have changed its layout, so the chat meter and "New chat" won't work until LeanPrompt is updated. Paste cleanup and Trim still work.`,
};
let strikes = 0;
let lastProblem = null;

async function checkSite() {
  if (!SITE || document.hidden) return;
  const problem = diagnose(pageKind(HOST, location.pathname), !!findEditor(), readConversation(HOST).length);
  if (problem === undefined) return;
  if (problem) {
    strikes = problem === lastProblem ? strikes + 1 : 1;
    lastProblem = problem;
    if (strikes < 2) return;
  } else {
    strikes = 0;
    lastProblem = null;
  }
  const changed = await setHealth(HOST, !problem, problem, VERSION);
  if (problem && changed) {
    console.warn("[LeanPrompt]", PROBLEM_TEXT[problem]);
    showToast(PROBLEM_TEXT[problem], "You'll see this once. The LeanPrompt popup shows the status of each site.");
  }
}
setTimeout(() => {
  checkSite();
  setInterval(checkSite, 10000);
}, 8000);

// ---------- keyboard + wiring ----------

document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape") {
      if (trimView.style.display === "flex") closePreview();
      if (handoffView.style.display === "flex") closeHandoff();
    }
    if (e.altKey && e.shiftKey && e.code === "KeyL" && handoffView.style.display !== "flex") {
      e.preventDefault();
      openPreview();
    }
  },
  true
);

document.addEventListener(
  "input",
  (e) => {
    const el = composerFrom(e.target);
    if (el) {
      editor = el;
      loadTokenizer().then(scheduleCount);
      scheduleCount();
    }
  },
  true
);
document.addEventListener("focusin", () => {
  const el = findEditor();
  if (el) {
    editor = el;
    loadTokenizer().then(scheduleCount);
    scheduleCount();
  }
});
addEventListener("resize", scheduleCount);
addEventListener("scroll", scheduleCount, true);

// SPA navigation: re-check for the editor periodically (cheap).
setInterval(() => {
  trackPath();
  if (!editor || !editor.isConnected) {
    editor = findEditor();
    scheduleCount();
  }
}, 1500);

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.settings) {
      settings = { ...settings, ...ch.settings.newValue };
      scheduleCount();
    }
  });
}

(async function init() {
  settings = await getSettings();
  (document.body || document.documentElement).appendChild(host);
  editor = findEditor();
  chatInfo = conversationTokens();
  scheduleCount();
  if (settings.smartRewrite !== false) {
    nano = await nanoStatus();
    $('.levels button[data-level="smart"]').hidden = !nanoUsable(nano.rewriter);
  }
  deliverPendingHandoff();
  // Prefetch the exact tokenizer when the browser is idle.
  (globalThis.requestIdleCallback || setTimeout)(() => loadTokenizer().then(scheduleCount), { timeout: 4000 });
})();
