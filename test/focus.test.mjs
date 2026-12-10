import { test } from "node:test";
import assert from "node:assert/strict";
import { focus, chunk, terms, splitQuestion } from "../src/focus.js";

const sections = [
  "# Company handbook",
  "## Leave policy\nEmployees get 24 days of paid leave per year. Unused leave carries over up to 10 days.",
  "## Travel\nBook flights through the portal. Economy class for trips under 6 hours.",
  "## Expenses\nSubmit receipts within 30 days. Meals are reimbursed up to 50 USD per day.",
  "## Security\nUse a password manager. Enable two-factor authentication on all accounts.",
  "## Remote work\nRemote work is allowed three days a week with manager approval.",
  "## Equipment\nLaptops are refreshed every three years. Monitors can be requested via IT.",
  "## Benefits\nHealth insurance covers spouse and two children. Gym membership is reimbursed.",
  "## Code of conduct\nTreat colleagues with respect. Report harassment to HR.",
].join("\n\n");

test("terms splits identifiers and drops stopwords", () => {
  assert.deepEqual(terms("Why does getUserName fail in user_service?"), ["user", "name", "fail", "user", "service"]);
});

test("focus keeps the relevant section and marks omissions", () => {
  const r = focus(sections, "How many days of paid leave carry over?");
  assert.match(r.text, /Leave policy/);
  assert.match(r.text, /omitted by LeanPrompt Focus/);
  assert.ok(!/Code of conduct/.test(r.text));
  assert.ok(r.text.length < sections.length * 0.7);
});

test("focus on logs keeps the error window", () => {
  const lines = [];
  for (let i = 0; i < 200; i++) lines.push(`10:00:${String(i % 60).padStart(2, "0")} INFO worker ${i} processed batch ok`);
  lines.splice(137, 0, "10:02:17 ERROR payment-service timeout after 5000ms (order 8841)");
  const r = focus(lines.join("\n"), "why did the payment service time out?");
  assert.match(r.text, /payment-service timeout after 5000ms/);
  assert.ok(r.omittedLines > 100);
});

test("code fences stay whole", () => {
  const ctx = "intro text here\n\n```py\ndef a():\n    return 1\n\n\ndef b():\n    return 2\n```\n\nother stuff";
  const cs = chunk(ctx);
  assert.equal(cs.filter((c) => c.code).length, 1);
});

test("short context is returned unchanged", () => {
  const r = focus("one\n\ntwo", "anything?");
  assert.equal(r.text, "one\n\ntwo");
});

test("splitQuestion finds a trailing question", () => {
  const { question, context } = splitQuestion(sections + "\n\nHow many leave days carry over?");
  assert.equal(question, "How many leave days carry over?");
  assert.ok(context.startsWith("# Company handbook"));
});

test("splitQuestion finds a leading question", () => {
  const { question, questionFirst } = splitQuestion("What does this error mean?\n\n" + sections);
  assert.equal(question, "What does this error mean?");
  assert.equal(questionFirst, true);
});

test("splitQuestion falls back to lines when blank lines were dropped", () => {
  const draft = sections.replace(/\n\n/g, "\n") + "\nHow many leave days carry over?";
  const { question, context } = splitQuestion(draft);
  assert.equal(question, "How many leave days carry over?");
  const r = focus(context, question);
  assert.match(r.text, /Leave policy/);
  assert.ok(!/Code of conduct/.test(r.text));
});

test("splitQuestion finds a question typed on the line right under a paste", () => {
  // Rich editors (ChatGPT's ProseMirror) join the pasted block and the typed question with one newline.
  const draft = "## Leave\nYou get 24 days; 10 carry over.\n\n## Travel\nBook through the portal.\nHow many leave days carry over?";
  const { question, context, questionFirst } = splitQuestion(draft);
  assert.equal(question, "How many leave days carry over?");
  assert.ok(!context.includes("How many"));
  assert.equal(questionFirst, false);
});
