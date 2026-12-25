import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { connectDB } from "../config/db.js";
import Visitor from "../models/Visitor.js";
import Entry from "../models/Entry.js";
import { getStatistics } from "../services/sessionService.js";

describe("Enhanced Statistics Aggregation Tests", () => {
  let visitorId;

  before(async () => {
    await connectDB();
    const visitor = await Visitor.create({ name: "Stats Tester" });
    visitorId = visitor._id;

    const today = new Date();
    const d1 = new Date(today.getTime() - 2 * 86400000);
    const d2 = new Date(today.getTime() - 6 * 86400000);

    await Entry.insertMany([
      {
        visitorId,
        title: "Micro",
        content: "one two three four five six",
        type: "quote",
        tags: ["silence"],
        mood: "Calm",
        entryDate: today,
        createdAt: today,
      },
      {
        visitorId,
        title: "Medium",
        content: Array(120).fill("reflection").join(" "),
        type: "diary",
        tags: [],
        mood: "Reflective",
        entryDate: d1,
        createdAt: d1,
      },
      {
        visitorId,
        title: "Deep",
        content: Array(550).fill("thoughts").join(" "),
        type: "diary",
        tags: ["night"],
        mood: "Reflective",
        entryDate: d2,
        createdAt: d2,
      },
    ]);
  });

  after(async () => {
    if (visitorId) {
      await Entry.deleteMany({ visitorId });
      await Visitor.deleteOne({ _id: visitorId });
    }
    await mongoose.disconnect();
  });

  test("computes medianWords, pagesEquivalent, byMood, lengthBuckets, depth maps, and gaps accurately", async () => {
    const stats = await getStatistics(visitorId, { tzOffsetMinutes: 0 });

    assert.equal(stats.totalEntries, 3);
    assert.equal(stats.totalWords, 6 + 120 + 550);
    assert.equal(stats.medianWords, 120);
    assert.ok(stats.pagesEquivalent >= 1);
    assert.equal(stats.taggedEntriesCount, 2);
    assert.equal(stats.taggedPct, 67);
    assert.equal(stats.moodTaggedCount, 3);
    assert.equal(stats.moodTaggedPct, 100);
    assert.equal(stats.daysSinceLastEntry, 0);
    assert.equal(stats.longestGapDays, 3);

    const reflective = stats.byMood.find((m) => m.mood === "Reflective");
    assert.ok(reflective);
    assert.equal(reflective.count, 2);
    assert.equal(reflective.avgWords, 335);

    const micro = stats.lengthBuckets.find((b) => b.id === "micro");
    const short = stats.lengthBuckets.find((b) => b.id === "short");
    const deep = stats.lengthBuckets.find((b) => b.id === "deep");
    assert.equal(micro.count, 1);
    assert.equal(short.count, 1);
    assert.equal(deep.count, 1);

    assert.ok(stats.byDay.some((d) => d.mood === "Reflective"));
    assert.ok(Object.values(stats.timeOfDayWords).reduce((a, b) => a + b, 0) === 676);
    assert.ok(Object.values(stats.dayOfWeekWords).reduce((a, b) => a + b, 0) === 676);
  });
});
