import { create as oramaCreate, insert as oramaInsert, search as oramaSearch } from '../core/orama.js';
import { performWebSearch } from '../tools/tools-search.js';
import { evalMath } from '../tools/tool-router.js';
import { validatePublicHttpUrl } from '../tools/utils.js';
import { particlePhysics, relativityCalc, linAlg, diffEq } from '../tools/tools-physics.js';
import { generateSprite } from '../tools/tools-art.js';
// dayjs removed — using native Intl.DateTimeFormat (zero-dependency, works in all Workers)


// tools-worker.js — handles all non-Python tool execution for JAMES
// Each tool is invoked via a tagged block: ```tool:run {"tool":"name","params":{...}}```

let oramaIndex = null;
const oramaSeedDocs = [
    {
        id: 'JAMES-overview',
        content: 'JAMES is a browser-native AI assistant that runs locally in the browser. It can execute tool calls, stream responses, and maintain private conversation state.'
    },
    {
        id: 'JAMES-tools',
        content: 'JAMES includes weather, wikipedia, currency, time, uuid, password, palette, date, file, location, clipboard, timer, search, calculator, convert, countdown, base64, color, hash, random, and ip tools.'
    },
    {
        id: 'JAMES-architecture',
        content: 'The app uses a main thread UI, a model worker for inference, a tools worker for external calls, and optional Python execution via Pyodide.'
    }
];

async function ensureOramaIndex() {
    if (oramaIndex) return;
    oramaIndex = await oramaCreate({ schema: { id: 'string', content: 'string' } });
    for (const doc of oramaSeedDocs) {
        await oramaInsert(oramaIndex, doc);
    }
}

async function searchIndex(params) {
    await ensureOramaIndex();
    const { query, topK = 3 } = params;
    return await oramaSearch(oramaIndex, { term: query, limit: topK });
}

async function indexDocument(params) {
    await ensureOramaIndex();
    const { id, content } = params;
    if (!id || !content) throw new Error('Missing id or content');
    await oramaInsert(oramaIndex, { id, content });
    return { id, inserted: true };
}

// ── Weather (Open-Meteo, no key needed) ───────────────────────────────────
async function getWeather(params) {
    const { location } = params;

    const geoRes = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&format=json`
    );
    const geoData = await geoRes.json();
    if (!geoData.results?.length) throw new Error(`Location not found: ${location}`);

    const { latitude, longitude, name, country } = geoData.results[0];

    const weatherRes = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
        `&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code` +
        `&hourly=temperature_2m&forecast_days=1&timezone=auto`
    );
    const w = await weatherRes.json();
    const c = w.current;

    const codes = {
        0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
        45: 'Foggy', 48: 'Icy fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
        61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
        80: 'Rain showers', 81: 'Heavy showers', 82: 'Violent showers', 95: 'Thunderstorm'
    };

    return {
        location: `${name}, ${country}`,
        temperature: `${c.temperature_2m}°C`,
        humidity: `${c.relative_humidity_2m}%`,
        wind: `${c.wind_speed_10m} km/h`,
        condition: codes[c.weather_code] ?? `Code ${c.weather_code}`
    };
}

// ── Web Search — delegates to tools-search.js (multi-source keyless search) ──
async function getWebSearch(params) {
    const query = typeof params === 'string'
        ? params
        : (params?.query || params?.q || params?.search || params?.term || params?.input || params?.text || null);
    if (!query) throw new Error('web_search requires a query parameter');
    const maxChars = (params && typeof params === 'object' && params.maxChars != null)
        ? Math.min(Math.max(parseInt(params.maxChars, 10) || 12000, 1000), 32000)
        : undefined;
    return performWebSearch(query, maxChars != null ? { maxChars } : {});
}

// ── Fetch Page ────────────────────────────────────────────────────────────
async function fetchPageTool(params) {
    const url = typeof params === 'string'
        ? params
        : (params?.url || params?.link || params?.target || params?.href || null);
    if (!url) throw new Error('fetch requires a url parameter');
    try {
        const safeUrl = validatePublicHttpUrl(url);
        const res = await fetch(`https://r.jina.ai/${safeUrl}`, {
            headers: {
                'Accept': 'text/plain',
                'X-Max-Tokens': '2000'
            }
        });
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        let markdownText = await res.text();
        const maxChars = Math.min(Math.max(parseInt(params?.maxChars, 10) || 16000, 1000), 32000);
        const truncated = markdownText.length > maxChars;
        return {
            url,
            length: markdownText.length,
            truncated,
            content: truncated ? markdownText.slice(0, maxChars) : markdownText
        };
    } catch (e) {
        return { error: 'Failed to fetch page', details: e.message };
    }
}

// ── Wikipedia summary ─────────────────────────────────────────────────────
async function getWikipedia(params) {
    const { query } = params;
    // Wikipedia REST API uses page titles: replace spaces with underscores
    const titleised = query.trim().replace(/\s+/g, '_');
    const res = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(titleised)}`
    );
    if (!res.ok) {
        return {
            type: 'fallback',
            query,
            url: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`
        };
    }
    const data = await res.json();
    if (data.type === 'disambiguation') {
        return {
            type: 'fallback',
            query,
            url: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`
        };
    }
    return {
        type: 'wiki',
        title: data.title,
        summary: data.extract,
        url: data.content_urls?.desktop?.page ?? ''
    };
}

// ── Currency exchange (frankfurter.app, no key) ───────────────────────────
async function getCurrency(params) {
    const { from, to, amount = 1 } = params;
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount)) throw new Error('Currency amount must be a finite number');
    const fromCode = from.toUpperCase();
    const toCode = to.toUpperCase();

    if (fromCode === toCode) {
        return { from: fromCode, to: toCode, rate: 1, amount: numericAmount, converted: numericAmount.toFixed(2) };
    }

    const res = await fetch(
        `https://api.frankfurter.dev/v1/latest?base=${fromCode}&symbols=${toCode}`,
        { cache: 'no-store' }
    );
    if (!res.ok) {
        const text = await res.text().catch(() => String(res.status));
        throw new Error(`Currency API error (${res.status}): ${text}`);
    }
    const data = await res.json();
    if (data.error) throw new Error(`Currency error: ${data.error}`);
    const rate = data.rates[toCode];
    if (!rate) throw new Error(`No rate found for ${fromCode} → ${toCode}`);
    return {
        from: fromCode,
        to: toCode,
        rate,
        amount: numericAmount,
        converted: (numericAmount * rate).toFixed(2)
    };
}

// ── World time (Native Intl.DateTimeFormat — zero external dependency) ───────────
function getTime(params) {
    const rawTz = params?.timezone;
    const isLocal = !rawTz || String(rawTz).trim() === '' || String(rawTz).trim().toLowerCase() === 'local';
    const resolvedTz = isLocal
        ? (Intl.DateTimeFormat().resolvedOptions().timeZone || undefined)
        : String(rawTz).trim();
    try {
        const now = new Date();
        const timeOpts = { hour: '2-digit', minute: '2-digit', hour12: true };
        const dateOpts = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
        if (resolvedTz) {
            timeOpts.timeZone = resolvedTz;
            dateOpts.timeZone = resolvedTz;
        }
        const timeFmt = new Intl.DateTimeFormat('en-US', timeOpts);
        const dateFmt = new Intl.DateTimeFormat('en-US', dateOpts);
        return { timezone: resolvedTz || 'local', time: timeFmt.format(now), date: dateFmt.format(now) };
    } catch {
        throw new Error(`Unknown timezone: ${rawTz}`);
    }
}

// ── UUID generator ────────────────────────────────────────────────────────
function generateUUID(params) {
    const parsedCount = Number.parseInt(params?.count ?? 1, 10);
    const count = Number.isFinite(parsedCount) ? Math.max(1, Math.min(parsedCount, 20)) : 1;
    const uuids = [];
    for (let i = 0; i < count; i++) uuids.push(crypto.randomUUID());
    return { uuids };
}

// ── Password generator ────────────────────────────────────────────────────
function generatePassword(params) {
    const parsedLength = Number.parseInt(params?.length ?? 16, 10);
    const parsedCount = Number.parseInt(params?.count ?? 1, 10);
    const length = Number.isFinite(parsedLength) ? Math.max(1, Math.min(parsedLength, 128)) : 16;
    const count = Number.isFinite(parsedCount) ? Math.max(1, Math.min(parsedCount, 10)) : 1;
    const upper = params?.uppercase !== false;
    // Accept both 'digits' (new handler) and 'numbers' (legacy) for compat
    const digits = (params?.digits ?? params?.numbers) !== false;
    const symbols = params?.symbols !== false;

    let chars = 'abcdefghijklmnopqrstuvwxyz';
    if (upper) chars += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (digits) chars += '0123456789';
    if (symbols) chars += '!@#$%^&*()_+-=[]{}|;:,.<>?';
    if (!chars.length) throw new Error('At least one password character set must be enabled');

    const passwords = [];
    for (let p = 0; p < count; p++) {
        const arr = new Uint32Array(length);
        crypto.getRandomValues(arr);
        passwords.push(Array.from(arr).map(v => chars[v % chars.length]).join(''));
    }
    return {
        passwords,
        length,
        strength: length >= 16 && symbols ? 'Strong' : length >= 12 ? 'Medium' : 'Weak'
    };
}

// ── Color palette generator ───────────────────────────────────────────────
function generatePalette(params) {
    const { base = '#3498db', scheme = 'complementary', count = 5 } = params;

    function hexToHsl(hex) {
        const clean = (hex || '#3498db').replace(/^#/, '');
        const full = clean.length === 3
            ? clean.split('').map(c => c + c).join('')
            : clean.padEnd(6, '0');
        let r = parseInt(full.slice(0, 2), 16) / 255;
        let g = parseInt(full.slice(2, 4), 16) / 255;
        let b = parseInt(full.slice(4, 6), 16) / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h = 0, s = 0, l = (max + min) / 2;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
                case g: h = ((b - r) / d + 2) / 6; break;
                case b: h = ((r - g) / d + 4) / 6; break;
            }
        }
        return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
    }

    function hslToHex(h, s, l) {
        s /= 100; l /= 100;
        const a = s * Math.min(l, 1 - l);
        const f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
        return '#' + [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, '0')).join('');
    }

    const [h, s, l] = hexToHsl(base);
    const colors = [];
    const parsedCount = Number.parseInt(count, 10);
    const n = Number.isFinite(parsedCount) ? Math.max(1, Math.min(parsedCount, 20)) : 5;

    if (scheme === 'analogous') {
        for (let i = 0; i < n; i++) colors.push(hslToHex((h + i * 30) % 360, s, l));
    } else if (scheme === 'monochromatic') {
        const step = n > 1 ? 60 / (n - 1) : 0;
        for (let i = 0; i < n; i++) colors.push(hslToHex(h, s, Math.max(10, Math.min(90, l - 30 + i * step))));
    } else if (scheme === 'triadic') {
        colors.push(hslToHex(h, s, l), hslToHex((h + 120) % 360, s, l), hslToHex((h + 240) % 360, s, l));
    } else {
        for (let i = 0; i < n; i++) {
            colors.push(i % 2 === 0 ? hslToHex(h, s, Math.max(20, l - 10 + i * 5)) : hslToHex((h + 180) % 360, s, l));
        }
    }

    return { base, scheme, colors };
}

// ── Date/time tools ───────────────────────────────────────────────────────
function dateTool(params) {
    const { action, date, from_tz, to_tz, date2 } = params;

    if (action === 'now') {
        const now = new Date();
        const localStr = new Intl.DateTimeFormat('en-CA', {
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).format(now).replace(',', '');
        return {
            iso: now.toISOString(),
            local: localStr,
            unix: Math.floor(now.getTime() / 1000),
            utc: now.toUTCString()
        };
    }

    if (action === 'diff') {
        if (!date2) throw new Error('date2 is required for diff action');
        const t1 = new Date(date).getTime();
        const t2 = new Date(date2).getTime();
        if (isNaN(t1)) throw new Error(`Cannot parse date: ${date}`);
        if (isNaN(t2)) throw new Error(`Cannot parse date: ${date2}`);
        const diffMs = Math.abs(t2 - t1);
        return {
            from: date, to: date2,
            days: Math.floor(diffMs / 86400000),
            hours: Math.floor((diffMs % 86400000) / 3600000),
            minutes: Math.floor((diffMs % 3600000) / 60000),
            total_ms: diffMs
        };
    }

    if (action === 'convert') {
        const d = new Date(date);
        if (isNaN(d.getTime())) throw new Error(`Cannot parse date: ${date}`);
        const targetTz = to_tz ?? 'UTC';
        const result = new Intl.DateTimeFormat('en-CA', {
            timeZone: targetTz,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).format(d).replace(',', '');
        return {
            input: date,
            from_tz: from_tz ?? 'local',
            to_tz: targetTz,
            result
        };
    }

    if (action === 'parse') {
        const d = new Date(date);
        if (isNaN(d.getTime())) throw new Error(`Cannot parse date: ${date}`);
        const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
        return {
            input: date,
            iso: d.toISOString(),
            unix: Math.floor(d.getTime() / 1000),
            day: dayNames[d.getDay()],
            formatted: d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        };
    }

    throw new Error(`Unknown date action: ${action}`);
}

// ── File reader ───────────────────────────────────────────────────────────
function readFile(params) {
    const { content, filename } = params;
    if (!content) throw new Error('No file content provided');
    const lines = content.split('\n').length;
    const words = content.split(/\s+/).filter(Boolean).length;
    return {
        filename: filename ?? 'unknown',
        lines,
        words,
        characters: content.length,
        preview: content.slice(0, 500) + (content.length > 500 ? '...' : ''),
        full_content: content
    };
}



// ── NEW: Calculator ───────────────────────────────────────────────────────
// The router pre-evaluates simple expressions; this handler receives
// the already-computed result, or re-evaluates if only `expression` is given.
function calculatorTool(params) {
    if (typeof params === 'string') {
        params = { expression: params };
    } else if (typeof params === 'number') {
        params = { expression: String(params), result: params };
    }
    params = params || {};
    let expression = params.expression ?? params.expr ?? params.math ?? params.calc ?? params.query ?? params.input;
    let result = params.result;

    if (result === undefined) {
        if (typeof expression === 'number') {
            result = expression;
            expression = String(expression);
        } else {
            if (!expression || typeof expression !== 'string') {
                throw new Error('No expression provided');
            }
            expression = expression.trim();
            try {
                result = evalMath(expression);
            } catch (e) {
                throw new Error(`Malformed expression: ${expression}`);
            }
        }
    }

    if (typeof result !== 'number' || isNaN(result)) {
        throw new Error(`Expression produced NaN: ${expression}`);
    }
    if (!isFinite(result)) {
        throw new Error(`Expression result is infinite (division by zero?): ${expression}`);
    }

    return {
        expression: String(expression ?? result),
        result,
        formatted: Number.isInteger(result) ? String(result) : result.toPrecision(10).replace(/\.?0+$/, '')
    };
}

// ── NEW: Unit converter ───────────────────────────────────────────────────
// Conversion factors relative to a base unit per type.
const UNIT_TO_BASE = {
    // Length → metres
    mm: 0.001, millimeter: 0.001, millimeters: 0.001, millimetre: 0.001, millimetres: 0.001,
    cm: 0.01, centimeter: 0.01, centimeters: 0.01, centimetre: 0.01, centimetres: 0.01,
    m: 1, meter: 1, meters: 1, metre: 1, metres: 1,
    km: 1000, kilometer: 1000, kilometers: 1000, kilometre: 1000, kilometres: 1000,
    inch: 0.0254, in: 0.0254, inches: 0.0254,
    foot: 0.3048, feet: 0.3048, ft: 0.3048,
    yard: 0.9144, yards: 0.9144, yd: 0.9144,
    mile: 1609.344, miles: 1609.344, mi: 1609.344,
    // Weight → kg
    mg: 0.000001, milligram: 0.000001, milligrams: 0.000001,
    g: 0.001, gram: 0.001, grams: 0.001,
    kg: 1, kilogram: 1, kilograms: 1, kilo: 1, kilos: 1,
    oz: 0.0283495, ounce: 0.0283495, ounces: 0.0283495,
    lb: 0.453592, lbs: 0.453592, pound: 0.453592, pounds: 0.453592,
    tonne: 1000, tonnes: 1000, ton: 907.185, tons: 907.185,
    // Volume → litres
    ml: 0.001, milliliter: 0.001, milliliters: 0.001, millilitre: 0.001, millilitres: 0.001,
    l: 1, liter: 1, litre: 1, liters: 1, litres: 1,
    gallon: 3.78541, gallons: 3.78541, gal: 3.78541,
    pint: 0.473176, pints: 0.473176, pt: 0.473176,
    cup: 0.236588, cups: 0.236588,
    // Speed → km/h
    'km/h': 1, kph: 1, mph: 1.60934, mps: 3.6, knot: 1.852, knots: 1.852,
    // Digital storage → bytes
    b: 1, byte: 1, bytes: 1,
    kb: 1024, kilobyte: 1024, kilobytes: 1024,
    mb: 1048576, megabyte: 1048576, megabytes: 1048576,
    gb: 1073741824, gigabyte: 1073741824, gigabytes: 1073741824,
    tb: 1099511627776, terabyte: 1099511627776, terabytes: 1099511627776,
};

// Unit type groups — used to detect mismatched conversions
const UNIT_TYPES = {
    length: [
        'mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres',
        'cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres',
        'm', 'meter', 'meters', 'metre', 'metres',
        'km', 'kilometer', 'kilometers', 'kilometre', 'kilometres',
        'inch', 'in', 'inches', 'foot', 'feet', 'ft', 'yard', 'yards', 'yd', 'mile', 'miles', 'mi'
    ],
    weight: [
        'mg', 'milligram', 'milligrams',
        'g', 'gram', 'grams',
        'kg', 'kilogram', 'kilograms', 'kilo', 'kilos',
        'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds', 'tonne', 'tonnes', 'ton', 'tons'
    ],
    volume: [
        'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres',
        'l', 'liter', 'litre', 'liters', 'litres',
        'gallon', 'gallons', 'gal', 'pint', 'pints', 'pt', 'cup', 'cups'
    ],
    speed: ['km/h', 'kph', 'mph', 'mps', 'knot', 'knots'],
    storage: ['b', 'byte', 'bytes', 'kb', 'kilobyte', 'kilobytes', 'mb', 'megabyte', 'megabytes', 'gb', 'gigabyte', 'gigabytes', 'tb', 'terabyte', 'terabytes'],
};

const UNIT_TYPE_LOOKUP = new Map();
for (let i = 0; i < Object.keys(UNIT_TYPES).length; i++) {
    const type = Object.keys(UNIT_TYPES)[i];
    const units = UNIT_TYPES[type];
    for (let j = 0; j < units.length; j++) {
        UNIT_TYPE_LOOKUP.set(units[j], type);
    }
}

function getUnitType(unit) {
    return UNIT_TYPE_LOOKUP.get(unit.toLowerCase()) || null;
}

function convertUnits(params = {}) {
    params = params || {};
    const amount = params.amount ?? params.value ?? params.val ?? params.n;
    const from = params.from ?? params.source ?? params.src;
    const to = params.to ?? params.target ?? params.dest;
    const fromType = params.fromType ?? params.type;

    if (amount === undefined || from === undefined || to === undefined) throw new Error('Missing amount, from, or to');
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount)) throw new Error('Conversion amount must be a finite number');
    const fromKey = String(from).toLowerCase().trim();
    const toKey = String(to).toLowerCase().trim();

    // ── Temperature (special: not ratio-based) ──────────────────────────
    const normalizeTemp = (u) => {
        if (!u || typeof u !== 'string') return null;
        const cleaned = u.toLowerCase().replace(/^(?:deg(?:rees?)?|°)\s*/g, '').trim();
        const map = {
            c: 'C', celsius: 'C', centigrade: 'C',
            f: 'F', fahrenheit: 'F',
            k: 'K', kelvin: 'K'
        };
        return map[cleaned] || map[u.toLowerCase().trim()] || null;
    };
    const fromTemp = normalizeTemp(fromKey);
    const toTemp = normalizeTemp(toKey);

    if (fromTemp || toTemp) {
        if (!fromTemp || !toTemp) throw new Error(`Mixed temperature/non-temperature units`);
        let celsius;
        if (fromTemp === 'C') celsius = numericAmount;
        else if (fromTemp === 'F') celsius = (numericAmount - 32) * 5 / 9;
        else celsius = numericAmount - 273.15; // K

        let result;
        if (toTemp === 'C') result = celsius;
        else if (toTemp === 'F') result = celsius * 9 / 5 + 32;
        else result = celsius + 273.15; // K

        return {
            amount: numericAmount, from, to,
            result: parseFloat(result.toFixed(4)),
            formatted: `${parseFloat(result.toFixed(4))}°${toTemp}`
        };
    }

    // ── Ratio-based units ─────────────────────────────────────────────────
    const fromFactor = UNIT_TO_BASE[fromKey];
    const toFactor = UNIT_TO_BASE[toKey];
    if (!fromFactor) throw new Error(`Unknown unit: ${from}`);
    if (!toFactor) throw new Error(`Unknown unit: ${to}`);

    const fromTypeResolved = fromType ?? getUnitType(fromKey);
    const toTypeResolved = getUnitType(toKey);
    if (fromTypeResolved && toTypeResolved && fromTypeResolved !== toTypeResolved) {
        throw new Error(`Incompatible units: "${from}" (${fromTypeResolved}) ≠ "${to}" (${toTypeResolved})`);
    }

    const result = (numericAmount * fromFactor) / toFactor;
    return {
        amount: numericAmount, from, to,
        result: parseFloat(result.toPrecision(8)),
        formatted: `${parseFloat(result.toPrecision(8))} ${to}`
    };
}

// ── NEW: Countdown to date ────────────────────────────────────────────────
function countdownTool(params) {
    const { target } = params;

    // Compute fresh each call so year-boundary cases are always correct
    const now = new Date();
    const thisYear = now.getFullYear();
    const nextYear = thisYear + 1;

    const thanksgivingDate = (() => {
        const nov1 = new Date(thisYear, 10, 1);
        const thu = (11 - nov1.getDay()) % 7;
        return new Date(thisYear, 10, 1 + thu + 21).toISOString().slice(0, 10);
    })();

    const namedDates = {
        'christmas': `${thisYear}-12-25`,
        'new year': `${nextYear}-01-01`,
        "new year's": `${nextYear}-01-01`,
        "new year's day": `${nextYear}-01-01`,
        'halloween': `${thisYear}-10-31`,
        'valentine': `${thisYear}-02-14`,
        "valentine's day": `${thisYear}-02-14`,
        'thanksgiving': thanksgivingDate,
        'independence day': `${thisYear}-07-04`,
        'july 4': `${thisYear}-07-04`,
        "new year's eve": `${thisYear}-12-31`,
    };

    const key = target.toLowerCase().trim();
    const resolvedDate = namedDates[key] ?? target;

    const targetDate = new Date(resolvedDate);
    if (isNaN(targetDate)) throw new Error(`Cannot parse date: "${target}"`);

    // If named date has already passed this year, bump to next year
    if (targetDate < now && namedDates[key]) {
        targetDate.setFullYear(targetDate.getFullYear() + 1);
    }

    const diffMs = targetDate - now;
    const isPast = diffMs < 0;
    const absDiff = Math.abs(diffMs);
    const days = Math.floor(absDiff / 86400000);
    const hours = Math.floor((absDiff % 86400000) / 3600000);
    const minutes = Math.floor((absDiff % 3600000) / 60000);

    return {
        target,
        date: targetDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
        days,
        hours,
        minutes,
        direction: isPast ? 'ago' : 'remaining',
        summary: isPast
            ? `${days} days, ${hours} hours ago`
            : `${days} days, ${hours} hours, ${minutes} minutes remaining`
    };
}

// ── NEW: Base64 encode/decode ─────────────────────────────────────────────
function base64Tool(params) {
    const { mode, value } = params;
    if (!value) throw new Error('No value provided');

    if (mode === 'encode') {
        // Use TextEncoder so non-ASCII (UTF-8) strings encode correctly
        const bytes = new TextEncoder().encode(value);
        const binStr = Array.from(bytes).map(b => String.fromCharCode(b)).join('');
        const encoded = btoa(binStr);
        return { mode: 'encode', input: value, result: encoded };
    }

    if (mode === 'decode') {
        try {
            const binStr = atob(value);
            const bytes = Uint8Array.from(binStr, c => c.charCodeAt(0));
            const decoded = new TextDecoder().decode(bytes);
            return { mode: 'decode', input: value, result: decoded };
        } catch {
            throw new Error('Invalid Base64 string');
        }
    }

    throw new Error(`Unknown base64 mode: ${mode}`);
}

// ── NEW: Color info / conversion ──────────────────────────────────────────
function colorTool(params) {
    const { mode, hex, r, g, b } = params;

    function hexToRgb(h) {
        const clean = String(h || '000000').replace(/^#/, '').padEnd(6, '0');
        const full = clean.length === 3
            ? clean.split('').map(c => c + c).join('')
            : clean;
        return {
            r: parseInt(full.slice(0, 2), 16) || 0,
            g: parseInt(full.slice(2, 4), 16) || 0,
            b: parseInt(full.slice(4, 6), 16) || 0
        };
    }

    function rgbToHex(r, g, b) {
        return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
    }

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h = 0, s = 0, l = (max + min) / 2;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
                case g: h = ((b - r) / d + 2) / 6; break;
                case b: h = ((r - g) / d + 4) / 6; break;
            }
        }
        return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
    }

    function rgbToHsv(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
        let h = 0;
        if (d !== 0) {
            switch (max) {
                case r: h = ((g - b) / d % 6) * 60; break;
                case g: h = ((b - r) / d + 2) * 60; break;
                case b: h = ((r - g) / d + 4) * 60; break;
            }
        }
        return { h: Math.round(h < 0 ? h + 360 : h), s: Math.round(max ? (d / max) * 100 : 0), v: Math.round(max * 100) };
    }

    function rgbToCmyk(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const k = 1 - Math.max(r, g, b);
        if (k === 1) return { c: 0, m: 0, y: 0, k: 100 };
        return {
            c: Math.round(((1 - r - k) / (1 - k)) * 100),
            m: Math.round(((1 - g - k) / (1 - k)) * 100),
            y: Math.round(((1 - b - k) / (1 - k)) * 100),
            k: Math.round(k * 100)
        };
    }

    let rgb;
    if (mode === 'hex') {
        rgb = hexToRgb(hex);
    } else if (mode === 'rgb') {
        rgb = { r: Math.round(r), g: Math.round(g), b: Math.round(b) };
    } else {
        throw new Error(`Unknown color mode: ${mode}`);
    }

    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    const cmyk = rgbToCmyk(rgb.r, rgb.g, rgb.b);

    return {
        hex: rgbToHex(rgb.r, rgb.g, rgb.b),
        rgb: `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`,
        hsl: `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`,
        hsv: `hsv(${hsv.h}, ${hsv.s}%, ${hsv.v}%)`,
        cmyk: `cmyk(${cmyk.c}%, ${cmyk.m}%, ${cmyk.y}%, ${cmyk.k}%)`,
        values: { rgb, hsl, hsv, cmyk }
    };
}

// ── NEW: Hash (SubtleCrypto — available in workers) ───────────────────────
async function hashTool(params) {
    const { algorithm, value } = params;
    if (!value) throw new Error('No value to hash');
    if (!algorithm) throw new Error('No algorithm provided');

    const algo = algorithm.toLowerCase().replace('-', '');

    if (algo === 'md5') {
        throw new Error('MD5 is not supported in the browser crypto API. Use sha256 or sha512 instead.');
    }

    // Normalise algorithm name for SubtleCrypto
    const algoMap = { sha1: 'SHA-1', sha256: 'SHA-256', sha512: 'SHA-512' };
    const subtleAlgo = algoMap[algo];
    if (!subtleAlgo) throw new Error(`Unknown algorithm: ${algorithm}`);

    const data = new TextEncoder().encode(value);
    const buffer = await crypto.subtle.digest(subtleAlgo, data);
    const hex = Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');

    return { algorithm: subtleAlgo, input: value, hash: hex };
}

// ── NEW: Dice, coin flip, random range ────────────────────────────────────
// Cryptographically secure random float in [0, 1)
function _cryptoRandom() {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] / (0xFFFFFFFF + 1);
}

function randomTool(params = {}) {
    params = params || {};
    let mode = (params.mode ?? params.type ?? '').toString().toLowerCase().trim();

    if (mode === 'die' || mode === 'dice' || mode === 'roll') mode = 'dice';
    else if (mode === 'coin' || mode === 'flip' || mode === 'toss' || mode === 'coinflip' || mode === 'coin_flip') mode = 'coin';
    else if (mode === 'range' || mode === 'number' || mode === 'int' || mode === 'integer' || mode === 'between') mode = 'range';
    else if (!mode) {
        if (params.sides !== undefined || params.dice !== undefined || params.count !== undefined) mode = 'dice';
        else if (params.min !== undefined || params.max !== undefined || params.from !== undefined || params.to !== undefined) mode = 'range';
        else mode = 'dice';
    }

    if (mode === 'coin') {
        const flip = _cryptoRandom() < 0.5 ? 'Heads' : 'Tails';
        return { mode: 'coin', result: flip };
    }

    if (mode === 'range') {
        const minVal = params.min ?? params.from ?? params.lo ?? 1;
        const maxVal = params.max ?? params.to ?? params.hi ?? 100;
        const parsedMin = Number.parseInt(minVal, 10);
        const parsedMax = Number.parseInt(maxVal, 10);
        if (!Number.isFinite(parsedMin) || !Number.isFinite(parsedMax)) {
            throw new Error('Random range requires integer bounds');
        }
        const lo = Math.min(parsedMin, parsedMax);
        const hi = Math.max(parsedMin, parsedMax);
        const result = Math.floor(_cryptoRandom() * (hi - lo + 1)) + lo;
        return { mode: 'range', min: lo, max: hi, result };
    }

    if (mode === 'dice') {
        let count = params.count ?? 1;
        let sides = params.sides ?? 6;
        if (typeof params.dice === 'string') {
            const dm = params.dice.match(/^(\d*)d(\d+)$/i);
            if (dm) {
                count = dm[1] ? Number.parseInt(dm[1], 10) : 1;
                sides = Number.parseInt(dm[2], 10);
            }
        }
        const parsedCount = Number.parseInt(count, 10);
        const parsedSides = Number.parseInt(sides, 10);
        if (!Number.isFinite(parsedCount) || !Number.isFinite(parsedSides)) {
            throw new Error('Dice requires integer count and sides');
        }
        const n = Math.max(1, Math.min(parsedCount, 100));
        const s = Math.max(2, Math.min(parsedSides, 1000));
        const rolls = Array.from({ length: n }, () => Math.floor(_cryptoRandom() * s) + 1);
        const total = rolls.reduce((a, b) => a + b, 0);
        return { mode: 'dice', dice: `${n}d${s}`, rolls, total };
    }

    throw new Error(`Unknown random mode: ${mode}`);
}

function helpTool(params) {
    const { text, toolName } = params;
    return { text, toolName: toolName ?? null };
}

// ── NEW: IP lookup (ipapi.co, no key needed for basic use) ────────────────
async function ipTool(params) {
    const { target = 'self' } = params;

    const url = target === 'self'
        ? 'https://ipapi.co/json/'
        : `https://ipapi.co/${encodeURIComponent(target)}/json/`;

    const res = await fetch(url, {
        headers: { 'Accept': 'application/json' }
    });
    if (!res.ok) throw new Error(`IP lookup failed (${res.status})`);

    const d = await res.json();
    if (d.error) throw new Error(d.reason ?? `IP lookup error: ${d.error}`);

    return {
        ip: d.ip,
        city: d.city,
        region: d.region,
        country: d.country_name,
        country_code: d.country_code,
        postal: d.postal,
        latitude: d.latitude,
        longitude: d.longitude,
        timezone: d.timezone,
        isp: d.org,
    };
}

// ── ASCII Art ─────────────────────────────────────────────────────────────
async function asciiArtTool(params) {
    const { text } = params;
    if (!text) throw new Error('ascii_art requires a text parameter');
    // Rendered fully offline (the old external API is dead). `font` is accepted but ignored.
    return renderAsciiBanner(String(text).slice(0, 40));
}

// 5x5 block font, rows separated by '/'
const ASCII_FONT = {
    A: ' ### /#   #/#####/#   #/#   #', B: '#### /#   #/#### /#   #/#### ',
    C: ' ####/#    /#    /#    / ####', D: '#### /#   #/#   #/#   #/#### ',
    E: '#####/#    /#### /#    /#####', F: '#####/#    /#### /#    /#    ',
    G: ' ####/#    /# ###/#   #/ ####', H: '#   #/#   #/#####/#   #/#   #',
    I: '#####/  #  /  #  /  #  /#####', J: '#####/   # /   # /#  # / ##  ',
    K: '#   #/#  # /###  /#  # /#   #', L: '#    /#    /#    /#    /#####',
    M: '#   #/## ##/# # #/#   #/#   #', N: '#   #/##  #/# # #/#  ##/#   #',
    O: ' ### /#   #/#   #/#   #/ ### ', P: '#### /#   #/#### /#    /#    ',
    Q: ' ### /#   #/# # #/#  # / ## #', R: '#### /#   #/#### /#  # /#   #',
    S: ' ####/#    / ### /    #/#### ', T: '#####/  #  /  #  /  #  /  #  ',
    U: '#   #/#   #/#   #/#   #/ ### ', V: '#   #/#   #/#   #/ # # /  #  ',
    W: '#   #/#   #/# # #/## ##/#   #', X: '#   #/ # # /  #  / # # /#   #',
    Y: '#   #/ # # /  #  /  #  /  #  ', Z: '#####/   # /  #  / #   /#####',
    0: ' ### /#  ##/# # #/##  #/ ### ', 1: '  #  / ##  /  #  /  #  /#####',
    2: ' ### /#   #/  ## / #   /#####', 3: '#### /    #/ ### /    #/#### ',
    4: '#   #/#   #/#####/    #/    #', 5: '#####/#    /#### /    #/#### ',
    6: ' ### /#    /#### /#   #/ ### ', 7: '#####/    #/   # /  #  / #   ',
    8: ' ### /#   #/ ### /#   #/ ### ', 9: ' ### /#   #/ ####/    #/ ### ',
    ' ': '     /     /     /     /     ', '!': '  #  /  #  /  #  /     /  #  ',
    '?': ' ### /#   #/  ## /     /  #  ', '.': '     /     /     /     /  #  ',
    ',': '     /     /     /  #  / #   ', '-': '     /     /#####/     /     ',
    '_': '     /     /     /     /#####', ':': '     /  #  /     /  #  /     ',
    "'": '  #  /  #  /     /     /     ', '+': '     /  #  /#####/  #  /     ',
    '=': '     /#####/     /#####/     ', '/': '    #/   # /  #  / #   /#    ',
    '*': '# # #/ ### /#####/ ### /# # #', '#': ' # # /#####/ # # /#####/ # # ',
    '<': '   # /  #  / #   /  #  /   # ', '>': ' #   /  #  /   # /  #  / #   '
};

function renderAsciiBanner(text) {
    const glyphs = [...text.toUpperCase()].map(ch => (ASCII_FONT[ch] || ASCII_FONT['?']).split('/'));
    const rows = [];
    for (let r = 0; r < 5; r++) rows.push(glyphs.map(g => g[r]).join(' ').replace(/\s+$/, ''));
    return rows.join('\n');
}

// ── Main message handler ──────────────────────────────────────────────────
export const TOOL_HANDLERS = {
    help: helpTool,
    weather: getWeather,
    websearch: getWebSearch,
    web_search: getWebSearch,
    duckduckgo: getWebSearch,
    duckduckgo_search: getWebSearch,
    ddg: getWebSearch,
    ddg_search: getWebSearch,
    search_web: getWebSearch,
    google: getWebSearch,
    google_search: getWebSearch,
    bing: getWebSearch,
    bing_search: getWebSearch,
    wikipedia: getWikipedia,
    currency: getCurrency,
    time: getTime,
    uuid: generateUUID,
    password: generatePassword,
    palette: generatePalette,
    date: dateTool,
    file: readFile,

    search: searchIndex,
    index: indexDocument,
    calculator: calculatorTool,
    math: calculatorTool,
    calc: calculatorTool,
    convert: convertUnits,
    unit_convert: convertUnits,
    unit_converter: convertUnits,
    conversion: convertUnits,
    countdown: countdownTool,
    base64: base64Tool,
    color: colorTool,
    hash: hashTool,
    random: randomTool,
    dice: randomTool,
    coin: randomTool,
    ip: ipTool,
    ascii_art: asciiArtTool,
    fetch_page: fetchPageTool,
    fetch: fetchPageTool,
    read_page: fetchPageTool,
    web_fetch: fetchPageTool,
    sprite: generateSprite,

    // ── Scientific calculators ───────────────────────────────────────────────
    physics:                (p) => particlePhysics(p),
    particle_physics:       (p) => particlePhysics(p),
    particlephysics:        (p) => particlePhysics(p),
    relativity:             (p) => relativityCalc(p),
    linalg:                 (p) => linAlg(p),
    linear_algebra:         (p) => linAlg(p),
    linearalgebra:          (p) => linAlg(p),
    matrix:                 (p) => linAlg(p),
    diffeq:                 (p) => diffEq(p),
    differential_equations: (p) => diffEq(p),
};

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.onmessage = async (e) => {
        const { execId, tool, params } = e.data;

        // Ignore non-tool messages without an execId (e.g. init ping)
        if (!tool && !execId) return;

        try {
            if (!tool) throw new Error('No tool name specified');
            const toolKey = (tool ?? '').toString().toLowerCase().trim();
            const handler = TOOL_HANDLERS[toolKey];
            if (!handler) throw new Error(`Unknown tool: ${tool}`);
            const result = await handler(params);
            self.postMessage({ status: 'done', result, execId });
        } catch (err) {
            self.postMessage({ status: 'error', error: err.message, execId });
        }
    };
}
