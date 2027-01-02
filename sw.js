const CACHE_NAME = 'JAMES-v5.61';

// Only cache truly static assets - NOT external CDNs that break offline installs
const STATIC_ASSETS = [];

// App files: network-first but cached for offline PWA compliance
const NETWORK_FIRST = [
    '/',
    '/assets/james-math.wasm',
    '/core/config.js',
    '/core/wasm-levenshtein.js',
    '/core/model-config-utils.js',
    '/core/cloud-client.js',
    '/core/chat-db.js',
    '/core/chat-manager.js',
    '/core/users-book.js',
    '/core/audio-wakelock.js',
    '/core/stream-manager.js',
    '/core/message-renderer.js',
    '/core/model-panel.js',
    '/games/chess.js',
    '/games/game-logic.js',
    '/games/game-ui.js',
    '/games/game-controller.js',
    '/core/global-state.js',
    '/core/app.js',
    '/core/diagnostics.js',
    '/core/error-boundary.js',
    '/core/profiler.js',
    '/workers/worker.js',
    '/core/worker-controller.js',
    '/workers/worker-device-detect.js',
    '/workers/worker-downloader.js',
    '/workers/worker-presets.js',
    '/workers/worker-system-prompt.js',
    '/workers/worker-prompt-tiers.js',
    '/workers/tools-worker.js',
    '/tools/tools-bridge.js',
    '/tools/tools-search.js',
    '/tools/tool-router.js',
    '/tools/tool-router-bundle.js',
    '/pages/about.html',
    '/pages/docs.html',
    '/pages/models.html',
    '/pages/faq.html',
    '/pages/share.html',
    '/pages/tests.html',
    '/workers/python-worker.js',
    '/core/orama.js',
    '/nlp/smalltalk.js',
    '/nlp/smalltalk-extra.js',
    '/tools/tools-physics.js',
    '/tools/tools-art.js',
    '/core/ui-manager.js',
    '/core/input-processor.js',
    '/core/attachment-manager.js',
    '/core/crypto-utils.js',
    '/tools/router.js',
    '/tools/rules.js',
    '/tools/rules-part1.js',
    '/tools/rules-part2.js',
    '/tools/maps.js',
    '/tools/utils.js',
    '/core/webgl-bg.js',
    '/index.html',
    '/style.css',
    '/manifest.json',
    '/assets/favicon.ico',
    '/assets/icon-192.png',
    '/assets/icon-512.png',
    '/assets/apple-touch-icon.png',
    '/assets/preview.png'
];

// Install: resiliently pre-cache static assets and app files so a single flaky asset doesn't abort offline install
self.addEventListener('install', (e) => {
    const urls = [...STATIC_ASSETS, ...NETWORK_FIRST];
    e.waitUntil(
        caches.open(CACHE_NAME).then(c =>
            Promise.allSettled(
                urls.map(u => c.add(u).catch(err => console.warn('[SW] Pre-cache skipped:', u, err?.message || err)))
            )
        )
    );
    self.skipWaiting();
});

// Activate: delete old caches
self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then(keys =>
            Promise.all(
                keys.filter(k => k !== CACHE_NAME && !k.startsWith('JAMES-model-cache') && k !== 'transformers-cache')
                    .map(k => caches.delete(k))
            )
        )
    );
    self.clients.claim();
});

// Focus or open the app window when a timer/chat notification is clicked
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
            for (const client of clientList) {
                if ('focus' in client) return client.focus();
            }
            if (self.clients.openWindow) return self.clients.openWindow('/');
        })
    );
});

// Fetch: network-first for app files, cache-first for CDN assets
self.addEventListener('fetch', (event) => {
    // Only cache GET requests
    if (event.request.method !== 'GET') return;

    // Do not cache extension requests
    if (!event.request.url.startsWith('http')) return;

    const url = new URL(event.request.url);
    const filename = url.pathname.split('/').pop();

    // Always bypass SW for large remote model weight files and Hugging Face assets
    // (local james-math.wasm MUST stay SW-cached for offline boot)
    if (
        url.hostname.includes('huggingface.co') ||
        url.hostname.includes('hf.co') ||
        url.pathname.includes('.onnx') ||
        url.pathname.includes('.bin') ||
        url.pathname.includes('.safetensors') ||
        url.pathname.includes('.onnx_data')
    ) {
        return;
    }

    // Network-first for same-origin app files ONLY (never poison cache with third-party origins)
    if (url.origin === self.location.origin && (url.pathname === '/' || NETWORK_FIRST.some(f => filename === f || url.pathname.endsWith(f)))) {
        event.respondWith(
            fetch(event.request)
                .then(res => {
                    if (res && res.ok && !res.redirected) {
                        const clone = res.clone();
                        caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => {});
                    }
                    return res;
                })
                .catch(async () => {
                    const cached = await caches.match(event.request, { ignoreSearch: true });
                    if (cached) return cached;
                    return new Response('Network error in app file', { status: 503 });
                })
        );
        return;
    }

    // CDN assets: cache-first (only cache complete 200 non-HTML responses for JS/MJS/WASM)
    if (url.hostname.includes('jsdelivr.net') || url.hostname.includes('cdn.') || url.hostname.includes('cdnjs.') || url.hostname.includes('esm.sh')) {
        const isRuntimeScript = /\.(?:mjs|js|wasm)$/i.test(url.pathname) || url.pathname.toLowerCase().includes('ort-wasm');
        if (isRuntimeScript) {
            event.respondWith(
                fetch(event.request)
                    .then(res => {
                        const ct = (res.headers.get('content-type') || '').toLowerCase();
                        if (res && res.status === 200 && !res.redirected && !ct.includes('text/html')) {
                            const clone = res.clone();
                            caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => {});
                        }
                        return res;
                    })
                    .catch(async () => {
                        const cached = await caches.match(event.request, { ignoreSearch: true });
                        if (cached) return cached;
                        return new Response('Network error in CDN runtime fetch', { status: 503 });
                    })
            );
            return;
        }
        event.respondWith(
            caches.match(event.request, { ignoreSearch: true }).then(cached =>
                cached ?? fetch(event.request).then(res => {
                    const ct = (res.headers.get('content-type') || '').toLowerCase();
                    if (res && res.status === 200 && !res.redirected && !ct.includes('text/html')) {
                        const clone = res.clone();
                        caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => {});
                    }
                    return res;
                }).catch(() => new Response('Network error in CDN fetch', { status: 503 }))
            )
        );
        return;
    }

    // Everything else: network with cache fallback
    event.respondWith(
        fetch(event.request)
            .then(res => {
                if (res && res.ok && (event.request.mode === 'navigate' || (url.origin === self.location.origin && url.pathname.startsWith('/assets/')))) {
                    // Cache navigations and same-origin /assets/* on demand
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
                }
                return res;
            })
            .catch(async () => {
                const cached = await caches.match(event.request, { ignoreSearch: true });
                if (cached) return cached;
                
                // If this is a navigation request and we have no exact cache, fall back to cached app shell
                if (event.request.mode === 'navigate') {
                    const shell = (await caches.match('/index.html', { ignoreSearch: true }))
                        || (await caches.match('/', { ignoreSearch: true }));
                    if (shell) return shell;
                    return new Response(
                        `<!DOCTYPE html>
                        <html lang="en">
                        <head>
                            <meta charset="UTF-8">
                            <meta name="viewport" content="width=device-width, initial-scale=1.0">
                            <title>JAMES - Offline</title>
                            <style>
                                body { font-family: monospace; background: #000; color: #0f0; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
                                h1 { font-size: 2rem; margin-bottom: 10px; }
                                p { font-size: 1rem; color: #a0a0a0; max-width: 600px; line-height: 1.5; }
                                button { margin-top: 20px; padding: 10px 20px; background: transparent; color: #0f0; border: 1px solid #0f0; cursor: pointer; font-family: monospace; font-size: 1rem; transition: background 0.2s; }
                                button:hover { background: #0f0; color: #000; }
                            </style>
                        </head>
                        <body>
                            <h1>CONNECTION LOST</h1>
                            <p>You are currently completely offline, and this page hasn't been cached yet.<br><br>The JAMES terminal is still fully functional offline if you navigate back to the main app interface.</p>
                            <button onclick="window.location.href='/'">RETURN TO TERMINAL</button>
                        </body>
                        </html>`,
                        {
                            headers: { 'Content-Type': 'text/html' }
                        }
                    );
                }
                
                return new Response('Network error and no cache available', { status: 503 });
            })
    );
});

// Implement Background Sync for delayed analytics or diagnostic reports
self.addEventListener('sync', (event) => {
    if (event.tag === 'sync-diagnostics') {
        event.waitUntil(
            new Promise((resolve) => {
                console.log('[SW] Background sync: Sending diagnostic telemetry...');
                setTimeout(resolve, 2000);
            })
        );
    }
});

