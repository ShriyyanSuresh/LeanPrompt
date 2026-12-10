# Publishing LeanPrompt on the Chrome Web Store

Everything in this folder is ready except the items marked **you**.

## 1. Before you upload

- [ ] **you** — Test the build on the real sites (logged in): load `dist/` unpacked (`chrome://extensions` → Developer mode → Load unpacked), then on each of ChatGPT, Claude and Gemini:
  - paste a long log or article → toast shows savings, **Undo** works
  - type a wordy prompt → **Trim** → Apply
  - open a long existing chat → chat meter turns amber past 20k → **New chat** → brief is pasted in the new chat
  - open the popup → the site shows **✓ working** (it can take ~20 seconds after opening a chat page)
  If a site shows **⚠**, update its selectors in `src/sites.js` before publishing.
- [ ] **you** — Host the privacy policy at a public URL (the store asks for one). Easiest: push this repo to GitHub and link to `store/privacy-policy.md`, or enable GitHub Pages.
- [ ] `npm run package` → upload `release/leanprompt-0.4.0.zip`.

## 2. Developer account

- [ ] **you** — Register at the Chrome Web Store Developer Dashboard (one-time registration fee) and verify your contact email.

## 3. Store listing tab

- Name, summary, description, category: copy from `listing.md`.
- Store icon: `static/icons/icon128.png`.
- Small promo tile (440×280): `images/small-promo-tile-440x280.png`.
- [ ] **you** — Screenshots, 1280×800, at least 1 (up to 5). Capture on the real sites at 1280×800 (Chrome DevTools → device toolbar → Responsive 1280×800 → "Capture screenshot"). Use a throwaway conversation with nothing private in it:
  1. Paste toast showing "trimmed your paste: X → Y tokens" (with Undo)
  2. Trim preview at Aggressive (before/after panes)
  3. Focus mode on a long pasted document with a question
  4. "Continue in a new chat" dialog on a long conversation
  5. The popup (total + this week + Sites list)

## 4. Privacy tab

- Single purpose, permission justification and data usage: copy from `listing.md`.
- Host permissions (the content script on chatgpt.com, chat.openai.com, claude.ai, gemini.google.com): justification is in `listing.md`.
- Data usage: tick **Website content** (processed locally only), and certify that data is not sold, not used for unrelated purposes and not used for creditworthiness.
- Remote code: **No** (everything is bundled in the zip).
- Privacy policy URL: the URL from step 1.

## 5. After submitting

- Review usually takes a few days. A common reason for rejection is the name: it mentions other companies' products. If it is rejected for that, rename it to "LeanPrompt – Token Saver for AI Chats" and keep the site names in the description only.
- When a site changes its layout, users will see the warning and the popup shows ⚠: fix `src/sites.js`, bump the version in `static/manifest.json` and `package.json`, run `npm test`, `npm run build`, `python3 test/e2e.py`, `npm run package` and upload the new zip.
