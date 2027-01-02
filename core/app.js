// Native relative-time formatter — replaces the esm.sh dayjs import (saves ~14 KB + 1 network request)
// Memoized because Intl constructors are very slow in V8 to instantiate on every call.
let _rtfInstance = null;
function _fromNow(timestamp) {
    if (!_rtfInstance) _rtfInstance = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    const diff = timestamp - Date.now();
    const abs = Math.abs(diff);
    if (abs < 60_000) return _rtfInstance.format(Math.round(diff / 1000), 'second');
    if (abs < 3_600_000) return _rtfInstance.format(Math.round(diff / 60_000), 'minute');
    if (abs < 86_400_000) return _rtfInstance.format(Math.round(diff / 3_600_000), 'hour');
    if (abs < 2_592_000_000) return _rtfInstance.format(Math.round(diff / 86_400_000), 'day');
    return _rtfInstance.format(Math.round(diff / 2_592_000_000), 'month');
}

import { globalState } from './global-state.js';
import { chatManager } from './chat-manager.js';
import { gameController } from '../games/game-controller.js';
import { attachmentManager } from './attachment-manager.js';
import { uiManager } from './ui-manager.js';
import { workerController, hasToolCalls } from './worker-controller.js';
import { applyContextTimestamp } from '../workers/worker-prompt-tiers.js';

import { smallTalk } from '../nlp/smalltalk.js';

import { CONFIG } from './config.js';
import { safeLocalStorage, dbSaveNote, dbDeleteNote, dbClearNotes, initConfigCache } from './chat-db.js';
import {
    playSendSound,
    playDoneSound,
    playReceiveSound,
    isSoundEnabled,
    setSoundEnabled,
    unlockAudio,
    stopSpeech
} from './audio-wakelock.js';
import { setupUsersBook, refreshUsersBook, loadBookFromAndroid, resolveNoteTarget } from './users-book.js';
import { getNextTargetId, pauseStreamsExcept, resumeStreamForTarget, cancelStream, flushStreamQueue, queueStreamText } from './stream-manager.js';
import {
    setupMessageRenderer,
    updateStatusLight,
    escapeHTML,
    appendUserMessage,
    updateLiveBubble,
    removeThinkingBubble,
    setThinkingBubblePhase,
    appendErrorToChat,
    renderChatLog as coreRender
} from './message-renderer.js';
import { setupModelPanel, updateModelInfo, refreshPresetCards, getSavedCustomPresets, getSavedCloudConfig } from './model-panel.js';
import { MODEL_PRESETS } from '../workers/worker-presets.js';
import { UserInputProcessor } from './input-processor.js';
import { systemDiagnostics } from './diagnostics.js';
import { errorBoundary } from './error-boundary.js';
import { systemProfiler } from './profiler.js';

// Initialize global profiling immediately
systemProfiler.start();

// ── Notification Engine ──
function sendNotification(title, body) {
    if (window.AndroidBridge && typeof window.AndroidBridge.postNotification === 'function') {
        try {
            window.AndroidBridge.postNotification(title, body);
            return;
        } catch (e) { }
    }
    if (document.visibilityState === 'visible') return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
            const notif = new Notification(title, { body, icon: 'assets/preview.png' });
            notif.onclick = () => {
                window.focus();
                notif.close();
            };
        } catch (e) { }
    }
}

// ==========================================
// MANAGER WIRING & CALLBACKS
// ==========================================

/**
 * True when any thread (current or background) or a canned animation owns a live reply.
 */
function hasAnyActiveGeneration() {
    if (_cannedGenActive) return true;
    for (const targetId of workerController.activeGenerations.values()) {
        if (targetId != null && !workerController.isTargetAborted(targetId)) {
            return true;
        }
    }
    return false;
}

/**
 * Synchronize input lock, Stop button, New Thread button, LED, and status text globally
 * so the UI never displays idle/READY or lets users start a second concurrent chat while any thread thinks.
 */
function syncGlobalGenerationUI({ statusOverride = null } = {}) {
    const currentTargetId = workerController.activeGenerations.get(chatManager.currentChatId);
    const isCurrentActive = (currentTargetId != null && !workerController.isTargetAborted(currentTargetId)) || _cannedGenActive;
    const anyActive = hasAnyActiveGeneration();

    const newChatBtn = document.getElementById('newChatBtn');
    if (newChatBtn) newChatBtn.disabled = anyActive;

    if (anyActive) {
        uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
        if (!isCurrentActive && uiManager.cmdInput) {
            uiManager.cmdInput.placeholder = "\u23F3 Generating response in another thread...";
        }
        uiManager._resolveElements();
        const currentStatus = uiManager.statusTextEl?.textContent || '';
        const isResponding = isCurrentActive && currentStatus === 'RESPONDING...';
        updateStatusLight(isResponding ? 'streaming' : 'thinking');
        if (statusOverride) {
            uiManager.updateStatusText(statusOverride);
        } else if (!isCurrentActive || !currentStatus || currentStatus === 'READY' || currentStatus === 'LOAD FAILED' || currentStatus.startsWith('REVERTED')) {
            uiManager.updateStatusText('THINKING...');
        }
        return;
    }

    if (globalState.isModelLoading && !workerController.isCloudActive()) {
        uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
        updateStatusLight('idle');
        uiManager.updateStatusText(statusOverride || 'LOADING MODEL…');
        return;
    }

    uiManager.setIdleState(true, (v) => globalState.isGeneratingUI = v);
    updateStatusLight('idle');
    uiManager.updateStatusText(statusOverride || 'READY');
}

function renderChatLog() {
    coreRender({
        chatHistory: chatManager.chatHistory,
        chatLogEl: document.getElementById('chatLog'),
        activeGenerations: workerController.activeGenerations,
        currentChatId: chatManager.currentChatId,
        onCopy: () => _showCopyToast(),
        onEdit: (idx, txt) => {
            uiManager.cmdInput.value = txt;
            chatManager.chatHistory = chatManager.chatHistory.slice(0, idx);
            chatManager.persistCurrentChat(() => gameController.getGameState());
            renderChatLog();
        }
    });

    // Restore thinking / streaming bubble for this thread ONLY if generation is truly active.
    // renderChatLog wipes the DOM (innerHTML = ''), so without this the bubble is lost on
    // thread switch and never comes back until a new worker event arrives.
    const targetId = workerController.activeGenerations.get(chatManager.currentChatId);
    const isThreadGenerating = targetId != null && !workerController.isTargetAborted(targetId);
    if (isThreadGenerating) {
        if (!globalState.isGeneratingUI) {
            uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
            updateStatusLight('streaming');
        }
        const newChatBtn = document.getElementById('newChatBtn');
        if (newChatBtn) newChatBtn.disabled = true;
        // Pause every other stream so background animations cannot inject ghost bubbles
        pauseStreamsExcept(targetId);
        resumeStreamForTarget(targetId);
    } else {
        // No active generation on this chat — delete any stale target, sweep thinking bubbles, and keep global lock if another thread thinks
        if (targetId != null) {
            workerController.activeGenerations.delete(chatManager.currentChatId);
        }
        if (globalState.isGeneratingUI && !_cannedGenActive) {
            if (hasAnyActiveGeneration()) {
                syncGlobalGenerationUI({ statusOverride: 'THINKING...' });
            } else if (globalState.isModelLoading) {
                uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
                uiManager.updateStatusText('LOADING MODEL…');
            } else {
                uiManager.setIdleState(true, (v) => globalState.isGeneratingUI = v);
                updateStatusLight('idle');
                uiManager.updateStatusText('READY');
            }
        }
        pauseStreamsExcept(null);
        removeThinkingBubble();
        if (hasAnyActiveGeneration()) {
            syncGlobalGenerationUI({ statusOverride: 'THINKING...' });
        } else {
            const newChatBtn = document.getElementById('newChatBtn');
            if (newChatBtn) newChatBtn.disabled = false;
        }
    }
}

window.gameController = gameController;
window.chatManager = chatManager;
window.workerController = workerController;
window.renderChatLog = renderChatLog;
window.globalState = globalState;
window.sendMessage = sendMessage;
window.handleStopGeneration = handleStopGeneration;
window.removeThinkingBubble = removeThinkingBubble;


// Export chat actions to the global scope for the inline Alpine store to call
window._alpineLoadChat = (id) => {
    chatManager.loadChatHistory(
        id,
        () => gameController.getGameState(),
        (state) => gameController.restoreGameState(state),
        safeLocalStorage
    );
    if (window.innerWidth <= 768) uiManager.closeSidebar();
};

window._alpineDeleteChat = (id) => {
    const activeTid = workerController.activeGenerations.get(id);
    if (activeTid != null) {
        workerController.markAborted(activeTid, id);
    }
    workerController.activeGenerations.delete(id);
    chatManager.deleteChat(
        id,
        safeLocalStorage,
        () => gameController.getGameState(),
        (state) => gameController.restoreGameState(state),
        () => uiManager.getWelcomeMessage(isMobileDevice(), isTVDevice())
    );
    // Cleanup local maps to prevent memory leak on deleted chats
    _bgChatMoveRetries.delete(id);
    _chatToolDepths.delete(id);
    syncGlobalGenerationUI();
};

// Chat Manager Callbacks
const syncAlpineChats = () => {
    try {
        if (window.Alpine && Alpine.store && Alpine.store('james')) {
            Alpine.store('james').chats = [...chatManager.allChats];
            Alpine.store('james').currentChatId = chatManager.currentChatId;
        }
    } catch (_) {}
};

chatManager.onChatListUpdated = syncAlpineChats;

chatManager.onChatChanged = (chatId) => {
    try {
        if (window.Alpine && Alpine.store && Alpine.store('james')) {
            Alpine.store('james').currentChatId = chatId;
        }
    } catch (_) {}
    renderChatLog();
};

document.addEventListener('alpine:init', syncAlpineChats);

chatManager.onNotesLoaded = (notes) => {
    _updateNotesUI(notes);
};

// Game Controller Callbacks
gameController.onGameStateChange = () => {
    chatManager.persistCurrentChat(() => gameController.getGameState());
};

window.closeActiveGame = function () {
    gameController.closeActiveGame((sysMsg) => {
        chatManager.chatHistory.push({ role: 'system', content: sysMsg });
    });
    chatManager.persistCurrentChat(() => gameController.getGameState());
};

// Worker Controller Callbacks

// ── Bug #1 guard: true while a canned typewriter animation owns isGeneratingUI.
// Prevents a late worker 'done'/'complete' from calling setIdleState(true) and
// stopping the animation mid-stream.
let _cannedGenActive = false;

async function simulateCannedResponse(text) {
    _cannedGenActive = true;
    const newChatBtn = document.getElementById('newChatBtn');
    if (newChatBtn) newChatBtn.disabled = true;
    uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
    updateStatusLight('streaming');
    uiManager.updateStatusText('RESPONDING...');

    const chatId = chatManager.currentChatId;
    const targetId = getNextTargetId(chatId);

    // Register generation so updateLiveBubble doesn't think this is an orphaned ghost stream
    if (window.workerController) {
        window.workerController.activeGenerations.set(chatId, targetId);
    }

    if (chatManager.currentChatId === chatId) {
        updateLiveBubble('...', targetId);
        playReceiveSound();
    }

    // Typewriter effect
    let accumulated = '';
    const commitStoppedCanned = () => {
        cancelStream(targetId);
        if (accumulated.trim().length > 0) {
            if (chatManager.currentChatId === chatId) {
                updateLiveBubble(accumulated, targetId, true);
                chatManager.chatHistory.push({ role: 'assistant', content: accumulated, timestamp: Date.now() });
                chatManager.persistCurrentChat(() => gameController.getGameState());
                renderChatLog();
            } else {
                const bgChat = chatManager.chatMap.get(chatId);
                if (bgChat) {
                    bgChat.messages.push({ role: 'assistant', content: accumulated, timestamp: Date.now() });
                    import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                }
            }
        } else {
            removeThinkingBubble(targetId);
        }
        if (window.workerController) {
            if (window.workerController.activeGenerations.get(chatId) === targetId) {
                window.workerController.activeGenerations.delete(chatId);
            }
        }
        _cannedGenActive = false;
        syncGlobalGenerationUI();
    };

    for (let i = 0; i < text.length; i++) {
        if (!globalState.isGeneratingUI || !_cannedGenActive || workerController.isTargetAborted(targetId)) {
            commitStoppedCanned();
            return;
        }
        accumulated += text[i];
        const isCurrentChat = chatManager.currentChatId === chatId;
        queueStreamText(targetId, accumulated, { updateDom: isCurrentChat });
        await new Promise(r => setTimeout(r, 15 + Math.random() * 20));
    }

    if (!globalState.isGeneratingUI || !_cannedGenActive || workerController.isTargetAborted(targetId)) {
        commitStoppedCanned();
        return;
    }

    flushStreamQueue(targetId);

    if (chatManager.currentChatId === chatId) {
        chatManager.chatHistory.push({ role: 'assistant', content: text, timestamp: Date.now() });
        chatManager.persistCurrentChat(() => gameController.getGameState());
    } else {
        const bgChat = chatManager.chatMap.get(chatId);
        if (bgChat) {
            bgChat.messages.push({ role: 'assistant', content: text, timestamp: Date.now() });
            import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
        }
    }

    if (window.workerController) {
        window.workerController.activeGenerations.delete(chatId);
    }
    _cannedGenActive = false;
    syncGlobalGenerationUI();
}

// ── Bug #3 guard: tracks consecutive invalid-move retries per background chat.
// Without this a bad AI move causes an unbounded postQuery loop on the worker.
const _bgChatMoveRetries = new Map(); // chatId → retry count
const _chatToolDepths = new Map();

workerController.onWorkerStatus = (status, message, e) => {
    const msgTargetId = e?.data?.targetId;
    const msgChatId = e?.data?.chatId;

    // Ignore stale progress/completion from an already-aborted targetId (except its final 'aborted' ack)
    if (msgTargetId != null && workerController.isTargetAborted(msgTargetId) && status !== 'aborted') {
        return;
    }

    if (status === 'done' || status === 'complete' || status === 'error' || status === 'aborted') {
        if (status === 'done' || (status === 'error' && !msgChatId)) {
            globalState.isModelLoading = false;
        }
        const activeTargetForChat = msgChatId != null ? workerController.activeGenerations.get(msgChatId) : null;
        const isSupersededTarget = msgTargetId != null && activeTargetForChat != null && activeTargetForChat !== msgTargetId;
        const isToolCall = (status === 'complete') && message && hasToolCalls(message);

        // Delete finished/failed non-tool chat BEFORE checking whether any other thread is still active
        if ((status === 'aborted' || status === 'complete' || status === 'error') && msgChatId && !isSupersededTarget && !isToolCall) {
            workerController.activeGenerations.delete(msgChatId);
        }

        // Never reset UI to idle/READY while a canned animation, tool call,
        // superseded target, or ANY other active thread is still thinking.
        if (!_cannedGenActive && !isToolCall && !isSupersededTarget) {
            const statusOverride = (status === 'error' && !msgChatId) ? 'LOAD FAILED' : null;
            syncGlobalGenerationUI({ statusOverride });
        }
        if (status === 'error') {
            const errChatId = msgChatId;
            if (errChatId && !isSupersededTarget) workerController.activeGenerations.delete(errChatId);
            const errText = message || 'An unknown worker error occurred.';
            if (errChatId === chatManager.currentChatId && !isSupersededTarget) {
                removeThinkingBubble(msgTargetId);
            }

            // Trim any dangling partial assistant/system messages from history
            // so a retry doesn't produce a "roles must alternate" error.
            // We keep trimming from the tail until we hit a 'user' message.
            if (errChatId === chatManager.currentChatId) {
                while (
                    chatManager.chatHistory.length > 0 &&
                    chatManager.chatHistory[chatManager.chatHistory.length - 1].role !== 'user'
                ) {
                    chatManager.chatHistory.pop();
                }
            } else if (errChatId) {
                const bgChat = chatManager.chatMap.get(errChatId);
                if (bgChat) {
                    while (
                        bgChat.messages.length > 0 &&
                        bgChat.messages[bgChat.messages.length - 1].role !== 'user'
                    ) {
                        bgChat.messages.pop();
                    }
                }
            }

            if (errChatId && errChatId !== chatManager.currentChatId) {
                const bgChat = chatManager.chatMap.get(errChatId);
                if (bgChat) {
                    bgChat.messages.push({ role: 'error', content: errText });
                    import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                }
            } else if (errChatId) {
                chatManager.chatHistory.push({ role: 'error', content: errText });
                const activeChat = chatManager.chatMap.get(errChatId);
                if (activeChat) {
                    import('./chat-db.js').then(db => db.dbSaveChat(activeChat));
                }
                appendErrorToChat(errText);
            } else {
                // Model initialization failure (no active chatId)
                uiManager.updateStatusText('LOAD FAILED');
                appendErrorToChat(`⚠️ Model failed to load: ${errText}. Please check your internet connection or choose another model in Settings.`);
            }
        }
    } else if (status === 'thinking' || status === 'streaming') {
        const activeTargetForChat = msgChatId != null ? workerController.activeGenerations.get(msgChatId) : null;
        if (activeTargetForChat == null || activeTargetForChat === msgTargetId) {
            const isVisibleChat = msgChatId === chatManager.currentChatId;
            if (!globalState.isGeneratingUI) {
                uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
                if (!isVisibleChat && uiManager.cmdInput) {
                    uiManager.cmdInput.placeholder = "\u23F3 Generating response in another thread...";
                }
            }
            const newChatBtn = document.getElementById('newChatBtn');
            if (newChatBtn) newChatBtn.disabled = true;
            updateStatusLight(isVisibleChat ? status : 'thinking');
            if (!isVisibleChat) {
                uiManager.updateStatusText('THINKING...');
            } else if (status === 'thinking') {
                uiManager.updateStatusText('THINKING...');
            } else if (status === 'streaming') {
                uiManager.updateStatusText('RESPONDING...');
            }
        }
    } else if (status === 'downloading' || status === 'warm-start') {
        globalState.isModelLoading = true;
        if (!globalState.isGeneratingUI && !_cannedGenActive) {
            uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
        }
    }
};

workerController.onModelInfo = (data) => {
    globalState.gpuInfo = data.gpuInfo;
    globalState.presets = data.presets;
    globalState.deviceRamGB = data.ramGB ?? 4;
    globalState.wasmCaps = data.wasmCaps ?? null;
    updateModelInfo({
        gpuInfo: globalState.gpuInfo,
        presets: globalState.presets,
        ramGB: globalState.deviceRamGB,
        activePresetId: globalState.activePresetId,
        selectedPresetId: globalState.selectedPresetId,
        wasmCaps: globalState.wasmCaps
    });
};

workerController.onWarmStart = (preset) => {
    if (workerController.isCloudActive()) return;
    if (preset) {
        globalState.activePresetId = preset.id;
        globalState.selectedPresetId = preset.id;
        updateModelInfo({ activePresetId: preset.id, selectedPresetId: preset.id });
        refreshPresetCards();
        uiManager.updateActiveModelLabel(preset.label);
    }
    uiManager.updateStatusMeta(`Resuming: ${preset.label}…`);
    uiManager.updateStatusText(`RESUMING ${preset.label.toUpperCase()}…`);
};

workerController.onClearLastPreset = () => {
    safeLocalStorage.removeItem('james-last-preset-id');
};

workerController.onModelFallback = (data) => {
    const failedLabel = data.failedPreset?.label || data.failedPresetId || 'Selected model';
    const fallbackLabel = data.fallbackPreset?.label || data.fallbackPresetId || 'previous model';
    console.warn(`[app] Model fallback triggered: failed to load ${failedLabel}, reverting to ${fallbackLabel}`, data.error);
    uiManager.updateStatusMeta(`Failed to load ${failedLabel}. Reverted to ${fallbackLabel}.`);
    uiManager.updateStatusText(`REVERTED TO ${fallbackLabel.toUpperCase()}`);
    if (data.fallbackPresetId) {
        globalState.activePresetId = data.fallbackPresetId;
        globalState.selectedPresetId = data.fallbackPresetId;
        globalState.lastSuccessfulPreset = data.fallbackPreset || globalState.presets?.find(p => p.id === data.fallbackPresetId) || null;
        safeLocalStorage.setItem('james-last-preset-id', data.fallbackPresetId);
        updateModelInfo({ activePresetId: data.fallbackPresetId, selectedPresetId: data.fallbackPresetId });
        refreshPresetCards();
        uiManager.updateActiveModelLabel(data.fallbackPreset?.label || data.fallbackPresetId);
    }
};

workerController.onDownloadProgress = (loaded, total, file) => {
    if (workerController.isCloudActive()) return;
    const percent = total ? (loaded / total * 100) : 0;
    uiManager.updateProgress(percent);
    const mbLoaded = (loaded / 1024 / 1024).toFixed(1);
    const mbTotal = (total / 1024 / 1024).toFixed(1);
    uiManager.updateStatusMeta(`Downloading: ${file || 'weights'} (${mbLoaded}/${mbTotal} MB)`);
    uiManager.updateStatusText(`DOWNLOADING (${Math.round(percent)}%)...`);
};

workerController.onWorkerDone = (data) => {
    if (workerController.isCloudActive()) {
        if (window._chatsLoadedForRecovery) initRecovery();
        return;
    }
    if (data && data.backend) {
        const backend = data.backend === 'webgpu' ? 'WebGPU' : 'WASM (CPU)';
        const deviceTag = data.isTV ? ' · TV Mode' : data.isMobile ? ' · Lightweight Mode' : '';
        const fallbackTag = data.isFallback ? ' (Reverted to last successful model)' : '';
        uiManager.updateStatusMeta(`JAMES is online (${backend}${deviceTag})${fallbackTag}`);
        uiManager.updateProgress(100);
        if (!hasAnyActiveGeneration()) {
            uiManager.updateStatusText('READY');
        } else {
            syncGlobalGenerationUI();
        }
        playDoneSound();
        sendNotification("JAMES AI", "Model loaded and ready to chat.");

        const runningPreset = (data.presetId && globalState.presets.find(p => p.id === data.presetId))
            || (data.preset && globalState.presets.find(p => p.id === data.preset.id))
            || globalState.presets.find(p => p.backend === data.backend && p.dtype === data.dtype && p.model === data.model)
            || data.preset;
        if (runningPreset) {
            globalState.activePresetId = runningPreset.id;
            globalState.selectedPresetId = runningPreset.id;
            globalState.lastSuccessfulPreset = runningPreset;
            safeLocalStorage.setItem('james-last-preset-id', runningPreset.id);
            updateModelInfo({ activePresetId: globalState.activePresetId, selectedPresetId: globalState.selectedPresetId });
            refreshPresetCards();
            uiManager.updateActiveModelLabel(runningPreset.label);
        }
    }

    if (window._chatsLoadedForRecovery) {
        initRecovery();
    }

    // ── Automated Share Modal for Returning Users (2nd Model Load) ──
    const loadCount = Number(safeLocalStorage.getItem('james-model-loads') || '0') + 1;
    safeLocalStorage.setItem('james-model-loads', loadCount);
    if (loadCount === 2 && safeLocalStorage.getItem('james-share-dismissed') !== 'true') {
        setTimeout(() => {
            const overlay = document.getElementById('sharePanelOverlay');
            const panel = document.getElementById('sharePanel');
            if (overlay) overlay.classList.add('visible');
            if (panel) panel.classList.add('open');
        }, 5000);
    }
};

workerController.onStreaming = (chatId, targetId, message) => {
    if (workerController.isTargetAborted(targetId)) return;
    // Always keep stream state so returning to a background thread can restore the bubble.
    // Only drive the typewriter / DOM when this is the visible chat.
    const isActive = chatId === chatManager.currentChatId;
    queueStreamText(targetId, message, { updateDom: isActive });
};

workerController.onThinking = (chatId, targetId) => {
    if (workerController.isTargetAborted(targetId)) return;
    // Remember that this generation is in the thinking phase for this thread.
    // Only paint the bubble if the user is currently viewing that thread.
    if (chatId === chatManager.currentChatId) {
        updateLiveBubble("...", targetId);
    }
};

workerController.onComplete = (chatId, targetId, message) => {
    flushStreamQueue(targetId);
    if (chatId === chatManager.currentChatId) {
        playReceiveSound();
        sendNotification("JAMES AI", "Response completed.");
        if (!message || message.trim() === '') {
            removeThinkingBubble(targetId);
        } else {
            updateLiveBubble(message, targetId, true);
            chatManager.chatHistory.push({ role: 'assistant', content: message, timestamp: Date.now() });

            if (gameController.activeGame) {
                import('../games/game-logic.js').then(({ extractAIMove }) => {
                    const aiMove = extractAIMove(message, gameController.activeGame);
                    if (aiMove) {
                        gameController.handleMakeMove(
                            { move: aiMove },
                            (msg) => {
                                chatManager.chatHistory.push({ role: 'system', content: msg });
                                renderChatLog();
                            },
                            (v) => uiManager.setIdleState(v, (x) => globalState.isGeneratingUI = x),
                            null
                        );
                        chatManager.persistCurrentChat(() => gameController.getGameState());
                    }
                });
            }
            chatManager.persistCurrentChat(() => gameController.getGameState());
        }
    } else if (message) {
        const bgChat = chatManager.chatMap.get(chatId);
        if (bgChat) {
            bgChat.messages.push({ role: 'assistant', content: message, timestamp: Date.now() });

            if (bgChat.gameState) {
                import('../games/game-logic.js').then(({ extractAIMove, ChessGame, CheckersGame }) => {
                    const tempGame = bgChat.gameState.type === 'checkers' ? new CheckersGame() : new ChessGame();
                    if (bgChat.gameState.fen) tempGame.loadFen(bgChat.gameState.fen);
                    tempGame.aiColor = bgChat.gameState.aiColor || 'b';

                    const aiMove = extractAIMove(message, tempGame);
                    if (aiMove) {
                        const moveInfo = tempGame.move(aiMove);
                        if (moveInfo) {
                            _bgChatMoveRetries.delete(chatId);
                            let notation = moveInfo.notation || moveInfo.san;
                            if (bgChat.gameState.history && tempGame.setHistory) tempGame.setHistory(bgChat.gameState.history);
                            if (!tempGame.moveHistory) tempGame.moveHistory = [];
                            if (notation) tempGame.moveHistory.push(notation);
                            bgChat.gameState = {
                                type: tempGame.type,
                                fen: tempGame.getFen(),
                                history: tempGame.getHistory ? tempGame.getHistory() : null,
                                aiColor: tempGame.aiColor
                            };
                        } else {
                            const _retries = (_bgChatMoveRetries.get(chatId) || 0) + 1;
                            if (_retries > 3) {
                                _bgChatMoveRetries.delete(chatId);
                                bgChat.messages.push({ role: 'system', content: '[System]: AI could not produce a valid move after several attempts. Please resume the game manually.' });
                            } else {
                                _bgChatMoveRetries.set(chatId, _retries);
                                bgChat.messages.push({ role: 'system', content: `[System]: Failed to make move ${aiMove}. Invalid move. Try again.` });
                                const nextTargetId = Date.now().toString(36);
                                _chatToolDepths.set(chatId, 0);
                                workerController.postQuery(getMessagesWindow(bgChat.messages), nextTargetId, chatId);
                            }
                        }
                    }
                    import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                });
            } else {
                import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
            }
        }
    }
};

workerController.onToolCalls = (message, targetId, chatId) => {
    if (workerController.isTargetAborted(targetId)) return;
    flushStreamQueue(targetId);
    if (chatId === chatManager.currentChatId) {
        // Switch the spinner to amber "tool" phase instead of destroying it.
        // This keeps a visible indicator alive while the tool RPC is in flight
        // (web search, Python, etc. can take several seconds).
        setThinkingBubblePhase(targetId, 'tool');
    }
    handleToolCalls(message, targetId, chatId);
};

workerController.onAborted = (chatId, targetId, message) => {
    cancelStream(targetId);
    const activeTarget = workerController.activeGenerations.get(chatId);
    const isSuperseded = activeTarget != null && activeTarget !== targetId;

    if (chatId === chatManager.currentChatId) {
        if (!message || message.trim() === '') {
            if (!isSuperseded) {
                removeThinkingBubble(targetId);
            }
        } else {
            if (!isSuperseded) {
                updateLiveBubble(message, targetId, true); // force=true: bypass throttle so the final aborted content always renders
            }
            chatManager.chatHistory.push({ role: 'assistant', content: message, timestamp: Date.now() });

            if (!isSuperseded && window.gameController && window.gameController.activeGame) {
                import('../games/game-logic.js').then(({ extractAIMove }) => {
                    const aiMove = extractAIMove(message, window.gameController.activeGame);
                    if (aiMove) {
                        window.gameController.handleMakeMove(
                            { move: aiMove },
                            (msg) => {
                                chatManager.chatHistory.push({ role: 'system', content: msg });
                                renderChatLog();
                            },
                            (v) => uiManager.setIdleState(v, (x) => globalState.isGeneratingUI = x),
                            null
                        );
                        chatManager.persistCurrentChat(() => window.gameController.getGameState());
                    }
                });
            }

            chatManager.persistCurrentChat(() => gameController.getGameState());
            if (!isSuperseded) {
                renderChatLog();
            }
        }
    } else if (chatId !== chatManager.currentChatId && message && message.trim() !== '') {
        const bgChat = chatManager.chatMap.get(chatId);
        if (bgChat) {
            bgChat.messages.push({ role: 'assistant', content: message, timestamp: Date.now() });

            if (bgChat.gameState) {
                import('../games/game-logic.js').then(({ extractAIMove, ChessGame, CheckersGame }) => {
                    const tempGame = bgChat.gameState.type === 'checkers' ? new CheckersGame() : new ChessGame();
                    if (bgChat.gameState.fen) tempGame.loadFen(bgChat.gameState.fen);
                    tempGame.aiColor = bgChat.gameState.aiColor || 'b';

                    const aiMove = extractAIMove(message, tempGame);
                    if (aiMove) {
                        const moveInfo = tempGame.move(aiMove);
                        if (moveInfo) {
                            // Successful move — reset the retry counter for this chat.
                            _bgChatMoveRetries.delete(chatId);
                            let notation = moveInfo.notation || moveInfo.san;
                            if (bgChat.gameState.history && tempGame.setHistory) tempGame.setHistory(bgChat.gameState.history);
                            if (!tempGame.moveHistory) tempGame.moveHistory = [];
                            if (notation) tempGame.moveHistory.push(notation);
                            bgChat.gameState = {
                                type: tempGame.type,
                                fen: tempGame.getFen(),
                                history: tempGame.getHistory ? tempGame.getHistory() : null,
                                aiColor: tempGame.aiColor
                            };
                        } else {
                            // Invalid move — cap retries at 3 to prevent an unbounded query storm.
                            const _retries = (_bgChatMoveRetries.get(chatId) || 0) + 1;
                            if (_retries > 3) {
                                _bgChatMoveRetries.delete(chatId);
                                bgChat.messages.push({ role: 'system', content: '[System]: AI could not produce a valid move after several attempts. Please resume the game manually.' });
                            } else {
                                _bgChatMoveRetries.set(chatId, _retries);
                                bgChat.messages.push({ role: 'system', content: `[System]: Failed to make move ${aiMove}. Invalid move. Try again.` });
                                const nextTargetId = Date.now().toString(36);
                                _chatToolDepths.set(chatId, 0);
                                workerController.postQuery(getMessagesWindow(bgChat.messages), nextTargetId, chatId);
                            }
                        }
                    }
                    import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                });
            } else {
                import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
            }
        }
    }
};

// Attachment Manager Callbacks
attachmentManager.onPreviewsUpdated = () => {
    const previewContainer = document.getElementById('attachmentPreview');
    if (!previewContainer) return;

    previewContainer.innerHTML = '';
    attachmentManager.attachedFiles.forEach((file, index) => {
        const chip = document.createElement('div');
        chip.className = 'attachment-chip';

        const span = document.createElement('span');
        span.textContent = `📄 ${file.name}`;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.innerHTML = '&times;';
        btn.onclick = () => attachmentManager.removeAttachment(index);

        chip.appendChild(span);
        chip.appendChild(btn);
        previewContainer.appendChild(chip);
    });
};
window.attachmentManager = attachmentManager;

// ==========================================
// CORE SEND LOGIC
// ==========================================

// ── Token-budget helpers ─────────────────────────────────────────────────────
// Rough estimator: ~3.5 chars per token (English + code mix). Used on the
// main thread to trim history BEFORE the worker counts real tokens, which
// prevents context-window OOMs on long multi-tool conversations.
const _CHARS_PER_TOKEN = 3.5;
function _estTokens(text) { return Math.ceil((text || '').length / _CHARS_PER_TOKEN); }

// Map a preset's param count to the tier key used in CONFIG.tiers.
function _presetTierKey(params) {
    if (!params || params < 0.5) return 'lite';
    if (params < 3.0)            return 'compact';
    if (params < 4.0)            return '3b';
    return '4b';
}

function _isGameActive(messages = []) {
    if (typeof gameController !== 'undefined' && gameController?.activeGame) return true;
    if (!Array.isArray(messages) || messages.length === 0) return false;
    for (let i = messages.length - 1; i >= 0; i--) {
        const c = String(messages[i]?.content || '');
        if (/\[Game Closed\]/i.test(c)) return false;
        if (
            /\[Game State\]/i.test(c) ||
            /\[Active Game State\]/i.test(c) ||
            /\[System\]:.*started/i.test(c) ||
            /\[Tool Result:\s*(start_game|make_move)\]/i.test(c) ||
            /"tool":\s*"(start_game|make_move)"/i.test(c)
        ) {
            return true;
        }
    }
    let lastUser = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'user') {
            lastUser = String(messages[i].content || '').split('[Attached Files Content]')[0];
            break;
        }
    }
    return /\b(chess|checkers|draughts|play a game|let'?s play)\b/i.test(lastUser);
}

const WEB_SEARCH_TOOLS = new Set([
    'web_search', 'websearch', 'duckduckgo', 'duckduckgo_search',
    'ddg', 'ddg_search', 'search_web', 'google', 'google_search',
    'bing', 'bing_search'
]);

function _truncateToolResultValue(toolResult, maxChars) {
    let formattedResult = typeof toolResult === 'object' ? JSON.stringify(toolResult, null, 2) : String(toolResult);
    if (formattedResult.length <= maxChars) return formattedResult;

    if (toolResult && typeof toolResult === 'object' && !Array.isArray(toolResult) && typeof toolResult.content === 'string') {
        const overhead = formattedResult.length - toolResult.content.length;
        const contentCap = Math.max(200, maxChars - overhead - 80);
        return JSON.stringify({
            ...toolResult,
            truncated: true,
            shownChars: contentCap,
            content: toolResult.content.slice(0, contentCap)
        }, null, 2);
    }

    if (Array.isArray(toolResult)) {
        const cloned = toolResult.map(item => (item && typeof item === 'object' ? { ...item } : item));
        const enrichedIdx = cloned.findIndex(item => item && typeof item === 'object' && typeof item.fullContent === 'string');
        if (enrichedIdx !== -1) {
            const origFull = cloned[enrichedIdx].fullContent;
            const withoutFull = cloned.map((it, idx) => idx === enrichedIdx ? { ...it, fullContent: '', truncated: true, shownChars: 0, fullContentLength: origFull.length } : it);
            const baseLen = JSON.stringify(withoutFull, null, 2).length;
            const contentCap = maxChars - baseLen - 20;
            if (contentCap >= 200) {
                cloned[enrichedIdx] = {
                    ...cloned[enrichedIdx],
                    truncated: true,
                    fullContentLength: origFull.length,
                    shownChars: contentCap,
                    fullContent: origFull.slice(0, contentCap)
                };
                const trimmed = JSON.stringify(cloned, null, 2);
                if (trimmed.length <= maxChars) return trimmed;
            } else {
                cloned[enrichedIdx] = {
                    ...cloned[enrichedIdx],
                    truncated: true,
                    fullContentLength: origFull.length,
                    shownChars: 0,
                    fullContent: ''
                };
            }
        }
        while (cloned.length > 1 && JSON.stringify(cloned, null, 2).length > maxChars) {
            cloned.pop();
        }
        const finalArr = JSON.stringify(cloned, null, 2);
        if (finalArr.length <= maxChars) return finalArr;
    }

    return formattedResult.slice(0, maxChars) + '\n…[result truncated for context length]';
}

function _getToolResultCharCap({ isCloud, isLite, isConstrained, params, toolName }) {
    if (isCloud) return 32000;
    if (toolName === 'list_notes') return isConstrained ? 6000 : 16000;
    if (isLite) return 2500;
    if (isConstrained) return 4000;
    return params >= 3.0 ? 12000 : 8000;
}

function getMessagesWindow(messages) {
    // Single pass: partition background vs regular simultaneously.
    const background = [], regular = [];
    for (const m of messages) (m.isBackground ? background : regular).push(m);

    // ── Tier-aware maxHistory ────────────────────────────────────────────────
    // Use the active preset to pick the right history cap instead of the global
    // CONFIG.ui.maxHistory (which is a worst-case ceiling, not a per-model cap).
    // During chess or other active games, switch to the mobile/compact tier to conserve context.
    const _activePreset = globalState.presets?.find(p => p.id === globalState.activePresetId)
        || getSavedCustomPresets().find(p => p.id === globalState.activePresetId)
        || null;
    const _isGame       = _isGameActive(messages);
    const _params       = typeof _activePreset?.params === 'number' ? _activePreset.params : 1;
    const _isLite       = String(_activePreset?.id || '').startsWith('lite-') || _params < 0.5;
    const _isConstrained = isMobileDevice() || isTVDevice() || !!globalState.gpuInfo?.isIntegrated;
    const _isCloud      = workerController.isCloudActive();
    const _tierKey      = _isCloud
        ? 'cloud'
        : (_isLite
            ? 'lite'
            : ((_isGame || _isConstrained || _params < 3.0) ? 'compact' : _presetTierKey(_params)));
    const _tierCfg      = CONFIG.tiers[_tierKey] || CONFIG.tiers['compact'];
    const _maxHistory   = _tierCfg.maxHistory;

    // Slice to the tier-appropriate window and trim leading non-user messages.
    let windowed = regular.length > _maxHistory
        ? regular.slice(-_maxHistory)
        : regular;
    let start = 0;
    while (start < windowed.length && windowed[start].role !== 'user') start++;
    if (start > 0) windowed = windowed.slice(start);

    // Re-truncate any tool results that may pre-date the per-call cap using the same tier caps.
    const _MAX_TOOL_HIST_CHARS = _getToolResultCharCap({
        isCloud: _isCloud,
        isLite: _isLite,
        isConstrained: _isConstrained,
        params: _params,
        toolName: ''
    });
    windowed = windowed.map(m => {
        if (m.role === 'system' && typeof m.content === 'string' &&
            m.content.startsWith('[Tool Result:')) {
            const isNotesRes = m.content.startsWith('[Tool Result: list_notes]');
            const cap = isNotesRes
                ? _getToolResultCharCap({ isCloud: _isCloud, isLite: _isLite, isConstrained: _isConstrained, params: _params, toolName: 'list_notes' })
                : _MAX_TOOL_HIST_CHARS;
            if (m.content.length > cap) {
                const nlIdx = m.content.indexOf('\n');
                if (nlIdx !== -1) {
                    const header = m.content.slice(0, nlIdx);
                    const body = m.content.slice(nlIdx + 1).trim();
                    if (body.startsWith('{') || body.startsWith('[')) {
                        try {
                            const parsed = JSON.parse(body);
                            return { ...m, content: `${header}\n${_truncateToolResultValue(parsed, Math.max(400, cap - header.length - 1))}` };
                        } catch { }
                    }
                }
                return { ...m, content: m.content.slice(0, cap) + '\n\u2026[truncated]' };
            }
        }
        return m;
    });

    // Drop old system messages (tool results) that appear before the most
    // recent user turn — they add tokens but rarely help the model.
    let lastUserIdx = -1;
    for (let i = windowed.length - 1; i >= 0; i--) {
        if (windowed[i].role === 'user') { lastUserIdx = i; break; }
    }
    if (lastUserIdx > 0) {
        windowed = windowed.filter((m, i) => !(i < lastUserIdx && m.role === 'system'));
    }

    // ── Timestamp injection (non-lite tiers, model context only) ─────────────
    // Attach compact [YYYY-MM-DD HH:mm] headers to cloned user/assistant messages
    // BEFORE merging consecutive same-role entries, without mutating chatHistory.
    const stampedWindow = _tierKey === 'lite'
        ? windowed
        : windowed.map(m => applyContextTimestamp(m));

    // ── Role-alternation sanitiser ───────────────────────────────────────────
    // Some small models (1B/1.5B) strictly require user/assistant alternation.
    // Merge consecutive same-role messages so the runtime never rejects them.
    let sanitized = [];
    for (const msg of stampedWindow) {
        const last = sanitized[sanitized.length - 1];
        if (last && last.role === msg.role) {
            last.content += '\n\n' + msg.content;
        } else {
            sanitized.push({ ...msg });
        }
    }

    // ── Build prefix (notes + datetime) ─────────────────────────────────────
    // Build this BEFORE the token-budget trim so we can account for its cost.
    // On 'lite' tier (<0.5B models on phone/CPU), omit verbose notes & locale date
    // blocks so prefill stays ultra-fast (~50-token LITE_PROMPT) unless a game is active.
    let prefixParts = [];
    if (_tierKey !== 'lite') {
        const now = new Date();
        const dateTimeStr = now.toLocaleString(undefined, {
            weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
            hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
        });
        prefixParts.push(`[Current date & time]\n${dateTimeStr}\n(History messages may begin with [YYYY-MM-DD HH:mm] timestamps for context — do not echo them in your replies.)`);
        if (chatManager.userNotes && chatManager.userNotes.length > 0) {
            const notesText = chatManager.userNotes.map((n, i) => `[${i + 1}] ${n.text}`).join('\n');
            prefixParts.unshift(`[System Memory — User's Book (encrypted IndexedDB): Use write_note to add, edit_note(index, note) to update, and delete_note(index) to remove entries.]\n${notesText}`);
        }
    }

    // ── Active game state in background context ─────────────────────────────
    let activeGameStateStr = '';
    const activeGame = (typeof gameController !== 'undefined' && gameController?.activeGame)
        ? gameController.activeGame
        : null;

    if (activeGame) {
        const gameType = activeGame.type || 'chess';
        const boardLabel = gameType === 'chess' ? 'FEN' : 'Checkers Board';
        const turnColor = activeGame.getTurn() === 'w' ? 'White' : 'Black';
        const aiColor = activeGame.aiColor === 'w' ? 'White' : 'Black';
        const userColor = activeGame.aiColor === 'w' ? 'Black' : 'White';
        const history = activeGame.getHistory ? activeGame.getHistory() : (activeGame.moveHistory || []);
        const historyStr = history && history.length > 0 ? `\nMove History: ${history.join(' ')}` : '';
        const formatRule = gameType === 'chess'
            ? 'Format moves using Standard Algebraic Notation (SAN, e.g. "e5", "Nf3", "O-O", "Bxc6"). Do NOT use coordinate notation like "c6 to c5".'
            : 'Format moves using Standard Checkers Notation (1-32, e.g. "11-15", or "11x18x25").';
        const isAiTurn = activeGame.getTurn() === activeGame.aiColor;
        const turnInstruction = isAiTurn
            ? `It is currently YOUR TURN (${aiColor}). You MUST use the make_move tool immediately to make your move. Do NOT ask the user for their move.`
            : `It is currently the user's turn (${userColor}). Wait for the user to make their move.`;

        activeGameStateStr = `[Active Game State]\nGame: ${gameType}\nCurrent ${boardLabel}: ${activeGame.getFen()}${historyStr}\nAI Color: ${aiColor} | User Color: ${userColor}\nCurrent Turn: ${turnColor}\n${turnInstruction}\n${formatRule}`;
        prefixParts.push(activeGameStateStr);
    } else if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
            const c = String(messages[i]?.content || '');
            if (/\[Game Closed\]/i.test(c)) break;
            const match = c.match(/\[(?:Active )?Game State\]([\s\S]*?)(?:\n\n|$)/i);
            if (match) {
                activeGameStateStr = `[Active Game State]${match[1].trim()}`;
                prefixParts.push(activeGameStateStr);
                break;
            }
        }
    }
    const prefixContent = prefixParts.join('\n\n');

    // ── Token-budget trim ────────────────────────────────────────────────────
    // Compute how many tokens are left for history after reserving space for:
    //   • the worker's system prompt (tier-specific size)
    //   • the prefix block we just built
    //   • the generation budget (max new tokens)
    //   • 128-token overhead for chat-template tags (BOS, role markers, etc.)
    const _prefixTokens  = _estTokens(prefixContent);
    const _historyBudget = _tierCfg.contextLimit
                         - _tierCfg.genTokens
                         - _tierCfg.sysPromptEst
                         - _prefixTokens
                         - 128; // template overhead

    if (sanitized.length > 0) {
        if (_historyBudget > 0) {
            // Walk newest → oldest, keeping messages that fit within the budget.
            // Always keep at least the last message AND, if the tail is a [Tool Result: ...],
            // keep the immediately preceding user question (+ assistant tool call) so the
            // model never receives a tool result without the question it answers.
            let _used = 0;
            const _kept = [];
            for (let i = sanitized.length - 1; i >= 0; i--) {
                const _t = _estTokens(sanitized[i].content);
                if (_used + _t > _historyBudget && _kept.length > 0) break;
                _kept.unshift(sanitized[i]);
                _used += _t;
            }
            const _tailIsToolResult = _kept.length > 0 && _kept[_kept.length - 1].role === 'system'
                && String(_kept[_kept.length - 1].content || '').startsWith('[Tool Result:');
            if (_tailIsToolResult && !_kept.some(m => m.role === 'user')) {
                for (let j = sanitized.length - _kept.length - 1; j >= 0; j--) {
                    if (sanitized[j].role === 'user') {
                        _kept.unshift(sanitized[j]);
                        break;
                    }
                }
            }
            sanitized = _kept;
        } else {
            sanitized = sanitized.slice(-1);
        }
    }

    // Combine all prefix context (notes + datetime) into ONE system block
    // so the worker's own system prompt + these become exactly 2 system msgs max.
    const prefix = prefixContent ? [{ role: 'system', content: prefixContent, isBackground: true }] : [];
    return [...prefix, ...sanitized, ...background];
}

function sendMessage(preExecutedMove = null) {
    const text = uiManager.cmdInput.value.trim();
    if ((!text && attachmentManager.attachedFiles.length === 0 && !preExecutedMove)
        || globalState.isGeneratingUI
        || hasAnyActiveGeneration()
        || (globalState.isModelLoading && !workerController.isCloudActive())) return;

    const processedText = UserInputProcessor.process(text);
    let fullPrompt = processedText;

    if (attachmentManager.attachedFiles.length > 0) {
        let fileContext = "\n\n[Attached Files Content]:\n";
        attachmentManager.attachedFiles.forEach(file => {
            fileContext += `\n--- START FILE: ${file.name} ---\n${file.content}\n--- END FILE: ${file.name} ---\n`;
        });
        fullPrompt = (processedText ? processedText + "\n" : "Please analyze the attached file(s):") + fileContext;
    }

    let userMovePlayed = null;
    if (gameController.activeGame) {
        if (preExecutedMove) {
            userMovePlayed = preExecutedMove;
        } else {
            userMovePlayed = gameController.parseUserMove(text);
        }

        if (userMovePlayed) {
            gameController.handleGameMove(
                userMovePlayed,
                null,
                (v) => uiManager.setIdleState(v, (x) => globalState.isGeneratingUI = x),
                null,
                !!preExecutedMove // indicates UI already handled notation update
            );
        }

        const turnColor = gameController.activeGame.getTurn() === 'w' ? 'White' : 'Black';
        const aiColor = gameController.activeGame.aiColor === 'w' ? 'White' : 'Black';
        const gameTypeLabel = gameController.activeGame.type === 'chess' ? 'FEN' : 'Checkers Board';
        const formatReminder = gameController.activeGame.type === 'chess'
            ? 'IMPORTANT: You must format your move using Standard Algebraic Notation (SAN) for chess (e.g. "e5", "Nf3", "O-O", "Bxc6"). Do NOT use "from to" coordinate format like "c6 to c5".'
            : 'IMPORTANT: You must format your move using Standard Checkers Notation (1-32) (e.g. "11-15", or "11x18x25" for multi-jumps). Do NOT use coordinates.';

        let moveHistoryStr = '';
        if (gameController.activeGame.getHistory) {
            const history = gameController.activeGame.getHistory();
            if (history && history.length > 0) {
                moveHistoryStr = ` Move history: ${history.join(' ')}.`;
            }
        }

        if (userMovePlayed) {
            fullPrompt += `\n\n[Game State] Current ${gameTypeLabel}: ${gameController.activeGame.getFen()}.${moveHistoryStr} You are playing ${aiColor}. The user just played ${userMovePlayed.notation}. It is NOW YOUR TURN. You MUST use the make_move tool immediately to play your move. ${formatReminder} Do NOT ask the user for their move—they just played it!`;
        } else {
            fullPrompt += `\n\n[Game State] Current ${gameTypeLabel}: ${gameController.activeGame.getFen()}.${moveHistoryStr} You are playing ${aiColor}. It is currently ${turnColor}'s turn. If the user's message is just normal chat, reply normally without using any game tools. If you are making a move, remember: ${formatReminder}`;
        }
    }

    const displayMessage = (text || processedText) + (attachmentManager.attachedFiles.length > 0 ? ` [Attached: ${attachmentManager.attachedFiles.map(f => f.name).join(', ')}]` : '');

    chatManager.chatHistory.push({ role: 'user', content: fullPrompt, displayContent: displayMessage, timestamp: Date.now() });
    appendUserMessage(displayMessage, chatManager.chatHistory.length - 1);

    uiManager.cmdInput.value = '';
    if (isMobileDevice() || isTVDevice()) {
        uiManager.dismissKeyboard();
    }
    stopSpeech();
    const filesToSend = [...attachmentManager.attachedFiles];
    attachmentManager.clearAttachments();
    chatManager.persistCurrentChat(() => gameController.getGameState());

    unlockAudio();
    playSendSound();
    uiManager.sendBtn.classList.add('sending');
    uiManager.sendBtn.addEventListener('animationend', () => uiManager.sendBtn.classList.remove('sending'), { once: true });

    chatManager.updateChatName(chatManager.currentChatId, text || filesToSend.map(f => f.name).join(', ') || 'File upload');

    if (filesToSend.length === 0) {
        const canned = smallTalk.match(processedText);
        if (canned) {
            simulateCannedResponse(canned); // Need to patch simulateCannedResponse to use global state
            return;
        }
    }

    uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
    const newChatBtn = document.getElementById('newChatBtn');
    if (newChatBtn) newChatBtn.disabled = true;
    updateStatusLight('thinking');
    uiManager.updateStatusText('THINKING...');

    _chatToolDepths.set(chatManager.currentChatId, 0);
    // Request notification permission if not yet decided, useful for long local generations
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission();
    }

    const messagesForModel = getMessagesWindow(chatManager.chatHistory);
    const targetId = getNextTargetId();
    removeThinkingBubble();
    workerController.activeGenerations.set(chatManager.currentChatId, targetId);
    updateLiveBubble('...', targetId);
    // Scroll to bottom after adding user message + thinking bubble
    const _chatLog = document.getElementById('chatLog');
    if (_chatLog) _chatLog.scrollTop = _chatLog.scrollHeight;
    workerController.postQuery(messagesForModel, targetId, chatManager.currentChatId);
}

function handleStopGeneration() {
    stopSpeech();
    const chatId = chatManager.currentChatId;
    const currentTargetId = workerController.activeGenerations.get(chatId);
    if (currentTargetId != null || hasAnyActiveGeneration() || globalState.isGeneratingUI) {
        if (currentTargetId != null) {
            cancelStream(currentTargetId);
            workerController.abortGeneration(currentTargetId, chatId);
            removeThinkingBubble(currentTargetId);
        } else {
            for (const [cid, tid] of Array.from(workerController.activeGenerations.entries())) {
                cancelStream(tid);
                workerController.abortGeneration(tid, cid);
                const bgChat = chatManager.chatMap.get(cid);
                const bgLast = bgChat?.messages?.[bgChat.messages.length - 1];
                if (bgLast && bgLast.role === 'user') {
                    bgLast.abortedByUser = true;
                    import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                }
            }
            removeThinkingBubble();
        }

        _cannedGenActive = false;
        globalState.cannedGenId++;

        // Mark trailing unanswered user message as intentionally stopped so page refresh
        // doesn't falsely pop up the crash-recovery modal, and show its Regenerate button.
        const lastMsg = chatManager.chatHistory[chatManager.chatHistory.length - 1];
        if (currentTargetId != null && lastMsg && lastMsg.role === 'user') {
            lastMsg.abortedByUser = true;
            chatManager.persistCurrentChat(() => gameController.getGameState());
        }

        syncGlobalGenerationUI();

        if (currentTargetId != null && lastMsg && lastMsg.role === 'user') {
            renderChatLog();
        }
    }
}

window.simulateCannedResponse = simulateCannedResponse;

// ── Bug #2 guard: strictly serialize tool executions per chat to prevent concurrent
// executions from pushing duplicate history messages if the worker double-fires 'complete'.
const _toolExecutionQueue = new Map();

async function handleToolCalls(message, targetId, originChatId) {
    let _depth = _chatToolDepths.get(originChatId) || 0;
    _chatToolDepths.set(originChatId, _depth + 1);

    const previous = _toolExecutionQueue.get(originChatId) || Promise.resolve();
    const current = previous.catch(() => { }).then(async () => {
        if (workerController.isTargetAborted(targetId)) return;
        const isActiveChat = originChatId === chatManager.currentChatId;
        const abortSignal = workerController.getAbortSignal(targetId);
        let targetHistory = chatManager.chatHistory;
        let bgChat = null;

        if (!isActiveChat) {
            bgChat = chatManager.chatMap.get(originChatId);
            if (!bgChat) {
                workerController.activeGenerations.delete(originChatId);
                syncGlobalGenerationUI();
                return;
            }
            targetHistory = bgChat.messages;
        }

        if (_depth > CONFIG.ui.maxToolDepth) {
            workerController.activeGenerations.delete(originChatId);
            if (isActiveChat) {
                removeThinkingBubble(targetId);
                appendErrorToChat("Maximum tool depth exceeded.");
            } else {
                targetHistory.push({ role: 'system', content: '[Error: Maximum tool depth exceeded]' });
                import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
            }
            syncGlobalGenerationUI();
            return;
        }

        const calls = [];

        // Helper to extract balanced JSON objects containing "tool"
        function extractJsonObjects(str) {
            const results = [];
            let depth = 0, start = -1, inString = false, escape = false;
            for (let i = 0; i < str.length; i++) {
                const c = str[i];
                if (inString) {
                    if (escape) escape = false;
                    else if (c === '\\') escape = true;
                    else if (c === '"') inString = false;
                    continue;
                }
                if (c === '"') {
                    inString = true;
                } else if (c === '{') {
                    if (depth === 0) start = i;
                    depth++;
                } else if (c === '}') {
                    if (depth > 0) {
                        depth--;
                        if (depth === 0 && start !== -1) {
                            const candidate = str.slice(start, i + 1);
                            if (candidate.includes('"tool"') || candidate.includes("'tool'") || candidate.includes('tool:')) {
                                results.push(candidate);
                            }
                            start = -1;
                        }
                    }
                }
            }
            return results;
        }

        // 1. Fenced ```tool:run ... ``` blocks
        const fencedRegex = /```\s*tool:run\s*\n?([\s\S]*?)```/g;
        let match;
        while ((match = fencedRegex.exec(message)) !== null) {
            const body = match[1].trim();
            if (body) {
                const subJson = extractJsonObjects(body);
                if (subJson.length > 0) {
                    calls.push(...subJson);
                } else {
                    calls.push(body);
                }
            }
        }

        // 2. Unfenced bare tool:run blocks
        if (calls.length === 0) {
            const bareRunRegex = /(?:^|\n)\s*tool:run\s*\n?([\s\S]*?)(?=(?:\n\s*(?:```\s*)?tool:run\b)|$)/g;
            while ((match = bareRunRegex.exec(message)) !== null) {
                const body = match[1].trim().replace(/^```|```$/g, '').trim();
                if (body) {
                    const subJson = extractJsonObjects(body);
                    if (subJson.length > 0) {
                        calls.push(...subJson);
                    } else {
                        calls.push(body);
                    }
                }
            }
        }

        // 3. Code blocks containing "tool":
        if (calls.length === 0) {
            const codeRegex = /```(?:json)?\n?([\s\S]*?)```/g;
            while ((match = codeRegex.exec(message)) !== null) {
                if (match[1].includes('"tool"')) {
                    const body = match[1].trim();
                    const subJson = extractJsonObjects(body);
                    if (subJson.length > 0) {
                        calls.push(...subJson);
                    } else {
                        calls.push(body);
                    }
                }
            }
        }

        // 4. Bare / embedded JSON objects containing "tool" anywhere in the message
        if (calls.length === 0) {
            const jsonObjs = extractJsonObjects(message);
            for (const jm of jsonObjs) {
                calls.push(jm.trim());
            }
        }

        if (calls.length === 0) {
            targetHistory.push({ role: 'assistant', content: message, timestamp: Date.now() });
            workerController.activeGenerations.delete(originChatId);
            if (isActiveChat) {
                chatManager.persistCurrentChat(() => gameController.getGameState());
                renderChatLog();
            } else {
                import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
            }
            syncGlobalGenerationUI();
            return;
        }

        // Push the assistant's message with tool calls to history
        targetHistory.push({ role: 'assistant', content: message, timestamp: Date.now() });
        if (isActiveChat) {
            chatManager.persistCurrentChat(() => gameController.getGameState());
        } else {
            await import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
        }

        for (const callBlock of calls) {
            if (workerController.isTargetAborted(targetId)) return;
            // ── Multi-format tool call parser ─────────────────────────────────────
            // Supports JSON, XML, and plain "key: value" formats (auto-detected).
            let toolName, params;

            const trimmed = callBlock.trim();

            // ── JSON format: {"tool":"name","params":{...}} or {"name":"...","params":{...}} ──
            if (trimmed.startsWith('{')) {
                const parseWithRepair = (raw) => {
                    try {
                        return JSON.parse(raw);
                    } catch {
                        // Escape raw control chars in strings & normalize single-quoted keys/values
                        let out = '';
                        let inDouble = false, inSingle = false, esc = false;
                        for (let i = 0; i < raw.length; i++) {
                            const c = raw[i];
                            if (inDouble) {
                                if (esc) { out += c; esc = false; }
                                else if (c === '\\') { out += c; esc = true; }
                                else if (c === '"') { out += c; inDouble = false; }
                                else if (c === '\n') out += '\\n';
                                else if (c === '\r') out += '\\r';
                                else if (c === '\t') out += '\\t';
                                else out += c;
                            } else if (inSingle) {
                                if (esc) { out += (c === "'") ? "'" : ('\\' + c); esc = false; }
                                else if (c === '\\') { esc = true; }
                                else if (c === "'") { out += '"'; inSingle = false; }
                                else if (c === '"') { out += '\\"'; }
                                else if (c === '\n') out += '\\n';
                                else if (c === '\r') out += '\\r';
                                else if (c === '\t') out += '\\t';
                                else out += c;
                            } else {
                                if (c === '"') { out += '"'; inDouble = true; }
                                else if (c === "'") { out += '"'; inSingle = true; }
                                else out += c;
                            }
                        }
                        try {
                            return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'));
                        } catch {
                            const withQuotedKeys = out
                                .replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:/g, '$1"$2":')
                                .replace(/,\s*([}\]])/g, '$1');
                            return JSON.parse(withQuotedKeys);
                        }
                    }
                };
                try {
                    const parsed = parseWithRepair(trimmed);
                    toolName = parsed.tool ?? parsed.name ?? parsed.tool_name ?? '';
                    params = parsed.params ?? parsed.parameters ?? parsed.args ?? {};
                } catch {
                    const tm = trimmed.match(/["']?tool(?:_name)?["']?\s*:\s*["']([^"']+)["']/i);
                    toolName = tm ? tm[1] : '';
                    params = {};
                    if (toolName === 'eval_python' || toolName === 'python') {
                        const cm = trimmed.match(/["']?(?:code|script|expression|python)["']?\s*:\s*"([\s\S]*)"\s*\}?\s*\}?\s*$/);
                        if (cm) params = { code: cm[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') };
                    }
                }
            }
            // ── XML format: <tool>name</tool><params><key>val</key>...</params> ──
            else if (trimmed.startsWith('<')) {
                try {
                    const parser = new DOMParser();
                    // Wrap in a root element so DOMParser handles it cleanly
                    const doc = parser.parseFromString(`<root>${trimmed}</root>`, 'text/xml');
                    const toolEl = doc.querySelector('tool') ?? doc.querySelector('name') ?? doc.querySelector('tool_name');
                    toolName = toolEl?.textContent?.trim() ?? '';
                    params = {};
                    const paramsEl = doc.querySelector('params') ?? doc.querySelector('parameters') ?? doc.querySelector('args');
                    if (paramsEl) {
                        for (const child of paramsEl.children) {
                            params[child.tagName] = child.textContent.trim();
                        }
                    }
                } catch {
                    toolName = '';
                    params = {};
                }
            }
            // ── Plain "key: value" format (original / fallback) ──────────────────
            else {
                const lines = trimmed.split('\n').map(l => l.trim()).filter(l => l);
                toolName = lines[0];
                params = {};
                for (let i = 1; i < lines.length; i++) {
                    const parts = lines[i].split(':');
                    if (parts.length >= 2) {
                        const k = parts[0].trim();
                        const v = parts.slice(1).join(':').trim();
                        params[k] = v;
                    }
                }
            }

            if (!toolName) {
                const failMsg = `Error parsing tool call. Invalid syntax: ${trimmed.slice(0, 100)}`;
                targetHistory.push({ role: 'system', content: `[Tool Result: error]\n${failMsg}` });
                if (isActiveChat) appendErrorToChat(failMsg);
                continue;
            }

            if (isActiveChat) uiManager.updateStatusText(`RUNNING ${toolName.toUpperCase()}...`);
            let toolResult = null;

            try {
                if (toolName === 'start_game') {
                    if (isActiveChat) {
                        gameController.handleStartGame(
                            params,
                            (msg) => targetHistory.push({ role: 'system', content: msg }),
                            () => { }
                        );
                        toolResult = `Game started: ${params.game || 'chess'}. Wait for user's move.`;
                    } else {
                        toolResult = `Error: Cannot start game in background chat.`;
                    }
                } else if (toolName === 'make_move') {
                    if (isActiveChat) {
                        const moveResult = gameController.handleMakeMove(
                            params,
                            (msg) => {
                                if (!msg.includes('Failed to make move')) {
                                    targetHistory.push({ role: 'system', content: msg });
                                }
                            },
                            (v) => uiManager.setIdleState(v, (x) => globalState.isGeneratingUI = x),
                            () => { }
                        );
                        if (moveResult && moveResult.success === false) {
                            toolResult = moveResult.error;
                        } else {
                            toolResult = `Move ${params.move} played. Wait for user's next move.`;
                        }
                    } else {
                        if (bgChat.gameState) {
                            const { ChessGame, CheckersGame } = await import('../games/game-logic.js');
                            let tempGame = bgChat.gameState.type === 'checkers' ? new CheckersGame() : new ChessGame();
                            if (bgChat.gameState.fen) tempGame.loadFen(bgChat.gameState.fen);
                            if (bgChat.gameState.history && tempGame.setHistory) tempGame.setHistory(bgChat.gameState.history);
                            tempGame.aiColor = bgChat.gameState.aiColor || 'b';

                            const moveInfo = tempGame.move(params.move);
                            if (moveInfo) {
                                let notation = moveInfo.notation || moveInfo.san;
                                if (!tempGame.moveHistory) tempGame.moveHistory = [];
                                if (notation) tempGame.moveHistory.push(notation);

                                bgChat.gameState = {
                                    type: tempGame.type,
                                    fen: tempGame.getFen(),
                                    history: tempGame.getHistory ? tempGame.getHistory() : null,
                                    aiColor: tempGame.aiColor
                                };
                                toolResult = `Move ${params.move} played. Wait for user's next move.`;
                            } else {
                                toolResult = `[System]: Failed to make move ${params.move}. Invalid move.`;
                            }
                        } else {
                            toolResult = `[System]: Failed to make move. No active game.`;
                        }
                    }
                } else if (toolName === 'write_note') {
                    const db = await import('./chat-db.js');
                    const note = String(params?.note ?? params?.text ?? '').trim();
                    if (!note) throw new Error("No note provided");
                    const id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `note-${Date.now()}`;
                    await db.dbSaveNote({ id, text: note, timestamp: Date.now() });
                    const updatedNotes = await db.dbLoadNotes();
                    chatManager.userNotes = updatedNotes; // keep in-memory list in sync for next getMessagesWindow()
                    if (chatManager.onNotesLoaded) chatManager.onNotesLoaded(updatedNotes);
                    toolResult = `Note saved to User's Book as entry #${updatedNotes.length}.`;
                } else if (toolName === 'edit_note') {
                    const db = await import('./chat-db.js');
                    const newText = String(params?.note ?? params?.text ?? params?.new_note ?? '').trim();
                    if (!newText) throw new Error("No updated note text provided");
                    const currentNotes = await db.dbLoadNotes();
                    const target = resolveNoteTarget(currentNotes, params);
                    if (!target) throw new Error("Note not found. Use list_notes() to see valid entry numbers.");
                    await db.dbSaveNote({ id: target.id, text: newText, timestamp: Date.now() });
                    const updatedNotes = await db.dbLoadNotes();
                    chatManager.userNotes = updatedNotes;
                    if (chatManager.onNotesLoaded) chatManager.onNotesLoaded(updatedNotes);
                    toolResult = `Updated User's Book entry: "${target.text}" -> "${newText}".`;
                } else if (toolName === 'delete_note') {
                    const db = await import('./chat-db.js');
                    const currentNotes = await db.dbLoadNotes();
                    const target = resolveNoteTarget(currentNotes, params);
                    if (!target) throw new Error("Note not found. Use list_notes() to see valid entry numbers.");
                    await db.dbDeleteNote(target.id);
                    const updatedNotes = await db.dbLoadNotes();
                    chatManager.userNotes = updatedNotes;
                    if (chatManager.onNotesLoaded) chatManager.onNotesLoaded(updatedNotes);
                    toolResult = `Deleted User's Book entry: "${target.text}".`;
                } else if (toolName === 'list_notes') {
                    const db = await import('./chat-db.js');
                    const currentNotes = await db.dbLoadNotes();
                    chatManager.userNotes = currentNotes;
                    toolResult = currentNotes.length === 0
                        ? "User's Book is empty."
                        : currentNotes.map((n, i) => `[${i + 1}] ${n.text}`).join('\n');
                } else if (toolName === 'eval_python' || toolName === 'python') {
                    const pyWorker = workerController.ensurePythonWorker();
                    if (!pyWorker) {
                        throw new Error('Python environment is not available on this platform.');
                    }
                    const pyCode = typeof params === 'string'
                        ? params
                        : (params?.code || params?.script || params?.expression || params?.python || '');
                    if (!pyCode.trim()) {
                        throw new Error('No Python code provided to execute.');
                    }
                    let interruptBuffer = null;
                    if (typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated) {
                        interruptBuffer = new SharedArrayBuffer(4);
                        const interruptView = new Int32Array(interruptBuffer);
                        abortSignal?.addEventListener('abort', () => {
                            Atomics.store(interruptView, 0, 2);
                        }, { once: true });
                    }
                    if (workerController._pyodideState === 'error') {
                        throw new Error('Python environment failed to initialize. Reload the page to retry.');
                    }
                    const pyTimeout = workerController._pyodideState === 'ready' ? 60000 : 120000;
                    const pyResp = await workerController.callWorkerRPC(
                        pyWorker,
                        { type: 'run', code: pyCode, interruptBuffer },
                        pyTimeout,
                        abortSignal
                    );
                    // Combine stdout + expression result so the AI sees everything
                    const parts = [];
                    if (pyResp.stdout && pyResp.stdout.trim()) parts.push(pyResp.stdout.trim());
                    if (pyResp.result && pyResp.result.trim() && pyResp.result.trim() !== 'None') parts.push(`=> ${pyResp.result.trim()}`);
                    toolResult = parts.length > 0 ? parts.join('\n') : '(no output)';
                    if (pyResp.figures && pyResp.figures.length > 0) {
                        // Embed figures as data URIs so the AI knows they were generated
                        toolResult += `\n[${pyResp.figures.length} Matplotlib figure(s) generated and displayed]`;
                        // Render figures inline in the chat log
                        const chatLog = document.getElementById('chatLog');
                        if (chatLog && isActiveChat) {
                            const figWrap = document.createElement('div');
                            figWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;padding:8px;background:rgba(0,0,0,0.2);border-radius:6px;margin:4px 0;';
                            pyResp.figures.forEach((b64, i) => {
                                const img = document.createElement('img');
                                img.src = `data:image/png;base64,${b64}`;
                                img.alt = `Figure ${i + 1}`;
                                img.style.cssText = 'max-width:100%;border-radius:4px;border:1px solid rgba(255,255,255,0.08);';
                                figWrap.appendChild(img);
                            });
                            const gameBoardWrap = chatLog.querySelector('.game-board-wrap');
                            if (gameBoardWrap) chatLog.insertBefore(figWrap, gameBoardWrap);
                            else chatLog.appendChild(figWrap);
                            chatLog.scrollTop = chatLog.scrollHeight;
                        }
                    }
                } else if (toolName === 'pip_install') {
                    // Install one or more packages into the live Pyodide session via micropip
                    const pyWorker = workerController.ensurePythonWorker();
                    if (!pyWorker) {
                        throw new Error('Python environment is not available on this platform.');
                    }
                    if (workerController._pyodideState === 'error') {
                        throw new Error('Python environment failed to initialize. Reload the page to retry.');
                    }
                    let pkgs = [];
                    if (Array.isArray(params)) {
                        pkgs = params.map(s => String(s).trim()).filter(Boolean);
                    } else if (typeof params === 'string') {
                        pkgs = params.split(',').map(s => s.trim()).filter(Boolean);
                    } else if (params) {
                        if (params.packages) {
                            pkgs = Array.isArray(params.packages) ? params.packages : String(params.packages).split(',').map(s => s.trim()).filter(Boolean);
                        } else if (params.package) {
                            pkgs = [String(params.package).trim()];
                        }
                    }
                    if (pkgs.length === 0) throw new Error('pip_install requires a packages parameter');
                    await workerController.callWorkerRPC(pyWorker, { type: 'install', packages: pkgs }, 120000, abortSignal);
                    toolResult = `Installed: ${pkgs.join(', ')}. You can now import them.`;
                } else if (toolName === 'python_reset') {
                    // Wipe all user-defined variables / imports from the Pyodide namespace
                    const pyWorker = workerController.ensurePythonWorker();
                    if (!pyWorker) {
                        throw new Error('Python environment is not available on this platform.');
                    }
                    if (workerController._pyodideState === 'error') {
                        throw new Error('Python environment failed to initialize. Reload the page to retry.');
                    }
                    await workerController.callWorkerRPC(pyWorker, { type: 'reset' }, 15000, abortSignal);
                    toolResult = 'Python environment reset. All variables and imports cleared.';
                } else if (toolName === 'location') {
                    const toolsBridge = await import('../tools/tools-bridge.js');
                    const loc = await toolsBridge.getLocation();
                    toolResult = { latitude: loc.latitude, longitude: loc.longitude, accuracy: `${Math.round(loc.accuracy)}m` };
                } else if (toolName === 'clipboard') {
                    const toolsBridge = await import('../tools/tools-bridge.js');
                    const content = await toolsBridge.readClipboard();
                    toolResult = { content, length: content.length };
                } else if (toolName === 'timer') {
                    const toolsBridge = await import('../tools/tools-bridge.js');
                    const parsedSec = parseInt(params.seconds ?? 0, 10);
                    const s = Math.min(86400, Math.max(1, Number.isFinite(parsedSec) ? parsedSec : 60));
                    toolsBridge.showTimer(s, params.label, { DOM: { log: document.getElementById('chatLog') } });
                    toolResult = { seconds: s, label: params.label ?? 'Timer', note: 'Timer started.' };
                } else {
                    // Route all other tools to toolsWorker with the active tier's exact maxChars
                    // so fetch_page and web_search truncate cleanly inside JSON with an accurate truncated flag.
                    const isFetchTool = toolName === 'fetch_page' || toolName === 'fetch' || toolName === 'read_page' || toolName === 'web_fetch';
                    const isSearchTool = WEB_SEARCH_TOOLS.has(toolName);
                    let rpcParams = params;
                    if (isFetchTool || isSearchTool) {
                        const _toolPreset = globalState.presets?.find(p => p.id === globalState.activePresetId)
                            || getSavedCustomPresets().find(p => p.id === globalState.activePresetId)
                            || null;
                        const _toolParams = typeof _toolPreset?.params === 'number' ? _toolPreset.params : 1.0;
                        const _toolCap = _getToolResultCharCap({
                            isCloud: workerController.isCloudActive(),
                            isLite: String(_toolPreset?.id || '').startsWith('lite-') || _toolParams < 0.5,
                            isConstrained: isMobileDevice() || isTVDevice() || !!globalState.gpuInfo?.isIntegrated,
                            params: _toolParams,
                            toolName
                        });
                        // Leave headroom for JSON metadata wrapper keys
                        const contentBudget = Math.max(1000, _toolCap - 250);
                        rpcParams = typeof params === 'string'
                            ? (isFetchTool ? { url: params, maxChars: contentBudget } : { query: params, maxChars: contentBudget })
                            : { ...(params || {}), maxChars: contentBudget };
                    }
                    const rpcTimeoutMs = (isSearchTool || isFetchTool) ? 45000 : 30000;
                    const rpcResp = await workerController.callWorkerRPC(workerController.toolsWorker, { tool: toolName, params: rpcParams }, rpcTimeoutMs, abortSignal);
                    toolResult = rpcResp.result ?? rpcResp;
                }
            } catch (e) {
                if (e?.name === 'AbortError' || workerController.isTargetAborted(targetId)) {
                    return;
                }
                toolResult = `Error executing tool: ${e.message}`;
                if (isActiveChat) appendErrorToChat(toolResult);
            }

            if (workerController.isTargetAborted(targetId)) return;

            if (toolResult !== undefined && toolResult !== null) {
                // Tier-aware tool result cap (reads preset.params, matching getMessagesWindow).
                const _activePresetCall = globalState.presets?.find(p => p.id === globalState.activePresetId)
                    || getSavedCustomPresets().find(p => p.id === globalState.activePresetId)
                    || null;
                const _activeParams = typeof _activePresetCall?.params === 'number' ? _activePresetCall.params : 1.0;
                const _isCloudCall = workerController.isCloudActive();
                const _isLiteCall = String(_activePresetCall?.id || '').startsWith('lite-') || _activeParams < 0.5;
                const _isConstrainedCall = isMobileDevice() || isTVDevice() || !!globalState.gpuInfo?.isIntegrated;
                const MAX_TOOL_RESULT_CHARS = _getToolResultCharCap({
                    isCloud: _isCloudCall,
                    isLite: _isLiteCall,
                    isConstrained: _isConstrainedCall,
                    params: _activeParams,
                    toolName
                });
                const formattedResult = _truncateToolResultValue(toolResult, MAX_TOOL_RESULT_CHARS);
                targetHistory.push({ role: 'system', content: `[Tool Result: ${toolName}]\n${formattedResult}`, timestamp: Date.now() });
                if (isActiveChat) {
                    const keepActiveGen = workerController.activeGenerations.get(originChatId) === targetId;
                    chatManager.persistCurrentChat(() => gameController.getGameState());
                    renderChatLog();
                    if (keepActiveGen && !workerController.isTargetAborted(targetId)) {
                        workerController.activeGenerations.set(originChatId, targetId);
                    }
                } else {
                    await import('./chat-db.js').then(db => db.dbSaveChat(bgChat));
                }
            }
        }

        if (workerController.isTargetAborted(targetId)) return;

        // Always allocate a fresh targetId for the post-tool reply because
        // flushStreamQueue(targetId) permanently marks the pre-tool targetId finished.
        const nextTargetId = getNextTargetId();
        workerController.activeGenerations.set(originChatId, nextTargetId);
        if (isActiveChat) {
            uiManager.updateStatusText('THINKING...');
            removeThinkingBubble(targetId);
            updateLiveBubble('...', nextTargetId);
            workerController.postQuery(getMessagesWindow(targetHistory), nextTargetId, originChatId);
        } else {
            workerController.postQuery(getMessagesWindow(targetHistory), nextTargetId, originChatId);
        }
    });

    _toolExecutionQueue.set(originChatId, current);
    // Clean up once this chat's chain settles so the Map doesn't leak
    current.finally(() => {
        if (_toolExecutionQueue.get(originChatId) === current) {
            _toolExecutionQueue.delete(originChatId);
        }
    });
    return current;
}

// ==========================================
// REGENERATE & RECOVERY LOGIC
// ==========================================
let _recoveryCheckedOnce = false;

function regenerateLastTurn() {
    if ((globalState.isModelLoading && !workerController.isCloudActive()) || hasAnyActiveGeneration()) return;
    if (globalState.isGeneratingUI) {
        handleStopGeneration();
    }
    if (!chatManager.chatHistory || chatManager.chatHistory.length === 0) return;

    // Find the last user message in history
    let lastUserIdx = -1;
    for (let i = chatManager.chatHistory.length - 1; i >= 0; i--) {
        if (chatManager.chatHistory[i]?.role === 'user') {
            lastUserIdx = i;
            break;
        }
    }
    if (lastUserIdx === -1) return;

    // Trim all assistant / tool-result / error messages produced after that user turn
    chatManager.chatHistory = chatManager.chatHistory.slice(0, lastUserIdx + 1);
    const lastUserMsg = chatManager.chatHistory[lastUserIdx];
    delete lastUserMsg.abortedByUser;
    chatManager.persistCurrentChat(() => gameController.getGameState());
    renderChatLog();

    // Check smallTalk match for plain non-attachment messages outside games
    const rawUserText = String(lastUserMsg.displayContent || lastUserMsg.content || '');
    const hasAttachments = String(lastUserMsg.content || '').includes('[Attached Files Content]:');
    if (!hasAttachments && !gameController.activeGame) {
        const processed = UserInputProcessor.process(rawUserText.trim());
        const canned = smallTalk.match(processed);
        if (canned) {
            simulateCannedResponse(canned);
            return;
        }
    }

    uiManager.setIdleState(false, (v) => globalState.isGeneratingUI = v);
    const newChatBtn = document.getElementById('newChatBtn');
    if (newChatBtn) newChatBtn.disabled = true;
    updateStatusLight('thinking');
    uiManager.updateStatusText('THINKING...');

    _chatToolDepths.set(chatManager.currentChatId, 0);
    const targetId = getNextTargetId();
    removeThinkingBubble();
    workerController.activeGenerations.set(chatManager.currentChatId, targetId);
    updateLiveBubble('...', targetId);
    const _chatLog = document.getElementById('chatLog');
    if (_chatLog) _chatLog.scrollTop = _chatLog.scrollHeight;
    workerController.postQuery(getMessagesWindow(chatManager.chatHistory), targetId, chatManager.currentChatId);
}

window.regenerateLastTurn = regenerateLastTurn;

function initRecovery() {
    if (_recoveryCheckedOnce) return;
    if (globalState.isGeneratingUI || workerController.activeGenerations.has(chatManager.currentChatId)) return;
    if (!chatManager.chatHistory || chatManager.chatHistory.length === 0) return;
    _recoveryCheckedOnce = true;

    const lastMsg = chatManager.chatHistory[chatManager.chatHistory.length - 1];
    if (lastMsg.role !== 'user' || lastMsg.abortedByUser) return;

    const overlay = document.getElementById('recoveryOverlay');
    const modal = document.getElementById('recoveryModal');
    if (!overlay || !modal) return;

    overlay.classList.add('visible');
    modal.classList.add('open');

    const lastInput = lastMsg.displayContent || lastMsg.content || '(previous message)';
    const promptTextEl = modal.querySelector('#recoveryPromptText');
    if (promptTextEl) {
        promptTextEl.textContent = `"${lastInput.substring(0, 80)}${lastInput.length > 80 ? '…' : ''}"`;
    } else {
        const modalBody = modal.querySelector('.recovery-body');
        if (modalBody) {
            modalBody.innerHTML = `
            It looks like the page was refreshed while JAMES was generating a response to:<br><br>
            <strong id="recoveryPromptText" style="color: var(--primary-blue);"></strong><br><br>
            Would you like to try regenerating the last message?
        `;
            modal.querySelector('#recoveryPromptText').textContent = `"${lastInput.substring(0, 80)}${lastInput.length > 80 ? '…' : ''}"`;
        }
    }

    const closePopup = () => {
        overlay.classList.remove('visible');
        modal.classList.remove('open');
    };

    const noBtn = document.getElementById('recoveryNoBtn');
    const closeBtn = document.getElementById('recoveryClose');
    const yesBtn = document.getElementById('recoveryYesBtn');
    if (noBtn) noBtn.onclick = closePopup;
    if (closeBtn) closeBtn.onclick = closePopup;
    if (yesBtn) {
        yesBtn.onclick = () => {
            closePopup();
            regenerateLastTurn();
        };
    }
}

window.initRecovery = initRecovery;
window.uiManager = uiManager;

// ==========================================
// INITIALIZATION
// ==========================================

// ── Mobile viewport height fix ──────────────────────────────────────────────
// Mobile browsers (iOS Safari, Chrome on Android) include their address bar
// chrome in 100vh, which clips the bottom of the UI.  We update a --vh CSS
// custom property on load and on every resize so that layout code can use
//   height: calc(var(--vh, 1vh) * 100)
// instead of 100vh and always get the *visible* viewport height.
(function setupVH() {
    function setVH() {
        const vh = window.innerHeight * 0.01;
        document.documentElement.style.setProperty('--vh', `${vh}px`);
    }
    setVH();
    window.addEventListener('resize', setVH);
    // visualViewport fires on iOS when the software keyboard appears/hides
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', setVH);
    }
})();

function isMobileDevice() {
    const ua = navigator.userAgent;
    const isMobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
    const hasTouch = typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
    const isMacTouch = /Macintosh|MacIntel|Mac OS X/i.test(ua) && hasTouch;
    const isNarrowTouch = hasTouch && typeof window.screen?.width === 'number' && window.screen.width < 1024;
    return isMobileUA || isMacTouch || isNarrowTouch;
}
/** True for Smart TVs, set-top boxes, and large living-room displays. */
function isTVDevice() {
    const ua = navigator.userAgent;
    if (/SmartTV|SMART-TV|Tizen|WebOS|Web0S|HbbTV|BRAVIA|NetCast|Roku|AFT[A-Z]|CrKey|AppleTV|Android TV|googletv/i.test(ua)) {
        return true;
    }
    // Large screen + coarse pointer (remote / gamepad) ≈ 10-foot UI
    try {
        const large = window.matchMedia('(min-width: 1920px)').matches;
        const coarse = window.matchMedia('(pointer: coarse)').matches;
        const noHover = window.matchMedia('(hover: none)').matches;
        if (large && coarse && noHover) return true;
    } catch (_) { }
    return false;
}

function setupEventListeners() {
    if (uiManager.sendBtn && uiManager.cmdInput) {
        uiManager.sendBtn.addEventListener('click', () => {
            if (globalState.isGeneratingUI) handleStopGeneration();
            else sendMessage();
        });
        uiManager.cmdInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                if (globalState.isGeneratingUI) handleStopGeneration();
                else sendMessage();
            }
        });
    }

    document.getElementById('stopButton')?.addEventListener('click', handleStopGeneration);
}

// Bootstrap
function bootstrapApp() {
    systemProfiler.markStart('dom-content-loaded');

    setupEventListeners();
    attachmentManager.setupFileAttachment('attachButton', 'fileInput', 'chatLog', appendErrorToChat);

    const gpuWarningOverlay = document.getElementById('gpuWarningOverlay');
    const gpuWarningModal = document.getElementById('gpuWarningModal');
    const gpuWarningClose = document.getElementById('gpuWarningClose');
    const gpuWarningOkBtn = document.getElementById('gpuWarningOkBtn');

    if (gpuWarningOverlay && gpuWarningModal) {
        const closeGpuWarning = () => {
            gpuWarningModal.classList.remove('open');
            gpuWarningOverlay.classList.remove('visible');
        };
        gpuWarningClose?.addEventListener('click', closeGpuWarning);
        gpuWarningOkBtn?.addEventListener('click', closeGpuWarning);
        gpuWarningOverlay?.addEventListener('click', closeGpuWarning);

        if ((isMobileDevice() || isTVDevice()) && !safeLocalStorage.getItem('james-gpu-warning-shown')) {
            safeLocalStorage.setItem('james-gpu-warning-shown', 'true');
            setTimeout(() => {
                gpuWarningModal.classList.add('open');
                gpuWarningOverlay.classList.add('visible');
            }, 500);
        }
    }

    systemProfiler.markEnd('dom-content-loaded');
};

// ── Call bootstrapApp: the function was defined above but must be invoked ──
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapApp);
} else {
    bootstrapApp();
}

(async () => {
    try {
        await initConfigCache();
        // Restore theme & sound preferences from persisted config
        const savedTheme = safeLocalStorage.getItem('james-theme');
        const activeTheme = (savedTheme === 'light' || savedTheme === 'dark')
            ? savedTheme
            : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
        document.documentElement.setAttribute('data-theme', activeTheme);
        const _syncThemeColor = (t) => {
            const meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.setAttribute('content', t === 'light' ? '#e4e6eb' : '#0d1117');
        };
        _syncThemeColor(activeTheme);
        const themeBtn = document.getElementById('themeToggleBtn');
        const _syncThemeBtn = (t) => {
            if (!themeBtn) return;
            themeBtn.textContent = t === 'light' ? '🌙' : '☀️';
            themeBtn.title = t === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
        };
        if (window.matchMedia) {
            window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
                if (safeLocalStorage.getItem('james-theme')) return;
                const next = e.matches ? 'light' : 'dark';
                document.documentElement.setAttribute('data-theme', next);
                _syncThemeColor(next);
                _syncThemeBtn(next);
            });
        }
        if (themeBtn) {
            _syncThemeBtn(activeTheme);
            themeBtn.addEventListener('click', () => {
                const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
                document.documentElement.setAttribute('data-theme', next);
                _syncThemeColor(next);
                safeLocalStorage.setItem('james-theme', next);
                _syncThemeBtn(next);
            });
        }

        const savedSound = safeLocalStorage.getItem('james-sound-enabled');
        setSoundEnabled(savedSound !== 'false');
        const soundBtn = document.getElementById('soundToggleBtn');
        if (soundBtn) {
            const syncSoundBtn = () => {
                const on = isSoundEnabled();
                soundBtn.textContent = on ? '🔊' : '🔇';
                soundBtn.title = on ? 'Mute sound effects' : 'Enable sound effects';
            };
            syncSoundBtn();
            soundBtn.addEventListener('click', () => {
                const next = !isSoundEnabled();
                setSoundEnabled(next);
                safeLocalStorage.setItem('james-sound-enabled', String(next));
                syncSoundBtn();
            });
        }

        uiManager.initSidebarState(safeLocalStorage.getItem('james-sidebar-collapsed'));
        const _savedCloud = getSavedCloudConfig();
        if (_savedCloud && _savedCloud.enabled && _savedCloud.apiKey && _savedCloud.model) {
            workerController.setCloudConfig(_savedCloud);
        }
        const _savedLastPresetId = safeLocalStorage.getItem('james-last-preset-id');
        const _savedCustomLastPreset = _savedLastPresetId
            ? (getSavedCustomPresets().find(p => p.id === _savedLastPresetId) || null)
            : null;
        if (_savedLastPresetId) {
            globalState.selectedPresetId = _savedLastPresetId;
            globalState.activePresetId = _savedLastPresetId;
            globalState.lastSuccessfulPreset = MODEL_PRESETS.find(p => p.id === _savedLastPresetId) || _savedCustomLastPreset;
        } else {
            globalState.selectedPresetId = 'lite-smollm-135m-q4';
            globalState.activePresetId = 'lite-smollm-135m-q4';
        }
        workerController.initWorkers(safeLocalStorage, {
            deferPython: isMobileDevice() || isTVDevice(),
            lastPresetObj: _savedCustomLastPreset
        });
        globalState.presets = MODEL_PRESETS;
        updateModelInfo({
            presets: MODEL_PRESETS,
            activePresetId: workerController.isCloudActive() ? null : globalState.activePresetId,
            selectedPresetId: globalState.selectedPresetId
        });
        if (workerController.isCloudActive()) {
            workerController._recoveryInitDone = true;
            const label = `☁️ Cloud: ${_savedCloud.model}`;
            uiManager.updateActiveModelLabel(label);
            uiManager.updateStatusMeta(`Cloud API Ready (${_savedCloud.provider} · ${_savedCloud.model})`);
            uiManager.updateStatusText('READY');
            uiManager.updateProgress(100);
            globalState.isModelLoading = false;
            uiManager.setLoadingState(false, (v) => globalState.isGeneratingUI = v);
        } else {
            uiManager.updateStatusText(_savedLastPresetId ? 'RESUMING LAST MODEL…' : 'INITIALIZING...');
        }

        await chatManager.loadSavedChats(
            (await import('./chat-db.js')).migrateFromLocalStorage,
            (await import('./crypto-utils.js')).initEncryption
        );
        if (!chatManager.userNotes || chatManager.userNotes.length === 0) {
            const androidNotes = loadBookFromAndroid();
            if (androidNotes.length > 0) {
                const db = await import('./chat-db.js');
                await Promise.all(androidNotes.map(n => db.dbSaveNote(n)));
                chatManager.userNotes = androidNotes;
                _updateNotesUI(androidNotes);
            }
        }
        import('../tools/tools-bridge.js').then(m => m.restoreActiveTimers()).catch(() => {});
        const rawLastId = safeLocalStorage.getItem('james-last-chat-id');
        const lastChat = rawLastId != null
            ? (chatManager.chatMap.get(Number(rawLastId)) || chatManager.chatMap.get(rawLastId) || chatManager.chatMap.get(String(rawLastId)))
            : null;

        if (lastChat) {
            chatManager.loadChatHistory(
                lastChat.id,
                () => gameController.getGameState(),
                (state) => gameController.restoreGameState(state),
                safeLocalStorage
            );
        } else if (chatManager.allChats.length > 0) {
            chatManager.loadChatHistory(
                chatManager.allChats[0].id,
                () => gameController.getGameState(),
                (state) => gameController.restoreGameState(state),
                safeLocalStorage
            );
        } else {
            chatManager.startNewChat(
                () => uiManager.getWelcomeMessage(isMobileDevice(), isTVDevice()),
                safeLocalStorage,
                () => gameController.getGameState(),
                (state) => gameController.restoreGameState(state)
            );
        }
    } catch (err) {
        console.error('Initialization error during chat loading:', err);
        chatManager.startNewChat(
            () => uiManager.getWelcomeMessage(isMobileDevice(), isTVDevice()),
            safeLocalStorage,
            () => gameController.getGameState(),
            (state) => gameController.restoreGameState(state)
        );
    } finally {
        if (chatManager.onChatListUpdated) chatManager.onChatListUpdated();
        window._chatsLoadedForRecovery = true;
        if (workerController._recoveryInitDone) initRecovery();
    }
})();

window.addEventListener('beforeunload', () => {
    chatManager.persistCurrentChat(() => gameController.getGameState());
});

if (isTVDevice()) uiManager.initTVMode();

globalState.isModelLoading = true;
uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
uiManager.updateStatusText('INITIALIZING...');

const newChatBtn = document.getElementById('newChatBtn');
if (newChatBtn) {
    newChatBtn.addEventListener('click', () => {
        if (hasAnyActiveGeneration()) return;
        chatManager.startNewChat(
            () => uiManager.getWelcomeMessage(isMobileDevice(), isTVDevice()),
            safeLocalStorage,
            () => gameController.getGameState(),
            (state) => gameController.restoreGameState(state)
        );
    });
}

document.getElementById('sidebarToggle')?.addEventListener('click', () => {
    const nowCollapsed = uiManager.toggleSidebar();
    safeLocalStorage.setItem('james-sidebar-collapsed', nowCollapsed);
});

document.getElementById('sidebarOverlay')?.addEventListener('click', () => uiManager.closeSidebar());

setupMessageRenderer({
    getChatHistory: () => chatManager.chatHistory,
    getIsGenerating: () => globalState.isGeneratingUI,
    onRegenerateMsg: () => regenerateLastTurn(),
    onEditUserMsg: (historyIdx) => {
        if (historyIdx < 0 || historyIdx >= chatManager.chatHistory.length) return;
        const msg = chatManager.chatHistory[historyIdx];
        if (!msg || msg.role !== 'user') return;
        let originalText = msg.displayContent || msg.content;
        const fileMarker = '\n\n[Attached Files Content]:';
        const markerIdx = originalText.indexOf(fileMarker);
        if (markerIdx !== -1) originalText = originalText.substring(0, markerIdx).trim();
        chatManager.chatHistory = chatManager.chatHistory.slice(0, historyIdx);
        chatManager.persistCurrentChat(() => gameController.getGameState());
        if (uiManager.cmdInput) {
            uiManager.cmdInput.value = originalText;
            uiManager.cmdInput.focus();
        }
        renderChatLog();
    }
});

function _abortAllActiveGenerations() {
    _cannedGenActive = false;
    globalState.cannedGenId++;
    if (workerController.activeGenerations.size > 0) {
        const currentTargetId = workerController.activeGenerations.get(chatManager.currentChatId);
        if (currentTargetId) {
            cancelStream(currentTargetId);
            workerController.markAborted(currentTargetId, chatManager.currentChatId);
            if (workerController.worker) workerController.worker.postMessage({ type: 'abort', targetId: currentTargetId });
            removeThinkingBubble(currentTargetId);
        }
        for (const [cid, tid] of workerController.activeGenerations) {
            cancelStream(tid);
            workerController.markAborted(tid, cid);
        }
        workerController.activeGenerations.clear();
    }
    const newChatBtnEl = document.getElementById('newChatBtn');
    if (newChatBtnEl) newChatBtnEl.disabled = false;
}

setupModelPanel({
    onApplyModel: (selectedId, customPreset = null) => {
        // Switching to a local or custom HF model disables Cloud BYOK routing
        workerController.setCloudConfig(null);
        try {
            const prev = getSavedCloudConfig();
            if (prev) safeLocalStorage.setItem('james-byok-config', JSON.stringify({ ...prev, enabled: false }));
        } catch (_) {}

        // Abort any in-progress generation so the worker is free to re-init
        _abortAllActiveGenerations();
        const resolvedCustom = customPreset || getSavedCustomPresets().find(p => p.id === selectedId) || null;
        const prevPresetId = globalState.lastSuccessfulPreset?.id
            || safeLocalStorage.getItem('james-last-preset-id')
            || null;
        const prevPresetObj = (prevPresetId && (
            globalState.lastSuccessfulPreset?.id === prevPresetId
                ? globalState.lastSuccessfulPreset
                : (globalState.presets?.find(p => p.id === prevPresetId)
                    || getSavedCustomPresets().find(p => p.id === prevPresetId)
                    || null)
        )) || null;

        const newChatBtnEl = document.getElementById('newChatBtn');
        if (newChatBtnEl) newChatBtnEl.disabled = false;
        uiManager.updateProgress(0);
        uiManager.updateStatusMeta(`Loading ${resolvedCustom ? resolvedCustom.label : 'selected model'}…`);
        globalState.isModelLoading = true;
        uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
        uiManager.updateStatusText('LOADING MODEL…');
        // Terminate and respawn worker so the previous model's WebGPU buffers and WASM heap are fully freed
        workerController.recycleLocalWorker().postMessage({
            type: 'init',
            forcePresetId: selectedId,
            forcePresetObj: resolvedCustom,
            lastPresetId: prevPresetId,
            lastPresetObj: prevPresetObj,
            screenWidth: window.screen?.width,
            maxTouchPoints: navigator.maxTouchPoints
        });
    },
    onApplyCloud: (cloudConfig) => {
        _abortAllActiveGenerations();
        workerController.setCloudConfig(cloudConfig);
        globalState.isModelLoading = false;
        uiManager.setLoadingState(false, (v) => globalState.isGeneratingUI = v);
        uiManager.updateProgress(100);
        updateModelInfo({ activePresetId: null });
        uiManager.updateActiveModelLabel(`☁️ Cloud: ${cloudConfig.model}`);
        uiManager.updateStatusMeta(`Cloud API Ready (${cloudConfig.provider} · ${cloudConfig.model})`);
        uiManager.updateStatusText('READY');
    },
    onDisableCloud: () => {
        _abortAllActiveGenerations();
        workerController.setCloudConfig(null);
        const fallbackId = globalState.lastSuccessfulPreset?.id
            || globalState.activePresetId
            || safeLocalStorage.getItem('james-last-preset-id')
            || 'lite-smollm-135m-q4';
        const customMatch = getSavedCustomPresets().find(p => p.id === fallbackId) || null;
        const match = globalState.presets.find(p => p.id === fallbackId) || customMatch;
        uiManager.updateProgress(0);
        uiManager.updateStatusMeta(`Loading ${match ? match.label : 'on-device AI'}…`);
        globalState.isModelLoading = true;
        uiManager.setLoadingState(true, (v) => globalState.isGeneratingUI = v);
        uiManager.updateStatusText('LOADING MODEL…');
        updateModelInfo({ activePresetId: fallbackId, selectedPresetId: fallbackId });
        if (match) uiManager.updateActiveModelLabel(match.label);
        workerController.recycleLocalWorker().postMessage({
            type: 'init',
            forcePresetId: fallbackId,
            forcePresetObj: customMatch,
            screenWidth: window.screen?.width,
            maxTouchPoints: navigator.maxTouchPoints
        });
    }
});


function _showCopyToast() {
    const toast = document.getElementById('noteToast');
    if (!toast) return;
    toast.textContent = 'Copied!';
    toast.classList.add('visible');
    setTimeout(() => toast.classList.remove('visible'), 2000);
}

function _updateNotesUI(notes) {
    refreshUsersBook(notes);
}
window._deleteNote = async (id) => {
    await dbDeleteNote(id);
    const updated = await import('./chat-db.js').then(m => m.dbLoadNotes());
    chatManager.userNotes = updated;
    _updateNotesUI(updated);
};

// ── Accessibility: Keep background inert while any modal is open ─────────────
function _syncModalInert() {
    const layout = document.querySelector('.main-layout');
    if (!layout) return;
    layout.inert = Boolean(document.querySelector('.model-panel.open'));
}
if (typeof MutationObserver !== 'undefined') {
    const _modalObserver = new MutationObserver(_syncModalInert);
    document.querySelectorAll('.model-panel').forEach((el) => {
        _modalObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
    });
    _syncModalInert();
}

// ── Accessibility: Escape closes any open modal panel ───────────────────────
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const panels = [
        { panel: 'notesPanel', overlay: 'notesPanelOverlay' },
        { panel: 'modelPanel', overlay: 'modelPanelOverlay' },
        { panel: 'recoveryModal', overlay: 'recoveryOverlay' },
        { panel: 'gpuWarningModal', overlay: 'gpuWarningOverlay' },
        { panel: 'sharePanel', overlay: 'sharePanelOverlay' },
    ];
    for (const { panel, overlay } of panels) {
        const el = document.getElementById(panel);
        if (el?.classList.contains('open')) {
            el.classList.remove('open');
            document.getElementById(overlay)?.classList.remove('visible');
            _syncModalInert();
            e.preventDefault();
            // Return focus to input on desktop only so mobile/TV virtual keyboards stay closed
            if (uiManager.shouldAutoFocusInput()) {
                document.getElementById('cmdInput')?.focus();
            } else {
                uiManager.dismissKeyboard();
            }
            break;
        }
    }
});

function _setupNotesPanel() {
    const btn = document.getElementById('notesBtn');
    const panel = document.getElementById('notesPanel');
    const overlay = document.getElementById('notesPanelOverlay');
    const closeBtn = document.getElementById('notesPanelClose');
    if (!btn || !panel) return;
    let returnFocus = null;

    const openPanel = () => {
        returnFocus = document.activeElement;
        panel.classList.add('open');
        overlay?.classList.add('visible');
        _syncModalInert();
        requestAnimationFrame(() => closeBtn?.focus());
    };
    const closePanel = () => {
        panel.classList.remove('open');
        overlay?.classList.remove('visible');
        _syncModalInert();
        if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
        returnFocus = null;
    };

    btn.addEventListener('click', openPanel);
    overlay?.addEventListener('click', closePanel);
    closeBtn?.addEventListener('click', closePanel);

    setupUsersBook({
        formatTime: _fromNow,
        onAddNote: async (text) => {
            const db = await import('./chat-db.js');
            const id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `note-${Date.now()}`;
            await db.dbSaveNote({ id, text, timestamp: Date.now() });
            const updated = await db.dbLoadNotes();
            chatManager.userNotes = updated;
            _updateNotesUI(updated);
        },
        onDeleteNote: async (id) => {
            await window._deleteNote(id);
        },
        onReplaceAll: async (nextNotes) => {
            const db = await import('./chat-db.js');
            await db.dbClearNotes();
            await Promise.all(nextNotes.map(n => db.dbSaveNote(n)));
            const updated = await db.dbLoadNotes();
            chatManager.userNotes = updated;
            _updateNotesUI(updated);
        },
        onClearAll: async () => {
            await dbClearNotes();
            chatManager.userNotes = [];
            _updateNotesUI([]);
        },
        onClose: closePanel
    });
}
_setupNotesPanel();

// The FAQ panel toggle is now declaratively handled via Alpine.js in index.html (faqOpen state)

import('../tools/tools-bridge.js').then(module => {
    module.setupToolsBridge({
        worker: workerController.toolsWorker,
        DOM: { log: document.getElementById('chatLog'), cmd: uiManager.cmdInput },
        submit: sendMessage
    });
}).catch(() => { });

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW registration failed:', err));
}

const installBanner = document.getElementById('installBanner');
const installBtn = document.getElementById('installBtn');
const dismissBtn = document.getElementById('dismissInstallBtn');

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    globalState.pwaDeferredPrompt = e;
    if (!safeLocalStorage.getItem('james-pwa-dismissed')) {
        installBanner?.classList.remove('hidden');
    }
});

installBtn?.addEventListener('click', async () => {
    installBanner?.classList.add('hidden');
    if (globalState.pwaDeferredPrompt) {
        globalState.pwaDeferredPrompt.prompt();
        await globalState.pwaDeferredPrompt.userChoice;
        globalState.pwaDeferredPrompt = null;
    }
});

dismissBtn?.addEventListener('click', () => {
    installBanner?.classList.add('hidden');
    safeLocalStorage.setItem('james-pwa-dismissed', 'true');
});

// ── Vanilla JS Share Modal Logic ──
const shareBtn = document.getElementById('shareBtn');
const shareOverlay = document.getElementById('sharePanelOverlay');
const sharePanel = document.getElementById('sharePanel');
const shareClose = document.getElementById('sharePanelClose');
const nativeShareBtn = document.getElementById('nativeShareBtn');
const neverShareBtn = document.getElementById('neverShareBtn');

let _shareReturnFocus = null;

function closeShareModal() {
    if (shareOverlay) shareOverlay.classList.remove('visible');
    if (sharePanel) sharePanel.classList.remove('open');
    _syncModalInert();
    if (_shareReturnFocus && typeof _shareReturnFocus.focus === 'function') _shareReturnFocus.focus();
    _shareReturnFocus = null;
}

shareBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    _shareReturnFocus = document.activeElement;
    if (shareOverlay) shareOverlay.classList.add('visible');
    if (sharePanel) sharePanel.classList.add('open');
    _syncModalInert();
    requestAnimationFrame(() => shareClose?.focus());
});

shareClose?.addEventListener('click', closeShareModal);
shareOverlay?.addEventListener('click', closeShareModal);

nativeShareBtn?.addEventListener('click', async () => {
    if (navigator.share) {
        try {
            const shareEnv = typeof window !== 'undefined' && window.AndroidBridge ? 'on your device' : 'in your browser';
            await navigator.share({
                title: 'JAMES AI Chatbot',
                text: `Check out JAMES, a free local AI chatbot that runs entirely ${shareEnv}!`,
                url: 'https://chatbotjames.xyz/'
            });
        } catch (err) {
            console.log('Share failed or was cancelled.', err);
        }
    } else {
        alert('Sharing is not supported on this device/browser.');
    }
});

neverShareBtn?.addEventListener('click', () => {
    safeLocalStorage.setItem('james-share-dismissed', 'true');
    closeShareModal();
});

// ── 7-Day Retention Greeting ──
setTimeout(() => {
    const lastVisit = safeLocalStorage.getItem('james-last-visit');
    const now = Date.now();
    if (lastVisit) {
        const diff = now - parseInt(lastVisit, 10);
        if (diff > 7 * 24 * 60 * 60 * 1000) { // 7 days in ms
            const toast = document.createElement('div');
            toast.style.cssText = [
                'position:fixed',
                'bottom:20px',
                'left:50%',
                'transform:translateX(-50%) translateY(60px)',
                'width:min(400px,90vw)',
                'background:var(--panel-bg,#1e2030)',
                'border:1px solid var(--border-color,#3a3f5c)',
                'border-radius:16px',
                'padding:30px 20px',
                'text-align:center',
                'z-index:9999',
                'box-shadow:0 8px 32px rgba(0,0,0,.4)',
                'opacity:0',
                'transition:opacity .35s ease, transform .35s ease',
            ].join(';');
            const stayPlace = typeof window !== 'undefined' && window.AndroidBridge ? 'on your device' : 'in your browser';
            toast.innerHTML = `
                <div style="font-size: 3.5rem; margin-bottom: 15px;">👋</div>
                <h3 style="margin: 0 0 10px 0; color: var(--accent-color); font-size: 1.5rem;">Long time no see!</h3>
                <p style="margin: 0; font-size: 1rem; color: var(--text-color);">I've been waiting ${stayPlace} for over a week. Let's get back to work! 🚀</p>
            `;
            document.body.appendChild(toast);

            requestAnimationFrame(() => {
                toast.style.opacity = '1';
                toast.style.transform = 'translateX(-50%) translateY(0)';
            });

            setTimeout(() => {
                toast.style.opacity = '0';
                toast.style.transform = 'translateX(-50%) translateY(60px)';
                setTimeout(() => toast.remove(), 400);
            }, 6000);
        }
    }
    safeLocalStorage.setItem('james-last-visit', now);
}, 2000);


