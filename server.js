/**
 * Phase 1 local test UI server.
 * Usage: npm run ui  →  open http://localhost:3847
 */

require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const { createLlmClient, resolveConfig, listGeminiModels } = require("./llm");
const { runGeneration, loadProfile } = require("./generate");

const PORT = Number(process.env.UI_PORT) || 3847;
const PUBLIC_DIR = path.join(__dirname, "public");
const PROFILE_PATH = path.join(__dirname, "profile.json");
const OUTPUT_PATH = path.join(__dirname, "output.txt");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res) {
  let urlPath = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    return res.end("Not found");
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

function normalizeProfile(input = {}) {
  const base = loadProfile();
  const list = (v, fallback) => {
    if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
    if (typeof v === "string") {
      return v
        .split(/\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return fallback;
  };

  return {
    ...base,
    name: (input.name || base.name || "").trim(),
    background: (input.background || base.background || "").trim(),
    tone: (input.tone || base.tone || "").trim(),
    writingSamples: list(input.writingSamples, base.writingSamples || []),
    mustMention: list(input.mustMention, base.mustMention || []),
    avoidPhrases: list(input.avoidPhrases, base.avoidPhrases || []),
    preferredActionWords: list(
      input.preferredActionWords,
      base.preferredActionWords || []
    ),
    preferredLength:
      input.preferredLength || base.preferredLength || "70–120 words",
    minWords: Number(input.minWords) || base.minWords || 70,
    maxWords: Number(input.maxWords) || base.maxWords || 120,
  };
}

async function handleGenerate(req, res) {
  try {
    const body = await readBody(req);
    const jobDescription = (body.jobDescription || "").trim();
    if (!jobDescription) {
      return sendJson(res, 400, { error: "Job description is required." });
    }

    const profile = normalizeProfile(body.profile);
    const draftOnly = body.draftOnly !== false;
    const result = await runGeneration({
      apiKey: body.apiKey || undefined,
      model: body.model || undefined,
      profile,
      jobDescription,
      draftOnly,
    });

    fs.writeFileSync(OUTPUT_PATH, result.finalAnswer + "\n", "utf8");

    sendJson(res, 200, {
      provider: result.provider,
      model: result.model,
      draftOnly,
      finalAnswer: result.finalAnswer,
      words: result.words,
      sentences: result.sentences,
      warnings: result.warnings,
    });
  } catch (err) {
    console.error("[generate]", err.message || err);
    sendJson(res, 500, { error: err.message || String(err) });
  }
}

function handleGetConfig(_req, res) {
  const cfg = resolveConfig();
  let profile = {};
  try {
    profile = loadProfile();
  } catch {
    profile = {};
  }

  sendJson(res, 200, {
    provider: cfg.provider,
    model: cfg.model,
    baseURL: cfg.baseURL || "",
    hasApiKey: Boolean(cfg.apiKey),
    // Never send the real key to the browser — only whether one is loaded from .env
    profile,
  });
}

function handleSaveProfile(req, res) {
  readBody(req)
    .then((body) => {
      const profile = normalizeProfile(body.profile || body);
      fs.writeFileSync(PROFILE_PATH, JSON.stringify(profile, null, 2) + "\n");
      sendJson(res, 200, { ok: true, profile });
    })
    .catch((err) => sendJson(res, 400, { error: err.message }));
}

async function handleListGeminiModels(req, res) {
  try {
    const body = await readBody(req);
    const apiKey =
      (body.apiKey || "").trim() ||
      process.env.LLM_API_KEY ||
      process.env.GEMINI_API_KEY ||
      "";
    const models = await listGeminiModels(apiKey);
    sendJson(res, 200, { models });
  } catch (err) {
    console.error("[gemini-models]", err.message || err);
    sendJson(res, 500, { error: err.message || String(err) });
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/config") {
    return handleGetConfig(req, res);
  }
  if (req.method === "POST" && req.url === "/api/generate") {
    return handleGenerate(req, res);
  }
  if (req.method === "POST" && req.url === "/api/profile") {
    return handleSaveProfile(req, res);
  }
  if (req.method === "POST" && req.url === "/api/gemini-models") {
    return handleListGeminiModels(req, res);
  }
  if (req.method === "GET") {
    return serveStatic(req, res);
  }
  res.writeHead(405);
  res.end("Method not allowed");
});

server.listen(PORT, () => {
  console.log(`Test UI: http://localhost:${PORT}`);
  console.log("Paste a job description, tweak profile/provider, hit Generate.");
});
