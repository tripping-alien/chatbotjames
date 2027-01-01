// tools-bridge.js
// Handles browser APIs that workers can't access directly.
// Import this in your main thread and call setupToolsBridge(neuralLink)

import { executeSearch } from './tools-search.js';

export async function handleToolCall(toolName, args) {
    const norm = (toolName || '').toLowerCase().trim();
    switch (norm) {
        case 'web_search':
        case 'websearch':
        case 'duckduckgo':
        case 'duckduckgo_search':
        case 'ddg':
        case 'ddg_search':
        case 'search_web':
        case 'google':
        case 'google_search':
        case 'bing':
        case 'bing_search': {
            const query = typeof args === 'string'
                ? args
                : (args?.query || args?.q || args?.search || args?.term || args?.input || '');
            return await executeSearch(query);
        }
        default:
            return {
                success: false,
                error: `Unknown tool: ${toolName}`
            };
    }
}

export function setupToolsBridge(neuralLink) {
    // File drop & #fileInput change are owned exclusively by core/attachment-manager.js
    // to prevent duplicate attachment queuing and premature auto-submit.
    // Timer display logic is invoked directly via showTimer().
}

// ── File upload ────────────────────────────────────────────────────────────
async function handleFileUpload(file, neuralLink) {
    const maxSize = 1024 * 1024; // 1MB limit
    if (file.size > maxSize) {
        // Log directly to the chat area instead of circular import
        console.warn(`File too large (max 1MB): ${file.name}`);
        const chatLog = neuralLink.DOM.log;
        if (chatLog) {
            const warn = document.createElement('div');
            warn.className = 'message-wrap assistant-msg';
            const inner = document.createElement('div');
            inner.className = 'message-content';
            inner.style.color = '#ef4444';
            inner.textContent = `⚠️ File too large (max 1 MB): ${file.name}`;
            warn.appendChild(inner);
            chatLog.appendChild(warn);
        }
        return;
    }

    const text = await file.text();
    const prompt = `I've uploaded a file called "${file.name}". Here's its content:\n\n${text.slice(0, 8000)}${text.length > 8000 ? '\n\n[...truncated]' : ''}`;

    console.log(`📎 File uploaded: ${file.name} (${(file.size / 1024).toFixed(1)}KB)`);

    return prompt;
}

// ── Clipboard reader (called from main thread on demand) ───────────────────
export async function readClipboard() {
    try {
        const text = await navigator.clipboard.readText();
        return text;
    } catch (e) {
        throw new Error('Clipboard access denied. Please allow clipboard permissions.');
    }
}

// ── Geolocation (called from main thread on demand) ────────────────────────
export function getLocation() {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
            reject(new Error('Geolocation not supported by this browser'));
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracy: pos.coords.accuracy
            }),
            (err) => reject(new Error(`Location error: ${err.message}`))
        );
    });
}

// ── Timer UI (wall-clock, persistent, survives renderChatLog & background throttling) ──
const TIMERS_STORAGE_KEY = 'james-active-timers';
const MAX_EXPIRED_RESTORE_MS = 24 * 60 * 60 * 1000;
const _activeTimers = new Map(); // id -> { id, label, endTime, durationSec, done, el, displayEl, ... }
let _timerTicker = null;
let _visibilityBound = false;
let _originalTitle = null;
let _titleFlashInterval = null;
let _titleFlashState = false;
let _priorFocusEl = null;

export function formatTimerDuration(seconds) {
    const clamped = Math.max(0, Math.ceil(Number(seconds) || 0));
    const h = Math.floor(clamped / 3600);
    const m = Math.floor((clamped % 3600) / 60).toString().padStart(2, '0');
    const s = (clamped % 60).toString().padStart(2, '0');
    return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
}

export function getRemainingSeconds(endTime, now = Date.now()) {
    return Math.max(0, Math.ceil((endTime - now) / 1000));
}

function _loadStoredTimers() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TIMERS_STORAGE_KEY) : null;
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function _persistTimers() {
    try {
        if (typeof localStorage === 'undefined') return;
        const active = [];
        for (const t of _activeTimers.values()) {
            if (!t.done) {
                active.push({
                    id: t.id,
                    label: t.label,
                    endTime: t.endTime,
                    durationSec: t.durationSec
                });
            }
        }
        if (active.length === 0) {
            localStorage.removeItem(TIMERS_STORAGE_KEY);
        } else {
            localStorage.setItem(TIMERS_STORAGE_KEY, JSON.stringify(active));
        }
    } catch (_) {}
}

function _getTimerContainer() {
    let container = document.getElementById('timerContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'timerContainer';
        container.className = 'timer-container';
        container.setAttribute('role', 'region');
        container.setAttribute('aria-label', 'Timers and alarms');
        document.body.appendChild(container);
    }
    return container;
}

function _announceTimer(message) {
    if (typeof document === 'undefined') return;
    if (typeof document.ariaNotify === 'function') {
        try {
            document.ariaNotify(message);
            return;
        } catch (_) {}
    }
    let live = document.getElementById('timerLiveRegion');
    if (!live) {
        live = document.createElement('div');
        live.id = 'timerLiveRegion';
        live.className = 'sr-only';
        live.setAttribute('aria-live', 'assertive');
        live.setAttribute('aria-atomic', 'true');
        document.body.appendChild(live);
    }
    live.textContent = '';
    setTimeout(() => { live.textContent = message; }, 20);
}

function _supportsPopover() {
    return typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');
}

function _startTitleFlash(label) {
    if (typeof document === 'undefined') return;
    if (_originalTitle === null) _originalTitle = document.title;
    if (_titleFlashInterval) return;
    _titleFlashState = false;
    const flash = () => {
        _titleFlashState = !_titleFlashState;
        document.title = _titleFlashState ? `⏰ ${label} Done!` : _originalTitle;
    };
    flash();
    _titleFlashInterval = setInterval(flash, 1000);
}

function _stopTitleFlashIfIdle() {
    let anyDone = false;
    for (const t of _activeTimers.values()) {
        if (t.done) { anyDone = true; break; }
    }
    if (!anyDone) {
        if (_titleFlashInterval) {
            clearInterval(_titleFlashInterval);
            _titleFlashInterval = null;
        }
        if (_originalTitle !== null && typeof document !== 'undefined') {
            document.title = _originalTitle;
            _originalTitle = null;
        }
    }
}

async function _notifyTimerFinished(id, timerLabel) {
    const title = 'JAMES Timer';
    const body = `${timerLabel} finished!`;

    if (typeof window !== 'undefined' && window.AndroidBridge && typeof window.AndroidBridge.postNotification === 'function') {
        try {
            window.AndroidBridge.postNotification(title, body);
            return;
        } catch (_) {}
    }

    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

    const options = {
        body,
        icon: 'assets/icon-192.png',
        badge: 'assets/icon-192.png',
        tag: `james-timer-${id}`,
        renotify: true,
        requireInteraction: true
    };

    try {
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg && typeof reg.showNotification === 'function') {
                await reg.showNotification(title, options);
                return;
            }
        }
    } catch (_) {}

    try {
        const notif = new Notification(title, options);
        notif.onclick = () => {
            if (typeof window !== 'undefined' && typeof window.focus === 'function') window.focus();
            if (typeof notif.close === 'function') notif.close();
        };
    } catch (_) {}
}

function _syncContainerPopover() {
    if (typeof document === 'undefined' || !_supportsPopover()) return;
    const container = document.getElementById('timerContainer');
    if (!container) return;
    let hasDone = false;
    for (const t of _activeTimers.values()) {
        if (t.done) { hasDone = true; break; }
    }
    if (hasDone) {
        if (!container.hasAttribute('popover')) {
            container.setAttribute('popover', 'manual');
        }
        try {
            if (!container.matches(':popover-open')) container.showPopover();
        } catch (_) {}
    } else if (container.hasAttribute('popover')) {
        try {
            if (container.matches(':popover-open')) container.hidePopover();
        } catch (_) {}
        container.removeAttribute('popover');
    }
}

function _completeTimer(timer) {
    if (timer.done) return;
    timer.done = true;
    _persistTimers();

    const { id, label, el } = timer;
    el.classList.add('timer-done');
    el.replaceChildren();

    const icon = document.createElement('span');
    icon.className = 'timer-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '⏰';

    const textWrap = document.createElement('span');
    textWrap.className = 'timer-text';
    const strong = document.createElement('strong');
    strong.textContent = label;
    const status = document.createElement('span');
    status.className = 'timer-done-text';
    status.textContent = 'Done!';
    textWrap.append(strong, ' — ', status);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'timer-btn timer-dismiss-btn';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.onclick = () => {
        const hadFocus = el.contains(document.activeElement);
        _activeTimers.delete(id);
        el.remove();
        _syncContainerPopover();
        import('../core/audio-wakelock.js').then(m => m.stopTimerAlarm(id)).catch(() => {});
        _stopTitleFlashIfIdle();
        _stopTickerIfEmpty();
        if (hadFocus) {
            const nextBtn = _getTimerContainer().querySelector('.timer-dismiss-btn, .timer-stop-btn');
            if (nextBtn) {
                nextBtn.focus();
            } else if (_priorFocusEl && typeof _priorFocusEl.focus === 'function') {
                _priorFocusEl.focus();
            }
        }
    };

    el.append(icon, textWrap, dismissBtn);

    _syncContainerPopover();
    _startTitleFlash(label);
    _announceTimer(`${label} finished. Actions available.`);
    import('../core/audio-wakelock.js').then(m => m.startTimerAlarm(id)).catch(() => {});
    _notifyTimerFinished(id, label);
}

function _tickTimers() {
    const now = Date.now();
    for (const timer of _activeTimers.values()) {
        if (timer.done) continue;
        const rem = getRemainingSeconds(timer.endTime, now);
        if (rem <= 0) {
            _completeTimer(timer);
        } else {
            timer.displayEl.textContent = formatTimerDuration(rem);
        }
    }
    _stopTickerIfEmpty();
}

function _stopTickerIfEmpty() {
    let hasRunning = false;
    for (const t of _activeTimers.values()) {
        if (!t.done) { hasRunning = true; break; }
    }
    if (!hasRunning && _timerTicker) {
        clearInterval(_timerTicker);
        _timerTicker = null;
    }
}

function _ensureTicker() {
    if (!_timerTicker) {
        _timerTicker = setInterval(_tickTimers, 250);
    }
    if (!_visibilityBound && typeof document !== 'undefined') {
        _visibilityBound = true;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                _tickTimers();
            }
        });
    }
}

function _mountTimer({ id, label, endTime, durationSec }) {
    if (typeof document === 'undefined') return null;
    if (_activeTimers.has(id)) return _activeTimers.get(id);

    const container = _getTimerContainer();
    const div = document.createElement('div');
    div.id = `timer-card-${id}`;
    div.className = 'timer-widget';

    const icon = document.createElement('span');
    icon.className = 'timer-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '⏱️';

    const title = document.createElement('strong');
    title.className = 'timer-label';
    title.textContent = label;

    const display = document.createElement('span');
    display.className = 'timer-display';
    display.textContent = formatTimerDuration(getRemainingSeconds(endTime));

    const actions = document.createElement('span');
    actions.className = 'timer-actions';

    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const permBtn = document.createElement('button');
        permBtn.type = 'button';
        permBtn.className = 'timer-btn timer-perm-btn';
        permBtn.textContent = 'Enable alerts';
        permBtn.title = 'Allow desktop notifications when the timer ends';
        permBtn.onclick = () => {
            Notification.requestPermission().then(res => {
                if (res !== 'default') {
                    document.querySelectorAll('.timer-perm-btn').forEach(b => b.remove());
                }
            }).catch(() => {});
        };
        actions.appendChild(permBtn);
    }

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'timer-btn timer-stop-btn';
    stopBtn.textContent = 'Stop';
    stopBtn.onclick = () => {
        _activeTimers.delete(id);
        div.remove();
        _persistTimers();
        _stopTickerIfEmpty();
    };
    actions.appendChild(stopBtn);

    div.append(icon, title, display, actions);
    container.appendChild(div);

    const timer = { id, label, endTime, durationSec, done: false, el: div, displayEl: display };
    _activeTimers.set(id, timer);
    _persistTimers();
    _ensureTicker();
    if (getRemainingSeconds(endTime) <= 0) {
        _completeTimer(timer);
    }
    return timer;
}

export function showTimer(seconds, label, _neuralLink) {
    const durationSec = Number.isFinite(Number(seconds)) ? Math.max(1, Math.floor(Number(seconds))) : 1;
    const timerLabel = String(label ?? 'Timer');
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const endTime = Date.now() + durationSec * 1000;
    if (typeof document !== 'undefined') {
        _priorFocusEl = document.activeElement;
    }
    _mountTimer({ id, label: timerLabel, endTime, durationSec });
    _announceTimer(`Started ${timerLabel} for ${formatTimerDuration(durationSec)}.`);
}

export function restoreActiveTimers() {
    if (typeof document === 'undefined') return;
    const stored = _loadStoredTimers();
    if (stored.length === 0) return;
    const now = Date.now();
    let changed = false;
    for (const item of stored) {
        if (!item || !item.id || !Number.isFinite(item.endTime)) {
            changed = true;
            continue;
        }
        if (now - item.endTime > MAX_EXPIRED_RESTORE_MS) {
            changed = true;
            continue;
        }
        _mountTimer({
            id: String(item.id),
            label: String(item.label ?? 'Timer'),
            endTime: Number(item.endTime),
            durationSec: Number(item.durationSec) || 60
        });
    }
    if (changed) _persistTimers();
}
