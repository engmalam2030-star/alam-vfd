/* ملف الأوفلاين (v57-2).

   إيه اللي كان بيحصل قبل كده: الصفحة الكبيرة (20 ميجا) كانت بتتحفظ في الكاش وهي لسه
   مضغوطة من السيرفر (Cloudflare بيبعتها zstd أو brotli). الكاش كان بيحفظ الصفحة
   بعد ما المتصفح فكّها، لكن بيسيب هيدر content-encoding زي ما هو. فأول فتحة كانت
   بتيجي من الشبكة وتشتغل، وتاني فتحة كانت بتيجي من الكاش والهيدر بيقول للسيرفر
   "دي مضغوطة" وهي مش مضغوطة — فالصفحة بتقع بـ ERR_FAILED.

   الحل: بنحفظ الصفحة بعد فكّها بهيدرات من عندنا (من غير content-encoding خالص)،
   وبنكتب نسخة واحدة بس من مكان واحد، وبنقراها بعد الكتابة نتأكد إنها كاملة.
   ولو أي حاجة في الكاش باظت، التصفح بيرجع للشبكة بدل ما يقع.

   لو غيّرت أي حاجة في الملفات، غيّر رقم VERSION تحت (v57-3, v57-4 ...) عشان
   النسخة الجديدة تحل محل القديمة. */

const VERSION = "v57-5";
const CACHE_NAME = "alam-vfd-" + VERSION;
const SHELL = "./index.html";

/* علامة بنكتبها بنفسنا على أي حاجة بنحفظها، عشان نعرف نرفض أي نسخة قديمة أو باظت */
const MARK = "x-alam-shell";
const MIN_BYTES = 100000; /* أقل من كده يبقى الملف ناقص، مش الصفحة */

const PRECACHE = [
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./maskable-192.png",
  "./maskable-512.png",
  "./apple-touch-icon-180.png"
];

/* ===== حفظ نسخة نضيفة: بنفكّ الملف الأول ونحفظه بهيدرات من عندنا ===== */
async function storeClean(cache, key, res) {
  const buf = await res.arrayBuffer();
  const headers = new Headers();
  const type = res.headers.get("content-type");
  if (type) headers.set("content-type", type);
  headers.set(MARK, "1");
  await cache.put(key, new Response(buf, { status: 200, statusText: "OK", headers: headers }));
  return buf.byteLength;
}

/* هل النسخة المحفوظة سليمة؟ (علامتنا موجودة، ومفيش content-encoding) */
function isClean(res) {
  if (!res) return false;
  if (res.headers.get(MARK) !== "1") return false;
  if (res.headers.get("content-encoding")) return false;
  return true;
}

/* ===== الصفحة الكبيرة: نسخة واحدة بس، وواحد بس اللي بيكتبها ===== */
let shellWrite = null;

function storeShell(res) {
  if (shellWrite) return shellWrite;
  shellWrite = (async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      const bytes = await storeClean(cache, SHELL, res);
      if (bytes < MIN_BYTES) { await cache.delete(SHELL); return; }
      /* نتأكد إن اللي اتكتب فعلاً كامل — لو ناقص نمسحه بدل ما نخدمه بعدين */
      const back = await cache.match(SHELL);
      if (!back) return;
      const got = await back.arrayBuffer();
      if (!got || got.byteLength !== bytes) await cache.delete(SHELL);
    } catch (e) {}
  })().then(
    () => { shellWrite = null; },
    () => { shellWrite = null; }
  );
  return shellWrite;
}

/* بنجيب الصفحة من الكاش لو سليمة، وإلا null (بعد ما نمسح الباظ) */
async function cachedShell() {
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(SHELL);
    if (!hit) return null;
    if (!isClean(hit)) { await cache.delete(SHELL); return null; }
    return hit;
  } catch (e) {
    return null;
  }
}

/* صفحة صغيرة بديلة: بترجع Response حقيقي دايمًا، عشان التنقل ما يقعش أبدًا */
function offlinePage() {
  const html = "<!doctype html><html lang=\"ar\" dir=\"rtl\"><meta charset=\"utf-8\">"
    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    + "<title>ALAM VFD</title>"
    + "<body style=\"margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;"
    + "background:#f4f6f9;color:#12212f;display:flex;min-height:100vh;align-items:center;"
    + "justify-content:center;text-align:center;padding:24px;line-height:1.9\">"
    + "<div><div style=\"font-size:19px;font-weight:800;color:#0d3b66\">ALAM VFD</div>"
    + "<p style=\"margin:10px 0 0;font-size:15px\">مفيش نت ومفيش نسخة محفوظة على الجهاز.<br>"
    + "افتح التطبيق مرة واحدة والنت شغّال، وبعدها هيفتح من غير نت.</p></div></body></html>";
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
}

/* ===== التنقل بين الصفحات ===== */
function handleNavigate(event, req) {
  /* بنخلي الـservice worker عايش لحد ما الحفظ يخلص، مش بنسيبه في النص */
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  event.waitUntil(gate);

  event.respondWith((async () => {
    const hit = await cachedShell();
    if (hit) { release(); return hit; }

    try {
      const res = await fetch(req);
      if (res && res.ok && res.status === 200 && res.type === "basic") {
        storeShell(res.clone()).then(release, release);
        return res;
      }
      release();
      if (res) return res;
    } catch (e) {
      /* الشبكة وقعت — نكمل للكاش */
    }

    const again = await cachedShell();
    release();
    return again || offlinePage();
  })());
}

/* ===== بقية الملفات: الأيقونات والمانيفست ===== */
function handleAsset(event, req) {
  event.respondWith((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (isClean(hit)) return hit;
      const res = await fetch(req);
      if (res && res.status === 200 && res.type === "basic") {
        const copy = res.clone();
        storeClean(cache, req, copy).catch(() => null);
      }
      if (res) return res;
    } catch (e) {}
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
    } catch (e) {}
    return new Response("", { status: 504, statusText: "offline" });
  })());
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      for (const url of PRECACHE) {
        try {
          const res = await fetch(url, { cache: "no-store" });
          if (res && res.ok) await storeClean(cache, url, res);
        } catch (e) {}
      }
    } catch (e) {}
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => (k === CACHE_NAME ? null : caches.delete(k))));
    } catch (e) {}
    await self.clients.claim();
  })());
});

/* الصفحة بتبعت الرسالة دي بعد ما تفتح: احفظ الصفحة الكبيرة.
   لو التنقل نفسه حفظها خلاص، مش بنعمل حاجة (ومش بننزّل الـ20 ميجا تاني). */
async function ensureShell() {
  if (shellWrite) return shellWrite;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(SHELL);
    if (isClean(hit)) return;
  } catch (e) {}
  try {
    const res = await fetch(SHELL, { cache: "no-store" });
    if (res && res.ok) await storeShell(res);
  } catch (e) {}
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "cache-shell") {
    event.waitUntil(ensureShell());
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") { handleNavigate(event, req); return; }
  handleAsset(event, req);
});
