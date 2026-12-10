import { test } from "node:test";
import assert from "node:assert/strict";
import { mustKeep, acceptRewrite, smartRewrite, nanoStatus } from "../src/nano.js";

test("mustKeep finds numbers, urls, identifiers, quotes, inline code", () => {
  const k = mustKeep('Use `pool_size` = 20 for user_service at https://x.io/a, call getUser and keep "exact phrase".');
  for (const want of ["`pool_size`", "20", "user_service", "https://x.io/a", "getUser", '"exact phrase"']) {
    assert.ok(k.includes(want), `missing ${want} in ${JSON.stringify(k)}`);
  }
});

test("acceptRewrite rejects rewrites that drop facts or grow", () => {
  const o = "Could you please make sure the timeout is set to 30 seconds for the payment_service calls?";
  assert.equal(acceptRewrite(o, "Set the payment_service timeout to 30 seconds."), true);
  assert.equal(acceptRewrite(o, "Set the timeout to 30 seconds."), false); // lost payment_service
  assert.equal(acceptRewrite(o, o + " extra"), false);
});

test("without Chrome built-in AI everything reports unavailable", async () => {
  assert.deepEqual(await nanoStatus(), { rewriter: "unavailable", summarizer: "unavailable" });
  assert.equal(await smartRewrite("some long paragraph ".repeat(10)), null);
});

test("smartRewrite with a fake Rewriter keeps code and rejects bad rewrites", async () => {
  globalThis.Rewriter = {
    availability: async () => "available",
    create: async () => ({
      rewrite: async (p) => (p.includes("BAD") ? "dropped everything" : "Short version keeping 42."),
    }),
  };
  const text = "I would really like you to carefully look at the value 42 in this config and tell me why it fails.\n\n```js\nconst x = 42;\n```\n\nThis BAD paragraph mentions order 7781 and is long enough to be rewritten by the model.";
  const r = await smartRewrite(text);
  delete globalThis.Rewriter;
  assert.equal(r.rewritten, 1);
  assert.equal(r.rejected, 1);
  assert.match(r.text, /Short version keeping 42\./);
  assert.match(r.text, /```js\nconst x = 42;\n```/);
  assert.match(r.text, /order 7781/);
});
