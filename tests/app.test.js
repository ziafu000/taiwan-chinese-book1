"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { INITIAL_VOCAB, LESSONS } = require("../data/vocab.js");
const { createSafeStorage, SYNC_STATUS_LABELS } = require("../js/sync.js");

const appJsSource = fs.readFileSync(path.resolve(__dirname, "../js/app.js"), "utf8");

function createAppSandbox(options = {}) {
  const elements = new Map();
  const spoken = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let viewportWidth = options.viewportWidth ?? 1024;

  const doc = {
    activeElement: null,
    body: null,
    documentElement: null,
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  function makeEl(id, extra = {}) {
    const classes = new Set();
    const attrs = new Map();
    const el = {
      id,
      nodeType: 1,
      parentElement: null,
      hidden: false,
      innerHTML: "",
      textContent: "",
      className: "",
      value: "",
      type: "",
      disabled: false,
      title: "",
      style: {},
      dataset: {},
      _display: "block",
      _focusables: [],
      _rect: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      classList: {
        add(...cls) { cls.forEach(c => classes.add(c)); },
        remove(...cls) { cls.forEach(c => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c);
            return true;
          }
          if (force) { classes.add(c); return true; }
          classes.delete(c);
          return false;
        }
      },
      setAttribute(name, val) { attrs.set(name, String(val)); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      getBoundingClientRect() { return el._rect; },
      querySelectorAll() { return el._focusables; },
      contains(target) { return target === el || el._focusables.includes(target); },
      focus() { doc.activeElement = el; },
      ...extra
    };
    return el;
  }

  for (const id of [
    "workspace", "masteryPct", "greenCount", "totalCount",
    "badgeGreen", "badgeRed", "badgeWhite",
    "barGreen", "barRed", "barWhite",
    "globalPinyinBtn", "globalPinyinLabel",
    "lessonPickerWrap", "lessonPickerBtn", "lessonPopover", "lessonPopoverBackdrop",
    "lessonChecklistContainer", "lessonPickerSummary",
    "syncModalBackdrop", "syncPinInput", "syncUrlInput", "togglePinVisBtn",
    "syncStatusBadge", "syncNowBtn", "syncModalStatusText",
    "toast", "typingInput"
  ]) {
    elements.set(id, makeEl(id));
  }

  const bodyEl = makeEl("body");
  const documentElement = { clientWidth: viewportWidth };
  doc.body = bodyEl;
  doc.documentElement = documentElement;

  const storageMap = new Map();
  const safeStorage = createSafeStorage({
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); }
  });

  const queuedChanges = [];
  const fakeCloudSync = {
    onStatusChange() { return () => {}; },
    onRemoteData() { return () => {}; },
    init() { return { bootstrapped: false, configured: false }; },
    queueChange(id, st) { queuedChanges.push({ id, st }); },
    queueChanges() {},
    queuePrefs() {},
    replaceAll() {},
    getConfig() { return { url: "", pin: "", isConfigured: false }; },
    getMeta() { return { revision: 0, updatedAt: null, lastSyncedAt: null }; }
  };

  function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.lang = "";
    this.rate = 1;
    this.voice = null;
  }

  const sandboxWindow = {
    speechSynthesis: {
      cancel() {},
      getVoices() { return []; },
      speak(utter) { spoken.push(utter.text); },
      onvoiceschanged: null
    },
    matchMedia(query) {
      const m = /\(max-width:\s*(\d+)px\)/.exec(query);
      return { matches: m ? viewportWidth <= Number(m[1]) : false, media: query };
    },
    getComputedStyle(el) {
      return {
        display: el && el._display !== undefined ? el._display : "block",
        visibility: "visible"
      };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };

  const sandbox = {
    INITIAL_VOCAB: INITIAL_VOCAB.map(v => ({ ...v })),
    LESSONS: [...LESSONS],
    SafeStorage: safeStorage,
    CloudSync: fakeCloudSync,
    SYNC_STATUS_LABELS,
    window: sandboxWindow,
    SpeechSynthesisUtterance,
    document: doc,
    navigator: {},
    setTimeout(fn) { return 0; },
    clearTimeout() {},
    Date,
    Math,
    JSON,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean
  };

  vm.createContext(sandbox);
  vm.runInContext(appJsSource, sandbox, { filename: "app.js" });

  function dispatchDocumentEvent(type, event) {
    for (const fn of (docListeners.get(type) || [])) fn(event);
  }

  function dispatchWindowEvent(type, event) {
    for (const fn of (winListeners.get(type) || [])) fn(event);
  }

  function setViewportWidth(width) {
    viewportWidth = width;
    documentElement.clientWidth = width;
    dispatchWindowEvent("resize", {});
  }

  return {
    sandbox,
    doc,
    makeEl,
    elements,
    bodyEl,
    spoken,
    queuedChanges,
    dispatchDocumentEvent,
    dispatchWindowEvent,
    setViewportWidth
  };
}

test("normalizeHanziVariants and speakChinese handle mixed-width parentheses such as 裡（面)", () => {
  const { sandbox, spoken } = createAppSandbox();

  const mixedEntries = INITIAL_VOCAB.filter(v => /[（(].*?[）)]/.test(v.trad));
  assert.ok(mixedEntries.some(v => v.id === 269 && v.trad === "裡（面)"));

  const variants269 = sandbox.normalizeHanziVariants("裡（面)");
  assert.ok(variants269.includes("裡"));
  assert.ok(variants269.includes("裡面"));

  const variantsSimp269 = sandbox.normalizeHanziVariants("里（面)");
  assert.ok(variantsSimp269.includes("里"));
  assert.ok(variantsSimp269.includes("里面"));

  for (const id of [269, 270, 271, 272, 273, 274, 373, 465, 636, 637]) {
    const entry = INITIAL_VOCAB.find(v => v.id === id);
    const shortVariants = sandbox.normalizeHanziVariants(entry.trad);
    const hasUnstrippedBracket = shortVariants.some(s => /[（()]/.test(s));
    assert.equal(hasUnstrippedBracket, false, `Entry ${id} (${entry.trad}) left unstripped brackets`);
    assert.ok(shortVariants.length >= 2, `Entry ${id} (${entry.trad}) should accept both full and short forms`);
  }

  sandbox.speakChinese("裡（面)");
  assert.equal(spoken[spoken.length - 1], "裡");
});

test("Typing Mode auto-green shows answered word in feedback and does not skip the next word", () => {
  const { sandbox, elements, queuedChanges } = createAppSandbox();

  sandbox.switchMode("typing");
  const listBefore = sandbox.getFilteredList();
  const firstWord = listBefore[0];
  const secondWord = listBefore[1];
  assert.ok(firstWord && secondWord);
  assert.notEqual(firstWord.status, "green");

  elements.get("typingInput").value = sandbox.normalizeHanziVariants(firstWord.trad)[0];
  sandbox.checkTypingAnswer();

  assert.equal(firstWord.status, "green");
  assert.equal(queuedChanges.length, 1);
  assert.deepEqual(queuedChanges[0], { id: firstWord.id, st: "green" });

  const wsHtmlAfterAnswer = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterAnswer.includes("feedback-box fb-ok"));
  assert.ok(wsHtmlAfterAnswer.includes(firstWord.trad), "Feedback box must display the answered word");
  assert.ok(!wsHtmlAfterAnswer.includes(secondWord.meaning), "Prompt/feedback must not jump prematurely to the next word");

  // Pressing Enter on empty input while feedback.ok is shown advances cleanly to secondWord
  elements.get("typingInput").value = "";
  sandbox.checkTypingAnswer();

  const wsHtmlAfterNext = elements.get("workspace").innerHTML;
  assert.ok(!wsHtmlAfterNext.includes("feedback-box"));
  assert.ok(wsHtmlAfterNext.includes(secondWord.meaning), "Must land on the next word without skipping it");
});

test("Typing Mode auto-green on the last remaining word keeps feedback visible until nextTyping", () => {
  const { sandbox, elements } = createAppSandbox();

  sandbox.switchMode("typing");
  const list = sandbox.getFilteredList();
  for (let i = 1; i < list.length; i++) {
    list[i].status = "green";
  }
  const onlyWord = sandbox.getFilteredList()[0];
  assert.equal(sandbox.getFilteredList().length, 1);

  elements.get("typingInput").value = sandbox.normalizeHanziVariants(onlyWord.trad)[0];
  sandbox.checkTypingAnswer();

  assert.equal(sandbox.getFilteredList().length, 0);
  const wsHtmlAfterAnswer = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterAnswer.includes("feedback-box fb-ok"));
  assert.ok(wsHtmlAfterAnswer.includes(onlyWord.trad));

  sandbox.nextTyping();
  const wsHtmlAfterNext = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterNext.includes("Không còn từ nào"));
});

test("overlay state contract: lesson picker and sync modal enforce scroll lock, mutual exclusivity, keyboard isolation, and modal focus trap", () => {
  const {
    sandbox,
    doc,
    makeEl,
    elements,
    bodyEl,
    spoken,
    queuedChanges,
    dispatchDocumentEvent,
    setViewportWidth
  } = createAppSandbox({ viewportWidth: 1024 });

  const pop = elements.get("lessonPopover");
  const popBackdrop = elements.get("lessonPopoverBackdrop");
  const pickerBtn = elements.get("lessonPickerBtn");
  const syncBackdrop = elements.get("syncModalBackdrop");
  const syncPinInput = elements.get("syncPinInput");
  const syncUrlInput = elements.get("syncUrlInput");
  const syncSubmitBtn = makeEl("syncSubmitBtn");
  const ws = elements.get("workspace");

  const sheetHeader = makeEl("sheetHeader", { _display: "none", parentElement: pop });
  const sheetCloseBtn = makeEl("sheetCloseBtn", { parentElement: sheetHeader });
  const selectAllBtn = makeEl("selectAllBtn", { parentElement: pop });
  const lastLessonCheckbox = makeEl("lastLessonCheckbox", { parentElement: pop });
  pop._focusables = [sheetCloseBtn, selectAllBtn, lastLessonCheckbox];
  syncBackdrop._focusables = [syncPinInput, syncUrlInput, syncSubmitBtn];

  function makeKeyEvent(key, code = "", extra = {}) {
    return {
      key,
      code,
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...extra
    };
  }

  sandbox.switchMode("flashcard");
  const list = sandbox.getFilteredList();
  const firstCard = list[0];
  const secondCard = list[1];
  assert.ok(firstCard && secondCard && firstCard.trad !== secondCard.trad);
  const initialStatus = firstCard.status;
  const firstCardCounter = `Thẻ <strong>1</strong> / <strong>${list.length}</strong>`;
  const secondCardCounter = `Thẻ <strong>2</strong> / <strong>${list.length}</strong>`;
  assert.ok(ws.innerHTML.includes(firstCardCounter));
  assert.ok(ws.innerHTML.includes(firstCard.trad));

  pickerBtn.focus();
  sandbox.openLessonPopover();
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(popBackdrop.classList.contains("open"), true);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "true");
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);
  // Desktop hides .lesson-sheet-header, so focus skips sheetCloseBtn and moves to selectAllBtn
  assert.equal(doc.activeElement, selectAllBtn);

  const spaceEvent = makeKeyEvent(" ", "Space");
  dispatchDocumentEvent("keydown", spaceEvent);
  dispatchDocumentEvent("keydown", makeKeyEvent("s"));
  dispatchDocumentEvent("keydown", makeKeyEvent("3"));
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowRight"));
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowLeft"));
  assert.equal(spaceEvent.defaultPrevented, false);
  assert.equal(spoken.length, 0);
  assert.equal(queuedChanges.length, 0);
  assert.equal(firstCard.status, initialStatus);
  assert.equal(ws.innerHTML.includes("fc-meaning"), false);
  assert.ok(ws.innerHTML.includes(firstCardCounter), "Arrow keys must not advance flashcard while lesson picker is open");
  assert.ok(ws.innerHTML.includes(firstCard.trad));

  // Tab trap inside lesson popover on mobile (where sheetHeader is visible)
  setViewportWidth(390);
  sheetHeader._display = "flex";
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  sheetCloseBtn.focus();
  const shiftTabFirst = makeKeyEvent("Tab", "Tab", { shiftKey: true });
  dispatchDocumentEvent("keydown", shiftTabFirst);
  assert.equal(shiftTabFirst.defaultPrevented, true);
  assert.equal(doc.activeElement, lastLessonCheckbox);

  const tabLast = makeKeyEvent("Tab", "Tab");
  dispatchDocumentEvent("keydown", tabLast);
  assert.equal(tabLast.defaultPrevented, true);
  assert.equal(doc.activeElement, sheetCloseBtn);

  selectAllBtn.focus();
  const tabMiddle = makeKeyEvent("Tab", "Tab");
  dispatchDocumentEvent("keydown", tabMiddle);
  assert.equal(tabMiddle.defaultPrevented, false);

  // If focus ever leaves the dialog, Tab pulls it back in
  pickerBtn.focus();
  const tabOutside = makeKeyEvent("Tab", "Tab");
  dispatchDocumentEvent("keydown", tabOutside);
  assert.equal(tabOutside.defaultPrevented, true);
  assert.equal(doc.activeElement, sheetCloseBtn);

  setViewportWidth(1024);
  sheetHeader._display = "none";
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

  dispatchDocumentEvent("keydown", makeKeyEvent("Escape"));
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(popBackdrop.classList.contains("open"), false);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "false");
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);
  assert.equal(doc.activeElement, pickerBtn);

  setViewportWidth(390);
  sheetHeader._display = "flex";
  sandbox.toggleLessonPopover({ stopPropagation() {} });
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(popBackdrop.classList.contains("open"), true);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "true");
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);
  assert.equal(doc.activeElement, sheetCloseBtn);

  sandbox.openSyncModal();
  assert.equal(syncBackdrop.classList.contains("open"), true);
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(popBackdrop.classList.contains("open"), false);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "false");
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);
  assert.equal(doc.activeElement, syncPinInput);

  setViewportWidth(1024);
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  const syncSpaceEvent = makeKeyEvent(" ", "Space");
  dispatchDocumentEvent("keydown", syncSpaceEvent);
  dispatchDocumentEvent("keydown", makeKeyEvent("3"));
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowRight"));
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowLeft"));
  assert.equal(syncSpaceEvent.defaultPrevented, false);
  assert.equal(queuedChanges.length, 0);
  assert.ok(ws.innerHTML.includes(firstCardCounter), "Arrow keys must not advance flashcard while sync modal is open");
  assert.ok(ws.innerHTML.includes(firstCard.trad));

  // Tab trap inside sync modal
  syncPinInput.focus();
  const syncShiftTab = makeKeyEvent("Tab", "Tab", { shiftKey: true });
  dispatchDocumentEvent("keydown", syncShiftTab);
  assert.equal(syncShiftTab.defaultPrevented, true);
  assert.equal(doc.activeElement, syncSubmitBtn);

  const syncTabLast = makeKeyEvent("Tab", "Tab");
  dispatchDocumentEvent("keydown", syncTabLast);
  assert.equal(syncTabLast.defaultPrevented, true);
  assert.equal(doc.activeElement, syncPinInput);

  dispatchDocumentEvent("keydown", makeKeyEvent("Escape"));
  assert.equal(syncBackdrop.classList.contains("open"), false);
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);
  assert.equal(doc.activeElement, pickerBtn);

  sandbox.openSyncModal();
  sandbox.openLessonPopover();
  assert.equal(syncBackdrop.classList.contains("open"), false);
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

  sandbox.toggleLessonPopover({ stopPropagation() {} });
  assert.equal(pop.classList.contains("open"), false);

  const activeSpaceEvent = makeKeyEvent(" ", "Space");
  dispatchDocumentEvent("keydown", activeSpaceEvent);
  assert.equal(activeSpaceEvent.defaultPrevented, true);
  assert.equal(ws.innerHTML.includes("fc-meaning"), true);

  // Positive control: ArrowRight advances to the second card once overlays are closed
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowRight"));
  assert.ok(ws.innerHTML.includes(secondCardCounter));
  assert.ok(ws.innerHTML.includes(secondCard.trad));
});

test("clampLessonPopover keeps desktop popover within 8px viewport bounds and clears transform on mobile or close", () => {
  const { sandbox, elements, setViewportWidth } = createAppSandbox({ viewportWidth: 800 });
  const pop = elements.get("lessonPopover");

  function assertClampedWithinViewport(rect, transform, viewportWidth, expectedDx) {
    const match = /^translateX\((-?\d+)px\)$/.exec(transform);
    assert.ok(match, `Expected translateX(<px>), got: ${transform}`);
    const dx = Number(match[1]);
    assert.ok(
      rect.left + dx >= 8 && rect.right + dx <= viewportWidth - 8,
      `Expected translated rect [${rect.left + dx}, ${rect.right + dx}] within [8, ${viewportWidth - 8}]`
    );
    if (expectedDx !== undefined) assert.equal(dx, expectedDx);
  }

  pop._rect = { left: -24, right: 416, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.openLessonPopover();
  assertClampedWithinViewport(pop._rect, pop.style.transform, 800, 32);

  pop._rect = { left: 420, right: 860, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assertClampedWithinViewport(pop._rect, pop.style.transform, 800, -68);

  pop._rect = { left: 7.4, right: 447.4, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assertClampedWithinViewport(pop._rect, pop.style.transform, 800, 1);

  pop._rect = { left: 100, right: 540, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assert.equal(pop.style.transform, "");

  pop._rect = { left: -30, right: 410, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assertClampedWithinViewport(pop._rect, pop.style.transform, 800, 38);

  setViewportWidth(390);
  assert.equal(pop.style.transform, "");

  setViewportWidth(800);
  assertClampedWithinViewport(pop._rect, pop.style.transform, 800, 38);

  sandbox.closeLessonPopover();
  assert.equal(pop.style.transform, "");

  sandbox.clampLessonPopover();
  assert.equal(pop.style.transform, "");
});
