import { test } from "node:test";
import assert from "node:assert/strict";
import { pageKind, diagnose } from "../src/sites.js";

test("pageKind tells conversations, fresh chats and other pages apart", () => {
  const cases = [
    ["chatgpt.com", "/", "new"],
    ["chatgpt.com", "/c/6751-ab12", "conversation"],
    ["chatgpt.com", "/g/g-abc-x/c/123", "conversation"],
    ["chatgpt.com", "/g/g-abc-x", "new"],
    ["chatgpt.com", "/gpts", "other"],
    ["chatgpt.com", "/library", "other"],
    ["chat.openai.com", "/c/abc", "conversation"],
    ["www.chatgpt.com", "/c/abc", "conversation"],
    ["claude.ai", "/new", "new"],
    ["claude.ai", "/chat/9f1e-22", "conversation"],
    ["claude.ai", "/project/abc", "new"],
    ["claude.ai", "/login", "other"],
    ["claude.ai", "/recents", "other"],
    ["gemini.google.com", "/app", "new"],
    ["gemini.google.com", "/app/3fa9b0c1d2e4", "conversation"],
    ["gemini.google.com", "/u/1/app/3fa9b0c1d2e4", "conversation"],
    ["gemini.google.com", "/gem/coding-partner", "new"],
    ["gemini.google.com", "/gem/coding-partner/3fa9b0c1d2e4", "conversation"],
    ["gemini.google.com", "/settings", "other"],
    ["example.com", "/c/1", "other"],
  ];
  for (const [host, path, want] of cases) assert.equal(pageKind(host, path), want, `${host}${path}`);
});

test("diagnose only flags real problems on chat pages", () => {
  assert.equal(diagnose("other", false, 0), undefined); // login/settings pages are never checked
  assert.equal(diagnose("new", true, 0), null); // fresh chat: no messages expected
  assert.equal(diagnose("conversation", true, 12), null);
  assert.equal(diagnose("conversation", true, 0), "messages");
  assert.equal(diagnose("new", false, 0), "editor");
  assert.equal(diagnose("conversation", false, 5), "editor");
});
