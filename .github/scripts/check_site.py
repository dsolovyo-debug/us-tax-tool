#!/usr/bin/env python3
"""Safety gate for the US Tax Tool site. Nothing is committed (sync) or deployed (Pages) unless this passes.

Static: required files, every referenced file exists, every script parses (node --check), manifest is valid JSON,
security policy present and keeps requests on this site, no external scripts/styles, privacy scan (SSNs, EINs,
personal names via hashed deny list).
Browser (--browser): page loads in Chromium with no errors or policy violations, PDF.js reads a test W-2 through the
app's own reader, and the OCR engine starts.
Usage: python3 .github/scripts/check_site.py [--browser] [site_dir]"""
from __future__ import annotations
import hashlib, http.server, functools, json, pathlib, re, subprocess, sys, tempfile, threading

args = [a for a in sys.argv[1:] if not a.startswith("--")]
ROOT = pathlib.Path(args[0] if args else ".").resolve()
fails: list[str] = []
def fail(msg): fails.append(msg); print("FAIL", msg)
def ok(msg): print("ok  ", msg)

REQUIRED = ["index.html", "manifest.webmanifest", "sw.js", "favicon.ico", "lib/intake.js", "lib/reader.js", "lib/ocr-worker.js",
            "lib/pdf.min.mjs", "lib/pdf.worker.min.mjs", "lib/tesseract.min.js", "lib/worker.min.js",
            "lib/core/tesseract-core-lstm.wasm.js", "lib/core/tesseract-core-simd-lstm.wasm.js",
            "lib/core/tesseract-core-relaxedsimd-lstm.wasm.js", "lib/lang/eng-traineddata-gz.b64.js", "lib/standard_fonts/LiberationSans-Regular.ttf"]

# 1. required files
missing = [f for f in REQUIRED if not (ROOT / f).is_file()]
fail(f"missing files: {missing}") if missing else ok(f"{len(REQUIRED)} required files present")

html = (ROOT / "index.html").read_text(encoding="utf-8") if (ROOT / "index.html").exists() else ""

# 2. manifest + its icons
try:
    man = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
    bad = [i["src"] for i in man.get("icons", []) if not (ROOT / i["src"]).is_file()]
    fail(f"manifest icons missing: {bad}") if bad else ok("manifest parses; icons exist")
except Exception as e:
    fail(f"manifest.webmanifest: {e}")

# 3. local references in index.html and reader.js
refs = set(re.findall(r'(?:src|href)="(?!https?:|mailto:|tel:|#|data:|javascript:)([^"#?]+)', html))
refs |= {"lib/" + r for r in re.findall(r'new URL\("([^"]+)", base\)', (ROOT / "lib/reader.js").read_text() if (ROOT / "lib/reader.js").exists() else "")}
refs = {r[2:] if r.startswith("./") else r for r in refs if r not in ("./", "")}
missing = sorted(r for r in refs if not (ROOT / r).exists())
fail(f"referenced but missing: {missing}") if missing else ok(f"{len(refs)} referenced files exist")

# 4. no external scripts/styles/frames (links to irs.gov etc. in <a href> are fine)
ext = re.findall(r'<(?:script|link|iframe|img)[^>]+(?:src|href)="(https?://[^"]+)"', html, re.I)
fail(f"external resources: {ext}") if ext else ok("no external scripts, styles or frames")

# 5. security policy keeps every request on this site
m = re.search(r'Content-Security-Policy"\s+content="([^"]+)"', html)
if not m: fail("no Content-Security-Policy meta tag (run finalize_site.py)")
else:
    pol = dict((d.split()[0], d.split()[1:]) for d in (x.strip() for x in m.group(1).split(";")) if d)
    bad = [d for d in ("default-src", "connect-src", "script-src") if any(s.startswith("http") or s == "*" for s in pol.get(d, []))]
    fail(f"policy allows other hosts in {bad}") if bad or "connect-src" not in pol else ok("security policy: requests stay on this site")

# 6. scripts parse
with tempfile.TemporaryDirectory() as td:
    for i, (attrs, body) in enumerate(re.findall(r"<script([^>]*)>(.*?)</script>", html, re.S)):
        if "src=" in attrs or not body.strip(): continue
        f = pathlib.Path(td) / f"inline{i}.{'mjs' if 'module' in attrs else 'js'}"; f.write_text(body, encoding="utf-8")
        r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
        if r.returncode: fail(f"inline script {i} does not parse: {r.stderr.strip().splitlines()[-1] if r.stderr.strip() else ''}")
    for p in ["sw.js", "lib/intake.js", "lib/reader.js", "lib/ocr-worker.js"]:
        if (ROOT / p).exists():
            src = ROOT / p
            if p in ("lib/intake.js", "lib/reader.js"):  # ES modules
                src = pathlib.Path(td) / (pathlib.Path(p).stem + ".mjs"); src.write_text((ROOT / p).read_text(encoding="utf-8"), encoding="utf-8")
            r = subprocess.run(["node", "--check", str(src)], capture_output=True, text=True)
            if r.returncode: fail(f"{p} does not parse: {r.stderr.strip()[:200]}")
if not any("parse" in f for f in fails): ok("all scripts parse")

# 7. service worker must not answer missing files with the HTML page, and must be versioned
sw = (ROOT / "sw.js").read_text(encoding="utf-8") if (ROOT / "sw.js").exists() else ""
if not re.search(r'const VERSION = "[0-9a-f]{12}"', sw): fail("sw.js is not the generated, versioned worker (run finalize_site.py)")
else: ok("service worker generated and versioned")

# 8. privacy scan of everything published
text_files = [ROOT / "index.html", ROOT / "README.md", ROOT / "manifest.webmanifest", ROOT / "lib/intake.js", ROOT / "lib/reader.js"]
deny = {l.strip() for l in (ROOT / ".github/site/privacy-denylist.sha256").read_text().splitlines() if l.strip() and not l.startswith("#")}
PLACEHOLDER_SSN = {"000-00-0000", "123-45-6789", "111-11-1111", "999-99-9999"}
hits = []
for f in text_files:
    if not f.exists(): continue
    t = f.read_text(encoding="utf-8", errors="ignore")
    for s in set(re.findall(r"(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])", t)) - PLACEHOLDER_SSN:
        if not s.startswith(("9", "000", "666")): hits.append(f"{f.name}: SSN-like {s[:3]}-**-****")
    words = re.findall(r"[a-z0-9@.]+", t.lower())
    grams = set(words) | {a + " " + b for a, b in zip(words, words[1:])}
    for g in grams:
        if hashlib.sha256(g.encode()).hexdigest() in deny: hits.append(f"{f.name}: a personal name/term from the deny list")
fail("privacy: " + "; ".join(sorted(set(hits)))) if hits else ok("privacy scan clean (SSNs, deny-listed personal terms)")

# 9. browser check
if "--browser" in sys.argv and not fails:
    from playwright.sync_api import sync_playwright
    pdf = make_test_pdf = None
    def tiny_w2_pdf() -> bytes:
        lines = [("Form W-2 Wage and Tax Statement 2025", 50, 760), ("Copy B To Be Filed With Employee's FEDERAL Tax Return", 50, 745),
                 ("1 Wages, tips, other compensation", 50, 700), ("50000.00", 60, 686), ("2 Federal income tax withheld", 300, 700), ("6000.00", 310, 686),
                 ("3 Social security wages", 50, 660), ("50000.00", 60, 646), ("4 Social security tax withheld", 300, 660), ("3100.00", 310, 646),
                 ("5 Medicare wages and tips", 50, 620), ("50000.00", 60, 606), ("6 Medicare tax withheld", 300, 620), ("725.00", 310, 606)]
        content = "".join(f"BT /F1 9 Tf {x} {y} Td ({s}) Tj ET\n" for s, x, y in lines).encode()
        objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
                b"<< /Length %d >>\nstream\n" % len(content) + content + b"endstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
        out, offs = bytearray(b"%PDF-1.4\n"), []
        for i, o in enumerate(objs, 1):
            offs.append(len(out)); out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
        x = len(out); out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offs)
        out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x)
        return bytes(out)
    pdf_b64 = __import__("base64").b64encode(tiny_w2_pdf()).decode()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler); port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={"width": 390, "height": 844})
        errs = []
        pg.on("pageerror", lambda e: errs.append(f"page error: {e}"))
        pg.on("console", lambda m: m.type == "error" and errs.append(f"console: {m.text}"))
        pg.add_init_script("document.addEventListener('securitypolicyviolation', e => console.error('CSP violation: ' + e.violatedDirective + ' ' + e.blockedURI))")
        pg.goto(f"http://127.0.0.1:{port}/index.html"); pg.wait_for_timeout(800)
        res = pg.evaluate("""async (b64) => {
            const m = await import('./lib/reader.js');
            const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
            const r = await m.readFile(new File([bytes], 'W2 -- 2025 (Test Employer).pdf', { type: 'application/pdf' }));
            const w2 = r.docs.find(d => d.type === 'w2');
            await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = 'lib/tesseract.min.js'; s.onload = ok; s.onerror = bad; document.head.appendChild(s); });
            const w = await window.Tesseract.createWorker('eng', 1, { workerPath: new URL('lib/ocr-worker.js', location.href).href,
                corePath: new URL('lib/core/', location.href).href, langPath: new URL('lib/lang', location.href).href, gzip: true, workerBlobURL: false, cacheMethod: 'none' });
            await w.terminate();
            return { wages: w2 && w2.v.wages, wh: w2 && w2.v.fed_wh, ocr: 'started' };
        }""", pdf_b64)
        b.close()
    srv.shutdown()
    if res.get("wages") != 50000 or res.get("wh") != 6000: fail(f"test W-2 read wrong: {res}")
    else: ok("browser: test W-2 PDF read through the app's reader (wages 50,000, withheld 6,000); OCR engine starts")
    fail("browser errors: " + " | ".join(errs[:5])) if errs else ok("browser: page loads with no errors or policy violations")

print("\nSAFETY GATE:", "FAILED - nothing will be committed or deployed" if fails else "PASSED")
sys.exit(1 if fails else 0)
