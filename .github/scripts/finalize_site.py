#!/usr/bin/env python3
"""Make the site safe and current no matter how the bundle was built (runs before the safety gate):
- regenerate sw.js from .github/site/sw.template.js, versioned by the content of the site files;
- make sure index.html carries the security policy that keeps every request on this site."""
import hashlib, json, pathlib, re, sys

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
CSP = ("default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:; "
       "connect-src 'self' blob: data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; "
       "object-src 'none'; base-uri 'self'; form-action 'none'")

idx = root / "index.html"
html = idx.read_text(encoding="utf-8")
if "Content-Security-Policy" not in html:
    html = re.sub(r"(<title>[^<]*</title>)", r'\1\n<meta http-equiv="Content-Security-Policy" content="' + CSP + '">', html, count=1)
    idx.write_text(html, encoding="utf-8")
    print("finalize: added the Content-Security-Policy meta tag")

shell = ["./", "./index.html", "./manifest.webmanifest", "./favicon.ico"]
shell += sorted("./" + p.relative_to(root).as_posix() for p in (root / "icons").glob("*.png"))
shell += ["./lib/intake.js", "./lib/reader.js", "./lib/ocr-worker.js"]
h = hashlib.sha256()
for p in sorted(root.rglob("*")):
    rel = p.relative_to(root)
    if p.is_file() and rel.parts[0] not in (".git", ".github") and p.name != "sw.js":
        h.update(rel.as_posix().encode()); h.update(p.read_bytes())
tpl = (root / ".github/site/sw.template.js").read_text(encoding="utf-8")
sw = tpl.replace("__VERSION__", h.hexdigest()[:12]).replace("__SHELL__", json.dumps(shell))
old = (root / "sw.js").read_text(encoding="utf-8") if (root / "sw.js").exists() else ""
if old != sw:
    (root / "sw.js").write_text(sw, encoding="utf-8")
    print(f"finalize: sw.js regenerated (version {h.hexdigest()[:12]})")
else:
    print("finalize: sw.js already current")
