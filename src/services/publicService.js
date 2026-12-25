import Entry from "../models/Entry.js";
import { AppError } from "../utils/errors.js";
import { cache } from "../utils/cache.js";
import { encodeCursor, decodeCursor, applyCursorFilter } from "../utils/cursor.js";

export function invalidatePublicCache() {
  cache.invalidatePrefix("public:");
}

const publicProjection = {
  visitorId: 0,
  isFavorite: 0,
  isPinned: 0,
  mood: 0,
  createdAt: 0,
  updatedAt: 0,
  __v: 0,
};

const SORT_MAP = {
  newest: "-entryDate",
  oldest: "entryDate",
  recentlyUpdated: "-updatedAt",
  az: "title",
  "-createdAt": "-createdAt",
  createdAt: "createdAt",
};

function sanitizeSearchText(text) {
  if (typeof text !== "string") return "";
  let clean = text.trim().slice(0, 200);
  const quoteCount = (clean.match(/"/g) || []).length;
  if (quoteCount % 2 !== 0) {
    clean = clean.replace(/"/g, " ");
  }
  return clean.trim();
}

export async function listPublicEntries(query = {}) {
  const {
    page = 1,
    limit = 20,
    sort = "newest",
    type,
    tags,
    search,
    cursor,
  } = query;

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  const cacheKey = `public:entries:${safePage}:${safeLimit}:${sort}:${type || ""}:${tags || ""}:${search || ""}:${cursor || ""}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const filter = { visibility: "public", deletedAt: null };
  if (type) filter.type = type;
  if (tags) {
    const tagList = String(tags).split(",").map((t) => t.trim()).filter(Boolean);
    if (tagList.length) filter.tags = { $all: tagList };
  }

  let baseFilter = filter;
  const searchText = sanitizeSearchText(search);
  if (searchText) {
    baseFilter = {
      ...filter,
      $text: { $caseSensitive: false, $diacriticSensitive: false, $search: searchText },
    };
  }

  const sortKey = SORT_MAP[sort] || "-entryDate";
  const isEntryDateSort = sortKey === "-entryDate" || sortKey === "entryDate";
  const isAscending = sortKey === "entryDate";
  const sortSpec = isEntryDateSort
    ? { entryDate: isAscending ? 1 : -1, _id: isAscending ? 1 : -1 }
    : sortKey;

  const cursorObj = cursor && isEntryDateSort ? decodeCursor(cursor) : null;
  if (cursor && isEntryDateSort && !cursorObj) {
    throw new AppError("Invalid pagination cursor", 400);
  }

  let result;
  if (cursorObj) {
    const effectiveFilter = applyCursorFilter({ ...baseFilter }, cursorObj, isAscending);
    const rawEntries = await Entry.find(effectiveFilter)
      .sort(sortSpec)
      .limit(safeLimit + 1)
      .select(publicProjection)
      .lean();
    const hasMore = rawEntries.length > safeLimit;
    const entries = hasMore ? rawEntries.slice(0, safeLimit) : rawEntries;
    const nextCursor = hasMore && entries.length ? encodeCursor(entries[entries.length - 1]) : null;

    result = {
      entries,
      pagination: {
        limit: safeLimit,
        hasMore,
        nextCursor,
        cursor: cursor || null,
      },
    };
  } else {
    const skip = isEntryDateSort && safePage === 1 ? 0 : (safePage - 1) * safeLimit;
    const [total, rawEntries] = await Promise.all([
      Entry.countDocuments(baseFilter),
      Entry.find(baseFilter)
        .sort(sortSpec)
        .skip(skip)
        .limit(isEntryDateSort ? safeLimit + 1 : safeLimit)
        .select(publicProjection)
        .lean(),
    ]);

    const hasMore = isEntryDateSort
      ? rawEntries.length > safeLimit
      : safePage * safeLimit < total;
    const entries = isEntryDateSort && hasMore ? rawEntries.slice(0, safeLimit) : rawEntries;
    const nextCursor = isEntryDateSort && hasMore && entries.length
      ? encodeCursor(entries[entries.length - 1])
      : null;

    result = {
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

  cache.set(cacheKey, result, 60);
  return result;
}

export async function getPublicEntry(id) {
  const cacheKey = `public:entry:${id}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const entry = await Entry.findOne({ _id: id, visibility: "public", deletedAt: null })
    .select(publicProjection)
    .lean();
  if (!entry) throw new AppError("Entry not found", 404);

  const curDate = entry.entryDate || entry.createdAt || new Date();

  const [prev, next] = await Promise.all([
    Entry.findOne({
      visibility: "public",
      deletedAt: null,
      $or: [
        { entryDate: { $lt: curDate } },
        { entryDate: curDate, _id: { $lt: entry._id } },
      ],
    })
      .sort({ entryDate: -1, _id: -1 })
      .select("_id title entryDate type")
      .lean(),
    Entry.findOne({
      visibility: "public",
      deletedAt: null,
      $or: [
        { entryDate: { $gt: curDate } },
        { entryDate: curDate, _id: { $gt: entry._id } },
      ],
    })
      .sort({ entryDate: 1, _id: 1 })
      .select("_id title entryDate type")
      .lean(),
  ]);

  const result = {
    ...entry,
    prevEntry: prev || null,
    nextEntry: next || null,
  };
  cache.set(cacheKey, result, 60);
  return result;
}

export async function publicQuotes(limit = 30) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)) || 30, 1), 100);
  const cacheKey = `public:quotes:${safeLimit}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const entries = await Entry.find({ visibility: "public", deletedAt: null, type: "quote" })
    .sort({ entryDate: -1 })
    .limit(safeLimit)
    .select(publicProjection)
    .lean();
  const result = { entries };
  cache.set(cacheKey, result, 60);
  return result;
}

export async function publicCategories() {
  const cacheKey = "public:categories";
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const groups = await Entry.aggregate([
    { $match: { visibility: "public", deletedAt: null } },
    { $group: { _id: "$type", count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
  ]);
  const categories = groups.map((g) => ({ type: g._id, count: g.count }));
  const result = { categories };
  cache.set(cacheKey, result, 60);
  return result;
}