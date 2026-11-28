/**
 * 時代華語 1 — Cloud Sync Backend (Google Apps Script)
 *
 * Security:
 * - Set Script Property `SYNC_PIN` in Project Settings -> Script Properties.
 * - Never hardcode secrets in this file.
 *
 * Sheet Safety Contract:
 * - ONLY reads/writes exact tabs `sync_progress` and `sync_meta`.
 * - NEVER touches, modifies, renames, clears, or deletes `Sheet1` or `tổng hợp`.
 */

const SPREADSHEET_ID = '1SfqEYyOOkPfxHsD3fYb5qnNR-Da7D5wPFJ3t-fqnzcg';
const SYNC_PROGRESS_SHEET = 'sync_progress';
const SYNC_META_SHEET = 'sync_meta';
const PROGRESS_HEADERS = ['id', 'trad', 'pinyin', 'meaning', 'lesson', 'status', 'updated_at'];
const ID_COL_INDEX = 0;         // 1-based col 1 (A)
const STATUS_COL_INDEX = 5;     // 1-based col 6 (F)
const UPDATED_AT_COL_INDEX = 6; // 1-based col 7 (G)
const STATUS_COL_NUM = STATUS_COL_INDEX + 1;
const LEGACY_SIMP_COL_INDEX = 2;   // Legacy 8-column schema col 3 (C)
const LEGACY_SIMP_COL_NUM = LEGACY_SIMP_COL_INDEX + 1;
const LEGACY_STATUS_COL_INDEX = 6; // Legacy 8-column schema col 7 (G)
const META_HEADERS = ['key', 'value'];
const VALID_STATUSES = { green: true, red: true, white: true };

/**
 * Parameterless helper you can run from the Apps Script Editor
 * to create/verify `sync_progress` and `sync_meta`, migrate a legacy
 * 8-column `sync_progress` sheet (dropping `simp`), and re-apply
 * full-row conditional formatting without touching other tabs.
 */
function setupSyncSheets() {
  const ss = getSpreadsheet_();
  const { progressSheet, metaSheet } = ensureSyncSheets_(ss);
  applyProgressFormatting_(progressSheet);
  return {
    ok: true,
    progressSheet: progressSheet.getName(),
    metaSheet: metaSheet.getName(),
    allSheets: ss.getSheets().map(function (s) { return s.getName(); })
  };
}

/**
 * GET ?action=pull&token=<SYNC_PIN>
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (!isAuthorized_(params.token)) {
      return jsonResponse_({ ok: false, error: 'UNAUTHORIZED' });
    }

    const action = params.action || 'pull';
    if (action !== 'pull') {
      return jsonResponse_({ ok: false, error: 'INVALID_ACTION' });
    }

    const ss = getSpreadsheet_();
    const { progressSheet, metaSheet } = ensureSyncSheets_(ss);

    const progressData = readProgressMap_(progressSheet);
    const meta = readMeta_(metaSheet);

    return jsonResponse_({
      ok: true,
      revision: meta.revision,
      updatedAt: meta.updatedAt,
      prefs: meta.prefs,
      progress: progressData.progress,
      counts: progressData.counts
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'SERVER_ERROR',
      message: String(err && err.message ? err.message : err)
    });
  }
}

/**
 * POST text/plain;charset=utf-8 JSON body:
 * - { action: 'patch', token, changes: { "12": "green", ... }, prefs?: {...} }
 * - { action: 'replaceAll', token, progress: { "1": "green", ... }, prefs?: {...} }
 * - { action: 'seedInitial', token, rows: [{id, trad, pinyin, meaning, lesson, status}], prefs?: {...} }
 */
function doPost(e) {
  let lock = null;
  let lockAcquired = false;
  try {
    const rawBody = (e && e.postData && typeof e.postData.contents === 'string') ? e.postData.contents : '';
    let payload;
    try {
      payload = JSON.parse(rawBody || '{}');
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'INVALID_JSON' });
    }

    if (!isPlainObject_(payload) || !isAuthorized_(payload.token)) {
      return jsonResponse_({ ok: false, error: 'UNAUTHORIZED' });
    }

    const action = payload.action;
    if (action !== 'patch' && action !== 'replaceAll' && action !== 'seedInitial') {
      return jsonResponse_({ ok: false, error: 'INVALID_ACTION' });
    }

    lock = LockService.getScriptLock();
    lock.waitLock(10000);
    lockAcquired = true;

    const ss = getSpreadsheet_();
    const { progressSheet, metaSheet } = ensureSyncSheets_(ss, true);

    if (action === 'patch') {
      return jsonResponse_(handlePatch_(progressSheet, metaSheet, payload));
    }
    if (action === 'replaceAll') {
      return jsonResponse_(handleReplaceAll_(progressSheet, metaSheet, payload));
    }
    return jsonResponse_(handleSeedInitial_(ss, progressSheet, metaSheet, payload));
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'SERVER_ERROR',
      message: String(err && err.message ? err.message : err)
    });
  } finally {
    if (lockAcquired && lock) {
      lock.releaseLock();
    }
  }
}

function isValidStatus_(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(VALID_STATUSES, value);
}

function isPlainObject_(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function getSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function isAuthorized_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('SYNC_PIN');
  if (!expected || typeof expected !== 'string' || !expected.trim()) {
    return false;
  }
  if (typeof token !== 'string' || !token) {
    return false;
  }
  const a = expected.trim();
  const b = token.trim();
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isLegacySimpSchema_(progressSheet) {
  const lastCol = progressSheet.getLastColumn();
  if (lastCol < LEGACY_STATUS_COL_INDEX + 1 || progressSheet.getLastRow() < 1) {
    return false;
  }
  const headerCount = Math.min(8, lastCol);
  const headers = progressSheet.getRange(1, 1, 1, headerCount).getValues()[0];
  return (
    String(headers[LEGACY_SIMP_COL_INDEX] || '').trim() === 'simp' &&
    String(headers[LEGACY_STATUS_COL_INDEX] || '').trim() === 'status'
  );
}

function migrateLegacySimpColumn_(progressSheet, alreadyLocked) {
  if (!isLegacySimpSchema_(progressSheet)) {
    return false;
  }

  if (alreadyLocked) {
    progressSheet.deleteColumn(LEGACY_SIMP_COL_NUM);
    applyProgressFormatting_(progressSheet);
    return true;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    // Re-check under ScriptLock so concurrent doGet/setup calls never delete twice
    if (!isLegacySimpSchema_(progressSheet)) {
      return false;
    }
    progressSheet.deleteColumn(LEGACY_SIMP_COL_NUM);
    applyProgressFormatting_(progressSheet);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function ensureSyncSheets_(ss, alreadyLocked) {
  let progressSheet = ss.getSheetByName(SYNC_PROGRESS_SHEET);
  if (!progressSheet) {
    progressSheet = ss.insertSheet(SYNC_PROGRESS_SHEET);
    progressSheet.getRange(1, 1, 1, PROGRESS_HEADERS.length).setValues([PROGRESS_HEADERS]);
    applyProgressFormatting_(progressSheet);
  } else {
    migrateLegacySimpColumn_(progressSheet, Boolean(alreadyLocked));
  }

  let metaSheet = ss.getSheetByName(SYNC_META_SHEET);
  if (!metaSheet) {
    metaSheet = ss.insertSheet(SYNC_META_SHEET);
    const nowIso = new Date().toISOString();
    metaSheet.getRange(1, 1, 4, 2).setValues([
      META_HEADERS,
      ['revision', '0'],
      ['updatedAt', nowIso],
      ['prefs_json', '{}']
    ]);
    metaSheet.setFrozenRows(1);
    metaSheet.getRange(1, 1, 1, 2).setFontWeight('bold');
  }

  return { progressSheet: progressSheet, metaSheet: metaSheet };
}

function applyProgressFormatting_(progressSheet) {
  progressSheet.setFrozenRows(1);
  progressSheet.getRange(1, 1, 1, PROGRESS_HEADERS.length).setFontWeight('bold');

  const lastRow = Math.max(1000, progressSheet.getLastRow());
  const rowRange = progressSheet.getRange('A2:G' + lastRow);
  const rules = [
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$F2="green"')
      .setBackground('#dcfce7')
      .setFontColor('#15803d')
      .setRanges([rowRange])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$F2="red"')
      .setBackground('#fee2e2')
      .setFontColor('#b91c1c')
      .setRanges([rowRange])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$F2="white"')
      .setBackground('#f8fafc')
      .setFontColor('#334155')
      .setRanges([rowRange])
      .build()
  ];
  progressSheet.setConditionalFormatRules(rules);
}

function readProgressMap_(progressSheet) {
  const lastRow = progressSheet.getLastRow();
  const progress = {};
  const counts = { green: 0, red: 0, white: 0 };

  if (lastRow <= 1) {
    return { progress: progress, counts: counts };
  }

  // Single batch read of all rows
  const values = progressSheet.getRange(2, 1, lastRow - 1, PROGRESS_HEADERS.length).getValues();
  for (let i = 0; i < values.length; i++) {
    const id = String(values[i][ID_COL_INDEX]).trim();
    const st = String(values[i][STATUS_COL_INDEX]).trim();
    if (id && isValidStatus_(st)) {
      progress[id] = st;
      counts[st]++;
    }
  }

  return { progress: progress, counts: counts };
}

function readMeta_(metaSheet) {
  const lastRow = metaSheet.getLastRow();
  const map = Object.create(null);
  if (lastRow > 1) {
    const values = metaSheet.getRange(2, 1, lastRow - 1, 2).getValues();
    for (let i = 0; i < values.length; i++) {
      const k = String(values[i][0]).trim();
      if (k) map[k] = values[i][1];
    }
  }

  const revision = parseInt(map.revision, 10);
  let prefs = {};
  if (map.prefs_json && typeof map.prefs_json === 'string') {
    try {
      const parsed = JSON.parse(map.prefs_json);
      if (isPlainObject_(parsed)) prefs = parsed;
    } catch (e) {
      prefs = {};
    }
  }

  return {
    revision: isNaN(revision) ? 0 : revision,
    updatedAt: map.updatedAt ? String(map.updatedAt) : null,
    prefs: prefs
  };
}

function writeMeta_(metaSheet, revision, updatedAt, prefsObj) {
  const rows = [
    META_HEADERS,
    ['revision', String(revision)],
    ['updatedAt', String(updatedAt)],
    ['prefs_json', JSON.stringify(prefsObj || {})]
  ];
  metaSheet.getRange(1, 1, rows.length, 2).setValues(rows);
  metaSheet.setFrozenRows(1);
}

function handlePatch_(progressSheet, metaSheet, payload) {
  const changes = isPlainObject_(payload.changes) ? payload.changes : {};
  const hasPrefs = isPlainObject_(payload.prefs);
  const nowIso = new Date().toISOString();
  const lastRow = progressSheet.getLastRow();
  let updatedCount = 0;

  if (lastRow > 1 && Object.keys(changes).length > 0) {
    const rowCount = lastRow - 1;
    // Read all data once, mutate columns F & G in memory, write back in ONE batch setValues()
    const rows = progressSheet.getRange(2, 1, rowCount, PROGRESS_HEADERS.length).getValues();
    const statusAndTime = new Array(rowCount);

    for (let i = 0; i < rowCount; i++) {
      const id = String(rows[i][ID_COL_INDEX]).trim();
      const curStatus = rows[i][STATUS_COL_INDEX];
      const curTime = rows[i][UPDATED_AT_COL_INDEX];
      const nextStatus = Object.prototype.hasOwnProperty.call(changes, id) ? changes[id] : null;
      if (isValidStatus_(nextStatus)) {
        statusAndTime[i] = [nextStatus, nowIso];
        updatedCount++;
      } else {
        statusAndTime[i] = [curStatus, curTime];
      }
    }

    if (updatedCount > 0) {
      progressSheet.getRange(2, STATUS_COL_NUM, rowCount, 2).setValues(statusAndTime);
    }
  }

  const meta = readMeta_(metaSheet);
  const nextRevision = (updatedCount > 0 || hasPrefs) ? (meta.revision + 1) : meta.revision;
  const nextPrefs = hasPrefs ? payload.prefs : meta.prefs;
  const nextUpdatedAt = (updatedCount > 0 || hasPrefs) ? nowIso : (meta.updatedAt || nowIso);

  if (updatedCount > 0 || hasPrefs) {
    writeMeta_(metaSheet, nextRevision, nextUpdatedAt, nextPrefs);
  }

  return {
    ok: true,
    revision: nextRevision,
    updatedAt: nextUpdatedAt,
    updatedCount: updatedCount
  };
}

function handleReplaceAll_(progressSheet, metaSheet, payload) {
  const incoming = isPlainObject_(payload.progress) ? payload.progress : {};
  const hasPrefs = isPlainObject_(payload.prefs);
  const nowIso = new Date().toISOString();
  const lastRow = progressSheet.getLastRow();
  const counts = { green: 0, red: 0, white: 0 };

  if (lastRow > 1) {
    const rowCount = lastRow - 1;
    const rows = progressSheet.getRange(2, 1, rowCount, PROGRESS_HEADERS.length).getValues();
    const statusAndTime = new Array(rowCount);

    for (let i = 0; i < rowCount; i++) {
      const id = String(rows[i][ID_COL_INDEX]).trim();
      const candidate = Object.prototype.hasOwnProperty.call(incoming, id) ? incoming[id] : null;
      const existing = String(rows[i][STATUS_COL_INDEX]).trim();
      const finalStatus = isValidStatus_(candidate)
        ? candidate
        : (isValidStatus_(existing) ? existing : 'white');
      statusAndTime[i] = [finalStatus, nowIso];
      counts[finalStatus]++;
    }

    progressSheet.getRange(2, STATUS_COL_NUM, rowCount, 2).setValues(statusAndTime);
  }

  const meta = readMeta_(metaSheet);
  const nextRevision = meta.revision + 1;
  const nextPrefs = hasPrefs ? payload.prefs : meta.prefs;
  writeMeta_(metaSheet, nextRevision, nowIso, nextPrefs);

  return {
    ok: true,
    revision: nextRevision,
    updatedAt: nowIso,
    counts: counts
  };
}

function handleSeedInitial_(ss, progressSheet, metaSheet, payload) {
  if (!Array.isArray(payload.rows) || payload.rows.length === 0) {
    return { ok: false, error: 'INVALID_ROWS' };
  }

  const nowIso = new Date().toISOString();
  const counts = { green: 0, red: 0, white: 0 };
  const matrix = [PROGRESS_HEADERS];

  for (let i = 0; i < payload.rows.length; i++) {
    const r = isPlainObject_(payload.rows[i]) ? payload.rows[i] : {};
    const st = isValidStatus_(r.status) ? r.status : 'white';
    counts[st]++;
    matrix.push([
      r.id,
      String(r.trad || ''),
      String(r.pinyin || ''),
      String(r.meaning || ''),
      String(r.lesson || ''),
      st,
      nowIso
    ]);
  }

  const existingLastRow = progressSheet.getLastRow();
  progressSheet.getRange(1, 1, matrix.length, PROGRESS_HEADERS.length).setValues(matrix);
  if (existingLastRow > matrix.length) {
    progressSheet.getRange(matrix.length + 1, 1, existingLastRow - matrix.length, PROGRESS_HEADERS.length).clearContent();
  }
  applyProgressFormatting_(progressSheet);

  const meta = readMeta_(metaSheet);
  const nextRevision = Math.max(1, meta.revision + 1);
  const nextPrefs = isPlainObject_(payload.prefs) ? payload.prefs : meta.prefs;
  writeMeta_(metaSheet, nextRevision, nowIso, nextPrefs);

  const untouchedSheets = ss.getSheets()
    .map(function (s) { return s.getName(); })
    .filter(function (name) { return name !== SYNC_PROGRESS_SHEET && name !== SYNC_META_SHEET; });

  return {
    ok: true,
    revision: nextRevision,
    updatedAt: nowIso,
    rowCount: payload.rows.length,
    counts: counts,
    untouchedSheets: untouchedSheets
  };
}
