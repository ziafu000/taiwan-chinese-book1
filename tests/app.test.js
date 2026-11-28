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

  function makeEl(id) {
    const classes = new Set();
    const attrs = new Map();
    const el = {
      id,
      innerHTML: "",
      textContent: "",
      className: "",
      value: "",
      type: "",
      disabled: false,
      title: "",
      style: {},
      dataset: {},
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
      contains() { return false; },
      focus() {}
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
    document: {
      activeElement: null,
      body: bodyEl,
      documentElement,
      getElementById(id) {
        return elements.get(id) || null;
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      }
    },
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

test("overlay state contract: lesson picker and sync modal enforce scroll lock, mutual exclusivity, and keyboard isolation", () => {
  const {
    sandbox,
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

  function makeKeyEvent(key, code = "") {
    return {
      key,
      code,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }
    };
  }

  sandbox.switchMode("flashcard");
  const firstCard = sandbox.getFilteredList()[0];
  const initialStatus = firstCard.status;

  sandbox.openLessonPopover();
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(popBackdrop.classList.contains("open"), true);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "true");
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

  const spaceEvent = makeKeyEvent(" ", "Space");
  dispatchDocumentEvent("keydown", spaceEvent);
  dispatchDocumentEvent("keydown", makeKeyEvent("s"));
  dispatchDocumentEvent("keydown", makeKeyEvent("3"));
  dispatchDocumentEvent("keydown", makeKeyEvent("ArrowRight"));
  assert.equal(spaceEvent.defaultPrevented, false);
  assert.equal(spoken.length, 0);
  assert.equal(queuedChanges.length, 0);
  assert.equal(firstCard.status, initialStatus);
  assert.equal(elements.get("workspace").innerHTML.includes("fc-meaning"), false);

  setViewportWidth(390);
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  setViewportWidth(1024);
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

  dispatchDocumentEvent("keydown", makeKeyEvent("Escape"));
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(popBackdrop.classList.contains("open"), false);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "false");
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

  setViewportWidth(390);
  sandbox.toggleLessonPopover({ stopPropagation() {} });
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(popBackdrop.classList.contains("open"), true);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "true");
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  sandbox.openSyncModal();
  assert.equal(syncBackdrop.classList.contains("open"), true);
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(popBackdrop.classList.contains("open"), false);
  assert.equal(pickerBtn.getAttribute("aria-expanded"), "false");
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  setViewportWidth(1024);
  assert.equal(bodyEl.classList.contains("scroll-locked"), true);

  const syncSpaceEvent = makeKeyEvent(" ", "Space");
  dispatchDocumentEvent("keydown", syncSpaceEvent);
  dispatchDocumentEvent("keydown", makeKeyEvent("3"));
  assert.equal(syncSpaceEvent.defaultPrevented, false);
  assert.equal(queuedChanges.length, 0);

  dispatchDocumentEvent("keydown", makeKeyEvent("Escape"));
  assert.equal(syncBackdrop.classList.contains("open"), false);
  assert.equal(bodyEl.classList.contains("scroll-locked"), false);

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
  assert.equal(elements.get("workspace").innerHTML.includes("fc-meaning"), true);
});

test("clampLessonPopover keeps desktop popover within 8px viewport bounds and clears transform on mobile or close", () => {
  const { sandbox, elements, setViewportWidth } = createAppSandbox({ viewportWidth: 800 });
  const pop = elements.get("lessonPopover");

  function parseTranslateX(transform) {
    if (!transform) return 0;
    const match = /^translateX\((-?\d+)px\)$/.exec(transform);
    assert.ok(match, `Unexpected transform format: ${transform}`);
    return Number(match[1]);
  }

  pop._rect = { left: -24, right: 416, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.openLessonPopover();
  let dx = parseTranslateX(pop.style.transform);
  assert.ok(pop._rect.left + dx >= 8 && pop._rect.right + dx <= 800 - 8);
  assert.equal(dx, 32);

  pop._rect = { left: 420, right: 860, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  dx = parseTranslateX(pop.style.transform);
  assert.ok(pop._rect.left + dx >= 8 && pop._rect.right + dx <= 800 - 8);
  assert.equal(dx, -68);

  pop._rect = { left: 7.4, right: 447.4, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  dx = parseTranslateX(pop.style.transform);
  assert.ok(pop._rect.left + dx >= 8 && pop._rect.right + dx <= 800 - 8);

  pop._rect = { left: 100, right: 540, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assert.equal(pop.style.transform, "");

  pop._rect = { left: -30, right: 410, top: 60, bottom: 380, width: 440, height: 320 };
  sandbox.clampLessonPopover();
  assert.notEqual(pop.style.transform, "");

  setViewportWidth(390);
  assert.equal(pop.style.transform, "");

  setViewportWidth(800);
  assert.notEqual(pop.style.transform, "");

  sandbox.closeLessonPopover();
  assert.equal(pop.style.transform, "");

  sandbox.clampLessonPopover();
  assert.equal(pop.style.transform, "");
});
