// Token-savings benchmark on hand-built samples that mimic real pastes.
// Run: node test/bench.mjs
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { clean } from "../src/cleaner.js";

const webArticle = `Skip to content
Menu
Sign in
Subscribe
Share
Tweet
Email
How Transformers Work: A Visual Guide
By Jane Doe   ·   12 min read
Listen to this article


Transformers process an entire sequence at once.   Instead of reading word by word, they use
attention to decide which words matter for each other word. This is what makes them fast to train.


Advertisement


Self-attention computes three vectors for every token: a query, a key and a value.
The attention score between two tokens is the dot product of one token's query and another's key.
Read more
Copy code
Was this helpful?
Related articles
You may also like
Back to top
Accept all cookies
Cookie settings
${"Read the full guide at https://example.com/guide?utm_source=newsletter&utm_medium=email&utm_campaign=dec&fbclid=IwAR0abc123\n"}`;

const serverLog = [
  "2026-12-09 10:00:01 INFO server started on :8080",
  ...Array(40).fill("2026-12-09 10:00:02 WARN db pool exhausted, retrying in 100ms"),
  "2026-12-09 10:00:07 ERROR request failed: timeout after 5000ms",
  ...Array(25).fill("    at Pool.acquire (node_modules/pg-pool/index.js:45:11)"),
  "2026-12-09 10:00:08 INFO shutting down",
].join("\n") + "\n\nWhy is my DB pool exhausted?";

const codeQuestion = `Can you please help me fix this bug? I would really like you to explain what is wrong.

\`\`\`python
def mean(xs):
    total = 0
    for x in xs:
        total += x
    return total / len(xs)
\`\`\`



It crashes on an empty list.    Thanks in advance!`;

const verbosePrompt = `Hi! I was wondering if you could help me with something. Could you please write a short summary of the following meeting notes? It is very important that you keep all the action items. In order to make it useful, please kindly format it as a bulleted list. Due to the fact that my manager reads these on her phone, keep it short. Thank you so much in advance!!

Notes: we agreed to ship v2 on Friday; Priya owns the release checklist; Arjun will fix the login bug.`;

const pastedJson = JSON.stringify(
  {
    user: { id: 42, name: "Asha" },
    avatar: "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAACXBIWXMAAAsTAAALEwEAmpwYAAAB".repeat(60),
    question: "why does the avatar not render?",
  },
  null,
  2
);

const samples = { webArticle, serverLog, codeQuestion, verbosePrompt, pastedJson };

const rows = [];
for (const [name, src] of Object.entries(samples)) {
  const before = countTokens(src);
  const row = { sample: name, before };
  for (const level of ["lossless", "standard", "aggressive"]) {
    const after = countTokens(clean(src, level).text);
    row[level] = `${after} (-${(((before - after) / before) * 100).toFixed(0)}%)`;
  }
  rows.push(row);
}
console.table(rows);
console.log("\n--- aggressive output: verbosePrompt ---\n" + clean(verbosePrompt, "aggressive").text);
console.log("\n--- standard output: webArticle ---\n" + clean(webArticle, "standard").text);
