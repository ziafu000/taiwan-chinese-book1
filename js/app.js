/* global INITIAL_VOCAB, LESSONS, SafeStorage, CloudSync, SYNC_STATUS_LABELS */
"use strict";

const STORAGE_KEY = "taiwan_chinese_book1_progress_v1";
const PREFS_KEY = "taiwan_chinese_book1_prefs_v2";
const VALID_STATUS_SET = new Set(["green", "red", "white"]);

let vocab = [];
let statusFilter = "need"; // 'need', 'red', 'white', 'green', 'all'
let selectedLessons = new Set(LESSONS);
let showPinyin = true;
let currentMode = "flashcard";

// 1. Flashcard state
let fcIndex = 0;
let fcFlipped = false;
let fcAutoSpeak = true;

// 2. Typing state
let typingIndex = 0;
let typingAutoGreen = true;
let typingFeedback = null;

// 3. Quiz state
let quizQuestion = null;
let quizDirection = "hanzi2vi"; // 'hanzi2vi' | 'vi2hanzi' | 'hanzi2py'
let quizStreak = 0;
let quizAnswered = false;
let quizAutoGreen = false;

// 4. Match state
let matchRound = null;
let matchSelectedLeft = null;
let matchSelectedRight = null;
let matchWrongPair = null;
let matchMistakes = 0;
let matchStartTime = 0;

// 5. Listening state
let listenQuestion = null;
let listenSubMode = "choice"; // 'choice' | 'dictation'
let listenAnswered = false;
let listenStreak = 0;
let listenFeedback = null;

// 6. Compound Word Builder (Ghép Từ Đa Âm Tiết) state
let compoundState = null;
let compoundStreak = 0;

// 7. Table state
let tableSearch = "";

// Sync UI state
let syncModalOpen = false;
let syncModalPrevFocus = null;
let lessonPopoverPrevFocus = null;
let lastSyncState = {
  status: "disconnected",
  label: SYNC_STATUS_LABELS.disconnected,
  detail: null,
  meta: { revision: 0, updatedAt: null, lastSyncedAt: null }
};

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getCurrentPrefs() {
  return {
    showPinyin,
    selectedLessons: Array.from(selectedLessons)
  };
}

function getFullProgressMap() {
  const map = {};
  vocab.forEach(v => {
    map[String(v.id)] = v.status;
  });
  return map;
}

function init() {
  const saved = SafeStorage.getItem(STORAGE_KEY);
  let savedMap = {};
  if (saved) {
    try {
      savedMap = JSON.parse(saved) || {};
    } catch (e) {
      savedMap = {};
    }
  }
  vocab = INITIAL_VOCAB.map(item => ({
    ...item,
    status: (Object.prototype.hasOwnProperty.call(savedMap, item.id) && VALID_STATUS_SET.has(savedMap[item.id]))
      ? savedMap[item.id]
      : item.initialStatus
  }));

  const savedPrefs = SafeStorage.getItem(PREFS_KEY);
  if (savedPrefs) {
    try {
      const p = JSON.parse(savedPrefs);
      if (p && typeof p.showPinyin === "boolean") showPinyin = p.showPinyin;
      if (p && Array.isArray(p.selectedLessons)) {
        selectedLessons = new Set(p.selectedLessons.filter(l => LESSONS.includes(l)));
      }
    } catch (e) {
      // Keep default prefs
    }
  }

  // Subscribe to CloudSync updates before booting sync
  if (typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.onStatusChange(updateSyncUI);
    CloudSync.onRemoteData(applyRemoteSyncData);
    const boot = CloudSync.init();
    if (boot && boot.bootstrapped) {
      showToast("🔑 Đã lưu mã PIN từ liên kết & bắt đầu đồng bộ!");
    }
  }

  updatePinyinToggleUI();
  renderLessonChecklist();
  updateStats();
  render();
}

function saveProgress() {
  const map = {};
  vocab.forEach(v => {
    if (v.status !== v.initialStatus) {
      map[v.id] = v.status;
    }
  });
  SafeStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  updateStats();
  renderLessonChecklist();
}

function savePrefs(shouldSync = true) {
  const prefs = getCurrentPrefs();
  SafeStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  if (shouldSync && typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.queuePrefs(prefs);
  }
}

function applyRemoteSyncData(remote) {
  if (!remote || remote.skippedBecausePending) return;
  let progressChanged = false;

  if (remote.progress && typeof remote.progress === "object" && !Array.isArray(remote.progress)) {
    vocab.forEach(v => {
      const key = String(v.id);
      const remoteStatus = Object.prototype.hasOwnProperty.call(remote.progress, key) ? remote.progress[key] : null;
      if (VALID_STATUS_SET.has(remoteStatus) && v.status !== remoteStatus) {
        v.status = remoteStatus;
        progressChanged = true;
      }
    });
  }

  let prefsChanged = false;
  if (remote.prefs && typeof remote.prefs === "object" && !Array.isArray(remote.prefs)) {
    if (typeof remote.prefs.showPinyin === "boolean" && remote.prefs.showPinyin !== showPinyin) {
      showPinyin = remote.prefs.showPinyin;
      prefsChanged = true;
    }
    if (Array.isArray(remote.prefs.selectedLessons)) {
      const validLessons = remote.prefs.selectedLessons.filter(l => LESSONS.includes(l));
      const sameLength = validLessons.length === selectedLessons.size;
      const allPresent = validLessons.every(l => selectedLessons.has(l));
      if (!sameLength || !allPresent) {
        selectedLessons = new Set(validLessons);
        prefsChanged = true;
      }
    }
  }

  if (progressChanged) {
    saveProgress();
  }
  if (prefsChanged) {
    savePrefs(false);
    updatePinyinToggleUI();
    renderLessonChecklist();
  }
  if (progressChanged || prefsChanged) {
    render();
  }
}

// ==========================================
// CLOUD SYNC HEADER & SETTINGS MODAL
// ==========================================
function formatSyncTimestamp(iso) {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch (e) {
    return "";
  }
}

function updateSyncUI(state) {
  lastSyncState = state;
  const badge = document.getElementById("syncStatusBadge");
  if (badge) {
    badge.className = `sync-pill ${state.status}`;
    badge.textContent = state.label;
    if (state.meta && state.meta.lastSyncedAt) {
      badge.title = `Lần đồng bộ gần nhất: ${formatSyncTimestamp(state.meta.lastSyncedAt)} (Rev #${state.meta.revision || 0})`;
    }
  }

  const syncBtn = document.getElementById("syncNowBtn");
  if (syncBtn) {
    syncBtn.disabled = state.status === "saving";
  }

  const modalStatus = document.getElementById("syncModalStatusText");
  if (modalStatus) {
    const revStr = state.meta && state.meta.revision ? ` • Rev #${state.meta.revision}` : "";
    const timeStr = state.meta && state.meta.lastSyncedAt ? ` • Lúc ${formatSyncTimestamp(state.meta.lastSyncedAt)}` : "";
    const detailStr = state.detail ? ` (${state.detail})` : "";
    modalStatus.textContent = `${state.label}${revStr}${timeStr}${detailStr}`;
  }
}

function openSyncModal() {
  const backdrop = document.getElementById("syncModalBackdrop");
  const pinInput = document.getElementById("syncPinInput");
  const urlInput = document.getElementById("syncUrlInput");
  const toggleBtn = document.getElementById("togglePinVisBtn");
  if (!backdrop || !pinInput || !urlInput) return;

  const cfg = CloudSync.getConfig();
  pinInput.value = cfg.pin || "";
  pinInput.type = "password";
  if (toggleBtn) toggleBtn.textContent = "👁️ Hiện";
  urlInput.value = cfg.url || "";

  updateSyncUI({
    ...lastSyncState,
    meta: CloudSync.getMeta()
  });

  if (!syncModalOpen) {
    syncModalPrevFocus = isLessonPopoverOpen()
      ? (lessonPopoverPrevFocus || document.getElementById("lessonPickerBtn"))
      : document.activeElement;
  }
  closeLessonPopover(false);
  syncModalOpen = true;
  backdrop.classList.add("open");
  updateBodyScrollLock();
  pinInput.focus();
}

function closeSyncModal(restoreFocus = true) {
  const backdrop = document.getElementById("syncModalBackdrop");
  const wasOpen = syncModalOpen;
  if (backdrop) backdrop.classList.remove("open");
  syncModalOpen = false;
  updateBodyScrollLock();
  const target = syncModalPrevFocus;
  syncModalPrevFocus = null;
  if (wasOpen && restoreFocus && target && typeof target.focus === "function") {
    target.focus();
  }
}

function onSyncBackdropClick(e) {
  if (e.target && e.target.id === "syncModalBackdrop") {
    closeSyncModal();
  }
}

function toggleSyncPinVisibility() {
  const pinInput = document.getElementById("syncPinInput");
  const toggleBtn = document.getElementById("togglePinVisBtn");
  if (!pinInput || !toggleBtn) return;
  if (pinInput.type === "password") {
    pinInput.type = "text";
    toggleBtn.textContent = "🙈 Ẩn";
  } else {
    pinInput.type = "password";
    toggleBtn.textContent = "👁️ Hiện";
  }
}

async function saveSyncSettings(e) {
  e.preventDefault();
  const pinInput = document.getElementById("syncPinInput");
  const urlInput = document.getElementById("syncUrlInput");
  if (!pinInput || !urlInput) return;

  const pin = pinInput.value.trim();
  const url = urlInput.value.trim();
  if (!pin) {
    showToast("⚠️ Vui lòng nhập mã PIN đồng bộ.");
    pinInput.focus();
    return;
  }
  if (!url) {
    showToast("⚠️ Vui lòng nhập URL Web App Google Apps Script.");
    urlInput.focus();
    return;
  }

  CloudSync.saveConfig({ url, pin });
  closeSyncModal();
  showToast("⏳ Đang kết nối và đồng bộ dữ liệu...");

  const res = await CloudSync.syncNow();
  if (res.ok) {
    showToast("☁️ Kết nối thành công và đã đồng bộ dữ liệu!");
  } else if (res.error === "UNAUTHORIZED") {
    showToast("🔒 Mã PIN không đúng. Vui lòng kiểm tra lại!");
  } else {
    showToast("⚠️ Chưa thể đồng bộ lúc này — đã lưu cấu hình và sẽ tự thử lại.");
  }
}

function disconnectSync() {
  CloudSync.disconnect();
  closeSyncModal();
  showToast("🔌 Đã ngắt kết nối Sync trên thiết bị này.");
}

async function triggerManualSync() {
  const cfg = CloudSync.getConfig();
  if (!cfg.isConfigured) {
    openSyncModal();
    return;
  }
  const res = await CloudSync.syncNow();
  if (res.ok) {
    showToast("☁️ Đã đồng bộ dữ liệu mới nhất!");
  } else if (res.error === "UNAUTHORIZED") {
    showToast("🔒 Sai mã PIN! Hãy kiểm tra lại trong Cài đặt Sync.");
    openSyncModal();
  } else {
    showToast("⚠️ Không có kết nối mạng hoặc lỗi máy chủ — dữ liệu vẫn an toàn ở máy.");
  }
}

// ==========================================
// CONTROLS & PREFS
// ==========================================
function toggleGlobalPinyin() {
  showPinyin = !showPinyin;
  savePrefs(true);
  updatePinyinToggleUI();
  render();
}

function updatePinyinToggleUI() {
  const btn = document.getElementById("globalPinyinBtn");
  const lbl = document.getElementById("globalPinyinLabel");
  if (!btn || !lbl) return;
  if (showPinyin) {
    btn.className = "pinyin-toggle on";
    lbl.textContent = "🔤 Pinyin: BẬT";
  } else {
    btn.className = "pinyin-toggle off";
    lbl.textContent = "🙈 Pinyin: TẮT";
  }
}

// Multi-select Lesson Checklist Logic
function isMobileViewport() {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 640px)").matches;
}

function isLessonPopoverOpen() {
  const pop = document.getElementById("lessonPopover");
  return Boolean(pop && pop.classList.contains("open"));
}

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isElementVisible(el) {
  if (!el || el.hidden || el.disabled) return false;
  if (typeof window.getComputedStyle === "function") {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const style = window.getComputedStyle(cur);
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
      cur = cur.parentElement;
    }
  }
  return true;
}

function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== "function") return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
}

function focusFirstInDialog(container) {
  if (!container) return;
  const focusables = getFocusableElements(container);
  const target = focusables[0] || container;
  if (target && typeof target.focus === "function") target.focus();
}

function trapDialogFocus(e, container) {
  if (!container) return;
  const focusables = getFocusableElements(container);
  if (!focusables.length) {
    e.preventDefault();
    if (typeof container.focus === "function") container.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  const inside = Boolean(
    active && (active === container || (typeof container.contains === "function" ? container.contains(active) : focusables.includes(active)))
  );
  if (e.shiftKey) {
    if (!inside || active === first || active === container) {
      e.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    e.preventDefault();
    first.focus();
  }
}

function updateBodyScrollLock() {
  if (!document.body || !document.body.classList) return;
  document.body.classList.toggle("scroll-locked", Boolean(syncModalOpen || (isLessonPopoverOpen() && isMobileViewport())));
}

function clampLessonPopover() {
  const pop = document.getElementById("lessonPopover");
  if (!pop) return;
  pop.style.transform = "";
  if (isMobileViewport() || !pop.classList.contains("open")) return;
  const r = pop.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  let dx = 0;
  if (r.left < 8) dx = Math.ceil(8 - r.left);
  else if (r.right > vw - 8) dx = Math.floor(vw - 8 - r.right);
  if (dx) pop.style.transform = `translateX(${dx}px)`;
}

function openLessonPopover() {
  const pop = document.getElementById("lessonPopover");
  const bd = document.getElementById("lessonPopoverBackdrop");
  const btn = document.getElementById("lessonPickerBtn");
  if (!pop) return;
  if (!isLessonPopoverOpen()) {
    const prevFocus = syncModalOpen ? syncModalPrevFocus : (document.activeElement || btn);
    lessonPopoverPrevFocus = prevFocus || btn;
  }
  if (syncModalOpen) closeSyncModal(false);
  pop.classList.add("open");
  if (bd) bd.classList.add("open");
  if (btn) btn.setAttribute("aria-expanded", "true");
  updateBodyScrollLock();
  clampLessonPopover();
  focusFirstInDialog(pop);
}

function closeLessonPopover(restoreFocus = true) {
  const pop = document.getElementById("lessonPopover");
  const bd = document.getElementById("lessonPopoverBackdrop");
  const btn = document.getElementById("lessonPickerBtn");
  const wasOpen = Boolean(pop && pop.classList.contains("open"));
  if (pop) { pop.classList.remove("open"); pop.style.transform = ""; }
  if (bd) bd.classList.remove("open");
  if (btn) btn.setAttribute("aria-expanded", "false");
  updateBodyScrollLock();
  const target = lessonPopoverPrevFocus || btn;
  lessonPopoverPrevFocus = null;
  if (wasOpen && restoreFocus && target && typeof target.focus === "function") {
    target.focus();
  }
}

function toggleLessonPopover(e) {
  if (e && typeof e.stopPropagation === "function") e.stopPropagation();
  const pop = document.getElementById("lessonPopover");
  if (!pop) return;
  if (pop.classList.contains("open")) closeLessonPopover();
  else openLessonPopover();
}

document.addEventListener("click", (e) => {
  const wrap = document.getElementById("lessonPickerWrap");
  if (wrap && isLessonPopoverOpen() && !wrap.contains(e.target)) {
    closeLessonPopover(false);
  }
});

if (typeof window.addEventListener === "function") window.addEventListener("resize", () => {
  updateBodyScrollLock();
  if (isLessonPopoverOpen()) {
    clampLessonPopover();
  }
});

function renderLessonChecklist() {
  const container = document.getElementById("lessonChecklistContainer");
  const summary = document.getElementById("lessonPickerSummary");
  if (!container || !summary) return;
  summary.textContent = `📖 Chọn bài học (${selectedLessons.size}/${LESSONS.length} bài)`;

  container.innerHTML = LESSONS.map((lesson, idx) => {
    const lessonWords = vocab.filter(v => v.lesson === lesson);
    const needCount = lessonWords.filter(v => v.status !== "green").length;
    const checked = selectedLessons.has(lesson) ? "checked" : "";
    return `
      <label class="lesson-chk-item">
        <span class="lesson-chk-left">
          <input type="checkbox" ${checked} onchange="toggleLessonCheck(${idx}, this.checked)" />
          <span>${escapeHtml(lesson)}</span>
        </span>
        <span class="lesson-chk-meta">${needCount > 0 ? `${needCount} cần học / ` : "✅ Xong "}${lessonWords.length} từ</span>
      </label>
    `;
  }).join("");
}

function onLessonSelectionChanged() {
  savePrefs(true);
  renderLessonChecklist();
  fcIndex = 0;
  fcFlipped = false;
  typingIndex = 0;
  typingFeedback = null;
  quizQuestion = null;
  matchRound = null;
  listenQuestion = null;
  compoundState = null;
  render();
}

function toggleLessonCheck(idx, isChecked) {
  const lesson = LESSONS[idx];
  if (!lesson) return;
  if (isChecked) selectedLessons.add(lesson);
  else selectedLessons.delete(lesson);
  onLessonSelectionChanged();
}

function selectAllLessons() {
  selectedLessons = new Set(LESSONS);
  onLessonSelectionChanged();
}

function clearAllLessons() {
  selectedLessons.clear();
  onLessonSelectionChanged();
}

function selectLessonsWithUnlearned() {
  selectedLessons = new Set(
    LESSONS.filter(l => vocab.some(v => v.lesson === l && v.status !== "green"))
  );
  onLessonSelectionChanged();
  showToast(`🎯 Đã chọn ${selectedLessons.size} bài còn từ Đỏ hoặc Trắng!`);
}

function showToast(msg) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

function speakChinese(text, rate = 0.92) {
  if (!("speechSynthesis" in window)) {
    showToast("Trình duyệt không hỗ trợ đọc âm thanh.");
    return;
  }
  window.speechSynthesis.cancel();
  const cleanText = String(text || "").split("/")[0].replace(/[（(].*?[）)]|…+/g, "").trim();
  if (!cleanText) return;
  const utter = new SpeechSynthesisUtterance(cleanText);
  const voices = window.speechSynthesis.getVoices();
  const twVoice = voices.find(v => v.lang.includes("zh-TW")) || voices.find(v => v.lang.includes("zh"));
  if (twVoice) utter.voice = twVoice;
  utter.lang = "zh-TW";
  utter.rate = rate;
  window.speechSynthesis.speak(utter);
}

function speakWordById(id, rate = 0.92) {
  const item = vocab.find(v => v.id === id);
  if (item) speakChinese(item.trad, rate);
}

function toggleFlashcardFlip(id) {
  fcFlipped = !fcFlipped;
  if (fcFlipped && fcAutoSpeak) speakWordById(id);
  render();
}

function updateStats() {
  const total = vocab.length;
  const g = vocab.filter(v => v.status === "green").length;
  const r = vocab.filter(v => v.status === "red").length;
  const w = vocab.filter(v => v.status === "white").length;
  const pct = total ? Math.round((g / total) * 100) : 0;

  document.getElementById("masteryPct").textContent = pct + "%";
  document.getElementById("greenCount").textContent = g;
  document.getElementById("totalCount").textContent = total;
  document.getElementById("badgeGreen").textContent = `🟢 Xanh: ${g}`;
  document.getElementById("badgeRed").textContent = `🔴 Đỏ: ${r}`;
  document.getElementById("badgeWhite").textContent = `⚪ Trắng: ${w}`;

  const denom = total || 1;
  document.getElementById("barGreen").style.width = `${(g / denom) * 100}%`;
  document.getElementById("barRed").style.width = `${(r / denom) * 100}%`;
  document.getElementById("barWhite").style.width = `${(w / denom) * 100}%`;
}

function getFilteredList() {
  return vocab.filter(v => {
    if (!selectedLessons.has(v.lesson)) return false;
    if (statusFilter === "need" && v.status === "green") return false;
    if (statusFilter === "red" && v.status !== "red") return false;
    if (statusFilter === "white" && v.status !== "white") return false;
    if (statusFilter === "green" && v.status !== "green") return false;
    return true;
  });
}

function setStatusFilter(f) {
  statusFilter = f;
  document.querySelectorAll(".filter-pill").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.filter === f);
  });
  fcIndex = 0;
  fcFlipped = false;
  typingIndex = 0;
  typingFeedback = null;
  quizQuestion = null;
  matchRound = null;
  listenQuestion = null;
  compoundState = null;
  render();
}

function switchMode(m) {
  currentMode = m;
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.mode === m);
  });
  if (m === "quiz") quizQuestion = null;
  if (m === "match") matchRound = null;
  if (m === "listen") listenQuestion = null;
  if (m === "compound") compoundState = null;
  render();
}

function setWordStatus(id, newStatus, advanceFc = false) {
  if (!VALID_STATUS_SET.has(newStatus)) return;
  const item = vocab.find(v => v.id === id);
  if (!item) return;
  item.status = newStatus;
  saveProgress();
  if (typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.queueChange(id, newStatus);
  }
  const label = newStatus === "green" ? "🟢 Đã thuộc (Xanh)" : newStatus === "red" ? "🔴 Hay quên (Đỏ)" : "⚪ Chưa học (Trắng)";
  showToast(`Đã lưu "${item.trad}" → ${label}`);

  if (advanceFc) {
    const list = getFilteredList();
    if (list.length > 0) {
      if (fcIndex >= list.length) fcIndex = 0;
      fcFlipped = false;
      if (fcAutoSpeak) speakChinese(list[fcIndex].trad);
    }
  }
  render();
}

function shuffleFiltered() {
  for (let i = vocab.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [vocab[i], vocab[j]] = [vocab[j], vocab[i]];
  }
  fcIndex = 0;
  fcFlipped = false;
  typingIndex = 0;
  typingFeedback = null;
  showToast("🔀 Đã xáo trộn ngẫu nhiên danh sách từ!");
  render();
}

function statusBadgeHTML(status, inline = false) {
  const cls = inline ? "inline-status-pill" : "fc-status-tag";
  if (status === "green") return `<span class="${cls} tag-green">🟢 Đã thuộc (Xanh)</span>`;
  if (status === "red") return `<span class="${cls} tag-red">🔴 Hay quên (Đỏ)</span>`;
  return `<span class="${cls} tag-white">⚪ Chưa học (Trắng)</span>`;
}

function emptyStateHTML(ws) {
  if (selectedLessons.size === 0) {
    ws.innerHTML = `<div class="card-box" style="text-align:center; padding:48px 20px;">
      <h2>📖 Bạn chưa tick chọn bài học nào</h2>
      <p style="color:var(--muted); margin:10px 0 20px;">Hãy bấm nút <strong>Chọn bài học</strong> ở góc trên bên phải để tick vào các bài muốn ôn tập.</p>
      <button class="btn btn-primary" type="button" onclick="selectAllLessons()">✅ Chọn tất cả 17 bài</button>
    </div>`;
    return;
  }
  ws.innerHTML = `<div class="card-box" style="text-align:center; padding:48px 20px;">
    <h2>🎉 Tuyệt vời! Không còn từ nào trong bộ lọc hiện tại!</h2>
    <p style="color:var(--muted); margin:10px 0 20px;">Các bài bạn đang tick đã hoàn thành hết nhóm từ này. Bạn có thể chọn thêm bài khác hoặc chuyển bộ lọc.</p>
    <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
      <button class="btn btn-primary" type="button" onclick="setStatusFilter('all')">Xem tất cả từ của các bài đang chọn</button>
      <button class="btn" type="button" onclick="selectAllLessons()">Chọn tất cả 17 bài</button>
    </div>
  </div>`;
}

function render() {
  const ws = document.getElementById("workspace");
  if (!ws) return;
  const list = getFilteredList();

  if (currentMode === "flashcard") renderFlashcard(ws, list);
  else if (currentMode === "typing") renderTyping(ws, list);
  else if (currentMode === "quiz") renderQuiz(ws, list);
  else if (currentMode === "match") renderMatch(ws, list);
  else if (currentMode === "listen") renderListen(ws, list);
  else if (currentMode === "compound") renderCompound(ws, list);
  else if (currentMode === "table") renderTable(ws, list);
}

// ==========================================
// 1. FLASHCARD MODE
// ==========================================
function renderFlashcard(ws, list) {
  if (list.length === 0) return emptyStateHTML(ws);
  if (fcIndex >= list.length) fcIndex = 0;
  const card = list[fcIndex];

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>Thẻ <strong>${fcIndex + 1}</strong> / <strong>${list.length}</strong></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" type="button" onclick="shuffleFiltered()">🔀 Xáo trộn</button>
          <button class="btn" type="button" onclick="speakWordById(${card.id})">🔊 Nghe (S)</button>
        </div>
      </div>

      <div class="fc-stage" onclick="toggleFlashcardFlip(${card.id})">
        <span class="fc-lesson-tag">${escapeHtml(card.lesson)}</span>
        ${statusBadgeHTML(card.status)}

        <div class="fc-hanzi trad-font">${escapeHtml(card.trad)}</div>
        ${(fcFlipped || showPinyin) ? `<div class="fc-pinyin">${escapeHtml(card.pinyin)}</div>` : ""}
        ${fcFlipped ? `
          <div class="fc-simp">Giản thể: <span class="trad-font">${escapeHtml(card.simp)}</span></div>
          <div class="fc-meaning">${escapeHtml(card.meaning)}</div>
        ` : `<div class="fc-hint">👆 Bấm vào thẻ hoặc nhấn phím <strong>Space</strong> để lật xem nghĩa</div>`}
      </div>

      <div class="fc-actions">
        <button class="btn btn-red" type="button" onclick="setWordStatus(${card.id}, 'red', true)">🔴 Chưa nhớ / Đỏ (1)</button>
        <button class="btn btn-white" type="button" onclick="setWordStatus(${card.id}, 'white', true)">⚪ Để sau / Trắng (2)</button>
        <button class="btn btn-green" type="button" onclick="setWordStatus(${card.id}, 'green', true)">🟢 Đã thuộc lòng! (3)</button>
      </div>

      <div class="fc-nav">
        <button class="btn" type="button" onclick="fcIndex = (fcIndex - 1 + ${list.length}) % ${list.length}; fcFlipped = false; render();">⬅️ Trước</button>
        <span class="fc-shortcuts-hint">Phím tắt: <strong>Space</strong> Lật • <strong>S</strong> Nghe • <strong>1</strong> Đỏ • <strong>2</strong> Trắng • <strong>3</strong> Xanh</span>
        <button class="btn" type="button" onclick="fcIndex = (fcIndex + 1) % ${list.length}; fcFlipped = false; render();">Tiếp ➡️</button>
      </div>
    </div>
  `;
}

// ==========================================
// 2. TYPING MODE (Gõ chữ Hán)
// ==========================================
function renderTyping(ws, list) {
  const lockedFeedbackItem = (typingFeedback && typingFeedback.ok && typingFeedback.item) ? typingFeedback.item : null;
  if (list.length === 0 && !lockedFeedbackItem) return emptyStateHTML(ws);
  if (!lockedFeedbackItem && list.length > 0 && typingIndex >= list.length) typingIndex = 0;
  const item = lockedFeedbackItem || list[typingIndex];
  const fbItem = (typingFeedback && typingFeedback.item) || item;
  const totalCount = (lockedFeedbackItem && typingFeedback.removedFromList) ? list.length + 1 : list.length;
  const displayIdx = Math.min(typingIndex + 1, totalCount);

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>Câu <strong>${displayIdx}</strong> / <strong>${totalCount}</strong> • ${escapeHtml(item.lesson)}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" type="button" onclick="typingAutoGreen = !typingAutoGreen; render();">
            ${typingAutoGreen ? "✅ Gõ đúng → Tự tô Xanh" : "⏸️ Giữ nguyên màu"}
          </button>
        </div>
      </div>

      <div class="typing-prompt">
        ${statusBadgeHTML(item.status, true)}
        <div style="font-size:0.85rem; color:var(--muted); margin-top:10px;">Gõ chữ Hán Phồn thể (hoặc Giản thể) tương ứng với nghĩa:</div>
        <div class="typing-meaning">${escapeHtml(item.meaning)}</div>
        ${showPinyin ? `<div class="fc-pinyin" style="font-size:1.15rem;">Pinyin: ${escapeHtml(item.pinyin)}</div>` : `<div style="font-size:0.8rem; color:#94a3b8;">(Đang ẩn Pinyin — bật nút Pinyin phía trên nếu cần gợi ý)</div>`}

        <input id="typingInput" class="typing-input trad-font" type="text" placeholder="Bật bộ gõ tiếng Trung và nhập..." autocomplete="off"
          onkeydown="if(event.key==='Enter') checkTypingAnswer()" />

        <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
          <button class="btn btn-primary" type="button" onclick="checkTypingAnswer()">✔️ Kiểm tra (Enter)</button>
          <button class="btn" type="button" onclick="speakWordById(${item.id})">🔊 Nghe phát âm</button>
          <button class="btn" type="button" onclick="nextTyping()">Bỏ qua ➡️</button>
        </div>

        ${typingFeedback ? `
          <div class="feedback-box ${typingFeedback.ok ? "fb-ok" : "fb-err"}">
            <div style="font-size:1.05rem;">${escapeHtml(typingFeedback.title)}</div>
            <div class="trad-font" style="font-size:1.5rem; margin:6px 0;">${escapeHtml(fbItem.trad)} <span style="font-size:1rem; font-weight:500;">(${escapeHtml(fbItem.simp)})</span> — ${escapeHtml(fbItem.pinyin)}</div>
            <button class="btn" type="button" style="margin-top:8px;" onclick="nextTyping()">Câu tiếp theo ➡️</button>
          </div>
        ` : ""}
      </div>
    </div>
  `;
  setTimeout(() => {
    const inp = document.getElementById("typingInput");
    if (inp && !syncModalOpen && !isLessonPopoverOpen()) inp.focus();
  }, 30);
}

function normalizeHanziVariants(str) {
  const rawParts = String(str || "").split("/");
  const variants = new Set();
  rawParts.forEach(p => {
    const clean = p.trim();
    if (!clean) return;
    variants.add(clean.replace(/[（）()]/g, ""));
    variants.add(clean.replace(/[（(].*?[）)]/g, "").trim());
  });
  return Array.from(variants).filter(Boolean);
}

function checkTypingAnswer() {
  if (typingFeedback && typingFeedback.ok) {
    nextTyping();
    return;
  }

  const list = getFilteredList();
  if (!list.length) return;
  if (typingIndex >= list.length) typingIndex = 0;
  const item = list[typingIndex];
  const inp = document.getElementById("typingInput");
  if (!inp) return;
  const ans = inp.value.trim();
  if (!ans) return;

  const validSet = new Set([
    ...normalizeHanziVariants(item.trad),
    ...normalizeHanziVariants(item.simp)
  ]);

  const isCorrect = validSet.has(ans);
  speakChinese(item.trad);

  if (isCorrect) {
    const didAutoGreen = typingAutoGreen && item.status !== "green";
    if (didAutoGreen) {
      item.status = "green";
      saveProgress();
      if (typeof CloudSync !== "undefined" && CloudSync) {
        CloudSync.queueChange(item.id, "green");
      }
    }
    const removedFromList = !getFilteredList().some(v => v.id === item.id);
    typingFeedback = {
      ok: true,
      title: didAutoGreen ? "🎉 Chính xác! Đã tự động chuyển sang 🟢 Xanh!" : "🎉 Chính xác!",
      item,
      removedFromList
    };
  } else {
    typingFeedback = {
      ok: false,
      title: `❌ Chưa khớp (Bạn gõ: "${ans}"). Đáp án đúng là:`,
      item,
      removedFromList: false
    };
  }
  render();
}

function nextTyping() {
  const wasRemoved = Boolean(typingFeedback && typingFeedback.removedFromList);
  typingFeedback = null;
  const list = getFilteredList();
  if (list.length > 0) {
    if (wasRemoved) {
      if (typingIndex >= list.length) typingIndex = 0;
    } else {
      typingIndex = (typingIndex + 1) % list.length;
    }
  } else {
    typingIndex = 0;
  }
  render();
}

// ==========================================
// 3. QUIZ MODE (Trắc nghiệm 4 đáp án)
// ==========================================
function buildQuizQuestion(list) {
  if (list.length === 0) return null;
  const target = list[Math.floor(Math.random() * list.length)];
  const pool = vocab.filter(v => v.id !== target.id);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const getLabel = (v) => {
    if (quizDirection === "hanzi2vi") return v.meaning;
    if (quizDirection === "vi2hanzi") return v.trad;
    return v.pinyin;
  };
  const distractors = [];
  const usedLabels = new Set([getLabel(target)]);
  for (const cand of pool) {
    const lbl = getLabel(cand);
    if (!usedLabels.has(lbl)) {
      usedLabels.add(lbl);
      distractors.push(cand);
      if (distractors.length === 3) break;
    }
  }
  const options = [target, ...distractors];
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return { target, options, pickedId: null };
}

function cycleQuizDirection() {
  if (quizDirection === "hanzi2vi") quizDirection = "vi2hanzi";
  else if (quizDirection === "vi2hanzi") quizDirection = "hanzi2py";
  else quizDirection = "hanzi2vi";
  quizQuestion = null;
  render();
}

function renderQuiz(ws, list) {
  if (list.length === 0) return emptyStateHTML(ws);
  if (!quizQuestion) {
    quizQuestion = buildQuizQuestion(list);
    quizAnswered = false;
  }
  const { target, options, pickedId } = quizQuestion;
  const dirLabel = quizDirection === "hanzi2vi" ? "Hán → Việt" : quizDirection === "vi2hanzi" ? "Việt → Hán" : "Hán → Pinyin";

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>🔥 Chuỗi đúng liên tiếp: <strong>${quizStreak}</strong> • ${escapeHtml(target.lesson)}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" type="button" onclick="cycleQuizDirection()">🔄 Chiều hỏi: <strong>${dirLabel}</strong></button>
          <button class="btn" type="button" onclick="quizAutoGreen = !quizAutoGreen; render();">
            ${quizAutoGreen ? "✅ Đúng → Tô Xanh" : "⏸️ Giữ nguyên màu"}
          </button>
        </div>
      </div>

      <div style="text-align:center; padding: 14px 0;">
        ${statusBadgeHTML(target.status, true)}
        ${quizDirection === "hanzi2vi" ? `
          <div class="fc-hanzi trad-font">${escapeHtml(target.trad)}</div>
          ${(showPinyin || quizAnswered) ? `<div class="fc-pinyin">${escapeHtml(target.pinyin)}</div>` : ""}
          <button class="btn" type="button" onclick="speakWordById(${target.id})">🔊 Nghe phát âm</button>
        ` : quizDirection === "vi2hanzi" ? `
          <div class="typing-meaning" style="margin-top:14px;">${escapeHtml(target.meaning)}</div>
        ` : `
          <div class="fc-hanzi trad-font">${escapeHtml(target.trad)}</div>
          <div style="color:var(--muted); margin-bottom:8px;">(${escapeHtml(target.meaning)})</div>
          <button class="btn" type="button" onclick="speakWordById(${target.id})">🔊 Nghe phát âm</button>
        `}
      </div>

      <div class="quiz-grid">
        ${options.map(opt => {
          let cls = "quiz-opt";
          if (quizAnswered) {
            if (opt.id === target.id) cls += " correct";
            else if (opt.id === pickedId) cls += " wrong";
          }
          let text = "";
          if (quizDirection === "hanzi2vi") {
            text = escapeHtml(opt.meaning);
          } else if (quizDirection === "vi2hanzi") {
            text = `<span class="trad-font" style="font-size:1.55rem;">${escapeHtml(opt.trad)}</span>` +
              ((showPinyin || quizAnswered) ? ` <span style="font-size:0.9rem; color:var(--muted);">(${escapeHtml(opt.pinyin)})</span>` : "");
          } else {
            text = `<span style="font-size:1.25rem; color:var(--primary);">${escapeHtml(opt.pinyin)}</span>`;
          }
          return `<button class="${cls}" type="button" ${quizAnswered ? "disabled" : ""} onclick="answerQuiz(${opt.id})">${text}</button>`;
        }).join("")}
      </div>

      ${quizAnswered ? `
        <div style="text-align:center; margin-top:20px; display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
          ${target.status !== "green" ? `<button class="btn btn-green" type="button" onclick="setWordStatus(${target.id}, 'green'); quizQuestion = null; render();">🟢 Đánh dấu Xanh &amp; Câu tiếp</button>` : ""}
          <button class="btn btn-primary" type="button" onclick="quizQuestion = null; render();">Câu tiếp theo ➡️</button>
        </div>
      ` : ""}
    </div>
  `;
}

function answerQuiz(optId) {
  if (quizAnswered || !quizQuestion) return;
  quizAnswered = true;
  quizQuestion.pickedId = optId;
  const target = quizQuestion.target;
  speakChinese(target.trad);

  if (optId === target.id) {
    quizStreak++;
    if (quizAutoGreen && target.status !== "green") {
      target.status = "green";
      saveProgress();
      if (typeof CloudSync !== "undefined" && CloudSync) {
        CloudSync.queueChange(target.id, "green");
      }
      showToast(`🟢 Đã chuyển "${target.trad}" sang Xanh!`);
    }
  } else {
    quizStreak = 0;
  }
  render();
}

// ==========================================
// 4. MATCHING PAIRS MODE (Nối thẻ ghép cặp)
// ==========================================
function buildMatchRound(list) {
  const pool = [...list];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, Math.min(6, pool.length));
  const leftTiles = [...chosen];
  const rightTiles = [...chosen];
  for (let i = rightTiles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rightTiles[i], rightTiles[j]] = [rightTiles[j], rightTiles[i]];
  }
  matchSelectedLeft = null;
  matchSelectedRight = null;
  matchWrongPair = null;
  matchMistakes = 0;
  matchStartTime = Date.now();
  return {
    items: chosen,
    leftTiles,
    rightTiles,
    matchedIds: new Set()
  };
}

function renderMatch(ws, list) {
  if (list.length === 0) return emptyStateHTML(ws);
  if (!matchRound) {
    matchRound = buildMatchRound(list);
  }
  const { items, leftTiles, rightTiles, matchedIds } = matchRound;
  const isComplete = matchedIds.size === items.length;
  const elapsedSec = Math.max(1, Math.round((Date.now() - matchStartTime) / 1000));

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>🔗 Ghép cặp chữ Hán với nghĩa Tiếng Việt • Đã ghép: <strong>${matchedIds.size}/${items.length}</strong> • Lỗi: <strong>${matchMistakes}</strong></div>
        <button class="btn" type="button" onclick="matchRound = null; render();">🔄 Đổi bộ thẻ khác</button>
      </div>

      ${isComplete ? `
        <div class="feedback-box fb-ok" style="max-width:600px; margin:20px auto; padding:24px;">
          <div style="font-size:1.3rem; margin-bottom:6px;">🎉 Hoàn thành ván nối thẻ trong ${elapsedSec} giây!</div>
          <div style="font-size:0.9rem; margin-bottom:16px;">Số lần chọn nhầm: <strong>${matchMistakes}</strong></div>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button class="btn btn-green" type="button" onclick="markMatchedRoundGreen()">🟢 Đánh dấu Xanh cả ${items.length} từ vừa ghép!</button>
            <button class="btn btn-primary" type="button" onclick="matchRound = null; render();">Chơi ván tiếp theo ➡️</button>
          </div>
        </div>
      ` : `
        <div class="match-board">
          <div class="match-col">
            ${leftTiles.map(item => {
              const isMatched = matchedIds.has(item.id);
              const isSelected = matchSelectedLeft === item.id;
              const isWrong = matchWrongPair && matchWrongPair.left === item.id;
              const cls = `match-tile ${isMatched ? "matched" : ""} ${isSelected ? "selected" : ""} ${isWrong ? "wrong" : ""}`;
              return `<div class="${cls}" onclick="pickMatchTile('left', ${item.id})">
                <span class="trad-font" style="font-size:1.55rem;">${escapeHtml(item.trad)}</span>
                ${showPinyin ? `<span style="font-size:0.85rem; color:var(--primary); font-weight:600;">${escapeHtml(item.pinyin)}</span>` : ""}
              </div>`;
            }).join("")}
          </div>
          <div class="match-col">
            ${rightTiles.map(item => {
              const isMatched = matchedIds.has(item.id);
              const isSelected = matchSelectedRight === item.id;
              const isWrong = matchWrongPair && matchWrongPair.right === item.id;
              const cls = `match-tile ${isMatched ? "matched" : ""} ${isSelected ? "selected" : ""} ${isWrong ? "wrong" : ""}`;
              return `<div class="${cls}" onclick="pickMatchTile('right', ${item.id})">
                <span style="font-size:0.98rem;">${escapeHtml(item.meaning)}</span>
              </div>`;
            }).join("")}
          </div>
        </div>
      `}
    </div>
  `;
}

function pickMatchTile(side, id) {
  if (!matchRound || matchRound.matchedIds.has(id)) return;
  matchWrongPair = null;

  if (side === "left") {
    matchSelectedLeft = (matchSelectedLeft === id) ? null : id;
    const item = vocab.find(v => v.id === id);
    if (item && matchSelectedLeft === id) speakChinese(item.trad);
  } else {
    matchSelectedRight = (matchSelectedRight === id) ? null : id;
  }

  if (matchSelectedLeft !== null && matchSelectedRight !== null) {
    if (matchSelectedLeft === matchSelectedRight) {
      matchRound.matchedIds.add(matchSelectedLeft);
      matchSelectedLeft = null;
      matchSelectedRight = null;
    } else {
      matchMistakes++;
      matchWrongPair = { left: matchSelectedLeft, right: matchSelectedRight };
      matchSelectedLeft = null;
      matchSelectedRight = null;
    }
  }
  render();
}

function markMatchedRoundGreen() {
  if (!matchRound) return;
  let changed = 0;
  const changesMap = {};
  matchRound.items.forEach(it => {
    const real = vocab.find(v => v.id === it.id);
    if (real && real.status !== "green") {
      real.status = "green";
      changesMap[real.id] = "green";
      changed++;
    }
  });
  saveProgress();
  if (changed > 0 && typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.queueChanges(changesMap);
  }
  showToast(`🟢 Đã chuyển ${changed} từ sang Xanh!`);
  matchRound = null;
  render();
}

// ==========================================
// 5. LISTENING PRACTICE MODE (Luyện nghe Đài Loan)
// ==========================================
function buildListenQuestion(list) {
  if (list.length === 0) return null;
  const target = list[Math.floor(Math.random() * list.length)];
  const pool = vocab.filter(v => v.id !== target.id);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const distractors = [];
  const used = new Set([target.trad]);
  for (const cand of pool) {
    if (!used.has(cand.trad)) {
      used.add(cand.trad);
      distractors.push(cand);
      if (distractors.length === 3) break;
    }
  }
  const options = [target, ...distractors];
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return { target, options, pickedId: null };
}

function renderListen(ws, list) {
  if (list.length === 0) return emptyStateHTML(ws);
  if (!listenQuestion) {
    listenQuestion = buildListenQuestion(list);
    listenAnswered = false;
    listenFeedback = null;
    setTimeout(() => speakChinese(listenQuestion.target.trad), 120);
  }
  const { target, options, pickedId } = listenQuestion;

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>🎧 Luyện Nghe Giọng Đài Loan • Chuỗi đúng: <strong>${listenStreak}</strong></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" type="button" onclick="listenSubMode = listenSubMode === 'choice' ? 'dictation' : 'choice'; listenQuestion = null; render();">
            🔄 Dạng bài: <strong>${listenSubMode === "choice" ? "Nghe → Chọn thẻ" : "Nghe → Gõ chữ Hán"}</strong>
          </button>
        </div>
      </div>

      <div style="text-align:center; padding:18px 10px;">
        ${statusBadgeHTML(target.status, true)}
        <div style="margin:14px 0; display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
          <button class="btn btn-primary" type="button" style="font-size:1.05rem; padding:12px 22px;" onclick="speakWordById(${target.id}, 0.92)">
            🔊 Nghe phát âm
          </button>
          <button class="btn" type="button" onclick="speakWordById(${target.id}, 0.62)">
            🐢 Nghe chậm
          </button>
        </div>
        ${(showPinyin && listenAnswered) ? `<div class="fc-pinyin">${escapeHtml(target.pinyin)}</div>` : ""}
      </div>

      ${listenSubMode === "choice" ? `
        <div class="quiz-grid">
          ${options.map(opt => {
            let cls = "quiz-opt";
            if (listenAnswered) {
              if (opt.id === target.id) cls += " correct";
              else if (opt.id === pickedId) cls += " wrong";
            }
            return `<button class="${cls}" type="button" ${listenAnswered ? "disabled" : ""} onclick="answerListenChoice(${opt.id})">
              <div class="trad-font" style="font-size:1.45rem;">${escapeHtml(opt.trad)}</div>
              ${(showPinyin || listenAnswered) ? `<div style="font-size:0.85rem; color:var(--primary);">${escapeHtml(opt.pinyin)}</div>` : ""}
              <div style="font-size:0.9rem; color:var(--muted); margin-top:2px;">${escapeHtml(opt.meaning)}</div>
            </button>`;
          }).join("")}
        </div>
        ${listenAnswered ? `
          <div style="text-align:center; margin-top:20px; display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            ${target.status !== "green" ? `<button class="btn btn-green" type="button" onclick="setWordStatus(${target.id}, 'green'); listenQuestion = null; render();">🟢 Đánh dấu Xanh &amp; Câu tiếp</button>` : ""}
            <button class="btn btn-primary" type="button" onclick="listenQuestion = null; render();">Câu nghe tiếp theo ➡️</button>
          </div>
        ` : ""}
      ` : `
        <div style="text-align:center;">
          <div style="font-size:0.88rem; color:var(--muted);">Nghe âm thanh và gõ lại chữ Hán Phồn thể (hoặc Giản thể):</div>
          <input id="listenDictationInput" class="typing-input trad-font" type="text" placeholder="Gõ chữ Hán bạn nghe được..." autocomplete="off"
            onkeydown="if(event.key==='Enter') checkListenDictation()" />
          <button class="btn btn-primary" type="button" onclick="checkListenDictation()">✔️ Kiểm tra (Enter)</button>

          ${listenFeedback ? `
            <div class="feedback-box ${listenFeedback.ok ? "fb-ok" : "fb-err"}">
              <div>${escapeHtml(listenFeedback.title)}</div>
              <div class="trad-font" style="font-size:1.5rem; margin:6px 0;">${escapeHtml(target.trad)} — ${escapeHtml(target.pinyin)}</div>
              <div style="margin-bottom:10px;">Nghĩa: <strong>${escapeHtml(target.meaning)}</strong></div>
              <button class="btn btn-primary" type="button" onclick="listenQuestion = null; render();">Câu nghe tiếp theo ➡️</button>
            </div>
          ` : ""}
        </div>
      `}
    </div>
  `;
  if (listenSubMode === "dictation" && !listenFeedback) {
    setTimeout(() => {
      const inp = document.getElementById("listenDictationInput");
      if (inp && !syncModalOpen && !isLessonPopoverOpen()) inp.focus();
    }, 40);
  }
}

function answerListenChoice(optId) {
  if (listenAnswered || !listenQuestion) return;
  listenAnswered = true;
  listenQuestion.pickedId = optId;
  if (optId === listenQuestion.target.id) listenStreak++;
  else listenStreak = 0;
  render();
}

function checkListenDictation() {
  if (!listenQuestion) return;
  if (listenFeedback) {
    listenQuestion = null;
    render();
    return;
  }
  const inp = document.getElementById("listenDictationInput");
  if (!inp) return;
  const ans = inp.value.trim();
  if (!ans) return;

  const target = listenQuestion.target;
  const validSet = new Set([
    ...normalizeHanziVariants(target.trad),
    ...normalizeHanziVariants(target.simp)
  ]);
  if (validSet.has(ans)) {
    listenStreak++;
    listenFeedback = { ok: true, title: "🎉 Nghe và gõ chính xác!" };
  } else {
    listenStreak = 0;
    listenFeedback = { ok: false, title: `❌ Bạn gõ "${ans}". Đáp án đúng là:` };
  }
  render();
}

// ==========================================
// 6. COMPOUND WORD BUILDER (Ghép Từ Đa Âm Tiết)
// ==========================================
function extractCleanCompound(trad) {
  const primary = String(trad || "").split("/")[0].trim();
  return primary.replace(/[（）().…\s]/g, "");
}

function buildCompoundQuestion(list) {
  const multiWords = list.filter(v => extractCleanCompound(v.trad).length >= 2);
  if (multiWords.length === 0) return null;

  const target = multiWords[Math.floor(Math.random() * multiWords.length)];
  const cleanWord = extractCleanCompound(target.trad);
  const targetChars = Array.from(cleanWord);

  const distractorPool = [];
  const forbidden = new Set(targetChars);
  vocab.forEach(v => {
    const w = extractCleanCompound(v.trad);
    for (const ch of Array.from(w)) {
      if (!forbidden.has(ch) && /[\u4e00-\u9fff]/.test(ch)) {
        distractorPool.push(ch);
      }
    }
  });
  const uniqueDistractors = Array.from(new Set(distractorPool));
  for (let i = uniqueDistractors.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [uniqueDistractors[i], uniqueDistractors[j]] = [uniqueDistractors[j], uniqueDistractors[i]];
  }

  const totalTiles = Math.max(6, targetChars.length + 3);
  const neededDistractors = Math.max(2, totalTiles - targetChars.length);
  const chosenDistractors = uniqueDistractors.slice(0, neededDistractors);

  const bank = [...targetChars, ...chosenDistractors].map((ch, idx) => ({
    bankIdx: idx,
    char: ch,
    used: false
  }));
  for (let i = bank.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [bank[i], bank[j]] = [bank[j], bank[i]];
  }
  bank.forEach((b, i) => { b.bankIdx = i; });

  return {
    target,
    cleanWord,
    targetChars,
    slots: new Array(targetChars.length).fill(null),
    bank,
    status: "playing" // 'playing' | 'correct' | 'wrong'
  };
}

function renderCompound(ws, list) {
  if (list.length === 0) return emptyStateHTML(ws);
  if (!compoundState) {
    compoundState = buildCompoundQuestion(list);
  }
  if (!compoundState) {
    ws.innerHTML = `<div class="card-box" style="text-align:center; padding:48px 20px;">
      <h2>🧩 Không có từ ghép đa âm tiết (≥ 2 chữ Hán) trong bộ lọc này</h2>
      <p style="color:var(--muted); margin:10px 0 20px;">Các từ đang lọc đều là từ đơn 1 chữ Hán. Hãy chọn thêm bài học hoặc chuyển bộ lọc trạng thái.</p>
      <button class="btn btn-primary" type="button" onclick="setStatusFilter('need')">🎯 Xem tất cả từ Cần học</button>
    </div>`;
    return;
  }

  const { target, targetChars, slots, bank, status } = compoundState;

  ws.innerHTML = `
    <div class="card-box">
      <div class="fc-topbar">
        <div>🧩 Ghép từ ghép (${targetChars.length} chữ Hán) • ${escapeHtml(target.lesson)} • Chuỗi đúng: <strong>${compoundStreak}</strong></div>
        <button class="btn" type="button" onclick="compoundState = null; render();">🔀 Đổi từ khác</button>
      </div>

      <div style="text-align:center; padding:12px 10px 8px;">
        ${statusBadgeHTML(target.status, true)}
        <div class="typing-meaning" style="margin-top:14px; margin-bottom:10px;">${escapeHtml(target.meaning)}</div>
        ${showPinyin ? `<div class="fc-pinyin" style="font-size:1.1rem; margin-bottom:8px;">${escapeHtml(target.pinyin)}</div>` : ""}
        <button class="btn" type="button" onclick="speakWordById(${target.id})">🔊 Nghe phát âm gợi ý</button>

        <!-- Dashed Target Slots -->
        <div class="compound-slots">
          ${slots.map((bIdx, sIdx) => {
            const ch = bIdx !== null ? bank[bIdx].char : "";
            let cls = "c-slot trad-font";
            if (bIdx !== null) cls += " filled";
            if (status === "correct") cls += " ok";
            else if (status === "wrong") cls += " err";
            return `<div class="${cls}" onclick="removeCompoundSlot(${sIdx})" title="${bIdx !== null ? "Bấm để gỡ chữ này ra" : "Ô trống số " + (sIdx + 1)}">${escapeHtml(ch)}</div>`;
          }).join("")}
        </div>

        <!-- Character Tile Bank -->
        <div class="compound-bank">
          ${bank.map(tile => `
            <button class="c-tile trad-font" type="button" ${tile.used || status === "correct" ? "disabled" : ""} onclick="pickCompoundBankTile(${tile.bankIdx})">
              ${escapeHtml(tile.char)}
            </button>
          `).join("")}
        </div>

        ${status === "wrong" ? `
          <div class="feedback-box fb-err" style="margin-top:20px;">
            <div>❌ Chưa đúng thứ tự hoặc chọn nhầm chữ!</div>
            <button class="btn" type="button" style="margin-top:8px;" onclick="clearAllCompoundSlots()">🔄 Xóa các ô để ghép lại</button>
          </div>
        ` : ""}

        ${status === "correct" ? `
          <div class="feedback-box fb-ok" style="margin-top:20px;">
            <div style="font-size:1.05rem;">🎉 Chính xác! <span class="trad-font" style="font-size:1.35rem;">${escapeHtml(target.trad)}</span> (${escapeHtml(target.pinyin)})</div>
            <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap; margin-top:10px;">
              ${target.status !== "green" ? `<button class="btn btn-green" type="button" onclick="setWordStatus(${target.id}, 'green'); compoundState = null; render();">🟢 Đánh dấu Xanh &amp; Từ tiếp</button>` : ""}
              <button class="btn btn-primary" type="button" onclick="compoundState = null; render();">Từ tiếp theo ➡️</button>
            </div>
          </div>
        ` : ""}
      </div>
    </div>
  `;
}

function pickCompoundBankTile(bankIdx) {
  if (!compoundState || compoundState.status === "correct") return;
  const tile = compoundState.bank[bankIdx];
  if (!tile || tile.used) return;

  const emptyIdx = compoundState.slots.indexOf(null);
  if (emptyIdx === -1) return;

  tile.used = true;
  compoundState.slots[emptyIdx] = bankIdx;
  compoundState.status = "playing";

  if (!compoundState.slots.includes(null)) {
    const assembled = compoundState.slots.map(idx => compoundState.bank[idx].char).join("");
    if (assembled === compoundState.cleanWord) {
      compoundState.status = "correct";
      compoundStreak++;
      speakChinese(compoundState.target.trad);
    } else {
      compoundState.status = "wrong";
      compoundStreak = 0;
    }
  }
  render();
}

function removeCompoundSlot(slotIdx) {
  if (!compoundState || compoundState.status === "correct") return;
  const bankIdx = compoundState.slots[slotIdx];
  if (bankIdx === null) return;
  compoundState.bank[bankIdx].used = false;
  compoundState.slots[slotIdx] = null;
  compoundState.status = "playing";
  render();
}

function clearAllCompoundSlots() {
  if (!compoundState) return;
  compoundState.slots.fill(null);
  compoundState.bank.forEach(t => { t.used = false; });
  compoundState.status = "playing";
  render();
}

// ==========================================
// 7. TABLE MODE (Bảng từ & Xuất dữ liệu)
// ==========================================
function renderTable(ws, list) {
  const prevSearch = document.getElementById("tableSearchInput");
  const hadFocus = prevSearch && document.activeElement === prevSearch;
  const selStart = hadFocus ? prevSearch.selectionStart : null;
  const selEnd = hadFocus ? prevSearch.selectionEnd : null;

  const q = tableSearch.trim().toLowerCase();
  const rows = list.filter(v =>
    !q ||
    v.trad.toLowerCase().includes(q) ||
    v.simp.toLowerCase().includes(q) ||
    v.pinyin.toLowerCase().includes(q) ||
    v.meaning.toLowerCase().includes(q) ||
    v.lesson.toLowerCase().includes(q)
  );

  ws.innerHTML = `
    <div class="card-box">
      <div class="table-tools">
        <input id="tableSearchInput" class="search-input" type="text" placeholder="🔍 Tìm chữ Hán, Pinyin, nghĩa Việt..." value="${escapeHtml(tableSearch)}"
          oninput="tableSearch = this.value; render();" />
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-green" type="button" onclick="markAllDisplayedGreen()">🟢 Đánh dấu Xanh (${rows.length} từ đang lọc)</button>
          <button class="btn btn-primary" type="button" onclick="copyToSheets()">📋 Copy qua Google Sheets</button>
          <button class="btn" type="button" onclick="resetAllProgress()">🔄 Reset gốc</button>
        </div>
      </div>

      <div style="font-size:0.83rem; color:var(--muted); margin-bottom:10px;">
        Hiển thị <strong>${rows.length}</strong> từ (thuộc <strong>${selectedLessons.size}</strong> bài đã tick) • ${showPinyin ? "Đang hiện cột Pinyin" : "Đang ẩn cột Pinyin (bật lại ở nút Pinyin phía trên)"}.
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:98px;">Trạng thái</th>
              <th>Phồn thể</th>
              <th>Giản thể</th>
              ${showPinyin ? `<th>Pinyin</th>` : ""}
              <th>Nghĩa Tiếng Việt</th>
              <th>Bài học</th>
              <th style="width:52px;">Âm</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(v => `
              <tr>
                <td>
                  <div class="status-switch">
                    <button class="mini-dot g ${v.status === "green" ? "active" : ""}" type="button" title="Đã thuộc (Xanh)" onclick="setWordStatus(${v.id}, 'green')">🟢</button>
                    <button class="mini-dot r ${v.status === "red" ? "active" : ""}" type="button" title="Hay quên (Đỏ)" onclick="setWordStatus(${v.id}, 'red')">🔴</button>
                    <button class="mini-dot w ${v.status === "white" ? "active" : ""}" type="button" title="Chưa học (Trắng)" onclick="setWordStatus(${v.id}, 'white')">⚪</button>
                  </div>
                </td>
                <td class="trad-font" style="font-size:1.25rem; font-weight:700;">${escapeHtml(v.trad)}</td>
                <td class="trad-font" style="font-size:1.1rem; color:var(--muted);">${escapeHtml(v.simp)}</td>
                ${showPinyin ? `<td style="color:var(--primary); font-weight:600;">${escapeHtml(v.pinyin)}</td>` : ""}
                <td>${escapeHtml(v.meaning)}</td>
                <td style="font-size:0.8rem; color:var(--muted);">${escapeHtml(v.lesson)}</td>
                <td><button class="btn" type="button" style="padding:4px 8px;" onclick="speakWordById(${v.id})">🔊</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  if (hadFocus) {
    const nextSearch = document.getElementById("tableSearchInput");
    if (nextSearch) {
      nextSearch.focus();
      if (selStart !== null && selEnd !== null) {
        try {
          nextSearch.setSelectionRange(selStart, selEnd);
        } catch (e) {
          // Ignore selection error
        }
      }
    }
  }
}

function markAllDisplayedGreen() {
  const list = getFilteredList();
  const q = tableSearch.trim().toLowerCase();
  const rows = list.filter(v =>
    !q ||
    v.trad.toLowerCase().includes(q) ||
    v.simp.toLowerCase().includes(q) ||
    v.pinyin.toLowerCase().includes(q) ||
    v.meaning.toLowerCase().includes(q) ||
    v.lesson.toLowerCase().includes(q)
  );
  if (!rows.length) return;
  if (!confirm(`Đánh dấu đã thuộc (🟢 Xanh) cho toàn bộ ${rows.length} từ đang hiển thị?`)) return;
  const changesMap = {};
  rows.forEach(v => {
    if (v.status !== "green") {
      v.status = "green";
      changesMap[v.id] = "green";
    }
  });
  saveProgress();
  if (Object.keys(changesMap).length > 0 && typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.queueChanges(changesMap);
  }
  render();
  showToast(`🟢 Đã chuyển ${rows.length} từ sang Xanh!`);
}

function copyToSheets() {
  const list = getFilteredList();
  const header = ["Trạng thái", "Bài", "Phồn thể", "Giản thể", "Pinyin", "Nghĩa Tiếng Việt"].join("\t");
  const lines = list.map(v => {
    const st = v.status === "green" ? "Xanh (Đã thuộc)" : v.status === "red" ? "Đỏ (Cần ôn)" : "Trắng (Chưa học)";
    return [st, v.lesson, v.trad, v.simp, v.pinyin, v.meaning].join("\t");
  });
  const tsv = [header, ...lines].join("\n");
  if (!navigator.clipboard || !navigator.clipboard.writeText) {
    showToast("Không thể truy cập clipboard, hãy thử trên Chrome/Edge.");
    return;
  }
  navigator.clipboard.writeText(tsv).then(() => {
    showToast(`📋 Đã copy ${list.length} từ! Bạn có thể Ctrl+V thẳng vào Google Sheets.`);
  }).catch(() => {
    showToast("Không thể truy cập clipboard, hãy thử trên Chrome/Edge.");
  });
}

function exportProgressJSON() {
  const map = getFullProgressMap();
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), progress: map }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tiendo-tuvung-quyen1-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("💾 Đã tải xuống file sao lưu tiến độ (.json)!");
}

function importProgressJSON(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const parsed = JSON.parse(ev.target.result);
      const map = parsed.progress || parsed;
      if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("INVALID");
      let applied = 0;
      vocab.forEach(v => {
        if (Object.prototype.hasOwnProperty.call(map, v.id) && VALID_STATUS_SET.has(map[v.id])) {
          v.status = map[v.id];
          applied++;
        }
      });
      if (applied === 0) throw new Error("EMPTY");
      saveProgress();
      render();
      if (typeof CloudSync !== "undefined" && CloudSync) {
        CloudSync.replaceAll(getFullProgressMap(), getCurrentPrefs());
      }
      showToast("📂 Đã khôi phục tiến độ từ file sao lưu & đồng bộ lên Cloud!");
    } catch (err) {
      showToast("❌ File sao lưu không hợp lệ.");
    } finally {
      e.target.value = "";
    }
  };
  reader.readAsText(file);
}

function resetAllProgress() {
  if (!confirm("Bạn có chắc muốn đặt lại toàn bộ trạng thái về màu Xanh / Đỏ / Trắng ban đầu?")) return;
  SafeStorage.removeItem(STORAGE_KEY);
  vocab.forEach(v => { v.status = v.initialStatus; });
  updateStats();
  renderLessonChecklist();
  render();
  if (typeof CloudSync !== "undefined" && CloudSync) {
    CloudSync.replaceAll(getFullProgressMap(), getCurrentPrefs());
  }
  showToast("🔄 Đã khôi phục về danh sách gốc!");
}

// Keyboard shortcuts for Flashcard mode & Modal Escape
document.addEventListener("keydown", e => {
  if (isLessonPopoverOpen()) {
    if (e.key === "Escape") closeLessonPopover(true);
    else if (e.key === "Tab") trapDialogFocus(e, document.getElementById("lessonPopover"));
    return;
  }
  if (syncModalOpen) {
    if (e.key === "Escape") closeSyncModal(true);
    else if (e.key === "Tab") trapDialogFocus(e, document.getElementById("syncModalBackdrop"));
    return;
  }
  if (currentMode !== "flashcard") return;
  if (document.activeElement && ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  const list = getFilteredList();
  if (!list.length) return;
  const card = list[fcIndex];

  if (e.code === "Space") {
    e.preventDefault();
    toggleFlashcardFlip(card.id);
  } else if (e.key.toLowerCase() === "s") {
    speakChinese(card.trad);
  } else if (e.key === "1") {
    setWordStatus(card.id, "red", true);
  } else if (e.key === "2") {
    setWordStatus(card.id, "white", true);
  } else if (e.key === "3") {
    setWordStatus(card.id, "green", true);
  } else if (e.key === "ArrowRight") {
    fcIndex = (fcIndex + 1) % list.length;
    fcFlipped = false;
    render();
  } else if (e.key === "ArrowLeft") {
    fcIndex = (fcIndex - 1 + list.length) % list.length;
    fcFlipped = false;
    render();
  }
});

if ("speechSynthesis" in window) {
  window.speechSynthesis.onvoiceschanged = () => {};
}

init();
