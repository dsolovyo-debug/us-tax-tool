# US Tax Tool — GitHub Pages Offline PWA Bundle (Web App v0.23 / Engine v0.24)

100% client-side, offline-capable, zero-CDN Federal Form 1040 + Massachusetts Form 1 tax preparation suite.

## Update Your GitHub Pages Repo
1. Unzip this archive into `C:\Users\dsolo\OneDrive\Documents\GitHub\us-tax-tool` (overwriting existing files).
2. Run:
   ```bat
   git add .
   git commit -m "Upgrade to US Tax Tool Web App v0.23 (Engine v0.24)"
   git push
   ```
3. Live at `https://dsolovyo-debug.github.io/us-tax-tool/` — installable as an offline PWA on desktop or phone.

## New in Web App v0.23 / Engine v0.24
- **Multi-Year Side-by-Side Comparison Dashboard** (AGI, Federal/MA tax, effective rate, rental PAL, capital loss carryovers across all loaded years)
- **RSU / ESPP Form 8949 Code B Basis Adjuster & ISO AMT Sweet-Spot Calculator**
- **Form W-4 & MA M-4 Paycheck Withholding Optimizer**
- **Rental Portfolio Pro:** `IRC §1031` Like-Kind Exchange (Form 8824 deferred gain & replacement basis) + 1-click **Multi-Year MACRS Depreciation Schedule CSV Export**
- **Offline PWA (`sw.js`) & AES-256-GCM Encrypted Backup (`.enc.json`)**
