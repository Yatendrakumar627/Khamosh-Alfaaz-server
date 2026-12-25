export const ALLOWED_MOODS = [
  "Calm",
  "Reflective",
  "Mixed",
  "Tired",
  "Restless",
  "Heavy",
  "Grateful",
  "Hopeful",
];

export const ALLOWED_LANGS = ["en", "hi-Latn", "hi", "ur", "ar", "mixed"];

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_VOICE_WORDS = 600;
const MAX_VOICE_DISPLAY = 200;
const MAX_WEIGHT_WORDS_PER_MOOD = 120;
const MAX_DISMISSED_PROMPTS = 20;
const MAX_PERSONAL_THEMES = 20;
const MAX_SERIALIZED_BYTES = 32 * 1024;

function isSafeKey(key) {
  return (
    typeof key === "string" &&
    key.length >= 1 &&
    key.length <= 40 &&
    !FORBIDDEN_KEYS.has(key) &&
    !key.startsWith("$") &&
    !key.includes(".")
  );
}

function clampFinite(value, min, max, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function sanitizeCountMap(raw, maxEntries, { minCount = 1, maxCount = 1_000_000, lowerKeys = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const pairs = [];
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = lowerKeys ? String(rawKey).trim().toLowerCase() : String(rawKey).trim();
    if (!isSafeKey(key)) continue;
    const count = Math.trunc(Number(rawVal));
    if (!Number.isFinite(count) || count < minCount) continue;
    pairs.push([key, Math.min(count, maxCount)]);
  }
  pairs.sort((a, b) => b[1] - a[1]);
  const out = {};
  for (const [k, v] of pairs.slice(0, maxEntries)) {
    out[k] = v;
  }
  return out;
}

function sanitizeDisplayMap(raw, maxEntries) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  let added = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (added >= maxEntries) break;
    const key = String(rawKey).trim().toLowerCase();
    const val = typeof rawVal === "string" ? rawVal.trim().slice(0, 40) : "";
    if (!isSafeKey(key) || !val) continue;
    out[key] = val;
    added += 1;
  }
  return out;
}

export function getEmptyWritingProfile() {
  return {
    version: 1,
    detectedLang: "mixed",
    preferredVoiceLang: "hi-Latn",
    baseline: {
      entryCount: 0,
      avgWords: 0,
      fpMean: 0,
      fpStd: 0,
      negRateMean: 0,
      negRateStd: 0,
      posRateMean: 0,
      peakHour: null,
    },
    personalThemes: [],
    moodCounts: {},
    moodWordWeights: {},
    dismissedPromptTypes: {},
    voicePreferences: {},
    voiceDisplay: {},
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Strictly sanitizes and caps a user writing profile before saving to MongoDB.
 * Strips prototype-pollution/operator keys and bounds total serialized JSON size.
 */
export function sanitizeWritingProfile(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return getEmptyWritingProfile();
  }

  const detectedLang = ALLOWED_LANGS.includes(raw.detectedLang) ? raw.detectedLang : "mixed";
  const preferredVoiceLang =
    typeof raw.preferredVoiceLang === "string" && raw.preferredVoiceLang.trim().length <= 16
      ? raw.preferredVoiceLang.trim()
      : "hi-Latn";

  const b = raw.baseline && typeof raw.baseline === "object" ? raw.baseline : {};
  const peakHourRaw = b.peakHour;
  const peakHour =
    peakHourRaw === null || peakHourRaw === undefined || peakHourRaw === ""
      ? null
      : Math.trunc(clampFinite(peakHourRaw, 0, 23, 0));

  const baseline = {
    entryCount: Math.trunc(clampFinite(b.entryCount, 0, 100_000, 0)),
    avgWords: Math.round(clampFinite(b.avgWords, 0, 100_000, 0) * 100) / 100,
    fpMean: Math.round(clampFinite(b.fpMean, 0, 1, 0) * 10000) / 10000,
    fpStd: Math.round(clampFinite(b.fpStd, 0, 1, 0) * 10000) / 10000,
    negRateMean: Math.round(clampFinite(b.negRateMean, 0, 1, 0) * 10000) / 10000,
    negRateStd: Math.round(clampFinite(b.negRateStd, 0, 1, 0) * 10000) / 10000,
    posRateMean: Math.round(clampFinite(b.posRateMean, 0, 1, 0) * 10000) / 10000,
    peakHour,
  };

  const personalThemes = Array.isArray(raw.personalThemes)
    ? Array.from(
        new Set(
          raw.personalThemes
            .map((t) => String(t || "").trim().toLowerCase().slice(0, 32))
            .filter((t) => isSafeKey(t) && t.length >= 2),
        ),
      ).slice(0, MAX_PERSONAL_THEMES)
    : [];

  const moodCounts = {};
  if (raw.moodCounts && typeof raw.moodCounts === "object" && !Array.isArray(raw.moodCounts)) {
    for (const mood of ALLOWED_MOODS) {
      const c = Math.trunc(Number(raw.moodCounts[mood]));
      if (Number.isFinite(c) && c > 0) {
        moodCounts[mood] = Math.min(c, 100_000);
      }
    }
  }

  const moodWordWeights = {};
  if (raw.moodWordWeights && typeof raw.moodWordWeights === "object" && !Array.isArray(raw.moodWordWeights)) {
    for (const mood of ALLOWED_MOODS) {
      const bucket = raw.moodWordWeights[mood];
      if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) continue;
      const sanitized = sanitizeCountMap(bucket, MAX_WEIGHT_WORDS_PER_MOOD, {
        minCount: 1,
        maxCount: 100_000,
        lowerKeys: true,
      });
      if (Object.keys(sanitized).length > 0) {
        moodWordWeights[mood] = sanitized;
      }
    }
  }

  const dismissedPromptTypes = sanitizeCountMap(raw.dismissedPromptTypes, MAX_DISMISSED_PROMPTS, {
    minCount: 1,
    maxCount: 10_000,
    lowerKeys: true,
  });

  let voicePreferences = sanitizeCountMap(raw.voicePreferences, MAX_VOICE_WORDS, {
    minCount: 1,
    maxCount: 1_000_000,
    lowerKeys: true,
  });

  let voiceDisplay = sanitizeDisplayMap(raw.voiceDisplay, MAX_VOICE_DISPLAY);

  const profile = {
    version: 1,
    detectedLang,
    preferredVoiceLang,
    baseline,
    personalThemes,
    moodCounts,
    moodWordWeights,
    dismissedPromptTypes,
    voicePreferences,
    voiceDisplay,
    updatedAt: new Date().toISOString(),
  };

  // Hard guard on serialized byte budget: trim lowest-frequency voice words first if needed
  if (Buffer.byteLength(JSON.stringify(profile), "utf8") > MAX_SERIALIZED_BYTES) {
    profile.voicePreferences = sanitizeCountMap(voicePreferences, 250, { lowerKeys: true });
    profile.voiceDisplay = sanitizeDisplayMap(voiceDisplay, 80);
  }
  if (Buffer.byteLength(JSON.stringify(profile), "utf8") > MAX_SERIALIZED_BYTES) {
    const trimmedWeights = {};
    for (const [mood, bucket] of Object.entries(profile.moodWordWeights)) {
      trimmedWeights[mood] = sanitizeCountMap(bucket, 40, { lowerKeys: true });
    }
    profile.moodWordWeights = trimmedWeights;
  }

  return profile;
}
