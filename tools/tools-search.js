// tools-search.js
// Multi-source browser-safe web search (DuckDuckGo live web + Google News RSS via Jina Reader,
// plus DuckDuckGo Instant Answer, Wikipedia, Hacker News, and Wikinews) with optional custom
// SearXNG URL support, strict relevance filtering, and memory/context guardrails.

import { validatePublicHttpUrl } from './utils.js';

const DEFAULT_MAX_CHARS = 12000;
const MIN_MAX_CHARS = 1000;
const MAX_ALLOWED_CHARS = 32000;
const MAX_RESULTS = 6;
const FETCH_TIMEOUT_MS = 6000;
const WEB_READ_TIMEOUT_MS = 8000;
const CRAWL_TIMEOUT_MS = 5000;

const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
    'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was',
    'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
    'about', 'tell', 'me', 'find', 'search', 'look', 'up', 'web', 'online',
    'please', 'latest', 'current', 'today', 'now', 'news', 'google', 'bing',
    'duckduckgo', 'ddg'
]);

const NEWS_OR_FRESH_QUERY_RE = /\b(news|latest|today|yesterday|recent|current|update|updates|release|released|version|stable|beta|lts|changelog|headline|headlines|breaking|price|score|won|announced|launch|launched|202[5-9])\b/i;

const ANTI_BOT_RE = /\b(unfortunately,\s*bots\s*use|complete the following challenge|verify you are human|select all squares|unusual traffic)\b/i;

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

    if (item?.source === 'searxng') score += 5;
    if (item?.source === 'web') score += 4;
    if (item?.source === 'google_news') score += 4;
    if (item?.source === 'duckduckgo' && item?.isPrimaryAbstract) score += 4;
    if (item?.isFresh && NEWS_OR_FRESH_QUERY_RE.test(rawQueryLower)) {
        score += 3;
        if (item?.source === 'web' && /\b(202[6-9]|hours? ago|days? ago|yesterday|today)\b/i.test(snippet)) {
            score += 3;
        }
    }
    if (item?.isNews && item?.publishedAt) {
        const ageMs = Date.now() - Date.parse(item.publishedAt);
        if (Number.isFinite(ageMs) && ageMs >= 0) {
            if (ageMs < 45 * 86400 * 1000) score += 3;
            else if (NEWS_OR_FRESH_QUERY_RE.test(rawQueryLower) && ageMs > 180 * 86400 * 1000) score -= 5;
        }
    }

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

/**
 * Parse live DuckDuckGo web results rendered as Markdown by Jina Reader.
 * Skips anti-bot/challenge pages cleanly.
 */
export function parseDuckDuckGoWebMarkdown(markdown) {
    if (!markdown || ANTI_BOT_RE.test(markdown.slice(0, 1500))) return [];
    const results = [];
    const seen = new Set();
    const lines = String(markdown).split(/\r?\n/);
    const entryRe = /^\s*\d+\.\s+([a-z0-9.-]+\.[a-z]{2,})\s+\[!\[Image[^\]]*\]\([^)]+\)\]\([^)]+\)\s*(.+)$/i;

    for (const rawLine of lines) {
        const m = rawLine.match(entryRe);
        if (!m) continue;
        const domain = m[1].trim().toLowerCase();
        if (domain.includes('duckduckgo.com')) continue;
        const snippet = m[2]
            .replace(/\*\*/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!snippet || snippet.length < 25) continue;

        const key = `${domain}|${snippet.slice(0, 60).toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);

        results.push({
            source: 'web',
            isFresh: true,
            title: `${domain} — ${snippet.slice(0, 72)}${snippet.length > 72 ? '…' : ''}`,
            url: `https://${domain}`,
            snippet
        });
        if (results.length >= 6) break;
    }
    return results;
}

/**
 * Parse Google News RSS feed rendered as Markdown by Jina Reader.
 */
export function parseGoogleNewsRssMarkdown(markdown) {
    if (!markdown || ANTI_BOT_RE.test(markdown.slice(0, 1500))) return [];
    const results = [];
    const sections = String(markdown).split(/(?:^|\n)###\s+/);
    const linkRe = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/;
    const dateRe = /\b([A-Z][a-z]{2},\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s+[\d:]+\s+GMT)\b/;

    for (const sec of sections) {
        const m = sec.match(linkRe);
        if (!m) continue;
        const rawTitle = stripHtmlAndEntities(m[1]);
        const url = m[2].trim();
        const dateMatch = sec.match(dateRe);
        const publishedAt = dateMatch ? dateMatch[1].trim() : undefined;
        if (!rawTitle || !url) continue;

        const dashIdx = rawTitle.lastIndexOf(' - ');
        const title = dashIdx > 10 ? rawTitle.slice(0, dashIdx).trim() : rawTitle;
        const publisher = dashIdx > 10 ? rawTitle.slice(dashIdx + 3).trim() : 'Google News';

        results.push({
            source: 'google_news',
            isNews: true,
            isFresh: true,
            title,
            url,
            snippet: `${publisher}${publishedAt ? ` (${publishedAt})` : ''}: ${title}`,
            publishedAt
        });
        if (results.length >= 5) break;
    }
    return results;
}

async function searchCustomSearxng(query, baseUrl) {
    if (!baseUrl) return [];
    try {
        const safeBase = validatePublicHttpUrl(baseUrl).replace(/\/+$/, '');
        const res = await fetchWithTimeout(
            `${safeBase}/search?q=${encodeURIComponent(query)}&format=json`,
            { headers: { 'Accept': 'application/json' } }
        );
        if (!res.ok) return [];
        const data = await res.json();
        if (!Array.isArray(data?.results)) return [];
        return data.results.slice(0, 6).map(r => ({
            source: 'searxng',
            isFresh: true,
            title: stripHtmlAndEntities(r.title || query),
            url: r.url,
            snippet: stripHtmlAndEntities(r.content || r.snippet || ''),
            publishedAt: r.publishedDate || undefined
        })).filter(r => r.url);
    } catch {
        return [];
    }
}

async function searchDuckDuckGoWeb(query) {
    const target = `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(
        `https://r.jina.ai/${target}`,
        { headers: { 'Accept': 'text/plain' } },
        WEB_READ_TIMEOUT_MS
    );
    if (!res.ok) return [];
    const md = await res.text();
    return parseDuckDuckGoWebMarkdown(md);
}

async function searchGoogleNewsRss(query) {
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetchWithTimeout(
        `https://r.jina.ai/${rssUrl}`,
        { headers: { 'Accept': 'text/plain' } },
        WEB_READ_TIMEOUT_MS
    );
    if (!res.ok) return [];
    const md = await res.text();
    return parseGoogleNewsRssMarkdown(md);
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

function isCrawlableArticleUrl(rawUrl) {
    try {
        const u = new URL(rawUrl);
        if (u.hostname === 'news.google.com' && u.pathname.startsWith('/rss/articles/')) return false;
        if (!u.pathname || u.pathname === '/') return false;
        return true;
    } catch {
        return false;
    }
}

export async function performWebSearch(query, options = {}) {
    let maxChars = options?.maxChars;
    let searxngUrl = options?.searxngUrl || '';
    if (typeof query === 'object' && query !== null) {
        if (maxChars == null && query.maxChars != null) maxChars = query.maxChars;
        if (!searxngUrl && query.searxngUrl) searxngUrl = query.searxngUrl;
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
    const newsLike = NEWS_OR_FRESH_QUERY_RE.test(query);

    // Run live general web search + news RSS + official CORS APIs in parallel.
    // Note: Public SearXNG instances currently block browser JSON/CORS (0/25 on searx.space),
    // so SearXNG is used only when a user configures a custom CORS-enabled instance URL.
    const tasks = [
        searchDuckDuckGoWeb(query),
        searchDuckDuckGoInstant(query),
        searchWikipedia(query),
        searchHackerNews(newsLike ? (tokens.join(' ') || query) : query, newsLike)
    ];
    if (searxngUrl) {
        tasks.unshift(searchCustomSearxng(query, searxngUrl));
    }
    if (newsLike) {
        tasks.push(searchGoogleNewsRss(query));
        tasks.push(searchWikinews(tokens.join(' ') || query));
    }

    const settled = await Promise.allSettled(tasks);
    const rawCandidates = [];
    for (const outcome of settled) {
        if (outcome.status === 'fulfilled' && Array.isArray(outcome.value)) {
            rawCandidates.push(...outcome.value);
        }
    }

    // Deduplicate (allow multiple distinct snippets from the same web domain) and filter by relevance
    const seenKeys = new Set();
    const scored = [];
    for (const item of rawCandidates) {
        if (!item?.url || !item?.title) continue;
        const key = item.source === 'web'
            ? `${normalizeUrlKey(item.url)}|${String(item.snippet || '').slice(0, 60).toLowerCase()}`
            : normalizeUrlKey(item.url);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        if (!isRelevantResult(item, tokens, rawQueryLower)) continue;
        const { score } = scoreResultRelevance(item, tokens, rawQueryLower);
        scored.push({ ...item, _score: score });
    }

    scored.sort((a, b) => b._score - a._score);

    // Diversity cap: avoid 6 hits from the exact same domain when other relevant sources exist
    const topResults = [];
    const domainCounts = new Map();
    for (const item of scored) {
        if (topResults.length >= MAX_RESULTS) break;
        let host = item.url;
        try { host = new URL(item.url).hostname.toLowerCase(); } catch { }
        const c = domainCounts.get(host) || 0;
        if (c >= 2 && scored.length > MAX_RESULTS) continue;
        domainCounts.set(host, c + 1);
        topResults.push(item);
    }

    if (topResults.length === 0) {
        return [{
            error: `No relevant search results found for "${query}". Try rephrasing with more specific keywords or use wikipedia(query) for encyclopedia topics.`
        }];
    }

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

    // Enrich the top relevant crawlable hit (skip bare domain homepages & Google News RSS redirects).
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
        } else if (isCrawlableArticleUrl(topCandidate.url)) {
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
                if (markdownText && markdownText.trim().length > 100 && !ANTI_BOT_RE.test(markdownText.slice(0, 1000))) {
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
    topEntry.engine = `Web Search (${enginesUsed})`;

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
