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

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
