# LeanPrompt

**Send fewer tokens to ChatGPT, Claude and Gemini without losing what matters — and measure it.**

LeanPrompt is a Chrome extension (Manifest V3) that trims what you send to chat assistants: it cleans pasted material, keeps only the parts of long text that matter for your question, and condenses long conversations into a fresh chat. Everything runs locally in the browser.

## Features

| Feature | What it does |
|---|---|
| **Token counter** | Live count of your draft, a whole-chat meter (long chats re-send the entire history every turn) and the tokens saved in this chat. |
| **Paste cleanup** | Large pastes are cleaned automatically — whitespace, invisible characters, repeated log lines, web/UI boilerplate, base64 blobs, tracking parameters — with one-click **Undo**. |
| **Trim preview** (`Alt+Shift+L`) | Before/after view with token counts. Levels: **Lossless**, **Standard**, **Aggressive** (tightens filler wording), **Focus** (keeps only the sections relevant to your question, BM25 ranking), **Smart ✦** (on-device Gemini Nano rewrite, when supported). Nothing changes until you press Apply. The Trim button only appears when trimming would save something (at least 3 tokens and 10%, or 50+ tokens); already-lean prompts like “Explain AI to me” get just the counter. |
| **Continue in a new chat** | For long conversations: builds a condensed brief and pastes it into a new chat for you to review. It keeps your own messages, the facts and decisions from each answer (numbers, names, identifiers, "must / decided / because…"), the latest version of every code block, any messages you pin, and the last messages word for word, fitted to a token budget. The brief is editable before it is pasted. Optional on-device summary. |
| **Code-safe** | Fenced code is never reworded and indentation is never changed. On-device rewrites are rejected if they drop any number, name, URL or identifier. |
| **Savings you can see** | Popup shows total and this-week savings. Undo takes a saving back off every counter, so the numbers stay honest. |
| **Site check** | Sites change their markup. On chat pages LeanPrompt checks that it can still find the chat box and read the conversation; if not, it says so once (instead of silently showing nothing) and the popup shows each site's status. |
| **Private** | No servers, no API keys, no analytics. Only the `storage` permission. |

## Measured results

### Answer-quality evaluation (`npm run eval`)

36 generated cases with known answers across 6 categories (log debugging, web articles, long documents, code questions, JSON payloads, wordy instructions). Each prompt is sent to the model in original form and at every trim level (180 prompts, temperature 0), and each answer is checked against the known correct value.

**Results with `openai/gpt-oss-120b` on Groq (9 Dec 2026)** — full report in [`eval/published/`](eval/published/):

| Level | Avg saved per prompt | Total tokens saved | Facts retained | Answer accuracy | Still correct after trimming |
|---|---|---|---|---|---|
| Original | – | – | 100% | 100% | – |
| Lossless | 3% | 9% | 100% | 100% | 100% |
| Standard | 22% | 40% | 100% | 100% | 100% |
| Aggressive | 33% | 41% | 100% | 100% | 100% |
| Focus | 55% | 77% | 100% | 100% | 100% |

By category, Focus cut log prompts by 66%, web articles by 87% and long documents by 84%; Standard removed 96% of tokens from JSON payloads with embedded images — all with no loss in accuracy.

**Limits of this evaluation:** the cases are synthetic and each has one clear answer, so the model reaches 100% even on the original prompts. It shows trimming does not remove what the answer needs; it does not yet measure harder, multi-fact questions or real user pastes. That is the next step.

Reproduce:

```bash
npm run eval:offline                                    # no API key: savings + fact retention
GROQ_API_KEY=... npm run eval -- --provider groq        # picks the best model your key can use
GEMINI_API_KEY=... npm run eval -- --provider gemini
```

### Long-chat handoff (`npm run eval:handoff`)

Synthetic conversations (≈31 messages, ≈8,500 tokens) with seven facts planted in earlier turns: decisions mid-paragraph in long answers, numbers and dates inside the user's own long messages, a config bullet, an owner's name, and a function that is rewritten later. The last exchange, which every brief keeps verbatim, contains none of them. Each fact is a follow-up question asked after the handoff.

**Offline results** (4 seeds × 30 conversations, 840 follow-up questions):

| Brief | Tokens vs full chat | Answer still in the brief |
|---|---|---|
| v0.2 (lead sentence + bullets per answer) | −84% | 52–54% |
| **v0.3 (fact- and decision-aware)** | **−86%** | **95–97%** |

v0.3 is smaller *and* keeps almost twice as many facts. Where facts sat in the middle of an answer, v0.2 kept 28% and v0.3 keeps 94%. Facts in the user's own messages: 50% → 100%.

In the browser end-to-end test, a 24-message, 23,064-token chat becomes a 2,332-token brief (**−90%** on every following message).

**Limits:** the conversations are generated, and I wrote the cases knowing how the algorithm works; fact phrasings vary to reduce that bias and results hold across seeds, but real chats are messier. The online run (`GROQ_API_KEY=... npm run eval:handoff -- --provider groq`) asks every question after the full chat, the v0.2 brief and the v0.3 brief and checks the model's answers, not just whether the fact is present.

## Develop

```bash
npm install
npm test               # 52 unit tests (cleanup, focus, handoff, on-device AI guards, site detection, stats, when to offer Trim)
npm run bench          # token savings on sample pastes
npm run build          # builds the unpacked extension into dist/
npm run eval:offline   # evaluation without an API key
npm run eval:handoff:offline   # long-chat handoff evaluation without an API key
npx esbuild test/mock/pm-entry.js --bundle --format=iife --outfile=test/mock/pm.js
python3 test/e2e.py    # 53 end-to-end checks in Chrome against a ProseMirror editor (≈2 min; includes a simulated site redesign)
npm run package        # builds and zips dist/ into release/leanprompt-<version>.zip for the Chrome Web Store
```

Load it: `chrome://extensions` → Developer mode → **Load unpacked** → choose `dist/`.

## Architecture

```
src/cleaner.js     rule-based cleanup engine (pure functions)
src/focus.js       chunking + BM25 relevance ranking for Focus mode
src/handoff.js     condensed brief for continuing long chats (fact scoring, code dedup, pins, token budget)
src/levels.js      one entry point for every trim level (shared by extension and eval)
src/nano.js        Chrome built-in AI (Rewriter, Summarizer) with fact-preservation checks
src/sites.js       per-site adapters (ChatGPT, Claude, Gemini); restores ``` fences around rendered code
src/tokenize.js    lazy-loaded o200k tokenizer (content script is 30 KB; tokenizer loads on demand)
src/content.js     in-page UI in a shadow root
eval/              evaluation cases and runners (OpenAI-compatible API); eval/legacy keeps the v0.2 handoff for comparison
test/              unit tests, benchmark, end-to-end test with a ProseMirror mock
```

## Known limits

- Token counts use the GPT-4o tokenizer; Claude and Gemini counts are close approximations.
- Site markup changes over time; the per-site selectors in `src/sites.js` may need updates. The site check (above) makes this visible to users and in the popup; fixing it still needs a new release.
- Smart mode needs Chrome's built-in Gemini Nano (desktop Chrome on supported hardware).

## Changelog

**0.4.0** — Aggressive also drops opening pleasantries ("Hi!", "I hope you're doing well", "I'd appreciate it if you could…") and turns "could you help me understand" into "explain"; the Trim preview opens on a level that actually saves tokens; Focus finds a question typed on the line right under a paste (ChatGPT joins them without a blank line); a paste keeps its leading/trailing line break; Trim is only offered when it would save tokens (no button, and a short note on Alt+Shift+L, for already-lean prompts); Tokens saved in this chat on the badge; "this week" in the popup; site check that warns once when a site's layout change stops LeanPrompt from reading the page, with per-site status in the popup; Undo now takes the saving back off the counters (before, an undone paste still counted); fixes from testing on the live sites: ChatGPT's new CodeMirror code blocks are read line by line (they were flattened into one line), Gemini's code language label is used, pastes into editable code blocks are left alone, the Undo notice stays up for 20 s (and while hovered), per-chat savings carry over when a new chat gets its URL, and short chats say a new chat won't save tokens instead of showing a negative percentage; `npm run package` for Web Store uploads; `minimum_chrome_version` 120.

**0.3.0** — Fact- and decision-aware handoff brief, pins, on-device summary option, handoff evaluation.
