import { CONFIG } from './config.js';
import { isTtsSupported, speakText, stopSpeech } from './audio-wakelock.js';
import { marked } from 'https://esm.sh/marked@18.1.1';
import DOMPurify from 'https://esm.sh/dompurify@3.2.4';

// Lazy-load highlight.js (~900 KB) only when a message actually contains a code block
let _hljs = null;
let _hljsPromise = null;
function ensureHighlightJs() {
    if (_hljs || _hljsPromise) return;
    _hljsPromise = import('https://esm.sh/highlight.js@11.11.1')
        .then((mod) => {
            _hljs = mod?.default || mod;
            // Retroactively highlight any code blocks rendered while hljs was loading
            if (typeof document !== 'undefined' && _hljs?.highlightElement) {
                document.querySelectorAll('#chatLog pre code[data-hljs-pending="1"]').forEach((el) => {
                    el.removeAttribute('data-hljs-pending');
                    try { _hljs.highlightElement(el); } catch (_) { }
                });
            }
        })
        .catch(() => { _hljsPromise = null; });
}

// Lazy-load KaTeX only when a message actually contains LaTeX math ($...$, $$...$$, \(...\), \[...\])
let _katex = null;
let _katexPromise = null;
function ensureKatex() {
    if (_katex || _katexPromise) return;
    _katexPromise = import('https://esm.sh/katex@0.16.11')
        .then((mod) => {
            _katex = mod?.default || mod;
            if (typeof document !== 'undefined' && _katex?.renderToString) {
                document.querySelectorAll('#chatLog [data-katex-pending="1"]').forEach((el) => {
                    const tex = el.getAttribute('data-katex-tex') || '';
                    const displayMode = el.getAttribute('data-katex-display') === '1';
                    el.removeAttribute('data-katex-pending');
                    try {
                        el.innerHTML = _katex.renderToString(tex, { displayMode, throwOnError: false, trust: false });
                    } catch (_) { }
                });
            }
        })
        .catch(() => { _katexPromise = null; });
}

function renderMathToken(tex, displayMode) {
    const trimmed = String(tex ?? '').trim();
    if (!trimmed) return '';
    if (_katex?.renderToString) {
        try {
            const rendered = _katex.renderToString(trimmed, { displayMode, throwOnError: false, trust: false });
            return displayMode ? `<div class="katex-display-wrap">${rendered}</div>` : rendered;
        } catch (_) { }
    }
    ensureKatex();
    const tag = displayMode ? 'div' : 'span';
    const cls = displayMode ? 'katex-display-wrap' : 'katex-inline-wrap';
    return `<${tag} class="${cls}" data-katex-pending="1" data-katex-display="${displayMode ? '1' : '0'}" data-katex-tex="${escapeHTML(trimmed)}">${escapeHTML(trimmed)}</${tag}>`;
}

/**
 * Cross-browser clipboard write with a document.execCommand fallback.
 * navigator.clipboard requires HTTPS + focus; execCommand works everywhere
 * but is deprecated. We try the modern API first and fall back gracefully.
 */
function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).catch(() => _execCommandCopy(text));
    }
    return Promise.resolve(_execCommandCopy(text));
}
function _execCommandCopy(text) {
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
    } catch (_) { /* silent fail */ }
}

// Configure marked to use GitHub Flavored Markdown, breaks, and custom code highlighting
marked.use({
    gfm: true,
    breaks: true,
    renderer: {
        code(token, maybeLang) {
            const code = (typeof token === 'object' && token !== null) ? token.text : token;
            const lang = (typeof token === 'object' && token !== null) ? token.lang : maybeLang;
            if (!_hljs) {
                ensureHighlightJs();
                const safeLang = escapeHTML(lang || 'plaintext');
                return `<pre><code class="hljs language-${safeLang}" data-hljs-pending="1">${escapeHTML(code)}</code></pre>`;
            }
            const language = (lang && _hljs.getLanguage && _hljs.getLanguage(lang)) ? lang : 'plaintext';
            const highlighted = (_hljs.highlight ? _hljs.highlight(code, { language }).value : escapeHTML(code));
            return `<pre><code class="hljs language-${escapeHTML(language)}">${highlighted}</code></pre>`;
        }
    }
});

const RENDER_WINDOW = CONFIG.ui.renderWindowMessages;
let _renderOffset = 0;
let _chatObserver = null;
let _lastRenderTime = 0;

let _getChatHistory = () => [];
let _getIsGenerating = () => false;
let _onEditUserMsg = null;
let _onRegenerateMsg = null;
let _onAppendMsg = null;

export function setupMessageRenderer(options) {
    if (options.getChatHistory) _getChatHistory = options.getChatHistory;
    if (options.getIsGenerating) _getIsGenerating = options.getIsGenerating;
    if (options.onEditUserMsg) _onEditUserMsg = options.onEditUserMsg;
    if (options.onRegenerateMsg) _onRegenerateMsg = options.onRegenerateMsg;
    if (options.onAppendMsg) _onAppendMsg = options.onAppendMsg;
}

export function updateStatusLight(state) {
    const led = document.querySelector('.status-led');
    if (!led) return;
    led.className = state === 'idle' ? 'status-led led-idle' : 'status-led led-thinking';
}

export function escapeHTML(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatAssistantMessage(text) {
    // A corrupt/legacy history entry with a non-string content would otherwise
    // throw here and abort renderChatLog mid-loop, blanking the whole chat.
    text = String(text ?? '');

    // ── Step 1: Extract tool:run blocks BEFORE parsing ────────────────────────
    const toolBoxes = [];
    // The trailing _END terminator matters: without it "…_XYZ_1" is a prefix of
    // "…_XYZ_10" and the restore loop corrupts the 11th block onwards.
    const TOOL_PLACEHOLDER = 'TOOLBOX_PLACEHOLDER_XYZ_'; // Unique placeholder
    let processedText = text.replace(/```\s*(?:tool:run|json)?\n?([\s\S]*?)```/g, (match, code) => {
        if (!code.includes('"tool"')) return match;
        let toolName = 'Unknown';
        let paramsHtml = '';
        try {
            const parsed = JSON.parse(code.trim());
            toolName = escapeHTML(parsed.tool || parsed.name || 'Unknown');
            const params = parsed.params || parsed.parameters || parsed.args || {};
            paramsHtml = Object.entries(params).map(([k, v]) => `${escapeHTML(k)}: ${escapeHTML(String(v))}`).join('<br>');
        } catch {
            if (match.includes('tool:run')) {
                const lines = code.trim().split('\n');
                toolName = escapeHTML(lines[0] || 'Unknown');
                paramsHtml = lines.slice(1).map(l => escapeHTML(l)).join('<br>');
            } else {
                return match;
            }
        }
        const html = `<div class="tool-usage-box" style="margin: 8px 0; padding: 10px; background: rgba(0,0,0,0.2); border-left: 3px solid #3b82f6; border-radius: 4px; font-family: monospace; font-size: 0.9em;">
            <div style="color: #60a5fa; font-weight: bold; margin-bottom: 4px;">\uD83D\uDD27 Tool: ${toolName}</div>
            <div style="color: #94a3b8;">${paramsHtml}</div>
        </div>`;
        const idx = toolBoxes.push(html) - 1;
        return `\n\n${TOOL_PLACEHOLDER}${idx}_END\n\n`;
    });

    if (toolBoxes.length === 0) {
        const trimmed = processedText.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.includes('"tool"')) {
            try {
                const parsed = JSON.parse(trimmed);
                const toolName = escapeHTML(parsed.tool || parsed.name || 'Unknown');
                const params = parsed.params || parsed.parameters || parsed.args || {};
                const paramsHtml = Object.entries(params).map(([k, v]) => `${escapeHTML(k)}: ${escapeHTML(String(v))}`).join('<br>');
                const html = `<div class="tool-usage-box" style="margin: 8px 0; padding: 10px; background: rgba(0,0,0,0.2); border-left: 3px solid #3b82f6; border-radius: 4px; font-family: monospace; font-size: 0.9em;">
                    <div style="color: #60a5fa; font-weight: bold; margin-bottom: 4px;">\uD83D\uDD27 Tool: ${toolName}</div>
                    <div style="color: #94a3b8;">${paramsHtml}</div>
                </div>`;
                const idx = toolBoxes.push(html) - 1;
                processedText = `\n\n${TOOL_PLACEHOLDER}${idx}_END\n\n`;
            } catch { }
        }
    }

    // ── Step 1.5: Extract <think> blocks ─────────────────────────────────────
    const thinkBoxes = [];
    const THINK_PLACEHOLDER = 'THINKBOX_PLACEHOLDER_XYZ_';

    // Match closed <think> blocks
    processedText = processedText.replace(/<think>([\s\S]*?)<\/think>/g, (_, content) => {
        const parsedContent = DOMPurify.sanitize(marked.parse(content.trim(), { async: false }));
        const html = `<details class="think-box" style="margin: 8px 0; background: rgba(0,0,0,0.1); border-left: 3px solid #8b5cf6; padding: 8px 12px; border-radius: 4px; font-size: 0.9em;"><summary style="color: #a78bfa; font-weight: bold; cursor: pointer; user-select: none;">🤔 Thinking Process</summary><div style="margin-top: 8px; color: #94a3b8;">${parsedContent}</div></details>`;
        const idx = thinkBoxes.push(html) - 1;
        return `\n\n${THINK_PLACEHOLDER}${idx}_END\n\n`;
    });

    // Match unclosed <think> block (for streaming)
    const unclosedThinkIdx = processedText.indexOf('<think>');
    if (unclosedThinkIdx !== -1) {
        const content = processedText.substring(unclosedThinkIdx + 7);
        const parsedContent = DOMPurify.sanitize(marked.parse(content.trim(), { async: false }));
        const html = `<details class="think-box" open style="margin: 8px 0; background: rgba(0,0,0,0.1); border-left: 3px solid #8b5cf6; padding: 8px 12px; border-radius: 4px; font-size: 0.9em;"><summary style="color: #a78bfa; font-weight: bold; cursor: pointer; user-select: none;">🤔 Thinking Process...</summary><div style="margin-top: 8px; color: #94a3b8;">${parsedContent}</div></details>`;
        const idx = thinkBoxes.push(html) - 1;
        processedText = processedText.substring(0, unclosedThinkIdx) + `\n\n${THINK_PLACEHOLDER}${idx}_END\n\n`;
    }

    // ── Step 1.75: Extract LaTeX math ($$...$$, \[...\], \(...\), $...$) outside code blocks ──
    const mathBoxes = [];
    const MATH_PLACEHOLDER = 'MATHBOX_PLACEHOLDER_XYZ_';
    const codeSpans = [];
    const CODE_SPAN_PLACEHOLDER = 'CODESPAN_PLACEHOLDER_XYZ_';

    // Protect fenced & inline code so `$HOME` or `a_b` in code is never parsed as math
    processedText = processedText.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
        const idx = codeSpans.push(m) - 1;
        return `${CODE_SPAN_PLACEHOLDER}${idx}_END`;
    });

    // Display math: $$...$$ and \[...\]
    processedText = processedText.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => {
        const htmlMath = renderMathToken(a ?? b, true);
        const idx = mathBoxes.push(htmlMath) - 1;
        return `\n\n${MATH_PLACEHOLDER}${idx}_END\n\n`;
    });

    // Inline math: \(...\) and $...$ (avoid matching currency like $5, $100, or $500-$1000, and escaped \$)
    processedText = processedText.replace(/\\\((.+?)\\\)|(?<!\\)\$(?!\s)(?!\d+(?:[.,]\d+)?(?:\s|$|[.,;:!?)\-\/]))([^$\n]+?)(?<!\s)(?<!\\)\$(?![0-9])/g, (_, a, b) => {
        const htmlMath = renderMathToken(a ?? b, false);
        const idx = mathBoxes.push(htmlMath) - 1;
        return `${MATH_PLACEHOLDER}${idx}_END`;
    });

    // Restore protected code spans before marked.parse()
    codeSpans.forEach((span, i) => {
        processedText = processedText.replace(`${CODE_SPAN_PLACEHOLDER}${i}_END`, () => span);
    });

    // ── Step 2: Apply markdown formatting ────────────────────────────────────
    let html = marked.parse(processedText, { async: false });

    // ── Step 3: Restore tool blocks, think blocks & math blocks ──────────────
    toolBoxes.forEach((box, i) => {
        const token = `${TOOL_PLACEHOLDER}${i}_END`;
        html = html.replace(`<p>${token}</p>`, () => box).replace(token, () => box);
    });
    thinkBoxes.forEach((box, i) => {
        const token = `${THINK_PLACEHOLDER}${i}_END`;
        html = html.replace(`<p>${token}</p>`, () => box).replace(token, () => box);
    });
    mathBoxes.forEach((box, i) => {
        const token = `${MATH_PLACEHOLDER}${i}_END`;
        html = html.replace(`<p>${token}</p>`, () => box).replace(token, () => box);
    });
    html = DOMPurify.sanitize(html, {
        ADD_TAGS: ['details', 'summary', 'math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot', 'mtext', 'mspace', 'mtable', 'mtr', 'mtd', 'annotation', 'svg', 'path', 'line'],
        ADD_ATTR: ['open', 'data-hljs-pending', 'data-katex-pending', 'data-katex-display', 'data-katex-tex', 'aria-hidden', 'encoding', 'xmlns', 'viewBox', 'd', 'preserveAspectRatio']
    });

    return html;
}

export function appendUserMessage(text, historyIdx = -1) {
    const chatLog = document.getElementById('chatLog');
    if (!chatLog) return;
    const messageWrap = createMessageElement({ role: 'user', content: text, displayContent: text }, historyIdx);
    const gameBoardWrap = chatLog.querySelector('.game-board-wrap');
    if (gameBoardWrap) {
        chatLog.insertBefore(messageWrap, gameBoardWrap);
    } else {
        chatLog.appendChild(messageWrap);
    }
    chatLog.scrollTop = chatLog.scrollHeight;
}

window.editUserMessage = function (historyIdx) {
    if (_getIsGenerating()) return;
    if (_onEditUserMsg) _onEditUserMsg(historyIdx);
};

window.regenerateMessage = function () {
    if (_getIsGenerating()) return;
    if (_onRegenerateMsg) _onRegenerateMsg();
};

function _makeRegenButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'regen-msg-btn';
    btn.innerHTML = '🔄';
    btn.title = 'Regenerate response';
    btn.setAttribute('aria-label', 'Regenerate response');
    btn.onclick = () => window.regenerateMessage();
    return btn;
}

function _makeSpeakButton(text, isLastAssistant = false) {
    if (!isTtsSupported()) return null;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'speak-msg-btn';
    btn.style.right = isLastAssistant ? '68px' : '38px';
    btn.innerHTML = '🔊';
    btn.title = 'Read aloud';
    btn.setAttribute('aria-label', 'Read message aloud');
    btn.onclick = () => {
        if (btn.classList.contains('speaking')) {
            stopSpeech();
            btn.classList.remove('speaking');
            btn.title = 'Read aloud';
            btn.setAttribute('aria-label', 'Read message aloud');
            return;
        }
        document.querySelectorAll('.speak-msg-btn.speaking').forEach((el) => {
            el.classList.remove('speaking');
            el.title = 'Read aloud';
            el.setAttribute('aria-label', 'Read message aloud');
        });
        btn.classList.add('speaking');
        btn.title = 'Stop reading';
        btn.setAttribute('aria-label', 'Stop reading message aloud');
        const started = speakText(text, {
            force: true,
            onEnd: () => {
                btn.classList.remove('speaking');
                btn.title = 'Read aloud';
                btn.setAttribute('aria-label', 'Read message aloud');
            }
        });
        if (!started) {
            btn.classList.remove('speaking');
            btn.title = 'Read aloud';
            btn.setAttribute('aria-label', 'Read message aloud');
        }
    };
    return btn;
}

export function updateLiveBubble(text, targetId, force = false) {
    const chatLog = document.getElementById('chatLog');
    if (!chatLog) return;
    const expectedBubbleId = `bubble-${targetId}`;

    // Strict DOM invariant: sweep any stale thinking/empty bubble belonging to a different targetId
    // so two thinking indicators can NEVER appear simultaneously in #chatLog.
    chatLog.querySelectorAll('.typing-indicator').forEach(ind => {
        const hostBubble = ind.closest('.message-content');
        if (!hostBubble || hostBubble.id !== expectedBubbleId) {
            const wrap = ind.closest('.message-wrap') || ind.parentElement;
            if (wrap) wrap.remove();
        }
    });

    let bubble = document.getElementById(expectedBubbleId);

    if (!bubble) {
        // If this is the final forced render (force=true) but the bubble no longer exists in the
        // DOM (e.g. the user switched chats and renderChatLog already rebuilt for the new chat),
        // bail out — creating a new element here would insert a ghost bubble into the wrong chat.
        if (force) return;
        // Safety: only create a live bubble for the generation belonging to the visible thread.
        // Prevents a background stream timer from injecting a ghost bubble after a thread switch.
        const activeMap = window.workerController?.activeGenerations;
        const currentId = window.chatManager?.currentChatId;
        if (activeMap && currentId != null && activeMap.get(currentId) !== targetId) return;
        const messageWrap = document.createElement('div');
        messageWrap.className = 'message-wrap assistant-msg';
        bubble = document.createElement('div');
        bubble.id = `bubble-${targetId}`;
        bubble.className = 'message-content';
        messageWrap.appendChild(bubble);
        const gameBoardWrap = chatLog.querySelector('.game-board-wrap');
        if (gameBoardWrap) {
            chatLog.insertBefore(messageWrap, gameBoardWrap);
        } else {
            chatLog.appendChild(messageWrap);
        }
    }

    if (text === '...') {
        bubble.style.whiteSpace = '';
        bubble.innerHTML =
            '<div class="typing-indicator google-typing-indicator" aria-label="Thinking" role="status">' +
            '<div class="google-dots thinking-sandclock" aria-hidden="true">' +
            '<span class="google-dot dot-1"></span>' +
            '<span class="google-dot dot-2"></span>' +
            '<span class="google-dot dot-3"></span>' +
            '</div>' +
            '<span class="thinking-label">Thinking…</span>' +
            '</div>';
        chatLog.scrollTop = chatLog.scrollHeight;
        return;
    }

    const now = Date.now();
    if (!force && now - _lastRenderTime < CONFIG.ui.throttleFpsMs) {
        return; // Throttle heavy markdown regexes to ~30fps
    }
    _lastRenderTime = now;

    bubble.style.whiteSpace = '';
    bubble.innerHTML = formatAssistantMessage(text);

    // On the final render (force=true), promote the bare bubble into the full
    // assistant-msg-container structure so the copy button is added immediately
    // (without needing a renderChatLog / page refresh).
    if (force && bubble.parentElement && !bubble.parentElement.classList.contains('assistant-msg-container')) {
        const messageWrap = bubble.parentElement;
        const container = document.createElement('div');
        container.className = 'assistant-msg-container';
        container.style.position = 'relative';

        // Move bubble into container
        messageWrap.removeChild(bubble);
        container.appendChild(bubble);

        // Remove any previous regenerate buttons so only the newest final message carries it
        chatLog.querySelectorAll('.regen-msg-btn').forEach(el => el.remove());
        chatLog.querySelectorAll('.speak-msg-btn').forEach(el => { el.style.right = '38px'; });

        // Add regenerate + read aloud + copy buttons
        container.appendChild(_makeRegenButton());
        const speakBtn = _makeSpeakButton(text, true);
        if (speakBtn) container.appendChild(speakBtn);
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'copy-msg-btn';
        copyBtn.innerHTML = '📋';
        copyBtn.title = 'Copy message';
        copyBtn.setAttribute('aria-label', 'Copy message to clipboard');
        copyBtn.onclick = () => copyToClipboard(text);
        container.appendChild(copyBtn);

        messageWrap.appendChild(container);
    }

    chatLog.scrollTop = chatLog.scrollHeight;
}

export function updateLiveBubbleAppend(newChars, targetId) {
    const chatLog = document.getElementById('chatLog');
    const bubble = document.getElementById(`bubble-${targetId}`);
    if (!bubble || !chatLog) return;

    // If the typing indicator is still there, replace it with a plain text node
    if (bubble.querySelector('.typing-indicator')) {
        bubble.innerHTML = '';
        bubble.style.whiteSpace = 'pre-wrap';
    }

    // Append directly to the single text node — zero DOM node growth, no layout thrash
    const lastChild = bubble.lastChild;
    if (lastChild && lastChild.nodeType === Node.TEXT_NODE) {
        lastChild.nodeValue += newChars;
    } else {
        bubble.appendChild(document.createTextNode(newChars));
    }

    // Only force a scroll if the user is already near the bottom (avoids forced layout on every tick)
    const distFromBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight;
    if (distFromBottom < 120) chatLog.scrollTop = chatLog.scrollHeight;
}

/**
 * Switch the spinner inside an existing thinking bubble between phases
 * WITHOUT destroying the bubble or creating a new one.
 *
 * @param {number|string} targetId
 * @param {'thinking'|'tool'} phase  - 'thinking' = purple arc, 'tool' = amber arc
 * @param {string} [label]           - optional label text override
 */
export function setThinkingBubblePhase(targetId, phase, label) {
    const bubble = document.getElementById(`bubble-${targetId}`);
    if (!bubble) return;
    const dots = bubble.querySelector('.google-dots') || bubble.querySelector('.thinking-sandclock');
    const labelEl = bubble.querySelector('.thinking-label');
    if (!dots && !labelEl) return;
    if (phase === 'tool') {
        dots?.classList.add('google-dots--tool');
        dots?.classList.add('thinking-sandclock--tool');
        if (labelEl) labelEl.textContent = label || 'Running tool…';
    } else {
        dots?.classList.remove('google-dots--tool');
        dots?.classList.remove('thinking-sandclock--tool');
        if (labelEl) labelEl.textContent = label || 'Thinking…';
    }
}

export function removeThinkingBubble(targetId = null) {
    const chatLog = document.getElementById('chatLog');
    if (!chatLog) return;

    if (targetId != null) {
        const bubble = document.getElementById(`bubble-${targetId}`);
        if (bubble) {
            const isThinking = bubble.querySelector('.typing-indicator') !== null ||
                               bubble.textContent.trim() === '...' ||
                               bubble.textContent.trim() === '';
            if (isThinking) {
                const wrap = bubble.closest('.message-wrap') || bubble.parentElement;
                if (wrap) wrap.remove();
            }
        }
        return;
    }

    // Clean up any other thinking indicator animation bubbles in the chat log
    const indicators = chatLog.querySelectorAll('.typing-indicator');
    indicators.forEach(ind => {
        const wrap = ind.closest('.message-wrap') || ind.parentElement;
        if (wrap) wrap.remove();
    });

    // Also clean up any empty or ellipsis-only assistant message bubbles
    const emptyBubbles = chatLog.querySelectorAll('.assistant-msg .message-content');
    emptyBubbles.forEach(b => {
        if (b.querySelector('.typing-indicator') || b.textContent.trim() === '...' || b.textContent.trim() === '') {
            const wrap = b.closest('.message-wrap') || b.parentElement;
            if (wrap) wrap.remove();
        }
    });

    const legacyThinking = document.getElementById('thinking-bubble');
    if (legacyThinking) legacyThinking.remove();
}

export function appendErrorToChat(errorMessage) {
    const chatLog = document.getElementById('chatLog');
    if (!chatLog) return;
    const messageWrap = document.createElement('div');
    messageWrap.className = 'message-wrap assistant-msg';
    const messageContent = document.createElement('div');
    messageContent.className = 'message-content';
    messageContent.style.borderColor = '#ef4444';
    messageContent.style.color = '#dc2626';
    messageContent.textContent = `⚠️ Error: ${errorMessage}`;
    messageWrap.appendChild(messageContent);
    const gameBoardWrap = chatLog.querySelector('.game-board-wrap');
    if (gameBoardWrap) {
        chatLog.insertBefore(messageWrap, gameBoardWrap);
    } else {
        chatLog.appendChild(messageWrap);
    }
    chatLog.scrollTop = chatLog.scrollHeight;
}

export function scrollToBottom() {
    const chatContainer = document.getElementById('chatLog') || document.getElementById('chat-messages');
    if (chatContainer) {
        chatContainer.scrollTop = chatContainer.scrollHeight;
    }
}

/** Build a single message DOM element (shared by renderChatLog and loadOlderMessages). */
export function createMessageElement(msg, historyIdx = -1, isLastAssistant = false) {
    // Skip background-injected system messages entirely (used by append mode)
    if (msg.isBackground) {
        const el = document.createElement('div');
        el.style.display = 'none';
        return el;
    }
    if (msg.hidden) {
        const el = document.createElement('div');
        el.style.display = 'none';
        return el;
    }

    const messageWrap = document.createElement('div');
    if (msg.type === 'tool_result') {
        messageWrap.className = 'message-wrap tool-result-msg';
        const displayContent = String(msg.content ?? '').replace('[SYSTEM: Tool results below. Interpret them and reply naturally to the user.]\n', '');

        const details = document.createElement('details');
        details.style.cssText = 'background: rgba(0, 0, 0, 0.1); border-left: 3px solid #10b981; padding: 8px 12px; border-radius: 4px; margin: 8px 0; font-family: monospace; font-size: 0.85em; cursor: pointer; color: #94a3b8;';

        const summary = document.createElement('summary');
        summary.style.cssText = 'color: #34d399; font-weight: bold; margin-bottom: 4px; list-style: none; display: flex; align-items: center; gap: 6px; user-select: none;';
        summary.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg> <span>Tool Result (Click to expand)</span>';

        const pre = document.createElement('pre');
        pre.style.cssText = 'margin: 8px 0 0 0; white-space: pre-wrap; word-break: break-all; color: #cbd5e1; max-height: 300px; overflow-y: auto;';
        pre.textContent = displayContent;

        details.appendChild(summary);
        details.appendChild(pre);
        messageWrap.appendChild(details);
        return messageWrap;
    }
    if (msg.role === 'system') {
        messageWrap.className = 'message-wrap system-msg';
        if (msg.displayContent) {
            messageWrap.innerHTML = DOMPurify.sanitize(msg.displayContent);
        } else {
            messageWrap.style.cssText = 'text-align: center; color: #888; font-size: 12px; margin: 8px 0; font-family: monospace; opacity: 0.8;';
            messageWrap.textContent = msg.content;
        }
        return messageWrap;
    }
    if (msg.role === 'error') {
        messageWrap.className = 'message-wrap assistant-msg error-msg';
        const messageContent = document.createElement('div');
        messageContent.className = 'message-content';
        messageContent.style.color = '#dc2626';
        const raw = String(msg.content ?? '');
        messageContent.textContent = raw.startsWith('⚠️') ? raw : `⚠️ Error: ${raw}`;
        if (isLastAssistant) {
            const container = document.createElement('div');
            container.className = 'assistant-msg-container';
            container.style.position = 'relative';
            container.appendChild(messageContent);
            container.appendChild(_makeRegenButton());
            messageWrap.appendChild(container);
        } else {
            messageWrap.appendChild(messageContent);
        }
        return messageWrap;
    }
    messageWrap.className = `message-wrap ${msg.role === 'user' ? 'user-msg' : 'assistant-msg'}`;
    if (msg.type === 'game_board') {
        messageWrap.className = 'message-wrap assistant-msg game-board-wrap';
        messageWrap.style.cssText = 'align-items: center; justify-content: center; width: 100%; margin: 8px 0;';
        const messageContent = document.createElement('div');
        messageContent.className = 'message-content game-board-message live-game-view';
        messageContent.id = 'liveGameView';
        messageWrap.appendChild(messageContent);
        return messageWrap;
    }

    const messageContent = document.createElement('div');
    messageContent.className = 'message-content';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'copy-msg-btn';
    copyBtn.innerHTML = '📋';
    copyBtn.title = 'Copy message';
    copyBtn.setAttribute('aria-label', 'Copy message to clipboard');

    let textToCopy = msg.content;
    if (msg.role === 'user' && msg.displayContent) {
        textToCopy = msg.displayContent;
    } else if (msg.role === 'user') {
        const gameStateIdx = textToCopy.indexOf('\n\n[Game State]');
        if (gameStateIdx !== -1) textToCopy = textToCopy.substring(0, gameStateIdx).trim();
    }
    copyBtn.onclick = () => copyToClipboard(textToCopy);

    if (msg.role === 'assistant') {
        messageContent.innerHTML = formatAssistantMessage(msg.content);
        const container = document.createElement('div');
        container.className = 'assistant-msg-container';
        container.style.position = 'relative';
        container.appendChild(messageContent);
        if (isLastAssistant) {
            container.appendChild(_makeRegenButton());
        }
        const speakBtn = _makeSpeakButton(msg.content, isLastAssistant);
        if (speakBtn) container.appendChild(speakBtn);
        container.appendChild(copyBtn);


        messageWrap.appendChild(container);
    } else {
        if (msg.displayContent) {
            messageContent.textContent = msg.displayContent;
        } else {
            let display = msg.content;
            const gameStateIdx = display.indexOf('\n\n[Game State]');
            if (gameStateIdx !== -1) display = display.substring(0, gameStateIdx);
            messageContent.textContent = display;
        }
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'edit-msg-btn';
        editBtn.innerHTML = '\u270f\ufe0f';
        editBtn.title = 'Edit this message';
        editBtn.setAttribute('aria-label', 'Edit this message');
        editBtn.onclick = () => window.editUserMessage(historyIdx);
        const container = document.createElement('div');
        container.className = 'user-msg-container';
        container.style.position = 'relative';
        if (isLastAssistant) {
            container.appendChild(_makeRegenButton());
        }
        container.appendChild(editBtn);
        container.appendChild(copyBtn);
        container.appendChild(messageContent);
        messageWrap.appendChild(container);
    }
    return messageWrap;
}

/**
 * Renders the chat log with IntersectionObserver-driven virtual scrolling.
 * Only the most recent RENDER_WINDOW messages are in the DOM at once.
 * Scrolling to the top auto-loads older batches (20 at a time).
 */
export function renderChatLog(options = {}) {
    const chatLog = options.chatLogEl || document.getElementById('chatLog');
    if (!chatLog) return;

    if (_chatObserver) { _chatObserver.disconnect(); _chatObserver = null; }
    chatLog.innerHTML = '';

    const history = options.chatHistory || _getChatHistory();
    const displayHistory = history.filter(m => m.type !== 'game_board');
    _renderOffset = Math.max(0, displayHistory.length - RENDER_WINDOW);

    if (_renderOffset > 0) {
        const sentinel = _makeSentinel();
        chatLog.appendChild(sentinel);
        _attachSentinelObserver(chatLog, sentinel);
    }

    // Find the index of the last actionable message (assistant, error, or trailing unanswered user turn)
    // so we can attach the Regenerate button right where the user needs it.
    const sliced = displayHistory.slice(_renderOffset);
    const hasUserTurn = history.some(m => m && m.role === 'user');
    let lastActionableRelIdx = -1;
    if (hasUserTurn) {
        for (let idx = sliced.length - 1; idx >= 0; idx--) {
            const m = sliced[idx];
            if ((m.role === 'assistant' || m.role === 'error' || m.role === 'user') && !m.hidden && !m.isBackground) {
                lastActionableRelIdx = idx;
                break;
            }
        }
    }
    sliced.forEach((msg, i) => chatLog.appendChild(createMessageElement(msg, _renderOffset + i, i === lastActionableRelIdx)));

    // Render active game board at the bottom of the chat log ONLY IF a game is currently active in this memory context
    if (window.gameController && window.gameController.activeGame) {
        const gameWrap = document.createElement('div');
        gameWrap.className = 'message-wrap assistant-msg game-board-wrap';
        gameWrap.style.cssText = 'align-items: center; justify-content: center; width: 100%; margin: 12px 0 4px 0;';
        const gameContent = document.createElement('div');
        gameContent.className = 'message-content game-board-message live-game-view';
        gameContent.id = 'liveGameView';
        gameWrap.appendChild(gameContent);
        chatLog.appendChild(gameWrap);

        window.gameController.refreshGameBoardUI();
    }

    chatLog.scrollTop = chatLog.scrollHeight;
}

/** Create the "N earlier messages" banner at the top of the chat log. */
function _makeSentinel() {
    const el = document.createElement('div');
    el.id = 'chat-sentinel';
    el.className = 'chat-sentinel';
    el.textContent = `\u2191 ${_renderOffset} earlier message${_renderOffset !== 1 ? 's' : ''} — scroll up to load`;
    return el;
}

function _attachSentinelObserver(chatLog, sentinel) {
    _chatObserver = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting) window.loadOlderMessages();
    }, { root: chatLog, rootMargin: '0px', threshold: 0.1 });
    _chatObserver.observe(sentinel);
}

/** Load the next batch of older messages when the sentinel scrolls into view. */
window.loadOlderMessages = function () {
    const chatLog = document.getElementById('chatLog');
    const rawHistory = _getChatHistory();
    const history = rawHistory.filter(m => m.type !== 'game_board');
    if (!chatLog || _renderOffset === 0 || !history.length) return;

    const batchSize = Math.min(20, _renderOffset);
    const newOffset = _renderOffset - batchSize;
    const olderMsgs = history.slice(newOffset, _renderOffset);
    _renderOffset = newOffset;

    // Remove existing sentinel + observer before we mutate the DOM
    if (_chatObserver) { _chatObserver.disconnect(); _chatObserver = null; }
    document.getElementById('chat-sentinel')?.remove();

    const prevScrollHeight = chatLog.scrollHeight;
    const fragment = document.createDocumentFragment();

    if (_renderOffset > 0) {
        const newSentinel = _makeSentinel();
        fragment.appendChild(newSentinel);
    }
    olderMsgs.forEach((msg, i) => fragment.appendChild(createMessageElement(msg, newOffset + i, false)));
    chatLog.insertBefore(fragment, chatLog.firstChild);

    // Keep the user's viewport stable (no jump)
    chatLog.scrollTop = chatLog.scrollHeight - prevScrollHeight;

    // Re-attach observer if more messages remain
    if (_renderOffset > 0) {
        const newSentinel = document.getElementById('chat-sentinel');
        if (newSentinel) _attachSentinelObserver(chatLog, newSentinel);
    }
};
