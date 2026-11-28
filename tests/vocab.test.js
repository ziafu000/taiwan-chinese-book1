"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { INITIAL_VOCAB, LESSONS } = require("../data/vocab.js");

test("INITIAL_VOCAB has exactly 798 valid vocabulary items across 17 lessons", () => {
  assert.equal(INITIAL_VOCAB.length, 798);
  assert.equal(LESSONS.length, 17);

  const lessonSet = new Set(LESSONS);
  const seenIds = new Set();
  const statusCounts = { green: 0, red: 0, white: 0 };

  for (let i = 0; i < INITIAL_VOCAB.length; i++) {
    const item = INITIAL_VOCAB[i];
    assert.equal(item.id, i + 1, `Expected sequential id ${i + 1}, got ${item.id}`);
    assert.ok(!seenIds.has(item.id), `Duplicate id ${item.id}`);
    seenIds.add(item.id);

    assert.equal(typeof item.trad, "string");
    assert.ok(item.trad.trim().length > 0, `Empty trad at id ${item.id}`);
    assert.equal(typeof item.simp, "string");
    assert.ok(item.simp.trim().length > 0, `Empty simp at id ${item.id}`);
    assert.equal(typeof item.pinyin, "string");
    assert.ok(item.pinyin.trim().length > 0, `Empty pinyin at id ${item.id}`);
    assert.equal(typeof item.meaning, "string");
    assert.ok(item.meaning.trim().length > 0, `Empty meaning at id ${item.id}`);
    assert.ok(lessonSet.has(item.lesson), `Unknown lesson "${item.lesson}" at id ${item.id}`);
    assert.ok(["green", "red", "white"].includes(item.initialStatus), `Invalid initialStatus at id ${item.id}`);
    assert.equal(item.status, item.initialStatus, `Mismatched default status at id ${item.id}`);
    statusCounts[item.initialStatus]++;
  }

  assert.deepEqual(statusCounts, { green: 133, red: 84, white: 581 });
});

test("Every lesson in LESSONS has at least one vocabulary word", () => {
  for (const lesson of LESSONS) {
    const count = INITIAL_VOCAB.filter(v => v.lesson === lesson).length;
    assert.ok(count > 0, `Lesson "${lesson}" has 0 words`);
  }
});

test("Repository does not commit private seed-progress.json", () => {
  const repoRoot = path.resolve(__dirname, "..");
  assert.equal(fs.existsSync(path.join(repoRoot, "seed-progress.json")), false);
});
