// tools-search.js
// Keyless, CORS-compatible multi-source web search with strict relevance filtering
// and memory/context guardrails to prevent browser OOM crashes.

import { validatePublicHttpUrl } from './utils.js';

// Default hard character limit to protect browser-local model context windows
const DEFAULT_MAX_CHARS = 12000;
const MIN_MAX_CHARS = 1000;
const MAX_ALLOWED_CHARS = 32000;
const MAX_RESULTS = 5;
// Timeout (ms) for each individual API request
const FETCH_TIMEOUT_MS = 6000;
const CRAWL_TIMEOUT_MS = 5000;

const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
    'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was',
    'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
    'about', 'tell', 'me', 'find', 'search', 'look', 'up', 'web', 'online',
    'please', 'latest', 'current', 'today', 'now', 'news', 'google', 'bing',
    'duckduckgo', 'ddg'
]);

const NEWS_QUERY_RE = /\b(news|latest|today|yesterday|recent|current|update|updates|release|released|headline|headlines|breaking|price|score|won|announced|launch|launched|202[5-9])\b/i;

/**
 * Fetch with an AbortController timeout.
 * @param {string} url
 * @param {RequestInit} options
 * @param {number} timeoutMs
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

export function stripHtmlAndEntities(text) {
    if (!text) return '';
    return String(text)
        .replace(/<\/?[^>]+(>|$)/g, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&#(\d+);/g, (_, code) => {
            const n = parseInt(code, 10);
            return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
        })
        .replace(/\s+/g, ' ')
        .trim();
}

export function tokenizeQuery(query) {
    const cleaned = String(query || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
    const meaningful = cleaned.filter(t => t.length >= 2 && !STOPWORDS.has(t));
    if (meaningful.length > 0) return Array.from(new Set(meaningful));
    return Array.from(new Set(cleaned.filter(t => t.length >= 2)));
}

export function scoreResultRelevance(item, tokens, rawQueryLower) {
    const title = String(item?.title || '').toLowerCase();
    const snippet = String(item?.snippet || '').toLowerCase();
    const url = String(item?.url || '').toLowerCase();
    const combined = `${title} ${snippet} ${url}`;

    let matchedTerms = 0;
    let score = 0;

    for (const token of tokens) {
        const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const wordRe = new RegExp(`\\b${escaped}`, 'i');
        const inTitle = wordRe.test(title);
        const inSnippet = wordRe.test(snippet);
        const inUrl = url.includes(token);
        if (inTitle || inSnippet || inUrl) {
            matchedTerms++;
            if (inTitle) score += 5;
            if (inSnippet) score += 2;
            if (inUrl) score += 1;
        }
    }

    if (rawQueryLower && rawQueryLower.length >= 3) {
        if (title === rawQueryLower) score += 15;
        else if (title.includes(rawQueryLower)) score += 8;
        else if (snippet.includes(rawQueryLower)) score += 4;
    }

    if (item?.source === 'duckduckgo' && item?.isPrimaryAbstract) score += 4;
    if (item?.isNews && item?.publishedAt) {
        const ageMs = Date.now() - Date.parse(item.publishedAt);
        if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 30 * 86400 * 1000) {
            score += 3;
        }
    }

    // Penalize unrelated Wikipedia disambiguation or "History of ..." mismatch when user didn't ask for history
    if (/\bhistory of\b/i.test(title) && !/\bhistory\b/i.test(rawQueryLower)) {
        score -= 4;
    }

    return { score, matchedTerms };
}

export function isRelevantResult(item, tokens, rawQueryLower) {
    if (!item || !item.title || !item.url) return false;
    if (tokens.length === 0) return true;
    const { matchedTerms, score } = scoreResultRelevance(item, tokens, rawQueryLower);
    if (score <= 0 || matchedTerms === 0) return false;
    const title = String(item.title || '').toLowerCase();
    const snippet = String(item.snippet || '').toLowerCase();
    if (rawQueryLower && rawQueryLower.length >= 3 && (title.includes(rawQueryLower) || snippet.includes(rawQueryLower))) {
        return true;
    }
    if (tokens.length <= 2) {
        return matchedTerms >= 1;
    }
    return matchedTerms >= Math.min(2, tokens.length) || (matchedTerms / tokens.length) >= 0.5;
}

function normalizeUrlKey(rawUrl) {
    try {
        const u = new URL(rawUrl);
        u.hash = '';
        return u.toString().replace(/\/+$/, '').toLowerCase();
    } catch {
        return String(rawUrl || '').trim().toLowerCase();
    }
}

async function searchDuckDuckGoInstant(query) {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    const out = [];

    if (data?.AbstractText && data?.AbstractURL) {
        out.push({
            source: 'duckduckgo',
            isPrimaryAbstract: true,
            title: data.Heading || query,
            url: data.AbstractURL,
            snippet: stripHtmlAndEntities(data.AbstractText)
        });
    } else if (data?.Answer) {
        out.push({
            source: 'duckduckgo',
            isPrimaryAbstract: true,
            title: data.Heading || query,
            url: data.AbstractURL || `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
            snippet: stripHtmlAndEntities(data.Answer)
        });
    } else if (data?.Definition && data?.DefinitionURL) {
        out.push({
            source: 'duckduckgo',
            isPrimaryAbstract: true,
            title: data.Heading || query,
            url: data.DefinitionURL,
            snippet: stripHtmlAndEntities(data.Definition)
        });
    }

    if (Array.isArray(data?.RelatedTopics)) {
        for (const topic of data.RelatedTopics) {
            if (out.length >= 5) break;
            if (topic?.FirstURL && topic?.Text) {
                const text = stripHtmlAndEntities(topic.Text);
                const splitIdx = text.indexOf(' - ');
                out.push({
                    source: 'duckduckgo',
                    title: splitIdx > 0 && splitIdx < 80 ? text.slice(0, splitIdx).trim() : text.slice(0, 80),
                    url: topic.FirstURL,
                    snippet: text
                });
            } else if (Array.isArray(topic?.Topics)) {
                for (const sub of topic.Topics) {
                    if (out.length >= 5) break;
                    if (sub?.FirstURL && sub?.Text) {
                        const text = stripHtmlAndEntities(sub.Text);
                        const splitIdx = text.indexOf(' - ');
                        out.push({
                            source: 'duckduckgo',
                            title: splitIdx > 0 && splitIdx < 80 ? text.slice(0, splitIdx).trim() : text.slice(0, 80),
                            url: sub.FirstURL,
                            snippet: text
                        });
                    }
                }
            }
        }
    }
    return out;
}

async function searchWikipedia(query) {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&origin=*&srlimit=5`;
    const res = await fetchWithTimeout(wikiUrl, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    const hits = data?.query?.search;
    if (!Array.isArray(hits)) return [];
    return hits.map(item => ({
        source: 'wikipedia',
        wikiTitle: item.title,
        title: item.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/\s+/g, '_'))}`,
        snippet: stripHtmlAndEntities(item.snippet || '')
    }));
}

async function searchWikinews(query) {
    const url = `https://en.wikinews.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&origin=*&srlimit=5`;
    const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    const hits = data?.query?.search;
    if (!Array.isArray(hits)) return [];
    return hits.map(item => ({
        source: 'wikinews',
        isNews: true,
        title: item.title,
        url: `https://en.wikinews.org/wiki/${encodeURIComponent(String(item.title || '').replace(/\s+/g, '_'))}`,
        snippet: stripHtmlAndEntities(item.snippet || ''),
        publishedAt: item.timestamp || undefined
    }));
}

async function searchHackerNews(query, newsLike) {
    const endpoint = newsLike ? 'search_by_date' : 'search';
    const url = `https://hn.algolia.com/api/v1/${endpoint}?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=5`;
    const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    const hits = data?.hits;
    if (!Array.isArray(hits)) return [];
    return hits
        .filter(h => h && h.title && h.url)
        .map(h => ({
            source: 'hackernews',
            isNews: true,
            title: stripHtmlAndEntities(h.title),
            url: h.url,
            snippet: stripHtmlAndEntities(h.story_text || `${h.title}${h.created_at ? ` (${h.created_at.slice(0, 10)})` : ''}`),
            publishedAt: h.created_at || undefined
        }));
}

async function fetchWikipediaSummary(title) {
    const safeTitle = String(title || '').trim().replace(/\s+/g, '_');
    if (!safeTitle) return null;
    const res = await fetchWithTimeout(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(safeTitle)}`,
        { headers: { 'Accept': 'application/json' } },
        CRAWL_TIMEOUT_MS
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.extract || data.type === 'disambiguation') return null;
    return {
        text: stripHtmlAndEntities(data.extract),
        url: data?.content_urls?.desktop?.page || null
    };
}

function getWikipediaTitleFromUrl(rawUrl) {
    try {
        const u = new URL(rawUrl);
        if (!/^(?:en\.)?wikipedia\.org$/i.test(u.hostname)) return null;
        if (u.pathname.startsWith('/wiki/')) {
            return decodeURIComponent(u.pathname.slice('/wiki/'.length));
        }
    } catch { }
    return null;
}

export async function performWebSearch(query, options = {}) {
    let maxChars = options?.maxChars;
    if (typeof query === 'object' && query !== null) {
        if (maxChars == null && query.maxChars != null) maxChars = query.maxChars;
        query = query.query || query.q || query.term || query.search || query.text || '';
    }
    query = String(query || '').trim();
    if (!query) {
        return [{ error: 'Search query cannot be empty.' }];
    }

    const effectiveMaxChars = Math.min(
        Math.max(parseInt(maxChars, 10) || DEFAULT_MAX_CHARS, MIN_MAX_CHARS),
        MAX_ALLOWED_CHARS
    );

    const tokens = tokenizeQuery(query);
    const rawQueryLower = query.toLowerCase();
    const newsLike = NEWS_QUERY_RE.test(query);

    // Query CORS-friendly keyless APIs in parallel so one slow source never stalls search.
    const tasks = [
        searchDuckDuckGoInstant(query),
        searchWikipedia(query),
        searchHackerNews(newsLike ? (tokens.join(' ') || query) : query, newsLike)
    ];
    if (newsLike) {
        tasks.push(searchWikinews(tokens.join(' ') || query));
    }

    const settled = await Promise.allSettled(tasks);
    const rawCandidates = [];
    for (const outcome of settled) {
        if (outcome.status === 'fulfilled' && Array.isArray(outcome.value)) {
            rawCandidates.push(...outcome.value);
        }
    }

    // Deduplicate by normalized URL and filter out irrelevant matches
    const seenUrls = new Set();
    const scored = [];
    for (const item of rawCandidates) {
        if (!item?.url || !item?.title) continue;
        const key = normalizeUrlKey(item.url);
        if (seenUrls.has(key)) continue;
        seenUrls.add(key);

        if (!isRelevantResult(item, tokens, rawQueryLower)) continue;
        const { score } = scoreResultRelevance(item, tokens, rawQueryLower);
        scored.push({ ...item, _score: score });
    }

    scored.sort((a, b) => b._score - a._score);
    const topResults = scored.slice(0, MAX_RESULTS);

    if (topResults.length === 0) {
        return [{
            error: `No relevant search results found for "${query}". Try rephrasing with more specific keywords or use wikipedia(query) for encyclopedia topics.`
        }];
    }

    // Reserve budget for metadata/snippets of all returned results before enriching the #1 hit
    const baseEntries = topResults.map(r => {
        const entry = {
            source: r.source,
            title: r.title,
            url: r.url,
            snippet: r.snippet
        };
        if (r.publishedAt) entry.publishedAt = r.publishedAt;
        return entry;
    });

    const baseJsonLen = JSON.stringify(baseEntries, null, 2).length;
    const contentBudget = Math.max(400, effectiveMaxChars - baseJsonLen - 250);

    // Enrich ONLY the top relevant hit (never dump unrelated Wikipedia sidebar chrome).
    const topCandidate = topResults[0];
    const topEntry = baseEntries[0];
    let enrichedText = '';

    try {
        const wikiTitle = topCandidate.wikiTitle || getWikipediaTitleFromUrl(topCandidate.url);
        if (wikiTitle) {
            const summary = await fetchWikipediaSummary(wikiTitle);
            if (summary?.text) {
                enrichedText = summary.text;
                if (summary.url) topEntry.url = summary.url;
            }
        } else {
            const safeUrl = validatePublicHttpUrl(topCandidate.url);
            const crawlRes = await fetchWithTimeout(
                `https://r.jina.ai/${safeUrl}`,
                {
                    headers: {
                        'Accept': 'text/plain',
                        'X-Max-Tokens': '2000'
                    }
                },
                CRAWL_TIMEOUT_MS
            );
            if (crawlRes.ok) {
                const markdownText = await crawlRes.text();
                if (markdownText && markdownText.trim().length > 100) {
                    enrichedText = markdownText.trim();
                }
            }
        }
    } catch (e) {
        console.warn(`Search enrichment skipped for ${topCandidate.url}:`, e?.message || e);
    }

    const finalText = enrichedText || topEntry.snippet || '';
    if (finalText) {
        const isTruncated = finalText.length > contentBudget;
        topEntry.fullContent = isTruncated ? finalText.slice(0, contentBudget) : finalText;
        if (isTruncated) {
            topEntry.truncated = true;
            topEntry.fullContentLength = finalText.length;
            topEntry.shownChars = contentBudget;
        }
    }

    const enginesUsed = Array.from(new Set(topResults.map(r => r.source))).join(', ');
    topEntry.engine = `Keyless Search (${enginesUsed})`;

    return baseEntries;
}

/**
 * Unified tool runner wrapper.
 */
export async function executeSearch(query, options = {}) {
    try {
        const results = await performWebSearch(query, options);
        const hasError = results && results.length > 0 && results[0].error;
        return {
            success: !hasError,
            results: hasError ? [] : results,
            error: hasError ? results[0].error : null
        };
    } catch (error) {
        return {
            success: false,
            results: [],
            error: error.message || 'Search operation failed.'
        };
    }
}
