// Run with: node tests/test-bugfix-regressions.js
import assert from 'node:assert';
import fs from 'node:fs';
import {
    doesWeightUrlMatchDtype,
    extractCachedModelsFromUrls
} from '../core/model-config-utils.js';
import { MODEL_PRESETS } from '../workers/worker-presets.js';
import { formatTimerDuration, getRemainingSeconds } from '../tools/tools-bridge.js';

let passed = 0;
let failed = 0;

function check(name, fn) {
    try {
        fn();
        console.log(`PASS: ${name}`);
        passed++;
    } catch (err) {
        console.error(`FAIL: ${name} - ${err.message}`);
        failed++;
    }
}

const cssSrc = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const rendererSrc = fs.readFileSync(new URL('../core/message-renderer.js', import.meta.url), 'utf8');
const appSrc = fs.readFileSync(new URL('../core/app.js', import.meta.url), 'utf8');
const wcSrc = fs.readFileSync(new URL('../core/worker-controller.js', import.meta.url), 'utf8');
const workerSrc = fs.readFileSync(new URL('../workers/worker.js', import.meta.url), 'utf8');
const downloaderSrc = fs.readFileSync(new URL('../workers/worker-downloader.js', import.meta.url), 'utf8');

console.log('--- Bug #1: Long Unbroken String Wrapping & Overflow Guards ---');

check('style.css centers .chat-log with safe center to prevent left-edge clipping', () => {
    assert(/\.chat-log\s*\{[^}]*align-items:\s*safe center/s.test(cssSrc));
});

check('style.css sets min-width: 0 on .message-wrap, .assistant-msg-container, .user-msg-container, and .message-content', () => {
    assert(/\.message-wrap\s*\{[^}]*min-width:\s*0/s.test(cssSrc));
    assert(/\.assistant-msg-container\s*\{[^}]*min-width:\s*0/s.test(cssSrc));
    assert(/\.user-msg-container\s*\{[^}]*min-width:\s*0/s.test(cssSrc));
    assert(/\.message-content\s*\{[^}]*min-width:\s*0/s.test(cssSrc));
});

check('style.css configures overflow-wrap: anywhere, break-word, and word-break: break-word on .message-content', () => {
    const match = cssSrc.match(/^\.message-content\s*\{([^}]*)\}/m);
    assert(match, '.message-content block missing');
    const body = match[1];
    assert(body.includes('overflow-wrap: break-word'));
    assert(body.includes('overflow-wrap: anywhere'));
    assert(body.includes('word-break: break-word'));
});

check('style.css keeps pre, table, and .katex-display-wrap scoped to max-width: 100% with overflow-x: auto', () => {
    assert(/\.message-content pre\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/s.test(cssSrc));
    assert(/\.message-content table\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/s.test(cssSrc));
    assert(/\.message-content \.katex-display-wrap\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/s.test(cssSrc));
});

check('message-renderer.js updateLiveBubble clears temporary pre-wrap before rendering formatted markdown', () => {
    assert(/bubble\.style\.whiteSpace\s*=\s*['"]['"];\s*[\r\n]+\s*bubble\.innerHTML\s*=\s*formatAssistantMessage/.test(rendererSrc));
});

console.log('\n--- Bug #2: Multi-Conversation Guard & Global Thinking Status Sync ---');

check('app.js defines hasAnyActiveGeneration and syncGlobalGenerationUI helpers', () => {
    assert(/function\s+hasAnyActiveGeneration\s*\(/.test(appSrc));
    assert(/function\s+syncGlobalGenerationUI\s*\(/.test(appSrc));
});

check('sendMessage, regenerateLastTurn, and newChatBtn block starting another conversation while generating', () => {
    assert(/function\s+sendMessage\b[\s\S]{0,400}hasAnyActiveGeneration\(\)/.test(appSrc));
    assert(/function\s+regenerateLastTurn\b[\s\S]{0,250}hasAnyActiveGeneration\(\)/.test(appSrc));
    assert(/newChatBtn\.addEventListener\(['"]click['"][\s\S]{0,120}hasAnyActiveGeneration\(\)/.test(appSrc));
});

check('onWorkerStatus deletes finished chat BEFORE syncGlobalGenerationUI evaluates remaining active threads', () => {
    const idxDelete = appSrc.indexOf('workerController.activeGenerations.delete(msgChatId);');
    const idxSync = appSrc.indexOf('syncGlobalGenerationUI({ statusOverride });');
    assert(idxDelete !== -1 && idxSync !== -1 && idxDelete < idxSync, 'delete must precede syncGlobalGenerationUI');
});

check('handleStopGeneration stops background active threads when clicked after switching threads', () => {
    assert(/function\s+handleStopGeneration\b[\s\S]*?Array\.from\(workerController\.activeGenerations\.entries\(\)\)/.test(appSrc));
});

check('Functional multi-thread status check: status stays busy while thread B still thinks after thread A replies', () => {
    const activeGenerations = new Map();
    const abortedTargets = new Set();
    let cannedActive = false;
    const hasAnyActive = () => {
        if (cannedActive) return true;
        for (const tid of activeGenerations.values()) {
            if (tid != null && !abortedTargets.has(tid)) return true;
        }
        return false;
    };
    activeGenerations.set(1, 101);
    activeGenerations.set(2, 102);
    assert.strictEqual(hasAnyActive(), true);
    activeGenerations.delete(1); // Thread 1 finished
    assert.strictEqual(hasAnyActive(), true, 'Thread 2 is still thinking so global state must not go idle');
    activeGenerations.delete(2); // Thread 2 finished
    assert.strictEqual(hasAnyActive(), false, 'Once all threads finish, global state becomes idle');
});

console.log('\n--- Bug #3: Downloaded Model Cache Matching & Switching Reliability ---');

check('doesWeightUrlMatchDtype separates q4 vs q4f16 vs q8 weights accurately', () => {
    const q4Url = 'https://huggingface.co/onnx-community/Qwen2.5-1.5B-Instruct/resolve/main/onnx/model_q4.onnx';
    const q4f16Url = 'https://huggingface.co/onnx-community/Qwen2.5-1.5B-Instruct/resolve/main/onnx/model_q4f16.onnx_data';
    const quantizedUrl = 'https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/onnx/model_quantized.onnx';
    assert.strictEqual(doesWeightUrlMatchDtype(q4Url, 'q4'), true);
    assert.strictEqual(doesWeightUrlMatchDtype(q4Url, 'q4f16'), false);
    assert.strictEqual(doesWeightUrlMatchDtype(q4f16Url, 'q4f16'), true);
    assert.strictEqual(doesWeightUrlMatchDtype(q4f16Url, 'q4'), false);
    assert.strictEqual(doesWeightUrlMatchDtype(quantizedUrl, 'q8'), true);
    assert.strictEqual(doesWeightUrlMatchDtype(quantizedUrl, 'q4'), false);
});

check('extractCachedModelsFromUrls does not falsely flag GPU q4f16 preset when only CPU q4 weights exist', () => {
    const urls = [
        'https://huggingface.co/onnx-community/Qwen2.5-1.5B-Instruct/resolve/main/onnx/model_q4.onnx',
        'https://huggingface.co/onnx-community/Qwen2.5-1.5B-Instruct/resolve/main/config.json'
    ];
    const match = extractCachedModelsFromUrls(urls, MODEL_PRESETS);
    assert.strictEqual(match.cachedPresetIds.has('cpu-qwen25-15b-q4'), true);
    assert.strictEqual(match.cachedPresetIds.has('gpu-qwen25-15b-q4f16'), false);
});

check('worker.js disables redundant transformers-cache and awaits old session disposal before loading next model', () => {
    assert(/env\.useBrowserCache\s*=\s*false/.test(workerSrc));
    assert(/env\.backends\.onnx\.wasm\.proxy\s*=\s*false/.test(workerSrc));
    const idxDispose = workerSrc.indexOf('await chatbot.dispose()');
    const idxInit = workerSrc.indexOf('newChatbot = await initializeModel(');
    assert(idxDispose !== -1 && idxInit !== -1 && idxDispose < idxInit, 'must dispose old model before initializing next');
});

check('worker.js only purges cache on actual corruption errors and rethrows AbortError in all init loops', () => {
    assert(/function\s+isCorruptCacheError\s*\(/.test(workerSrc));
    assert(/if\s*\(isCorruptCacheError\(err\)\)/.test(workerSrc));
    const abortChecks = (workerSrc.match(/if\s*\(isAbortError\(/g) || []).length;
    assert(abortChecks >= 5, `expected AbortError checks in all catch blocks, saw ${abortChecks}`);
});

check('worker-downloader.js falls back read-only to transformers-cache and supports dtype-scoped clearing', () => {
    assert(downloaderSrc.includes("'transformers-cache'"));
    assert(downloaderSrc.includes('doesWeightUrlMatchDtype'));
});

check('worker-controller.js provides recycleLocalWorker and app.js uses it with lastSuccessfulPreset fallback tracking', () => {
    assert(/recycleLocalWorker\s*\(\)/.test(wcSrc));
    assert(/recycleLocalWorker\(\)\.postMessage/.test(appSrc));
    assert(/globalState\.lastSuccessfulPreset\s*=/.test(appSrc));
});

console.log('\n--- Bug #4: Persistent Wall-Clock Timer, Alarm & Notifications ---');

const bridgeSrc = fs.readFileSync(new URL('../tools/tools-bridge.js', import.meta.url), 'utf8');
const audioSrc = fs.readFileSync(new URL('../core/audio-wakelock.js', import.meta.url), 'utf8');
const swSrc = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

check('formatTimerDuration and getRemainingSeconds handle 30-min, 1-hr+, and past deadlines', () => {
    assert.strictEqual(formatTimerDuration(1800), '30:00');
    assert.strictEqual(formatTimerDuration(3665), '1:01:05');
    assert.strictEqual(formatTimerDuration(0), '00:00');
    assert.strictEqual(getRemainingSeconds(10000, 7500), 3);
    assert.strictEqual(getRemainingSeconds(10000, 12000), 0);
});

check('tools-bridge.js mounts timers outside #chatLog, persists to localStorage, and uses wall-clock endTime', () => {
    assert(bridgeSrc.includes('TIMERS_STORAGE_KEY'));
    assert(bridgeSrc.includes("document.getElementById('timerContainer')"));
    assert(!bridgeSrc.includes('logEl.appendChild(div)'));
    assert(!bridgeSrc.includes('remaining--'));
    assert(bridgeSrc.includes("addEventListener('visibilitychange'"));
    assert(bridgeSrc.includes('reg.showNotification('));
});

check('audio-wakelock.js exposes repeating alarm controls and sw.js handles notificationclick', () => {
    assert(/export function startTimerAlarm\b/.test(audioSrc));
    assert(/export function stopTimerAlarm\b/.test(audioSrc));
    assert(/export function unlockAudio\b/.test(audioSrc));
    assert(swSrc.includes("addEventListener('notificationclick'"));
    assert(appSrc.includes('restoreActiveTimers()'));
    assert(appSrc.includes('unlockAudio()'));
});

console.log('\n--- Tasks #1-#4: User\'s Book, Cloud History, Hardware Detect & Model Panel ---');

import { formatBookLines, parseBookLines, runBookCommand, resolveNoteTarget } from '../core/users-book.js';
import { CONFIG } from '../core/config.js';
import { shouldUseDownloadCache } from '../workers/worker-downloader.js';
const modelPanelSrc = fs.readFileSync(new URL('../core/model-panel.js', import.meta.url), 'utf8');
const detectSrc = fs.readFileSync(new URL('../workers/worker-device-detect.js', import.meta.url), 'utf8');
const javaSrc = fs.readFileSync(new URL('../android/app/src/main/java/net/smalltalkapps/chatbotjames/MainActivity.java', import.meta.url), 'utf8');

check('User\'s Book helpers parse, deduplicate, format, and handle cmd commands', () => {
    const parsed = parseBookLines('- Name: Andrey\nPrefers short answers\nname: andrey\n\nUses Android', []);
    assert.strictEqual(parsed.length, 3);
    assert.strictEqual(formatBookLines(parsed), 'Name: Andrey\nPrefers short answers\nUses Android');
    assert.strictEqual(runBookCommand('add Loves physics').action, 'add');
    assert.strictEqual(runBookCommand('del 2').index, 1);
    assert.strictEqual(runBookCommand('edit').mode, 'notepad');
    assert.strictEqual(runBookCommand('export').action, 'export');
    assert.strictEqual(runBookCommand('exit').action, 'close');
    assert.strictEqual(runBookCommand('bogus').action, 'error');
});

check('Android MainActivity bridge exposes saveUserBook, loadUserBook, and shareUserBook', () => {
    assert(javaSrc.includes('public synchronized boolean saveUserBook('));
    assert(javaSrc.includes('public synchronized String loadUserBook()'));
    assert(javaSrc.includes('public boolean shareUserBook('));
});

check('Cloud API uses expanded cloud tier history budget and larger tool cap', () => {
    assert(CONFIG.tiers.cloud.maxHistory >= 100);
    assert(CONFIG.tiers.cloud.contextLimit >= 64000);
    assert(appSrc.includes("? 'cloud'"));
    assert(appSrc.includes('function _getToolResultCharCap('));
    assert(appSrc.includes('if (isCloud) return 32000;'));
    assert(!appSrc.includes('params_billions'), 'app.js must read preset.params, not nonexistent params_billions');
    assert(appSrc.includes('truncated: true,'));
    assert(!appSrc.includes('const MAX_TOOL_RESULT_CHARS = 1500;'));
    const toolsWorkerSrc = fs.readFileSync(new URL('../workers/tools-worker.js', import.meta.url), 'utf8');
    assert(toolsWorkerSrc.includes('maxChars = Math.min(Math.max(parseInt(params?.maxChars, 10) || 16000, 1000), 32000)'));
});

check('Hardware detection runs even in Cloud API mode with main-thread & WebGL fallbacks', () => {
    assert(wcSrc.includes("type: 'detect-hardware'"));
    assert(modelPanelSrc.includes('ensureHardwareDetected()'));
    assert(modelPanelSrc.includes('Integrated GPU (WebGPU)'));
    assert(detectSrc.includes("document.createElement('canvas')"));
    assert(detectSrc.includes('adapter.info?.isFallbackAdapter'));
    assert(detectSrc.includes('crossOriginIsolated'));
});

check('Downloader never intercepts/chunks ORT WASM/MJS/JS CDN runtime files', () => {
    assert.strictEqual(shouldUseDownloadCache('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/ort-wasm-simd-threaded.jsep.mjs'), false);
    assert.strictEqual(shouldUseDownloadCache('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/ort-wasm-simd-threaded.jsep.wasm?v=1'), false);
    assert.strictEqual(shouldUseDownloadCache('https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/onnx/model_q4.onnx'), true);
});

const sysPromptSrc = fs.readFileSync(new URL('../workers/worker-system-prompt.js', import.meta.url), 'utf8');
const promptTiersSrc = fs.readFileSync(new URL('../workers/worker-prompt-tiers.js', import.meta.url), 'utf8');
check('System prompt and compact tier document User\'s Book commands, AI CRUD tools, and IndexedDB storage (no fake disk path)', () => {
    for (const cmd of ['encrypted IndexedDB', 'help', 'add <text>', 'find <', 'del <#>', 'edit', 'list', 'export', 'import', 'clear', 'exit', 'write_note', 'edit_note', 'delete_note', 'list_notes']) {
        assert(sysPromptSrc.includes(cmd), `worker-system-prompt.js missing ${cmd}`);
        assert(promptTiersSrc.includes(cmd), `worker-prompt-tiers.js missing ${cmd}`);
    }
    assert(/User\\?'s Book/.test(sysPromptSrc), "worker-system-prompt.js missing User's Book");
    assert(/User\\?'s Book/.test(promptTiersSrc), "worker-prompt-tiers.js missing User's Book");
    assert(!sysPromptSrc.includes('USERBOOK.TXT'), 'worker-system-prompt.js must not reference fake USERBOOK.TXT file');
    assert(!promptTiersSrc.includes('USERBOOK.TXT'), 'worker-prompt-tiers.js must not reference fake USERBOOK.TXT file');
    assert(!sysPromptSrc.includes('C:\\JAMES'), 'worker-system-prompt.js must not reference fake C:\\JAMES path');
    assert(appSrc.includes("toolName === 'edit_note'"));
    assert(appSrc.includes("toolName === 'delete_note'"));
    assert(appSrc.includes("toolName === 'list_notes'"));
});

check('resolveNoteTarget matches by id, 1-based index, or case-insensitive query', () => {
    const sample = [
        { id: 'a1', text: 'User lives in Tel Aviv' },
        { id: 'b2', text: 'Prefers concise answers' }
    ];
    assert.strictEqual(resolveNoteTarget(sample, { id: 'b2' })?.id, 'b2');
    assert.strictEqual(resolveNoteTarget(sample, { index: 1 })?.id, 'a1');
    assert.strictEqual(resolveNoteTarget(sample, { query: 'concise' })?.id, 'b2');
    assert.strictEqual(resolveNoteTarget(sample, { index: 99 }), null);
});

console.log('\n--- Bug #5: Mobile/TV Virtual Keyboard Focus & Dismissal ---');

const uiManagerSrc = fs.readFileSync(new URL('../core/ui-manager.js', import.meta.url), 'utf8');

check('ui-manager.js gates setIdleState auto-focus and removes initTVMode auto-focus', () => {
    assert(/shouldAutoFocusInput\s*\(\)/.test(uiManagerSrc));
    assert(/dismissKeyboard\s*\(\)/.test(uiManagerSrc));
    assert(/if\s*\(this\.shouldAutoFocusInput\(\)\)\s*\{\s*[\r\n]+\s*input\.focus\(\);/.test(uiManagerSrc));
    const tvBlock = uiManagerSrc.match(/initTVMode\s*\(\)\s*\{([^}]*)\}/s);
    assert(tvBlock, 'initTVMode block missing');
    assert(!tvBlock[1].includes('.focus('), 'initTVMode must not auto-focus cmdInput');
});

check('ui-manager.js dismissKeyboard blurs input and invokes AndroidBridge.hideKeyboard when present', () => {
    assert(uiManagerSrc.includes('input.blur()'));
    assert(uiManagerSrc.includes('window.AndroidBridge.hideKeyboard()'));
    assert(javaSrc.includes('public void hideKeyboard()'));
    assert(javaSrc.includes('hideSoftInputFromWindow'));
});

check('app.js dismisses keyboard on sendMessage for mobile/TV, guards Escape focus, and keeps Edit focus', () => {
    const sendMatch = appSrc.match(/uiManager\.cmdInput\.value\s*=\s*'';[\s\S]{0,120}/);
    assert(sendMatch && sendMatch[0].includes('dismissKeyboard()'), 'sendMessage must dismiss keyboard on mobile/TV');
    assert(/if\s*\(uiManager\.shouldAutoFocusInput\(\)\)\s*\{\s*[\r\n]+\s*document\.getElementById\('cmdInput'\)\?\.focus\(\);/.test(appSrc));
    assert(/onEditUserMsg[\s\S]{0,1200}uiManager\.cmdInput\.focus\(\)/.test(appSrc), 'onEditUserMsg must still focus cmdInput');
    assert(appSrc.includes('e.isComposing || e.keyCode === 229'), 'Enter handler must be IME-safe');
});

console.log('\n--- Features: Local TTS, User\'s Book Import & SW Offline Polish ---');

import { stripMarkdownForSpeech, isTtsSupported, isTtsEnabled, setTtsEnabled } from '../core/audio-wakelock.js';
import { parseImportedBook } from '../core/users-book.js';
const indexHtmlSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

check('stripMarkdownForSpeech removes think blocks, code blocks, HTML tags, and markdown syntax', () => {
    const cleaned = stripMarkdownForSpeech('<think>secret</think>Hello **world**! See [docs](https://example.com) and `x=1`.\n```js\nconsole.log(1)\n```');
    assert.strictEqual(cleaned, 'Hello world! See docs and x=1. code snippet');
    assert.strictEqual(isTtsSupported(), false);
    setTtsEnabled(true);
    assert.strictEqual(isTtsEnabled(), true);
    setTtsEnabled(false);
    assert.strictEqual(isTtsEnabled(), false);
});

check('local TTS uses per-message Read Aloud button only (no header toggle, no auto-read)', () => {
    assert(!indexHtmlSrc.includes('id="ttsToggleBtn"'), 'ttsToggleBtn should be removed from header');
    assert(!appSrc.includes('ttsToggleBtn'), 'app.js should not reference ttsToggleBtn');
    assert(!appSrc.includes('speakText('), 'app.js should not auto-read responses');
    assert(rendererSrc.includes('function _makeSpeakButton('));
});

check('parseImportedBook strips export header, skips (empty), merges & deduplicates entries', () => {
    const existing = [{ id: '1', text: 'Name: Andrey', timestamp: 100 }];
    const exported = '# JAMES AI — USERBOOK.TXT (2 entries)\n\nName: Andrey\n- Likes sci-fi\n(empty)\n';
    const merged = parseImportedBook(exported, existing);
    assert.strictEqual(merged.length, 2);
    assert.strictEqual(merged[0].id, '1');
    assert.strictEqual(merged[1].text, 'Likes sci-fi');
    assert.strictEqual(runBookCommand('import').action, 'import');
    assert(indexHtmlSrc.includes('id="bookImportBtn"'));
    assert(indexHtmlSrc.includes('id="bookImportInput"'));
});

check('sw.js normalizes root paths, caches preview.png, uses resilient install, and falls back to cached shell', () => {
    assert(swSrc.includes("'/index.html'"));
    assert(swSrc.includes("'/style.css'"));
    assert(swSrc.includes("'/manifest.json'"));
    assert(swSrc.includes("'/assets/preview.png'"));
    assert(swSrc.includes('Promise.allSettled('));
    assert(swSrc.includes("caches.match('/index.html', { ignoreSearch: true })"));
});

check('Smart chat titles strip filler, break on word boundaries, clean URLs, and replace bare greetings', () => {
    const cmSrc = fs.readFileSync(new URL('../core/chat-manager.js', import.meta.url), 'utf8');
    assert(cmSrc.includes('export function formatSmartChatTitle('));
    assert(cmSrc.includes('export function isGenericChatTitle('));
    assert(cmSrc.includes('isGenericChatTitle(chat.name)'));
});

console.log('\n--- Bug #6: web_search Relevance, Truncation & Follow-up Tool Result Delivery ---');

import { tokenizeQuery, isRelevantResult, scoreResultRelevance, performWebSearch } from '../tools/tools-search.js';
import { filterActiveMessages, buildChatContext } from '../workers/worker-prompt-tiers.js';
const toolsSearchSrc = fs.readFileSync(new URL('../tools/tools-search.js', import.meta.url), 'utf8');
const toolsWorkerSrc = fs.readFileSync(new URL('../workers/tools-worker.js', import.meta.url), 'utf8');

check('tools-search.js drops dead SearXNG instances and supports multi-source CORS-safe search', () => {
    assert(!toolsSearchSrc.includes('searx.be'));
    assert(!toolsSearchSrc.includes('cursus.space'));
    assert(!toolsSearchSrc.includes('search.inetwork.fr'));
    assert(toolsSearchSrc.includes('api.duckduckgo.com'));
    assert(toolsSearchSrc.includes('en.wikipedia.org/w/api.php'));
    assert(toolsSearchSrc.includes('hn.algolia.com/api/v1/'));
    assert(toolsSearchSrc.includes('en.wikipedia.org/api/rest_v1/page/summary/'));
});

check('relevance filter rejects unrelated Wikipedia "History of Google" fallback', () => {
    const tokens = tokenizeQuery('rust async runtime benchmark 2026');
    const unrelated = {
        source: 'wikipedia',
        title: 'History of Google',
        url: 'https://en.wikipedia.org/wiki/History_of_Google',
        snippet: 'Google began in January 1996 as a research project by Larry Page and Sergey Brin.'
    };
    const relevant = {
        source: 'hackernews',
        title: 'Rust Async Runtime Benchmark 2026',
        url: 'https://example.com/rust-async-bench',
        snippet: 'Comparing Tokio, Smol, and Monoio async runtimes in 2026.'
    };
    assert.strictEqual(isRelevantResult(unrelated, tokens, 'rust async runtime benchmark 2026'), false);
    assert.strictEqual(isRelevantResult(relevant, tokens, 'rust async runtime benchmark 2026'), true);
    assert(scoreResultRelevance(relevant, tokens, 'rust async runtime benchmark 2026').score >
           scoreResultRelevance(unrelated, tokens, 'rust async runtime benchmark 2026').score);
});

check('filterActiveMessages never drops [Tool Result: ...] containing "Tools available"', () => {
    const msgs = [
        { role: 'system', content: 'Legacy Tools available: foo, bar' },
        { role: 'user', content: 'Search for dev tools' },
        { role: 'assistant', content: '```tool:run\n{"tool":"web_search","params":{"query":"dev tools"}}\n```' },
        { role: 'system', content: '[Tool Result: web_search]\n[{"title":"Dev Docs","fullContent":"Tools available in this SDK include lint and test."}]' }
    ];
    const filtered = filterActiveMessages(msgs);
    assert.strictEqual(filtered.length, 3);
    assert(filtered[2].content.startsWith('[Tool Result: web_search]'));
});

check('buildChatContext converts mid-conversation system tool results to user role for local models', () => {
    const ctx = buildChatContext('BASE PROMPT', [
        { role: 'system', content: '[Current date & time]\nSat Jan 2' },
        { role: 'user', content: 'Latest WebAssembly news?' },
        { role: 'assistant', content: '```tool:run\n{"tool":"web_search","params":{"query":"WebAssembly news"}}\n```' },
        { role: 'system', content: '[Tool Result: web_search]\n[{"title":"WebAssembly 3.0 Released"}]' }
    ]);
    assert.strictEqual(ctx[0].role, 'system');
    assert(ctx[0].content.includes('BASE PROMPT'));
    assert(ctx[0].content.includes('[Current date & time]'));
    assert.strictEqual(ctx[1].role, 'user');
    assert.strictEqual(ctx[2].role, 'assistant');
    assert.strictEqual(ctx[3].role, 'user', 'mid-conversation tool result must become user role');
    assert(ctx[3].content.includes('WebAssembly 3.0 Released'));
});

check('worker.js, tools-worker.js, and app.js wire maxChars, structured truncation, and targetId ordering', () => {
    assert(workerSrc.includes('filterActiveMessages(messages)'));
    assert(workerSrc.includes('buildChatContext(basePrompt, activeMessages)'));
    assert(toolsWorkerSrc.includes('performWebSearch(query, maxChars != null ? { maxChars } : {})'));
    assert(appSrc.includes('const WEB_SEARCH_TOOLS = new Set(['));
    assert(appSrc.includes('function _truncateToolResultValue('));
    assert(appSrc.includes('const isSearchTool = WEB_SEARCH_TOOLS.has(toolName);'));
    const idxSetActive = appSrc.indexOf('workerController.activeGenerations.set(originChatId, nextTargetId);');
    const idxBubble = appSrc.indexOf("updateLiveBubble('...', nextTargetId);", idxSetActive);
    assert(idxSetActive !== -1 && idxBubble !== -1 && idxSetActive < idxBubble, 'activeGenerations must update before updateLiveBubble');
    assert(swSrc.includes("const CACHE_NAME = 'JAMES-v5.61';"));
});

const origFetch = globalThis.fetch;
try {
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('api.duckduckgo.com')) {
            return { ok: true, json: async () => ({ AbstractText: '', RelatedTopics: [] }) };
        }
        if (u.includes('en.wikipedia.org/w/api.php')) {
            return {
                ok: true,
                json: async () => ({
                    query: {
                        search: [{
                            title: 'History of Google',
                            snippet: 'Google began in January 1996 as a research project.'
                        }]
                    }
                })
            };
        }
        if (u.includes('hn.algolia.com')) {
            return { ok: true, json: async () => ({ hits: [] }) };
        }
        if (u.includes('en.wikinews.org')) {
            return { ok: true, json: async () => ({ query: { search: [] } }) };
        }
        return { ok: false, status: 404, text: async () => '' };
    };
    const noMatchRes = await performWebSearch('zyxwvut nonexistent quantum compiler 2027');
    assert(Array.isArray(noMatchRes) && noMatchRes[0]?.error, 'should return honest error instead of unrelated History of Google');
    console.log('PASS: performWebSearch returns error instead of unrelated History of Google fallback');
    passed++;

    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('api.duckduckgo.com')) {
            return {
                ok: true,
                json: async () => ({
                    Heading: 'WebAssembly',
                    AbstractURL: 'https://webassembly.org/docs/faq/',
                    AbstractText: 'WebAssembly is a binary instruction format for a stack-based virtual machine.'
                })
            };
        }
        if (u.includes('r.jina.ai')) {
            return { ok: true, text: async () => 'WebAssembly details. '.repeat(400) };
        }
        return { ok: true, json: async () => ({ query: { search: [] }, hits: [] }) };
    };
    const trimmedRes = await performWebSearch('WebAssembly', { maxChars: 1500 });
    assert(Array.isArray(trimmedRes) && trimmedRes.length >= 1, 'expected ranked results');
    assert.strictEqual(trimmedRes[0].truncated, true, 'oversized fullContent must set truncated: true');
    assert(trimmedRes[0].shownChars > 0 && trimmedRes[0].fullContent.length === trimmedRes[0].shownChars);
    assert(JSON.stringify(trimmedRes, null, 2).length <= 1600, 'serialized result should respect maxChars budget');
    console.log('PASS: performWebSearch cleanly truncates fullContent with valid JSON and truncated metadata');
    passed++;
} catch (err) {
    console.error(`FAIL: performWebSearch async checks - ${err.message}`);
    failed++;
} finally {
    globalThis.fetch = origFetch;
}

import { formatMessageTimestamp, applyContextTimestamp } from '../workers/worker-prompt-tiers.js';
import { parseDuckDuckGoWebMarkdown, parseGoogleNewsRssMarkdown } from '../tools/tools-search.js';

check('parseDuckDuckGoWebMarkdown parses live results and skips anti-bot challenges', () => {
    const sample = [
        '2.   chromereleases.googleblog.com [![Image 1](https://external-content.duckduckgo.com/ip3/chromereleases.googleblog.com.ico)](https://duckduckgo.com/?q=test+site:chromereleases.googleblog.com "Search domain") Dec 1, 2026 The **Stable** channel has been updated to 158.0.8127.107 for Windows and Mac.',
        '3.   tecadmin.net [![Image 2](https://external-content.duckduckgo.com/ip3/tecadmin.net.ico)](https://duckduckgo.com/?q=test+site:tecadmin.net "Search domain") The latest Google **Chrome** version is Google **Chrome** 159 (Dec 2026).'
    ].join('\n');
    const parsed = parseDuckDuckGoWebMarkdown(sample);
    assert.strictEqual(parsed.length, 2);
    assert.strictEqual(parsed[0].source, 'web');
    assert.strictEqual(parsed[0].url, 'https://chromereleases.googleblog.com');
    assert(parsed[1].snippet.includes('Chrome 159'));

    const gated = 'Unfortunately, bots use DuckDuckGo too. Please complete the following challenge.';
    assert.strictEqual(parseDuckDuckGoWebMarkdown(gated).length, 0);
});

check('parseGoogleNewsRssMarkdown extracts article titles, URLs, publishers, and dates', () => {
    const rssMd = '### [Google Releases Chrome 159 Stable - gbookhub.io](https://news.google.com/rss/articles/abc123?oc=5)\n\n[Google Releases Chrome 159 Stable - gbookhub.io](https://news.google.com/rss/articles/abc123?oc=5)gbookhub.io\n\nWed, 09 Dec 2026 08:00:00 GMT\n';
    const parsed = parseGoogleNewsRssMarkdown(rssMd);
    assert.strictEqual(parsed.length, 1);
    assert.strictEqual(parsed[0].source, 'google_news');
    assert.strictEqual(parsed[0].title, 'Google Releases Chrome 159 Stable');
    assert(parsed[0].snippet.includes('gbookhub.io'));
    assert.strictEqual(parsed[0].publishedAt, 'Wed, 09 Dec 2026 08:00:00 GMT');
});

check('formatMessageTimestamp and applyContextTimestamp format cleanly, preserve immutability, and stamp tool results inline', () => {
    const sampleDate = new Date(2027, 0, 2, 5, 47, 0).getTime();
    assert.strictEqual(formatMessageTimestamp(sampleDate), '2027-01-02 05:47');
    assert.strictEqual(formatMessageTimestamp(null), '');
    assert.strictEqual(formatMessageTimestamp('not-a-date'), '');

    const origUser = { role: 'user', content: 'Hello JAMES', timestamp: sampleDate };
    const stampedUser = applyContextTimestamp(origUser);
    assert.strictEqual(stampedUser.content, '[2027-01-02 05:47]\nHello JAMES');
    assert.strictEqual(origUser.content, 'Hello JAMES', 'must not mutate original message');
    assert.strictEqual(applyContextTimestamp(stampedUser).content, '[2027-01-02 05:47]\nHello JAMES', 'must be idempotent');

    const legacy = { role: 'user', content: 'Old message' };
    assert.strictEqual(applyContextTimestamp(legacy), legacy, 'legacy messages without timestamp stay untouched');

    const toolRes = { role: 'system', content: '[Tool Result: web_search]\n[]', timestamp: sampleDate };
    const stampedTool = applyContextTimestamp(toolRes);
    assert(stampedTool.content.startsWith('[Tool Result: web_search] [2027-01-02 05:47]'));
    assert.strictEqual(applyContextTimestamp(stampedTool).content, stampedTool.content, 'tool result timestamp must be idempotent');

    const plainSys = { role: 'system', content: '[Current date & time]\nSat Jan 2', timestamp: sampleDate };
    assert.strictEqual(applyContextTimestamp(plainSys), plainSys, 'non-tool system messages stay untouched');

    assert(wcSrc.includes('let seenNonSystem = false;'), 'cloud query must preserve leading system prefix');
    assert(appSrc.includes('applyContextTimestamp(m)'));
    assert(appSrc.includes('timestamp: Date.now()'));
    assert(appSrc.includes('do not echo them in your replies'));
});

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
