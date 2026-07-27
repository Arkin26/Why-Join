/**
 * Generation pipeline for the extension (browser-safe).
 */

import { createLlmClient, isRateLimitError } from "./llm.js";
import {
  buildDraftPrompt,
  buildLightEditPrompt,
  buildStrictRetryPrompt,
} from "./prompts.js";
import { cleanup, looksBrokenGrammar } from "./cleanup.js";
import { looksLikeReasoning, isIncompleteAnswer } from "./answer-guard.js";

const OPENROUTER_FREE_FALLBACKS = [
  "meta-llama/llama-3.3-70b-instruct:free",
  "qwen/qwen3-next-80b-a3b-instruct:free",
  "openai/gpt-oss-20b:free",
  "google/gemma-4-31b-it:free",
];

function buildModelTryList(apiKey, model) {
  const primary = (model || "gemini-3.6-flash").trim();
  const list = [primary];
  if (String(apiKey || "").startsWith("sk-or-") || primary.includes(":free")) {
    for (const m of OPENROUTER_FREE_FALLBACKS) {
      if (!list.includes(m)) list.push(m);
    }
  }
  return list;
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
  return complete(
    llm,
    buildLightEditPrompt(draft, profile, jobDescription),
    profile
  );
}

async function generateStrictRetry(llm, profile, jobDescription) {
  return complete(
    llm,
    buildStrictRetryPrompt(profile, jobDescription),
    profile
  );
}

export async function generateAnswer(
  llm,
  profile,
  jobDescription,
  { draftOnly = true } = {}
) {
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
    looksLikeReasoning(cleaned.text) ||
    looksBrokenGrammar(cleaned.text);

  if (needsRetry) {
    const isFreeModel = /:free\b/i.test(llm.model || "");
    if (
      isIncompleteAnswer(cleaned.text, profile) ||
      looksBrokenGrammar(cleaned.text)
    ) {
      warnings.push(
        looksBrokenGrammar(cleaned.text)
          ? "Answer had broken grammar after cleanup — retrying with a stricter prompt."
          : "Answer was too short or cut off — retrying with a stricter prompt."
      );
      raw = await generateStrictRetry(llm, profile, jobDescription);
      cleaned = cleanup(raw, profile);
      warnings.push(...cleaned.warnings);
    } else if (isFreeModel) {
      warnings.push(
        "Output looked like planning — skipped extra API call to save free-tier quota."
      );
    } else {
      warnings.push(
        "First attempt looked like planning — retrying with a stricter prompt."
      );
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

export function validateInputs({ apiKey, model, jobDescription, profile }) {
  const errors = [];

  if (!String(apiKey || "").trim()) {
    errors.push({
      step: "key",
      message: "Step 1 — Add your API key. It stays on this device only.",
    });
  }
  if (!String(model || "").trim()) {
    errors.push({
      step: "model",
      message:
        "Step 2 — Enter a model name (e.g. gemini-3.6-flash, gpt-4o-mini).",
    });
  }
  if (!String(jobDescription || "").trim()) {
    errors.push({
      step: "jd",
      message: "Step 3 — Paste the job description before generating.",
    });
  }
  if (!String(profile?.background || "").trim()) {
    errors.push({
      step: "prefs",
      message:
        "Step 4 — Add your background in Preferences so the answer sounds like you.",
    });
  }

  return errors;
}

export async function runGeneration({
  apiKey,
  model,
  profile,
  jobDescription,
  draftOnly = true,
}) {
  const inputErrors = validateInputs({
    apiKey,
    model,
    jobDescription,
    profile,
  });
  if (inputErrors.length) {
    const err = new Error(inputErrors.map((e) => e.message).join("\n"));
    err.validation = inputErrors;
    throw err;
  }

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
      if (err.validation) throw err;
      failures.push(`${m}: ${err.message}`);
      const canFallback =
        isRateLimitError(err) &&
        (String(apiKey || "").startsWith("sk-or-") || m.includes(":free"));
      if (!canFallback || m === models[models.length - 1]) {
        if (failures.length > 1) {
          throw new Error(
            `All tried models failed or rate-limited:\n${failures.join("\n")}\n\n` +
              `Wait a bit, or switch to gemini-3.6-flash / gemini-flash-latest with a Google AI Studio key.`
          );
        }
        throw err;
      }
    }
  }

  throw new Error("Generation failed.");
}
