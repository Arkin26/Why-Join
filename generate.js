#!/usr/bin/env node
/**
 * Phase 1: local "why join" generator (multi-provider).
 */

require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { createLlmClient, resolveConfig, isRateLimitError } = require("./llm");
const {
  buildDraftPrompt,
  buildLightEditPrompt,
  buildStrictRetryPrompt,
} = require("./prompts");
const { cleanup } = require("./cleanup");
const { looksLikeReasoning, isIncompleteAnswer } = require("./answer-guard");

const PROFILE_PATH = path.join(__dirname, "profile.json");
const OUTPUT_PATH = path.join(__dirname, "output.txt");

/** If one OpenRouter :free model is rate-limited, try the next. */
const OPENROUTER_FREE_FALLBACKS = [
  "meta-llama/llama-3.3-70b-instruct:free",
  "qwen/qwen3-next-80b-a3b-instruct:free",
  "openai/gpt-oss-20b:free",
  "google/gemma-4-31b-it:free",
];

function buildModelTryList(apiKey, model) {
  const primary = (model || "meta-llama/llama-3.3-70b-instruct:free").trim();
  const list = [primary];
  if (String(apiKey || "").startsWith("sk-or-") || primary.includes(":free")) {
    for (const m of OPENROUTER_FREE_FALLBACKS) {
      if (!list.includes(m)) list.push(m);
    }
  }
  return list;
}

function loadProfile() {
  if (!fs.existsSync(PROFILE_PATH)) {
    throw new Error(`Missing profile.json at ${PROFILE_PATH}`);
  }
  return JSON.parse(fs.readFileSync(PROFILE_PATH, "utf8"));
}

function tokenBudget(profile, model = "") {
  const maxWords = Number(profile.maxWords) || 90;
  const base = Math.max(256, maxWords * 4);
  if (/gemini-3/i.test(model)) return Math.max(1024, base);
  return Math.min(800, base);
}

async function complete(llm, prompt, profile) {
  return llm.complete(prompt, {
    maxTokens: tokenBudget(profile, llm.model),
  });
}

async function generateDraft(llm, profile, jobDescription) {
  return complete(llm, buildDraftPrompt(profile, jobDescription), profile);
}

async function lightEdit(llm, draft, profile, jobDescription) {
  return complete(llm, buildLightEditPrompt(draft, profile, jobDescription), profile);
}

async function humanize(llm, draft, jobDescription, profile) {
  return lightEdit(llm, draft, profile, jobDescription);
}

async function generateStrictRetry(llm, profile, jobDescription) {
  return complete(llm, buildStrictRetryPrompt(profile, jobDescription), profile);
}

/**
 * Full pipeline: generate → optional edit → cleanup → retry if model leaked planning.
 */
async function generateAnswer(llm, profile, jobDescription, { draftOnly = true } = {}) {
  const warnings = [];

  let raw = await generateDraft(llm, profile, jobDescription);
  if (!draftOnly) {
    raw = await lightEdit(llm, raw, profile, jobDescription);
  }

  let cleaned = cleanup(raw, profile);
  warnings.push(...cleaned.warnings);

  const needsRetry =
    isIncompleteAnswer(cleaned.text, profile) ||
    !cleaned.isValid ||
    looksLikeReasoning(cleaned.text);

  if (needsRetry) {
    const isFreeModel = /:free\b/i.test(llm.model || "");
    if (isIncompleteAnswer(cleaned.text, profile)) {
      warnings.push("Answer was too short or cut off — retrying with strict prompt.");
      raw = await generateStrictRetry(llm, profile, jobDescription);
      cleaned = cleanup(raw, profile);
      warnings.push(...cleaned.warnings);
    } else if (isFreeModel) {
      warnings.push(
        "Output looked like planning — skipped extra API call to save free-tier quota."
      );
    } else {
      warnings.push("First attempt looked like planning — retrying with strict prompt.");
      raw = await generateStrictRetry(llm, profile, jobDescription);
      cleaned = cleanup(raw, profile);
      warnings.push(...cleaned.warnings);
    }
  }

  return {
    finalAnswer: cleaned.text,
    words: cleaned.words,
    sentences: cleaned.sentences,
    warnings: [...new Set(warnings)],
    draftOnly,
  };
}

/**
 * Try primary model, then OpenRouter free fallbacks on 429.
 */
async function runGeneration({
  apiKey,
  model,
  profile,
  jobDescription,
  draftOnly = true,
}) {
  const models = buildModelTryList(apiKey, model);
  const failures = [];

  for (const m of models) {
    try {
      const llm = createLlmClient({
        apiKey,
        model: m,
        provider: "auto",
      });
      const result = await generateAnswer(llm, profile, jobDescription, {
        draftOnly,
      });
      if (m !== models[0]) {
        result.warnings.unshift(
          `Rate-limited on "${models[0]}" — switched to "${m}".`
        );
      }
      return {
        ...result,
        provider: llm.provider,
        model: llm.model,
      };
    } catch (err) {
      failures.push(`${m}: ${err.message}`);
      const canFallback =
        isRateLimitError(err) &&
        (String(apiKey || "").startsWith("sk-or-") || m.includes(":free"));
      if (!canFallback || m === models[models.length - 1]) {
        if (failures.length > 1) {
          throw new Error(
            `All tried models are rate-limited:\n${failures.join("\n")}\n\n` +
              `OpenRouter free caps are ~20/min and ~200/day. Wait an hour, or use ` +
              `gemini-2.5-flash with a Google AI Studio key (AIza…) — no OpenRouter needed.`
          );
        }
        throw err;
      }
    }
  }

  throw new Error("Generation failed.");
}

async function readJobDescription(argv) {
  const fileArg = argv.find(
    (a, i) => i >= 2 && !a.startsWith("--") && a !== "--test"
  );

  if (fileArg) {
    const filePath = path.resolve(fileArg);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Job description file not found: ${filePath}`);
    }
    return fs.readFileSync(filePath, "utf8").trim();
  }

  if (process.stdin.isTTY) {
    throw new Error(
      "Usage: node generate.js <path-to-job-description.txt>\n" +
        "   or: cat job.txt | node generate.js\n" +
        "   or: npm run test"
    );
  }

  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) throw new Error("No job description provided on stdin");
  return text;
}

async function runOnce(llm, profile, jobDescription, label) {
  if (label) {
    console.log("\n" + "=".repeat(60));
    console.log(`JOB: ${label}`);
    console.log("=".repeat(60));
  }

  console.log("\nGenerating...");
  const result = await runGeneration({
    apiKey: process.env.LLM_API_KEY,
    model: llm.model,
    profile,
    jobDescription,
    draftOnly: true,
  });

  console.log("\n--- ANSWER ---");
  console.log(result.finalAnswer);
  console.log(`\n(${result.words} words, ${result.sentences} sentences)`);
  if (result.warnings.length) {
    console.log("Warnings:", result.warnings.join(" "));
  }

  return result;
}

async function runTestSuite(llm, profile) {
  const samplesDir = path.join(__dirname, "samples");
  const files = fs
    .readdirSync(samplesDir)
    .filter((f) => f.endsWith(".txt"))
    .sort();

  const results = [];
  for (const file of files) {
    const jobDescription = fs
      .readFileSync(path.join(samplesDir, file), "utf8")
      .trim();
    const result = await runOnce(llm, profile, jobDescription, file);
    results.push({ file, ...result });
  }

  const combined = results
    .map(
      (r) =>
        `=== ${r.file} ===\n\n${r.finalAnswer}\n\n(${r.words} words, ${r.sentences} sentences)` +
        (r.warnings.length ? `\nWarnings: ${r.warnings.join(" ")}` : "") +
        "\n"
    )
    .join("\n");

  fs.writeFileSync(OUTPUT_PATH, combined, "utf8");
  console.log(`\nWrote all results to ${OUTPUT_PATH}`);
}

async function main() {
  const profile = loadProfile();
  const cfg = resolveConfig();
  const llm = createLlmClient();

  console.log(
    `Provider: ${llm.provider} | Model: ${llm.model}` +
      (cfg.baseURL ? ` | Base URL: ${cfg.baseURL}` : "")
  );

  if (process.argv.includes("--test")) {
    await runTestSuite(llm, profile);
    return;
  }

  const jobDescription = await readJobDescription(process.argv);
  const { finalAnswer } = await runOnce(llm, profile, jobDescription);

  fs.writeFileSync(OUTPUT_PATH, finalAnswer + "\n", "utf8");
  console.log(`\nWrote final answer to ${OUTPUT_PATH}`);
}

module.exports = {
  generateDraft,
  lightEdit,
  humanize,
  generateAnswer,
  runGeneration,
  loadProfile,
  cleanup,
};

if (require.main === module) {
  main().catch((err) => {
    console.error("\nError:", err.message || err);
    process.exit(1);
  });
}
