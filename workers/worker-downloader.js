import { CONFIG } from '../core/config.js';
import { doesWeightUrlMatchDtype } from '../core/model-config-utils.js';

export async function clearModelFromCache(modelIdOrUrl, dtype = null) {
    if (typeof caches === 'undefined' || !modelIdOrUrl) return;
    try {
        const cache = await caches.open('JAMES-model-cache-v3');
        const keys = await cache.keys();
        for (const req of keys) {
            const matches = dtype
                ? (req.url.includes(modelIdOrUrl) && doesWeightUrlMatchDtype(req.url, dtype))
                : req.url.includes(modelIdOrUrl);
            if (matches) {
                console.log(`[downloader] Purging corrupt/failed cached file: ${req.url}`);
                await cache.delete(req);
            }
        }
    } catch (e) {
        console.warn(`[downloader] Failed to purge cache for ${modelIdOrUrl}:`, e);
    }
}

export async function purgeRuntimeCacheEntries() {
    if (typeof caches === 'undefined') return;
    try {
        const cache = await caches.open('JAMES-model-cache-v3');
        const keys = await cache.keys();
        for (const req of keys) {
            const lower = req.url.toLowerCase();
            let pathname = lower;
            try { pathname = new URL(req.url).pathname.toLowerCase(); } catch (_) {}
            const isRuntime = pathname.endsWith('.wasm')
                || pathname.endsWith('.mjs')
                || pathname.endsWith('.js')
                || pathname.endsWith('.css')
                || lower.includes('ort-wasm')
                || lower.includes('cdn.jsdelivr.net');
            if (isRuntime) {
                console.log(`[downloader] Removing stale runtime entry from model cache: ${req.url}`);
                await cache.delete(req);
            }
        }
    } catch (e) {
        console.warn('[downloader] Failed to purge runtime cache entries:', e);
    }
}

export function shouldUseDownloadCache(url) {
    if (!url || typeof url !== 'string') return false;
    let pathname = url.toLowerCase();
    try { pathname = new URL(url).pathname.toLowerCase(); } catch (_) {}
    // NEVER intercept/chunk/cache executable JS/MJS/WASM runtime bundles (e.g., ort-wasm-*.jsep.mjs)
    if (
        pathname.endsWith('.wasm') ||
        pathname.endsWith('.mjs') ||
        pathname.endsWith('.js') ||
        pathname.endsWith('.css') ||
        pathname.includes('ort-wasm') ||
        url.includes('cdn.jsdelivr.net')
    ) {
        return false;
    }
    return (
        url.includes('huggingface.co') ||
        url.includes('hf.co') ||
        pathname.endsWith('.bin') ||
        pathname.endsWith('.onnx') ||
        pathname.endsWith('.onnx_data') ||
        pathname.endsWith('.safetensors')
    );
}

export function setupDownloadManager(env, selfRef) {
    const DOWNLOAD_CACHE = 'JAMES-model-cache-v3';
    const CHUNK_SIZE = CONFIG.worker.chunkSizeMb * 1024 * 1024;
    const MAX_DOWNLOAD_CONCURRENCY = CONFIG.worker.maxDownloadConcurrency;

    // Self-heal any previously poisoned ort-wasm/cdn.jsdelivr.net entries from older builds
    purgeRuntimeCacheEntries();

    const nativeFetch = selfRef.fetch.bind(selfRef);
    selfRef.fetch = customFetch;
    env.fetch = customFetch;

    // Active AbortController for the current download session.
    // Replaced every time a new model init starts.
    let _downloadAbortController = new AbortController();

    /** Cancel any in-flight downloads and return a fresh signal for the next batch. */
    selfRef.abortDownloads = function () {
        _downloadAbortController.abort();
        _downloadAbortController = new AbortController();
        return _downloadAbortController.signal;
    };

    /** Return the signal for the current download session. */
    selfRef.getDownloadSignal = function () {
        return _downloadAbortController.signal;
    };

    function getCacheRequest(url) {
        return new Request(url, { method: 'GET', mode: 'cors', credentials: 'omit' });
    }

    async function cacheMatch(url) {
        if (typeof caches === 'undefined') return null;
        try {
            const cache = await caches.open(DOWNLOAD_CACHE);
            const hit = await cache.match(getCacheRequest(url), { ignoreSearch: true, ignoreVary: true, ignoreMethod: true });
            if (hit) return hit;
            // Read-only fallback for models cached earlier in transformers-cache
            if (typeof caches.has === 'function' ? await caches.has('transformers-cache') : true) {
                const legacyCache = await caches.open('transformers-cache');
                const legacyHit = await legacyCache.match(url, { ignoreSearch: true, ignoreVary: true, ignoreMethod: true })
                    || await legacyCache.match(getCacheRequest(url), { ignoreSearch: true, ignoreVary: true, ignoreMethod: true });
                if (legacyHit) return legacyHit;
            }
            return null;
        } catch (e) {
            console.warn(`[downloader] Cache match failed for ${url}:`, e);
            return null;
        }
    }

    async function cachePut(url, response) {
        if (typeof caches === 'undefined') return response;
        try {
            const cache = await caches.open(DOWNLOAD_CACHE);
            let clone;
            try {
                clone = response.clone();
            } catch (cloneErr) {
                console.warn(`[downloader] Failed to clone response for cache:`, cloneErr);
                return response;
            }
            await cache.put(getCacheRequest(url), clone);
        } catch (e) {
            console.warn(`[downloader] Cache put failed for ${url}:`, e);
        }
        return response;
    }

    function reportProgress(loaded, total, url) {
        selfRef.postMessage({ status: 'downloading', loaded, total, file: url });
    }

    async function fetchHead(url, signal) {
        const response = await nativeFetch(
            new Request(url, { method: 'HEAD', mode: 'cors', credentials: 'omit' }),
            { signal }
        );
        if (!response.ok) throw new Error(`HEAD failed for ${url}: ${response.status}`);
        return response;
    }

    async function downloadChunk(url, range, signal) {
        const response = await nativeFetch(
            new Request(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'omit',
                headers: { Range: `bytes=${range.start}-${range.end}` },
                cache: 'no-store',
            }),
            { signal }
        );
        if (!(response.ok || response.status === 206)) {
            throw new Error(`Chunk download failed: ${response.status} ${response.statusText}`);
        }
        return response.arrayBuffer();
    }

    async function fetchWithProgress(url, total = 0, signal) {
        const response = await nativeFetch(
            new Request(url, { method: 'GET', mode: 'cors', credentials: 'omit' }),
            { signal }
        );
        if (!response.ok) throw new Error(`Download failed: ${response.status}`);
        
        total = total || Number(response.headers.get('content-length')) || 0;
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        
        if (!response.body) {
            const buf = await response.arrayBuffer();
            reportProgress(buf.byteLength, total || buf.byteLength, url);
            return cachePut(url, new Response(buf, { headers: { 'Content-Type': contentType, 'Content-Length': String(buf.byteLength) } }));
        }

        const reader = response.body.getReader();
        let loaded = 0;
        const chunks = [];
        
        while (true) {
            if (signal?.aborted) throw new DOMException('Download aborted', 'AbortError');
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            reportProgress(loaded, total || loaded, url); // Ensure it reports *something*
        }
        
        const blob = new Blob(chunks, { type: contentType });
        return cachePut(url, new Response(blob, {
            headers: { 'Content-Type': contentType, 'Content-Length': String(blob.size) },
        }));
    }

    async function downloadAndCache(url, signal) {
        const cached = await cacheMatch(url);
        if (cached) return cached;

        // On mobile devices, bypass chunked buffering.
        // Chunked buffering holds dozens of ArrayBuffers + Blob + cloned Response concurrently in V8 heap,
        // exceeding Android WebView heap limit and causing OOM. Stream sequentially with fetchWithProgress instead.
        const isMobile = selfRef.isMobile || (typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent));
        if (isMobile) {
            return fetchWithProgress(url, 0, signal);
        }

        let head;
        try {
            head = await fetchHead(url, signal);
        } catch (headErr) {
            if (headErr?.name === 'AbortError') throw headErr; // propagate abort, don't fall back
            return fetchWithProgress(url, 0, signal);
        }

        const total = Number(head.headers.get('content-length')) || 0;
        const contentType = head.headers.get('content-type') || 'application/octet-stream';
        const acceptRanges = (head.headers.get('accept-ranges') || '').toLowerCase();
        const contentEncoding = (head.headers.get('content-encoding') || '').toLowerCase();

        // Never use byte-range chunking on compressed (gzip/br/deflate) or small metadata responses
        if (!total || total <= CHUNK_SIZE || !acceptRanges.includes('bytes') || contentEncoding) {
            return fetchWithProgress(url, total, signal);
        }

        const ranges = [];
        for (let start = 0; start < total; start += CHUNK_SIZE) {
            ranges.push({ start, end: Math.min(start + CHUNK_SIZE - 1, total - 1) });
        }

        const results = new Array(ranges.length);
        let loaded = 0;
        let nextIndex = 0;
        let active = 0;
        let failed = false;
        let settled = false;

        return new Promise((resolve, reject) => {
            function finish(err) {
                if (settled) return;
                settled = true;
                if (err) reject(err);
                else {
                    const blob = new Blob(results, { type: contentType });
                    results.fill(null);
                    const finalResponse = new Response(blob, {
                        headers: { 'Content-Type': contentType, 'Content-Length': String(blob.size) },
                    });
                    resolve(cachePut(url, finalResponse));
                }
            }

            function spawnNext() {
                if (failed || settled) return;
                if (nextIndex >= ranges.length) {
                    if (active === 0) finish(null);
                    return;
                }

                const index = nextIndex++;
                active++;

                downloadChunk(url, ranges[index], signal)
                    .then(chunk => {
                        if (failed || settled) return;
                        results[index] = chunk;
                        loaded += chunk.byteLength;
                        reportProgress(loaded, total, url);
                        active--;
                        spawnNext();
                        if (nextIndex >= ranges.length && active === 0) finish(null);
                    })
                    .catch(err => {
                        if (!failed) {
                            failed = true;
                            finish(err);
                        }
                    });
            }

            for (let i = 0; i < MAX_DOWNLOAD_CONCURRENCY; i++) spawnNext();
        });
    }

    async function customFetch(resource, init = {}) {
        let request;
        if (resource instanceof Request) {
            request = resource.clone();
        } else {
            request = new Request(resource, init);
        }
        if (request.method !== 'GET' || request.headers.has('Range')) {
            return nativeFetch(request);
        }
        if (!shouldUseDownloadCache(request.url)) {
            return nativeFetch(request);
        }

        const cached = await cacheMatch(request.url);
        if (cached) {
            const cl = cached.headers.get('content-length');
            if (cl === '0') {
                console.warn(`[Cache Corrupt] 0-length cached file for ${request.url}, clearing...`);
                try {
                    const cache = await caches.open(DOWNLOAD_CACHE);
                    await cache.delete(getCacheRequest(request.url));
                } catch (_) {}
            } else {
                console.log(`[Cache Hit] ${request.url}`);
                const size = Number(cl) || 0;
                if (size > 1024 * 1024) {
                    reportProgress(size, size, request.url);
                }
                return cached;
            }
        }

        const signal = selfRef.getDownloadSignal ? selfRef.getDownloadSignal() : undefined;
        try {
            return await downloadAndCache(request.url, signal);
        } catch (err) {
            if (err?.name === 'AbortError') throw err; // propagate abort, don't fall back
            console.warn('Custom fetch failed, falling back to native fetch:', err);
            return nativeFetch(resource instanceof Request ? resource.clone() : new Request(resource, init));
        }
    }
}
