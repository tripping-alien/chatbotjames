// Run with: node tests/test-model-panel-options.js
import fs from 'node:fs';
import {
    normalizeHuggingFaceModelInput,
    buildCustomPreset,
    parseCachedRepoId,
    extractCachedModelsFromUrls,
    getProviderTemplate
} from '../core/model-config-utils.js';
import { MODEL_PRESETS } from '../workers/worker-presets.js';

let failed = 0;
const check = (name, cond, extra = '') => {
    if (cond) console.log(`PASS: ${name}`);
    else { console.error(`FAIL: ${name} ${extra}`); failed++; }
};

// HuggingFace model link normalization
check('owner/repo accepted', normalizeHuggingFaceModelInput('onnx-community/Qwen2.5-3B-Instruct') === 'onnx-community/Qwen2.5-3B-Instruct');
check('full huggingface URL normalized', normalizeHuggingFaceModelInput('https://huggingface.co/onnx-community/Qwen2.5-3B-Instruct/tree/main') === 'onnx-community/Qwen2.5-3B-Instruct');
check('hf.co short URL normalized', normalizeHuggingFaceModelInput('https://hf.co/HuggingFaceTB/SmolLM2-1.7B-Instruct?download=true') === 'HuggingFaceTB/SmolLM2-1.7B-Instruct');
check('invalid single token rejected', normalizeHuggingFaceModelInput('just-a-name') === null);
check('empty input rejected', normalizeHuggingFaceModelInput('   ') === null);

// Custom preset building
const custom = buildCustomPreset({ repoId: 'https://huggingface.co/onnx-community/Phi-4-mini-onnx', backend: 'webgpu', dtype: 'q4f16', label: 'My Phi 4' });
check('custom preset normalized model', custom && custom.model === 'onnx-community/Phi-4-mini-onnx');
check('custom preset sets label and custom flag', custom && custom.label === 'My Phi 4' && custom.isCustom === true);
check('custom wasm preset requires cpu', buildCustomPreset({ repoId: 'org/repo', backend: 'wasm', dtype: 'q4' })?.requires === 'cpu');

// Cache detection against Cache Storage URLs
const sampleUrls = [
    'https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/onnx/model_q4.onnx',
    'https://huggingface.co/onnx-community/Phi-4-mini-onnx/resolve/main/config.json'
];
check('parseCachedRepoId extracts repo', parseCachedRepoId(sampleUrls[0]) === 'HuggingFaceTB/SmolLM2-135M-Instruct');
const cacheMatch = extractCachedModelsFromUrls(sampleUrls, [...MODEL_PRESETS, custom]);
check('extractCachedModelsFromUrls matches preset', cacheMatch.cachedPresetIds.has('lite-smollm-135m-q4'));
check('extractCachedModelsFromUrls matches custom preset', cacheMatch.cachedPresetIds.has(custom.id));
check('uncached preset not flagged cached', !cacheMatch.cachedPresetIds.has('gpu-gemma3-4b-q4f16'));

// BYOK provider templates
check('openai template has v1 baseUrl', getProviderTemplate('openai').baseUrl.includes('openai.com'));
check('anthropic template uses anthropic format', getProviderTemplate('anthropic').format === 'anthropic');
check('gemini template provides OpenAI compat endpoint', getProviderTemplate('gemini').baseUrl.includes('generativelanguage.googleapis.com'));

// UI & CSS layout guards (prevents empty squished .hw-details box)
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
check('index.html has scrollable model-panel-scroll wrapper', html.includes('class="model-panel-scroll"'));
check('index.html has Local, Custom HF, and Own API Key tabs',
    html.includes('id="tabLocalModels"') && html.includes('id="tabCustomModel"') && html.includes('id="tabCloudApi"'));
check('style.css prevents .hw-details flex shrinking', /\.hw-details\s*\{[^}]*flex-shrink:\s*0/s.test(css));
check('style.css defines .preset-cached-badge', css.includes('.preset-cached-badge'));

// Cloud API system prompt & completion lifecycle guards
const wcSrc = fs.readFileSync(new URL('../core/worker-controller.js', import.meta.url), 'utf8');
check('worker-controller loads full systemPrompt for cloud API models', wcSrc.includes('worker-system-prompt.js'));
check('worker-controller emits onWorkerStatus complete/aborted after cloud generation',
    wcSrc.includes("this.onWorkerStatus('complete'") && wcSrc.includes("this.onWorkerStatus('aborted'"));

// Cloud API turn normalization (Gemini/Claude multi-turn guards)
const { sanitizeMessages } = await import('../core/cloud-client.js');
const normalized = sanitizeMessages([
    { role: 'system', content: 'Sys prompt' },
    { role: 'model', content: 'stray leading model' },
    { role: 'user', content: 'hi' },
    { role: 'user', content: 'second user' },
    { role: 'system', content: 'mid hint' },
    { role: 'error', content: 'Cloud API error (503)' },
    { role: 'assistant', content: 'first reply' },
    { role: 'model', content: 'trailing reply' }
]);
check('sanitizeMessages strips error entries, leading/trailing assistant turns, and ends on user',
    normalized.length === 2 && normalized[0].role === 'system' && normalized[1].role === 'user' && normalized[1].content.includes('mid hint') && !normalized[1].content.includes('503'));

console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
