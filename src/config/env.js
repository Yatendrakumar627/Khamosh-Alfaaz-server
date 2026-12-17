const PRODUCTION_CLIENT_URL = "https://khamosh-alfaaz-client.vercel.app";

let cachedEnvKey = null;
let cachedEnv = null;

function buildEnvFingerprint() {
  return [
    process.env.NODE_ENV || "",
    process.env.PORT || "",
    process.env.MONGODB_URI || "",
    process.env.SESSION_SECRET || "",
    process.env.CLIENT_URL || "",
    process.env.MAX_TITLE_LENGTH || "",
    process.env.MAX_TAG_COUNT || "",
    process.env.MAX_TAG_LENGTH || "",
    process.env.MAX_NAME_LENGTH || "",
    process.env.SESSION_MAX_AGE_MS || "",
    process.env.RATE_LIMIT_WINDOW_MS || "",
    process.env.RATE_LIMIT_MAX || "",
  ].join("\0");
}

export function getEnv() {
  const fingerprint = buildEnvFingerprint();
  if (cachedEnv && cachedEnvKey === fingerprint) {
    return cachedEnv;
  }

  const clientUrls = [
    ...(process.env.CLIENT_URL || "http://localhost:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    PRODUCTION_CLIENT_URL,
    ...(process.env.NODE_ENV === "production"
      ? []
      : [
          "http://localhost:5173",
          "http://localhost:5174",
          "http://localhost:5175",
          "http://127.0.0.1:5173",
          "http://127.0.0.1:5174",
          "http://127.0.0.1:5175",
        ]),
  ];

  const uniqueOrigins = [...new Set(clientUrls)];

  cachedEnvKey = fingerprint;
  cachedEnv = {
    nodeEnv: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT) || 5001,
    mongoUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/khamosh-alfaaz",
    sessionSecret: process.env.SESSION_SECRET || "dev-secret-change-me",
    clientUrl: uniqueOrigins[0],
    clientOrigins: uniqueOrigins,
    maxTitleLength: Number(process.env.MAX_TITLE_LENGTH) || 200,
    maxTagCount: Number(process.env.MAX_TAG_COUNT) || 20,
    maxTagLength: Number(process.env.MAX_TAG_LENGTH) || 50,
    maxNameLength: Number(process.env.MAX_NAME_LENGTH) || 100,
    sessionMaxAgeMs: Number(process.env.SESSION_MAX_AGE_MS) || 30 * 24 * 60 * 60 * 1000,
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX) || 300,
  };
  return cachedEnv;
}

export const env = new Proxy({}, {
  get(target, prop) {
    return getEnv()[prop];
  },
});