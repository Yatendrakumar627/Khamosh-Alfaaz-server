import { z } from "zod";
import { ALLOWED_MOODS, ALLOWED_LANGS } from "../utils/writingProfile.js";

const entryTypes = ["diary", "thought", "quote", "idea", "note", "personal", "gratitude", "other"];
const moodSchema = z.enum(ALLOWED_MOODS).nullable().optional();

const visibilityEnum = z.enum(["private", "public"]).default("private");

const queryBoolean = z
  .preprocess(
    (v) =>
      v === undefined || v === null
        ? undefined
        : v === true || v === "true" || v === 1 || v === "1",
    z.boolean().optional(),
  );

export const uniqueNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters")
  .max(30, "Username must be at most 30 characters")
  .regex(/^[a-z0-9_]+$/, "Use only letters, numbers, and underscores");

const credentialPinSchema = z
  .string()
  .regex(/^\d{4,12}$/, "PIN must contain 4 to 12 digits");

const backupEntrySchema = z.object({
  title: z.string().trim().max(200).optional().default("Untitled Entry"),
  content: z.string().trim().min(1, "Content is required").max(100000, "Content exceeds maximum length (100,000 characters)"),
  type: z.enum(entryTypes).default("diary"),
  tags: z.array(z.string().trim().max(50)).max(20).default([]),
  entryDate: z.coerce.date().optional(),
  isFavorite: z.boolean().optional().default(false),
  isPinned: z.boolean().optional().default(false),
  visibility: visibilityEnum,
  mood: moodSchema,
});

const backupDataSchema = z.object({
  visitor: z.object({ name: z.string().trim().max(100).optional() }).optional(),
  entries: z.array(backupEntrySchema).max(10000).default([]),
  categories: z.array(z.object({ name: z.string().trim().min(1).max(60) })).max(200).default([]),
});

export const sessionRegisterSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100, "Name too long"),
  username: uniqueNameSchema,
  pin: credentialPinSchema,
});

export const sessionLoginSchema = z.object({
  username: uniqueNameSchema,
  pin: credentialPinSchema,
});

export const sessionCreateSchema = sessionRegisterSchema;

export const sessionPinSchema = z.object({
  pin: credentialPinSchema,
});

export const sessionUsernameSchema = z.object({
  username: uniqueNameSchema,
});

export const sessionNameSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100, "Name too long"),
});

export const entryCreateSchema = z.object({
  title: z.string().trim().max(200, "Title too long").optional().default("Untitled Entry"),
  content: z.string().trim().min(1, "Content is required").max(100000, "Content exceeds maximum length (100,000 characters)"),
  type: z.enum(entryTypes).default("diary"),
  tags: z.array(z.string().trim().max(50)).max(20).default([]),
  entryDate: z.coerce.date().optional(),
  visibility: visibilityEnum,
  mood: moodSchema,
});

export const entryUpdateSchema = z.object({
  title: z.string().trim().max(200, "Title too long").optional(),
  content: z.string().trim().min(1, "Content is required").max(100000, "Content exceeds maximum length (100,000 characters)").optional(),
  type: z.enum(entryTypes).optional(),
  tags: z.array(z.string().trim().max(50)).max(20).optional(),
  entryDate: z.coerce.date().optional(),
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  visibility: z.enum(["private", "public"]).optional(),
  mood: moodSchema,
}).refine((d) => Object.keys(d).length > 0, "No fields to update");

export const writingProfileSchema = z.object({
  version: z.number().int().min(1).max(10).optional().default(1),
  detectedLang: z.enum(ALLOWED_LANGS).optional(),
  preferredVoiceLang: z.string().trim().max(16).optional(),
  baseline: z
    .object({
      entryCount: z.number().finite().min(0).max(100000).optional(),
      avgWords: z.number().finite().min(0).max(100000).optional(),
      fpMean: z.number().finite().min(0).max(1).optional(),
      fpStd: z.number().finite().min(0).max(1).optional(),
      negRateMean: z.number().finite().min(0).max(1).optional(),
      negRateStd: z.number().finite().min(0).max(1).optional(),
      posRateMean: z.number().finite().min(0).max(1).optional(),
      peakHour: z.number().finite().min(0).max(23).nullable().optional(),
    })
    .optional(),
  personalThemes: z.array(z.string().trim().max(32)).max(40).optional(),
  moodCounts: z.record(z.string(), z.number().finite().min(0).max(100000)).optional(),
  moodWordWeights: z
    .record(z.string(), z.record(z.string(), z.number().finite().min(0).max(100000)))
    .optional(),
  dismissedPromptTypes: z.record(z.string(), z.number().finite().min(0).max(10000)).optional(),
  voicePreferences: z.record(z.string(), z.number().finite().min(0).max(1000000)).optional(),
  voiceDisplay: z.record(z.string(), z.string().max(40)).optional(),
});

export const favoriteSchema = z.object({ isFavorite: z.boolean() });
export const pinSchema = z.object({ isPinned: z.boolean() });

export const categoryCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60, "Name too long"),
});

export const categoryUpdateSchema = categoryCreateSchema
  .partial()
  .refine((d) => Object.keys(d).length > 0, "No fields to update");

export const listQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(1000).default(50),
  sort: z.string().default("-createdAt"),
  type: z.string().optional(),
  search: z.string().optional(),
  favorite: queryBoolean,
  pinned: queryBoolean,
  tags: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  date: z.coerce.date().optional(),
  calendar: z.string().optional(),
  fields: z.string().max(200).optional(),
  cursor: z.string().max(256).optional(),
});

export const publicListQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(50),
  sort: z.string().default("newest"),
  type: z.string().optional(),
  search: z.string().max(200).optional(),
  tags: z.string().max(200).optional(),
  cursor: z.string().max(256).optional(),
});

export const sttTranscribeSchema = z.object({
  audioBase64: z.string().min(1, "audioBase64 string is required"),
  mimeType: z.string().trim().max(100).default("audio/webm"),
  language: z.string().trim().max(20).default("en-US"),
});

export const exportSelectionSchema = z.object({
  entryIds: z.preprocess(
    (val) => {
      if (typeof val === "string") {
        return val.split(",").map((s) => s.trim()).filter(Boolean);
      }
      return val;
    },
    z.array(z.string().trim().min(1)).max(1000).optional(),
  ),
  scope: z.enum(["all", "month", "year", "custom", "selected"]).default("all"),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  type: z.string().optional(),
  favorite: z.preprocess((v) => (v === true || v === "true" ? true : v === false || v === "false" ? false : undefined), z.boolean().optional()),
  pinned: z.preprocess((v) => (v === true || v === "true" ? true : v === false || v === "false" ? false : undefined), z.boolean().optional()),
  tags: z.string().optional(),
  sort: z.string().default("-entryDate"),
  sortOrder: z.string().optional(),
});

export const backupRestoreSchema = z.object({
  pin: credentialPinSchema.optional(),
  data: backupDataSchema.optional(),
  version: z.string().optional(),
  visitor: backupDataSchema.shape.visitor.optional(),
  entries: z.array(backupEntrySchema).max(10000).optional(),
  categories: z.array(z.object({ name: z.string().trim().min(1).max(60) })).max(200).optional(),
}).refine((value) => value.data || value.entries, "Backup payload is required");

export const validate = (schema) => (req, res, next) => {
  try {
    const parsed = schema.parse({
      ...req.query,
      ...req.params,
      ...req.body,
    });
    req.validated = parsed;
    next();
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issues = err.issues || err.errors || [];
      const details = Object.fromEntries(
        issues.map((e) => [e.path.join(".") || "body", e.message]),
      );
      return res.status(400).json({ error: "Validation failed", details });
    }
    next(err);
  }
};