// Per-site knowledge: where the chat messages are and how to start a new chat.
// Selectors are best-effort; each site changes its markup from time to time, so every
// reader falls back gracefully to "no conversation found".

// UI chrome inside a message that is not part of what was said.
const HIDDEN = [
  ".cdk-visually-hidden",
  ".sr-only",
  ".visually-hidden",
  '[class*="screen-reader"]',
  '[aria-hidden="true"]',
  "button",
  '[role="button"]',
  "svg",
  '[data-testid="TurnStatus"]',
  '[data-testid="message-actions"]',
  "time",
  ".cds-card-body",
  '[data-markdown-copy="exclude"]', // ChatGPT marks its own UI chrome this way
].join(", ");
const SPEAKER_LABEL = /^\s*(you said:?|chatgpt said:?|claude responded:?|claude said:?|gemini said:?)\s*/i;
const DECORATION_LINE = /^[\s\-·•|]*$/;

// Rendered code blocks lose their ``` fences in innerText. Put them back (with the language)
// so the handoff can recognise code and never condense it.
// ChatGPT renders code as <div data-code-block>; since Dec 2026 its body is a CodeMirror editor
// (one .cm-line element per line, language in .cm-content[data-language]). Claude and Gemini use
// <pre><code>; Gemini shows the language in a separate label above the <pre>.
const CODE_BLOCKS = "[data-code-block], pre";
const LANG_LABEL = /^[A-Za-z][\w+#.-]{0,14}$/;

// Gemini (and others) put the language in a short label next to the code, outside the <pre>.
function findLangLabel(block, root) {
  let up = block.parentElement;
  for (let d = 0; up && up !== root && d < 3; d++, up = up.parentElement) {
    const label = [...up.querySelectorAll("span, div")].find(
      (el) => !el.children.length && !block.contains(el) && !el.closest("button") && LANG_LABEL.test(el.textContent.trim())
    );
    if (label) return label;
  }
  return null;
}

function fenceCode(root) {
  for (const block of root.querySelectorAll(CODE_BLOCKS)) {
    if (!root.contains(block)) continue; // inside a block that was already replaced
    const cm = block.querySelector(".cm-content");
    const code = cm || block.querySelector("[data-code-block-source] code, code") || block.querySelector("[data-code-block-source]") || block;
    let lang = code.getAttribute?.("data-language") || ((code.className || "").match?.(/language-([\w+#-]+)/) || [])[1] || "";
    let label = null;
    if (!lang) {
      label = findLangLabel(block, root);
      if (label) lang = label.textContent.trim().toLowerCase();
    }
    if (/^(plaintext|text|plain|code)$/i.test(lang)) lang = "";
    let body;
    if (cm) {
      // CodeMirror: lines are separate elements with no newline characters between them.
      const lines = [...cm.querySelectorAll(".cm-line")].map((l) => l.textContent);
      while (lines.length && !lines[0].trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      body = lines.join("\n");
    } else body = (code.textContent || "").replace(/\n$/, "");
    const out = document.createElement("pre");
    out.textContent = "```" + lang + "\n" + body + "\n```";
    // Drop a nearby language label ("bash", "Python") rendered outside the block.
    if (label) label.remove();
    else if (lang) {
      let up = block.parentElement;
      for (let d = 0; up && up !== root && d < 2; d++, up = up.parentElement) {
        const label = [...up.children].find((c) => c !== block && !c.contains(block) && c.textContent.trim().toLowerCase() === lang.toLowerCase());
        if (label) {
          label.remove();
          break;
        }
      }
    }
    block.replaceWith(out);
  }
}

const cache = new WeakMap(); // element -> { len, text }

// Visible text of a message without screen-reader labels, buttons and timestamps.
// innerText needs layout, so clean clones are measured off-screen at the message's width.
function messageText(el) {
  if (!el) return "";
  const len = el.textContent.length;
  const hit = cache.get(el);
  if (hit && hit.len === len) return hit.text;
  let text;
  if (!el.querySelector(`${HIDDEN}, ${CODE_BLOCKS}`)) {
    text = el.innerText || "";
    // innerText is empty while a message is still hidden or hydrating; fall back to textContent.
    if (text.trim().length < el.textContent.trim().length * 0.5) text = el.textContent;
  } else {
    const box = document.createElement("div");
    box.setAttribute("aria-hidden", "true");
    box.style.cssText = `position:fixed;left:-100000px;top:0;width:${el.clientWidth || 800}px;pointer-events:none;contain:strict;height:1px;overflow:hidden`;
    const copy = el.cloneNode(true);
    fenceCode(copy);
    copy.querySelectorAll(HIDDEN).forEach((n) => n.remove());
    box.appendChild(copy);
    document.body.appendChild(box);
    text = copy.innerText || "";
    box.remove();
    const raw = copy.textContent || "";
    if (text.trim().length < raw.trim().length * 0.5) text = raw; // innerText failed (no layout)
  }
  text = text
    .replace(SPEAKER_LABEL, "")
    .split("\n")
    .filter((l) => l === "" || !DECORATION_LINE.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text) cache.set(el, { len, text }); // never cache an empty read
  return text;
}

// Outermost matches only, so nested wrappers are not read twice.
function collect(selector, isUser) {
  return [...document.querySelectorAll(selector)]
    .filter((el) => !el.parentElement?.closest(selector))
    .map((el) => ({ role: isUser(el) ? "user" : "assistant", text: messageText(el) }));
}

// Each site also describes its URLs, so the extension can tell a chat page that should show
// messages (an existing conversation) from a fresh chat or a page that is not a chat at all.
// This is what lets LeanPrompt notice when a site changes its markup instead of failing silently.
export const SITES = {
  "chatgpt.com": {
    newChatUrl: "https://chatgpt.com/",
    conversationPath: /^\/(?:g\/[^/]+\/)?c\/[\w-]+/,
    chatPath: /^\/(?:$|c\/|g\/[^/]+(?:\/c\/|\/?$)|\?)/,
    messages() {
      return collect(
        "[data-user-message-bubble], [data-chatgpt-assistant-response], [data-message-author-role]",
        (el) => el.hasAttribute("data-user-message-bubble") || el.getAttribute("data-message-author-role") === "user"
      );
    },
  },
  "claude.ai": {
    newChatUrl: "https://claude.ai/new",
    conversationPath: /^\/chat\/[\w-]+/,
    chatPath: /^\/(?:new|chat\/|project\/)/,
    messages() {
      return collect(
        '[data-testid="user-message"], [data-testid="assistant-message"], .font-claude-response, .font-claude-message',
        (el) => el.matches('[data-testid="user-message"]')
      );
    },
  },
  "gemini.google.com": {
    newChatUrl: "https://gemini.google.com/app",
    conversationPath: /^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)\/[0-9a-f]{8,}/,
    chatPath: /^\/(?:u\/\d+\/)?(?:app|gem\/)/,
    messages() {
      return collect("user-query, model-response", (el) => el.tagName.toLowerCase() === "user-query");
    },
  },
};
SITES["chat.openai.com"] = { ...SITES["chatgpt.com"], newChatUrl: "https://chat.openai.com/" };

export function siteFor(hostname) {
  return SITES[hostname.replace(/^www\./, "")] || null;
}

export function readConversation(hostname) {
  try {
    return (siteFor(hostname)?.messages() || []).filter((m) => m.text);
  } catch {
    return [];
  }
}

// "conversation": an existing chat whose messages should be readable.
// "new": a chat page with no conversation yet. "other": settings, login, library…
export function pageKind(hostname, pathname) {
  const site = siteFor(hostname);
  if (!site) return "other";
  if (site.conversationPath.test(pathname)) return "conversation";
  if (site.chatPath.test(pathname)) return "new";
  return "other";
}

// What is wrong on this page, if anything: undefined (not a chat page, nothing to check),
// null (fine), "editor" (no chat box) or "messages" (a conversation whose messages can't be read).
export function diagnose(kind, hasEditor, messages) {
  if (kind === "other") return undefined;
  if (!hasEditor) return "editor";
  if (kind === "conversation" && messages === 0) return "messages";
  return null;
}
