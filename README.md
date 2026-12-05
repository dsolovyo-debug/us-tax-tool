# US Tax Tool (web app)

Federal Form 1040 + Massachusetts Form 1 preparation that runs entirely in the browser: live at
https://dsolovyo-debug.github.io/us-tax-tool/ and installable as an offline app (PWA) on a phone or computer.

- **Private by design.** Tax documents (PDFs and photos) are read on your device with the bundled PDF.js and Tesseract OCR.
  Nothing is uploaded: the page's security policy only lets it load its own files.
- **What's here.** This repo holds only the built website. The engine source, tests and answer keys live in the
  AI Collaboration Hub (Google Drive, "US Tax Tool / 01 Code"); they contain personal tax data and are never published.

## How it gets updated
1. Claude or Gemini builds a new site bundle (`YYYY-MM-DD_us-tax-tool_github_pages_vX.Y.zip`) into the hub's 01 Code folder
   (`web/build.py --pages` in the source).
2. Run **Actions → Sync from Google Drive & Deploy Pages → Run workflow**, or Claude commits straight to `main`.
3. Before anything is committed or deployed, the **safety gate** (`.github/scripts/check_site.py`) must pass:
   required files present, every script parses, every referenced file exists, the page loads in Chromium with no
   errors, PDF.js and the OCR engine load under the security policy, and a privacy scan finds no SSNs or personal names.
   A red "Safety gate" step means nothing was committed or deployed.

The PDF/OCR libraries in `lib/` (PDF.js 6.4.299, tesseract.js 7.0.0, English model 4.0.0_best_int) are committed here
once; they are too big for the Drive bundle, and the sync never deletes them. `sw.js` and `README.md` are owned by this
repo: the sync regenerates `sw.js` and never overwrites this README.
