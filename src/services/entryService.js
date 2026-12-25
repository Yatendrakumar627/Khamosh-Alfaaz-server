import mongoose from "mongoose";
import Entry from "../models/Entry.js";
import { AppError } from "../utils/errors.js";
import { invalidatePublicCache } from "./publicService.js";
import { encodeCursor, decodeCursor, applyCursorFilter } from "../utils/cursor.js";

function sanitizeSearchText(text) {
  if (typeof text !== "string") return "";
  let clean = text.trim().slice(0, 200);
  const quoteCount = (clean.match(/"/g) || []).length;
  if (quoteCount % 2 !== 0) {
    clean = clean.replace(/"/g, " ");
  }
  return clean.trim();
}

const SORT_MAP = {
  createdAt: "createdAt",
  "-createdAt": "-createdAt",
  updatedAt: "updatedAt",
  "-updatedAt": "-updatedAt",
  title: "title",
  "-title": "-title",
  entryDate: "entryDate",
  "-entryDate": "-entryDate",
  newest: "-entryDate",
  oldest: "entryDate",
  recentlyUpdated: "-updatedAt",
  az: "title",
};

const TRASH_RETENTION_DAYS = 30;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const NOT_DELETED = { deletedAt: null };

export async function listEntries(visitorId, query) {
  const {
    page = 1,
    limit = 20,
    sort = "-createdAt",
    type,
    search,
    favorite,
    pinned,
    tags,
    from,
    to,
    date,
    cursor,
  } = query;

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 1000);
  const safePage = Math.max(Number(page) || 1, 1);

  const filter = { visitorId, ...NOT_DELETED };
  if (type) {
    const cleanType = String(type).toLowerCase().trim();
    if (cleanType === 'diary') {
      filter.$or = [
        { type: 'diary' },
        { type: { $exists: false } },
        { type: null },
        { type: '' },
      ];
    } else {
      filter.type = cleanType;
    }
  }
  if (typeof favorite === "boolean") filter.isFavorite = favorite;
  if (typeof pinned === "boolean") filter.isPinned = pinned;
  if (from || to) {
    filter.entryDate = filter.entryDate || {};
    if (from) filter.entryDate.$gte = new Date(from);
    if (to) filter.entryDate.$lte = new Date(to);
  }
  if (date) {
    let y, m, d;
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}/.test(date)) {
      [y, m, d] = date.split("T")[0].split("-").map(Number);
    } else {
      const dObj = new Date(date);
      if (!isNaN(dObj.getTime())) {
        y = dObj.getUTCFullYear();
        m = dObj.getUTCMonth() + 1;
        d = dObj.getUTCDate();
      }
    }
    if (y && m && d) {
      const utcStart = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
      const utcEnd = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
      const localStart = new Date(y, m - 1, d, 0, 0, 0, 0);
      const localEnd = new Date(y, m - 1, d, 23, 59, 59, 999);

      const start = new Date(Math.min(utcStart.getTime(), localStart.getTime()));
      const end = new Date(Math.max(utcEnd.getTime(), localEnd.getTime()));

      const dateOr = [
        { entryDate: { $gte: start, $lte: end } },
        { entryDate: null, createdAt: { $gte: start, $lte: end } },
        { entryDate: { $exists: false }, createdAt: { $gte: start, $lte: end } },
      ];
      if (filter.$and) {
        filter.$and.push({ $or: dateOr });
      } else if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: dateOr }];
        delete filter.$or;
      } else {
        filter.$or = dateOr;
      }
    }
  }
  if (tags) {
    const tagList = String(tags).split(",").map((t) => t.trim()).filter(Boolean);
    if (tagList.length) filter.tags = { $in: tagList };
  }

  let mongoQuery = Entry.find(filter);

  if (search && search.trim()) {
    const searchText = sanitizeSearchText(search);
    if (searchText) {
      mongoQuery = Entry.find({
        ...filter,
        $text: { $caseSensitive: false, $diacriticSensitive: false, $search: searchText },
      });
    }
  }

  const sortKey = SORT_MAP[sort] || "-createdAt";
  const isEntryDateSort = sortKey === "-entryDate" || sortKey === "entryDate";
  const isAscending = sortKey === "entryDate";
  const sortSpec = isEntryDateSort
    ? { entryDate: isAscending ? 1 : -1, _id: isAscending ? 1 : -1 }
    : sortKey;

  const cursorObj = cursor && isEntryDateSort ? decodeCursor(cursor) : null;
  if (cursor && isEntryDateSort && !cursorObj) {
    throw new AppError("Invalid pagination cursor", 400);
  }

  const effectiveFilter = { ...mongoQuery.getFilter() };
  if (cursorObj) {
    applyCursorFilter(effectiveFilter, cursorObj, isAscending);
  }

  let dataQuery = Entry.find(effectiveFilter).sort(sortSpec);

  if (query.fields && typeof query.fields === "string") {
    const ALLOWED_FIELDS = new Set([
      "_id",
      "title",
      "content",
      "type",
      "tags",
      "entryDate",
      "isFavorite",
      "isPinned",
      "visibility",
      "mood",
      "createdAt",
      "updatedAt",
    ]);
    const allowed = query.fields
      .split(",")
      .map((f) => f.trim())
      .filter((f) => ALLOWED_FIELDS.has(f));
    if (allowed.length) {
      dataQuery = dataQuery.select(allowed.join(" "));
    }
  }

  // Cursor path: zero skip(), fetch limit + 1 to detect hasMore, skip redundant countDocuments
  if (cursorObj) {
    const rawEntries = await dataQuery.limit(safeLimit + 1).lean();
    const hasMore = rawEntries.length > safeLimit;
    const entries = hasMore ? rawEntries.slice(0, safeLimit) : rawEntries;
    const nextCursor = hasMore && entries.length ? encodeCursor(entries[entries.length - 1]) : null;

    return {
      entries,
      pagination: {
        limit: safeLimit,
        hasMore,
        nextCursor,
        cursor: cursor || null,
      },
    };
  }

  // First page / legacy page-number fallback: still returns nextCursor for seamless cursor scroll
  const skip = isEntryDateSort && safePage === 1 ? 0 : (safePage - 1) * safeLimit;
  const [total, rawEntries] = await Promise.all([
    Entry.countDocuments(mongoQuery.getFilter()),
    dataQuery
      .skip(skip)
      .limit(isEntryDateSort ? safeLimit + 1 : safeLimit)
      .lean(),
  ]);

  const hasMore = isEntryDateSort
    ? rawEntries.length > safeLimit
    : safePage * safeLimit < total;
  const entries = isEntryDateSort && hasMore ? rawEntries.slice(0, safeLimit) : rawEntries;
  const nextCursor = isEntryDateSort && hasMore && entries.length
    ? encodeCursor(entries[entries.length - 1])
    : null;

  return {
    entries,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.ceil(total / safeLimit) || 1,
      totalPages: Math.ceil(total / safeLimit) || 1,
      hasMore,
      nextCursor,
    },
  };
}

export async function getEntry(visitorId, id) {
  const entry = await Entry.findOne({ _id: id, visitorId, ...NOT_DELETED }).lean();
  if (!entry) throw new AppError("Entry not found", 404);

  const curDate = entry.entryDate || entry.createdAt;

  const [prev, next] = await Promise.all([
    Entry.findOne({
      visitorId,
      ...NOT_DELETED,
      $or: [
        { entryDate: { $lt: curDate } },
        { entryDate: curDate, _id: { $lt: entry._id } },
      ],
    })
      .sort({ entryDate: -1, _id: -1 })
      .select("_id title entryDate type")
      .lean(),
    Entry.findOne({
      visitorId,
      ...NOT_DELETED,
      $or: [
        { entryDate: { $gt: curDate } },
        { entryDate: curDate, _id: { $gt: entry._id } },
      ],
    })
      .sort({ entryDate: 1, _id: 1 })
      .select("_id title entryDate type")
      .lean(),
  ]);

  return {
    ...entry,
    prevEntry: prev || null,
    nextEntry: next || null,
  };
}

export async function createEntry(visitorId, data) {
  const entry = await Entry.create({
    visitorId,
    title: data.title,
    content: data.content,
    type: data.type || "diary",
    tags: Array.isArray(data.tags) ? data.tags : [],
    entryDate: data.entryDate || new Date(),
    visibility: data.visibility || "private",
    mood: data.mood ?? null,
  });
  if (entry.visibility === "public") {
    invalidatePublicCache();
  }
  return entry.toObject();
}

export async function updateEntry(visitorId, id, data) {
  const entry = await Entry.findOneAndUpdate(
    { _id: id, visitorId, ...NOT_DELETED },
    { $set: data },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (!entry) throw new AppError("Entry not found", 404);
  invalidatePublicCache();
  return entry;
}

export async function deleteEntry(visitorId, id) {
  const deletedAt = new Date();
  const entry = await Entry.findOneAndUpdate(
    { _id: id, visitorId, ...NOT_DELETED },
    { $set: { deletedAt } },
    { returnDocument: "after" },
  ).lean();
  if (!entry) throw new AppError("Entry not found", 404);
  invalidatePublicCache();
  return { deleted: true, softDeleted: true, deletedAt: entry.deletedAt };
}

export async function listTrash(visitorId, { page = 1, limit = 20 } = {}) {
  const safePage = Math.max(Number(page) || 1, 1);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const filter = { visitorId, deletedAt: { $ne: null } };

  const [total, rawEntries] = await Promise.all([
    Entry.countDocuments(filter),
    Entry.find(filter)
      .sort({ deletedAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
  ]);

  const now = Date.now();
  const entries = rawEntries.map((e) => {
    const deletedMs = e.deletedAt ? new Date(e.deletedAt).getTime() : now;
    const expiresAt = new Date(deletedMs + TRASH_RETENTION_MS);
    const daysRemaining = Math.max(0, Math.ceil((expiresAt.getTime() - now) / (24 * 60 * 60 * 1000)));
    return {
      ...e,
      expiresAt,
      daysRemaining,
    };
  });

  return {
    entries,
    retentionDays: TRASH_RETENTION_DAYS,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.ceil(total / safeLimit) || 1,
      totalPages: Math.ceil(total / safeLimit) || 1,
    },
  };
}

export async function restoreEntry(visitorId, id) {
  const entry = await Entry.findOneAndUpdate(
    { _id: id, visitorId, deletedAt: { $ne: null } },
    { $set: { deletedAt: null } },
    { returnDocument: "after" },
  ).lean();
  if (!entry) throw new AppError("Trashed entry not found", 404);
  invalidatePublicCache();
  return entry;
}

export async function permanentlyDeleteEntry(visitorId, id) {
  const result = await Entry.deleteOne({ _id: id, visitorId, deletedAt: { $ne: null } });
  if (result.deletedCount === 0) throw new AppError("Trashed entry not found", 404);
  invalidatePublicCache();
  return { deleted: true, permanent: true };
}

export async function emptyTrash(visitorId) {
  const result = await Entry.deleteMany({ visitorId, deletedAt: { $ne: null } });
  invalidatePublicCache();
  return { deleted: true, deletedCount: result.deletedCount || 0 };
}

export async function toggleFavorite(visitorId, id, value) {
  const entry = await Entry.findOneAndUpdate(
    { _id: id, visitorId, ...NOT_DELETED },
    { $set: { isFavorite: value } },
    { returnDocument: "after" },
  ).lean();
  if (!entry) throw new AppError("Entry not found", 404);
  return entry;
}

export async function togglePinned(visitorId, id, value) {
  const entry = await Entry.findOneAndUpdate(
    { _id: id, visitorId, ...NOT_DELETED },
    { $set: { isPinned: value } },
    { returnDocument: "after" },
  ).lean();
  if (!entry) throw new AppError("Entry not found", 404);
  return entry;
}

export async function calendarEntries(visitorId, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new AppError("month query must be YYYY-MM", 400);
  }
  const [year, m] = String(month).split("-").map(Number);
  const start = new Date(year, m - 1, 1);
  const end = new Date(year, m, 0, 23, 59, 59, 999);
  const entries = await Entry.find({ visitorId, ...NOT_DELETED, entryDate: { $gte: start, $lte: end } })
    .sort({ entryDate: 1 })
    .lean();
  const byDay = {};
  for (const e of entries) {
    const day = new Date(e.entryDate).getDate();
    byDay[day] = (byDay[day] || 0) + 1;
  }
  return { month, year, byDay, entries };
}

export async function onThisDay(visitorId, options = {}) {
  const today = new Date();
  const currentMonth = Number(options.month) || (today.getMonth() + 1);
  const currentDay = Number(options.day) || today.getDate();
  const currentYear = Number(options.year) || today.getFullYear();

  const memories = await Entry.find({
    visitorId,
    ...NOT_DELETED,
    entryDate: { $type: "date" },
    $expr: {
      $and: [
        { $eq: [{ $month: "$entryDate" }, currentMonth] },
        { $eq: [{ $dayOfMonth: "$entryDate" }, currentDay] },
        { $lt: [{ $year: "$entryDate" }, currentYear] },
      ],
    },
  })
    .sort({ entryDate: -1 })
    .lean();

  return { entries: memories };
}

export async function getEntriesForExport(visitorId, payload = {}) {
  const filter = { visitorId, ...NOT_DELETED };

  let idList = [];
  if (Array.isArray(payload.entryIds)) {
    idList = payload.entryIds.map(String).map((s) => s.trim()).filter((id) => mongoose.Types.ObjectId.isValid(id));
  } else if (typeof payload.entryIds === "string" && payload.entryIds.trim()) {
    idList = payload.entryIds.split(",").map((s) => s.trim()).filter((id) => mongoose.Types.ObjectId.isValid(id));
  }

  if (idList.length > 0) {
    filter._id = { $in: idList };
  } else {
    const now = new Date();
    if (payload.scope === "month") {
      const year = now.getFullYear();
      const month = now.getMonth();
      const start = new Date(year, month, 1, 0, 0, 0, 0);
      const end = new Date(year, month + 1, 0, 23, 59, 59, 999);
      filter.entryDate = { $gte: start, $lte: end };
    } else if (payload.scope === "year") {
      const year = now.getFullYear();
      const start = new Date(year, 0, 1, 0, 0, 0, 0);
      const end = new Date(year, 11, 31, 23, 59, 59, 999);
      filter.entryDate = { $gte: start, $lte: end };
    } else if (
      payload.scope === "custom" ||
      payload.startDate ||
      payload.endDate ||
      payload.from ||
      payload.to
    ) {
      const startVal = payload.startDate || payload.from;
      const endVal = payload.endDate || payload.to;
      const dateFilter = {};
      if (startVal) {
        const s = new Date(startVal);
        if (!isNaN(s.getTime())) {
          s.setHours(0, 0, 0, 0);
          dateFilter.$gte = s;
        }
      }
      if (endVal) {
        const e = new Date(endVal);
        if (!isNaN(e.getTime())) {
          e.setHours(23, 59, 59, 999);
          dateFilter.$lte = e;
        }
      }
      if (Object.keys(dateFilter).length > 0) {
        filter.entryDate = dateFilter;
      }
    }
  }

  if (payload.type) {
    const cleanType = String(payload.type).toLowerCase().trim();
    if (cleanType === "diary") {
      const typeOr = [
        { type: "diary" },
        { type: { $exists: false } },
        { type: null },
        { type: "" },
      ];
      if (filter.$and) {
        filter.$and.push({ $or: typeOr });
      } else if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: typeOr }];
        delete filter.$or;
      } else {
        filter.$or = typeOr;
      }
    } else {
      filter.type = cleanType;
    }
  }

  if (payload.favorite === true || payload.favorite === "true") {
    filter.isFavorite = true;
  }
  if (payload.pinned === true || payload.pinned === "true") {
    filter.isPinned = true;
  }
  if (payload.tags) {
    const tagList = String(payload.tags).split(",").map((t) => t.trim()).filter(Boolean);
    if (tagList.length) filter.tags = { $in: tagList };
  }

  const isOldestFirst =
    String(payload.sortOrder || payload.sort || "").toLowerCase() === "oldest" ||
    String(payload.sortOrder || payload.sort || "").toLowerCase() === "asc";

  const sortCriteria = isOldestFirst
    ? { entryDate: 1, createdAt: 1 }
    : { entryDate: -1, createdAt: -1 };

  // Cap at 1000 items to protect memory and event loop during document conversion
  const entries = await Entry.find(filter)
    .sort(sortCriteria)
    .limit(1000)
    .lean();

  return entries;
}