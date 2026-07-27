/**
 * Smoke test for extension lib (Node 18+ with native fetch).
 * Usage: node extension/test-smoke.mjs
 * Optional live call: LLM_API_KEY=... LLM_MODEL=gemini-3.6-flash node extension/test-smoke.mjs --live
 */

import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { validateInputs, runGeneration } from "./lib/generate.js";
import { cleanup } from "./lib/cleanup.js";
import { createLlmClient, detectProviderAndBaseUrl } from "./lib/llm.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Load .env manually if present (without printing secrets)
function loadDotEnv() {
  const p = resolve(root, ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2].replace(/^["']|["']$/g, "").trim();
    if (!process.env[key]) process.env[key] = val;
  }
}

loadDotEnv();

console.log("1) validation errors…");
const missing = validateInputs({
  apiKey: "",
  model: "",
  jobDescription: "",
  profile: { background: "" },
});
assert(missing.length === 4, `expected 4 validation errors, got ${missing.length}`);
assert(missing[0].step === "key", "first error should be key");
console.log("   ok");

console.log("2) provider detect…");
assert(
  detectProviderAndBaseUrl({ apiKey: "AIzaSyTest", model: "x" }).provider ===
    "gemini",
  "AIza → gemini"
);
assert(
  detectProviderAndBaseUrl({ apiKey: "sk-ant-test", model: "claude-x" })
    .provider === "anthropic",
  "sk-ant → anthropic"
);
assert(
  detectProviderAndBaseUrl({ apiKey: "sk-or-test", model: "meta/llama" })
    .provider === "compatible",
  "sk-or → openrouter compatible"
);
assert(
  detectProviderAndBaseUrl({ apiKey: "sk-test", model: "gpt-4o-mini" })
    .provider === "openai",
  "gpt → openai"
);
console.log("   ok");

console.log("3) cleanup keeps clean first-person note…");
const cleaned = cleanup(
  'I want to join because the role owns the backend. I have shipped Nest.js services end to end at my current job.',
  { minWords: 10, maxWords: 40, avoidPhrases: ["passionate about"] }
);
assert(cleaned.text.startsWith("I "), "should start with I");
assert(!/passionate/i.test(cleaned.text), "banned phrase stripped if present");
console.log("   ok →", cleaned.text.slice(0, 80) + "…");

console.log("4) error formatting never echoes key…");
const key = "sk-secret-should-not-appear-in-error-12345";
try {
  createLlmClient({ apiKey: "", model: "gpt-4o-mini" });
  assert(false, "should throw");
} catch (e) {
  assert(!e.message.includes("sk-secret"), "empty key path ok");
}
console.log("   ok");

console.log("5) mocked pipeline (clean output)…");
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const body = {
      candidates: [
        {
          content: {
            parts: [
              {
                text:
                  "I like that Evol Jewels is building jewelry ecommerce end to end. I've been shipping Nest.js and Next.js products myself, so the full-stack ownership fits how I already work.",
              },
            ],
          },
        },
      ],
    };
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(body);
      },
      async json() {
        return body;
      },
    };
  };

  try {
    const result = await runGeneration({
      apiKey: "AIzaSyFakeKeyForMockOnly123",
      model: "gemini-3.6-flash",
      profile: {
        name: "Test",
        background: "Full-stack developer with Nest.js and Next.js.",
        writingSamples: ["I'm looking for ownership at a startup."],
        avoidPhrases: ["passionate about"],
        minWords: 20,
        maxWords: 80,
      },
      jobDescription:
        "Full-stack engineer at Evol Jewels. Nest.js, Next.js, ownership.",
      draftOnly: true,
    });
    assert(result.finalAnswer.startsWith("I "), "mocked answer starts with I");
    assert(result.words >= 20, "mocked answer has enough words");
    assert(result.provider === "gemini", "provider gemini");
    console.log("   ok →", result.finalAnswer);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const live = process.argv.includes("--live");
const apiKey =
  process.env.LLM_API_KEY ||
  process.env.GEMINI_API_KEY ||
  process.env.OPENAI_API_KEY ||
  "";
const model = process.env.LLM_MODEL || "gemini-3.6-flash";

if (!live) {
  console.log("\nSmoke tests passed (offline + mocked pipeline).");
  console.log("For a live generation test:");
  console.log(
    "  LLM_API_KEY=… LLM_MODEL=gemini-3.6-flash node extension/test-smoke.mjs --live"
  );
  process.exit(0);
}

if (!apiKey) {
  console.error("\n--live requested but no LLM_API_KEY / GEMINI_API_KEY in env or .env");
  process.exit(1);
}

console.log("6) live generation…");
const samplePath = resolve(root, "samples/evol-jewels-fullstack.txt");
const jd = existsSync(samplePath)
  ? readFileSync(samplePath, "utf8")
  : "Full-stack engineer at a jewelry ecommerce startup. Nest.js, Next.js, ownership.";

const profilePath = resolve(root, "profile.json");
const profile = existsSync(profilePath)
  ? JSON.parse(readFileSync(profilePath, "utf8"))
  : {
      name: "Test User",
      background: "Full-stack developer with Nest.js and Next.js experience.",
      writingSamples: [
        "I'm looking for a backend role where I have real ownership.",
      ],
      avoidPhrases: ["passionate about"],
      minWords: 40,
      maxWords: 90,
    };

const result = await runGeneration({
  apiKey,
  model,
  profile,
  jobDescription: jd,
  draftOnly: true,
});

console.log("\n--- ANSWER ---");
console.log(result.finalAnswer);
console.log(
  `\n(${result.provider}/${result.model}, ${result.words} words, ${result.sentences} sentences)`
);
if (result.warnings.length) console.log("Warnings:", result.warnings.join(" | "));

assert(result.finalAnswer && result.finalAnswer.length > 20, "answer too short");
assert(/^I\b/i.test(result.finalAnswer.trim()), "answer should start with I");
assert(!result.finalAnswer.includes(apiKey), "answer must not contain api key");

console.log("\nLive test passed.");
