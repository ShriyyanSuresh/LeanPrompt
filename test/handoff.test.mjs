import { test } from "node:test";
import assert from "node:assert/strict";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { buildHandoff } from "../src/handoff.js";

const long = (s, n) => Array(n).fill(s).join(" ");
const convo = [
  { role: "user", text: "I'm building a FastAPI app with Postgres. How should I structure the project for a payments service?" },
  { role: "assistant", text: "Great question. Here's a structure that scales.\n\n## Layout\n- app/api for routers\n- app/models for SQLAlchemy models\n- app/services for business logic\n\n" + long("More detail about layering and dependency injection.", 40) },
  { role: "user", text: "How do I handle idempotency for payment requests?" },
  { role: "assistant", text: "Use an Idempotency-Key header.\n\n1. Store key + response\n2. Return the stored response on retry\n\n```python\n@app.post('/pay')\ndef pay(key: str = Header(...)):\n    ...\n```\n" + long("Further notes on race conditions and unique constraints.", 40) },
  { role: "user", text: "Now write the SQLAlchemy model for the idempotency table." },
  { role: "assistant", text: "```python\nclass IdempotencyKey(Base):\n    __tablename__ = 'idempotency_keys'\n    key = Column(String, primary_key=True)\n```" },
];

test("handoff is much smaller than the full chat", () => {
  const full = convo.map((m) => m.text).join("\n\n");
  const brief = buildHandoff(convo);
  assert.ok(countTokens(brief) < countTokens(full) * 0.6, `${countTokens(brief)} vs ${countTokens(full)}`);
});

test("handoff keeps goal, skeleton, latest earlier code and the verbatim last turn", () => {
  const brief = buildHandoff(convo);
  assert.match(brief, /Original goal: I'm building a FastAPI app/);
  assert.match(brief, /app\/services for business logic/);
  assert.match(brief, /Idempotency-Key header/);
  assert.match(brief, /@app.post\('\/pay'\)/); // code from earlier kept
  assert.match(brief, /class IdempotencyKey\(Base\)/); // last answer verbatim
  assert.match(brief, /Now write the SQLAlchemy model/);
});

test("on-device summary replaces the condensed middle", () => {
  const brief = buildHandoff(convo, { summary: "SUMMARY: discussed layout and idempotency." });
  assert.match(brief, /SUMMARY: discussed layout/);
  assert.ok(!/- Me: How do I handle idempotency/.test(brief));
});

test("empty conversation gives empty brief", () => {
  assert.equal(buildHandoff([]), "");
});

// ---------- v0.3 ----------
import { condense, codeKey } from "../src/handoff.js";

const pad = (n) => long("We also talked through general layering, testing and deployment trade-offs.", n);

test("facts and decisions buried mid-answer survive condensing", () => {
  const answer = `Here's the plan for the service.\n\n${pad(15)} We'll run it on port 8432 because 8080 is taken. ${pad(15)} Priya owns the rollout. ${pad(15)}`;
  const out = condense(answer, 400);
  assert.match(out, /port 8432/);
  assert.match(out, /Priya owns the rollout/);
  assert.match(out, /^Here's the plan/);
  assert.ok(out.length < answer.length / 3);
});

test("filler openers and sign-offs are dropped", () => {
  const out = condense(`Great question! Sure. Use Redis for the cache, version 7.2. ${pad(30)} I hope this helps! Let me know if you have questions.`, 200);
  assert.ok(!/Great question|hope this helps|Let me know/.test(out), out);
  assert.match(out, /Redis for the cache, version 7\.2/);
});

test("only the latest version of each code block is kept, earlier code is not lost", () => {
  const msgs = [
    { role: "user", text: "Write a charge function and a refund function." },
    { role: "assistant", text: "```python\ndef charge(amount):\n    return amount\n```\n\n```python\ndef refund(id):\n    return id\n```" },
    { role: "user", text: "charge should take a currency too." },
    { role: "assistant", text: "```python\ndef charge(amount, currency):\n    return amount, currency\n```" },
    { role: "user", text: "Thanks. Now explain the tests." },
    { role: "assistant", text: "Run pytest -q." },
  ];
  const brief = buildHandoff(msgs);
  assert.match(brief, /def charge\(amount, currency\)/);
  assert.ok(!/def charge\(amount\):/.test(brief), "old version removed");
  assert.match(brief, /def refund\(id\)/, "older but still current block kept");
});

test("code keys recognise functions, classes, files and tables", () => {
  assert.equal(codeKey("```python\ndef charge(x):\n  pass\n```"), "charge");
  assert.equal(codeKey("```js\n// src/app.js\nconst a = 1\n```"), "src/app.js");
  assert.equal(codeKey("```sql\nCREATE TABLE IF NOT EXISTS payments (id int);\n```"), "payments");
});

test("pinned messages are kept verbatim and not condensed", () => {
  const spec = "SPEC: " + pad(30);
  const msgs = [
    { role: "user", text: "Start" },
    { role: "user", text: spec },
    { role: "assistant", text: pad(40) },
    { role: "user", text: "next" },
    { role: "assistant", text: "ok" },
  ];
  const brief = buildHandoff(msgs, { pinned: [1] });
  assert.ok(brief.includes(spec), "pinned text verbatim");
  assert.match(brief, /Pinned messages \(verbatim\)/);
});

test("brief is fitted to the token budget", () => {
  const msgs = [];
  for (let i = 0; i < 30; i++) {
    msgs.push({ role: "user", text: `Question ${i}: ${pad(6)} use port ${9000 + i}?` });
    msgs.push({ role: "assistant", text: `Answer ${i}. ${pad(60)} Set TIMEOUT_${i} to ${i * 10} seconds.` });
  }
  const brief = buildHandoff(msgs, { maxTokens: 2500, count: (t) => countTokens(t) });
  assert.ok(countTokens(brief) <= 2500, String(countTokens(brief)));
  assert.match(brief, /Answer 29\./); // last exchange verbatim
});

test("long code is shortened head-and-tail, never reworded", () => {
  const body = Array.from({ length: 400 }, (_, i) => `    x${i} = compute(${i})`).join("\n");
  const msgs = [
    { role: "user", text: "big script" },
    { role: "assistant", text: "```python\ndef big():\n" + body + "\n```" },
    { role: "user", text: "ok" },
    { role: "assistant", text: "done" },
  ];
  const brief = buildHandoff(msgs, { maxTokens: 2000, count: (t) => countTokens(t) });
  assert.match(brief, /def big\(\):/);
  assert.match(brief, /lines omitted by LeanPrompt/);
  for (const line of brief.split("\n").filter((l) => /^\s+x\d+ =/.test(l))) assert.match(line, /^    x(\d+) = compute\(\1\)$/);
});
