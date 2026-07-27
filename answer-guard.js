/**
 * Detect and strip model planning / chain-of-thought leaks.
 */

function countWords(text) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function countSentences(text) {
  return text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

/** Truncated mid-sentence or far below min word count. */
function isIncompleteAnswer(text, profile = {}) {
  const t = (text || "").trim();
  if (!t) return true;

  const words = countWords(t);
  const minWords = Number(profile.minWords) || 40;

  if (words < 12) return true;
  if (words < minWords * 0.5) return true;
  if (words < minWords && !/[.!?]["']?\s*$/.test(t)) return true;
  if (words < minWords * 0.75 && countSentences(t) < 2) return true;

  return false;
}

const REASONING_MARKERS = [
  /the job is (a|an)\b/i,
  /the candidate is\b/i,
  /i need to write\b/i,
  /first-person note\b/i,
  /sounds like arkin\b/i,
  /links 1-2\b/i,
  /\bjd is\b/i,
  /pre-sales\/technical/i,
  /i'll pick\b/i,
  /let me (think|draft|count|trim)\b/i,
  /\*\*why the (company|problem|candidate)\*\*/i,
  /write a short\b/i,
  /one concrete thing from the jd\b/i,
  /based in nagpur\. the jd/i,
  /candidate.*arkin singh/i,
  /arkin singh.*backend-leaning/i,
  /remote-friendly \(note/i,
  /must do\b/i,
  /weave these ideas\b/i,
  /word count check\b/i,
];

function looksLikeReasoning(text) {
  const t = (text || "").trim();
  if (!t) return true;

  if (REASONING_MARKERS.some((re) => re.test(t))) return true;

  // Numbered planning lists: "1. Sounds like..."
  if (/^\s*\d+\.\s/m.test(t) && t.split(/\n/).filter((l) => /^\s*\d+\./.test(l)).length >= 2) {
    return true;
  }

  // Real notes start with I pretty quickly
  const head = t.slice(0, 120);
  if (!/\b(I|I'm|I've|I would|I have|I want|I'd)\b/i.test(head)) {
    return true;
  }

  // Third-person about the candidate
  if (/\b(the candidate|arkin singh,? a)\b/i.test(t)) return true;

  return false;
}

/**
 * Pull first-person sentences out of a reasoning blob.
 */
function extractFirstPersonNote(text) {
  const t = (text || "").trim();
  if (!t) return t;

  // Quoted note
  const quoted = t.match(/["“]([^"”]{25,})["”]/);
  if (quoted?.[1] && !looksLikeReasoning(quoted[1])) {
    return quoted[1].trim();
  }

  // Collect sentences that start with I (application voice)
  const chunks = t.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [t];
  const noteSentences = chunks
    .map((s) => s.trim())
    .filter((s) => {
      if (countWords(s) < 4) return false;
      if (looksLikeReasoning(s)) return false;
      return /^(I|I'm|I've|I would|I have|I want|I'd)\b/i.test(s);
    });

  if (noteSentences.length) {
    return noteSentences.join(" ").trim();
  }

  return t;
}

function extractFinalAnswer(text) {
  let out = extractFirstPersonNote(text);
  if (!looksLikeReasoning(out)) return out;

  // Last resort: last paragraph that starts with I
  const paras = (text || "")
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean);

  for (let i = paras.length - 1; i >= 0; i--) {
    const p = paras[i].replace(/^["“]|["”]$/g, "").trim();
    if (
      /^(I|I'm|I've|I would|I have|I want|I'd)\b/i.test(p) &&
      !looksLikeReasoning(p) &&
      countWords(p) >= 12
    ) {
      return p;
    }
  }

  return out;
}

module.exports = {
  looksLikeReasoning,
  extractFinalAnswer,
  extractFirstPersonNote,
  isIncompleteAnswer,
  countWords,
  countSentences,
};
