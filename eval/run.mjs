// LeanPrompt answer-quality evaluation.
//
// For every case it builds the original prompt and each trimmed variant (exactly as the extension
// does), sends them to an LLM, and checks whether the answer is still correct.
//
//   node eval/run.mjs --offline                 no API: token savings + fact retention only
//   GROQ_API_KEY=... node eval/run.mjs --provider groq
//   GEMINI_API_KEY=... node eval/run.mjs --provider gemini
//   LLM_BASE_URL=... LLM_API_KEY=... LLM_MODEL=... node eval/run.mjs --provider custom
//
// Options: --per N (cases per category, default 6), --levels a,b,c, --concurrency N
// Writes eval/results/report.md and eval/results/results.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { buildCases, isCorrect } from "./cases.mjs";
import { applyLevel } from "../src/levels.js";

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith("--") ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true] : [])).filter((x) => x.length)
);
const PROVIDERS = {
  groq: { base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", keyEnv: "GROQ_API_KEY" },
  gemini: { base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", keyEnv: "GEMINI_API_KEY" },
  custom: { base: process.env.LLM_BASE_URL, model: process.env.LLM_MODEL, keyEnv: "LLM_API_KEY" },
};
const offline = !!args.offline;
const prov = PROVIDERS[args.provider || "groq"];
let model = args.model || process.env.LLM_MODEL || "";
const apiKey = prov && process.env[prov.keyEnv];
const LEVELS = String(args.levels || "lossless,standard,aggressive,focus").split(",");
const per = Number(args.per || 6);
const concurrency = Number(args.concurrency || 2);

if (!offline && (!prov || !apiKey || !prov.base)) {
  console.error(`Missing API settings. Set ${prov?.keyEnv || "LLM_API_KEY"} (or run with --offline).`);
  process.exit(1);
}

// Pick a model this key can use: ask the provider, then take the first preferred one available.
const PREFERRED = [
  "llama-3.3-70b-versatile", "meta-llama/llama-4-maverick-17b-128e-instruct", "meta-llama/llama-4-scout-17b-16e-instruct",
  "qwen/qwen3-32b", "openai/gpt-oss-120b", "moonshotai/kimi-k2-instruct", "openai/gpt-oss-20b", "llama-3.1-8b-instant",
  "gemini-2.5-flash", "gemini-2.0-flash",
];
async function resolveModel() {
  if (model) return model;
  try {
    const res = await fetch(`${prov.base}/models`, { headers: { authorization: `Bearer ${apiKey}` } });
    if (res.status === 401 || res.status === 403) throw new Error(`the API key was rejected (HTTP ${res.status})`);
    const ids = ((await res.json()).data || []).map((m) => String(m.id).replace(/^models\//, ""));
    const chat = ids.filter((id) => !/whisper|tts|guard|embed|playai|orpheus|prompt-guard|compound|allam|vision|image|audio/i.test(id));
    const pick = PREFERRED.find((p) => chat.includes(p)) || chat.find((id) => /llama|qwen|gpt|gemini|kimi|mistral|gemma/i.test(id)) || chat[0];
    if (!pick) throw new Error("no chat models are available for this key");
    console.log(`Available models: ${chat.slice(0, 12).join(", ")}${chat.length > 12 ? ", …" : ""}`);
    return pick;
  } catch (e) {
    if (prov.model) return prov.model;
    throw e;
  }
}
if (!offline) {
  try {
    model = await resolveModel();
  } catch (e) {
    console.error(`Could not pick a model: ${e.message}`);
    process.exit(1);
  }
}
const reasoning = /gpt-oss|qwen3|deepseek-r1|kimi-k2-thinking/i.test(model);

const SYSTEM = "Answer the user's question directly and briefly. If the answer is a value, include it exactly.";

async function ask(prompt, attempt = 0) {
  const res = await fetch(`${prov.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: reasoning ? 1500 : 200, // reasoning models spend tokens thinking before answering
      ...(/gpt-oss/i.test(model) ? { reasoning_effort: "low" } : {}),
      ...(/qwen3/i.test(model) ? { reasoning_effort: "none" } : {}),
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
    }),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 6) throw new Error(`HTTP ${res.status} after retries`);
    const wait = Number(res.headers.get("retry-after")) * 1000 || 2000 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait));
    return ask(prompt, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return String(data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

const cases = buildCases({ perCategory: per });
const variants = ["original", ...LEVELS];
const jobs = [];
for (const c of cases) {
  for (const v of variants) {
    const text = v === "original" ? c.prompt : applyLevel(c.prompt, v).text;
    jobs.push({ c, v, text, tokens: countTokens(text), retained: isCorrect(text, c) });
  }
}

console.log(`${cases.length} cases × ${variants.length} variants = ${jobs.length} prompts${offline ? " (offline)" : ` → ${model}`}`);
if (!offline) {
  // Fail fast: if the very first request is rejected, stop instead of failing 180 times.
  try {
    await ask("Reply with the word OK.");
  } catch (e) {
    console.error(`\nThe first test request failed: ${e.message}\nNothing else was sent. Check the key and model, then run again.`);
    process.exit(1);
  }
}
let done = 0;
await pool(jobs, offline ? 1 : concurrency, async (j) => {
  if (!offline) {
    try {
      j.answer = await ask(j.text);
      j.correct = isCorrect(j.answer, j.c);
    } catch (e) {
      j.error = String(e.message || e);
      j.correct = false;
    }
    if (++done % 10 === 0) process.stdout.write(`  ${done}/${jobs.length}\r`);
  }
});

// ---------- report ----------
const byVariant = {};
for (const j of jobs) (byVariant[j.v] ||= []).push(j);
const orig = Object.fromEntries(byVariant.original.map((j) => [j.c.id, j]));
const categories = [...new Set(cases.map((c) => c.category))];
const pctf = (x) => `${(x * 100).toFixed(0)}%`;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

const rows = variants.map((v) => {
  const js = byVariant[v];
  const saved = mean(js.map((j) => 1 - j.tokens / orig[j.c.id].tokens));
  const totalSaved = 1 - js.reduce((a, j) => a + j.tokens, 0) / byVariant.original.reduce((a, j) => a + j.tokens, 0);
  const ex = js.filter((j) => j.c.extractive); // answer is literally in the prompt
  const retained = mean(ex.map((j) => (j.retained ? 1 : 0)));
  const row = { variant: v, avgSaved: pctf(saved), totalSaved: pctf(totalSaved), factsRetained: pctf(retained) };
  if (!offline) {
    row.accuracy = pctf(mean(js.map((j) => (j.correct ? 1 : 0))));
    const both = js.filter((j) => orig[j.c.id].correct);
    row.keptCorrect = both.length ? pctf(mean(both.map((j) => (j.correct ? 1 : 0)))) : "n/a";
    row.errors = js.filter((j) => j.error).length;
  }
  return row;
});
console.log();
console.table(rows);

const catRows = categories.map((cat) => {
  const row = { category: cat };
  for (const v of variants) {
    const js = byVariant[v].filter((j) => j.c.category === cat);
    const saved = 1 - js.reduce((a, j) => a + j.tokens, 0) / js.reduce((a, j) => a + orig[j.c.id].tokens, 0);
    row[v] = offline ? `-${pctf(saved)}` : `${pctf(mean(js.map((j) => (j.correct ? 1 : 0))))} / -${pctf(saved)}`;
  }
  return row;
});
console.table(catRows);

mkdirSync("eval/results", { recursive: true });
const head = (r) => `| ${Object.keys(r).join(" | ")} |\n|${Object.keys(r).map(() => "---").join("|")}|`;
const line = (r) => `| ${Object.values(r).join(" | ")} |`;
const md = [
  `# LeanPrompt evaluation`,
  ``,
  `- Date: ${new Date().toISOString().slice(0, 10)}`,
  `- Model: ${offline ? "none (offline: token savings and fact retention only)" : model}`,
  `- Cases: ${cases.length} (${per} per category, ${categories.length} categories), temperature 0`,
  `- Token counts: o200k (GPT-4o) tokenizer`,
  ``,
  `## By level`,
  ``,
  head(rows[0]),
  ...rows.map(line),
  ``,
  `- **avgSaved**: mean per-prompt token reduction. **totalSaved**: reduction over all tokens.`,
  `- **factsRetained**: for cases whose answer appears in the prompt (logs, articles, documents, JSON), the share where the answer is still present in the text sent.`,
  offline ? "" : `- **accuracy**: share of answers containing the correct value. **keptCorrect**: of the prompts the model answered correctly in original form, the share it still answers correctly after trimming.`,
  ``,
  `## By category (${offline ? "token reduction" : "accuracy / token reduction"})`,
  ``,
  head(catRows[0]),
  ...catRows.map(line),
  ``,
].join("\n");
writeFileSync("eval/results/report.md", md);
writeFileSync(
  "eval/results/results.json",
  JSON.stringify(jobs.map(({ c, v, tokens, retained, answer, correct, error }) => ({ id: c.id, category: c.category, variant: v, tokens, retained, answer, correct, error })), null, 1)
);
console.log("\nWrote eval/results/report.md");
