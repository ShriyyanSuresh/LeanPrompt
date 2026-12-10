import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, splitFences } from "../src/cleaner.js";

const PY = [
  "```python",
  "def add(a,  b):",
  "    x  =  a + b   ",
  "",
  "",
  "",
  "    return x",
  "```",
].join("\n");

test("fenced code keeps indentation and inner spacing", () => {
  const { text } = clean("Fix this:\n\n" + PY, "aggressive");
  assert.ok(text.includes("def add(a,  b):"));
  assert.ok(text.includes("    x  =  a + b\n")); // only trailing space trimmed
  assert.ok(text.includes("    return x"));
});

test("unfenced code-looking lines keep their spacing", () => {
  const src = "if (a  ==  b) {\n    call(x,   y);\n}";
  assert.equal(clean(src, "standard").text, src);
});

test("python indentation outside fences is untouched", () => {
  const src = "def f():\n    if x:\n        return 1\n    return 2";
  assert.equal(clean(src, "aggressive").text, src);
});

test("lossless: invisible chars, nbsp, trailing ws, blank lines", () => {
  const src = "Hello\u200B world\u00A0here   \n\n\n\n\nNext line\t\n";
  const { text, changes } = clean(src, "lossless");
  assert.equal(text, "Hello world here\n\nNext line");
  assert.ok(changes["invisible characters removed"]);
});

test("lossless keeps boilerplate words", () => {
  assert.equal(clean("Share\nReal text", "lossless").text, "Share\nReal text");
});

test("standard removes whole-line web boilerplate only", () => {
  const src = "Skip to content\nThe share price rose.\nShare\nCopy code\nAdvertisement\nBody text.";
  const { text } = clean(src, "standard");
  assert.equal(text, "The share price rose.\nBody text.");
});

test("repeated log lines collapse with a count", () => {
  const src = ["start", ...Array(50).fill("WARN retrying connection"), "done"].join("\n");
  const { text } = clean(src, "lossless");
  assert.equal(text, "start\nWARN retrying connection [repeated 50x]\ndone");
});

test("two identical lines are not collapsed", () => {
  assert.equal(clean("a\na\nb", "standard").text, "a\na\nb");
});

test("data URI base64 is replaced at standard, kept at lossless", () => {
  const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg".repeat(10);
  const src = `img: data:image/png;base64,${b64} end`;
  assert.match(clean(src, "standard").text, /data:image\/png;base64,\[\d+ KB omitted\] end/);
  assert.equal(clean(src, "lossless").text, src);
});

test("tracking params stripped, real params kept", () => {
  const src = "see https://ex.com/a?id=7&utm_source=x&utm_medium=y&fbclid=abc";
  assert.equal(clean(src, "standard").text, "see https://ex.com/a?id=7");
});

test("aligned plain-text table is not collapsed", () => {
  const src = "name    age   city\nbob     31    pune";
  assert.equal(clean(src, "standard").text, src);
});

test("aggressive tightens filler but keeps meaning words", () => {
  const { text } = clean("Could you please explain how DNS works? Thanks in advance!", "aggressive");
  assert.equal(text, "Explain how DNS works?");
});

test("aggressive never touches fenced code", () => {
  const src = "```js\n// please could you check\nconst x = 1;\n```";
  assert.equal(clean(src, "aggressive").text, src);
});

test("unclosed fence treated as code", () => {
  const segs = splitFences("hi\n```\ncode  here");
  assert.equal(segs.at(-1).code, true);
});

test("idempotent", () => {
  const src = "Skip to content\n\n\n\nHello   there  friend.\n" + PY;
  const once = clean(src, "aggressive").text;
  assert.equal(clean(once, "aggressive").text, once);
});

test("aggressive drops pleasantries and keeps the request readable", () => {
  const src = "Hi! I hope you're doing well. Could you please help me understand, in simple terms, what the difference between a process and a thread is? I would really appreciate it if you could also give me a short example. Thank you so much in advance!";
  const { text } = clean(src, "aggressive");
  assert.equal(text, "Explain, in simple terms, what the difference between a process and a thread is? Also give me a short example.");
  assert.equal(clean(text, "aggressive").text, text, "idempotent");
});

test("aggressive leaves greetings inside a sentence and words like 'hint' alone", () => {
  assert.equal(clean("Say hi to the team and give me a hint.", "aggressive").text, "Say hi to the team and give me a hint.");
  assert.equal(clean("Hello world program in C", "aggressive").text, "Hello world program in C");
});
