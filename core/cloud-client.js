// ─── Cloud API Client (Bring Your Own API Key) ───────────────────────────────
import { getProviderTemplate } from './model-config-utils.js';

function sanitizeMessages(messages) {
    return (messages || [])
        .filter(m => m && m.role && typeof m.content === 'string')
        .map(m => ({
            role: m.role === 'model' ? 'assistant' : m.role,
            content: m.content
        }));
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

    if (format === 'anthropic') {
        const systemParts = cleanMessages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
        const convoMessages = cleanMessages.filter(m => m.role !== 'system');
        const res = await fetch(`${baseUrl}/messages`, {
            method: 'POST',
            signal,
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': cloudConfig.apiKey,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
                model: cloudConfig.model,
                max_tokens: 2048,
                stream: true,
                ...(systemParts ? { system: systemParts } : {}),
                messages: convoMessages
            })
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`Cloud API error (${res.status}): ${errText.slice(0, 200) || res.statusText}`);
        }
        return await readSseText(res, signal, (evt) => {
            if (evt?.type === 'content_block_delta' && evt?.delta?.text) {
                return evt.delta.text;
            }
            return '';
        }, onChunk);
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${cloudConfig.apiKey}`
        },
        body: JSON.stringify({
            model: cloudConfig.model,
            stream: true,
            messages: cleanMessages
        })
    });

    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Cloud API error (${res.status}): ${errText.slice(0, 200) || res.statusText}`);
    }

    return await readSseText(res, signal, (evt) => {
        return evt?.choices?.[0]?.delta?.content || evt?.choices?.[0]?.message?.content || '';
    }, onChunk);
}

async function readSseText(response, signal, extractDelta, onChunk) {
    if (!response.body) {
        const json = await response.json().catch(() => null);
        const text = json?.choices?.[0]?.message?.content || json?.content?.[0]?.text || '';
        if (onChunk && text) onChunk(text);
        return text;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';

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
            const line = rawLine.trim();
            if (!line || !line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
                const parsed = JSON.parse(payload);
                const delta = extractDelta(parsed);
                if (delta) {
                    accumulated += delta;
                    if (onChunk) onChunk(accumulated);
                }
            } catch (_) {}
        }
    }
    return accumulated;
}
