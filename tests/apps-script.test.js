"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const codeGsPath = path.resolve(__dirname, "../apps-script/Code.gs");
const codeGsSource = fs.readFileSync(codeGsPath, "utf8");

function createMockGasEnv({ syncPin = "TESTPIN123", initialSheets = null } = {}) {
  let currentSyncPin = syncPin;
  const sheets = new Map();
  let lockAcquiredCount = 0;
  let lockReleasedCount = 0;
  let setValuesCallCount = 0;
  let setValueSingleCallCount = 0;
  let deleteColumnCallCount = 0;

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
      getLastColumn() {
        let maxCol = 0;
        for (let r = 0; r < grid.length; r++) {
          for (let c = grid[r].length - 1; c >= maxCol; c--) {
            if (grid[r][c] !== "" && grid[r][c] !== null && grid[r][c] !== undefined) {
              maxCol = c + 1;
              break;
            }
          }
        }
        return maxCol;
      },
      deleteColumn(colPosition) {
        if (protectedFlag) throw new Error(`Protected sheet ${name} was mutated!`);
        if (!Number.isInteger(colPosition) || colPosition < 1) {
          throw new Error(`Invalid column position: ${colPosition}`);
        }
        mutated = true;
        deleteColumnCallCount++;
        const idx = colPosition - 1;
        for (let r = 0; r < grid.length; r++) {
          if (grid[r].length > idx) {
            grid[r].splice(idx, 1);
          }
        }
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
        if (numRows < 1 || numCols < 1) {
          throw new Error(`Invalid range size: ${numRows}x${numCols}`);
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

  if (initialSheets && typeof initialSheets === "object") {
    for (const [sheetName, grid] of Object.entries(initialSheets)) {
      sheets.set(sheetName, makeSheet(sheetName, grid, false));
    }
  }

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
      setValueSingleCallCount,
      deleteColumnCallCount
    }),
    resetCounts: () => {
      setValuesCallCount = 0;
      setValueSingleCallCount = 0;
      deleteColumnCallCount = 0;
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
  assert.deepEqual(progressSheet._grid[0], ["id", "trad", "pinyin", "meaning", "lesson", "status", "updated_at"]);
  assert.equal(progressSheet._grid[1].length, 7);
  assert.equal(progressSheet._grid[1][2], "líng");
  assert.equal(progressSheet._grid[1][5], "green");
  assert.equal(progressSheet._getFrozenRows(), 1);
  assert.deepEqual(progressSheet._getCfRules(), [
    {
      formula: '=$F2="green"',
      bg: "#dcfce7",
      fg: "#15803d",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="red"',
      bg: "#fee2e2",
      fg: "#b91c1c",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="white"',
      bg: "#f8fafc",
      fg: "#334155",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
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
  assert.equal(patchStats.setValuesCallCount, 2, "Expected exactly 2 batch setValues calls (sync_progress F:G + sync_meta)");

  // Verify metadata columns A..E stayed intact and status/updated_at updated in F:G
  assert.equal(progressSheet._grid[2][1], "一");
  assert.equal(progressSheet._grid[2][2], "yī");
  assert.equal(progressSheet._grid[2][5], "green");
  assert.equal(progressSheet._grid[3][5], "red");
  assert.equal(typeof progressSheet._grid[2][6], "string");
  assert.ok(progressSheet._grid[2][6].length > 0);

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
  sheets.get("sync_progress")._grid[3][5] = "toString";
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
      formula: '=$F2="green"',
      bg: "#dcfce7",
      fg: "#15803d",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="red"',
      bg: "#fee2e2",
      fg: "#b91c1c",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="white"',
      bg: "#f8fafc",
      fg: "#334155",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    }
  ]);

  // Existing data in sync_progress and protected tabs remain completely untouched
  assert.deepEqual(progressSheet._grid, snapshotBefore);
  assert.equal(getStats().setValuesCallCount, 0);
  assert.equal(getStats().setValueSingleCallCount, 0);
  assert.equal(getStats().deleteColumnCallCount, 0);
  assert.equal(sheets.get("Sheet1")._getMutated(), false);
  assert.equal(sheets.get("tổng hợp")._getMutated(), false);
  assert.deepEqual(sheets.get("Sheet1")._grid, [["Original", "Data"]]);
  assert.deepEqual(sheets.get("tổng hợp")._grid, [["Tổng hợp", "Gốc"]]);
});

function evaluateSheetConditionalFormatting(grid, rules) {
  function colToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx;
  }

  function parseA1Range(a1) {
    const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(a1);
    if (!m) throw new Error(`Unsupported A1 range: ${a1}`);
    return {
      startCol: colToIndex(m[1]),
      startRow: Number(m[2]),
      endCol: colToIndex(m[3]),
      endRow: Number(m[4])
    };
  }

  return function styleForCell(row1Based, col1Based) {
    for (const rule of rules) {
      for (const range of rule.ranges || []) {
        const bounds = parseA1Range(range._a1);
        if (
          row1Based < bounds.startRow || row1Based > bounds.endRow ||
          col1Based < bounds.startCol || col1Based > bounds.endCol
        ) {
          continue;
        }
        if (typeof rule.formula === "string") {
          const fm = /^=(\$?)([A-Z]+)(\$?)(\d+)="([^"]*)"$/.exec(rule.formula);
          if (!fm) throw new Error(`Unsupported formula: ${rule.formula}`);
          const colLocked = fm[1] === "$";
          const refColBase = colToIndex(fm[2]);
          const rowLocked = fm[3] === "$";
          const refRowBase = Number(fm[4]);
          const expectedText = fm[5];

          const targetCol = colLocked ? refColBase : refColBase + (col1Based - bounds.startCol);
          const targetRow = rowLocked ? refRowBase : refRowBase + (row1Based - bounds.startRow);
          const cellVal = (grid[targetRow - 1] && grid[targetRow - 1][targetCol - 1] !== undefined)
            ? String(grid[targetRow - 1][targetCol - 1])
            : "";
          if (cellVal === expectedText) {
            return { bg: rule.bg, fg: rule.fg };
          }
        } else if (typeof rule.text === "string") {
          const cellVal = (grid[row1Based - 1] && grid[row1Based - 1][col1Based - 1] !== undefined)
            ? String(grid[row1Based - 1][col1Based - 1])
            : "";
          if (cellVal === rule.text) {
            return { bg: rule.bg, fg: rule.fg };
          }
        }
      }
    }
    return null;
  };
}

test("full-row conditional formatting colors columns A..G by $F status and handles fresh, oversized (>1000 rows), and repeated setupSyncSheets calls", () => {
  // 1. Fresh workbook: setupSyncSheets creates sync_progress & sync_meta with exactly 3 non-duplicated rules
  const freshEnv = createMockGasEnv({ syncPin: "PIN2026" });
  const freshRes = freshEnv.sandbox.setupSyncSheets();
  assert.equal(freshRes.ok, true);
  assert.equal(freshEnv.sheets.get("sync_progress")._getCfRules().length, 3);
  assert.deepEqual(
    freshEnv.sheets.get("sync_progress")._grid[0],
    ["id", "trad", "pinyin", "meaning", "lesson", "status", "updated_at"]
  );
  assert.equal(freshEnv.sheets.get("Sheet1")._getMutated(), false);
  assert.equal(freshEnv.sheets.get("tổng hợp")._getMutated(), false);

  // 2. Oversized existing sheet (>1000 rows) + stale/duplicate rules + repeated setupSyncSheets calls
  const bigEnv = createMockGasEnv({ syncPin: "PIN2026" });
  const statuses = ["green", "red", "white"];
  const bigRows = [];
  for (let i = 1; i <= 1050; i++) {
    bigRows.push({
      id: i,
      trad: `字${i}`,
      pinyin: `zì${i}`,
      meaning: `word ${i}`,
      lesson: "L1",
      status: statuses[(i - 1) % 3]
    });
  }
  const seedRes = JSON.parse(bigEnv.sandbox.doPost({
    postData: { contents: JSON.stringify({ action: "seedInitial", token: "PIN2026", rows: bigRows }) }
  }).getContent());
  assert.equal(seedRes.ok, true);

  const progressSheet = bigEnv.sheets.get("sync_progress");
  const metaSheet = bigEnv.sheets.get("sync_meta");
  const progressSnapshot = progressSheet._grid.map(r => [...r]);
  const metaSnapshot = metaSheet._grid.map(r => [...r]);

  // Inject multiple stale rules before calling setupSyncSheets twice
  progressSheet.setConditionalFormatRules([
    { text: "green", bg: "#00ff00", fg: "#000000", ranges: [{ _a1: "G2:G1000", _sheet: "sync_progress" }] },
    { text: "red", bg: "#ff0000", fg: "#000000", ranges: [{ _a1: "G2:G500", _sheet: "sync_progress" }] }
  ]);
  bigEnv.resetCounts();

  bigEnv.sandbox.setupSyncSheets();
  bigEnv.sandbox.setupSyncSheets();

  const rules = progressSheet._getCfRules();
  assert.equal(rules.length, 3);
  for (const r of rules) {
    assert.deepEqual(r.ranges, [{ _a1: "A2:G1051", _sheet: "sync_progress" }]);
  }

  // Zero cell writes and identical data across all tabs
  assert.equal(bigEnv.getStats().setValuesCallCount, 0);
  assert.equal(bigEnv.getStats().setValueSingleCallCount, 0);
  assert.equal(bigEnv.getStats().deleteColumnCallCount, 0);
  assert.deepEqual(progressSheet._grid, progressSnapshot);
  assert.deepEqual(metaSheet._grid, metaSnapshot);
  assert.equal(bigEnv.sheets.get("Sheet1")._getMutated(), false);
  assert.equal(bigEnv.sheets.get("tổng hợp")._getMutated(), false);

  // Independent Google Sheets conditional formatting evaluation oracle
  const styleAt = evaluateSheetConditionalFormatting(progressSheet._grid, rules);
  // Header row 1 must not be colored
  for (let col = 1; col <= 7; col++) {
    assert.equal(styleAt(1, col), null, `Header col ${col} should stay uncolored`);
  }
  // Row 2 (green), Row 3 (red), Row 4 (white), and Row 1051 (white) must color ALL columns A..G, not column H
  const expectedByRow = [
    [2, { bg: "#dcfce7", fg: "#15803d" }],
    [3, { bg: "#fee2e2", fg: "#b91c1c" }],
    [4, { bg: "#f8fafc", fg: "#334155" }],
    [1051, { bg: "#f8fafc", fg: "#334155" }]
  ];
  for (const [rowNum, expectedStyle] of expectedByRow) {
    for (let col = 1; col <= 7; col++) {
      assert.deepEqual(styleAt(rowNum, col), expectedStyle, `Row ${rowNum} col ${col} mismatch`);
    }
    assert.equal(styleAt(rowNum, 8), null, `Row ${rowNum} col H must stay uncolored`);
  }
  // Row 1052 (outside range / blank) must stay uncolored
  assert.equal(styleAt(1052, 1), null);
  assert.equal(styleAt(1052, 6), null);
});

test("migrateLegacySimpColumn_ drops legacy simp column (C) via setupSyncSheets, preserves all progress, is idempotent, and never touches Sheet1 or tổng hợp", () => {
  const legacyProgressGrid = [
    ["id", "trad", "simp", "pinyin", "meaning", "lesson", "status", "updated_at"],
    [1, "學習", "学习", "xuéxí", "học tập", "第一課", "green", "2026-01-10T01:00:00.000Z"],
    [2, "繁體", "繁体", "fántǐ", "phồn thể", "第一課", "red", "2026-01-10T02:00:00.000Z"],
    [3, "華語", "华语", "huáyǔ", "Hoa ngữ", "第二課", "white", "2026-01-10T03:00:00.000Z"]
  ];
  const legacyMetaGrid = [
    ["key", "value"],
    ["revision", "5"],
    ["updatedAt", "2026-01-10T03:00:00.000Z"],
    ["prefs_json", JSON.stringify({ showPinyin: true, selectedLessons: ["第一課"] })]
  ];

  const { sandbox, sheets, getStats, resetCounts } = createMockGasEnv({
    syncPin: "PIN2026",
    initialSheets: {
      sync_progress: legacyProgressGrid,
      sync_meta: legacyMetaGrid
    }
  });

  const progressSheet = sheets.get("sync_progress");
  // Simulate legacy 8-column A2:H / $G2 conditional formatting before migration
  progressSheet.setConditionalFormatRules([
    { formula: '=$G2="green"', bg: "#dcfce7", fg: "#15803d", ranges: [{ _a1: "A2:H1000", _sheet: "sync_progress" }] }
  ]);
  resetCounts();

  // 1. Run setupSyncSheets() -> should delete col C (simp) and apply A2:G / $F2 rules
  const setupRes = sandbox.setupSyncSheets();
  assert.equal(setupRes.ok, true);
  assert.equal(getStats().deleteColumnCallCount, 1);

  assert.deepEqual(progressSheet._grid, [
    ["id", "trad", "pinyin", "meaning", "lesson", "status", "updated_at"],
    [1, "學習", "xuéxí", "học tập", "第一課", "green", "2026-01-10T01:00:00.000Z"],
    [2, "繁體", "fántǐ", "phồn thể", "第一課", "red", "2026-01-10T02:00:00.000Z"],
    [3, "華語", "huáyǔ", "Hoa ngữ", "第二課", "white", "2026-01-10T03:00:00.000Z"]
  ]);

  const rules = progressSheet._getCfRules();
  assert.deepEqual(rules, [
    {
      formula: '=$F2="green"',
      bg: "#dcfce7",
      fg: "#15803d",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="red"',
      bg: "#fee2e2",
      fg: "#b91c1c",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    },
    {
      formula: '=$F2="white"',
      bg: "#f8fafc",
      fg: "#334155",
      ranges: [{ _a1: "A2:G1000", _sheet: "sync_progress" }]
    }
  ]);

  const styleAt = evaluateSheetConditionalFormatting(progressSheet._grid, rules);
  for (let col = 1; col <= 7; col++) {
    assert.deepEqual(styleAt(2, col), { bg: "#dcfce7", fg: "#15803d" });
    assert.deepEqual(styleAt(3, col), { bg: "#fee2e2", fg: "#b91c1c" });
    assert.deepEqual(styleAt(4, col), { bg: "#f8fafc", fg: "#334155" });
  }
  assert.equal(styleAt(2, 8), null);

  // 2. Second setupSyncSheets() call must be completely idempotent (0 deleteColumn calls)
  const migratedSnapshot = progressSheet._grid.map(row => [...row]);
  resetCounts();
  const secondSetupRes = sandbox.setupSyncSheets();
  assert.equal(secondSetupRes.ok, true);
  assert.equal(getStats().deleteColumnCallCount, 0);
  assert.equal(getStats().setValuesCallCount, 0);
  assert.deepEqual(progressSheet._grid, migratedSnapshot);

  // 3. doGet pull returns all preserved progress and counts intact
  resetCounts();
  const pullRes = JSON.parse(sandbox.doGet({
    parameter: { action: "pull", token: "PIN2026" }
  }).getContent());
  assert.equal(pullRes.ok, true);
  assert.equal(pullRes.revision, 5);
  assert.deepEqual(pullRes.progress, { "1": "green", "2": "red", "3": "white" });
  assert.deepEqual(pullRes.counts, { green: 1, red: 1, white: 1 });
  assert.deepEqual(pullRes.prefs, { showPinyin: true, selectedLessons: ["第一課"] });
  assert.equal(getStats().deleteColumnCallCount, 0);

  // 4. doPost patch updates status at column F (index 5) and updated_at at column G (index 6)
  resetCounts();
  const patchRes = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "patch",
        token: "PIN2026",
        changes: { "2": "green" }
      })
    }
  }).getContent());
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.revision, 6);
  assert.equal(patchRes.updatedCount, 1);
  assert.equal(getStats().deleteColumnCallCount, 0);
  assert.equal(progressSheet._grid[2][1], "繁體");
  assert.equal(progressSheet._grid[2][2], "fántǐ");
  assert.equal(progressSheet._grid[2][5], "green");
  assert.notEqual(progressSheet._grid[2][6], "2026-01-10T02:00:00.000Z");
  // Unchanged row keeps original timestamp and status
  assert.equal(progressSheet._grid[1][5], "green");
  assert.equal(progressSheet._grid[1][6], "2026-01-10T01:00:00.000Z");

  // 5. Protected user tabs never touched
  assert.equal(sheets.get("Sheet1")._getMutated(), false);
  assert.equal(sheets.get("tổng hợp")._getMutated(), false);
  assert.deepEqual(sheets.get("Sheet1")._grid, [["Original", "Data"]]);
  assert.deepEqual(sheets.get("tổng hợp")._grid, [["Tổng hợp", "Gốc"]]);
});

test("doGet and doPost auto-migrate legacy 8-column sync_progress on first request and handle empty sheets safely", () => {
  // A. Direct doGet on legacy 8-column sheet
  const getEnv = createMockGasEnv({
    syncPin: "PIN2026",
    initialSheets: {
      sync_progress: [
        ["id", "trad", "simp", "pinyin", "meaning", "lesson", "status", "updated_at"],
        [10, "臺灣", "台湾", "Táiwān", "Đài Loan", "第一課", "green", "2026-02-01T00:00:00.000Z"],
        [11, "老師", "老师", "lǎoshī", "giáo viên", "第一課", "red", "2026-02-01T00:00:00.000Z"]
      ],
      sync_meta: [
        ["key", "value"],
        ["revision", "2"],
        ["updatedAt", "2026-02-01T00:00:00.000Z"],
        ["prefs_json", "{}"]
      ]
    }
  });
  const pull1 = JSON.parse(getEnv.sandbox.doGet({
    parameter: { action: "pull", token: "PIN2026" }
  }).getContent());
  assert.equal(pull1.ok, true);
  assert.deepEqual(pull1.progress, { "10": "green", "11": "red" });
  assert.deepEqual(pull1.counts, { green: 1, red: 1, white: 0 });
  assert.equal(getEnv.getStats().deleteColumnCallCount, 1);
  assert.equal(getEnv.getStats().lockAcquiredCount, 1);
  assert.equal(getEnv.getStats().lockReleasedCount, 1);
  assert.deepEqual(getEnv.sheets.get("sync_progress")._grid[0], ["id", "trad", "pinyin", "meaning", "lesson", "status", "updated_at"]);
  assert.equal(getEnv.sheets.get("sync_progress")._getCfRules()[0].formula, '=$F2="green"');
  assert.deepEqual(getEnv.sheets.get("sync_progress")._getCfRules()[0].ranges, [{ _a1: "A2:G1000", _sheet: "sync_progress" }]);

  // Second doGet is a no-op for migration (no lock or column deletion)
  getEnv.resetCounts();
  const pull2 = JSON.parse(getEnv.sandbox.doGet({
    parameter: { action: "pull", token: "PIN2026" }
  }).getContent());
  assert.equal(pull2.ok, true);
  assert.equal(getEnv.getStats().deleteColumnCallCount, 0);
  assert.equal(getEnv.getStats().lockAcquiredCount, 1);
  assert.equal(getEnv.getStats().lockReleasedCount, 1);
  assert.equal(getEnv.sheets.get("Sheet1")._getMutated(), false);
  assert.equal(getEnv.sheets.get("tổng hợp")._getMutated(), false);

  // B. Direct doPost patch on legacy 8-column sheet (reuses doPost's single ScriptLock)
  const postEnv = createMockGasEnv({
    syncPin: "PIN2026",
    initialSheets: {
      sync_progress: [
        ["id", "trad", "simp", "pinyin", "meaning", "lesson", "status", "updated_at"],
        [10, "臺灣", "台湾", "Táiwān", "Đài Loan", "第一課", "white", "2026-02-01T00:00:00.000Z"]
      ],
      sync_meta: [
        ["key", "value"],
        ["revision", "2"],
        ["updatedAt", "2026-02-01T00:00:00.000Z"],
        ["prefs_json", "{}"]
      ]
    }
  });
  const patchRes = JSON.parse(postEnv.sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        action: "patch",
        token: "PIN2026",
        changes: { "10": "green" }
      })
    }
  }).getContent());
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.updatedCount, 1);
  assert.equal(postEnv.getStats().deleteColumnCallCount, 1);
  assert.equal(postEnv.getStats().lockAcquiredCount, 1);
  assert.equal(postEnv.getStats().lockReleasedCount, 1);
  assert.equal(postEnv.sheets.get("sync_progress")._grid[1][2], "Táiwān");
  assert.equal(postEnv.sheets.get("sync_progress")._grid[1][5], "green");
  assert.equal(postEnv.sheets.get("Sheet1")._getMutated(), false);
  assert.equal(postEnv.sheets.get("tổng hợp")._getMutated(), false);

  // C. Empty existing sync_progress sheet does not throw
  const emptyEnv = createMockGasEnv({
    syncPin: "PIN2026",
    initialSheets: { sync_progress: [] }
  });
  assert.equal(emptyEnv.sandbox.setupSyncSheets().ok, true);
  const emptyPull = JSON.parse(emptyEnv.sandbox.doGet({
    parameter: { action: "pull", token: "PIN2026" }
  }).getContent());
  assert.equal(emptyPull.ok, true);
  assert.deepEqual(emptyPull.progress, {});
  assert.equal(emptyEnv.getStats().deleteColumnCallCount, 0);
});
