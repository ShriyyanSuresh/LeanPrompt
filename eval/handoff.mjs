// LeanPrompt long-chat handoff evaluation.
//
// For each synthetic conversation it builds the brief that "Continue in a new chat" would paste
// (v0.2 and v0.3 algorithms), then checks whether facts from earlier turns survive.
//
//   node eval/handoff.mjs --offline                 token savings + fact retention (no API)
//   GROQ_API_KEY=... node eval/handoff.mjs --provider groq
//   GEMINI_API_KEY=... node eval/handoff.mjs --provider gemini
//
// Online mode asks every follow-up question three ways — after the full chat, after the v0.2
// brief and after the v0.3 brief — and checks each answer against the known value.
// Writes eval/results/handoff-report.md and eval/results/handoff-results.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { buildHandoffCases, isCorrect } from "./handoff-cases.mjs";
import { buildHandoff } from "../src/handoff.js";
import { buildHandoff as buildHandoffV02 } from "./legacy/handoff-v0.2.js";

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith("--") ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true] : [])).filter((x) => x.length)
);
const offline = !!args.offline;
const PROVIDERS = {
  groq: { base: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY" },
  gemini: { base: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY", model: "gemini-2.5-flash" },
  custom: { base: process.env.LLM_BASE_URL, keyEnv: "LLM_API_KEY", model: process.env.LLM_MODEL },
};
const prov = PROVIDERS[args.provider || "groq"];
const apiKey = prov && process.env[prov.keyEnv];
let model = args.model || prov?.model || "";
const concurrency = Number(args.concurrency || 1);
if (!offline && (!prov || !apiKey || !prov.base)) {
  console.error(`Missing API settings. Set ${prov?.keyEnv || "LLM_API_KEY"} (or run with --offline).`);
  process.exit(1);
}

const PREFERRED = ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "meta-llama/llama-4-maverick-17b-128e-instruct", "qwen/qwen3-32b", "moonshotai/kimi-k2-instruct", "openai/gpt-oss-20b", "llama-3.1-8b-instant"];
async function resolveModel() {
  if (model) return model;
  const res = await fetch(`${prov.base}/models`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new Error(`could not list models (HTTP ${res.status})`);
  const ids = ((await res.json()).data || []).map((m) => String(m.id));
  return PREFERRED.find((p) => ids.includes(p)) || ids.find((id) => /llama|qwen|gpt|kimi/i.test(id));
}

const SYSTEM = "You are continuing a conversation. Answer the user's question directly and briefly, using only what was said earlier in the conversation. If the answer is a value or name, include it exactly. If it was never mentioned, say you don't know.";
async function ask(messages, attempt = 0) {
  const reasoning = /gpt-oss|qwen3/i.test(model);
  const res = await fetch(`${prov.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: reasoning ? 1500 : 200,
      ...(/gpt-oss/i.test(model) ? { reasoning_effort: "low" } : {}),
      ...(/qwen3/i.test(model) ? { reasoning_effort: "none" } : {}),
      messages: [{ role: "system", content: SYSTEM }, ...messages],
    }),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 6) throw new Error(`HTTP ${res.status} after retries`);
    await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after")) * 1000 || 2000 * 2 ** attempt));
    return ask(messages, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return String(data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } }));
}

// ---------- build ----------
const cases = buildHandoffCases({ count: Number(args.cases || 12), seed: Number(args.seed || 11) });
const count = (t) => countTokens(t);
const VARIANTS = ["full chat", "v0.2 brief", "v0.3 brief"];
const rows = [];
for (const c of cases) {
  const fullText = c.messages.map((m) => `${m.role === "user" ? "Me" : "You"}: ${m.text}`).join("\n\n");
  const briefs = {
    "full chat": fullText,
    "v0.2 brief": buildHandoffV02(c.messages),
    "v0.3 brief": buildHandoff(c.messages, { count }),
  };
  for (const v of VARIANTS) {
    for (const f of c.facts) rows.push({ c, v, f, tokens: count(briefs[v]), retained: isCorrect(briefs[v], f.keys), text: briefs[v] });
  }
}

if (!offline) {
  model = await resolveModel();
  console.log(`Model: ${model}`);
  try {
    await ask([{ role: "user", content: "Reply with the word OK." }]);
  } catch (e) {
    console.error(`The first test request failed: ${e.message}. Nothing else was sent.`);
    process.exit(1);
  }
  let done = 0;
  await pool(rows, concurrency, async (row) => {
    const q = `${row.f.q}`;
    const messages =
      row.v === "full chat"
        ? [...row.c.messages.map((m) => ({ role: m.role, content: m.text })), { role: "user", content: q }]
        : [{ role: "user", content: `${row.text}\n\nMy next question: ${q}` }];
    try {
      row.answer = await ask(messages);
      row.correct = isCorrect(row.answer, row.f.keys);
    } catch (e) {
      row.error = String(e.message || e);
      row.correct = false;
    }
    if (++done % 10 === 0) process.stdout.write(`  ${done}/${rows.length}\r`);
  });
}

// ---------- report ----------
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const fullTokens = (c) => rows.find((r) => r.c === c && r.v === "full chat").tokens;
const perChat = (v) => cases.map((c) => rows.find((r) => r.c === c && r.v === v).tokens);

const table = VARIANTS.map((v) => {
  const rs = rows.filter((r) => r.v === v);
  const toks = perChat(v);
  const row = {
    variant: v,
    "avg tokens": Math.round(mean(toks)).toLocaleString("en-US"),
    "saved vs full": v === "full chat" ? "–" : pct(1 - mean(cases.map((c, i) => toks[i] / fullTokens(c)))),
    "facts kept": pct(mean(rs.map((r) => (r.retained ? 1 : 0)))),
  };
  if (!offline) {
    row["answers correct"] = pct(mean(rs.map((r) => (r.correct ? 1 : 0))));
    row.errors = rs.filter((r) => r.error).length;
  }
  return row;
});
console.log();
console.table(table);

const kinds = [...new Set(cases[0].facts.map((f) => f.where))];
const byKind = kinds.map((k) => {
  const row = { "fact location": k };
  for (const v of VARIANTS.slice(1)) {
    const rs = rows.filter((r) => r.v === v && r.f.where === k);
    row[v] = offline ? pct(mean(rs.map((r) => (r.retained ? 1 : 0)))) : `${pct(mean(rs.map((r) => (r.correct ? 1 : 0))))} correct / ${pct(mean(rs.map((r) => (r.retained ? 1 : 0))))} kept`;
  }
  return row;
});
console.table(byKind);

const head = (r) => `| ${Object.keys(r).join(" | ")} |\n|${Object.keys(r).map(() => "---").join("|")}|`;
const line = (r) => `| ${Object.values(r).join(" | ")} |`;
mkdirSync("eval/results", { recursive: true });
writeFileSync(
  "eval/results/handoff-report.md",
  [
    "# LeanPrompt handoff evaluation",
    "",
    `- Date: ${new Date().toISOString().slice(0, 10)}`,
    `- Model: ${offline ? "none (offline: tokens and fact retention only)" : model}`,
    `- Conversations: ${cases.length} (${Math.round(mean(cases.map((c) => c.messages.length)))} messages on average), ${cases[0].facts.length} follow-up questions each, temperature 0`,
    "- Token counts: o200k (GPT-4o) tokenizer",
    "",
    "## Overall",
    "",
    head(table[0]),
    ...table.map(line),
    "",
    "- **facts kept**: share of follow-up questions whose answer is still present in the text the model sees.",
    offline ? "" : "- **answers correct**: share of follow-up questions answered with the right value.",
    "",
    "## By where the fact was in the chat",
    "",
    head(byKind[0]),
    ...byKind.map(line),
    "",
    "Facts are planted in earlier turns only; the last exchange, which every brief keeps verbatim, contains none of them.",
    "",
  ].join("\n")
);
writeFileSync(
  "eval/results/handoff-results.json",
  JSON.stringify(rows.map(({ c, v, f, tokens, retained, answer, correct, error }) => ({ id: c.id, variant: v, question: f.q, where: f.where, tokens, retained, answer, correct, error })), null, 1)
);
console.log("\nWrote eval/results/handoff-report.md");
