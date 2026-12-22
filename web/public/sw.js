const CACHE_NAME = "beacon-shell-v8";
const SHELL_ASSETS = [
  "/",
  "/favicon.svg",
  "/manifest.webmanifest",
  "/splash.mp4",
  "/splash-poster.jpg",
];
const IMMUTABLE_STATIC_PATHS = new Set([
  "/splash-poster.jpg",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/branding/rainbow-bg.jpg",
  "/branding/beca-normal.webp",
  "/branding/beca-warning.webp",
  "/branding/beca-offline.webp",
  "/branding/beca-night.webp",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

/**
 * 为 iOS Safari / 现代浏览器的 <video> Range 请求构建合规的 206 Partial Content 响应，
 * 避免 Cache Storage 返回 200 OK 导致 Safari 二次启动拒绝播片。
 */
async function respondWithVideoRange(req, cachedResponse) {
  const rangeHeader = req.headers.get("range");
  if (!rangeHeader) {
    return cachedResponse;
  }

  const buf = await cachedResponse.arrayBuffer();
  const total = buf.byteLength;
  const match = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
  if (!match) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": cachedResponse.headers.get("Content-Type") || "video/mp4",
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
      },
    });
  }

  let start = match[1] ? Number.parseInt(match[1], 10) : 0;
  let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;

  if (!match[1] && match[2]) {
    const suffixLen = Number.parseInt(match[2], 10);
    start = Math.max(0, total - suffixLen);
    end = total - 1;
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start >= total || start > end) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  end = Math.min(end, total - 1);
  const sliced = buf.slice(start, end + 1);
  return new Response(sliced, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": cachedResponse.headers.get("Content-Type") || "video/mp4",
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(sliced.byteLength),
      "Accept-Ranges": "bytes",
    },
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws/") ||
    url.pathname.startsWith("/install.sh") ||
    url.pathname.startsWith("/themes/")
  ) {
    return;
  }

  // 开屏视频采用 Cache-First + Range 206 切片，确保 iOS Safari 二次启动零延迟秒播
  if (url.pathname === "/splash.mp4") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(url.pathname);
        if (cached) {
          return respondWithVideoRange(req, cached);
        }
        const netRes = await fetch(req);
        // 仅缓存完整 200 响应；若首请求为 206 Range，后台拉取完整文件入缓存
        if (netRes.status === 200) {
          cache.put(url.pathname, netRes.clone()).catch(() => undefined);
        } else if (netRes.status === 206) {
          fetch(url.pathname)
            .then((fullRes) => {
              if (fullRes.status === 200) {
                return cache.put(url.pathname, fullRes);
              }
              return undefined;
            })
            .catch(() => undefined);
        }
        return netRes;
      })(),
    );
    return;
  }

  // 带内容哈希的 Vite /assets/*、自托管字体 /fonts/* 与静态品牌图采用 Cache-First，双端二次打开 0ms 秒读本地缓存
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/fonts/") ||
    IMMUTABLE_STATIC_PATHS.has(url.pathname)
  ) {
    const cacheKey = url.pathname.startsWith("/assets/") ? req : url.pathname;
    event.respondWith(
      caches.match(cacheKey).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res.status === 200) {
              const clone = res.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(cacheKey, clone))
                .catch(() => undefined);
            }
            return res;
          }),
      ),
    );
    return;
  }

  // HTML 导航与 manifest 采用 Network-First，保证发版即时更新同时支持弱网/离线兜底
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.status === 200 && SHELL_ASSETS.includes(url.pathname)) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
        }
        return res;
      })
      .catch(() => caches.match(req)),
  );
});
