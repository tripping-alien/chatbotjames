// ─── Cloud API Client (Bring Your Own API Key) ───────────────────────────────
import { getProviderTemplate } from './model-config-utils.js';

export function sanitizeMessages(messages) {
    const systemParts = [];
    const convo = [];

    for (const raw of (messages || [])) {
        if (!raw || !raw.role || raw.role === 'error' || typeof raw.content !== 'string') continue;
        const text = raw.content.trim();
        if (!text) continue;

        const role = raw.role === 'model' ? 'assistant' : raw.role;
        if (role === 'system') {
            if (convo.length === 0) {
                systemParts.push(text);
            } else {
                // Mid-conversation system notes (e.g. game state hints) become user context
                // so Gemini/Claude never receive mid-history system roles.
                const prev = convo[convo.length - 1];
                if (prev && prev.role === 'user') {
                    prev.content = `${prev.content}\n\n${text}`;
                } else {
                    convo.push({ role: 'user', content: text });
                }
            }
            continue;
        }

        const normRole = role === 'assistant' ? 'assistant' : 'user';
        // Avoid leading assistant turns before any user message
        if (convo.length === 0 && normRole === 'assistant') continue;

        const prev = convo[convo.length - 1];
        if (prev && prev.role === normRole) {
            prev.content = `${prev.content}\n\n${text}`;
        } else {
            convo.push({ role: normRole, content: text });
        }
    }

    // Gemini / Claude reject payloads ending on an assistant/model turn
    while (convo.length > 0 && convo[convo.length - 1].role === 'assistant') {
        convo.pop();
    }

    const result = [];
    if (systemParts.length > 0) {
        result.push({ role: 'system', content: systemParts.join('\n\n') });
    }
    return result.concat(convo);
}

export async function streamCloudChat({
    cloudConfig,
    messages,
    signal,
    onChunk
}) {
    if (!cloudConfig || !cloudConfig.apiKey || !cloudConfig.model) {
        throw new Error('Cloud API key and model name are required.');
    }

    const template = getProviderTemplate(cloudConfig.provider);
    const baseUrl = (cloudConfig.baseUrl || template.baseUrl || '').replace(/\/+$/, '');
    const format = cloudConfig.provider === 'anthropic' ? 'anthropic' : 'openai';
    const cleanMessages = sanitizeMessages(messages);

    // Guard against hung cloud requests / stalled SSE streams (3m timeout)
    const timeoutController = new AbortController();
    const onExternalAbort = () => timeoutController.abort();
    if (signal) {
        if (signal.aborted) timeoutController.abort();
        else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timeoutId = setTimeout(() => timeoutController.abort(), 300000);
    const reqSignal = timeoutController.signal;

    try {
        if (format === 'anthropic') {
            const systemParts = cleanMessages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
            const convoMessages = cleanMessages.filter(m => m.role !== 'system');
            const res = await fetch(`${baseUrl}/messages`, {
                method: 'POST',
                signal: reqSignal,
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': cloudConfig.apiKey,
                    'anthropic-version': '2023-06-01',
                    'anthropic-dangerous-direct-browser-access': 'true'
                },
                body: JSON.stringify({
                    model: cloudConfig.model,
                    max_tokens: 4096,
                    stream: true,
                    ...(systemParts ? { system: systemParts } : {}),
                    messages: convoMessages
                })
            });
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new Error(`Cloud API error (${res.status}): ${errText.slice(0, 200) || res.statusText}`);
            }
            return await readSseText(res, reqSignal, (evt) => {
                if (evt?.type === 'content_block_delta' && evt?.delta?.text) {
                    return evt.delta.text;
                }
                return '';
            }, onChunk);
        }

        const res = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            signal: reqSignal,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${cloudConfig.apiKey}`
            },
            body: JSON.stringify({
                model: cloudConfig.model,
                max_tokens: 8192,
                stream: true,
                messages: cleanMessages
            })
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`Cloud API error (${res.status}): ${errText.slice(0, 200) || res.statusText}`);
        }

        return await readSseText(res, reqSignal, (evt) => {
            return evt?.choices?.[0]?.delta?.content || evt?.choices?.[0]?.message?.content || '';
        }, onChunk);
    } catch (err) {
        if (err?.name === 'AbortError' && !(signal && signal.aborted)) {
            throw new Error('Cloud API request timed out after 5 minutes. Please try again.');
        }
        throw err;
    } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
}

async function readSseText(response, signal, extractDelta, onChunk) {
    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    const isJsonOnly = contentType.includes('application/json') && !contentType.includes('text/event-stream');

    if (!response.body || isJsonOnly) {
        const json = await response.json().catch(() => null);
        if (json?.error) {
            const msg = typeof json.error === 'string'
                ? json.error
                : (json.error?.message || JSON.stringify(json.error));
            throw new Error(`Cloud API error: ${msg}`);
        }
        const text = json?.choices?.[0]?.message?.content || json?.content?.[0]?.text || '';
        if (onChunk && text) onChunk(text);
        return text;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    let currentEvent = '';

    const processLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line) {
            currentEvent = '';
            return;
        }
        if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim().toLowerCase();
            return;
        }
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let parsed = null;
        try {
            parsed = JSON.parse(payload);
        } catch (_) {
            if (currentEvent === 'error') {
                throw new Error(`Cloud API stream error: ${payload}`);
            }
            return;
        }
        if (currentEvent === 'error' || parsed?.type === 'error' || parsed?.error) {
            const errObj = parsed?.error ?? parsed;
            const msg = typeof errObj === 'string'
                ? errObj
                : (errObj?.message || JSON.stringify(errObj));
            throw new Error(`Cloud API stream error: ${msg}`);
        }
        const delta = extractDelta(parsed);
        if (delta) {
            accumulated += delta;
            if (onChunk) onChunk(accumulated);
        }
    };

    while (true) {
        if (signal?.aborted) {
            try { await reader.cancel(); } catch (_) {}
            throw new DOMException('Aborted', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const rawLine of lines) {
            processLine(rawLine);
        }
    }

    // Flush any remaining UTF-8 bytes and trailing SSE line without a final newline
    buffer += decoder.decode();
    if (buffer.trim()) {
        for (const rawLine of buffer.split(/\r?\n/)) {
            processLine(rawLine);
        }
    }
    return accumulated;
}
