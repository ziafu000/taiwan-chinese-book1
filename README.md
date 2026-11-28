# 時代華語 1 — Học Từ Vựng Tiếng Trung Phồn Thể

Ứng dụng web học **798 từ vựng Tiếng Trung Phồn thể** (giáo trình **時代華語 1** — *中文基礎* + *第一課 → 第十六課*), thuần HTML/CSS/JS không cần framework, hoạt động mượt cả khi ngoại tuyến (offline-first) và đồng bộ tiến độ thời gian thực giữa PC & điện thoại qua **Google Sheets + Google Apps Script**.

## Tính năng chính

- **7 chế độ luyện tập đầy đủ:**
  1. 🃏 **Flashcard** (lật thẻ, phím tắt `Space / S / 1 / 2 / 3 / ← / →`, tự phát âm giọng Đài Loan `zh-TW`)
  2. ⌨️ **Gõ chữ Hán** (chấp nhận Phồn thể & Giản thể, tự động tô Xanh khi gõ đúng)
  3. ⚡ **Trắc nghiệm 4 đáp án** (3 chiều: *Hán → Việt*, *Việt → Hán*, *Hán → Pinyin*)
  4. 🔗 **Nối thẻ ghép cặp** (6 cặp ngẫu nhiên, đánh dấu Xanh cả bộ sau khi hoàn thành)
  5. 🎧 **Luyện nghe giọng Đài Loan** (*Nghe → Chọn thẻ* & *Nghe → Gõ chữ Hán*, có nút nghe chậm)
  6. 🧩 **Ghép từ đa âm tiết** (ghép từng chữ Hán theo đúng thứ tự với các ký tự gây nhiễu)
  7. 📋 **Bảng từ** (tìm kiếm nhanh, chuyển màu từng từ, Copy TSV sang Google Sheets, Reset gốc)
- **Bộ lọc linh hoạt:** lọc theo trạng thái (`🟢 Xanh` / `🔴 Đỏ` / `⚪ Trắng`), bật/tắt Pinyin toàn cục, chọn nhiều bài học cùng lúc.
- **Đồng bộ đám mây Offline-First:**
  - Cập nhật UI & `localStorage` tức thì (0ms), gom nhóm (debounce ~800ms) gửi theo lô về Google Sheets.
  - Hàng đợi `pendingChanges` lưu bền vững trên máy — tự động gửi lại khi có mạng (`online`) hoặc khi bấm **🔄 Đồng bộ ngay**.
  - Luôn đẩy thay đổi cục bộ lên trước rồi mới kéo dữ liệu mới về (tránh ghi đè tiến độ học lúc mất mạng).
  - Hỗ trợ cài lên màn hình chính iOS/Android (PWA `manifest.json` + icon).
  - Vẫn giữ nguyên tính năng **💾 Xuất sao lưu** & **📂 Nhập sao lưu** (`.json`, nhập sẽ đồng bộ `replaceAll` lên Cloud).

## Cấu trúc thư mục

```text
├── index.html                   # Trang chính + PWA meta tags + Modal Cài đặt Sync
├── manifest.json                # Cấu hình PWA (Add to Home Screen)
├── styles.css                   # Giao diện Responsive (Mobile 360px+ & Desktop)
├── icons/                       # Icon ứng dụng (SVG, 192px, 512px, Apple Touch Icon)
├── data/vocab.js                # 798 từ vựng & 17 bài học (INITIAL_VOCAB, LESSONS)
├── js/sync.js                   # Engine đồng bộ Offline-First (CORS-safe, retry queue)
├── js/app.js                    # Logic 7 chế độ học + giao diện Sync
├── apps-script/Code.gs          # Backend Google Apps Script (không chứa bí mật)
├── .github/workflows/deploy.yml # Tự động deploy GitHub Pages khi push vào main
└── tests/                       # Bộ kiểm thử tự động (Node built-in test runner)
```

## Kiến trúc Google Sheets & Apps Script

Backend lưu trữ trong 2 sheet riêng biệt và **tuyệt đối không chạm vào các sheet gốc** (`Sheet1`, `tổng hợp`):

1. **`sync_progress`**: `id | trad | pinyin | meaning | lesson | status | updated_at` (798 dòng, cố định hàng tiêu đề, Conditional Formatting tự tô màu cả dòng `A2:G` theo cột `status` (`F`) `green` / `red` / `white`).
2. **`sync_meta`**: `key | value` lưu `revision` (số nguyên tăng dần), `updatedAt` (ISO-8601) và `prefs_json` (`showPinyin`, `selectedLessons`).

### Triển khai / cập nhật Apps Script

1. Mở Google Sheet → **Extensions (Tiện ích mở rộng) → Apps Script**.
2. Dán toàn bộ nội dung file [`apps-script/Code.gs`](apps-script/Code.gs) vào trình soạn thảo và lưu lại. *(Có thể chạy hàm `setupSyncSheets()` trong Apps Script Editor để tạo/kiểm tra `sync_progress` & `sync_meta`, tự động bỏ cột `simp` trên sheet 8 cột cũ mà vẫn giữ nguyên toàn bộ tiến độ, và áp lại Conditional Formatting tô màu cả dòng `A2:G` lên sheet `sync_progress` hiện có mà không chạm vào `Sheet1` / `tổng hợp`.)*
3. Vào **Project Settings (Cài đặt dự án) → Script Properties** → thêm khóa `SYNC_PIN` với mã PIN bí mật của bạn *(không bao giờ ghi PIN vào mã nguồn)*.
4. Chọn **Deploy → New deployment → Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Sao chép **Web App URL** (`/exec`) và cấu hình vào `DEFAULT_SYNC_URL` trong `js/sync.js` (hoặc nhập trực tiếp trong mục **⚙️ Cài đặt Sync**).

## Kết nối thiết bị mới (PC / Điện thoại)

- **Cách 1 (Nhanh nhất):** Mở đường dẫn trang web kèm tham số `?pin=<MÃ_PIN_CỦA_BẠN>` (URL Web App đã được cấu hình sẵn trong ứng dụng). Ứng dụng sẽ tự động lưu mã PIN vào trình duyệt, xóa `?pin=` khỏi thanh địa chỉ và tải ngay tiến độ mới nhất từ Google Sheets.
- **Cách 2 (Thủ công):** Bấm nút **⚙️ Cài đặt Sync** trên thanh tiêu đề → nhập mã PIN (và chỉnh URL nếu cần) → bấm **☁️ Lưu & Đồng bộ**.
- **Thêm vào màn hình chính điện thoại:**
  - **iOS (Safari):** Bấm nút Chia sẻ (Share) → *Thêm vào MH chính (Add to Home Screen)*.
  - **Android (Chrome):** Menu `⋮` → *Cài đặt ứng dụng / Thêm vào màn hình chính*.

## Kiểm thử cục bộ

```bash
npm test
```
