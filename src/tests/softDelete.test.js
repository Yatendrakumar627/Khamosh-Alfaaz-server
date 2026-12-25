import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectDB } from "../config/db.js";
import Visitor from "../models/Visitor.js";
import Entry from "../models/Entry.js";

describe("Soft Delete & Trash Bin Integration Tests", () => {
  const app = createApp();
  const ORIGIN = "https://khamosh-alfaaz-client.vercel.app";
  const suffix = Date.now();
  let userAToken;
  let userAId;
  let userBToken;
  let userBId;
  let entryId;
  let publicEntryId;

  before(async () => {
    await connectDB();

    const resA = await request(app)
      .post("/api/session")
      .set("Origin", ORIGIN)
      .send({ name: "Trash User A", username: `trasha_${suffix}`, pin: "1234" });
    userAToken = resA.body.token;
    userAId = resA.body.visitor.id;

    const resB = await request(app)
      .post("/api/session")
      .set("Origin", ORIGIN)
      .send({ name: "Trash User B", username: `trashb_${suffix}`, pin: "5678" });
    userBToken = resB.body.token;
    userBId = resB.body.visitor.id;

    const entryRes = await request(app)
      .post("/api/entries")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ title: "Soft Delete Entry", content: "Recoverable memory", type: "diary" });
    entryId = entryRes.body.entry._id;

    const pubRes = await request(app)
      .post("/api/entries")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ title: "Public Entry", content: "Visible before trash", type: "quote", visibility: "public" });
    publicEntryId = pubRes.body.entry._id;
  });

  after(async () => {
    const ids = [userAId, userBId].filter(Boolean);
    if (ids.length) {
      await Entry.deleteMany({ visitorId: { $in: ids } });
      await Visitor.deleteMany({ _id: { $in: ids } });
    }
    await mongoose.disconnect();
  });

  test("DELETE /api/entries/:id soft-deletes entry instead of hard-deleting", async () => {
    const res = await request(app)
      .delete(`/api/entries/${entryId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.softDeleted, true);
    assert.ok(res.body.deletedAt);

    const dbDoc = await Entry.findById(entryId).lean();
    assert.ok(dbDoc, "Document should still exist in DB");
    assert.ok(dbDoc.deletedAt, "deletedAt timestamp should be set");
  });

  test("Trashed entry is hidden from active list and GET /api/entries/:id", async () => {
    const listRes = await request(app)
      .get("/api/entries")
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(listRes.status, 200);
    assert.ok(!listRes.body.entries.some((e) => e._id === entryId));

    const getRes = await request(app)
      .get(`/api/entries/${entryId}`)
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(getRes.status, 404);
  });

  test("Soft-deleting a public entry removes it from public endpoints", async () => {
    await request(app)
      .delete(`/api/entries/${publicEntryId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .expect(200);

    const pubRes = await request(app).get(`/api/public/entries/${publicEntryId}`);
    assert.equal(pubRes.status, 404);

    const listRes = await request(app).get("/api/public/entries");
    assert.equal(listRes.status, 200);
    assert.ok(!listRes.body.entries.some((e) => e._id === publicEntryId));
  });

  test("GET /api/entries/trash lists trashed entries with retention metadata", async () => {
    const res = await request(app)
      .get("/api/entries/trash")
      .set("Authorization", `Bearer ${userAToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.retentionDays, 30);
    const trashed = res.body.entries.find((e) => e._id === entryId);
    assert.ok(trashed);
    assert.ok(trashed.daysRemaining >= 29 && trashed.daysRemaining <= 30);
    assert.ok(trashed.expiresAt);
  });

  test("Another user cannot view, restore, or permanently delete someone else's trash", async () => {
    const listRes = await request(app)
      .get("/api/entries/trash")
      .set("Authorization", `Bearer ${userBToken}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.entries.length, 0);

    const restoreRes = await request(app)
      .post(`/api/entries/${entryId}/restore`)
      .set("Authorization", `Bearer ${userBToken}`);
    assert.equal(restoreRes.status, 404);

    const permRes = await request(app)
      .delete(`/api/entries/${entryId}/permanent`)
      .set("Authorization", `Bearer ${userBToken}`);
    assert.equal(permRes.status, 404);
  });

  test("POST /api/entries/:id/restore restores entry back to active diary", async () => {
    const res = await request(app)
      .post(`/api/entries/${entryId}/restore`)
      .set("Authorization", `Bearer ${userAToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.restored, true);
    assert.equal(res.body.entry.deletedAt, null);

    const getRes = await request(app)
      .get(`/api/entries/${entryId}`)
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.entry.title, "Soft Delete Entry");
  });

  test("DELETE /api/entries/:id/permanent rejects active entries", async () => {
    const res = await request(app)
      .delete(`/api/entries/${entryId}/permanent`)
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(res.status, 404);
  });

  test("DELETE /api/entries/:id/permanent deletes trashed entry forever", async () => {
    await request(app)
      .delete(`/api/entries/${entryId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .expect(200);

    const res = await request(app)
      .delete(`/api/entries/${entryId}/permanent`)
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.permanent, true);

    const dbDoc = await Entry.findById(entryId).lean();
    assert.equal(dbDoc, null);
  });

  test("DELETE /api/entries/trash empties remaining trashed entries for the user", async () => {
    const res = await request(app)
      .delete("/api/entries/trash")
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.deletedCount, 1);

    const dbDoc = await Entry.findById(publicEntryId).lean();
    assert.equal(dbDoc, null);
  });
});
