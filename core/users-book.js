// ─── User's Book: cmd-notepad style personalization memory (Web + Android Bridge) ───

export function formatBookLines(notes) {
    if (!Array.isArray(notes) || notes.length === 0) return '';
    return notes
        .map(n => String(n?.text ?? '').trim())
        .filter(Boolean)
        .join('\n');
}

export function resolveNoteTarget(notes, params = {}) {
    const list = Array.isArray(notes) ? notes : [];
    if (list.length === 0) return null;

    if (params?.id != null && String(params.id).trim() !== '') {
        const targetId = String(params.id).trim();
        const found = list.find(n => String(n?.id) === targetId);
        if (found) return found;
    }

    const rawIdx = params?.index ?? params?.line ?? params?.number;
    if (rawIdx != null && rawIdx !== '') {
        const idx = parseInt(rawIdx, 10);
        if (Number.isFinite(idx) && idx >= 1 && idx <= list.length) {
            return list[idx - 1];
        }
    }

    const q = String(params?.query ?? params?.match ?? params?.old_note ?? '').trim().toLowerCase();
    if (q) {
        const exact = list.find(n => String(n?.text ?? '').trim().toLowerCase() === q);
        if (exact) return exact;
        const partial = list.find(n => String(n?.text ?? '').toLowerCase().includes(q));
        if (partial) return partial;
    }

    return null;
}

export function parseBookLines(rawText, existingNotes = []) {
    const lines = String(rawText ?? '')
        .split(/\r?\n/)
        .map(line => line.replace(/^\s*[-*•]\s+/, '').trim())
        .filter(Boolean);

    const existingByText = new Map();
    for (const n of (Array.isArray(existingNotes) ? existingNotes : [])) {
        const key = String(n?.text ?? '').trim();
        if (key && !existingByText.has(key)) {
            existingByText.set(key, n);
        }
    }

    const now = Date.now();
    const seen = new Set();
    const result = [];
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        const dedupKey = text.toLowerCase();
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        const prev = existingByText.get(text);
        const id = prev?.id || (typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `book-${now}-${i}-${Math.random().toString(36).slice(2, 6)}`);
        result.push({
            id,
            text,
            timestamp: prev?.timestamp || (now + i)
        });
    }
    return result;
}

export function parseImportedBook(rawText, existingNotes = []) {
    const cleanedLines = String(rawText ?? '')
        .split(/\r?\n/)
        .filter((line, idx) => {
            const trimmed = line.trim();
            if (idx === 0 && /^#\s*JAMES AI/i.test(trimmed)) return false;
            if (trimmed === '(empty)') return false;
            return true;
        })
        .join('\n');
    const existingText = formatBookLines(existingNotes);
    const mergedText = existingText ? `${existingText}\n${cleanedLines}` : cleanedLines;
    return parseBookLines(mergedText, existingNotes);
}

export function runBookCommand(rawInput) {
    const input = String(rawInput ?? '').trim();
    if (!input) return { action: 'noop', output: '' };
    const spaceIdx = input.indexOf(' ');
    const cmd = (spaceIdx === -1 ? input : input.slice(0, spaceIdx)).toLowerCase();
    const arg = spaceIdx === -1 ? '' : input.slice(spaceIdx + 1).trim();

    switch (cmd) {
        case 'help':
        case '?':
            return {
                action: 'help',
                output: 'CMDS: help | ls | add <text> | find <q> | del <#> | edit | list | export | import | clear | exit'
            };
        case 'ls':
        case 'dir':
            return { action: 'list', filter: '', output: 'LISTING ENTRIES…' };
        case 'add':
        case 'new':
            if (!arg) return { action: 'error', output: 'USAGE: add <memory note>' };
            return { action: 'add', text: arg, output: `ADDED: ${arg}` };
        case 'find':
        case 'search':
        case 'grep':
            return { action: 'find', query: arg, output: arg ? `FILTER: "${arg}"` : 'FILTER CLEARED' };
        case 'del':
        case 'rm':
        case 'delete': {
            const idx = parseInt(arg, 10);
            if (!Number.isFinite(idx) || idx < 1) {
                return { action: 'error', output: 'USAGE: del <entry #>' };
            }
            return { action: 'delete', index: idx - 1, output: `DELETING #${idx}…` };
        }
        case 'edit':
        case 'notepad':
            return { action: 'mode', mode: 'notepad', output: 'MODE: NOTEPAD EDITOR (Ctrl+S to save)' };
        case 'list':
        case 'view':
            return { action: 'mode', mode: 'list', output: 'MODE: ENTRY LIST' };
        case 'export':
        case 'backup':
            return { action: 'export', output: 'EXPORTING USERS-BOOK.TXT…' };
        case 'import':
        case 'restore':
            return { action: 'import', output: 'SELECT USERS-BOOK.TXT…' };
        case 'clear':
        case 'cls':
            return { action: 'clear', output: '' };
        case 'exit':
        case 'quit':
            return { action: 'close', output: '' };
        default:
            return { action: 'error', output: `UNKNOWN CMD "${cmd}". Type "help".` };
    }
}

export function hasAndroidBookBridge() {
    return typeof window !== 'undefined'
        && !!window.AndroidBridge
        && typeof window.AndroidBridge.saveUserBook === 'function'
        && typeof window.AndroidBridge.loadUserBook === 'function';
}

export function syncBookToAndroid(notes) {
    if (!hasAndroidBookBridge()) return false;
    try {
        return !!window.AndroidBridge.saveUserBook(JSON.stringify(Array.isArray(notes) ? notes : []));
    } catch (_) {
        return false;
    }
}

export function loadBookFromAndroid() {
    if (!hasAndroidBookBridge()) return [];
    try {
        const raw = window.AndroidBridge.loadUserBook();
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(n => n && typeof n.text === 'string' && n.text.trim());
    } catch (_) {
        return [];
    }
}

let _state = {
    notes: [],
    mode: 'list',
    filter: '',
    dirty: false,
    onReplaceAll: null,
    onAddNote: null,
    onDeleteNote: null,
    onClearAll: null,
    onClose: null,
    formatTime: (ts) => ts ? new Date(ts).toLocaleDateString() : ''
};

function _setStatus(msg, isError = false) {
    const statusEl = document.getElementById('bookStatusText');
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle('book-status-error', isError);
}

function _updateMeta() {
    const countEl = document.getElementById('bookMetaCount');
    const bridgeEl = document.getElementById('bookBridgeBadge');
    const text = formatBookLines(_state.notes);
    if (countEl) {
        countEl.textContent = `${_state.notes.length} ${_state.notes.length === 1 ? 'ENTRY' : 'ENTRIES'} · ${text.length}B${_state.dirty ? ' *' : ''}`;
    }
    if (bridgeEl) {
        bridgeEl.textContent = hasAndroidBookBridge() ? 'ANDROID SYNC' : 'LOCAL ENCRYPTED';
        bridgeEl.classList.toggle('book-badge-android', hasAndroidBookBridge());
    }
}

function _syncModeUI() {
    const listView = document.getElementById('notesList');
    const editorWrap = document.getElementById('bookEditorWrap');
    const modeListBtn = document.getElementById('bookModeListBtn');
    const modeEditBtn = document.getElementById('bookModeEditBtn');
    const saveBtn = document.getElementById('bookSaveBtn');

    const isNotepad = _state.mode === 'notepad';
    if (listView) listView.hidden = isNotepad;
    if (editorWrap) editorWrap.hidden = !isNotepad;
    if (modeListBtn) {
        modeListBtn.classList.toggle('active', !isNotepad);
        modeListBtn.setAttribute('aria-pressed', !isNotepad ? 'true' : 'false');
    }
    if (modeEditBtn) {
        modeEditBtn.classList.toggle('active', isNotepad);
        modeEditBtn.setAttribute('aria-pressed', isNotepad ? 'true' : 'false');
    }
    if (saveBtn) saveBtn.hidden = !isNotepad;
}

function _renderList() {
    const notesList = document.getElementById('notesList');
    if (!notesList) return;
    const q = _state.filter.trim().toLowerCase();
    const filtered = _state.notes
        .map((n, idx) => ({ note: n, idx: idx + 1 }))
        .filter(({ note }) => !q || String(note?.text ?? '').toLowerCase().includes(q));

    notesList.replaceChildren();
    if (_state.notes.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'notes-empty';
        empty.textContent = "User's Book is empty. Add a note below, switch to Notepad mode, or chat with JAMES.";
        notesList.appendChild(empty);
        return;
    }
    if (filtered.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'notes-empty';
        empty.textContent = `No entries match "${_state.filter}".`;
        notesList.appendChild(empty);
        return;
    }

    for (const { note, idx } of filtered) {
        const item = document.createElement('div');
        item.className = 'note-item';

        const num = document.createElement('span');
        num.className = 'book-line-num';
        num.textContent = String(idx).padStart(2, '0');

        const bodyWrap = document.createElement('div');
        bodyWrap.className = 'book-entry-body';

        const noteTextEl = document.createElement('div');
        noteTextEl.className = 'note-text';
        noteTextEl.textContent = String(note?.text ?? '');

        const timeEl = document.createElement('div');
        timeEl.className = 'book-entry-time';
        timeEl.textContent = `Saved ${_state.formatTime(note?.timestamp)}`;

        bodyWrap.append(noteTextEl, timeEl);

        const delBtn = document.createElement('button');
        delBtn.className = 'note-delete-btn';
        delBtn.type = 'button';
        delBtn.title = `Delete entry #${idx}`;
        delBtn.setAttribute('aria-label', `Delete entry ${idx}`);
        delBtn.textContent = '✕';
        delBtn.addEventListener('click', () => {
            if (_state.onDeleteNote) _state.onDeleteNote(note?.id);
        });

        item.append(num, bodyWrap, delBtn);
        notesList.appendChild(item);
    }
}

function _exportBook() {
    const content = formatBookLines(_state.notes);
    const header = `# JAMES AI — User's Book (${_state.notes.length} entries)\n\n`;
    const fullText = header + (content || '(empty)');

    if (typeof window !== 'undefined' && window.AndroidBridge && typeof window.AndroidBridge.shareUserBook === 'function') {
        try {
            if (window.AndroidBridge.shareUserBook(fullText)) {
                _setStatus('OPENED ANDROID SHARE SHEET');
                return;
            }
        } catch (_) {}
    }

    try {
        const blob = new Blob([fullText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'users-book.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        _setStatus('EXPORTED USERS-BOOK.TXT');
    } catch (_) {
        _setStatus('EXPORT FAILED', true);
    }
}

export function refreshUsersBook(notes) {
    _state.notes = Array.isArray(notes) ? notes : [];
    const btn = document.getElementById('notesBtn');
    if (btn) {
        btn.title = _state.notes.length > 0
            ? `User's Book (${_state.notes.length} memor${_state.notes.length !== 1 ? 'ies' : 'y'})`
            : "Open User's Book";
        btn.classList.toggle('notes-active', _state.notes.length > 0);
    }
    const textarea = document.getElementById('bookEditorTextarea');
    if (textarea && !_state.dirty) {
        textarea.value = formatBookLines(_state.notes);
    }
    _renderList();
    _updateMeta();
    syncBookToAndroid(_state.notes);
}

export function setupUsersBook(options = {}) {
    _state = { ..._state, ...options };

    const textarea = document.getElementById('bookEditorTextarea');
    const cmdInput = document.getElementById('bookCmdInput');
    const searchInput = document.getElementById('bookSearchInput');
    const modeListBtn = document.getElementById('bookModeListBtn');
    const modeEditBtn = document.getElementById('bookModeEditBtn');
    const saveBtn = document.getElementById('bookSaveBtn');
    const exportBtn = document.getElementById('bookExportBtn');
    const importBtn = document.getElementById('bookImportBtn');
    const importInput = document.getElementById('bookImportInput');
    const clearBtn = document.getElementById('notesClearBtn');

    const saveEditor = async () => {
        if (!textarea || !_state.onReplaceAll) return;
        const currentSig = formatBookLines(_state.notes);
        if (_state.dirty && _state.dirtyBaseSig != null && currentSig !== _state.dirtyBaseSig) {
            const overwrite = typeof window === 'undefined' || typeof window.confirm !== 'function'
                ? true
                : window.confirm("User's Book was updated elsewhere while you were editing (e.g., by AI or BOOK> commands). Click OK to overwrite with your Notepad text, or Cancel to reload the latest entries.");
            if (!overwrite) {
                textarea.value = currentSig;
                _state.dirty = false;
                _state.dirtyBaseSig = null;
                _updateMeta();
                _setStatus('RELOADED LATEST ENTRIES');
                return;
            }
        }
        const nextNotes = parseBookLines(textarea.value, _state.notes);
        _state.dirty = false;
        _state.dirtyBaseSig = null;
        await _state.onReplaceAll(nextNotes);
        _setStatus(hasAndroidBookBridge() ? 'SAVED & SYNCED TO ANDROID' : 'SAVED ENCRYPTED LOCALLY');
    };

    modeListBtn?.addEventListener('click', () => {
        _state.mode = 'list';
        _syncModeUI();
        _renderList();
        _setStatus('READY · LIST VIEW');
    });

    modeEditBtn?.addEventListener('click', () => {
        _state.mode = 'notepad';
        if (textarea && !_state.dirty) {
            textarea.value = formatBookLines(_state.notes);
        }
        _syncModeUI();
        requestAnimationFrame(() => textarea?.focus());
        _setStatus('EDIT MODE · Ctrl+S TO SAVE');
    });

    textarea?.addEventListener('input', () => {
        if (!_state.dirty) {
            _state.dirtyBaseSig = formatBookLines(_state.notes);
        }
        _state.dirty = true;
        _updateMeta();
        _setStatus('UNSAVED CHANGES');
    });

    textarea?.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveEditor();
        }
    });

    saveBtn?.addEventListener('click', saveEditor);
    exportBtn?.addEventListener('click', _exportBook);
    importBtn?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', async () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (!file || !_state.onReplaceAll) return;
        if (file.size > 262144) {
            _setStatus('FILE TOO LARGE (MAX 256 KB)', true);
            return;
        }
        try {
            const raw = await file.text();
            const prevCount = _state.notes.length;
            const merged = parseImportedBook(raw, _state.notes);
            const added = Math.max(0, merged.length - prevCount);
            _state.dirty = false;
            await _state.onReplaceAll(merged);
            _setStatus(added > 0 ? `IMPORTED ${added} NEW ${added === 1 ? 'ENTRY' : 'ENTRIES'}` : 'NO NEW ENTRIES TO IMPORT');
        } catch (_) {
            _setStatus('IMPORT FAILED', true);
        }
    });

    searchInput?.addEventListener('input', () => {
        _state.filter = searchInput.value;
        _renderList();
        _setStatus(_state.filter.trim() ? `FILTER: "${_state.filter.trim()}"` : 'READY');
    });

    cmdInput?.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const res = runBookCommand(cmdInput.value);
        cmdInput.value = '';
        if (res.action === 'noop') return;
        if (res.action === 'error' || res.action === 'help') {
            _setStatus(res.output, res.action === 'error');
            return;
        }
        if (res.action === 'list') {
            _state.filter = '';
            if (searchInput) searchInput.value = '';
            _state.mode = 'list';
            _syncModeUI();
            _renderList();
            _setStatus(`${_state.notes.length} ENTRY(IES)`);
        } else if (res.action === 'mode') {
            _state.mode = res.mode;
            if (res.mode === 'notepad' && textarea && !_state.dirty) {
                textarea.value = formatBookLines(_state.notes);
            }
            _syncModeUI();
            _renderList();
            _setStatus(res.output);
        } else if (res.action === 'find') {
            _state.filter = res.query;
            if (searchInput) searchInput.value = res.query;
            _state.mode = 'list';
            _syncModeUI();
            _renderList();
            _setStatus(res.output);
        } else if (res.action === 'add' && _state.onAddNote) {
            await _state.onAddNote(res.text);
            _setStatus(res.output);
        } else if (res.action === 'delete' && _state.onDeleteNote) {
            const target = _state.notes[res.index];
            if (!target) {
                _setStatus(`ENTRY #${res.index + 1} NOT FOUND`, true);
                return;
            }
            await _state.onDeleteNote(target.id);
            _setStatus(`DELETED #${res.index + 1}`);
        } else if (res.action === 'export') {
            _exportBook();
        } else if (res.action === 'import') {
            importInput?.click();
            _setStatus(res.output);
        } else if (res.action === 'clear' && _state.onClearAll) {
            if (confirm("Clear all entries in User's Book?")) {
                await _state.onClearAll();
                _state.dirty = false;
                _setStatus('MEMORY CLEARED');
            }
        } else if (res.action === 'close' && _state.onClose) {
            _state.onClose();
        }
    });

    clearBtn?.addEventListener('click', async () => {
        if (!_state.onClearAll) return;
        if (confirm("Clear all entries in User's Book?")) {
            await _state.onClearAll();
            _state.dirty = false;
            _setStatus('MEMORY CLEARED');
        }
    });

    _syncModeUI();
    _updateMeta();
}
