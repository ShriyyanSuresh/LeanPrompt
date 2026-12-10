import { getSettings, saveSettings, getStats, resetStats, savedInLast, getHealth } from "./settings.js";
import { nanoStatus } from "./nano.js";

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

async function render() {
  const [s, st] = await Promise.all([getSettings(), getStats()]);
  document.getElementById("saved").textContent = fmt(st.tokensSaved);
  document.getElementById("week").textContent = fmt(savedInLast(st, 7));
  document.getElementById("pastes").textContent = fmt(st.pastesCleaned);
  document.getElementById("opts").textContent = fmt(st.optimizations);
  document.getElementById("handoffs").textContent = fmt(st.handoffs);
  for (const key of ["autoCleanPaste", "showBadge", "smartRewrite"]) document.getElementById(key).checked = !!s[key];
  document.getElementById("chatWarnTokens").value = s.chatWarnTokens;
  document.getElementById("pasteLevel").value = s.pasteLevel;
  document.getElementById("minPasteChars").value = s.minPasteChars;
}

for (const key of ["autoCleanPaste", "showBadge", "smartRewrite"]) {
  document.getElementById(key).addEventListener("change", (e) => saveSettings({ [key]: e.target.checked }));
}
document.getElementById("pasteLevel").addEventListener("change", (e) => saveSettings({ pasteLevel: e.target.value }));
document.getElementById("minPasteChars").addEventListener("change", (e) =>
  saveSettings({ minPasteChars: Math.max(0, parseInt(e.target.value, 10) || 0) })
);
document.getElementById("chatWarnTokens").addEventListener("change", (e) =>
  saveSettings({ chatWarnTokens: Math.max(1000, parseInt(e.target.value, 10) || 20000) })
);
nanoStatus().then((st) => {
  const label = { available: "ready", downloadable: "available (model downloads on first use)", downloading: "downloading model…", unavailable: "not supported on this computer" };
  document.getElementById("ai").textContent = `Smart rewrite: ${label[st.rewriter] || st.rewriter} · Chat summaries: ${label[st.summarizer] || st.summarizer}`;
});
document.getElementById("reset").addEventListener("click", async () => {
  await resetStats();
  render();
});

const SITES = [
  ["chatgpt.com", "ChatGPT"],
  ["claude.ai", "Claude"],
  ["gemini.google.com", "Gemini"],
];
const PROBLEMS = { editor: "can't find the chat box", messages: "can't read messages" };

async function renderSites() {
  const health = await getHealth();
  const version = chrome.runtime.getManifest().version;
  const list = document.getElementById("sites");
  list.textContent = "";
  let broken = false;
  for (const [host, name] of SITES) {
    // chat.openai.com is the same app as chatgpt.com
    const h = host === "chatgpt.com" && !health[host] ? health["chat.openai.com"] : health[host];
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = name;
    const st = document.createElement("span");
    st.className = "st";
    if (!h || h.version !== version) st.textContent = "not checked yet";
    else if (h.ok) {
      st.textContent = "✓ working";
      st.classList.add("ok");
    } else {
      st.textContent = "⚠ " + (PROBLEMS[h.problem] || "problem");
      st.classList.add("bad");
      broken = true;
    }
    li.append(label, st);
    list.appendChild(li);
  }
  document.getElementById("sitenote").hidden = !broken;
}

render();
renderSites();
