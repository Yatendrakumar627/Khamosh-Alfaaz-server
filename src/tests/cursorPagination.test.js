import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectDB } from "../config/db.js";
import Visitor from "../models/Visitor.js";
import Entry from "../models/Entry.js";
import { encodeCursor, decodeCursor } from "../utils/cursor.js";

describe("Cursor-Based Pagination Tests", () => {
  const app = createApp();
  const ORIGIN = "https://khamosh-alfaaz-client.vercel.app";
  const suffix = Date.now();
  let token;
  let visitorId;

  before(async () => {
    await connectDB();
    const res = await request(app)
      .post("/api/session")
      .set("Origin", ORIGIN)
      .send({ name: "Cursor Tester", username: `cursor_${suffix}`, pin: "2468" });
    token = res.body.token;
    visitorId = res.body.visitor.id;

    // Seed 5 entries, including two sharing the exact same entryDate for tie-breaking
    const sharedDate = new Date("2026-06-10T10:00:00.000Z");
    await Entry.insertMany([
      { visitorId, title: "Entry 1", content: "Content 1", type: "diary", visibility: "public", entryDate: new Date("2026-06-08T10:00:00.000Z") },
      { visitorId, title: "Entry 2", content: "Content 2", type: "diary", visibility: "public", entryDate: new Date("2026-06-09T10:00:00.000Z") },
      { visitorId, title: "Entry 3A", content: "Content 3A", type: "diary", visibility: "public", entryDate: sharedDate },
      { visitorId, title: "Entry 3B", content: "Content 3B", type: "diary", visibility: "public", entryDate: sharedDate },
      { visitorId, title: "Entry 4", content: "Content 4", type: "diary", visibility: "public", entryDate: new Date("2026-06-11T10:00:00.000Z") },
    ]);
  });

  after(async () => {
    if (visitorId) {
      await Entry.deleteMany({ visitorId });
      await Visitor.deleteOne({ _id: visitorId });
    }
    await mongoose.disconnect();
  });

  test("encodeCursor and decodeCursor round-trip cleanly and reject invalid input", () => {
    const id = new mongoose.Types.ObjectId();
    const entryDate = new Date("2026-06-10T10:00:00.000Z");
    const encoded = encodeCursor({ _id: id, entryDate });
    assert.ok(typeof encoded === "string" && encoded.length > 0);

    const decoded = decodeCursor(encoded);
    assert.ok(decoded);
    assert.equal(decoded.id.toString(), id.toString());
    assert.equal(decoded.entryDate.toISOString(), entryDate.toISOString());

    assert.equal(decodeCursor("not-valid-base64-json"), null);
    assert.equal(decodeCursor(""), null);
    assert.equal(decodeCursor(null), null);
  });

  test("GET /api/entries rejects malformed cursor with 400", async () => {
    const res = await request(app)
      .get("/api/entries?sort=newest&limit=2&cursor=invalid_cursor")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 400);
  });

  test("GET /api/entries cursor pagination never duplicates or skips when a new entry arrives mid-scroll", async () => {
    const page1 = await request(app)
      .get("/api/entries?sort=newest&limit=2")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(page1.status, 200);
    assert.equal(page1.body.entries.length, 2);
    assert.equal(page1.body.pagination.hasMore, true);
    assert.ok(page1.body.pagination.nextCursor);

    // Insert a brand-new entry at the very top while user is scrolling
    await Entry.create({
      visitorId,
      title: "Brand New Top Entry",
      content: "Inserted mid-scroll",
      type: "diary",
      visibility: "private",
      entryDate: new Date("2026-06-15T10:00:00.000Z"),
    });

    const page2 = await request(app)
      .get(`/api/entries?sort=newest&limit=2&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`)
      .set("Authorization", `Bearer ${token}`);
    assert.equal(page2.status, 200);
    assert.equal(page2.body.entries.length, 2);
    assert.equal(page2.body.pagination.hasMore, true);
    assert.ok(page2.body.pagination.nextCursor);

    const page3 = await request(app)
      .get(`/api/entries?sort=newest&limit=2&cursor=${encodeURIComponent(page2.body.pagination.nextCursor)}`)
      .set("Authorization", `Bearer ${token}`);
    assert.equal(page3.status, 200);
    assert.equal(page3.body.entries.length, 1);
    assert.equal(page3.body.pagination.hasMore, false);
    assert.equal(page3.body.pagination.nextCursor, null);

    const allTitles = [
      ...page1.body.entries,
      ...page2.body.entries,
      ...page3.body.entries,
    ].map((e) => e.title);

    assert.equal(new Set(allTitles).size, 5, "Should have 5 unique original entries with no duplicates");
    assert.ok(!allTitles.includes("Brand New Top Entry"), "New top entry should not shift cursor pages");
    assert.ok(allTitles.includes("Entry 3A"));
    assert.ok(allTitles.includes("Entry 3B"));
  });

  test("GET /api/entries supports ascending (oldest) cursor pagination", async () => {
    const page1 = await request(app)
      .get("/api/entries?sort=oldest&limit=2")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(page1.status, 200);
    assert.equal(page1.body.entries[0].title, "Entry 1");
    assert.equal(page1.body.entries[1].title, "Entry 2");
    assert.ok(page1.body.pagination.nextCursor);

    const page2 = await request(app)
      .get(`/api/entries?sort=oldest&limit=2&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`)
      .set("Authorization", `Bearer ${token}`);
    assert.equal(page2.status, 200);
    const page2Titles = page2.body.entries.map((e) => e.title);
    assert.ok(page2Titles.includes("Entry 3A"));
    assert.ok(page2Titles.includes("Entry 3B"));
  });

  test("GET /api/public/entries supports cursor pagination", async () => {
    const page1 = await request(app).get("/api/public/entries?sort=newest&limit=2");
    assert.equal(page1.status, 200);
    assert.equal(page1.body.entries.length, 2);
    assert.ok(page1.body.pagination.nextCursor);

    const page2 = await request(app).get(
      `/api/public/entries?sort=newest&limit=2&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`,
    );
    assert.equal(page2.status, 200);
    assert.ok(page2.body.entries.length >= 1);

    const ids1 = new Set(page1.body.entries.map((e) => e._id));
    for (const e of page2.body.entries) {
      assert.ok(!ids1.has(e._id), "Public cursor pagination should not duplicate items");
    }
  });
});

