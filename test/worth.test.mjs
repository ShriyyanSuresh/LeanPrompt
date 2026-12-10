import { test } from "node:test";
import assert from "node:assert/strict";
import { trimWorth } from "../src/levels.js";
import { countTokens } from "gpt-tokenizer";

const count = (t) => countTokens(t);

test("short, already-lean prompts are not worth a trim", () => {
  for (const p of ["Explain AI to me", "What is a race condition?", "Write a haiku about rain", "fix this bug", "Summarize the article below in 3 bullet points."]) {
    const w = trimWorth(p, count);
    assert.equal(w.worth, false, `${p} -> saved ${w.saved} (${w.pct}%)`);
  }
});

test("wordy prompts are worth a trim", () => {
  const w = trimWorth("Could you please explain in detail what a race condition is? Thanks in advance!", count);
  assert.equal(w.worth, true);
  assert.ok(w.saved >= 3 && w.pct >= 10);
});

test("noisy pastes are worth a trim", () => {
  const log = ["10:00:01 INFO start", ...Array(30).fill("10:00:02 WARN db pool exhausted, retrying"), "", "Skip to content", "Advertisement"].join("\n");
  assert.equal(trimWorth(log, count).worth, true);
});

test("a long clean document with a question is worth a Focus trim", () => {
  const sections = ["Leave policy: 24 days of paid leave; 10 days carry over.", "Travel: book through the portal; economy under 6 hours.", "Expenses: receipts within 30 days; meals up to 50 USD.", "Security: use a password manager and two-factor auth.", "Remote work: three days a week with approval.", "Equipment: laptops refreshed every three years."];
  const doc = Array.from({ length: 6 }, () => sections.map((s) => "## " + s.split(":")[0] + "\n" + s + " " + "Details apply to all staff in every office. ".repeat(6)).join("\n\n")).join("\n\n");
  const w = trimWorth(doc + "\n\nHow many leave days carry over?", count);
  assert.equal(w.worth, true);
  assert.equal(w.level, "focus");
});

test("empty input is not worth anything", () => {
  assert.equal(trimWorth("", count).worth, false);
  assert.equal(trimWorth("   \n ", count).worth, false);
});
