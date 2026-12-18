// ─── Model Config, Hugging Face Link & Cache Utilities ────────────────────────

export const PROVIDER_TEMPLATES = {
    openai: {
        id: 'openai',
        label: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        defaultModel: 'gpt-4o-mini',
        format: 'openai'
    },
    gemini: {
        id: 'gemini',
        label: 'Google Gemini (OpenAI Compat)',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        defaultModel: 'gemini-2.5-flash',
        format: 'openai'
    },
    openrouter: {
        id: 'openrouter',
        label: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
        format: 'openai'
    },
    anthropic: {
        id: 'anthropic',
        label: 'Anthropic Claude',
        baseUrl: 'https://api.anthropic.com/v1',
        defaultModel: 'claude-sonnet-4-20250514',
        format: 'anthropic'
    },
    custom: {
        id: 'custom',
        label: 'Custom OpenAI-Compatible Endpoint',
        baseUrl: 'http://localhost:11434/v1',
        defaultModel: 'llama3.2',
        format: 'openai'
    }
};

export function getProviderTemplate(providerId) {
    return PROVIDER_TEMPLATES[providerId] || PROVIDER_TEMPLATES.openai;
}

/**
 * Normalize a Hugging Face repo ID or URL (e.g. "https://huggingface.co/owner/repo/tree/main")
 * into "owner/repo". Returns null if invalid.
 */
export function normalizeHuggingFaceModelInput(rawInput) {
    if (typeof rawInput !== 'string') return null;
    let s = rawInput.trim();
    if (!s) return null;

    s = s.replace(/^https?:\/\/(www\.)?(huggingface\.co|hf\.co)\//i, '');
    s = s.replace(/[?#].*$/, '');
    s = s.replace(/\/(tree|blob|resolve)\/.*$/i, '');
    s = s.replace(/^\/+|\/+$/g, '');

    const parts = s.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1];
    if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
    return `${owner}/${repo}`;
}

export function buildCustomPreset({ repoId, dtype = 'q4f16', backend = 'webgpu', label = '' }) {
    const normalized = normalizeHuggingFaceModelInput(repoId);
    if (!normalized) return null;
    const safeBackend = backend === 'wasm' ? 'wasm' : 'webgpu';
    const safeDtype = ['q4f16', 'q4', 'q8', 'fp16', 'fp32'].includes(dtype) ? dtype : (safeBackend === 'wasm' ? 'q4' : 'q4f16');
    const shortName = normalized.split('/').pop();
    return {
        id: `custom:${normalized}:${safeDtype}:${safeBackend}`,
        label: (label && label.trim()) ? label.trim() : shortName,
        backend: safeBackend,
        dtype: safeDtype,
        model: normalized,
        requires: safeBackend === 'wasm' ? 'cpu' : 'gpu',
        autoSelect: false,
        isCustom: true,
        params: 1.5
    };
}

/**
 * Extract "owner/repo" from a Hugging Face model URL cached in Cache Storage.
 */
export function parseCachedRepoId(url) {
    if (typeof url !== 'string') return null;
    const m = url.match(/^https?:\/\/(?:[\w.-]+\.)?(?:huggingface\.co|hf\.co)\/([^/]+\/[^/]+)\/(?:resolve|raw)\//i);
    return m ? m[1] : null;
}

const WEIGHT_FILE_RE = /\.(?:onnx|onnx_data|bin|safetensors)(?:[?#]|$)/i;

/**
 * Check whether a cached weight file URL matches a preset's quantization dtype.
 */
export function doesWeightUrlMatchDtype(url, dtype = 'q4') {
    if (typeof url !== 'string' || !WEIGHT_FILE_RE.test(url)) return false;
    const clean = url.split(/[?#]/)[0].toLowerCase();
    const d = String(dtype || 'q4').toLowerCase();
    if (d === 'q4f16') return /_q4f16(?:[_.]|$)/.test(clean);
    if (d === 'q4') return /_q4(?!f16)(?:[_.]|$)/.test(clean);
    if (d === 'q8') return /(?:_q8|_quantized|_int8|_uint8)(?:[_.]|$)/.test(clean);
    if (d === 'fp16') return /_fp16(?:[_.]|$)/.test(clean);
    if (d === 'fp32') return /\/model(?:\.onnx(?:_data)?|\.safetensors|\.bin)$/i.test(clean);
    return clean.includes(`_${d}`);
}

/**
 * Match cached request URLs from JAMES-model-cache-v3 against presets & custom models.
 */
export function extractCachedModelsFromUrls(urls, presets = []) {
    const cachedRepoIds = new Set();
    const cachedPresetIds = new Set();
    if (!Array.isArray(urls)) return { cachedRepoIds, cachedPresetIds };

    const repoUrls = new Map();
    const repoHasWeights = new Set();

    for (const u of urls) {
        if (typeof u !== 'string') continue;
        const parsedRepo = parseCachedRepoId(u);
        if (parsedRepo) {
            cachedRepoIds.add(parsedRepo);
            if (!repoUrls.has(parsedRepo)) repoUrls.set(parsedRepo, []);
            repoUrls.get(parsedRepo).push(u);
            if (WEIGHT_FILE_RE.test(u)) repoHasWeights.add(parsedRepo);
        }
        for (const p of presets) {
            if (p && p.model && u.includes(p.model)) {
                cachedRepoIds.add(p.model);
                if (!repoUrls.has(p.model)) repoUrls.set(p.model, []);
                repoUrls.get(p.model).push(u);
                if (WEIGHT_FILE_RE.test(u)) repoHasWeights.add(p.model);
            }
        }
    }

    for (const p of presets) {
        if (!p || !p.model) continue;
        const matchedUrls = repoUrls.get(p.model);
        if (!matchedUrls || matchedUrls.length === 0) continue;
        if (repoHasWeights.has(p.model)) {
            if (matchedUrls.some(u => doesWeightUrlMatchDtype(u, p.dtype))) {
                cachedPresetIds.add(p.id);
            }
        } else if (p.isCustom) {
            cachedPresetIds.add(p.id);
        }
    }

    return { cachedRepoIds, cachedPresetIds };
}
