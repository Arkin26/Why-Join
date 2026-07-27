/**
 * Multi-provider LLM client — auto-detects from model name + API key.
 * Users only need: LLM_API_KEY + LLM_MODEL (or paste both in the UI).
 *
 * Supported (auto):
 *   gemini-* / AIza… keys  → Google AI Studio (native)
 *   claude-* / sk-ant-…    → Anthropic
 *   gpt-*, o1*, o3* / sk-… → OpenAI
 *   gsk_…                  → Groq
 *   sk-or-… / vendor/model → OpenRouter
 *   deepseek-*             → DeepSeek
 */

const Anthropic = require("@anthropic-ai/sdk");
const OpenAI = require("openai");

const GEMINI_API_ROOT = "https://generativelanguage.googleapis.com/v1beta";

const KNOWN_BASE_URLS = {
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com",
};

function resolveConfig() {
  const apiKey =
    process.env.LLM_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.OPENAI_API_KEY;

  const model =
    process.env.LLM_MODEL ||
    process.env.GEMINI_MODEL ||
    process.env.ANTHROPIC_MODEL ||
    process.env.OPENAI_MODEL ||
    "";

  const explicitProvider = (process.env.LLM_PROVIDER || "").toLowerCase().trim();
  const baseURL =
    process.env.LLM_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    undefined;

  return { provider: explicitProvider || "auto", apiKey, model, baseURL };
}

/**
 * Infer provider + base URL from model id and/or key shape.
 */
function detectProviderAndBaseUrl({ model, apiKey, provider, baseURL } = {}) {
  const explicit = (provider || "").toLowerCase().trim();
  if (explicit && explicit !== "auto") {
    return {
      provider: explicit === "google" ? "gemini" : explicit,
      baseURL: baseURL || undefined,
    };
  }

  const m = String(model || "").toLowerCase().trim();
  const k = String(apiKey || "").trim();

  // Key-first for unambiguous hosts
  if (k.startsWith("AIza")) {
    return { provider: "gemini", baseURL: undefined };
  }
  if (k.startsWith("sk-ant-")) {
    return { provider: "anthropic", baseURL: undefined };
  }
  if (k.startsWith("gsk_")) {
    return { provider: "compatible", baseURL: baseURL || KNOWN_BASE_URLS.groq };
  }
  if (k.startsWith("sk-or-")) {
    return {
      provider: "compatible",
      baseURL: baseURL || KNOWN_BASE_URLS.openrouter,
    };
  }

  // Model-name patterns
  if (
    m.startsWith("gemini") ||
    m.startsWith("gemma") ||
    m.includes("gemini-")
  ) {
    return { provider: "gemini", baseURL: undefined };
  }
  if (m.startsWith("claude")) {
    return { provider: "anthropic", baseURL: undefined };
  }
  if (m.startsWith("deepseek")) {
    return {
      provider: "compatible",
      baseURL: baseURL || KNOWN_BASE_URLS.deepseek,
    };
  }
  if (m.includes("/")) {
    // OpenRouter-style: anthropic/claude-3.5-sonnet, google/gemini-…
    return {
      provider: "compatible",
      baseURL: baseURL || KNOWN_BASE_URLS.openrouter,
    };
  }
  if (
    m.startsWith("gpt-") ||
    m.startsWith("chatgpt-") ||
    m.startsWith("o1") ||
    m.startsWith("o3") ||
    m.startsWith("o4")
  ) {
    return { provider: "openai", baseURL: undefined };
  }
  if (
    m.includes("llama") ||
    m.includes("mixtral") ||
    m.includes("gemma2") ||
    m.includes("qwen")
  ) {
    return { provider: "compatible", baseURL: baseURL || KNOWN_BASE_URLS.groq };
  }

  // Generic OpenAI-looking key
  if (k.startsWith("sk-")) {
    return { provider: "openai", baseURL: baseURL || undefined };
  }

  throw new Error(
    `Could not detect provider from model "${model || "(empty)"}". ` +
      `Use a clear model name such as gemini-3.6-flash, gpt-4o-mini, or claude-sonnet-4-20250514.`
  );
}

function normalizeGeminiModelId(model) {
  return String(model || "")
    .trim()
    .replace(/^models\//, "");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRateLimitError(err) {
  const status = err?.status || err?.response?.status || err?.httpStatus;
  const body = err?.error?.message || err?.message || String(err);
  return (
    status === 429 ||
    /429|rate.?limit|quota|RESOURCE_EXHAUSTED|too many requests/i.test(body)
  );
}

/** Retry on 429 — OpenRouter free tier is ~20/min. */
async function withRateLimitRetry(fn, cfg) {
  const delaysMs = [0, 10_000, 25_000];
  let lastErr;
  for (let i = 0; i < delaysMs.length; i++) {
    if (delaysMs[i] > 0) await sleep(delaysMs[i]);
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRateLimitError(err) || i === delaysMs.length - 1) throw err;
    }
  }
  throw lastErr;
}

function formatLlmError(err, { provider, model, baseURL }) {
  const status = err?.status || err?.response?.status || err?.httpStatus;
  const body =
    err?.error?.message ||
    err?.message ||
    (typeof err === "string" ? err : String(err));

  const isOrFree =
    String(model || "").includes(":free") ||
    (baseURL || "").includes("openrouter.ai");

  if (status === 404 || /404/.test(body)) {
    const hint =
      provider === "gemini"
        ? ` "${model}" isn’t available for this Google key. Try gemini-3.6-flash, gemini-3.5-flash, or gemini-flash-latest.`
        : ` Check that the model name matches your key’s provider.`;
    return new Error(`LLM 404 (model not found): ${body}.${hint}`);
  }

  if (isRateLimitError(err)) {
    const hint = isOrFree
      ? " OpenRouter free tier is ~20 requests/min and ~200/day per model. Wait 30–60 seconds, keep Draft only on, or try meta-llama/llama-3.3-70b-instruct:free / gemini-3.6-flash (Google AI Studio key)."
      : " Wait 30–60 seconds and try again.";
    return new Error(`LLM 429 (rate limit / quota): ${body}.${hint}`);
  }

  if (status === 401 || status === 403) {
    return new Error(`LLM ${status} (auth): ${body}. Check your API key.`);
  }

  return new Error(
    `LLM error${status ? ` ${status}` : ""} [${provider}/${model}]: ${body}`
  );
}

async function geminiGenerateContent(apiKey, model, prompt, maxTokens) {
  const modelId = normalizeGeminiModelId(model);
  const url = `${GEMINI_API_ROOT}/models/${encodeURIComponent(modelId)}:generateContent`;
  const isGemini3 = /gemini-3/i.test(modelId);

  const generationConfig = {
    // Gemini 3.x burns most of the budget on "thinking" unless minimal — need headroom
    maxOutputTokens: isGemini3 ? Math.max(maxTokens, 1024) : maxTokens,
  };

  if (isGemini3) {
    generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
  } else {
    generationConfig.temperature = 0.7;
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig,
    }),
  });

  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }

  if (!res.ok) {
    const msg =
      data?.error?.message ||
      (raw && raw.slice(0, 300)) ||
      `${res.status} ${res.statusText}`;
    const err = new Error(msg);
    err.httpStatus = res.status;
    throw err;
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => !p.thought)
    .map((p) => p.text || "")
    .join("")
    .trim();

  if (!text) {
    const block = data?.candidates?.[0]?.finishReason;
    throw new Error(
      `Gemini returned empty text${block ? ` (finishReason: ${block})` : ""}`
    );
  }

  return text;
}

async function listGeminiModels(apiKey) {
  if (!apiKey) throw new Error("API key required to list Gemini models");

  const res = await fetch(`${GEMINI_API_ROOT}/models`, {
    headers: { "x-goog-api-key": apiKey },
  });
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    const msg = data?.error?.message || raw || `${res.status}`;
    const err = new Error(msg);
    err.httpStatus = res.status;
    throw err;
  }

  return (data.models || [])
    .filter((m) =>
      (m.supportedGenerationMethods || []).includes("generateContent")
    )
    .map((m) => ({
      id: normalizeGeminiModelId(m.name),
      displayName: m.displayName || normalizeGeminiModelId(m.name),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function extractChatText(completion) {
  const choice = completion?.choices?.[0];
  const message = choice?.message || {};

  // Standard string content
  if (typeof message.content === "string" && message.content.trim()) {
    return message.content.trim();
  }

  // Content as array of parts (some providers)
  if (Array.isArray(message.content)) {
    const joined = message.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.text) return part.text;
        if (part?.type === "text" && part?.text) return part.text;
        return "";
      })
      .join("")
      .trim();
    if (joined) return joined;
  }

  // Reasoning / thinking fields used by some OpenRouter models
  if (typeof message.reasoning === "string" && message.reasoning.trim()) {
    return message.reasoning.trim();
  }
  if (
    typeof message.reasoning_content === "string" &&
    message.reasoning_content.trim()
  ) {
    return message.reasoning_content.trim();
  }

  return "";
}

function emptyCompletionError(completion) {
  const choice = completion?.choices?.[0];
  const finish = choice?.finish_reason;
  const nestedErr = choice?.error?.message || completion?.error?.message;
  const parts = [
    "OpenRouter/compatible API returned no text",
    finish ? `finish_reason=${finish}` : null,
    nestedErr ? `provider_error=${nestedErr}` : null,
    "Free models often cold-start — retry once, or pick a different free model on openrouter.ai/models",
  ].filter(Boolean);
  return new Error(parts.join(". "));
}

function createLlmClient(overrides = {}) {
  const cleaned = Object.fromEntries(
    Object.entries(overrides).filter(
      ([, v]) => v !== undefined && v !== null && String(v).trim() !== ""
    )
  );
  const resolved = { ...resolveConfig(), ...cleaned };
  const detected = detectProviderAndBaseUrl(resolved);
  const cfg = {
    ...resolved,
    provider: detected.provider,
    baseURL: cleaned.baseURL || detected.baseURL || resolved.baseURL,
    model: resolved.model || defaultModelFor(detected.provider),
  };

  if (!cfg.apiKey) {
    throw new Error("No API key set. Paste your key in the UI (or set LLM_API_KEY in .env).");
  }
  if (!cfg.model) {
    throw new Error(
      "No model set. Enter a model name like gemini-3.6-flash, gpt-4o-mini, or claude-sonnet-4-20250514."
    );
  }

  if (cfg.provider === "gemini") {
    const model = normalizeGeminiModelId(cfg.model);
    return {
      provider: "gemini",
      model,
      async complete(prompt, { maxTokens = 500 } = {}) {
        try {
          return await withRateLimitRetry(
            () => geminiGenerateContent(cfg.apiKey, model, prompt, maxTokens),
            cfg
          );
        } catch (err) {
          throw formatLlmError(err, { provider: "gemini", model, baseURL: cfg.baseURL });
        }
      },
    };
  }

  if (cfg.provider === "anthropic") {
    const client = new Anthropic({ apiKey: cfg.apiKey });
    return {
      provider: "anthropic",
      model: cfg.model,
      async complete(prompt, { maxTokens = 500 } = {}) {
        try {
          return await withRateLimitRetry(async () => {
            const message = await client.messages.create({
              model: cfg.model,
              max_tokens: maxTokens,
              messages: [{ role: "user", content: prompt }],
            });
            const textBlock = message.content.find((b) => b.type === "text");
            if (!textBlock) throw new Error("Anthropic returned no text content");
            return textBlock.text.trim();
          }, cfg);
        } catch (err) {
          throw formatLlmError(err, cfg);
        }
      },
    };
  }

  if (cfg.provider === "openai" || cfg.provider === "compatible") {
    const isOpenRouter = (cfg.baseURL || "").includes("openrouter.ai");
    const client = new OpenAI({
      apiKey: cfg.apiKey,
      ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
      ...(isOpenRouter
        ? {
            defaultHeaders: {
              "HTTP-Referer": "http://localhost:3847",
              "X-Title": "wellfound-bot",
            },
          }
        : {}),
    });
    return {
      provider: cfg.provider,
      model: cfg.model,
      async complete(prompt, { maxTokens = 800 } = {}) {
        try {
          return await withRateLimitRetry(async () => {
            const request = async () =>
              client.chat.completions.create({
                model: cfg.model,
                max_tokens: maxTokens,
                temperature: 0.7,
                messages: [{ role: "user", content: prompt }],
              });

            let completion = await request();
            let text = extractChatText(completion);

            if (!text && isOpenRouter) {
              await sleep(1500);
              completion = await request();
              text = extractChatText(completion);
            }

            if (!text) throw emptyCompletionError(completion);
            return text;
          }, cfg);
        } catch (err) {
          throw formatLlmError(err, cfg);
        }
      },
    };
  }

  throw new Error(`Unknown provider "${cfg.provider}" after auto-detect.`);
}

function defaultModelFor(provider) {
  if (provider === "gemini") return "gemini-3.6-flash";
  if (provider === "anthropic") return "claude-sonnet-4-20250514";
  if (provider === "openai") return "gpt-4o-mini";
  return "";
}

module.exports = {
  createLlmClient,
  resolveConfig,
  detectProviderAndBaseUrl,
  listGeminiModels,
  isRateLimitError,
};
