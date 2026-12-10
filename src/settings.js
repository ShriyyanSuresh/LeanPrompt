// Shared settings and stats helpers (chrome.storage.local).

export const DEFAULTS = {
  autoCleanPaste: true, // clean large pastes automatically (with Undo)
  pasteLevel: "standard", // "lossless" | "standard" (pastes are never reworded)
  optimizeLevel: "aggressive", // default level shown in the Optimize preview
  minPasteChars: 300, // only intercept pastes at least this long
  showBadge: true,
  chatWarnTokens: 20000, // suggest "New chat" once the conversation is this large
  smartRewrite: true, // offer the on-device AI level when Chrome supports it
  focusKeepRatio: 0.35, // share of sections Focus keeps
};

// daily: { "YYYY-MM-DD": tokens } for the last 60 days, so the popup can show "this week".
export const EMPTY_STATS = { tokensSaved: 0, pastesCleaned: 0, optimizations: 0, handoffs: 0, perSite: {}, daily: {} };
const KEEP_DAYS = 60;

// Local calendar date (not UTC), so "today" matches the user's day.
export function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Tokens saved over the last `days` days, today included.
export function savedInLast(stats, days, now = new Date()) {
  let total = 0;
  for (let i = 0; i < days; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    total += stats.daily?.[dayKey(d)] || 0;
  }
  return total;
}

export function addDaily(daily, tokens, now = new Date()) {
  const out = { ...(daily || {}) };
  const key = dayKey(now);
  out[key] = (out[key] || 0) + tokens;
  const oldest = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS));
  for (const k of Object.keys(out)) if (k < oldest) delete out[k];
  return out;
}

const hasChrome = typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;

export async function getSettings() {
  if (!hasChrome) return { ...DEFAULTS };
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...(settings || {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  if (hasChrome) await chrome.storage.local.set({ settings: next });
  return next;
}

export async function getStats() {
  if (!hasChrome) return structuredClone(EMPTY_STATS);
  const { stats } = await chrome.storage.local.get("stats");
  return { ...structuredClone(EMPTY_STATS), ...(stats || {}) };
}

export async function recordSaving(site, tokens, kind) {
  if (!hasChrome || (tokens <= 0 && kind !== "handoff")) return;
  const s = await getStats();
  s.tokensSaved += tokens;
  if (kind === "paste") s.pastesCleaned += 1;
  if (kind === "optimize") s.optimizations += 1;
  if (kind === "handoff") s.handoffs += 1;
  s.perSite[site] = (s.perSite[site] || 0) + tokens;
  if (tokens > 0) s.daily = addDaily(s.daily, tokens);
  await chrome.storage.local.set({ stats: s });
}

// Reverses a saving the user undid, so the counters stay honest.
export function subtractSaving(stats, site, tokens, kind, now = new Date()) {
  const s = { ...stats, perSite: { ...(stats.perSite || {}) }, daily: { ...(stats.daily || {}) } };
  const n = Math.max(0, tokens);
  s.tokensSaved = Math.max(0, (s.tokensSaved || 0) - n);
  if (s.perSite[site] !== undefined) s.perSite[site] = Math.max(0, s.perSite[site] - n);
  const key = dayKey(now);
  if (s.daily[key] !== undefined) s.daily[key] = Math.max(0, s.daily[key] - n);
  if (kind === "paste") s.pastesCleaned = Math.max(0, (s.pastesCleaned || 0) - 1);
  if (kind === "optimize") s.optimizations = Math.max(0, (s.optimizations || 0) - 1);
  return s;
}

export async function undoSaving(site, tokens, kind) {
  if (!hasChrome || tokens <= 0) return;
  const s = subtractSaving(await getStats(), site, tokens, kind);
  await chrome.storage.local.set({ stats: s });
}

export async function resetStats() {
  if (hasChrome) await chrome.storage.local.set({ stats: structuredClone(EMPTY_STATS) });
}

// Per-site status: can LeanPrompt still find the chat box and read the conversation?
// { "chatgpt.com": { ok: true|false, problem: "messages"|"editor"|null, at: ms, version } }
export async function getHealth() {
  if (!hasChrome) return {};
  const { health } = await chrome.storage.local.get("health");
  return health || {};
}

// Writes only when something changed, to keep storage writes rare.
export async function setHealth(site, ok, problem, version) {
  if (!hasChrome) return false;
  const all = await getHealth();
  const prev = all[site];
  if (prev && prev.ok === ok && prev.problem === problem && prev.version === version) return false;
  all[site] = { ok, problem: problem || null, at: Date.now(), version };
  await chrome.storage.local.set({ health: all });
  return true;
}
