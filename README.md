# IngatBelanjaan

Aplikasi *local-first* untuk mencatat, menganalisis, dan memantau pengeluaran pribadi maupun bersama—baik lewat **scan foto struk (OCR)** maupun **input manual**, dilengkapi analitik interaktif dan asisten **Tanya AI** *read-only* berbasis Groq.

---

## Fitur Utama

- **Beranda & Pencatatan Pengeluaran**
  - Ringkasan total belanja bulanan, indikator perbandingan dengan bulan lalu, serta daftar pengeluaran terbaru.
  - **Input manual** dengan hitung otomatis (`Qty × Harga Satuan → Subtotal → Total`), validasi inline, serta **Undo** saat menghapus catatan (*soft-delete* dapat dipulihkan).
  - **Scan foto struk** lewat kamera (`react-webcam`) atau unggah gambar, diproses oleh background worker OCR, lalu ditinjau/dikoreksi sebelum dikonfirmasi.
- **Buku Bersama (Tracker)**
  - Setiap pengguna otomatis memiliki **Dompet Pribadi** dan dapat membuat **Buku Bersama** untuk kolaborasi belanja (misal kos, liburan, rumah tangga).
  - Undangan via tautan/kode undangan berbatas waktu & kuota, manajemen nama buku, hapus buku (pemilik), keluarkan anggota (pemilik), serta keluar dari buku (anggota).
- **Anggaran (Budgeting)**
  - Wizard 3 langkah penetapan target anggaran pada buku bersama (periode bulanan, kustom tanggal, atau sepanjang waktu).
  - Visualisasi progres anggaran dengan status **Aman**, **Hampir penuh**, **Melebihi batas**, dan penanda **Periode berakhir**.
- **Analitik & Ekspor CSV**
  - Navigasi periode per bulan, grafik tren pengeluaran harian (ApexCharts), rincian kategori, **Toko Teratas**, **Item Teratas**, daftar seluruh pengeluaran pada periode terpilih, dan **Ekspor CSV**.
- **Chatbot Insight (Tanya AI)**
  - Asisten keuangan *read-only* dengan arsitektur **Tool-First Groq LLM** (membutuhkan persetujuan pengguna terlebih dahulu).
  - Mendukung 7 tool analitik *read-only*: `list_ledgers`, `get_spending_summary` (per kategori, toko, hari, bulan, item, & rata-rata), `compare_periods`, `search_items` (agregasi sepanjang waktu: frekuensi transaksi, total kuantitas, min/maks, & riwayat pembelian), `get_recent_receipts`, `get_budget_status`, dan `get_ledger_members`.
  - Filter **Buku yang Dipantau AI** (Dompet Pribadi selalu aktif; buku bersama dapat dipilih), tabel rincian otomatis, dan verifikasi angka (*numeric verifier*) terhadap hasil query database.
- **Keamanan & Operasional Lokal**
  - Autentikasi sesi berbasis cookie + proteksi CSRF + hashing password Argon2.
  - Backup SQLite *online* (aman dijalankan saat aplikasi aktif) lengkap dengan arsip foto struk, manifest versi schema, dan perintah restore aman.

---

## Arsitektur & Tech Stack

```mermaid
flowchart LR
    UI["Frontend\nReact + TypeScript + Vite\nTailwind CSS v4 + ApexCharts"] --> API["Backend API\nFlask 3.1 + Waitress\nPydantic Settings + Argon2"]
    API --> DB[("SQLite WAL\nSchema v6")]
    API --> FS[("Local Storage\nstorage/receipts & backups")]
    API --> GROQ["Groq API\nTool-First Read-Only LLM"]
    WRK["OCR Worker\npython tasks.py worker"] --> DB
    WRK --> FS
    WRK -. "opsional" .-> OCR["PaddleOCR Lokal\nCPU / GPU"]
```

| Lapisan | Teknologi |
| --- | --- |
| **Backend** | Python 3.12, Flask 3.1, Waitress, SQLite (migrasi `PRAGMA user_version` v6), Pydantic Settings, Argon2 (`argon2-cffi`), Pillow, HTTPX, PaddleOCR (opsional), Groq OpenAI-compatible API |
| **Frontend** | React, TypeScript, Vite, Tailwind CSS v4, React Router v7, ApexCharts, React Webcam, Sargam Icons |
| **Pengujian & Lint** | Pytest, Ruff (backend); Vitest, Testing Library, Playwright, ESLint, Prettier (frontend) |

---

## Struktur Proyek

```text
ingatbelanja_v2/
├── backend/
│   ├── app/                # Flask API, auth, chat_tools, llm, verifier, worker, OCR parser
│   ├── migrations/         # Migrasi SQL berurutan (0001_init.sql .. 0006_budget_period_dates.sql)
│   ├── tests/              # Suite unit & integration test (Pytest)
│   ├── requirements.txt
│   └── requirements-dev.txt
├── frontend/
│   ├── src/
│   │   ├── pages/          # Home, Analitik, Buku, Detail Buku, Anggaran, Scan, Manual, Chat
│   │   ├── components/     # ExpenseEditor, BudgetCard, RecentExpenses, Modal, Toast, dll.
│   │   ├── context/        # SessionContext, LedgerContext, LedgerSelectionContext, ToastContext
│   │   └── lib/            # API client, routes, currency formatter, page transitions
│   └── package.json
├── docs/                   # Dokumentasi tambahan
├── spike/                  # Prototype OCR Phase 1 (tidak dipakai di pipeline production)
├── storage/                # Database SQLite, foto struk, & backup lokal (diabaikan Git)
├── .env.example            # Template konfigurasi lingkungan
├── tasks.py                # CLI terpadu untuk setup, migrasi, server, worker, backup, & quality gate
└── LICENSE                 # Apache License 2.0
```

---

## Setup Awal (Windows)

**Prasyarat:** Python 3.12, Node.js LTS, dan npm. Jalankan perintah berikut dari
PowerShell pada root proyek (`D:\ingatbelanja`).

```powershell
py -3.12 tasks.py setup
copy .env.example .env
.\.venv\Scripts\python.exe tasks.py doctor
.\.venv\Scripts\python.exe tasks.py migrate
```

Perintah `setup` membuat `.venv`, memasang dependency backend dan frontend, serta
membuat folder `storage/`. Gunakan interpreter proyek (`.venv`) untuk semua
perintah backend agar dependency yang dipasang digunakan:

```powershell
.\.venv\Scripts\python.exe tasks.py doctor
.\.venv\Scripts\python.exe tasks.py migrate
```

Jika `setup` dari checkout lama gagal pada import `pydantic`, ambil perubahan
terbaru terlebih dahulu lalu jalankan ulang `python tasks.py setup`. `tasks.py`
kini menunda import backend sampai dependency setup selesai dipasang.

Opsional — isi data demo lokal (2 akun sintetis `demo_alice` & `demo_bob`, 1 buku bersama, dan 20 struk terkonfirmasi):

```powershell
python tasks.py demo
```

> Akun demo memakai password `demo-password-123`. Jangan gunakan akun/password demo untuk data pribadi.

---

## Menjalankan Aplikasi

Buka 2–3 terminal terpisah dari root proyek:

1. **Backend API** (`http://localhost:8000`, health check di `http://localhost:8000/api/health`):
   ```powershell
   python tasks.py api
   ```
2. **Background Worker OCR** *(opsional; diperlukan untuk memproses antrean scan foto struk)*:
   ```powershell
   python tasks.py worker
   ```
3. **Frontend Development Server** (`http://localhost:5173`):
   ```powershell
   cd frontend
   npm run dev
   ```

Buka `http://localhost:5173` di browser, bukan port `8000`. Backend harus tetap
berjalan karena Vite meneruskan request `/api` ke `http://localhost:8000`.
Perintah `python tasks.py dev` hanya menjalankan backend; frontend tetap perlu
dijalankan dengan `npm run dev` pada terminal kedua.

> Backend berjalan tanpa *auto-reload*. Setelah mengubah kode Python di `backend/`, restart proses `python tasks.py api` (dan `worker` bila perlu).

---

## Konfigurasi Lingkungan (`.env`)

Salin `.env.example` menjadi `.env` lalu sesuaikan sesuai kebutuhan:

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `APP_HOST` / `APP_PORT` | `0.0.0.0` / `8000` | Alamat dan port server backend |
| `STORAGE_DIR` | `./storage` | Direktori penyimpanan lokal (DB, foto struk, backup) |
| `DATABASE_PATH` | `./storage/db/ingatbelanjaan.sqlite3` | Lokasi file database SQLite |
| `LLM_PROVIDER` | `fake` | Provider chatbot: `fake` (dev/test), `groq` (produksi), atau `none` |
| `GROQ_API_KEY` | *(kosong)* | API key Groq (wajib saat `LLM_PROVIDER=groq`) |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Model Groq yang mendukung *tool calling* |
| `LLM_TIMEOUT_S` | `20` | Batas waktu request ke Groq (detik) |
| `LIMIT_CHAT_PER_DAY` | `40` | Batas kuota pesan chatbot per pengguna per hari |
| `OCR_ENGINE` | `fake` | Engine OCR: `fake` (fixture `.ocr.json`) atau `paddle` (PaddleOCR lokal) |
| `OCR_MODEL_TIER` | `medium` | Tier model PaddleOCR |
| `OCR_LANGUAGE` | `en` | Bahasa pengenalan OCR |
| `OCR_DEVICE` | `cpu` | Perangkat OCR (`cpu` sebagai baseline; GPU NVIDIA opsional) |
| `OCR_DOC_PREPROCESS` | `false` | Aktifkan klasifikasi orientasi & perataan dokumen (`true`/`false`) |
| `SESSION_DAYS` | `14` | Masa berlaku sesi login (hari) |
| `COOKIE_SECURE` | `false` | Set `true` bila disajikan di balik HTTPS |
| `ALLOW_REGISTRATION` | `true` | Mengizinkan registrasi akun baru |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Daftar origin CORS yang diizinkan |
| `BACKUP_KEEP` | `7` | Jumlah folder backup terbaru yang dipertahankan |

---

## Perintah Pengembangan & Quality Gate

Semua tugas rutin tersedia lewat `tasks.py`:

```powershell
python tasks.py lint       # Ruff (backend) + ESLint (frontend)
python tasks.py test       # Pytest (backend) + Vitest (frontend)
python tasks.py build      # TypeScript check + Vite production build
python tasks.py quality    # Menjalankan migrate -> test -> lint -> build -> doctor
python tasks.py migrate    # Jalankan migrasi SQLite (aman diulang / idempotent)
python tasks.py cleanup    # Bersihkan file sementara & data soft-delete kedaluwarsa
```

Untuk E2E testing (Playwright) dari folder `frontend/`:

```powershell
cd frontend
npm run e2e:chromium
```

Reset password pengguna dari operator lokal:

```powershell
python tasks.py admin reset-password <username> [password-baru]
```

---

## Backup & Restore

Backup aman dijalankan saat aplikasi sedang aktif karena memakai SQLite *online backup*:

```powershell
python tasks.py backup
python tasks.py restore .\storage\backups\ingatbelanjaan-YYYYMMDDTHHMMSSZ
```

- **Hentikan API dan worker terlebih dahulu** sebelum menjalankan `restore`.
- Setiap folder backup berisi `database.sqlite3`, arsip `receipts.zip`, dan `manifest.txt` (timestamp + versi schema).
- Jumlah backup tersimpan dikendalikan oleh `BACKUP_KEEP` (default `7`).

---

## Privasi, Jaringan, & Batasan

- **Data Lokal:** Seluruh database, foto struk, dan backup disimpan di `storage/` (diabaikan Git). Jangan mengunggah isi folder tersebut ke issue, PR, atau layanan publik.
- **Mode OCR:** Default menggunakan `OCR_ENGINE=fake` (membaca fixture `.ocr.json`). Untuk memindai foto nyata, pasang dependensi PaddleOCR dan atur `OCR_ENGINE=paddle`. Foto multi-halaman, buram, atau tulisan tangan tetap memerlukan peninjauan manual di halaman Review—hasil ekstraksi bukan bukti akuntansi otomatis.
- **Tanya AI:** Beroperasi strictly *read-only* dan hanya membaca buku yang diizinkan setelah pengguna menyetujui pemberitahuan AI. Saat menggunakan `LLM_PROVIDER=groq`, ringkasan hasil query tool yang relevan akan dikirim ke API Groq untuk menyusun jawaban.
- **Akses Jaringan Lokal (LAN):** Jika ingin mengakses dari ponsel di Wi-Fi rumah, izinkan Python hanya pada profil Windows Firewall **Private** dan jangan membuka port ke jaringan publik.
- **Batasan Saat Ini:**
  - Evaluasi akurasi OCR pada dataset struk cetak beranotasi belum dijadikan gate otomatis.
  - Cakupan E2E Playwright saat ini berfokus pada alur register → input manual → riwayat serta guard tracker; alur upload/review foto penuh masih terus diperluas.
  - Folder `spike/` adalah prototipe OCR awal dan tidak digunakan di pipeline produksi.

---

## Lisensi

Proyek ini dilisensikan di bawah **Apache License 2.0** — lihat [LICENSE](LICENSE) untuk detail lengkap.
