/**
 * Browser-safe multi-provider LLM client (fetch only — no Node SDKs).
 * Auto-detects from model name + API key shape.
 */

const GEMINI_API_ROOT = "https://generativelanguage.googleapis.com/v1beta";

const KNOWN_BASE_URLS = {
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com",
  openai: "https://api.openai.com/v1",
};

export function detectProviderAndBaseUrl({
  model,
  apiKey,
  provider,
  baseURL,
} = {}) {
  const explicit = (provider || "").toLowerCase().trim();
  if (explicit && explicit !== "auto") {
    return {
      provider: explicit === "google" ? "gemini" : explicit,
      baseURL: baseURL || undefined,
    };
  }

  const m = String(model || "").toLowerCase().trim();
  const k = String(apiKey || "").trim();

  // Google AI Studio keys are usually AIza…; some newer keys use AQ.…
  if (k.startsWith("AIza") || k.startsWith("AQ.")) {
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

  if (m.startsWith("gemini") || m.startsWith("gemma") || m.includes("gemini-")) {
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

  if (k.startsWith("sk-")) {
    return { provider: "openai", baseURL: baseURL || undefined };
  }

  throw new Error(
    `Could not detect provider from model "${model || "(empty)"}". ` +
      `Try a clear name like gemini-3.6-flash, gpt-4o-mini, or claude-sonnet-4-20250514.`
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

export function isRateLimitError(err) {
  const status = err?.status || err?.response?.status || err?.httpStatus;
  const body = err?.error?.message || err?.message || String(err);
  return (
    status === 429 ||
    /429|rate.?limit|quota|RESOURCE_EXHAUSTED|too many requests/i.test(body)
  );
}

async function withRateLimitRetry(fn) {
  const delaysMs = [0, 8_000, 20_000];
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

/** Never echo the raw API key in user-facing errors. */
function redactSecrets(text, apiKey) {
  let out = String(text || "");
  if (apiKey && apiKey.length > 8) {
    out = out.split(apiKey).join("[redacted-key]");
  }
  return out;
}

export function formatLlmError(err, { provider, model, baseURL, apiKey }) {
  const status = err?.status || err?.response?.status || err?.httpStatus;
  const body = redactSecrets(
    err?.error?.message ||
      err?.message ||
      (typeof err === "string" ? err : String(err)),
    apiKey
  );

  const isOrFree =
    String(model || "").includes(":free") ||
    (baseURL || "").includes("openrouter.ai");

  if (status === 404 || /404/.test(body)) {
    const hint =
      provider === "gemini"
        ? ` "${model}" isn’t available for this Google key. Try gemini-3.6-flash, gemini-3.5-flash, or gemini-flash-latest.`
        : ` Check that the model name matches your key’s provider.`;
    return new Error(`Model not found (404): ${body}.${hint}`);
  }

  if (isRateLimitError(err)) {
    const hint = isOrFree
      ? " OpenRouter free tier is ~20/min and ~200/day. Wait, or use a Gemini / OpenAI key."
      : " Wait 30–60 seconds and try again.";
    return new Error(`Rate limit / quota (429): ${body}.${hint}`);
  }

  if (status === 401 || status === 403) {
    return new Error(
      `Auth failed (${status}): check your API key for ${provider}. ${body}`
    );
  }

  if (status === 400) {
    return new Error(`Bad request (400) [${provider}/${model}]: ${body}`);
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

async function anthropicComplete(apiKey, model, prompt, maxTokens) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: prompt }],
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

  const textBlock = (data.content || []).find((b) => b.type === "text");
  if (!textBlock?.text) throw new Error("Anthropic returned no text content");
  return textBlock.text.trim();
}

function extractChatText(completion) {
  const choice = completion?.choices?.[0];
  const message = choice?.message || {};

  if (typeof message.content === "string" && message.content.trim()) {
    return message.content.trim();
  }

  if (Array.isArray(message.content)) {
    const joined = message.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.text) return part.text;
        return "";
      })
      .join("")
      .trim();
    if (joined) return joined;
  }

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
    "API returned no text",
    finish ? `finish_reason=${finish}` : null,
    nestedErr ? `provider_error=${nestedErr}` : null,
    "Retry once, or pick a different model.",
  ].filter(Boolean);
  return new Error(parts.join(". "));
}

async function openAiCompatibleComplete({
  apiKey,
  model,
  prompt,
  maxTokens,
  baseURL,
}) {
  const root = (baseURL || KNOWN_BASE_URLS.openai).replace(/\/$/, "");
  const url = `${root}/chat/completions`;
  const isOpenRouter = root.includes("openrouter.ai");

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
  if (isOpenRouter) {
    headers["HTTP-Referer"] = "https://github.com/wellfound-bot";
    headers["X-Title"] = "Why Join Extension";
  }

  const request = async () => {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: 0.7,
        messages: [{ role: "user", content: prompt }],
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
    return data;
  };

  let completion = await request();
  let text = extractChatText(completion);

  if (!text && isOpenRouter) {
    await sleep(1500);
    completion = await request();
    text = extractChatText(completion);
  }

  if (!text) throw emptyCompletionError(completion);
  return text;
}

function defaultModelFor(provider) {
  if (provider === "gemini") return "gemini-3.6-flash";
  if (provider === "anthropic") return "claude-sonnet-4-20250514";
  if (provider === "openai") return "gpt-4o-mini";
  return "";
}

/**
 * Guess provider label for UI without throwing.
 */
export function peekProvider({ apiKey, model } = {}) {
  try {
    return detectProviderAndBaseUrl({ apiKey, model, provider: "auto" })
      .provider;
  } catch {
    return "auto";
  }
}

export function createLlmClient(overrides = {}) {
  const cleaned = Object.fromEntries(
    Object.entries(overrides).filter(
      ([, v]) => v !== undefined && v !== null && String(v).trim() !== ""
    )
  );

  const apiKey = String(cleaned.apiKey || "").trim();
  const modelInput = String(cleaned.model || "").trim();

  if (!apiKey) {
    throw new Error(
      "Add your API key first (step 1). Keys stay on this device — never uploaded to us."
    );
  }
  if (!modelInput) {
    throw new Error(
      "Enter a model name (step 2), e.g. gemini-3.6-flash, gpt-4o-mini, or claude-sonnet-4-20250514."
    );
  }

  const detected = detectProviderAndBaseUrl({
    apiKey,
    model: modelInput,
    provider: cleaned.provider || "auto",
    baseURL: cleaned.baseURL,
  });

  const cfg = {
    apiKey,
    model: modelInput || defaultModelFor(detected.provider),
    provider: detected.provider,
    baseURL: cleaned.baseURL || detected.baseURL,
  };

  if (cfg.provider === "gemini") {
    const model = normalizeGeminiModelId(cfg.model);
    return {
      provider: "gemini",
      model,
      async complete(prompt, { maxTokens = 500 } = {}) {
        try {
          return await withRateLimitRetry(() =>
            geminiGenerateContent(cfg.apiKey, model, prompt, maxTokens)
          );
        } catch (err) {
          throw formatLlmError(err, { ...cfg, model });
        }
      },
    };
  }

  if (cfg.provider === "anthropic") {
    return {
      provider: "anthropic",
      model: cfg.model,
      async complete(prompt, { maxTokens = 500 } = {}) {
        try {
          return await withRateLimitRetry(() =>
            anthropicComplete(cfg.apiKey, cfg.model, prompt, maxTokens)
          );
        } catch (err) {
          throw formatLlmError(err, cfg);
        }
      },
    };
  }

  if (cfg.provider === "openai" || cfg.provider === "compatible") {
    return {
      provider: cfg.provider,
      model: cfg.model,
      async complete(prompt, { maxTokens = 800 } = {}) {
        try {
          return await withRateLimitRetry(() =>
            openAiCompatibleComplete({
              apiKey: cfg.apiKey,
              model: cfg.model,
              prompt,
              maxTokens,
              baseURL: cfg.baseURL,
            })
          );
        } catch (err) {
          throw formatLlmError(err, cfg);
        }
      },
    };
  }

  throw new Error(`Unknown provider "${cfg.provider}" after auto-detect.`);
}
