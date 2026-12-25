import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectDB } from "../config/db.js";
import Visitor from "../models/Visitor.js";
import Entry from "../models/Entry.js";

describe("Multi-User Writing Profile & Entry Mood Integration Tests", () => {
  const app = createApp();
  const ORIGIN = "https://khamosh-alfaaz-client.vercel.app";
  const suffix = Date.now();
  let userAToken;
  let userAId;
  let userBToken;
  let userBId;
  let publicEntryId;

  before(async () => {
    await connectDB();

    const resA = await request(app)
      .post("/api/session")
      .set("Origin", ORIGIN)
      .send({ name: "Profile User A", username: `profa_${suffix}`, pin: "1234" });
    userAToken = resA.body.token;
    userAId = resA.body.visitor.id;

    const resB = await request(app)
      .post("/api/session")
      .set("Origin", ORIGIN)
      .send({ name: "Profile User B", username: `profb_${suffix}`, pin: "5678" });
    userBToken = resB.body.token;
    userBId = resB.body.visitor.id;
  });

  after(async () => {
    const ids = [userAId, userBId].filter(Boolean);
    if (ids.length) {
      await Entry.deleteMany({ visitorId: { $in: ids } });
      await Visitor.deleteMany({ _id: { $in: ids } });
    }
    await mongoose.disconnect();
  });

  test("GET /api/session/writing-profile requires auth and returns empty default for new user", async () => {
    const unauth = await request(app).get("/api/session/writing-profile");
    assert.equal(unauth.status, 401);

    const res = await request(app)
      .get("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.profile.baseline.entryCount, 0);
    assert.deepEqual(res.body.profile.voicePreferences, {});
  });

  test("PUT /api/session/writing-profile isolates profiles between User A and User B", async () => {
    const putA = await request(app)
      .put("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        detectedLang: "hi-Latn",
        preferredVoiceLang: "hi-Latn",
        baseline: {
          entryCount: 18,
          avgWords: 520,
          fpMean: 0.072,
          fpStd: 0.015,
          negRateMean: 0.025,
          negRateStd: 0.011,
          posRateMean: 0.01,
          peakHour: 9,
        },
        personalThemes: ["poetry", "chai"],
        moodCounts: { Calm: 5, Heavy: 2 },
        moodWordWeights: { Calm: { chup: 4, subah: 2 }, Heavy: { raat: 3 } },
        voicePreferences: { kal: 40, nhi: 25, nind: 18 },
        voiceDisplay: { chiku: "Chiku" },
        dismissedPromptTypes: { work: 3 },
      });
    assert.equal(putA.status, 200);
    assert.equal(putA.body.profile.detectedLang, "hi-Latn");
    assert.equal(putA.body.profile.voicePreferences.kal, 40);

    const putB = await request(app)
      .put("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        detectedLang: "en",
        preferredVoiceLang: "en-US",
        baseline: { entryCount: 12, avgWords: 140 },
        moodCounts: { Heavy: 4 },
        moodWordWeights: { Heavy: { chup: 4, silent: 3 } },
        voicePreferences: { quiet: 12 },
      });
    assert.equal(putB.status, 200);

    // User A sees only A's profile
    const getA = await request(app)
      .get("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(getA.body.profile.detectedLang, "hi-Latn");
    assert.equal(getA.body.profile.moodCounts.Calm, 5);
    assert.equal(getA.body.profile.voicePreferences.quiet, undefined);
    assert.equal(getA.body.profile.moodWordWeights.Calm.chup, 4);

    // User B sees only B's profile
    const getB = await request(app)
      .get("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userBToken}`);
    assert.equal(getB.body.profile.detectedLang, "en");
    assert.equal(getB.body.profile.moodWordWeights.Heavy.chup, 4);
    assert.equal(getB.body.profile.voicePreferences.kal, undefined);
    assert.equal(getB.body.profile.voiceDisplay.chiku, undefined);
  });

  test("PUT /api/session/writing-profile strips unsafe keys and rejects invalid fields", async () => {
    const res = await request(app)
      .put("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        detectedLang: "hi-Latn",
        voicePreferences: JSON.parse('{"__proto__": 99, "$ne": 50, "bad.key": 10, "safe": 7}'),
        moodCounts: { Calm: 3, NotARealMood: 12 },
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.profile.voicePreferences.safe, 7);
    assert.equal(res.body.profile.voicePreferences["$ne"], undefined);
    assert.equal(res.body.profile.voicePreferences["bad.key"], undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(res.body.profile.voicePreferences, "__proto__"), false);
    assert.equal(res.body.profile.moodCounts.NotARealMood, undefined);
    assert.equal(res.body.profile.moodCounts.Calm, 3);
  });

  test("Entry mood persists privately and is omitted from public Explore responses", async () => {
    const createRes = await request(app)
      .post("/api/entries")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        title: "Quiet Morning",
        content: "Today felt peaceful and warm after a long week.",
        type: "diary",
        visibility: "public",
        mood: "Grateful",
      });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.entry.mood, "Grateful");
    publicEntryId = createRes.body.entry._id;

    // Private read returns mood
    const privGet = await request(app)
      .get(`/api/entries/${publicEntryId}`)
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(privGet.status, 200);
    assert.equal(privGet.body.entry.mood, "Grateful");

    // Public read strips mood so inferred/internal mood labels stay private
    const pubGet = await request(app).get(`/api/public/entries/${publicEntryId}`);
    assert.equal(pubGet.status, 200);
    assert.equal(pubGet.body.entry.mood, undefined);

    // Update mood cleanly
    const patchRes = await request(app)
      .patch(`/api/entries/${publicEntryId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ mood: "Calm" });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.entry.mood, "Calm");
  });

  test("DELETE /api/session/writing-profile resets only the caller's profile", async () => {
    const delA = await request(app)
      .delete("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userAToken}`);
    assert.equal(delA.status, 200);
    assert.equal(delA.body.reset, true);
    assert.deepEqual(delA.body.profile.voicePreferences, {});

    // User B remains intact
    const getB = await request(app)
      .get("/api/session/writing-profile")
      .set("Authorization", `Bearer ${userBToken}`);
    assert.equal(getB.body.profile.voicePreferences.quiet, 12);
  });
});
