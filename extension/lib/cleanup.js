/**
 * Deterministic post-processing — no LLM.
 */

import {
  looksLikeReasoning,
  extractFinalAnswer,
  countWords,
} from "./answer-guard.js";

const ROBOTIC_OPENERS = [
  /^additionally[,:\s]+/i,
  /^furthermore[,:\s]+/i,
  /^in conclusion[,:\s]+/i,
  /^moreover[,:\s]+/i,
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countSentences(text) {
  return text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

function stripBannedPhrases(text, avoidPhrases = []) {
  let out = text;

  // Rewrite known banned spans into grammatical alternatives BEFORE blanking,
  // otherwise "I'm excited to leverage my X" becomes "I'm my X".
  const spanRewrites = [
    [/\bI'm excited to leverage\b/gi, "I want to use"],
    [/\bI am excited to leverage\b/gi, "I want to use"],
    [/\bexcited to leverage\b/gi, "want to use"],
    [/\bI'm ready to hit the ground running and\b/gi, "I'm ready to"],
    [/\bI'm ready to hit the ground running\b/gi, "I'm ready to contribute"],
    [/\bhit the ground running and\b/gi, ""],
    [/\bhit the ground running\b/gi, "contribute"],
    [/\bleverage my skills\b/gi, "use my skills"],
    [/\bpassionate about\b/gi, "interested in"],
    [/\bthrilled to\b/gi, "glad to"],
  ];
  for (const [re, replacement] of spanRewrites) {
    out = out.replace(re, replacement);
  }

  for (const phrase of avoidPhrases) {
    if (!phrase || !phrase.trim()) continue;
    const re = new RegExp(escapeRegExp(phrase.trim()), "gi");
    out = out.replace(re, "");
  }
  return out.replace(/\s{2,}/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
}

/**
 * Repair wreckage left after banned-phrase / fast-learner rewrites.
 */
function healCleanupDebris(text) {
  let out = text;
  const heals = [
    [/\bI'm\s+my\b/gi, "I'm using my"],
    [/\bI am\s+my\b/gi, "I am using my"],
    [/\bI'm ready to\s+and\b/gi, "I'm ready to"],
    [/\bI am ready to\s+and\b/gi, "I am ready to"],
    [/\bready to\s+and\b/gi, "ready to"],
    [/\bto\s+and\b/gi, "to"],
    [/\bI thrives\b/gi, "I thrive"],
    [/\bI loves\b/gi, "I love"],
    [/\bI owns\b/gi, "I own"],
    [/\bI'm a who\b/gi, "I"],
    [/\bI am a who\b/gi, "I"],
    [/\ba\s+who\b/gi, "who"],
    [/\band\s+and\b/gi, "and"],
    [/\b,\s*,/g, ","],
  ];
  for (const [re, replacement] of heals) {
    out = out.replace(re, replacement);
  }
  return out.replace(/\s{2,}/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
}

function stripRoboticOpeners(text) {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => {
      let s = sentence.trim();
      for (const re of ROBOTIC_OPENERS) {
        s = s.replace(re, "");
      }
      if (s.length) s = s.charAt(0).toUpperCase() + s.slice(1);
      return s;
    })
    .filter(Boolean)
    .join(" ");
}

/**
 * Fix common broken conjugations models sometimes emit when prompted to be "casual".
 * Keep this list small and conservative — don't rewrite meaning.
 */
function fixCommonGrammar(text) {
  let out = text;
  const fixes = [
    [/\bI'm apply\b/gi, "I'm applying"],
    [/\bI am apply\b/gi, "I am applying"],
    [/\bI apply for this\b/gi, "I'm applying for this"],
    [/\bI can to\b/gi, "I can"],
    [/\bI want to to\b/gi, "I want to"],
    // Keep subject+verb agreement — never leave "I thrives"
    [/\bI'm a fast learner who thrives\b/gi, "I thrive"],
    [/\bI am a fast learner who thrives\b/gi, "I thrive"],
    [/\bI'm a fast learner who loves\b/gi, "I love"],
    [/\bI am a fast learner who loves\b/gi, "I love"],
    [/\bI'm a fast learner who\b/gi, "I"],
    [/\bI am a fast learner who\b/gi, "I"],
    [/\bI(?:'m| am) a fast learner\b/gi, "I learn quickly"],
  ];
  for (const [re, replacement] of fixes) {
    out = out.replace(re, replacement);
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

/** Detect debris that means cleanup still left broken English. */
export function looksBrokenGrammar(text) {
  const t = text || "";
  return (
    /\bI'm\s+my\b/i.test(t) ||
    /\bI am\s+my\b/i.test(t) ||
    /\bI thrives\b/i.test(t) ||
    /\bI loves\b/i.test(t) ||
    /\bready to\s+and\b/i.test(t) ||
    /\bto\s+and\b/i.test(t) ||
    /\bI'm a who\b/i.test(t) ||
    /\bI'm apply\b/i.test(t) ||
    /\bI can to\b/i.test(t) ||
    /\b(\bto|\band|\bwith|\bfor)\.\s*$/i.test(t)
  );
}

function enforceMaxWords(text, maxWords) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();

  const sentenceChunks = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const kept = [];
  let count = 0;
  for (const chunk of sentenceChunks) {
    const sentence = chunk.trim();
    if (!sentence) continue;
    const sw = sentence.split(/\s+/).filter(Boolean).length;
    if (count + sw > maxWords) break;
    kept.push(sentence);
    count += sw;
  }

  if (kept.length) return kept.join(" ");

  let truncated = words.slice(0, maxWords).join(" ");
  truncated = truncated.replace(/[,:;–—-]\s*$/, "");
  if (!/[.!?]$/.test(truncated)) truncated += ".";
  return truncated;
}

export function cleanup(text, profile = {}) {
  const warnings = [];
  let out = (text || "").trim();

  if (
    (out.startsWith('"') && out.endsWith('"')) ||
    (out.startsWith("'") && out.endsWith("'"))
  ) {
    out = out.slice(1, -1).trim();
  }

  // Only extract when the model leaked planning — otherwise we can
  // accidentally chop tech terms like Nest.js / Next.js on the "." .
  if (looksLikeReasoning(out)) {
    const beforeExtract = out;
    out = extractFinalAnswer(out);
    if (out !== beforeExtract) {
      warnings.push("Stripped model planning; kept first-person note only.");
    }
  }

  // Grammar fixes first (while full phrases like "fast learner" are still intact),
  // then rewrite/strip banned phrases, then heal debris left by deletions.
  out = fixCommonGrammar(out);
  out = stripBannedPhrases(out, profile.avoidPhrases || []);
  out = stripRoboticOpeners(out);
  out = healCleanupDebris(out);
  // Strip AI-ish dash punctuation from the final note.
  out = out
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s*–\s*/g, ", ")
    .replace(/\s+--\s+/g, ", ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .trim();

  let minWords = Number(profile.minWords) || 40;
  let maxWords = Number(profile.maxWords) || 90;
  if (minWords > maxWords) minWords = Math.max(20, Math.floor(maxWords * 0.7));

  const beforeCap = countWords(out);
  if (beforeCap > maxWords) {
    out = enforceMaxWords(out, maxWords);
    warnings.push(`Trimmed to ${maxWords} words (was ${beforeCap}).`);
  }

  if (looksBrokenGrammar(out)) {
    warnings.push("Cleanup left awkward grammar — consider regenerating.");
  }

  const words = countWords(out);
  const sentences = countSentences(out);

  if (looksLikeReasoning(out)) {
    warnings.push(
      "Output may still contain planning text — try again or use a different model."
    );
  }
  if (words < minWords) {
    warnings.push(`Short (${words} words; target ${minWords}–${maxWords}).`);
  }

  return {
    text: out,
    warnings,
    words,
    sentences,
    isValid: !looksLikeReasoning(out),
  };
}
