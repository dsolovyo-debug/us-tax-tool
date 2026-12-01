/* Wrapper around Tesseract's worker: the host can't serve .gz files, so the English model ships as base64 text
   and this answers Tesseract's request for "eng.traineddata.gz" from it. Same origin, no network beyond the page. */
const realFetch = self.fetch.bind(self);
self.fetch = async (url, opts) => {
  if (String(url).endsWith("eng.traineddata.gz")) {
    const b64 = (await (await realFetch(new URL("lang/eng-traineddata-gz.b64.js", self.location.href))).text()).trim();
    return new Response(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
  }
  return realFetch(url, opts);
};
importScripts("worker.min.js");
