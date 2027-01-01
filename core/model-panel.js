// ─── Model Selection Panel ────────────────────────────────────────────────────
import {
    buildCustomPreset,
    extractCachedModelsFromUrls,
    getProviderTemplate
} from './model-config-utils.js';
import { safeLocalStorage } from './chat-db.js';
import { detectGpu, detectWasmCapabilities, getDeviceRamGB } from '../workers/worker-device-detect.js';

const STORAGE_CUSTOM_MODELS = 'james-custom-models';
const STORAGE_BYOK_CONFIG = 'james-byok-config';
const STORAGE_MODEL_FILTER = 'james-model-filter';
const STORAGE_MODEL_TAB = 'james-model-tab';
const MODEL_CACHE_NAME = 'JAMES-model-cache-v3';

let _gpuInfo = null;
let _wasmCaps = null;
let _presets = [];
let _customPresets = [];
let _cachedPresetIds = new Set();
let _cachedRepoIds = new Set();
let _activePresetId = null;
let _selectedPresetId = null;
let _deviceRamGB = 4;
let _activeFilter = 'all';
let _onApplyModel = null;
let _onApplyCloud = null;
let _onDisableCloud = null;

const modelPanel = document.getElementById('modelPanel');
const modelPanelOverlay = document.getElementById('modelPanelOverlay');
const modelPanelBtn = document.getElementById('modelPanelBtn');
const modelPanelClose = document.getElementById('modelPanelClose');
const applyModelBtn = document.getElementById('applyModelBtn');

function safeReadJson(key, fallback) {
    try {
        const raw = safeLocalStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
        return fallback;
    }
}

function safeWriteJson(key, val) {
    try {
        safeLocalStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
}

export function getSavedCustomPresets() {
    const list = safeReadJson(STORAGE_CUSTOM_MODELS, []);
    return Array.isArray(list) ? list : [];
}

export function getSavedCloudConfig() {
    const cfg = safeReadJson(STORAGE_BYOK_CONFIG, null);
    return cfg && typeof cfg === 'object' ? cfg : null;
}

function isCloudModeEnabled() {
    const cfg = getSavedCloudConfig();
    return !!(cfg && cfg.enabled && cfg.apiKey && cfg.model);
}

function getAllPresets() {
    const merged = [..._presets];
    for (const c of _customPresets) {
        if (c && !merged.some(p => p.id === c.id)) merged.push(c);
    }
    return merged;
}

export async function refreshCacheStatus() {
    if (typeof caches === 'undefined') return;
    try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const keys = await cache.keys();
        const urls = keys.map(r => r.url);
        const { cachedRepoIds, cachedPresetIds } = extractCachedModelsFromUrls(urls, getAllPresets());
        _cachedRepoIds = cachedRepoIds;
        _cachedPresetIds = cachedPresetIds;
    } catch (_) {
        _cachedRepoIds = new Set();
        _cachedPresetIds = new Set();
    }
    const cachedBadge = document.getElementById('cachedCountBadge');
    if (cachedBadge) cachedBadge.textContent = String(_cachedPresetIds.size);
    renderModelListOnly();
}

async function purgeModelCache(repoId) {
    if (typeof caches === 'undefined' || !repoId) return;
    try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const keys = await cache.keys();
        for (const req of keys) {
            if (req.url.includes(repoId)) {
                await cache.delete(req);
            }
        }
    } catch (_) {}
    await refreshCacheStatus();
}

function switchTab(tabKey, persist = true) {
    if (persist) {
        try { safeLocalStorage.setItem(STORAGE_MODEL_TAB, tabKey); } catch (_) {}
    }
    document.querySelectorAll('.model-tab').forEach(btn => {
        const isMatch = btn.dataset.tab === tabKey;
        btn.classList.toggle('active', isMatch);
        btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });
    const panes = {
        local: document.getElementById('tabLocalModels'),
        custom: document.getElementById('tabCustomModel'),
        cloud: document.getElementById('tabCloudApi')
    };
    for (const [k, el] of Object.entries(panes)) {
        if (el) el.hidden = (k !== tabKey);
    }
}

export function setupModelPanel(options = {}) {
    if (options.onApplyModel) _onApplyModel = options.onApplyModel;
    if (options.onApplyCloud) _onApplyCloud = options.onApplyCloud;
    if (options.onDisableCloud) _onDisableCloud = options.onDisableCloud;

    _customPresets = getSavedCustomPresets();

    const savedFilter = safeLocalStorage.getItem(STORAGE_MODEL_FILTER);
    if (savedFilter && ['all', 'gpu', 'cpu', 'cached'].includes(savedFilter)) {
        _activeFilter = savedFilter;
        document.querySelectorAll('#modelFilters .filter-chip').forEach(c => {
            c.classList.toggle('active', (c.dataset.filter || 'all') === _activeFilter);
        });
    }

    const savedTab = safeLocalStorage.getItem(STORAGE_MODEL_TAB);
    if (savedTab && ['local', 'custom', 'cloud'].includes(savedTab)) {
        switchTab(savedTab, false);
    }

    modelPanelBtn?.addEventListener('click', openModelPanel);
    modelPanelClose?.addEventListener('click', closeModelPanel);
    modelPanelOverlay?.addEventListener('click', closeModelPanel);

    applyModelBtn?.addEventListener('click', () => {
        const effectiveActiveId = isCloudModeEnabled() ? null : _activePresetId;
        if (!_selectedPresetId || _selectedPresetId === effectiveActiveId) return;
        const customMatch = _customPresets.find(p => p.id === _selectedPresetId) || null;
        closeModelPanel();
        if (_onApplyModel) _onApplyModel(_selectedPresetId, customMatch);
    });

    document.querySelectorAll('.model-tab').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('#modelFilters .filter-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            _activeFilter = chip.dataset.filter || 'all';
            try { safeLocalStorage.setItem(STORAGE_MODEL_FILTER, _activeFilter); } catch (_) {}
            document.querySelectorAll('#modelFilters .filter-chip').forEach(c => {
                c.classList.toggle('active', c === chip);
            });
            renderModelListOnly();
        });
    });

    // Custom HF Model Form
    const loadCustomBtn = document.getElementById('loadCustomModelBtn');
    const customInput = document.getElementById('customModelInput');
    const customBackend = document.getElementById('customModelBackend');
    const customDtype = document.getElementById('customModelDtype');
    const customLabel = document.getElementById('customModelLabel');
    const customErr = document.getElementById('customModelError');

    loadCustomBtn?.addEventListener('click', () => {
        const preset = buildCustomPreset({
            repoId: customInput?.value || '',
            backend: customBackend?.value || 'webgpu',
            dtype: customDtype?.value || 'q4f16',
            label: customLabel?.value || ''
        });
        if (!preset) {
            if (customErr) {
                customErr.hidden = false;
                customErr.textContent = 'Enter a valid Hugging Face repo (owner/repo) or URL.';
            }
            return;
        }
        if (customErr) customErr.hidden = true;
        _customPresets = [preset, ..._customPresets.filter(p => p.id !== preset.id)];
        safeWriteJson(STORAGE_CUSTOM_MODELS, _customPresets);
        _selectedPresetId = preset.id;
        renderSavedCustomList();
        renderModelListOnly();
        closeModelPanel();
        if (_onApplyModel) _onApplyModel(preset.id, preset);
    });

    // BYOK Cloud API Form
    const providerSel = document.getElementById('byokProviderSelect');
    const baseUrlInput = document.getElementById('byokBaseUrlInput');
    const modelInput = document.getElementById('byokModelInput');
    const apiKeyInput = document.getElementById('byokApiKeyInput');
    const toggleKeyBtn = document.getElementById('toggleApiKeyVisBtn');
    const enableCloudBtn = document.getElementById('enableCloudApiBtn');
    const disableCloudBtn = document.getElementById('disableCloudApiBtn');
    const byokMsg = document.getElementById('byokStatusMsg');

    const savedCloud = getSavedCloudConfig();
    if (savedCloud) {
        if (providerSel && savedCloud.provider) providerSel.value = savedCloud.provider;
        if (baseUrlInput && savedCloud.baseUrl) baseUrlInput.value = savedCloud.baseUrl;
        if (modelInput && savedCloud.model) modelInput.value = savedCloud.model;
        if (apiKeyInput && savedCloud.apiKey) apiKeyInput.value = savedCloud.apiKey;
    } else if (providerSel) {
        const tpl = getProviderTemplate(providerSel.value);
        if (baseUrlInput) baseUrlInput.value = tpl.baseUrl;
        if (modelInput) modelInput.value = tpl.defaultModel;
    }

    providerSel?.addEventListener('change', () => {
        const tpl = getProviderTemplate(providerSel.value);
        if (baseUrlInput) baseUrlInput.value = tpl.baseUrl;
        if (modelInput) modelInput.value = tpl.defaultModel;
    });

    toggleKeyBtn?.addEventListener('click', () => {
        if (!apiKeyInput) return;
        const hidden = apiKeyInput.type === 'password';
        apiKeyInput.type = hidden ? 'text' : 'password';
        toggleKeyBtn.textContent = hidden ? 'Hide' : 'Show';
    });

    enableCloudBtn?.addEventListener('click', () => {
        const provider = providerSel?.value || 'openai';
        const baseUrl = (baseUrlInput?.value || '').trim();
        const model = (modelInput?.value || '').trim();
        const apiKey = (apiKeyInput?.value || '').trim();
        if (!baseUrl || !model || !apiKey) {
            if (byokMsg) {
                byokMsg.hidden = false;
                byokMsg.textContent = 'Please provide Base URL, Model ID, and API Key.';
            }
            return;
        }
        const cfg = { enabled: true, provider, baseUrl, model, apiKey };
        safeWriteJson(STORAGE_BYOK_CONFIG, cfg);
        if (byokMsg) {
            byokMsg.hidden = false;
            byokMsg.textContent = `Cloud API enabled (${model}).`;
        }
        closeModelPanel();
        if (_onApplyCloud) _onApplyCloud(cfg);
    });

    disableCloudBtn?.addEventListener('click', () => {
        const prev = getSavedCloudConfig() || {};
        const nextCfg = { ...prev, enabled: false };
        safeWriteJson(STORAGE_BYOK_CONFIG, nextCfg);
        if (byokMsg) {
            byokMsg.hidden = false;
            byokMsg.textContent = 'Switched back to private on-device AI.';
        }
        closeModelPanel();
        if (_onDisableCloud) _onDisableCloud();
    });

    renderSavedCustomList();
}

let _modelPanelReturnFocus = null;

let _hwDetectPromise = null;

async function ensureHardwareDetected() {
    if (_gpuInfo && _wasmCaps) return;
    if (_hwDetectPromise) return _hwDetectPromise;
    _hwDetectPromise = (async () => {
        try {
            const [gpuInfo, wasmCaps] = await Promise.all([detectGpu(), detectWasmCapabilities()]);
            if (!_gpuInfo) _gpuInfo = gpuInfo;
            if (!_wasmCaps) _wasmCaps = wasmCaps;
            _deviceRamGB = getDeviceRamGB();
            renderModelPanel();
        } catch (_) {}
    })();
    try {
        await _hwDetectPromise;
    } finally {
        _hwDetectPromise = null;
    }
}

export function openModelPanel() {
    _modelPanelReturnFocus = document.activeElement;
    modelPanel?.classList.add('open');
    modelPanelOverlay?.classList.add('visible');
    ensureHardwareDetected();
    refreshCacheStatus();
    renderSavedCustomList();
    requestAnimationFrame(() => {
        const first = modelPanel?.querySelector('button, [href], [tabindex]:not([tabindex="-1"])');
        (first || modelPanelClose)?.focus();
    });
}

export function closeModelPanel() {
    modelPanel?.classList.remove('open');
    modelPanelOverlay?.classList.remove('visible');
    if (_modelPanelReturnFocus && typeof _modelPanelReturnFocus.focus === 'function') {
        _modelPanelReturnFocus.focus();
    }
    _modelPanelReturnFocus = null;
}

export function updateModelInfo(data) {
    if (data.gpuInfo !== undefined) _gpuInfo = data.gpuInfo;
    if (data.wasmCaps !== undefined) _wasmCaps = data.wasmCaps;
    if (data.presets !== undefined) _presets = data.presets;
    if (data.ramGB !== undefined) _deviceRamGB = data.ramGB;
    if (data.activePresetId !== undefined) _activePresetId = data.activePresetId;
    if (data.selectedPresetId !== undefined) _selectedPresetId = data.selectedPresetId;
    renderModelPanel();
}

function escapeHtmlAttr(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderSavedCustomList() {
    const container = document.getElementById('savedCustomList');
    if (!container) return;
    container.innerHTML = '';
    if (!_customPresets.length) return;

    const title = document.createElement('div');
    title.className = 'preset-group-title';
    title.textContent = '💾 Saved Custom Models';
    container.appendChild(title);

    for (const preset of _customPresets) {
        const el = document.createElement('div');
        el.className = 'preset-card';
        const isCached = _cachedRepoIds.has(preset.model);
        const safeLabel = escapeHtmlAttr(preset.label);
        const safeModel = escapeHtmlAttr(preset.model);
        el.innerHTML = `
            <div class="preset-info">
                <div class="preset-label">${safeLabel}<span class="preset-custom-badge">CUSTOM</span>${isCached ? '<span class="preset-cached-badge">⚡ Cached</span>' : ''}</div>
                <div class="preset-tags">${safeModel} · ${escapeHtmlAttr(preset.backend.toUpperCase())} · ${escapeHtmlAttr(preset.dtype.toUpperCase())}</div>
            </div>
            <button type="button" class="preset-purge-btn">Remove</button>
        `;
        el.querySelector('.preset-purge-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            _customPresets = _customPresets.filter(p => p.id !== preset.id);
            safeWriteJson(STORAGE_CUSTOM_MODELS, _customPresets);
            renderSavedCustomList();
            renderModelListOnly();
        });
        el.addEventListener('click', () => {
            _selectedPresetId = preset.id;
            closeModelPanel();
            if (_onApplyModel) _onApplyModel(preset.id, preset);
        });
        container.appendChild(el);
    }
}

export function renderModelPanel() {
    const card = document.getElementById('gpuStatusCard');
    const icon = document.getElementById('gpuStatusIcon');
    const title = document.getElementById('gpuStatusTitle');
    const detail = document.getElementById('gpuStatusDetail');
    const badge = document.getElementById('gpuStatusBadge');

    if (_gpuInfo && card) {
        const { hasGpu, vendor, maxStorageMB, reason, isFallback, isIntegrated } = _gpuInfo;

        if (isCloudModeEnabled()) {
            card.className = 'gpu-status-card gpu-ok';
            if (icon) icon.textContent = '☁️';
            if (title) title.textContent = 'Cloud API Active';
            if (badge) badge.textContent = 'CLOUD';
        } else if (hasGpu && isIntegrated) {
            card.className = 'gpu-status-card gpu-warn';
            if (icon) icon.textContent = '⚡';
            if (title) title.textContent = 'Integrated GPU (WebGPU)';
            if (badge) badge.textContent = 'iGPU';
        } else if (hasGpu) {
            card.className = 'gpu-status-card gpu-ok';
            if (icon) icon.textContent = '🚀';
            if (title) title.textContent = 'Dedicated GPU Available';
            if (badge) badge.textContent = 'WebGPU';
        } else if (typeof navigator === 'undefined' || !navigator.gpu) {
            card.className = 'gpu-status-card gpu-none';
            if (icon) icon.textContent = '💻';
            if (title) title.textContent = 'CPU Mode (No WebGPU)';
            if (badge) badge.textContent = 'WASM';
        } else if (isFallback) {
            card.className = 'gpu-status-card gpu-warn';
            if (icon) icon.textContent = '⚠️';
            if (title) title.textContent = 'Software Adapter Only';
            if (badge) badge.textContent = 'SW ONLY';
        } else {
            card.className = 'gpu-status-card gpu-warn';
            if (icon) icon.textContent = '💻';
            if (title) title.textContent = 'CPU Fallback (WASM)';
            if (badge) badge.textContent = 'CPU';
        }

        const vendorStr = vendor ? `Vendor: ${vendor}` : 'Vendor: hidden by browser';
        const bufStr = maxStorageMB ? ` · Buffer: ${maxStorageMB.toFixed(0)} MB` : '';
        const ramStr = `RAM: ~${_deviceRamGB} GB`;
        const coreCount = _gpuInfo.cores || (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : null);
        const coreStr = coreCount ? ` · ${coreCount} cores` : '';
        if (detail) detail.textContent = `${reason}\n${vendorStr}${bufStr} · ${ramStr}${coreStr}`;
    }

    renderHardwareDetails();
    renderModelListOnly();
    refreshCacheStatus();
}

function renderModelListOnly() {
    const list = document.getElementById('modelPresetList');
    const allPresets = getAllPresets();
    if (!list || !allPresets.length) return;
    list.innerHTML = '';

    const GROUPS = [
        { key: 'custom', title: '🔗 Custom Models', filter: p => !!p.isCustom },
        { key: 'gpu', title: '⚡ GPU · WebGPU', filter: p => !p.isCustom && p.requires === 'gpu' },
        { key: 'cpu', title: '🧠 CPU · WASM', filter: p => !p.isCustom && p.requires === 'cpu' && !p.id.startsWith('lite-') },
        { key: 'lite', title: '🪶 Lite · Constrained', filter: p => !p.isCustom && p.id.startsWith('lite-') },
    ];

    let totalRendered = 0;

    GROUPS.forEach(group => {
        const presets = allPresets.filter(p => {
            if (!group.filter(p)) return false;
            const isCached = _cachedPresetIds.has(p.id);
            if (_activeFilter === 'cached') return isCached;
            if (_activeFilter === 'gpu') return p.requires === 'gpu';
            if (_activeFilter === 'cpu') return p.requires === 'cpu';
            return true;
        });
        if (!presets.length) return;

        const divider = document.createElement('div');
        divider.className = 'preset-group-title';
        divider.textContent = group.title;
        list.appendChild(divider);

        presets.forEach(preset => {
            totalRendered++;
            const effectiveActiveId = isCloudModeEnabled() ? null : _activePresetId;
            const isRunning = preset.id === effectiveActiveId;
            const isSelected = preset.id === _selectedPresetId;
            const isCached = _cachedPresetIds.has(preset.id);

            let pillClass = 'pill-cpu';
            let pillText = 'CPU';
            if (preset.requires === 'gpu') { pillClass = 'pill-gpu'; pillText = 'GPU'; }
            if (preset.id.startsWith('lite-')) { pillClass = 'pill-lite'; pillText = 'LITE'; }
            if (isRunning) { pillClass = 'pill-active'; pillText = 'ACTIVE'; }

            const sizeStr = preset.sizeMB
                ? preset.sizeMB >= 1000
                    ? `${(preset.sizeMB / 1024).toFixed(1)} GB`
                    : `${preset.sizeMB} MB`
                : 'Custom';
            const ramStr = preset.ram ? `${preset.ram} RAM` : '';
            const metaStr = [(preset.dtype || 'q4').toUpperCase(), sizeStr, ramStr].filter(Boolean).join(' · ');
            const autoTag = preset.autoSelect !== false && !preset.isCustom ? ' <span class="preset-auto-tag">AUTO</span>' : '';
            const cacheBadge = isCached ? ' <span class="preset-cached-badge">⚡ Cached</span>' : '';
            const customBadge = preset.isCustom ? ' <span class="preset-custom-badge">HF</span>' : '';

            const el = document.createElement('div');
            el.className = [
                'preset-card',
                isSelected && !isRunning ? 'preset-selected' : '',
                isRunning ? 'preset-active-running' : '',
            ].filter(Boolean).join(' ');
            el.dataset.presetId = preset.id;
            el.setAttribute('role', 'button');
            el.tabIndex = 0;
            el.setAttribute('aria-label', `${preset.label}${isCached ? ' (cached)' : ''}${isRunning ? ' (currently active)' : ''}`);
            el.setAttribute('aria-pressed', isSelected || isRunning ? 'true' : 'false');

            el.innerHTML = `
            <div class="preset-info">
                <div class="preset-label">${escapeHtmlAttr(preset.label)}${autoTag}${customBadge}${cacheBadge}</div>
                <div class="preset-tags">${escapeHtmlAttr(metaStr)}</div>
            </div>
            ${isCached && !isRunning ? '<button type="button" class="preset-purge-btn" title="Delete cached weights">Clear</button>' : ''}
            <span class="preset-pill ${pillClass}">${pillText}</span>
            <div class="preset-check"></div>`;

            el.querySelector('.preset-purge-btn')?.addEventListener('click', (e) => {
                e.stopPropagation();
                purgeModelCache(preset.model);
            });

            el.addEventListener('click', () => selectPreset(preset.id));
            el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectPreset(preset.id);
                }
            });
            list.appendChild(el);
        });
    });

    if (totalRendered === 0) {
        const empty = document.createElement('div');
        empty.className = 'preset-placeholder';
        empty.textContent = _activeFilter === 'cached'
            ? 'No models cached in this browser yet. Load any model to cache it offline.'
            : 'No models match the selected filter.';
        list.appendChild(empty);
    }

    const effectiveActiveId = isCloudModeEnabled() ? null : _activePresetId;
    if (applyModelBtn) applyModelBtn.disabled = (!_selectedPresetId || _selectedPresetId === effectiveActiveId);
}

export function selectPreset(id) {
    _selectedPresetId = id;
    const effectiveActiveId = isCloudModeEnabled() ? null : _activePresetId;
    document.querySelectorAll('.preset-card').forEach(el => {
        const elId = el.dataset.presetId;
        el.classList.toggle('preset-selected', elId === id && elId !== effectiveActiveId);
        el.classList.toggle('preset-active-running', elId === effectiveActiveId);
    });
    if (applyModelBtn) applyModelBtn.disabled = (id === effectiveActiveId);
}

export function refreshPresetCards() {
    if (document.getElementById('modelPresetList')) {
        renderModelPanel();
    }
}

export function renderHardwareDetails() {
    const hwDetails = document.getElementById('hwDetails');
    if (!hwDetails) return;

    if (_wasmCaps) {
        const capMap = {
            capMem64: _wasmCaps.memory64,
            capSimd: _wasmCaps.simd,
            capThreads: _wasmCaps.threads,
            capBulk: _wasmCaps.bulkMemory,
            capMulti: _wasmCaps.multiValue,
            capExceptions: _wasmCaps.exceptions,
            capGc: _wasmCaps.gc
        };
        for (const [id, ok] of Object.entries(capMap)) {
            const el = document.getElementById(id);
            if (el) {
                el.classList.toggle('hw-cap-ok', !!ok);
                el.setAttribute('aria-label', `${el.textContent}: ${ok ? 'Supported' : 'Not supported'}`);
            }
        }
    }

    if (_gpuInfo) {
        const vEl = document.getElementById('hwGpuVendor');
        const aEl = document.getElementById('hwGpuArch');
        const dEl = document.getElementById('hwGpuDevice');
        const bEl = document.getElementById('hwGpuBuffer');
        const sEl = document.getElementById('hwGpuStorage');

        if (vEl) vEl.textContent = _gpuInfo.vendor || (_gpuInfo.hasGpu ? 'Generic / Hidden' : 'None');
        if (aEl) aEl.textContent = _gpuInfo.architecture || '—';
        const devOrDesc = _gpuInfo.device || _gpuInfo.description;
        if (dEl) dEl.textContent = devOrDesc || '—';
        if (bEl) bEl.textContent = _gpuInfo.maxBufferMB ? `${_gpuInfo.maxBufferMB.toFixed(0)} MB` : '—';
        if (sEl) sEl.textContent = _gpuInfo.maxStorageMB ? `${_gpuInfo.maxStorageMB.toFixed(0)} MB` : '—';

        const b = _gpuInfo.browserInfo;
        const hwB = document.getElementById('hwBrowser');
        const hwE = document.getElementById('hwEngine');
        const hwR = document.getElementById('hwDeviceRam');
        const hwC = document.getElementById('hwCpuCores');
        if (hwB && b) hwB.textContent = b.browser !== 'Unknown' ? `${b.browser} ${b.version}`.trim() : '—';
        if (hwE && b) hwE.textContent = b.engine !== 'Unknown' ? b.engine : '—';
        if (hwR) hwR.textContent = _deviceRamGB ? `~${_deviceRamGB} GB` : '—';
        const coreCount = _gpuInfo.cores || (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : null);
        if (hwC) hwC.textContent = coreCount ? `${coreCount} logical` : '—';
    }
}
