/* Browser side of document intake: loads PDF.js / Tesseract from the page's own lib/ folder on first use
   (nothing from a CDN; files never leave the device) and turns a File into readDocument() output. */
import { pdfPages, readDocument, wordsFromTesseract } from "./intake.js";

const base = new URL("./", import.meta.url);
let pdfjsP = null, tessP = null, worker = null;

function pdfjs() {
  return pdfjsP ||= import(new URL("pdf.min.mjs", base).href).then(m => {
    m.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", base).href;
    return m;
  });
}
function loadScript(src) {
  return new Promise((ok, bad) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => bad(new Error("could not load " + src)); document.head.appendChild(s); });
}
async function ocrWorker(progress) {
  if (worker) return worker;
  tessP ||= loadScript(new URL("tesseract.min.js", base).href);
  await tessP;
  progress && progress("Loading the text reader (first photo only)...");
  worker = await window.Tesseract.createWorker("eng", 1, {
    workerPath: new URL("ocr-worker.js", base).href, corePath: new URL("core/", base).href,
    langPath: new URL("lang", base).href, gzip: true, workerBlobURL: false, cacheMethod: "none",
  });
  return worker;
}
async function ocr(canvas, progress) {
  const w = await ocrWorker(progress);
  const { data } = await w.recognize(canvas, {}, { blocks: true });
  return wordsFromTesseract(data);
}
async function renderPdfPage(page, scale) {
  const vp = page.getViewport({ scale }), c = document.createElement("canvas");
  c.width = vp.width; c.height = vp.height;
  const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}
async function imageCanvas(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });   // phone photos carry an EXIF rotation
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);   // no filters: grayscale/contrast made the checkbox marks unreadable
  return c;
}

export async function readFile(file, progress = () => {}) {
  const name = file.name || "document";
  if (/\.pdf$/i.test(name) || file.type === "application/pdf") {
    progress("Reading PDF...");
    const lib = await pdfjs();
    const pages = await pdfPages(lib, new Uint8Array(await file.arrayBuffer()), {
      fontsUrl: new URL("standard_fonts/", base).href,   // PDF.js needs these to draw PDFs that do not embed their fonts (scanned-page OCR)
      ocr: c => { progress("Page is a scan: reading the picture..."); return ocr(c, progress); },
      render: renderPdfPage,
    });
    return readDocument(pages, name);
  }
  if (/^image\//.test(file.type) || /\.(jpe?g|png|heic|webp)$/i.test(name)) {
    progress("Reading photo...");
    const c = await imageCanvas(file);
    const words = await ocr(c, progress);
    return readDocument([{ n: 1, width: c.width, height: c.height, items: words, source: "ocr" }], name);
  }
  return { kinds: [], docs: [], notes: ["Only PDFs and photos can be read automatically."] };
}
