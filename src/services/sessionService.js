import Visitor from "../models/Visitor.js";
import Entry from "../models/Entry.js";
import { hashPinAsync, verifyPinAsync } from "../utils/crypto.js";
import { AppError } from "../utils/errors.js";

export async function getSession(visitorId) {
  const visitor = await Visitor.findById(visitorId).select("+pinHash").lean();
  if (!visitor) throw new AppError("Visitor not found", 404);
  return {
    id: visitor._id,
    name: visitor.name,
    hasCredentials: Boolean(visitor.username && visitor.pinHash),
    lastActiveAt: visitor.lastActiveAt,
  };
}

export async function registerVisitor({ name, username, pin, claimVisitorId }) {
  const normalizedUsername = username.trim().toLowerCase();

  if (claimVisitorId) {
    try {
      const visitor = await Visitor.findOneAndUpdate(
        { _id: claimVisitorId, username: { $exists: false }, pinHash: { $exists: false } },
        { $set: { name, username: normalizedUsername, pinHash: await hashPinAsync(pin), lastActiveAt: new Date() } },
        { returnDocument: "after" },
      ).select("+pinHash");

      if (!visitor) {
        const existing = await Visitor.findById(claimVisitorId).select("+pinHash");
        if (existing?.username && existing?.pinHash) {
          throw new AppError("This session is already registered", 409);
        }
        throw new AppError("Existing diary cannot be claimed", 409);
      }
      return { visitor, created: false };
    } catch (err) {
      if (err?.code === 11000) throw new AppError("Username already taken", 409);
      if (err instanceof AppError) throw err;
      throw err;
    }
  }

  const existing = await Visitor.findOne({ username: normalizedUsername });
  if (existing) throw new AppError("Username already taken", 409);

  try {
    const visitor = await Visitor.create({
      name,
      username: normalizedUsername,
      pinHash: await hashPinAsync(pin),
      lastActiveAt: new Date(),
    });
    return { visitor, created: true };
  } catch (err) {
    if (err?.code === 11000) throw new AppError("Username already taken", 409);
    throw err;
  }
}

const DUMMY_PIN_HASH =
  "scrypt$0123456789abcdef0123456789abcdef$0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export async function authenticateVisitor({ username, pin }) {
  const visitor = await Visitor.findOne({ username: username.trim().toLowerCase() }).select("+pinHash");
  if (!visitor) {
    // Constant-time defense against timing attacks: perform dummy scrypt computation off the event loop
    await verifyPinAsync(pin, DUMMY_PIN_HASH);
    throw new AppError("Invalid username or PIN", 401);
  }

  if (!(await verifyPinAsync(pin, visitor.pinHash))) {
    throw new AppError("Invalid username or PIN", 401);
  }
  return { visitor, created: false };
}

export async function isUsernameAvailable(username) {
  const existing = await Visitor.exists({ username: username.trim().toLowerCase() });
  return !existing;
}

export async function updateName(visitorId, name) {
  const visitor = await Visitor.findOneAndUpdate(
    { _id: visitorId },
    { $set: { name, lastActiveAt: new Date() } },
    { returnDocument: "after" },
  ).lean();
  if (!visitor) throw new AppError("Visitor not found", 404);
  return { id: visitor._id, name: visitor.name, lastActiveAt: visitor.lastActiveAt };
}

export async function getStatistics(visitorId, { tzOffsetMinutes = 0 } = {}) {
  const safeTz = Number.isFinite(tzOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(tzOffsetMinutes)))
    : 0;
  const shiftMs = -safeTz * 60 * 1000;

  const nowLocal = new Date(Date.now() + shiftMs);
  const todayKey = nowLocal.toISOString().slice(0, 10);
  const yesterdayKey = new Date(nowLocal.getTime() - 86400000).toISOString().slice(0, 10);
  const thisMonthKey = todayKey.slice(0, 7);
  const weekCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [facetResult] = await Entry.aggregate([
    { $match: { visitorId, deletedAt: null } },
    {
      $addFields: {
        _effectiveDate: { $ifNull: ["$entryDate", "$createdAt"] },
        _sessionTime: { $ifNull: ["$createdAt", "$entryDate"] },
        _wordCount: {
          $size: {
            $regexFindAll: {
              input: { $ifNull: ["$content", ""] },
              regex: "\\S+",
            },
          },
        },
      },
    },
    {
      $addFields: {
        _localDate: { $add: ["$_effectiveDate", shiftMs] },
        _localSessionTime: { $add: ["$_sessionTime", shiftMs] },
      },
    },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              totalWords: { $sum: "$_wordCount" },
              favorites: { $sum: { $cond: [{ $eq: ["$isFavorite", true] }, 1, 0] } },
              pinned: { $sum: { $cond: [{ $eq: ["$isPinned", true] }, 1, 0] } },
              publicEntries: { $sum: { $cond: [{ $eq: ["$visibility", "public"] }, 1, 0] } },
              quotes: { $sum: { $cond: [{ $eq: [{ $toLower: { $ifNull: ["$type", "diary"] } }, "quote"] }, 1, 0] } },
              entriesThisWeek: { $sum: { $cond: [{ $gte: ["$_effectiveDate", weekCutoff] }, 1, 0] } },
            },
          },
        ],
        byType: [
          {
            $group: {
              _id: {
                $let: {
                  vars: {
                    normalizedType: { $toLower: { $ifNull: ["$type", "diary"] } },
                  },
                  in: {
                    $cond: [
                      {
                        $or: [
                          { $eq: ["$$normalizedType", ""] },
                          { $eq: ["$$normalizedType", "diary"] },
                        ],
                      },
                      "diary",
                      "$$normalizedType",
                    ],
                  },
                },
              },
              count: { $sum: 1 },
              words: { $sum: "$_wordCount" },
            },
          },
          { $sort: { count: -1, _id: 1 } },
        ],
        oldest: [{ $sort: { _effectiveDate: 1 } }, { $limit: 1 }, { $project: { entryDate: "$_effectiveDate" } }],
        newest: [{ $sort: { _effectiveDate: -1 } }, { $limit: 1 }, { $project: { entryDate: "$_effectiveDate" } }],
        longestEntry: [
          { $sort: { _wordCount: -1, _effectiveDate: -1 } },
          { $limit: 1 },
          {
            $project: {
              _id: 1,
              title: 1,
              type: 1,
              entryDate: "$_effectiveDate",
              wordCount: "$_wordCount",
            },
          },
        ],
        byDay: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$_localDate" } },
              count: { $sum: 1 },
              words: { $sum: "$_wordCount" },
              firstId: { $first: "$_id" },
            },
          },
          { $sort: { _id: 1 } },
        ],
        byMonth: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$_localDate" } },
              count: { $sum: 1 },
              words: { $sum: "$_wordCount" },
            },
          },
          { $sort: { _id: 1 } },
        ],
        byHourBucket: [
          {
            $project: {
              bucket: {
                $let: {
                  vars: { h: { $hour: "$_localSessionTime" } },
                  in: {
                    $switch: {
                      branches: [
                        { case: { $and: [{ $gte: ["$$h", 5] }, { $lt: ["$$h", 12] }] }, then: "morning" },
                        { case: { $and: [{ $gte: ["$$h", 12] }, { $lt: ["$$h", 17] }] }, then: "afternoon" },
                        { case: { $and: [{ $gte: ["$$h", 17] }, { $lt: ["$$h", 21] }] }, then: "evening" },
                      ],
                      default: "night",
                    },
                  },
                },
              },
            },
          },
          { $group: { _id: "$bucket", count: { $sum: 1 } } },
        ],
        byDayOfWeek: [
          { $group: { _id: { $dayOfWeek: "$_localDate" }, count: { $sum: 1 } } },
        ],
        topTags: [
          { $unwind: "$tags" },
          { $match: { tags: { $type: "string", $ne: "" } } },
          { $group: { _id: { $toLower: "$tags" }, count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: 12 },
        ],
      },
    },
  ]);

  const summary = facetResult?.summary?.[0] || {};
  const total = summary.total || 0;
  const totalWords = summary.totalWords || 0;
  const avgWords = total > 0 ? Math.round(totalWords / total) : 0;
  const readingTimeMinutes = totalWords > 0 ? Math.max(1, Math.ceil(totalWords / 200)) : 0;
  const favorites = summary.favorites || 0;
  const pinned = summary.pinned || 0;
  const publicEntries = summary.publicEntries || 0;
  const totalQuotes = summary.quotes || 0;
  const entriesThisWeek = summary.entriesThisWeek || 0;

  const byType = facetResult?.byType || [];
  const oldest = facetResult?.oldest?.[0] || null;
  const newest = facetResult?.newest?.[0] || null;
  const longestEntry = facetResult?.longestEntry?.[0] || null;
  const byDay = facetResult?.byDay || [];
  const byMonth = facetResult?.byMonth || [];

  const entriesThisMonth = byMonth.find((m) => m._id === thisMonthKey)?.count || 0;

  const timeOfDay = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  for (const b of facetResult?.byHourBucket || []) {
    if (b._id in timeOfDay) timeOfDay[b._id] = b.count;
  }

  const dowMap = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dayOfWeek = { Sun: 0, Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0 };
  for (const d of facetResult?.byDayOfWeek || []) {
    const label = dowMap[(d._id || 1) - 1];
    if (label) dayOfWeek[label] = d.count;
  }

  let longestStreak = 0;
  let currentStreak = 0;
  let activeStreak = 0;
  let lastDate = null;
  const days = new Set(byDay.map((d) => d._id).filter(Boolean));
  const sorted = [...days].sort();
  for (const d of sorted) {
    if (lastDate) {
      const prev = new Date(`${lastDate}T00:00:00Z`);
      const cur = new Date(`${d}T00:00:00Z`);
      const diff = Math.round((cur - prev) / (1000 * 60 * 60 * 24));
      if (diff === 1) {
        activeStreak += 1;
      } else {
        activeStreak = 1;
      }
    } else {
      activeStreak = 1;
    }
    longestStreak = Math.max(longestStreak, activeStreak);
    if (d === todayKey || d === yesterdayKey) currentStreak = activeStreak;
    lastDate = d;
  }

  return {
    totalEntries: total,
    totalWords,
    avgWords,
    readingTimeMinutes,
    totalQuotes,
    publicEntries,
    privateEntries: total - publicEntries,
    favorites,
    pinned,
    entriesThisMonth,
    entriesThisWeek,
    wroteToday: days.has(todayKey),
    activeDays: days.size,
    byType: byType.map((t) => ({ type: t._id, count: t.count, words: t.words || 0 })),
    byDay: byDay.map((d) => ({
      date: d._id,
      count: d.count,
      words: d.words || 0,
      entryId: d.count === 1 ? d.firstId : null,
    })),
    byMonth: byMonth.map((m) => ({ month: m._id, count: m.count, words: m.words || 0 })),
    timeOfDay,
    dayOfWeek,
    topTags: (facetResult?.topTags || []).map((t) => ({ tag: t._id, count: t.count })),
    longestEntry: longestEntry
      ? {
          id: longestEntry._id,
          title: longestEntry.title || "Untitled Entry",
          type: longestEntry.type || "diary",
          entryDate: longestEntry.entryDate,
          wordCount: longestEntry.wordCount || 0,
        }
      : null,
    firstEntry: oldest ? oldest.entryDate : null,
    lastEntry: newest ? newest.entryDate : null,
    longestStreak,
    currentStreak: currentStreak || 0,
  };
}