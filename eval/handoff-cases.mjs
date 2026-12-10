// Long-chat handoff evaluation cases.
//
// Each case is a realistic multi-turn conversation (12–20 messages, mostly long answers) with
// facts planted in the *earlier* turns — never in the last exchange, which every brief keeps
// verbatim. Facts sit where they sit in real chats: mid-paragraph in long answers, inside a
// user's long message, in a bullet list, or as a code block that is revised later.
// After the handoff, a follow-up question needs the fact. Generated from a fixed seed.

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pick = (r, a) => a[Math.floor(r() * a.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
function shuffle(r, a) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

const DOMAINS = [
  { name: "payments API", stack: "FastAPI and Postgres", thing: "service", fn: "charge", arg: "currency", cls: "Payment" },
  { name: "ML training pipeline", stack: "PyTorch and Airflow", thing: "pipeline", fn: "train_epoch", arg: "grad_clip", cls: "Trainer" },
  { name: "mobile banking app", stack: "React Native and Node", thing: "app", fn: "fetchBalance", arg: "accountId", cls: "SessionStore" },
  { name: "data warehouse", stack: "dbt and BigQuery", thing: "warehouse", fn: "load_partition", arg: "region", cls: "Loader" },
  { name: "Chrome extension", stack: "Manifest V3 and TypeScript", thing: "extension", fn: "countTokens", arg: "model", cls: "Badge" },
  { name: "inventory system", stack: "Spring Boot and MySQL", thing: "system", fn: "reserveStock", arg: "warehouseId", cls: "StockLedger" },
];

// Generic but varied prose, the bulk of a real assistant answer.
const FILLER = [
  "There are a few trade-offs worth keeping in mind as the project grows.",
  "In practice most teams start simple and only add layers when the pain is real.",
  "Keeping the boundaries between modules clear makes later refactors much cheaper.",
  "Testing this part well usually pays for itself within a few weeks.",
  "It helps to write down the reasoning so future contributors understand the choice.",
  "Observability matters here, so structured logs and a couple of key metrics go a long way.",
  "The second approach is more flexible but noticeably harder to debug.",
  "Error handling should be explicit rather than relying on defaults.",
  "Documentation can stay lightweight as long as the interfaces are stable.",
  "Performance is rarely the first bottleneck; clarity of the data model usually is.",
  "Small, frequent deployments reduce the blast radius of any single change.",
  "A short design note before coding tends to save a lot of back-and-forth.",
  "Configuration should live in one place so environments do not drift apart.",
  "Security reviews are easier when permissions are kept narrow from the start.",
  "The naming conventions you pick now will spread through the codebase, so be consistent.",
  "When in doubt, prefer the boring, well-understood option.",
  "Code review is a good moment to check that edge cases are covered, not just the happy path.",
  "Feature flags let you ship code before it is fully ready without exposing it to users.",
  "A clear ownership model avoids the situation where nobody feels responsible for an incident.",
  "Load testing with realistic data shapes catches surprises that synthetic benchmarks miss.",
  "Most outages come from configuration changes rather than code changes.",
  "Keep migrations backwards compatible so a rollback never needs a data fix.",
  "Caching is powerful but every cache adds a new way for data to be stale.",
  "Interfaces between teams deserve the same care as public APIs.",
  "Retrospectives are most useful when they lead to one or two concrete changes.",
  "Dashboards should answer a question someone actually asks during an incident.",
  "Dependencies are cheap to add and expensive to remove, so add them deliberately.",
  "A good README answers how to run it, how to test it and who to ask.",
  "Readable code beats clever code for anything that will live longer than a sprint.",
  "Automate the checks that people forget, and leave judgement calls to reviewers.",
  "Timeouts should be set everywhere a network call happens, with sensible defaults.",
  "Plan for the second version of the data model before the first one ships.",
];
const para = (r, n) => shuffle(r, FILLER).slice(0, n).join(" ");
// A long answer: lead sentence, several paragraphs; a planted fact goes in a middle paragraph.
const longAnswer = (r, lead, planted = "", heading = "") => {
  const ps = Array.from({ length: 8 }, () => para(r, 6));
  if (planted) ps[3] = `${para(r, 3)} ${planted} ${para(r, 3)}`;
  return [lead, heading ? `## ${heading}` : "", ...ps].filter(Boolean).join("\n\n");
};

const PEOPLE = ["Priya Nair", "Arjun Mehta", "Sara Lindqvist", "Tomás Ruiz", "Mei Chen", "Kwame Asante"];
const TOOLS = [["queue", ["RabbitMQ", "Kafka", "SQS", "NATS"]], ["cache", ["Redis", "Memcached", "Valkey"]], ["auth provider", ["Auth0", "Keycloak", "Cognito", "Clerk"]]];

function conversation(r, d, idx) {
  const port = int(r, 3000, 9900);
  const latency = int(r, 120, 900);
  const owner = pick(r, PEOPLE);
  const [toolKind, toolOpts] = pick(r, TOOLS);
  const tool = pick(r, toolOpts);
  const retries = int(r, 3, 9);
  const deadline = pick(r, ["March 14", "April 2", "May 21", "June 9", "July 30"]);
  const facts = [
    // 1. decision mid-paragraph in a long answer
    { q: `Which ${toolKind} did we decide to use?`, keys: [tool], where: "assistant prose" },
    // 2. a number inside a long user message
    { q: `What response-time limit did I give for the ${d.thing}?`, keys: [String(latency)], where: "user message" },
    // 3. a bullet in a configuration list
    { q: `Which port does the ${d.thing} run on?`, keys: [String(port)], where: "bullet list" },
    // 4. a person mentioned in passing
    { q: `Who owns the production rollout?`, keys: [owner.split(" ")[0]], where: "assistant prose" },
    // 5. code revised later: the latest signature matters
    { q: `What parameters does the latest version of ${d.fn} take?`, keys: [d.arg], where: "revised code" },
    // 6. a retry count in a later answer
    { q: `How many retries did we settle on for failed jobs?`, keys: [String(retries)], where: "assistant prose" },
    // 7. a deadline the user mentioned
    { q: `What is the launch deadline I mentioned?`, keys: [deadline], where: "user message" },
  ];

  const py = !/React|TypeScript|Spring/.test(d.stack);
  const code1 = py
    ? `\`\`\`python\ndef ${d.fn}(amount):\n    result = process(amount)\n    log.info("done %s", result)\n    return result\n\`\`\``
    : `\`\`\`ts\nexport async function ${d.fn}(amount: number) {\n  const result = await process(amount);\n  log.info("done", result);\n  return result;\n}\n\`\`\``;
  const code2 = py
    ? `\`\`\`python\ndef ${d.fn}(amount, ${d.arg}):\n    validate(${d.arg})\n    result = process(amount, ${d.arg})\n    return result\n\`\`\``
    : `\`\`\`ts\nexport async function ${d.fn}(amount: number, ${d.arg}: string) {\n  validate(${d.arg});\n  return process(amount, ${d.arg});\n}\n\`\`\``;
  const clsCode = py
    ? `\`\`\`python\nclass ${d.cls}:\n    def __init__(self, store):\n        self.store = store\n\`\`\``
    : `\`\`\`ts\nexport class ${d.cls} {\n  constructor(private store: Store) {}\n}\n\`\`\``;

  const m = [];
  const U = (text) => m.push({ role: "user", text });
  const A = (text) => m.push({ role: "assistant", text });

  U(`I'm building a ${d.name} with ${d.stack}. Can you help me plan the architecture and the first milestones?`);
  A(longAnswer(r, `Sure — here's a plan for the ${d.name}.`, "", "Architecture"));
  U(`Some context before we go further. ${para(r, 2)} ${pick(r, [
    `The ${d.thing} must respond within ${latency} ms at p95, that's a hard requirement from the client.`,
    `Our client expects p95 responses under ${latency} ms from the ${d.thing}.`,
  ])} ${para(r, 2)} ${pick(r, [`We are aiming to launch by ${deadline}.`, `Launch is planned for ${deadline}.`])} ${para(r, 3)}`);
  A(longAnswer(r, `Got it, that changes a few things.`, pick(r, [
    `After comparing the options for the ${toolKind}, ${tool} is the best fit here, so we'll go with ${tool}.`,
    `For the ${toolKind}, ${tool} fits these needs best.`,
    `The ${toolKind} layer will be ${tool}, which the team already knows well.`,
  ])));
  U(`What should the configuration look like?`);
  A(
    `Here's a sensible starting configuration.\n\n- Runtime: ${d.stack}\n- Port: ${port}\n- Log level: info\n- Health check: /healthz\n\n` +
      para(r, 6) +
      "\n\n" +
      para(r, 5)
  );
  U(`Write the first version of ${d.fn}.`);
  A(`Here's a first version.\n\n${code1}\n\n${para(r, 6)}\n\n${para(r, 6)}`);
  U(`And the ${d.cls} class?`);
  A(`${clsCode}\n\n${para(r, 4)}`);
  U(`How should we handle the production rollout?`);
  A(longAnswer(r, `Roll it out in stages behind a flag.`, pick(r, [
    `${owner} owns the production rollout and signs off on each stage.`,
    `Each stage of the production rollout gets a sign-off from ${owner}.`,
    `As discussed, the person running the production rollout is ${owner}.`,
  ])));
  U(`${d.fn} needs to handle ${d.arg} as well. Update it.`);
  A(`Updated — ${d.fn} now takes ${d.arg}.\n\n${code2}\n\n${para(r, 3)}`);
  U(`What about failed background jobs?`);
  A(longAnswer(r, `Use retries with exponential backoff and a dead-letter queue.`, pick(r, [
    `Let's cap it at ${retries} retries before a job goes to the dead-letter queue.`,
    `A job gets ${retries} retries, then it moves to the dead-letter queue.`,
    `Jobs that still fail after ${retries} attempts land in the dead-letter queue for inspection.`,
  ])));
  const extra = int(r, 4, 9);
  for (let k = 0; k < extra; k++) {
    U(`Any other advice on ${pick(r, ["testing", "monitoring", "documentation", "code review"])}?`);
    A(longAnswer(r, pick(r, ["Yes, a few things.", "A couple of suggestions.", "Here's what I'd add."])));
  }
  // The final exchange (kept verbatim by every brief) contains none of the facts.
  U(`Thanks. Can you summarise the next three steps for this week?`);
  A(`1. Finish the core module and its tests.\n2. Set up CI with linting.\n3. Review the open design questions with the team.\n\n${para(r, 3)}`);

  return { id: `chat-${idx}`, domain: d.name, messages: m, facts };
}

export function buildHandoffCases({ count = 12, seed = 11 } = {}) {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => conversation(r, DOMAINS[i % DOMAINS.length], i));
}

export function isCorrect(answer, keys) {
  const a = String(answer).toLowerCase();
  return keys.every((k) => a.includes(k.toLowerCase()));
}
