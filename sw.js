/* ملف الأوفلاين (v58).

   المشكلة اللي كانت بتخلي التطبيق يفتح أول مرة بس، أو يفضل يعرض نسخة قديمة:
   1) الصفحة الكبيرة (20 ميجا) كانت بتتحفظ في الكاش وهي لسه مضغوطة، فالهيدر بيقول
      "مضغوطة" والجسم مش مضغوط — الصفحة بتقع بـ ERR_FAILED في تاني فتحة.
   2) الـservice worker كان بيجيب الصفحة من الشبكة بطلب عادي، والطلب العادي بيقبل
      نسخة قديمة من كاش المتصفح (GitHub بيبعت max-age=600). فأي نسخة قديمة كانت
      بتتحفظ في الكاش بتاع الأوفلاين وتفضل هي اللي بتتعرض بعد كده للأبد، حتى بعد
      ما ننشر نسخة جديدة — لأن الكاش بيخدم قبل الشبكة ومحدش بيسأل الشبكة تاني.

   الحل في النسخة دي:
   - كل طلب للصفحة بيتأكد الأول من ملف صغير ./version.json (بيتنزّل من غير كاش
     خالص). لو رقم البيلد اللي على السيرفر هو نفسه اللي محفوظ في الكاش، بنخدم من
     الكاش على طول (سريع، من غير ما ننزّل الـ20 ميجا). لو مختلف، بننزّل الصفحة
     الجديدة ونحفظها. يعني مستحيل نفضل نعرض نسخة قديمة.
   - كل تنزيل للصفحة بيتم بـ cache: "no-store" وبرابط بيتغيّر كل مرة، فكاش
     المتصفح وكاش الـCDN مش بيشاركوا فيه.
   - بنحفظ الصفحة بعد فكّها بهيدرات من عندنا (من غير content-encoding خالص)،
     وبنكتب الطول ورقم البيلد جوه الهيدر، وبنقراها بعد الكتابة نتأكد إنها كاملة.
   - لو أي حاجة في الكاش باظت، أو الشبكة وقعت، بنرجع لنسخة سليمة أو لصفحة بديلة،
     مش بنقع.
   - أول ما نسخة جديدة تتفعّل، أي صفحة قديمة مفتوحة بتتعاد تحميلها لوحدها عشان
     تشوف النسخة الجديدة على طول.

   لو غيّرت أي حاجة في الملفات، غيّر VERSION هنا وكمان build في version.json. */

const VERSION = "v61";
const CACHE_NAME = "alam-vfd-" + VERSION;
const SHELL = "./index.html";
const BUILD_URL = "./version.json";

/* علامة بنكتبها بنفسنا على أي حاجة بنحفظها، عشان نعرف نرفض أي نسخة قديمة أو باظت */
const MARK = "x-alam-shell";
const LEN = "x-alam-len";
const BUILDH = "x-alam-build";
const MIN_BYTES = 100000; /* أقل من كده يبقى الملف ناقص، مش الصفحة */

const PRECACHE = [
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./maskable-192.png",
  "./maskable-512.png",
  "./apple-touch-icon-180.png"
];

/* رابط جديد كل مرة، عشان ولا كاش المتصفح ولا كاش الـCDN يردّوا بنسخة قديمة */
function bust(url) {
  return url + (url.indexOf("?") > -1 ? "&" : "?") + "t=" + Date.now() + Math.random().toString(36).slice(2, 7);
}

/* تنزيل من الشبكة بس، من غير أي كاش */
async function fetchFresh(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs || 60000);
  try {
    return await fetch(bust(url), {
      cache: "no-store",
      credentials: "same-origin",
      headers: { "cache-control": "no-cache", "pragma": "no-cache" },
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/* رقم البيلد اللي على السيرفر دلوقتي، أو null لو الشبكة وقعت */
async function remoteBuild() {
  try {
    const res = await fetchFresh(BUILD_URL, 4000);
    if (!res || !res.ok) return null;
    const data = await res.json();
    const b = data && data.build;
    return (typeof b === "string" && b) ? b : null;
  } catch (e) {
    return null;
  }
}

/* حفظ نسخة نضيفة: بنفكّ الملف الأول ونحفظه بهيدرات من عندنا، وبنقراه تاني نتأكد */
async function storeClean(cache, key, res, build, minBytes) {
  const buf = await res.arrayBuffer();
  if (!buf) throw new Error("empty");
  const size = buf.byteLength;
  if (minBytes && size < minBytes) throw new Error("short");

  const headers = new Headers();
  headers.set("content-type", res.headers.get("content-type") || "application/octet-stream");
  headers.set(MARK, "1");
  headers.set(LEN, String(size));
  if (build) headers.set(BUILDH, build);

  await cache.put(key, new Response(buf, { status: 200, statusText: "OK", headers }));

  /* نتأكد إن اللي اتكتب فعلاً كامل — لو ناقص نمسحه بدل ما نخدمه بعدين */
  const back = await cache.match(key);
  if (!back) throw new Error("no readback");
  const got = await back.arrayBuffer();
  if (!got || got.byteLength !== size) { await cache.delete(key); throw new Error("bad readback"); }
  return size;
}

/* هل النسخة المحفوظة سليمة؟ (علامتنا والطول موجودين، ومفيش content-encoding) */
function isClean(res) {
  if (!res) return false;
  if (res.headers.get(MARK) !== "1") return false;
  if (res.headers.get("content-encoding")) return false;
  if (!res.headers.get(LEN)) return false;
  return true;
}

async function cachedShell(cache) {
  try {
    const hit = await cache.match(SHELL);
    if (!hit) return null;
    if (!isClean(hit)) { await cache.delete(SHELL); return null; }
    return hit;
  } catch (e) {
    return null;
  }
}

/* نفس الحاجة، بس بنتأكد كمان إن الجسم اللي متحفظ كامل مش مقطوع:
   بنقراه ونقارن طوله بالطول اللي كتبناه وقت الحفظ، وبنشوف بدايته ونهايته.
   أي نسخة مقطوعة بتتمسح فورًا بدل ما تتعرض. */
async function verifiedShell(cache) {
  const hit = await cachedShell(cache);
  if (!hit) return null;
  const want = parseInt(hit.headers.get(LEN) || "0", 10);
  let buf;
  try { buf = await hit.arrayBuffer(); } catch (e) { buf = null; }
  if (!buf || !want || buf.byteLength !== want || buf.byteLength < MIN_BYTES) {
    try { await cache.delete(SHELL); } catch (e) {}
    return null;
  }
  const head = new TextDecoder("utf-8").decode(buf.slice(0, 64)).toLowerCase();
  const tail = new TextDecoder("utf-8").decode(buf.slice(-64)).toLowerCase();
  if (head.indexOf("<") !== 0 || tail.indexOf("</html") === -1) {
    try { await cache.delete(SHELL); } catch (e) {}
    return null;
  }
  const headers = new Headers();
  headers.set("content-type", hit.headers.get("content-type") || "text/html; charset=utf-8");
  headers.set(MARK, "1");
  headers.set(LEN, String(want));
  const build = hit.headers.get(BUILDH);
  if (build) headers.set(BUILDH, build);
  return new Response(buf, { status: 200, statusText: "OK", headers: headers });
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
    + "افتح التطبيق مرة واحدة والنت شغّال، وبعدها هيفتح من غير نت.</p>"
    + "<p style=\"margin:14px 0 0\"><a href=\"./\" style=\"color:#175c96\">حاول تاني</a></p>"
    + "</div></body></html>";
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
  });
}

/* ===== التنقل بين الصفحات ===== */
async function handleNavigate(event, req) {
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch (e) { cache = null; }

  const cached = cache ? await verifiedShell(cache) : null;
  const cachedBuild = cached ? cached.headers.get(BUILDH) : null;

  /* 1) هل اللي على السيرفر أحدث من اللي في الكاش؟ */
  const remote = await remoteBuild();

  /* 2) الكاش سليم ومطابق للسيرفر: نخدمه على طول، من غير تنزيل */
  if (cached && (!remote || remote === cachedBuild)) return cached;

  /* 3) محتاجين نسخة جديدة (أو مفيش نسخة خالص) */
  try {
    const res = await fetchFresh(SHELL, 90000);
    if (res && res.ok && res.status === 200) {
      const copy = res.clone();
      const build = remote || cachedBuild || null;
      const storing = cache ? storeClean(cache, SHELL, copy, build, MIN_BYTES).catch(() => null) : Promise.resolve(null);
      try { event.waitUntil(storing); } catch (e) {}
      return res; /* بنبعت للصفحة أول ما تنزل، والحفظ بيكمل في الخلفية */
    }
    if (cached) return cached;
    if (res) return res;
  } catch (e) {
    /* الشبكة وقعت — نكمل للكاش */
  }

  /* 4) مفيش شبكة: نخدم أي نسخة سليمة محفوظة، وإلا الصفحة البديلة */
  if (cached) return cached;
  const again = cache ? await cachedShell(cache) : null;
  return again || offlinePage();
}

/* ===== بقية الملفات: الأيقونات والمانيفست ===== */
async function handleAsset(event, req) {
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (isClean(hit)) return hit;
    const res = await fetch(req);
    if (res && res.status === 200 && res.type === "basic") {
      const copy = res.clone();
      storeClean(cache, req, copy, null, 0).catch(() => null);
    }
    if (res) return res;
  } catch (e) {}
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
  } catch (e) {}
  return new Response("", { status: 504, statusText: "offline" });
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      for (const url of PRECACHE) {
        try {
          const res = await fetchFresh(url, 20000);
          if (res && res.ok) await storeClean(cache, url, res, null, 0);
        } catch (e) {}
      }
    } catch (e) {}
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    let replaced = false;
    try {
      const keys = await caches.keys();
      for (const k of keys) {
        if (k !== CACHE_NAME) { await caches.delete(k); replaced = true; }
      }
    } catch (e) {}
    try { await self.clients.claim(); } catch (e) {}

    /* نسخة قديمة كانت متسطبة: أي صفحة قديمة مفتوحة بتتعاد تحميلها عشان تشوف
       النسخة الجديدة على طول، بدل ما تفضل على القديمة لحد ما يقفلها بنفسه */
    if (replaced) {
      try {
        const list = await self.clients.matchAll({ type: "window" });
        for (const c of list) {
          try { c.navigate(c.url).catch(() => {}); } catch (e) {}
        }
      } catch (e) {}
    }
  })());
});

/* الصفحة بتبعت الرسالة دي بعد ما تفتح: احفظ نسخة للأوفلاين.
   لو فيه نسخة سليمة محفوظة، مش بنعمل حاجة (ومش بننزّل الـ20 ميجا تاني). */
async function ensureShell() {
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(SHELL);
    if (isClean(hit)) return;
    const build = await remoteBuild();
    const res = await fetchFresh(SHELL, 90000);
    if (res && res.ok) await storeClean(cache, SHELL, res, build, MIN_BYTES);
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

  if (req.mode === "navigate") {
    event.respondWith(handleNavigate(event, req));
    return;
  }
  event.respondWith(handleAsset(event, req));
});
