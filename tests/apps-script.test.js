"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const codeGsPath = path.resolve(__dirname, "../apps-script/Code.gs");
const codeGsSource = fs.readFileSync(codeGsPath, "utf8");

function createMockGasEnv({ syncPin = "TESTPIN123" } = {}) {
  let currentSyncPin = syncPin;
  const sheets = new Map();
  let lockAcquiredCount = 0;
  let lockReleasedCount = 0;
  let setValuesCallCount = 0;
  let setValueSingleCallCount = 0;

  function makeSheet(name, initialGrid = [], protectedFlag = false) {
    const grid = initialGrid.map(row => [...row]);
    let frozenRows = 0;
    let cfRules = [];
    let mutated = false;

    function ensureSize(r, c) {
      while (grid.length < r) grid.push([]);
      for (let i = 0; i < grid.length; i++) {
        while (grid[i].length < c) grid[i].push("");
      }
    }

    const sheet = {
      _name: name,
      _grid: grid,
      _protected: protectedFlag,
      _getMutated: () => mutated,
      _getFrozenRows: () => frozenRows,
      _getCfRules: () => cfRules,
      getName() { return name; },
      getLastRow() {
        for (let i = grid.length - 1; i >= 0; i--) {
          if (grid[i].some(cell => cell !== "" && cell !== null && cell !== undefined)) {
            return i + 1;
          }
        }
        return 0;
      },
      setFrozenRows(n) {
        if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
        mutated = true;
        frozenRows = n;
      },
      setConditionalFormatRules(rules) {
        if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
        mutated = true;
        cfRules = [...rules];
      },
      getRange(rowOrA1, col, numRows, numCols) {
        if (typeof rowOrA1 === "string") {
          return { _a1: rowOrA1, _sheet: name };
        }
        const startR = rowOrA1 - 1;
        const startC = col - 1;
        return {
          getValues() {
            const out = [];
            for (let r = 0; r < numRows; r++) {
              const rowArr = [];
              for (let c = 0; c < numCols; c++) {
                rowArr.push((grid[startR + r] && grid[startR + r][startC + c] !== undefined) ? grid[startR + r][startC + c] : "");
              }
              out.push(rowArr);
            }
            return out;
          },
          setValues(values) {
            if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
            mutated = true;
            setValuesCallCount++;
            ensureSize(startR + numRows, startC + numCols);
            for (let r = 0; r < numRows; r++) {
              for (let c = 0; c < numCols; c++) {
                grid[startR + r][startC + c] = values[r][c];
              }
            }
          },
          setValue() {
            if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
            setValueSingleCallCount++;
            mutated = true;
          },
          setFontWeight() {
            if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
            mutated = true;
          },
          clearContent() {
            if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
            mutated = true;
            for (let r = 0; r < numRows; r++) {
              for (let c = 0; c < numCols; c++) {
                if (grid[startR + r]) grid[startR + r][startC + c] = "";
              }
            }
          }
        };
      }
    };
    return sheet;
  }

  // Pre-seed the two protected user tabs that must NEVER be touched
  sheets.set("Sheet1", makeSheet("Sheet1", [["Original", "Data"]], true));
  sheets.set("tổng hợp", makeSheet("tổng hợp", [["Tổng hợp", "Gốc"]], true));

  const ss = {
    getSheetByName(name) {
      return sheets.get(name) || null;
    },
    insertSheet(name) {
      const sh = makeSheet(name, [], false);
      sheets.set(name, sh);
      return sh;
    },
    deleteSheet(sh) {
      throw new Error(`deleteSheet must never be called (attempted on ${sh.getName()})`);
    },
    getSheets() {
      return Array.from(sheets.values());
    }
  };

  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      newConditionalFormatRule() {
        const rule = {};
        return {
          whenTextEqualTo(v) { rule.text = v; return this; },
          whenFormulaSatisfied(formula) { rule.formula = formula; return this; },
          setBackground(bg) { rule.bg = bg; return this; },
          setFontColor(fg) { rule.fg = fg; return this; },
          setRanges(r) { rule.ranges = Array.from(r); return this; },
          build() { return rule; }
        };
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty(key) {
          return key === "SYNC_PIN" ? currentSyncPin : null;
        }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() { lockAcquiredCount++; },
        releaseLock() { lockReleasedCount++; }
      })
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput(str) {
        return {
          _content: str,
          _mime: null,
          setMimeType(m) { this._mime = m; return this; },
          getContent() { return this._content; }
        };
      }
    },
    Date,
    JSON,
    Math,
    String,
    Array,
    Object,
    parseInt,
    isNaN
  };

  vm.createContext(sandbox);
  vm.runInContext(codeGsSource, sandbox, { filename: "Code.gs" });

  return {
    sandbox,
    sheets,
    setSyncPin: (nextPin) => {
      currentSyncPin = nextPin;
    },
    getStats: () => ({
      lockAcquiredCount,
      lockReleasedCount,
      setValuesCallCount,
      setValueSingleCallCount
    }),
    resetCounts: () => {
      setValuesCallCount = 0;
      setValueSingleCallCount = 0;
    }
  };
}

test("Code.gs rejects missing or wrong PIN on both doGet and doPost with UNAUTHORIZED", () => {
  const { sandbox, sheets } = createMockGasEnv({ syncPin: "MYSECRET" });

  const getNoPin = JSON.parse(sandbox.doGet({ parameter: { action: "pull" } }).getContent());
  assert.deepEqual(getNoPin, { ok: false, error: "UNAUTHORIZED" });

  const getWrongPin = JSON.parse(sandbox.doGet({ parameter: { action: "pull", token: "WRONG" } }).getContent());
  assert.deepEqual(getWrongPin, { ok: false, error: "UNAUTHORIZED" });

  const postWrongPin = JSON.parse(sandbox.doPost({
    postData: { contents: JSON.stringify({ action: "patch", token: "WRONG", changes: { "1": "red" } }) }
  }).getContent());
  assert.deepEqual(postWrongPin, { ok: false, error: "UNAUTHORIZED" });

  assert.equal(sheets.get("Sheet1")._getMutated(), false);
  assert.equal(sheets.get("tổng hợp")._getMutated(), false);
});

test("Code.gs seedInitial, pull, batch patch, and replaceAll work cleanly without touching Sheet1 or tổng hợp", () => {
  const { sandbox, sheets, getStats, resetCounts } = createMockGasEnv({ syncPin: "PIN2026" });

  const sampleRows = [
    { id: 1, trad: "零", simp: "零", pinyin: "líng", meaning: "0", lesson: "中文基礎", status: "green" },
    { id: 2, trad: "一", simp: "一", pinyin: "yī", meaning: "1", lesson: "中文基礎", status: "red" },
    { id: 3, trad: "二", simp: "二", pinyin: "èr", meaning: "2", lesson: "中文基礎", status: "white" }
  ];

  // 1. seedInitial
  const seedRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "seedInitial",
        token: "PIN2026",
        rows: sampleRows,
        prefs: { showPinyin: true, selectedLessons: ["中文基礎"] }
      })
    }
  }).getContent());

  assert.equal(seedRes.ok, true);
  assert.equal(seedRes.rowCount, 3);
  assert.deepEqual(seedRes.counts, { green: 1, red: 1, white: 1 });
  assert.deepEqual(seedRes.untouchedSheets, ["Sheet1", "tổng hợp"]);

  const progressSheet = sheets.get("sync_progress");
  assert.equal(progressSheet._getFrozenRows(), 1);
  assert.deepEqual(progressSheet._getCfRules(), [
    {
      formula: '=$G2="green"',
      bg: "#dcfce7",
      fg: "#15803d",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$G2="red"',
      bg: "#fee2e2",
      fg: "#b91c1c",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$G2="white"',
      bg: "#f8fafc",
      fg: "#334155",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    }
  ]);

  // 2. pull
  const pullRes = JSON.parse(sandbox.doGet({
    parameter: { action: "pull", token: "PIN2026" }
  }).getContent());
  assert.equal(pullRes.ok, true);
  assert.equal(pullRes.revision, 1);
  assert.deepEqual(pullRes.progress, { "1": "green", "2": "red", "3": "white" });
  assert.deepEqual(pullRes.counts, { green: 1, red: 1, white: 1 });
  assert.deepEqual(pullRes.prefs, { showPinyin: true, selectedLessons: ["中文基礎"] });

  // 3. batch patch (must use batch setValues, zero single-cell setValue!)
  resetCounts();
  const patchRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "patch",
        token: "PIN2026",
        changes: { "2": "green", "3": "red" },
        prefs: { showPinyin: false, selectedLessons: ["中文基礎"] }
      })
    }
  }).getContent());

  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.revision, 2);
  assert.equal(patchRes.updatedCount, 2);

  const patchStats = getStats();
  assert.equal(patchStats.setValueSingleCallCount, 0, "Must never call single-cell setValue()");
  assert.equal(patchStats.setValuesCallCount, 2, "Expected exactly 2 batch setValues calls (sync_progress G:H + sync_meta)");

  // Verify metadata columns A..F stayed intact
  assert.equal(progressSheet._grid[2][1], "一");
  assert.equal(progressSheet._grid[2][6], "green");
  assert.equal(progressSheet._grid[3][6], "red");

  // 4. replaceAll
  const replaceRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "replaceAll",
        token: "PIN2026",
        progress: { "1": "white", "2": "white", "3": "green" }
      })
    }
  }).getContent());
  assert.equal(replaceRes.ok, true);
  assert.equal(replaceRes.revision, 3);
  assert.deepEqual(replaceRes.counts, { green: 1, red: 0, white: 2 });

  // 5. Verify locks released and protected tabs completely untouched
  const finalStats = getStats();
  assert.equal(finalStats.lockAcquiredCount, finalStats.lockReleasedCount);
  assert.equal(sheets.get("Sheet1")._getMutated(), false);
  assert.equal(sheets.get("tổng hợp")._getMutated(), false);
  assert.deepEqual(sheets.get("Sheet1")._grid, [["Original", "Data"]]);
  assert.deepEqual(sheets.get("tổng hợp")._grid, [["Tổng hợp", "Gốc"]]);
});

test("Code.gs reads SYNC_PIN strictly from ScriptProperties with no hardcoded fallback and honors dynamic rotation", () => {
  const { sandbox, setSyncPin } = createMockGasEnv({ syncPin: null });

  for (const emptyProp of [null, "", "   "]) {
    setSyncPin(emptyProp);
    for (const candidate of [undefined, null, "", "TESTPIN123", "1234", "SYNC_PIN"]) {
      const getRes = JSON.parse(sandbox.doGet({
        parameter: { action: "pull", token: candidate }
      }).getContent());
      assert.deepEqual(getRes, { ok: false, error: "UNAUTHORIZED" });

      const postRes = JSON.parse(sandbox.doPost({
        postData: { contents: JSON.stringify({ action: "patch", token: candidate, changes: { "1": "green" } }) }
      }).getContent());
      assert.deepEqual(postRes, { ok: false, error: "UNAUTHORIZED" });
    }
  }

  setSyncPin("PIN_ALPHA");
  assert.equal(
    JSON.parse(sandbox.doGet({ parameter: { action: "pull", token: "PIN_ALPHA" } }).getContent()).ok,
    true
  );
  assert.deepEqual(
    JSON.parse(sandbox.doGet({ parameter: { action: "pull", token: "PIN_BETA" } }).getContent()),
    { ok: false, error: "UNAUTHORIZED" }
  );

  setSyncPin("PIN_BETA");
  assert.deepEqual(
    JSON.parse(sandbox.doGet({ parameter: { action: "pull", token: "PIN_ALPHA" } }).getContent()),
    { ok: false, error: "UNAUTHORIZED" }
  );
  assert.equal(
    JSON.parse(sandbox.doGet({ parameter: { action: "pull", token: "PIN_BETA" } }).getContent()).ok,
    true
  );
  assert.deepEqual(
    JSON.parse(sandbox.doPost({
      postData: { contents: JSON.stringify({ action: "patch", token: "PIN_ALPHA", changes: {} }) }
    }).getContent()),
    { ok: false, error: "UNAUTHORIZED" }
  );
  assert.equal(
    JSON.parse(sandbox.doPost({
      postData: { contents: JSON.stringify({ action: "patch", token: "PIN_BETA", changes: {} }) }
    }).getContent()).ok,
    true
  );
});

test("Code.gs doPost parses JSON, authenticates, and validates action before acquiring ScriptLock", () => {
  const { sandbox, getStats } = createMockGasEnv({ syncPin: "SECRET" });

  const badJson = JSON.parse(sandbox.doPost({
    postData: { contents: "{not-valid-json" }
  }).getContent());
  assert.deepEqual(badJson, { ok: false, error: "INVALID_JSON" });

  const arrayBody = JSON.parse(sandbox.doPost({
    postData: { contents: "[]" }
  }).getContent());
  assert.deepEqual(arrayBody, { ok: false, error: "UNAUTHORIZED" });

  const wrongToken = JSON.parse(sandbox.doPost({
    postData: { contents: JSON.stringify({ action: "patch", token: "NOPE", changes: {} }) }
  }).getContent());
  assert.deepEqual(wrongToken, { ok: false, error: "UNAUTHORIZED" });

  const badAction = JSON.parse(sandbox.doPost({
    postData: { contents: JSON.stringify({ action: "dropDatabase", token: "SECRET" }) }
  }).getContent());
  assert.deepEqual(badAction, { ok: false, error: "INVALID_ACTION" });

  const stats = getStats();
  assert.equal(stats.lockAcquiredCount, 0);
  assert.equal(stats.lockReleasedCount, 0);
});

test("Code.gs rejects prototype-inherited status names and array prefs across all handlers", () => {
  const { sandbox, sheets } = createMockGasEnv({ syncPin: "PIN99" });

  const seedRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "seedInitial",
        token: "PIN99",
        rows: [
          { id: 1, trad: "零", simp: "零", pinyin: "líng", meaning: "0", lesson: "L1", status: "green" },
          { id: 2, trad: "一", simp: "一", pinyin: "yī", meaning: "1", lesson: "L1", status: "toString" },
          { id: 3, trad: "二", simp: "二", pinyin: "èr", meaning: "2", lesson: "L1", status: "constructor" }
        ],
        prefs: ["not", "a", "plain", "object"]
      })
    }
  }).getContent());
  assert.equal(seedRes.ok, true);
  assert.deepEqual(seedRes.counts, { green: 1, red: 0, white: 2 });

  const savePrefsRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "patch",
        token: "PIN99",
        changes: {},
        prefs: { showPinyin: false, selectedLessons: ["L1"] }
      })
    }
  }).getContent());
  assert.equal(savePrefsRes.ok, true);

  const patchRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "patch",
        token: "PIN99",
        changes: { "1": "toString", "2": "constructor" },
        prefs: ["bad-array-prefs"]
      })
    }
  }).getContent());
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.updatedCount, 0);

  const replaceRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "replaceAll",
        token: "PIN99",
        progress: { "1": "toString", "2": "red" },
        prefs: ["bad-array-prefs"]
      })
    }
  }).getContent());
  assert.equal(replaceRes.ok, true);
  assert.deepEqual(replaceRes.counts, { green: 1, red: 1, white: 1 });

  // Inject a corrupted status into sheet directly to test readProgressMap_
  sheets.get("sync_progress")._grid[3][6] = "toString";
  const pullRes = JSON.parse(sandbox.doGet({
    parameter: { action: "pull", token: "PIN99" }
  }).getContent());
  assert.equal(pullRes.ok, true);
  assert.deepEqual(pullRes.progress, { "1": "green", "2": "red" });
  assert.deepEqual(pullRes.counts, { green: 1, red: 1, white: 0 });
  assert.deepEqual(pullRes.prefs, { showPinyin: false, selectedLessons: ["L1"] });
});

test("setupSyncSheets re-applies full-row conditional formatting on existing sync_progress without touching data or protected tabs", () => {
  const { sandbox, sheets, getStats, resetCounts } = createMockGasEnv({ syncPin: "PIN2026" });

  // Seed initial data so sync_progress and sync_meta already exist
  const seedRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "seedInitial",
        token: "PIN2026",
        rows: [
          { id: 1, trad: "零", simp: "零", pinyin: "líng", meaning: "0", lesson: "L1", status: "green" },
          { id: 2, trad: "一", simp: "一", pinyin: "yī", meaning: "1", lesson: "L1", status: "red" }
        ]
      })
    }
  }).getContent());
  assert.equal(seedRes.ok, true);

  const progressSheet = sheets.get("sync_progress");
  const snapshotBefore = progressSheet._grid.map(row => [...row]);

  // Simulate legacy single-column G2:G1000 rules on an existing sheet
  progressSheet.setConditionalFormatRules([
    { text: "green", bg: "#dcfce7", fg: "#15803d", ranges: [{ _a1: "G2:G1000", _sheet: "sync_progress" }] }
  ]);
  resetCounts();

  const setupRes = sandbox.setupSyncSheets();
  assert.equal(setupRes.ok, true);
  assert.equal(setupRes.progressSheet, "sync_progress");
  assert.equal(setupRes.metaSheet, "sync_meta");

  // Full-row rules are re-applied cleanly
  assert.deepEqual(progressSheet._getCfRules(), [
    {
      formula: '=$G2="green"',
      bg: "#dcfce7",
      fg: "#15803d",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$G2="red"',
      bg: "#fee2e2",
      fg: "#b91c1c",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$G2="white"',
      bg: "#f8fafc",
      fg: "#334155",
      ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }]
    }
  ]);

  // Existing data in sync_progress and protected tabs remain completely untouched
  assert.deepEqual(progressSheet._grid, snapshotBefore);
  assert.equal(getStats().setValuesCallCount, 0);
  assert.equal(getStats().setValueSingleCallCount, 0);
  assert.equal(sheets.get("Sheet1")._getMutated(), false);
  assert.equal(sheets.get("tổng hợp")._getMutated(), false);
  assert.deepEqual(sheets.get("Sheet1")._grid, [["Original", "Data"]]);
  assert.deepEqual(sheets.get("tổng hợp")._grid, [["Tổng hợp", "Gốc"]]);
});
