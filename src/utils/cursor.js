import mongoose from "mongoose";

/**
 * Encodes a compound (entryDate, _id) cursor into an opaque base64url string.
 */
export function encodeCursor(doc) {
  if (!doc || !doc._id) return null;
  const rawDate = doc.entryDate || doc.createdAt;
  const dateObj = rawDate instanceof Date ? rawDate : new Date(rawDate);
  if (Number.isNaN(dateObj.getTime())) return null;

  const payload = JSON.stringify({
    d: dateObj.toISOString(),
    id: String(doc._id),
  });
  return Buffer.from(payload, "utf-8").toString("base64url");
}

/**
 * Decodes and validates a base64url (entryDate, _id) cursor.
 * Returns { entryDate: Date, id: ObjectId } or null if invalid.
 */
export function decodeCursor(cursor) {
  if (!cursor || typeof cursor !== "string" || cursor.length > 256) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.d !== "string" || typeof parsed.id !== "string") {
      return null;
    }
    if (!mongoose.Types.ObjectId.isValid(parsed.id)) return null;
    const entryDate = new Date(parsed.d);
    if (Number.isNaN(entryDate.getTime())) return null;

    return {
      entryDate,
      id: new mongoose.Types.ObjectId(parsed.id),
    };
  } catch {
    return null;
  }
}

/**
 * Appends a compound (entryDate, _id) cursor condition to a Mongo filter
 * without clobbering any existing $or / $and clauses.
 */
export function applyCursorFilter(filter, cursorObj, isAscending = false) {
  if (!cursorObj) return filter;
  const op = isAscending ? "$gt" : "$lt";
  const condition = {
    $or: [
      { entryDate: { [op]: cursorObj.entryDate } },
      { entryDate: cursorObj.entryDate, _id: { [op]: cursorObj.id } },
    ],
  };

  if (Array.isArray(filter.$and)) {
    filter.$and.push(condition);
  } else if (filter.$or) {
    filter.$and = [{ $or: filter.$or }, condition];
    delete filter.$or;
  } else {
    filter.$or = condition.$or;
  }
  return filter;
}

