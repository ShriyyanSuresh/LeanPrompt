# Chrome Web Store listing (draft)

**Name:** LeanPrompt – Token Saver for ChatGPT, Claude & Gemini

**Summary (≤132 chars):** Send fewer tokens to ChatGPT, Claude and Gemini: clean pastes, focus long text on your question, condense long chats. 100% local.

**Category:** Productivity → Tools

**Description:**

Hitting usage limits on ChatGPT, Claude or Gemini? Paying per token? Most of what we paste into AI chats is noise — page menus, cookie banners, repeated log lines, image data, filler words — and long chats re-send the entire history with every message.

LeanPrompt trims it before you send, and shows you exactly what changed.

WHAT IT DOES
• Token counter next to the chat box, plus a meter for the whole conversation and the tokens saved in this chat
• Paste cleanup: large pastes are cleaned automatically, with one-click Undo
• Trim preview (Alt+Shift+L): before/after with token counts at five levels
  – Lossless: only changes that can't alter meaning
  – Standard: also removes web/UI boilerplate, base64 blobs, tracking parameters
  – Aggressive: also tightens filler wording ("Could you please explain" → "Explain")
  – Focus: keeps only the parts of a long paste relevant to your question
  – Smart: rewrites your wording concisely with Chrome's on-device AI (when supported)
• Continue in a new chat: when a conversation gets long, a "New chat" button appears; it condenses the chat into a short brief and pastes it into a fresh chat for you to review
• Savings you can see: total and this-week savings in the popup; Undo takes a saving back off the count
• Site check: if ChatGPT, Claude or Gemini change their layout and LeanPrompt can no longer read a page, it tells you once instead of quietly doing nothing, and the popup shows each site's status

MEASURED, NOT CLAIMED
We tested 180 prompts against a 120B-parameter model: Standard cut 40% of tokens and Focus 77%, and every answer stayed correct. The evaluation is open source — run it yourself.

PRIVATE BY DESIGN
• Everything runs in your browser. No servers, no accounts, no API keys, no analytics.
• Only one permission: storage (for your settings and savings counter).
• Code blocks are never reworded. Nothing is changed without your preview, except paste cleanup, which you can undo or turn off.

Works on chatgpt.com, claude.ai and gemini.google.com.

**Single purpose (for review):** Reduce the number of tokens a user sends to AI chat assistants by cleaning and condensing the text in the chat input.

**Permission justification:**
- storage: saves the user's settings, the local count of tokens saved (with daily totals for the "this week" figure) and a yes/no status per site showing whether LeanPrompt can still read that site's chat page.
- Content script on chatgpt.com, chat.openai.com, claude.ai, gemini.google.com: reads and edits the text in the chat input box when the user pastes, presses Trim or chooses Continue in a new chat; reads the visible conversation to show its size and build the condensed brief.

**Data usage disclosure:** No user data is collected or transmitted. "Website content" is processed locally only.

**Images:** small promo tile in `store/images/small-promo-tile-440x280.png`. Screenshots (1280×800): `store/images/LeanPrompt-screenshot-1-paste-cleanup.png`, `-2-trim.png`, `-3-focus.png` (captured on the live ChatGPT site).
