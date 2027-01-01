import { dbSaveChat, dbDeleteChat, dbLoadAllChats, dbLoadNotes } from './chat-db.js';
import { CONFIG } from './config.js';

const _GENERIC_GREETING_RE = /^(?:hi|hey|hello|yo|sup|hola|hiya|test|testing|good\s+(?:morning|afternoon|evening))$/i;

export function formatSmartChatTitle(raw, maxLen = 38) {
    let text = String(raw ?? '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/https?:\/\/(?:www\.)?([^/\s?#]+)(?:\/([^\s?#]*))?/gi, (_, host, path) => {
            const cleanPath = (path || '').replace(/[_/-]+/g, ' ').trim();
            return cleanPath ? `${host} ${cleanPath}` : host;
        })
        .replace(/\s+/g, ' ')
        .trim();

    if (!text) return 'New Chat';

    // Strip leading conversational filler only if meaningful text remains
    const fillerPatterns = [
        /^(?:hey|hi|hello|yo)\s+(?:james[,!.\s]*)/i,
        /^(?:james[,!.\s]+)/i,
        /^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell\s+me|show\s+me|help\s+me\s+(?:to\s+)?|explain\s+|write\s+|make\s+|give\s+me\s+)?/i,
        /^(?:please\s+|i\s+want\s+(?:you\s+)?to\s+|i\s+need\s+(?:you\s+)?to\s+|i'd\s+like\s+(?:you\s+)?to\s+)/i,
        /^(?:tell\s+me\s+(?:about\s+)?|explain\s+(?:to\s+me\s+)?|what(?:'s|\s+is|\s+are)\s+(?:the\s+|a\s+|an\s+)?|how\s+(?:do\s+i|to|does|can\s+i)\s+)/i,
    ];
    for (const re of fillerPatterns) {
        const stripped = text.replace(re, '').trim();
        if (stripped.length >= 4) {
            text = stripped;
        }
    }

    text = text.replace(/[?!.,;:]+$/, '').trim();
    if (!text) return 'New Chat';

    if (text.length > maxLen) {
        const slice = text.slice(0, maxLen);
        const lastSpace = slice.lastIndexOf(' ');
        text = (lastSpace >= Math.floor(maxLen * 0.5) ? slice.slice(0, lastSpace) : slice)
            .replace(/[,;:\s-]+$/, '')
            + '…';
    }

    return text.charAt(0).toUpperCase() + text.slice(1);
}

export function isGenericChatTitle(title) {
    const clean = String(title ?? '').trim().replace(/[?!.,;:]+$/, '');
    return !clean || clean === 'New Chat' || _GENERIC_GREETING_RE.test(clean);
}

class ChatManager {
    constructor() {
        this.chatHistory = [];
        this.allChats = [];
        this.chatMap = new Map();
        this.currentChatId = null;
        this.userNotes = [];

        // Callbacks for UI updates
        this.onChatChanged = null; // Called when chat context changes
        this.onChatListUpdated = null; // Called when list of chats changes
        this.onNotesLoaded = null;
    }

    async loadSavedChats(migrateFromLocalStorage, initEncryption) {
        if (initEncryption) await initEncryption();
        if (migrateFromLocalStorage) await migrateFromLocalStorage();
        
        this.allChats = await dbLoadAllChats();
        this.chatMap = new Map(this.allChats.map(c => [c.id, c]));
        if (this.allChats.length > 0 && this.onChatListUpdated) {
            this.onChatListUpdated();
        }

        this.userNotes = await dbLoadNotes();
        if (this.onNotesLoaded) {
            this.onNotesLoaded(this.userNotes);
        }
    }

    persistCurrentChat(getGameStateCallback) {
        if (!this.currentChatId) return;
        const chat = this.chatMap.get(this.currentChatId);
        if (chat) {
            chat.messages = [...this.chatHistory];
            if (getGameStateCallback) {
                chat.gameState = getGameStateCallback();
            } else {
                chat.gameState = null;
            }
            dbSaveChat(chat);
        }
    }

    loadChatHistory(chatId, getGameStateCallback, restoreGameStateCallback, safeLocalStorage) {
        const chat = this.chatMap.get(chatId);
        if (!chat) return;

        this.persistCurrentChat(getGameStateCallback);
        this.currentChatId = chatId;
        if (safeLocalStorage) safeLocalStorage.setItem('james-last-chat-id', this.currentChatId);
        this.chatHistory = Array.isArray(chat.messages) ? [...chat.messages] : [];
        
        if (restoreGameStateCallback) {
            restoreGameStateCallback(chat.gameState || null);
        }

        if (this.onChatChanged) {
            this.onChatChanged(this.currentChatId);
        }
    }

    startNewChat(getWelcomeMessageCallback, safeLocalStorage, getGameStateCallback, restoreGameStateCallback) {
        if (getGameStateCallback) {
            this.persistCurrentChat(getGameStateCallback);
        }
        
        const welcome = getWelcomeMessageCallback ? getWelcomeMessageCallback() : { role: 'system', content: 'Hello!' };
        this.chatHistory = [welcome];

        const newChat = {
            id: parseInt(crypto.randomUUID().replace(/-/g, '').slice(0, 13), 16),
            name: 'New Chat',
            messages: [...this.chatHistory],
            gameState: null
        };
        this.currentChatId = newChat.id;
        if (safeLocalStorage) safeLocalStorage.setItem('james-last-chat-id', this.currentChatId);
        this.allChats.unshift(newChat);
        this.chatMap.set(newChat.id, newChat);
        dbSaveChat(newChat);

        if (restoreGameStateCallback) {
            restoreGameStateCallback(null);
        }

        if (this.onChatListUpdated) this.onChatListUpdated();
        if (this.onChatChanged) this.onChatChanged(this.currentChatId);
    }

    deleteChat(chatId, safeLocalStorage, getGameStateCallback, restoreGameStateCallback, getWelcomeMessageCallback) {
        this.allChats = this.allChats.filter(c => c.id !== chatId);
        this.chatMap.delete(chatId);
        dbDeleteChat(chatId);

        if (chatId === this.currentChatId) {
            if (this.allChats.length > 0) {
                this.loadChatHistory(this.allChats[0].id, getGameStateCallback, restoreGameStateCallback, safeLocalStorage);
            } else {
                this.startNewChat(getWelcomeMessageCallback, safeLocalStorage, getGameStateCallback, restoreGameStateCallback);
            }
        } else {
            if (this.onChatListUpdated) this.onChatListUpdated();
        }
    }

    updateChatName(chatId, titleSource) {
        const chat = this.chatMap.get(chatId);
        if (!chat || !isGenericChatTitle(chat.name)) return;
        const candidate = formatSmartChatTitle(titleSource);
        if (candidate === 'New Chat' || candidate === chat.name) return;
        chat.name = candidate;
        dbSaveChat(chat);
        if (this.onChatListUpdated) this.onChatListUpdated();
    }
}

export const chatManager = new ChatManager();
