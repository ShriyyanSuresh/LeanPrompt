import { test } from "node:test";
import assert from "node:assert/strict";
import { dayKey, addDaily, savedInLast } from "../src/settings.js";

test("dayKey uses the local calendar date", () => {
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(dayKey(new Date(2026, 11, 31, 0, 1)), "2026-12-31");
});

test("addDaily accumulates per day and drops days older than 60", () => {
  const now = new Date(2026, 11, 10, 12);
  let d = addDaily({}, 100, now);
  d = addDaily(d, 50, now);
  assert.equal(d["2026-12-10"], 150);
  d = addDaily({ "2026-09-01": 999, "2026-11-01": 5 }, 1, now);
  assert.equal(d["2026-09-01"], undefined);
  assert.equal(d["2026-11-01"], 5);
});

test("savedInLast sums the last N days including today, across a month boundary", () => {
  const now = new Date(2026, 11, 3, 9);
  const stats = { daily: { "2026-12-03": 10, "2026-12-01": 20, "2026-11-27": 30, "2026-11-26": 40 } };
  assert.equal(savedInLast(stats, 1, now), 10);
  assert.equal(savedInLast(stats, 7, now), 60); // Nov 27 .. Dec 3
  assert.equal(savedInLast({}, 7, now), 0);
});

test("subtractSaving reverses an undone saving without going negative", async () => {
  const { subtractSaving } = await import("../src/settings.js");
  const now = new Date(2026, 11, 10);
  const before = { tokensSaved: 600, pastesCleaned: 2, optimizations: 1, handoffs: 0, perSite: { "claude.ai": 600 }, daily: { "2026-12-10": 600 } };
  const s = subtractSaving(before, "claude.ai", 580, "paste", now);
  assert.equal(s.tokensSaved, 20);
  assert.equal(s.pastesCleaned, 1);
  assert.equal(s.perSite["claude.ai"], 20);
  assert.equal(s.daily["2026-12-10"], 20);
  assert.equal(before.tokensSaved, 600, "input is not mutated");
  const z = subtractSaving({ tokensSaved: 5, optimizations: 0, perSite: {}, daily: {} }, "x", 50, "optimize", now);
  assert.equal(z.tokensSaved, 0);
  assert.equal(z.optimizations, 0);
});
