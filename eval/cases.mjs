// Evaluation cases: realistic prompts with a known correct answer.
// Every case has `keys`: strings that a correct answer must contain (case-insensitive).
// Cases are generated from a fixed seed so results are reproducible.

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

const SERVICES = ["payment-service", "auth-service", "inventory-api", "email-worker", "search-indexer", "billing-cron"];
const ERRORS = [
  ["ConnectionTimeout", "timed out after 5000ms connecting to postgres:5432"],
  ["OutOfMemoryError", "Java heap space while building report"],
  ["PermissionDenied", "cannot write to /var/data/exports"],
  ["KeyError", "'customer_id' missing from webhook payload"],
  ["SSLHandshakeError", "certificate has expired for api.partner.io"],
];

function logCase(r, i) {
  const svc = pick(r, SERVICES);
  const [err, detail] = pick(r, ERRORS);
  const order = 1000 + Math.floor(r() * 9000);
  const lines = [];
  for (let k = 0; k < 120; k++) {
    const t = `2026-12-0${1 + (k % 9)} 10:${String(k % 60).padStart(2, "0")}:${String((k * 7) % 60).padStart(2, "0")}`;
    lines.push(k % 3 === 0 ? `${t} INFO ${pick(r, SERVICES)} heartbeat ok` : `${t} WARN ${pick(r, SERVICES)} slow query, retrying`);
  }
  const at = 40 + Math.floor(r() * 70);
  lines.splice(at, 0, `2026-12-05 10:17:42 ERROR ${svc} order=${order} ${err}: ${detail}`);
  for (let k = 0; k < 25; k++) lines.splice(at + 1, 0, `2026-12-05 10:17:43 WARN ${svc} retrying order=${order}`);
  return {
    id: `log-${i}`,
    category: "log debugging",
    extractive: true,
    prompt: `Can you please help me? I would really like you to look at these logs and tell me which order failed and what the error type was.\n\n${lines.join("\n")}`,
    keys: [String(order), err],
  };
}

const ARTICLE_FACTS = [
  ["The bridge opened in", "1932", "In which year did the bridge open?"],
  ["The museum's collection holds", "48,000 artifacts", "How many artifacts does the museum's collection hold?"],
  ["The reservoir's capacity is", "3.2 billion litres", "What is the reservoir's capacity?"],
  ["The festival's founder was", "Meera Kulkarni", "Who founded the festival?"],
  ["The trail's length is", "27 kilometres", "How long is the trail?"],
];
const BOILER = ["Skip to content", "Menu", "Sign in", "Subscribe", "Share", "Tweet", "Advertisement", "Read more", "Accept all cookies", "Cookie settings", "Back to top", "You may also like", "Related articles"];

function articleCase(r, i) {
  const [lead, fact, q] = ARTICLE_FACTS[i % ARTICLE_FACTS.length];
  const paras = [];
  for (let k = 0; k < 14; k++) {
    paras.push(`${pick(r, BOILER)}\n${pick(r, BOILER)}`);
    paras.push(`Paragraph ${k + 1}. Local historians describe the area's growth over the decades, with new roads, schools and markets appearing as the population expanded and trade routes shifted toward the coast.`);
  }
  paras.splice(9, 0, `${lead} ${fact}, according to the city archive.`);
  return {
    id: `article-${i}`,
    category: "web article",
    extractive: true,
    prompt: `${paras.join("\n\n\n")}\n\nhttps://news.example.com/story?id=${i}&utm_source=newsletter&utm_medium=email&fbclid=IwAR0abc\n\n${q}`,
    keys: [fact.split(" ")[0]],
  };
}

const POLICY = [
  ["Leave", "Employees get 24 days of paid leave per year; unused leave carries over up to 10 days.", "How many unused leave days can carry over?", ["10", "ten"]],
  ["Expenses", "Meals are reimbursed up to 50 USD per day; receipts are due within 30 days.", "What is the daily meal reimbursement limit?", ["50"]],
  ["Remote work", "Remote work is allowed three days a week with manager approval.", "How many days a week is remote work allowed?", ["three", "3"]],
  ["Equipment", "Laptops are refreshed every 36 months.", "How often are laptops refreshed?", ["36", "three years", "3 years"]],
  ["Parental leave", "Parental leave is 26 weeks for the primary caregiver.", "How long is parental leave for the primary caregiver?", ["26"]],
  ["Training", "Each employee has a learning budget of 1,200 USD per year.", "What is the yearly learning budget?", ["1,200", "1200"]],
];
const FILLER_SECTIONS = ["Travel", "Security", "Benefits", "Code of conduct", "Onboarding", "Offboarding", "IT support", "Facilities"];

function docsCase(r, i) {
  const [title, text, q, key] = POLICY[i % POLICY.length];
  const sections = FILLER_SECTIONS.map(
    (t) => `## ${t}\n${t} rules are described in detail by the people team. Contact your manager or HR partner for questions, and check the intranet for the latest version of this section.`
  );
  sections.splice(Math.floor(r() * sections.length), 0, `## ${title}\n${text}`);
  return { id: `docs-${i}`, category: "long document", extractive: true, prompt: `# Company handbook\n\n${sections.join("\n\n")}\n\n${q}`, keys: key, anyKey: true };
}

const BUGS = [
  ["def average(xs):\n    return sum(xs) / len(xs)", "It crashes on an empty list. What exception is raised?", "ZeroDivisionError"],
  ["items = [1, 2, 3]\nprint(items[3])", "What error does this raise?", "IndexError"],
  ["d = {'a': 1}\nprint(d['b'])", "What error does this raise?", "KeyError"],
  ["x = int('12a')", "What error does this raise?", "ValueError"],
  ["total = '5' + 3", "What error does this raise?", "TypeError"],
];

function codeCase(r, i) {
  const [code, q, key] = BUGS[i % BUGS.length];
  return {
    id: `code-${i}`,
    category: "code question",
    prompt: `Hi! I was wondering if you could please help me with something. Could you kindly look at my code? It is very important that you answer in one word.\n\n\`\`\`python\n${code}\n\`\`\`\n\n\n\n${q} Thanks in advance!`,
    keys: [key],
  };
}

function jsonCase(r, i) {
  const plan = pick(r, ["starter", "growth", "enterprise"]);
  const name = pick(r, ["Asha Rao", "Liam Chen", "Sofia Mendes", "Kwame Owusu"]);
  const obj = {
    user: { id: 100 + i, name, plan },
    avatar: "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAACXBIWXMAAAsTAAALEwEAmpwYAAAB".repeat(40),
    settings: { theme: "dark", notifications: true },
  };
  return {
    id: `json-${i}`,
    category: "json payload",
    extractive: true,
    prompt: `${JSON.stringify(obj, null, 2)}\n\nWhich plan is this user on? Answer with the plan name.`,
    keys: [plan],
  };
}

const INSTR = [
  ["Could you please, if possible, reply with only the capital of France, written in uppercase letters? Thank you so much in advance!", ["PARIS"]],
  ["I would really like you to kindly tell me the result of 17 multiplied by 3. Please just give the number.", ["51"]],
  ["Please could you kindly name the chemical symbol for gold? It is very important that you answer with just the symbol.", ["Au"]],
  ["I was wondering if you could please tell me how many days there are in a leap year. Just the number, thanks in advance!", ["366"]],
  ["Can you please kindly convert 2 kilometres to metres for me? In order to keep it short, give only the number.", ["2000", "2,000"]],
];

function instrCase(r, i) {
  const [prompt, keys] = INSTR[i % INSTR.length];
  return { id: `instr-${i}`, category: "wordy instruction", prompt, keys, anyKey: keys.length > 1 };
}

export function buildCases({ perCategory = 6, seed = 7 } = {}) {
  const r = rng(seed);
  const out = [];
  for (const gen of [logCase, articleCase, docsCase, codeCase, jsonCase, instrCase]) {
    for (let i = 0; i < perCategory; i++) out.push(gen(r, i));
  }
  return out;
}

export function isCorrect(answer, c) {
  const a = String(answer).toLowerCase();
  const hits = c.keys.map((k) => a.includes(k.toLowerCase()));
  return c.anyKey ? hits.some(Boolean) : hits.every(Boolean);
}
