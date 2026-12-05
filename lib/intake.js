/* US Tax Tool - document intake v0.11 (2026-11-21, Gemini: added Form 1099-MISC reader). v0.10 (2026-11-20, Gemini: added Form 1095-A Marketplace Health Insurance reader). v0.9 (2026-11-20, Gemini: added Schedule K-1 Form 1065/1120-S reader). v0.8 (2026-11-20, Gemini: added Form 1098-T Tuition Statement reader). v0.7 (2026-11-19, Gemini: added Form 1099-K and Uber/Lyft annual tax summary readers). v0.6 (2026-11-19, Gemini: added 1099-NEC, 1099-G, and 1098-E readers). v0.5 (2026-11-19, Claude: filing status and age-65 marks are read only from a checked box or a "Filing Status:" line). v0.4 (2026-11-18, Gemini: Step-1 upload-first auto-population: taxpayer name/state/filing status, split ST/LT & MA carryovers, 1098 property address, 5498-SA box 3, 1099-R IRA/govt pension hints).
   Turns a PDF or photo into document entries for the app: text + positions (PDF.js, or Tesseract OCR for images and
   scanned pages) -> form type(s) -> box values. Each value keeps where it came from and a confidence flag so the
   person checks the uncertain ones. Works in the browser and in Node (tests): the caller passes in the libraries. */

const MONEY = /^\(?-?\$?\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?\)?$|^\(?-?\$?\d+\.\d{2}\)?$/;
const REF_WORD = /^(Sec\.?|Section|§|Form|Forms|Schedule|Pub\.?|Publication|Box|Boxes|Line|Lines|Code|Proc\.?|Notice|Part)$/i;
const toNum = s => { const neg = /^\(|^-/.test(s); const v = parseFloat(String(s).replace(/[^\d.]/g, "")); return isFinite(v) ? (neg ? -v : v) : null; };
const dollars = v => v == null ? null : Math.round(v);

/* ---------- text extraction ---------- */
export async function pdfPages(pdfjs, bytes, { ocr, render, maxPages = 40, fontsUrl } = {}) {
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, ...(fontsUrl ? { standardFontDataUrl: fontsUrl } : {}) }).promise;
  const pages = [];
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const pg = await doc.getPage(p), vp = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent();
    let items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const m = pdfjs.Util.transform(vp.transform, it.transform);       // handles rotated pages
      const h = Math.hypot(m[2], m[3]) || 8;
      const rot = Math.abs(m[1]) > Math.abs(m[0]);                       // text running vertically
      items.push({ s: it.str, x: m[4], y: m[5] - h, w: rot ? h : it.width, h, rot });
    }
    let source = "text";
    if (items.length < 8 && ocr && render) {                             // scanned page: OCR the picture
      const img = await render(pg, 3);
      items = (await ocr(img)).map(w => ({ ...w, x: w.x / 3, y: w.y / 3, w: w.w / 3, h: w.h / 3 }));
      source = "ocr";
    }
    pages.push({ n: p, width: vp.width, height: vp.height, items, source });
  }
  return pages;
}

/* Merge items on one line that touch (ligature splits like "Quali" "fi" "ed") into phrases. */
function phrases(items) {
  const rows = [...items].filter(i => !i.rot).sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  for (const it of rows) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - it.y) < 3 && it.x - (last.x + last.w) < Math.max(3, it.h * 0.35) && it.x >= last.x) {
      const gap = it.x - (last.x + last.w);
      last.s += (gap > 1.2 ? " " : "") + it.s; last.w = it.x + it.w - last.x;
    } else out.push({ ...it });
  }
  return out.concat(items.filter(i => i.rot));
}

export function pageModel(page) {
  const ph = phrases(page.items).map(p => ({ ...p, s: p.s.replace(/\s+/g, " ").trim() }));
  const nums = [];
  for (const p of ph) {
    // a phrase may hold several tokens ("$ 1,344.23", "W 4449.84"): split out money tokens with their x
    const toks = p.s.split(" ");
    let x = p.x, prev = ""; const cw = p.w / Math.max(1, p.s.length);
    for (const t of toks) {
      const clean = t.replace(/^\$/, "").replace(/(\d)\.$/, "$1");
      // "Section 897", "Sec. 1250", "Form 8949", "Box 12": a bare number after a reference word is label text, not an amount
      const ref = REF_WORD.test(prev) && /^\d+$/.test(t);
      if (clean && !ref && MONEY.test(clean) && /\d/.test(clean) && (/[.,]/.test(clean) || clean.length >= 3)) nums.push({ v: toNum(clean), raw: t, x, y: p.y, h: p.h, phrase: p });
      x += (t.length + 1) * cw; prev = t;
    }
  }
  return { ...page, ph, nums, text: ph.map(p => p.s).join("\n") };
}

/* ---------- value finding ---------- */
function findLabels(pm, re) { return pm.ph.filter(p => p.s.length <= 75 && !/^Box \d+[a-z]?\.\s*\S/.test(p.s) && re.test(p.s)); }  // long sentences and "Box 1e. Shows..." are instructions, not labels

// Number for a label: same row to the right (dot leaders, composite statements) or in the box just below.
function near(pm, label, { maxDown = 34, maxRight = 420, below = true, right = true, minX = -24, boxW = 170 } = {}) {
  let best = null;
  for (const n of pm.nums) {
    if (n.phrase === label && !/\d[.,]\d/.test(label.s.slice(0, 3))) { /* number inside the label phrase itself */ }
    const dy = n.y - label.y, dx = n.x - label.x;
    let score = null;
    if (label.rot) {                         // rotated (landscape-printed) form: the value sits beside its label on the same line
      if (Math.abs(dy) <= 10 && dx > 0 && dx < 90) score = Math.abs(dy) + dx / 10;
    } else if (right && Math.abs(dy) <= Math.max(5, label.h * .7) && n.x >= label.x + label.w - 2 && n.x - (label.x + label.w) <= maxRight) score = (n.x - (label.x + label.w)) / 4;
    else if (below && dy > 1 && dy <= maxDown && dx >= minX && dx <= boxW) score = dy * 2 + Math.abs(dx) / 6;
    if (score !== null && (!best || score < best.score)) best = { ...n, score };
  }
  return best;
}

function field(pm, reList, opt) {
  for (const re of [].concat(reList)) {
    for (const lab of findLabels(pm, re)) {
      const n = near(pm, lab, opt);
      if (n) return { value: dollars(n.v), cents: n.v, src: `"${lab.s.slice(0, 48)}" → ${n.raw} (page ${pm.n}${pm.source === "ocr" ? ", read from image" : ""})`, conf: pm.source === "ocr" ? "check" : "high" };
    }
  }
  return null;
}

/* ---------- classification ---------- */
const KINDS = [
  ["return1040", /U\.?S\.? Individual Income Tax Return/i],
  ["w2", /Wage and Tax Statement|\bW-2\b.*Wage|Wages, tips, other comp/i],
  ["ma1099hc", /1099-HC|Individual Mandate/i],
  ["m1095a", /1095-A\b|Health Insurance Marketplace Statement/i],
  ["sa", /1099-SA\b|Distributions From an HSA/i],
  ["hsa5498", /5498-SA\b/i],
  ["e1098", /1098-E\b|Student Loan Interest Statement/i],
  ["t1098", /1098-T\b|Tuition Statement/i],
  ["m1098", /Mortgage Interest Statement|\bForm\s*1098\b(?!-)|Mortgage interest received/i],
  ["k1099", /1099-K\b|Payment Card and Third Party Network/i],
  ["rideshare", /(?:Uber|Lyft).*(?:Tax Summary|Annual Summary|Online Miles|Gross Earnings)/i],
  ["nec", /1099-NEC\b|Nonemployee Compensation/i],
  ["misc1099", /1099-MISC\b|Miscellaneous Information/i],
  ["g1099", /1099-G\b|Certain Government Payments/i],
  ["div", /1099-DIV|Total Ordinary Dividends|Dividends and Distributions/i],
  ["int", /1099-INT|Interest Income\b/i],
  ["ssa", /SSA-1099|SOCIAL SECURITY BENEFIT STATEMENT/i],
  ["r1099", /Distributions From Pensions,? Annuities/i],
  ["b", /1099-B\b|Proceeds From Broker/i],
  ["k1", /Schedule K-1|Form 1065|Form 1120-S/i],
];
export function classify(text, filename = "") {
  const found = KINDS.filter(([, re]) => re.test(text)).map(([k]) => k);
  const fn = filename.toLowerCase();
  const hint = [["w2", /w-?2/], ["int", /1099[- ]?int/], ["div", /1099[- ]?div/], ["b", /1099[- ]?b\b/], ["sa", /1099[- ]?sa/], ["hsa5498", /5498/], ["e1098", /1098[- ]?e\b/], ["t1098", /1098[- ]?t\b/], ["m1098", /1098(?![- ]?[et])/], ["k1099", /1099[- ]?k\b/], ["rideshare", /uber|lyft/], ["nec", /1099[- ]?nec/], ["misc1099", /1099[- ]?misc/], ["g1099", /1099[- ]?g\b/], ["ma1099hc", /1099[- ]?hc/], ["m1095a", /1095[- ]?a\b/], ["ssa", /ssa[- ]?1099/], ["r1099", /1099[- ]?r\b/], ["k1", /k-?1\b/], ["return1040", /return|1040/]]
    .filter(([, re]) => re.test(fn)).map(([k]) => k);
  if (found.includes("return1040")) return ["return1040"];
  if (found.includes("w2")) return ["w2"];
  if (found.includes("ma1099hc")) return ["ma1099hc"];
  let kinds = found.length ? found : hint;
  if (kinds.includes("sa") || kinds.includes("hsa5498")) kinds = kinds.filter(k => k === "sa" || k === "hsa5498");
  if (kinds.includes("sa") && kinds.includes("hsa5498")) kinds = hint.filter(k => k === "sa" || k === "hsa5498").slice(0, 1).concat(hint.length ? [] : ["sa"]);
  if (kinds.includes("m1098")) kinds = ["m1098"];
  if (kinds.includes("div") || kinds.includes("b")) kinds = kinds.filter(k => k !== "int" || /1099-INT|Interest Income\b[\s\S]{0,400}\d/.test(text)); // composite statements
  return [...new Set(kinds)];
}

/* ---------- readers ---------- */
let FILE_PAYER = "";
const payerName = pm => {
  if (FILE_PAYER) return FILE_PAYER;
  const p = pm.ph.find(x => /^[A-Z][A-Z .,&'-]{4,}[A-Z0-9 .,&'-]*$/.test(x.s) && !/X{2,}|FORM|COPY|OMB|DEPARTMENT|TREASURY|STATEMENT|IMPORTANT|RECIPIENT|PAYER|TAX|CORRECTED|VOID|ORIGINAL|ACCOUNT/.test(x.s));
  return p ? p.s.replace(/\s+/g, " ").slice(0, 40) : "";
};
const first = (pms, fn) => { for (const pm of pms) { const r = fn(pm); if (r) return r; } return null; };

function readW2(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = r; };
  put("wages", /^1\s*Wages, tips, other comp|^Wages, tips, other comp/i);
  put("fed_wh", /^2\s*Federal income tax with|^Federal income tax withheld/i);
  put("ss_wages", /^3\s*Social security wages|^Social security wages/i);
  put("ss_wh", /^4\s*Social security tax|^Social security tax withheld/i);
  put("medicare_wages", /^5\s*Medicare wages|^Medicare wages and tips/i);
  put("medicare_wh", /^6\s*Medicare tax|^Medicare tax withheld/i);
  put("state_wages", /^16\s*State wages|State wages, tips/i, { maxDown: 22 });
  put("state_wh", /^17\s*State income tax|^State income tax$/i, { maxDown: 22 });
  // box 12: a code letter followed by an amount on the same line
  for (const pm of pms) for (const code of ["D", "W"]) {
    if (f["d12" + code]) continue;
    const lab = pm.ph.find(p => new RegExp(`^(Code\\s*)?${code}$|^${code}\\s+[\\d,]+\\.\\d{2}$`).test(p.s));
    if (lab) {
      const inside = lab.s.match(/([\d,]+\.\d{2})$/);
      const n = inside ? { v: toNum(inside[1]), raw: inside[1] } : near(pm, lab, { below: false, maxRight: 80 });
      if (n) f["d12" + code] = { value: dollars(n.v), cents: n.v, src: `box 12 code ${code} → ${n.raw} (page ${pm.n})`, conf: "high" };
    }
  }
  const emp = first(pms, pm => { const l = findLabels(pm, /Employer.s name, address/i)[0]; if (!l) return null; const p = pm.ph.find(x => x.y > l.y && x.y - l.y < 18 && Math.abs(x.x - l.x) < 30); return p && p.s; });
  const empName = first(pms, pm => {
    const l = findLabels(pm, /Employee.s (?:first )?name/i)[0]; if (!l) return null;
    const cand = pm.ph.filter(x => x.y > l.y && x.y - l.y < 24 && Math.abs(x.x - l.x) < 80 && /^[A-Z][A-Za-z' -]{2,40}$/.test(x.s) && !/SSN|SOCIAL|SECURITY|STREET|ADDRESS|CITY|STATE|ZIP|OMB|FORM/i.test(x.s))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    if (!cand.length) return null;
    const sameRow = cand.filter(x => Math.abs(x.y - cand[0].y) < 4).map(x => x.s).join(" ").replace(/\s+/g, " ").trim();
    return sameRow.length >= 3 ? sameRow : null;
  });
  const stateCode = first(pms, pm => {
    const l = findLabels(pm, /^15\s*State\b|^State\b.*Employer.s state/i)[0];
    if (l) {
      const st = pm.ph.find(x => x.y > l.y - 2 && x.y - l.y < 24 && Math.abs(x.x - l.x) < 40 && /^(MA|NH|NY|CT|RI|VT|ME|CA|TX|FL|NJ|PA|IL|WA|CO|VA|NC|GA)$/.test(x.s.trim()));
      if (st) return st.s.trim();
    }
    return /\bMA\s+\d{2}-\d{7}\b/.test(pm.text) ? "MA" : null;
  });
  return [{ type: "w2", v: { employer: emp || payerName(pms[0]), ...vals(f) }, checks: checks(f), src: srcs(f), notes: [], _meta: { name: empName || undefined, state: stateCode || undefined } }];
}

function readInt(pms) {
  const f = {};
  const r = first(pms, pm => field(pm, [/^(Box\s*)?1\s*Interest income$/i, /^Interest income$/i, /^TOTAL INTEREST$/i, /^1\s*Interest Income/i]));
  if (r) f.interest = r;
  const w = first(pms, pm => field(pm, [/^4\s*Federal income tax withheld/i, /Federal Income Tax Withheld/i], { maxDown: 26 }));
  if (w && w.value) f.fed_wh = w;
  if (!f.interest) {                         // form printed without labels: box 1 is the first amount on the form
    const pm = pms[0], cand = pm.nums.filter(n => n.v > 0 && n.x > pm.width * 0.35).sort((a, b) => a.y - b.y || a.x - b.x)[0];
    if (cand) f.interest = { value: dollars(cand.v), cents: cand.v, src: `first amount on an unlabeled form → ${cand.raw} (page ${pm.n})`, conf: "check" };
  }
  if (f.interest && !f.interest.value && !(f.fed_wh && f.fed_wh.value)) return [];
  return f.interest ? [{ type: "int", v: { payer: payerName(pms[0]), ...vals(f) }, checks: checks(f), src: srcs(f), notes: [] }] : [];
}

function readDiv(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = r; };
  put("ordinary", [/^1a\s*Total ordinary dividends/i, /^Total Ordinary Dividends/i]);
  put("qualified", [/^1b\s*Qualified dividends/i, /^Qualified Dividends/i]);
  put("cap_gain_dist", [/^2a\s*Total capital gain distr/i, /^Total Capital Gain Distr/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i, /^Federal Income Tax Withheld/i]);
  put("foreign_tax", [/^7\s*Foreign tax paid/i, /^Foreign Tax Paid/i]);
  const notes = [];
  if (f.foreign_tax && f.foreign_tax.value) notes.push(`Foreign tax paid $${f.foreign_tax.cents.toFixed(2)}: automatically applied as a direct foreign tax credit under IRC 904(j) up to $300 ($600 MFJ); amounts above that require Form 1116.`);
  return f.ordinary ? [{ type: "div", v: { payer: payerName(pms[0]), ...vals(f) }, checks: checks(f), src: srcs(f), notes }] : [];
}

function rowTotal(pms, res, pick = "last") {          // last amount on a labelled summary row (brokerage composite statements)
  for (const re of [].concat(res)) for (const pm of pms) for (const lab of findLabels(pm, re)) {
    const row = pm.nums.filter(n => Math.abs(n.y - lab.y) < 4 && n.x > lab.x + lab.w).sort((a, b) => a.x - b.x);
    if (row.length) { const n = pick === "first" ? row[0] : row[row.length - 1]; return { value: dollars(n.v), cents: n.v, src: `"${lab.s.slice(0, 44)}" → ${n.raw} (page ${pm.n})`, conf: "high" }; }
  }
  return null;
}

function readB(pms) {
  const notes = [], f = {};
  const stT = rowTotal(pms, [/^NET SHORT[- ]TERM CAPITAL GAINS/i, /^Total Short[- ]Term/i, /^Short[- ]term total/i]);
  const ltT = rowTotal(pms, [/^NET LONG[- ]TERM CAPITAL GAINS/i, /^Total Long[- ]Term/i, /^Long[- ]term total/i]);
  if (stT || ltT) {
    const pr = rowTotal(pms, [/^SALES PROCEEDS AND NET GAINS/i], "first");
    if (pr) notes.push(`Total proceeds $${pr.cents.toFixed(2)}; short- and long-term net gains taken from the statement's summary rows.`);
    return [{ type: "b", v: { payer: payerName(pms[0]), st_net: stT ? stT.value : 0, lt_net: ltT ? ltT.value : 0 },
      checks: [], src: { ...(stT ? { st_net: stT.src } : {}), ...(ltT ? { lt_net: ltT.src } : {}) }, notes }];
  }
  // brokerage summary rows, e.g. "Short-term ... proceeds cost gain" or single-sale substitute statements
  const proceeds = first(pms, pm => field(pm, [/^1d\b|Proceeds$/i, /^Sales Proceeds/i, /Gross proceeds/i], { maxDown: 30 }));
  const basis = first(pms, pm => field(pm, [/^1e\b|^Cost or other basis/i], { maxDown: 30 }));
  let term = /short[- ]term/i.test(pms.map(p => p.text).join(" ")) ? "st" : "lt";
  for (const pm of pms) {
    const vert = pm.items.filter(i => i.rot).map(i => i.s).join(" ");
    if (/1d|Proceeds/i.test(vert)) {
      // rotated substitute statement (e.g. Computershare/Equate): amounts sit beside their rotated labels
      const amt = pm.nums.find(n => n.v > 0);
      if (amt && !proceeds) f.proceeds = { value: dollars(amt.v), cents: amt.v, src: `proceeds (box 1d) → ${amt.raw} (page ${pm.n})`, conf: "check" };
      if (/Short-term|short term/i.test(pm.text + vert)) term = "st";
    }
  }
  if (proceeds) f.proceeds = proceeds;
  if (basis) f.basis = basis;
  const p = f.proceeds ? f.proceeds.value : null, b = f.basis ? f.basis.value : null;
  if (p == null) return [{ type: "b", v: { payer: payerName(pms[0]) }, checks: ["st_net", "lt_net"], src: {}, notes: ["Could not find the totals on this statement: enter the short- and long-term gain or loss from its summary page."] }];
  if (b == null) notes.push(`No cost basis on this statement (proceeds $${f.proceeds.cents.toFixed(2)}). Enter what you paid, or the value already taxed in your W-2 for employee plan shares. A $0 basis taxes the whole sale.`);
  const net = p - (b || 0);
  return [{ type: "b", v: { payer: payerName(pms[0]), st_net: term === "st" ? net : "", lt_net: term === "lt" ? net : "", proceeds: p, basis: b ?? "" },
    checks: ["st_net", "lt_net", ...(b == null ? ["basis"] : [])], src: srcs(f), notes }];
}

function readSA(pms) {
  const r = first(pms, pm => field(pm, [/^1{1,2}\s*Gross distribution/i, /^Gross distribution/i]));
  return r ? [{ type: "sa", v: { payer: payerName(pms[0]), distributions: r.value, qualified_medical: r.value }, checks: ["qualified_medical"], src: { distributions: r.src }, notes: ["Assumed the whole distribution paid medical costs: change it if not."] }] : [];
}

function read5498(pms) {
  const r2 = first(pms, pm => field(pm, [/^2{1,2}\s*Total contributions made in/i, /^Total contributions made in/i], { maxDown: 30 }));
  const r3 = first(pms, pm => field(pm, [/^3{1,2}\s*Total HSA or Archer MSA contributions made in/i, /^3{1,2}\s*Total.*made in 20\d\d for 20\d\d/i, /contributions made in 20\d\d for 20\d\d/i], { maxDown: 30 }));
  if (!r2 && !r3) return [];
  const v = { payer: payerName(pms[0]) }, s = {}, notes = [];
  if (r2) { v.hsa_total_contrib = r2.value; s.hsa_total_contrib = r2.src; }
  if (r3) { v.hsa_prior_year_contrib = r3.value; s.hsa_prior_year_contrib = r3.src; }
  const b3Note = r3 ? ` Box 3 shows $${r3.cents.toFixed(2)} contributed after year-end for this tax year.` : "";
  notes.push(`5498-SA: ${r2 ? `$${r2.cents.toFixed(2)} went into the HSA during the year (Box 2).` : ""}${b3Note} Compare with W-2 box 12 code W; only deposits you made yourself outside payroll go under "HSA: own deposits".`.trim());
  return [{ type: "info", v, src: s, notes }];
}

function read1098(pms) {
  const f = {}, notes = [];
  const r = first(pms, pm => field(pm, [/^1\s*Mortgage interest received/i, /^Mortgage interest received/i]));
  if (r) f.interest = r;
  const pts = first(pms, pm => field(pm, [/^6\s*Points paid/i, /^Points paid on purchase/i]));
  if (pts && pts.value) f.points = pts;
  const tax = first(pms, pm => field(pm, [/Real Estate Taxes Paid/i, /^Property tax/i]));
  if (!f.interest) {                         // unlabeled 1098: box 1 is the first amount
    const pm = pms.find(p => /1098/.test(p.text)) || pms[0];
    const c = pm.nums.filter(n => n.v > 0).sort((a, b) => a.y - b.y || a.x - b.x)[0];
    if (c) f.interest = { value: dollars(c.v), cents: c.v, src: `first amount on the 1098 → ${c.raw} (page ${pm.n})`, conf: "check" };
    const pm10 = pm.ph.find(p => /^1$/.test(p.s) && pm.nums.some(n => Math.abs(n.y - p.y) < 4 && n.x > p.x && n.x - p.x < 120));
    if (pm10 && !tax) { const n = pm.nums.find(n => Math.abs(n.y - pm10.y) < 4 && n.x > pm10.x); notes.push(`Box 10 shows $${n.v.toFixed(2)}: usually property tax paid from escrow. Add it as property tax only if this is your home (a rental's tax goes on the rental).`); }
  }
  const propAddr = first(pms, pm => {
    const l = findLabels(pm, /^8\s*Address or description of property|Address or description of property securing/i)[0];
    if (!l) return null;
    const cand = pm.ph.find(x => x.y > l.y && x.y - l.y < 28 && Math.abs(x.x - l.x) < 60 && /\d+\s+[A-Za-z]/.test(x.s));
    return cand ? cand.s.slice(0, 60) : null;
  });
  if (propAddr) notes.push(`Property securing mortgage (Box 8): ${propAddr}.`);
  if (tax) notes.push(`Real estate tax paid from escrow: $${tax.cents.toFixed(2)}. Add it as a Property tax entry if this is your home.`);
  const out = f.interest ? [{ type: "m1098", v: { payer: payerName(pms.find(p => /1098/.test(p.text)) || pms[0]), ...vals(f) }, checks: checks(f), src: srcs(f), notes, _meta: { property_address: propAddr || undefined } }] : [];
  if (tax) out.push({ type: "ptax", v: { payer: propAddr ? `Escrow (${propAddr})` : "Escrow (from 1098)", amount: tax.value }, checks: ["amount"], src: { amount: tax.src }, notes: ["From the mortgage statement. Remove it if this mortgage is on a rental."], _meta: { property_address: propAddr || undefined } });
  return out;
}

function readHC(pms) {
  // photos are often tilted, so use the OCR reading order rather than rebuilt rows
  const t = pms.map(p => p.source === "ocr" ? p.items.map(i => i.s).join(" ") : p.text).join(" ");
  // first coverage row belongs to the subscriber: a mark (Y, X, ✓) in the box just before "Yes"
  const m = t.match(/minimum creditable coverage\?[\s\S]{0,120}?([^\s]{0,3})\s*Yes/i);
  const row = (t.match(/creditable coverage:?([\s\S]{0,160}?)Dec/i) || [])[1] || "";
  const full = !!(m && /[YX✓✔V]/i.test(m[1])) || /\bY\s*[\]|)]?\s*Yes/.test(t)
    || (/\[\s*\]\s*No/.test(row) && !/\[[XxY✓]\]/.test(row));          // "No" box printed empty and no month boxes marked
  return [{ type: "info", v: { ma_full_year_coverage: full }, src: {}, checks: ["ma_full_year_coverage"], _meta: { state: "MA" }, notes: [full ? "MA 1099-HC: full-year coverage looks marked Yes (read from a photo, so glance at the form)." : "MA 1099-HC read, but the full-year coverage box could not be read. Check it on the form."] }];
}

/* Prior-year return (TurboTax-style print): key totals + carryovers */
function readReturn(pms) {
  const all = pms.map(p => p.text).join("\n");
  const ym = all.match(/Form\s*1040\s*\(?\s*(20\d\d)|(20\d\d)\s*U\.?S\.? Individual Income Tax Return|For the year Jan\. 1.Dec\. 31, (20\d\d)/i);
  const year = ym ? +(ym[1] || ym[2] || ym[3]) : null;
  const f = {}, put = (k, re) => { const r = first(pms, pm => field(pm, re, { below: false, maxRight: 520 })) || first(pms, pm => field(pm, re, { right: false, maxDown: 0 })); if (r) f[k] = r; };
  const up = (k, re) => { // Intuit prints the amount a few points above its line
    for (const pm of pms) for (const lab of findLabels(pm, re)) {
      const n = pm.nums.filter(n => n.x > pm.width * .7 && n.y < lab.y + 12 && n.y > lab.y - 14).sort((a, b) => Math.abs(a.y - lab.y + 3) - Math.abs(b.y - lab.y + 3))[0];
      if (n) { f[k] = { value: dollars(n.v), cents: n.v, src: `"${lab.s.slice(0, 40)}" → ${n.raw} (page ${pm.n})`, conf: "high" }; return; }
    }
  };
  up("agi", /This is your adjusted gross income/i);
  up("taxable", /This is your taxable income/i);
  up("total_tax", /This is your total tax/i);
  up("payments", /These are your total payments/i);
  up("owed", /This is the amount you owe/i);
  up("overpaid", /This is the amount you overpaid/i);
  // Form 8582 Part VII: "<activity> ... unallowed loss" rows -> last money value on the row
  const pal = {};
  for (const pm of pms) {
    if (!/Form 8582/.test(pm.text) || !/Part VII|Allowed Losses|Part VI/i.test(pm.text)) continue;
    const head = findLabels(pm, /Unallowed loss/i)[0];
    for (const p of pm.ph) {
      if (!/^\d+\s+\w|^[A-Z0-9][\w .#-]{5,}$/.test(p.s) || /Total|Form|Part|Name of activity|Unallowed|Allowed|Enter|See/i.test(p.s) || /^[A-Z]\s+Ln\s+\d+/.test(p.s)) continue;
      const row = pm.nums.filter(n => Math.abs(n.y - p.y) < 4 && n.x > p.x + p.w).sort((a, b) => a.x - b.x);
      if (row.length >= 2 && head && p.y > head.y) pal[p.s.replace(/\s+[A-Z]\s+Ln\s+\d+$/, "").trim()] = dollars(row[row.length - 2].v);
    }
  }
  // Filing status from Form 1040 header
  // v0.14 (Claude): a status counts only as a checked box (the mark starts its own text line) or a "Filing Status: ..." summary line
  // (capital F and S, at the start of a line). A real 2025 TurboTax return has worksheet text "Enter the following amount
  // for your filing status:\nMarried filing jointly" (page 23), which v0.13 read as MFJ for a single filer. Two different statuses -> null.
  const FS_LABELS = [["mfj", "Married filing jointly"], ["hoh", "Head of household"], ["mfs", "Married filing separately"], ["single", "Single\\b"]];
  const fsFound = new Set(FS_LABELS.filter(([, l]) => new RegExp(`(?:^|\\n)[X✓✔■][ \\t]*\\n?[ \\t]*${l}`, "i").test(all) || new RegExp(`(?:^|\\n)Filing Status:[ \\t]*${l}`).test(all)).map(([k]) => k));
  const filing_status = fsFound.size === 1 ? [...fsFound][0] : null;

  // Age 65+ checkboxes on Form 1040 Standard Deduction section (mark after "You:"/"Spouse:", or at the start of its own line;
  // never the last letter of a word such as "TAX" on the line before)
  const age65 = /You:\s*[X✓✔■]\s*Were born before January 2|(?:^|\n)[X✓✔■][ \t]*\n?[ \t]*Were born before January 2/i.test(all);
  const spouse_age65 = /Spouse:\s*[X✓✔■]\s*Was born before January 2|(?:^|\n)[X✓✔■][ \t]*\n?[ \t]*Was born before January 2/i.test(all);

  // Split Short-Term (line 8) and Long-Term (line 13) Capital Loss Carryover Worksheet
  let st_capco = null, lt_capco = null;
  for (const pm of pms) {
    if (!/Capital Loss Carryover Worksheet/i.test(pm.text)) continue;
    const st = field(pm, [/Short-term capital loss carryover to 20\d\d/i, /^8\s+Subtract line 7 from line 5/i]);
    const lt = field(pm, [/Long-term capital loss carryover to 20\d\d/i, /^13\s+Subtract line 12 from line 10/i]);
    if (st && st.value > 0) st_capco = st.value;
    if (lt && lt.value > 0) lt_capco = lt.value;
  }
  const capco = (!st_capco && !lt_capco) ? first(pms, pm => /Capital Loss Carryover Worksheet/i.test(pm.text) ? field(pm, [/carryover to 20\d\d/i]) : null) : null;

  // MA Form 1 totals & MA Schedule B carryovers
  let ma_total_tax = null, ma_owed = null, ma_overpaid = null, ma_st_co = null, ma_lt_co = null, hasMA = false;
  for (const pm of pms) {
    if (/Massachusetts|Form 1\b.*Resident Income Tax|Schedule B.*Interest, Dividends/i.test(pm.text)) hasMA = true;
    if (/Schedule B/i.test(pm.text) && /Massachusetts|Short-term losses available for carryover/i.test(pm.text)) {
      const mst = field(pm, [/Short-term losses available for carryover/i, /^41\s*Short-term.*carryover/i]);
      const mlt = field(pm, [/Long-term losses available for carryover/i]);
      if (mst && mst.value > 0) ma_st_co = mst.value;
      if (mlt && mlt.value > 0) ma_lt_co = mlt.value;
    }
    if (/Form 1\b/i.test(pm.text) && /Massachusetts/i.test(pm.text)) {
      const mt = field(pm, [/^28\s*Total income tax/i, /Total income tax\b.*line 28/i]);
      const mo = field(pm, [/^51\s*Balance due/i, /Amount you owe\b.*51/i]);
      const mr = field(pm, [/^47\s*Overpayment/i, /^49\s*Refund/i]);
      if (mt) ma_total_tax = mt.value;
      if (mo) ma_owed = mo.value;
      if (mr) ma_overpaid = mr.value;
    }
  }

  // Form 5329 Part VII HSA excess carryover
  const hsaEx = first(pms, pm => /5329/.test(pm.text) ? field(pm, [/Excess contributions.*HSA|Total excess contributions.*48/i, /^48\s+Add lines 42 and 47/i]) : null);

  const notes = [];
  if (Object.keys(pal).length) notes.push("Suspended passive losses found on Form 8582: " + Object.entries(pal).map(([k, v]) => `${k} $${v.toLocaleString()}`).join("; "));
  if (st_capco || lt_capco) notes.push(`Federal capital loss carryover: ${st_capco ? `ST $${st_capco.toLocaleString()}` : ""}${st_capco && lt_capco ? ", " : ""}${lt_capco ? `LT $${lt_capco.toLocaleString()}` : ""}.`);
  if (ma_st_co || ma_lt_co) notes.push(`MA Schedule B loss carryover: ${ma_st_co ? `ST $${ma_st_co.toLocaleString()}` : ""}${ma_st_co && ma_lt_co ? ", " : ""}${ma_lt_co ? `LT $${ma_lt_co.toLocaleString()}` : ""}.`);
  return [{
    type: "return",
    v: {
      year, ...vals(f), filing_status, age65: age65 || undefined, spouse_age65: spouse_age65 || undefined,
      passive_unallowed: pal,
      st_capital_loss_carryover: st_capco, lt_capital_loss_carryover: lt_capco,
      capital_loss_carryover: capco ? capco.value : null,
      ma_st_loss_carryover: ma_st_co, ma_lt_loss_carryover: ma_lt_co,
      ma_total_tax, ma_owed, ma_overpaid,
      hsa_excess_remaining: hsaEx && hsaEx.value > 0 ? hsaEx.value : null
    },
    _meta: { filing_status: filing_status || undefined, state: hasMA ? "MA" : undefined, age65: age65 || undefined, spouse_age65: spouse_age65 || undefined },
    src: srcs(f), checks: [], notes
  }];
}

const vals = f => Object.fromEntries(Object.entries(f).map(([k, r]) => [k, r.value]));
const checks = f => Object.entries(f).filter(([, r]) => r.conf !== "high").map(([k]) => k);
const srcs = f => Object.fromEntries(Object.entries(f).map(([k, r]) => [k, r.src]));

/* SSA-1099 and 1099-R (added 2026-11-18 for the parents' returns): written from the official form layouts, NOT yet tested on
   real files - every value is flagged 'check'. */
function readSSA(pms) {
  const f = {}, put = (k, re) => { const r = first(pms, pm => field(pm, re)); if (r) f[k] = { ...r, conf: "check" }; };
  put("net_benefits", [/Net Benefits for 20\d\d/i, /^5\s*Net Benefits/i]);
  put("fed_wh", [/Voluntary Federal Income Tax Withheld/i]);
  if (!f.net_benefits) return [];
  return [{ type: "ssa", v: { payer: "Social Security", ...vals(f) }, checks: Object.keys(f), src: srcs(f), notes: ["SSA-1099 read automatically for the first time on this layout: check box 5 and box 6."] }];
}
function codeNear(pm, res) {   // box 7 holds a code (1, 2, 7, G, ...), not an amount
  for (const re of [].concat(res)) for (const lab of findLabels(pm, re)) {
    const c = pm.ph.filter(p => p !== lab && /^[1-9A-HJ-NP-Z]{1,2}$/.test(p.s) && p.y > lab.y - 3 && p.y - lab.y < 30 && p.x >= lab.x - 10 && p.x - lab.x < 160)
      .sort((a, b) => (a.y - b.y) || (a.x - b.x))[0];
    if (c) return c.s;
  }
  return "";
}
function read1099R(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("gross", [/^1\s*Gross distribution/i, /^Gross distribution/i]);
  put("taxable", [/^2a\s*Taxable amount/i, /^Taxable amount$/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i]);
  put("state_wh", [/^14\s*State tax withheld/i]);
  if (!f.gross) return [];
  const code = pms.map(pm => codeNear(pm, [/^7\s*Distribution code/i, /Distribution code\(s\)/i])).find(Boolean) || "";
  const allR = pms.map(p => p.text).join(" ");
  const payer = payerName(pms[0]);
  const iraChecked = /[X✓✔■]\s*IRA\/SEP\/SIMPLE|IRA\/SEP\/SIMPLE\s*[X✓✔■]/i.test(allR) ? "yes" : "";
  const govtHint = /OPM|OFFICE OF PERSONNEL|DFAS|DEFENSE FINANCE|MSRB|MTRS|MASSACHUSETTS STATE RETIREMENT|COMMONWEALTH OF MASS/i.test(payer + " " + allR) ? "yes" : "";
  const stateCode = /\bMA\b/.test(allR) && f.state_wh ? "MA" : undefined;
  return [{ type: "r1099", v: { payer, ...vals(f), code, ira: iraChecked, ma_exempt: govtHint }, checks: [...Object.keys(f), "ira", "code", ...(govtHint ? ["ma_exempt"] : [])], src: srcs(f),
    _meta: { state: stateCode },
    notes: ["1099-R read automatically: check every box, and confirm 'IRA' and MA government pension status." + (govtHint ? " Payer looks like a US/MA government pension (pre-selected as MA-exempt — verify)." : "")] }];
}

function read1099NEC(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("nonemployee_comp", [/^1\s*Nonemployee compensation/i, /^Nonemployee compensation/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i, /^Federal income tax withheld/i]);
  put("state_wh", [/^5\s*State tax withheld/i, /^State tax withheld/i]);
  if (!f.nonemployee_comp) return [];
  const allN = pms.map(p => p.text).join(" ");
  const stateCode = /\bMA\b/.test(allN) && f.state_wh ? "MA" : undefined;
  return [{ type: "nec", v: { payer: payerName(pms[0]), ...vals(f), expenses: "" }, checks: [...Object.keys(f), "expenses"], src: srcs(f),
    _meta: { state: stateCode },
    notes: ["1099-NEC read automatically: check box 1 and enter any Schedule C business expenses."] }];
}
function read1099G(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("unemployment", [/^1\s*Unemployment compensation/i, /^Unemployment compensation/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i, /^Federal income tax withheld/i]);
  put("state_wh", [/^11\s*State income tax withheld/i, /^State income tax withheld/i]);
  if (!f.unemployment) return [];
  const allG = pms.map(p => p.text).join(" ");
  const stateCode = /\bMA\b/.test(allG) && f.state_wh ? "MA" : undefined;
  return [{ type: "g1099", v: { payer: payerName(pms[0]), ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    _meta: { state: stateCode },
    notes: ["1099-G unemployment read automatically: verify box 1, box 4, and box 11."] }];
}
function read1098E(pms) {
  const f = {};
  const r = first(pms, pm => field(pm, [/^1\s*Student loan interest received/i, /^Student loan interest received/i]));
  if (!r) return [];
  f.interest = { ...r, conf: "check" };
  return [{ type: "e1098", v: { payer: payerName(pms[0]), ...vals(f) }, checks: ["interest"], src: srcs(f),
    notes: ["1098-E student loan interest read automatically: check box 1 (deduction phases out by MAGI and caps at $2,500)."] }];
}

function read1099K(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("gross_amount", [/^1a\s*Gross amount of payment card/i, /^Gross amount of payment card/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i, /^Federal income tax withheld/i]);
  put("state_wh", [/^8\s*State income tax withheld/i, /^State income tax withheld/i]);
  if (!f.gross_amount) return [];
  const allK = pms.map(p => p.text).join(" ");
  const stateCode = /\bMA\b/.test(allK) && f.state_wh ? "MA" : undefined;
  return [{ type: "k1099", v: { payer: payerName(pms[0]), ...vals(f) }, checks: [...Object.keys(f), "platform_fees", "miles_h1", "miles_h2"], src: srcs(f),
    _meta: { state: stateCode },
    notes: ["1099-K read automatically: Box 1a is GROSS rider payments before Uber/Lyft fees — enter your Uber/Lyft platform fees, mileage (split Jan-Jun vs Jul-Dec for 2026), tolls, and supplies below."] }];
}
function readRideshare(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("gross_amount", [/Gross (?:Trip |Ride )?Earnings/i, /Total Gross Earnings/i, /Gross Payments/i]);
  put("platform_fees", [/(?:Uber|Lyft|Service|Booking|Platform) Fees/i, /Expenses,? Fees,? and Tax/i]);
  put("tolls_parking", [/Tolls(?: and| &)?(?: Airport)? Fees/i, /^Tolls$/i]);
  put("business_miles", [/Online Miles/i, /Total (?:Business |Online |Driver )?Miles/i]);
  if (!f.gross_amount && !f.business_miles && !f.platform_fees) return [];
  const allR = pms.map(p => p.text).join(" ");
  const payer = /Lyft/i.test(allR) ? "Lyft" : (/Uber/i.test(allR) ? "Uber" : payerName(pms[0]));
  return [{ type: "k1099", v: { payer, ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    notes: [`${payer} annual summary read automatically: check gross earnings, platform fees, tolls, and online miles. For 2026, split miles into Jan-Jun (72.5c/mi) and Jul-Dec (76c/mi) to get the higher H2 rate.`] }];
}

function read1098T(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("tuition_paid", [/^1\s*Payments received for qualified tuition/i, /Payments received for qualified tuition/i]);
  put("scholarships", [/^5\s*Scholarships or grants/i, /^Scholarships or grants/i]);
  if (!f.tuition_paid && !f.scholarships) return [];
  return [{ type: "t1098", v: { institution: payerName(pms[0]), type: "aotc", ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    notes: ["1098-T tuition statement read automatically: verify Box 1 (tuition paid) and Box 5 (scholarships), and select AOTC vs. LLC (and enter MA college tuition if eligible for Schedule Y line 11)."] }];
}

function readK1(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("ordinary_income", [/^1\s*Ordinary business income/i, /Ordinary business income \(loss\)/i]);
  put("rental_income", [/^2\s*Net rental real estate/i, /Net rental real estate income/i]);
  put("interest", [/^5\s*Interest income/i, /^4\s*Interest income/i]);
  put("dividends", [/^6a\s*Ordinary dividends/i, /^5a\s*Ordinary dividends/i]);
  put("qual_dividends", [/^6b\s*Qualified dividends/i, /^5b\s*Qualified dividends/i]);
  put("st_gain", [/^8\s*Net short-term capital gain/i, /^7\s*Net short-term capital gain/i]);
  put("lt_gain", [/^9a\s*Net long-term capital gain/i, /^8a\s*Net long-term capital gain/i]);
  if (!Object.keys(f).length) return [];
  return [{ type: "k1", v: { entity: payerName(pms[0]), qbi_eligible: "yes", ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    notes: ["Schedule K-1 (Form 1065/1120-S) read automatically: verify Boxes 1, 2, 5, 6a/6b, 8, and 9a."] }];
}

function read1095A(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("premium", [/Annual Totals.*Enrollment Premiums/i, /Monthly Enrollment Premiums/i, /Annual Enrollment Premiums/i]);
  put("slcsp", [/Annual Totals.*SLCSP/i, /Second Lowest Cost Silver Plan/i, /Annual SLCSP/i]);
  put("aptc", [/Annual Totals.*Advance Payment/i, /Advance Payment of Premium Tax Credit/i, /Annual APTC/i]);
  if (!Object.keys(f).length) return [];
  return [{ type: "m1095a", v: { payer: payerName(pms[0]), ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    notes: ["Form 1095-A read automatically: verify Line 33 Annual Totals (Column A Premium, Column B SLCSP, Column C APTC) for Form 8962 reconciliation."] }];
}

function read1099MISC(pms) {
  const f = {}, put = (k, re, opt) => { const r = first(pms, pm => field(pm, re, opt)); if (r) f[k] = { ...r, conf: "check" }; };
  put("rents", [/^1\s*Rents/i, /^Rents$/i]);
  put("royalties", [/^2\s*Royalties/i, /^Royalties$/i]);
  put("other_income", [/^3\s*Other income/i, /^Other income$/i]);
  put("fed_wh", [/^4\s*Federal income tax withheld/i, /^Federal income tax withheld/i]);
  put("state_wh", [/^16\s*State tax withheld/i, /^State tax withheld/i]);
  if (!Object.keys(f).length) return [];
  const amt = (f.other_income ? f.other_income.value : 0) + (f.royalties ? f.royalties.value : 0) + (f.rents ? f.rents.value : 0);
  return [{ type: "other", v: { payer: payerName(pms[0]), amount: amt, ma_taxable: "yes", ...vals(f) }, checks: Object.keys(f), src: srcs(f),
    notes: ["Form 1099-MISC read automatically: verify Boxes 1 (Rents), 2 (Royalties), 3 (Other income), and 4/16 withholding. Move Box 1 rents to a Rental Property card if applicable."] }];
}

const READERS = { w2: readW2, int: readInt, div: readDiv, b: readB, sa: readSA, hsa5498: read5498, m1098: read1098, e1098: read1098E, t1098: read1098T, k1: readK1, m1095a: read1095A, misc1099: read1099MISC, nec: read1099NEC, k1099: read1099K, rideshare: readRideshare, g1099: read1099G, ma1099hc: readHC, ssa: readSSA, r1099: read1099R, return1040: readReturn };

export function readDocument(pages, filename = "") {
  const pms = pages.map(pageModel);
  const text = pms.map(p => p.text).join("\n");
  const kinds = classify(text, filename);
  FILE_PAYER = (filename.match(/\(([^)]{2,40})\)/) || [])[1] || "";   // "1099-INT (PNC).pdf" -> PNC
  if (!kinds.length) return { kinds, docs: [], notes: ["Could not tell which tax form this is. Add it by hand with the form buttons below."] };
  const docs = kinds.flatMap(k => READERS[k](pms));
  const meta = {};
  for (const d of docs) if (d._meta) for (const [k, v] of Object.entries(d._meta)) if (v !== undefined && v !== null && v !== "" && meta[k] === undefined) meta[k] = v;
  return { kinds, docs, year: taxYear(pms, filename, docs), notes: docs.flatMap(d => d.notes || []), ocr: pms.some(p => p.source === "ocr"), meta };
}

/* Tax year of a form: a return knows its year; otherwise the most common year printed on the form,
   ignoring revision dates ("Rev. 1-2024") and dates written as mm/dd/yyyy. */
function taxYear(pms, filename, docs) {
  const r = docs.find(d => d.type === "return"); if (r && r.v.year) return r.v.year;
  const now = new Date().getFullYear(), counts = {};
  const add = (y, w) => { if (y >= 2009 && y <= now) counts[y] = (counts[y] || 0) + w; };
  for (const pm of pms) for (const p of pm.ph) {
    if (p.s.length > 32) continue;                                   // long sentences are instructions ("acquired before 2014")
    if (/Rev\.?|\(Rev/i.test(p.s)) continue;                        // form revision dates
    for (const m of p.s.matchAll(/(?<![\d-])(20[0-4]\d)(?![\d])/g)) add(+m[1], /\d\/\d/.test(p.s) ? 1 : 2);
  }
  const fm = filename.match(/(?<!\d)(20[0-4]\d)(?!\d)/); if (fm) add(+fm[1], 3);
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return best ? +best[0] : null;
}

export function wordsFromTesseract(data) {
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words)
    if (w.text.trim()) out.push({ s: w.text, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0 });
  return out;
}
