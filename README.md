# US Tax Tool — GitHub Pages Deploy Bundle (Web App v0.22 / Engine v0.23)

100% client-side, zero-CDN Federal Form 1040 + Massachusetts Form 1 tax preparation web app. All tax documents, calculations, and saved JSON profiles stay strictly in your browser (`localStorage`) — nothing is ever sent to a server.

## Deploy to GitHub Pages in 3 Steps
1. Create a new GitHub repository (e.g. `us-tax-tool`) — public or private (if GitHub Pro).
2. Unzip this archive and push all files (`index.html`, `.nojekyll`, `manifest.webmanifest`, `lib/`, `README.md`) to the `main` branch root.
3. In GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `/ (root)` → Save**.
4. Your live app will be available at `https://<your-username>.github.io/us-tax-tool/`.

## What's Included (Engine v0.23 / Web App v0.22)
- **Federal Form 1040 (TY2021–TY2026):** Single/MFJ/HOH/MFS, OBBBA rules (Schedule 1-A, SALT phaseout, 0.5% charity floor, 35% itemized cap), Form 6251 AMT + Form 8801, Form 8606 Backdoor Roth + Trad IRA, Form 8863 AOTC/LLC, Form 2441 Dependent Care, EITC + Refundable ACTC, Form 8880 Saver's Credit, Form 8962 Marketplace PTC, Form 5695/8936 Energy/EV (with OBBBA sunset dates), Form 8949 lot-level CSV importer, Schedule C/SE/QBI (8995 & 8995-A) + Uber/Lyft rideshare + Home Office + Solo 401(k)/SEP-IRA, Schedule E rentals (multi-class MACRS, Form 4797/§1250/§469(g), RE Pro, §280A vacation-home auto-routing), Form 4952, Form 2210, Form 709 Gift Tax, and **Form 1040-X Amended Return Generator**.
- **Massachusetts Form 1 & 1-NR/PY:** 5% ordinary/LTCG, 8.5% STCG, 12% collectibles, 4% surtax, No Tax Status, Limited Income Credit, Schedule HC penalty (per-year TIR), Schedule Y deductions, Schedule OJC, Title 5 Septic, MA 15% Solar, Senior Circuit Breaker, Child & Family Tax Credit, 40% Refundable MA EITC, and **MA Form 1 Amended** support.
- **Planning & UX:** Interactive What-If Tax Simulator, Tax Savings Maximizer, TY2026 Year-End Tax Action Planner, CompleteCheck & Marginal/Effective Rate KPIs, Next-Year 1040-ES & MA 1-ES Quarterly Voucher Planner, Print/Save PDF Return Packet, and Light/Dark Theme Toggle.
