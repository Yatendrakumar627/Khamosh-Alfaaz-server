import { Router } from "express";
import * as sessionController from "../sessions/sessionController.js";
import * as entryController from "../sessions/entryController.js";
import * as categoryController from "../sessions/categoryController.js";
import * as backupController from "../sessions/backupController.js";
import * as statisticsController from "../sessions/statisticsController.js";
import * as publicController from "../sessions/publicController.js";
import * as sttController from "../sessions/sttController.js";
import { requireSession, requirePin } from "../middleware/session.js";
import { apiLimiter, sessionLimiter, loginLimiter, exportLimiter, destructiveLimiter, sttLimiter } from "../middleware/ratelimit.js";
import { validate, entryCreateSchema, entryUpdateSchema, sessionRegisterSchema, sessionLoginSchema, sessionPinSchema, sessionUsernameSchema, sessionNameSchema, writingProfileSchema, categoryCreateSchema, categoryUpdateSchema, favoriteSchema, pinSchema, sttTranscribeSchema } from "../validators/schemas.js";
import { asyncHandler } from "../utils/errors.js";

const router = Router();

// Public (visitor mode — no auth; global apiLimiter already applies)
router.get("/public/entries", asyncHandler(publicController.listPublicEntriesHandler));
router.get("/public/entries/:id", asyncHandler(publicController.getPublicEntryHandler));
router.get("/public/quotes", asyncHandler(publicController.publicQuotesHandler));
router.get("/public/categories", asyncHandler(publicController.publicCategoriesHandler));

// Session
router.get("/session/username", apiLimiter, validate(sessionUsernameSchema), asyncHandler(sessionController.usernameAvailabilityHandler));
router.post("/session", sessionLimiter, validate(sessionRegisterSchema), asyncHandler(sessionController.registerSessionHandler));
router.post("/session/register", sessionLimiter, validate(sessionRegisterSchema), asyncHandler(sessionController.registerSessionHandler));
router.post("/session/login", loginLimiter, validate(sessionLoginSchema), asyncHandler(sessionController.loginSessionHandler));
router.get("/session", requireSession, asyncHandler(sessionController.getSessionHandler));
router.patch("/session/name", requireSession, validate(sessionNameSchema), asyncHandler(sessionController.patchSessionHandler));
router.get("/session/writing-profile", requireSession, asyncHandler(sessionController.getWritingProfileHandler));
router.put("/session/writing-profile", requireSession, validate(writingProfileSchema), asyncHandler(sessionController.updateWritingProfileHandler));
router.delete("/session/writing-profile", requireSession, asyncHandler(sessionController.deleteWritingProfileHandler));
router.delete("/session", requireSession, asyncHandler(sessionController.deleteSessionHandler));

// Entries
router.get("/entries", requireSession, asyncHandler(entryController.listEntriesHandler));
router.get("/entries/search", requireSession, asyncHandler(entryController.searchHandler));
router.get("/entries/calendar", requireSession, asyncHandler(entryController.calendarHandler));
router.get("/entries/on-this-day", requireSession, asyncHandler(entryController.onThisDayHandler));
router.get("/entries/trash", requireSession, asyncHandler(entryController.listTrashHandler));
router.delete("/entries/trash", requireSession, destructiveLimiter, asyncHandler(entryController.emptyTrashHandler));
router.get("/entries/:id", requireSession, asyncHandler(entryController.getEntryHandler));
router.post("/entries", requireSession, validate(entryCreateSchema), asyncHandler(entryController.createEntryHandler));
router.patch("/entries/:id", requireSession, validate(entryUpdateSchema), asyncHandler(entryController.updateEntryHandler));
router.delete("/entries/:id", requireSession, asyncHandler(entryController.deleteEntryHandler));
router.post("/entries/:id/restore", requireSession, asyncHandler(entryController.restoreEntryHandler));
router.delete("/entries/:id/permanent", requireSession, destructiveLimiter, asyncHandler(entryController.permanentDeleteEntryHandler));
router.patch("/entries/:id/favorite", requireSession, validate(favoriteSchema), asyncHandler(entryController.favoriteHandler));
router.patch("/entries/:id/pin", requireSession, validate(pinSchema), asyncHandler(entryController.pinHandler));

// Categories
router.get("/categories", requireSession, asyncHandler(categoryController.listCategoriesHandler));
router.post("/categories", requireSession, validate(categoryCreateSchema), asyncHandler(categoryController.createCategoryHandler));
router.patch("/categories/:id", requireSession, validate(categoryUpdateSchema), asyncHandler(categoryController.updateCategoryHandler));
router.delete("/categories/:id", requireSession, asyncHandler(categoryController.deleteCategoryHandler));

// Export
router.get("/export/entry/:id/docx", requireSession, exportLimiter, asyncHandler(entryController.exportEntryDocxHandler));
router.get("/export/entry/:id/pdf", requireSession, exportLimiter, asyncHandler(entryController.exportEntryPdfHandler));
router.get("/export/entry/:id/txt", requireSession, exportLimiter, asyncHandler(entryController.exportEntryTxtHandler));
router.get("/export/entry/:id/md", requireSession, exportLimiter, asyncHandler(entryController.exportEntryMdHandler));
router.get("/export/docx", requireSession, exportLimiter, asyncHandler(entryController.exportBulkDocxHandler));
router.post("/export/docx", requireSession, exportLimiter, asyncHandler(entryController.exportBulkDocxHandler));
router.get("/export/pdf", requireSession, exportLimiter, asyncHandler(entryController.exportBulkPdfHandler));
router.post("/export/pdf", requireSession, exportLimiter, asyncHandler(entryController.exportBulkPdfHandler));
router.get("/export/txt", requireSession, exportLimiter, asyncHandler(entryController.exportBulkTxtHandler));
router.post("/export/txt", requireSession, exportLimiter, asyncHandler(entryController.exportBulkTxtHandler));
router.get("/export/md", requireSession, exportLimiter, asyncHandler(entryController.exportBulkMdHandler));
router.post("/export/md", requireSession, exportLimiter, asyncHandler(entryController.exportBulkMdHandler));

// Backup
router.get("/backup", requireSession, asyncHandler(backupController.backupHandler));
router.post("/backup/restore", requireSession, destructiveLimiter, requirePin, asyncHandler(backupController.restoreHandler));
router.post("/backup/delete-all", requireSession, destructiveLimiter, validate(sessionPinSchema), requirePin, asyncHandler(backupController.deleteAllHandler));
router.post("/backup/reset", requireSession, destructiveLimiter, validate(sessionPinSchema), requirePin, asyncHandler(backupController.deleteAllHandler));

// Statistics
router.get("/statistics", requireSession, asyncHandler(statisticsController.statisticsHandler));

// Speech-to-Text Universal Audio Transcription
router.post("/stt/transcribe", requireSession, sttLimiter, validate(sttTranscribeSchema), asyncHandler(sttController.transcribeAudioHandler));

export default router;