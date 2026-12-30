const CACHE_VERSION = 'v5';
const STATIC_CACHE = `campus-social-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `campus-social-runtime-${CACHE_VERSION}`;
const ACTIVE_CACHES = [STATIC_CACHE, RUNTIME_CACHE];

// Precache core app shell + 100% offline Attendance Calculator
const CORE_ASSETS = [
    '/',
    '/index.html',
    '/dashboard.html',
    '/dashboard.css',
    '/notes.html',
    '/notes.js',
    '/rooms.html',
    '/rooms.js',
    '/attendance.html',
    '/attendance.js',
    '/manifest.json',
    '/icons/icon-192x192.png',
    '/icons/icon-512x512.png'
];

// Never cache admin pages so moderation always runs live code
const BYPASS_PATHS = ['/admin.html', '/admin.js'];

// Clean Offline Fallback Page (links directly to offline Attendance Tracker)
const OFFLINE_FALLBACK_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Offline | Campus Social</title>
    <style>
        body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: #f8fafc;
            color: #0f172a;
            font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            padding: 20px;
            box-sizing: border-box;
        }
        .card {
            background: #ffffff;
            border: 1px solid #e2e8f0;
            border-radius: 16px;
            padding: 28px 24px;
            max-width: 380px;
            width: 100%;
            text-align: center;
            box-shadow: 0 10px 25px rgba(15, 23, 42, 0.06);
        }
        h1 { margin: 8px 0 8px; font-size: 20px; }
        p { margin: 0 0 20px; font-size: 14px; color: #64748b; line-height: 1.5; }
        .actions { display: flex; flex-direction: column; gap: 10px; }
        a, button {
            display: block;
            width: 100%;
            padding: 11px 16px;
            border-radius: 8px;
            font-size: 14px;
            font-weight: 600;
            text-decoration: none;
            cursor: pointer;
            box-sizing: border-box;
            font-family: inherit;
        }
        .primary { background: #2563eb; color: #ffffff; border: none; }
        .secondary { background: #f1f5f9; color: #0f172a; border: 1px solid #e2e8f0; }
    </style>
</head>
<body>
    <div class="card">
        <div style="font-size: 40px;">📡</div>
        <h1>You're Offline</h1>
        <p>Internet connection nahi hai, par tum apna Attendance &amp; Bunk Calculator bina network ke use kar sakte ho.</p>
        <div class="actions">
            <a href="/attendance.html" class="primary">📊 Open Bunk Calculator (Offline)</a>
            <button type="button" class="secondary" onclick="window.location.reload()">🔄 Retry Connection</button>
        </div>
    </div>
</body>
</html>`;

// 1. Install: Precache core files individually so one missing asset never breaks install
self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(STATIC_CACHE).then((cache) =>
            Promise.all(
                CORE_ASSETS.map((path) =>
                    cache.add(new Request(path, { cache: 'reload' })).catch((err) => {
                        console.warn(`[SW] Failed to precache ${path}:`, err);
                    })
                )
            )
        )
    );
});

// 2. Activate: Purge old caches & take immediate control
self.addEventListener('activate', (event) => {
    event.waitUntil(
        Promise.all([
            caches.keys().then((cacheNames) =>
                Promise.all(
                    cacheNames.map((name) => {
                        if (!ACTIVE_CACHES.includes(name)) {
                            return caches.delete(name);
                        }
                        return null;
                    })
                )
            ),
            self.clients.claim()
        ])
    );
});

// Allow manual skipWaiting trigger if needed later
self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

// Helper: Check if response is valid & safe to cache
function isCacheableResponse(response) {
    return Boolean(response && response.ok && response.status === 200 && response.type === 'basic');
}

// Helper: Network-First for HTML, JS, CSS (guarantees fresh deploys, works offline)
async function networkFirst(request, isNavigation = false) {
    try {
        const networkResponse = await fetch(request);
        if (isCacheableResponse(networkResponse)) {
            const cache = await caches.open(RUNTIME_CACHE);
            cache.put(request, networkResponse.clone());
        }
        return networkResponse;
    } catch {
        const cached = await caches.match(request);
        if (cached) return cached;

        if (isNavigation) {
            return new Response(OFFLINE_FALLBACK_HTML, {
                status: 503,
                statusText: 'Offline',
                headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
        }
        return new Response('', { status: 503, statusText: 'Offline' });
    }
}

// Helper: Cache-First for static icons, images & fonts (instant loads)
async function cacheFirst(request) {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
        const networkResponse = await fetch(request);
        if (isCacheableResponse(networkResponse)) {
            const cache = await caches.open(RUNTIME_CACHE);
            cache.put(request, networkResponse.clone());
        }
        return networkResponse;
    } catch {
        return new Response('', { status: 503, statusText: 'Offline' });
    }
}

// 3. Fetch Router
self.addEventListener('fetch', (event) => {
    const { request } = event;

    // Only intercept GET requests
    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    // Only handle same-origin http(s) requests.
    // Automatically bypasses Firebase Auth, Firestore, Analytics, Cloudinary & browser extensions.
    if (url.origin !== self.location.origin) return;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    // Bypass Admin Panel (always network-only)
    if (BYPASS_PATHS.includes(url.pathname)) return;

    const isNavigation = request.mode === 'navigate' || request.destination === 'document';
    const isCodeAsset =
        request.destination === 'script' ||
        request.destination === 'style' ||
        url.pathname.endsWith('.js') ||
        url.pathname.endsWith('.css') ||
        url.pathname.endsWith('.html');

    if (isNavigation || isCodeAsset) {
        event.respondWith(networkFirst(request, isNavigation));
        return;
    }

    // Images, icons, manifest, fonts
    event.respondWith(cacheFirst(request));
});