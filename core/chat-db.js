// ─── IndexedDB Chat + Notes Storage ──────────────────────────────────────────
// All data is encrypted at rest using AES-256-GCM via crypto-utils.js.
// Callers see plain JS objects; encryption/decryption is fully transparent.

import { initEncryption, encryptObject, decryptObject } from './crypto-utils.js';
import { openDB } from 'https://esm.sh/idb@8.0.4';
const _configCache = new Map();

export const safeLocalStorage = {
    getItem(key) {
        if (_configCache.has(key)) return _configCache.get(key);
        try {
            return localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    },
    setItem(key, val) {
        _configCache.set(key, val);
        openChatDB().then(db => db.put(IDB_CONFIG_STORE, val, key)).catch(()=>{});
        try { localStorage.setItem(key, val); } catch (e) {}
    },
    removeItem(key) {
        _configCache.delete(key);
        openChatDB().then(db => db.delete(IDB_CONFIG_STORE, key)).catch(()=>{});
        try { localStorage.removeItem(key); } catch (e) {}
    }
};

// Initialize the memory cache from IDB on app startup
export async function initConfigCache() {
    try {
        const db = await openChatDB();

        // Migrate all existing configuration from localStorage to IDB.
        // Guard length access too: restricted/private contexts can throw SecurityError on localStorage.length.
        let lsLen = 0;
        try { lsLen = localStorage.length; } catch (_lenErr) { lsLen = 0; }
        for (let i = 0; i < lsLen; i++) {
            try {
                const key = localStorage.key(i);
                if (key && (key.startsWith('james-') || key.startsWith('chatbot-'))) {
                    const val = localStorage.getItem(key);
                    const existing = await db.get(IDB_CONFIG_STORE, key);
                    if (existing === undefined && val !== null) {
                        await db.put(IDB_CONFIG_STORE, val, key);
                    }
                }
            } catch (_itemErr) { /* skip inaccessible key (e.g. Firefox Private Mode) */ }
        }

        const keys = await db.getAllKeys(IDB_CONFIG_STORE);
        for (const k of keys) {
            _configCache.set(k, await db.get(IDB_CONFIG_STORE, k));
        }
    } catch (e) {
        console.warn('Failed to init config cache from IDB', e);
    }
}

const IDB_NAME        = 'james-chats-db';
const IDB_STORE       = 'chats';
const IDB_NOTES_STORE = 'user-notes';
const IDB_CONFIG_STORE= 'config';
let _idbPromise = null;

const _chatWriteQueues = new Map();
const _noteWriteQueues = new Map();

export async function openChatDB() {
    if (!_idbPromise) {
        _idbPromise = (async () => {
            let targetVersion = 3;
            try {
                if (typeof indexedDB !== 'undefined' && indexedDB.databases) {
                    const dbs = await indexedDB.databases();
                    const existing = dbs.find(d => d.name === IDB_NAME);
                    if (existing && existing.version && existing.version > targetVersion) {
                        targetVersion = existing.version;
                    }
                }
            } catch (_) {}

            const upgradeStores = (db) => {
                if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'id' });
                if (!db.objectStoreNames.contains(IDB_NOTES_STORE)) db.createObjectStore(IDB_NOTES_STORE, { keyPath: 'id' });
                if (!db.objectStoreNames.contains(IDB_CONFIG_STORE)) db.createObjectStore(IDB_CONFIG_STORE);
            };

            try {
                return await openDB(IDB_NAME, targetVersion, { upgrade: upgradeStores });
            } catch (err) {
                if (err && (err.name === 'VersionError' || String(err).includes('VersionError'))) {
                    const match = String(err).match(/existing version \((\d+)\)/i);
                    const existingVer = match ? parseInt(match[1], 10) : targetVersion + 1;
                    return await openDB(IDB_NAME, existingVer, { upgrade: upgradeStores });
                }
                throw err;
            }
        })().catch(err => {
            _idbPromise = null;
            throw err;
        });
    }
    return _idbPromise;
}

// ─── Chat Storage ─────────────────────────────────────────────────────────────

export function dbSaveChat(chat) {
    if (!chat) return Promise.resolve();
    const { id } = chat;
    const payload = { name: chat.name, messages: chat.messages, gameState: chat.gameState ?? null };
    
    const previous = _chatWriteQueues.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        const [data, db] = await Promise.all([encryptObject(payload), openChatDB()]);
        await db.put(IDB_STORE, { id, data });
    });
    
    _chatWriteQueues.set(id, current);
    current.catch(e => console.warn('IDB save failed:', e)).finally(() => {
        if (_chatWriteQueues.get(id) === current) _chatWriteQueues.delete(id);
    });
    return current;
}

export function dbDeleteChat(id) {
    const previous = _chatWriteQueues.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        const db = await openChatDB();
        await db.delete(IDB_STORE, id);
    });
    
    _chatWriteQueues.set(id, current);
    current.catch(e => console.warn('IDB delete failed:', e)).finally(() => {
        if (_chatWriteQueues.get(id) === current) _chatWriteQueues.delete(id);
    });
    return current;
}

export async function dbLoadAllChats() {
    await initEncryption();
    try {
        const db = await openChatDB();
        const rows = await db.getAll(IDB_STORE);
        rows.reverse();
        const chats = await Promise.all(rows.map(async row => {
            try {
                if (row.data) {
                    const payload = await decryptObject(row.data);
                    return { id: row.id, ...payload };
                }
                return row;
            } catch (e) {
                console.warn(`⚠️ Could not decrypt chat ${row.id}:`, e);
                return null;
            }
        }));
        return chats.filter(Boolean);
    } catch (e) {
        console.warn('IDB load failed, returning empty state:', e);
        return [];
    }
}

export async function migrateFromLocalStorage() {
    const raw = safeLocalStorage.getItem('chatbot-chats');
    if (!raw) return;
    try {
        const chats = JSON.parse(raw);
        if (Array.isArray(chats) && chats.length > 0) {
            console.log(`📦 Migrating ${chats.length} chat(s) from localStorage → encrypted IndexedDB…`);
            await Promise.all(chats.map(chat => dbSaveChat(chat)));
            safeLocalStorage.removeItem('chatbot-chats');
            console.log('✅ Migration complete');
        }
    } catch (e) {
        console.warn('Migration failed:', e);
    }
}

// ─── User Notes Storage ───────────────────────────────────────────────────────

export function dbSaveNote(note) {
    if (!note) return Promise.resolve();
    const { id } = note;
    const payload = { text: note.text, timestamp: note.timestamp };
    
    const previous = _noteWriteQueues.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        const [data, db] = await Promise.all([encryptObject(payload), openChatDB()]);
        await db.put(IDB_NOTES_STORE, { id, data });
    });
        
    _noteWriteQueues.set(id, current);
    current.catch(e => console.warn('IDB note save failed:', e)).finally(() => {
        if (_noteWriteQueues.get(id) === current) _noteWriteQueues.delete(id);
    });
    return current;
}

export async function dbLoadNotes() {
    await initEncryption();
    try {
        const db = await openChatDB();
        const rows = await db.getAll(IDB_NOTES_STORE);
        const notes = await Promise.all(rows.map(async row => {
            try {
                const payload = await decryptObject(row.data);
                return { id: row.id, ...payload };
            } catch (e) {
                console.warn(`⚠️ Could not decrypt note ${row.id}:`, e);
                return null;
            }
        }));
        return notes.filter(Boolean).sort((a, b) => a.timestamp - b.timestamp);
    } catch (e) {
        console.warn('IDB notes load failed:', e);
        return [];
    }
}

export function dbDeleteNote(id) {
    const previous = _noteWriteQueues.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        const db = await openChatDB();
        await db.delete(IDB_NOTES_STORE, id);
    });

    _noteWriteQueues.set(id, current);
    current.catch(e => console.warn('IDB note delete failed:', e)).finally(() => {
        if (_noteWriteQueues.get(id) === current) _noteWriteQueues.delete(id);
    });
    return current;
}

export async function dbClearNotes() {
    try {
        if (_noteWriteQueues.size > 0) {
            await Promise.allSettled([..._noteWriteQueues.values()]);
        }
        const db = await openChatDB();
        await db.clear(IDB_NOTES_STORE);
    } catch (e) {
        console.warn('IDB notes clear failed:', e);
    }
}
