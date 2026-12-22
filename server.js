// ============================================
// C2 DASHBOARD — NODE.JS (Railway)
// ============================================
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================
// CONFIG (ENV Railway)
// ============================================
const SOURCE_URL    = process.env.SOURCE_URL    || 'https://domain.com/bl/list.txt';
const CORS_PROXY    = process.env.CORS_PROXY    || 'https://domain.com/proxy/proxy.php';
const STALE_MINUTES = parseInt(process.env.STALE_MINUTES || '8', 10);
const AUTO_REFRESH  = parseInt(process.env.AUTO_REFRESH  || '10', 10);
const CACHE_FILE    = path.join(__dirname, '.cache_state.json');

// ============================================
// BROWSER-LIKE HEADERS (anti-blocking)
// ============================================
const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 Edg/123.0.0.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
];

const uaCache = new Map();

function pickUA(targetUrl) {
    if (!uaCache.has(targetUrl)) {
        uaCache.set(targetUrl, USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]);
    }
    return uaCache.get(targetUrl);
}

function buildBrowserHeaders(targetUrl) {
    let origin = '';
    let referer = '';
    try {
        const u = new URL(targetUrl);
        origin = u.origin;
        referer = u.origin + '/';
    } catch {}

    const headers = {
        'User-Agent': pickUA(targetUrl),
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
        'Accept-Encoding': 'gzip, deflate',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Ch-Ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
        'Sec-Ch-Ua-Mobile': '?0',
        'Sec-Ch-Ua-Platform': '"Windows"',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
    };

    if (origin)  headers['Origin']  = origin;
    if (referer) headers['Referer'] = referer;

    return headers;
}

// ============================================
// FETCH HELPER (browser-like + proxy fallback)
// ============================================
function buildProxyUrl(targetUrl) {
    try {
        const u = new URL(targetUrl);
        return `${CORS_PROXY.replace(/\/$/, '')}/${u.protocol.replace(':', '')}:/${u.host}${u.pathname}${u.search}`;
    } catch {
        return null;
    }
}

async function fetchText(url, timeoutMs = 10000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            method: 'GET',
            signal: controller.signal,
            headers: buildBrowserHeaders(url),
            redirect: 'follow',
            credentials: 'omit',
        });

        if (!res.ok) return null;

        const text = await res.text();
        return text && text.trim() !== '' ? text : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWithFallback(targetUrl) {
    let content = await fetchText(targetUrl);
    if (content !== null) {
        return { ok: true, content, viaProxy: false };
    }

    const proxyUrl = buildProxyUrl(targetUrl);
    if (proxyUrl) {
        content = await fetchText(proxyUrl);
        if (content !== null) {
            return { ok: true, content, viaProxy: true };
        }
    }

    return { ok: false, content: null, viaProxy: false };
}

// ============================================
// CACHE STATE
// ============================================
function loadCache() {
    try {
        if (fs.existsSync(CACHE_FILE)) {
            return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {};
        }
    } catch {}
    return {};
}

function saveCache(cache) {
    try {
        fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
    } catch (e) {
        console.error('Cache write failed:', e.message);
    }
}

// ============================================
// PROCESS MAPPING
// ============================================
const PROCESSES = [
    { key: 'g', label: 'Guardian' },
    { key: 'd', label: 'Master Daemon' },
    { key: 'r', label: 'Runner' },
    { key: 'w', label: 'Watchdog' },
];

// ============================================
// FETCH TARGET LIST (SOURCE_URL)
// ============================================
async function fetchTargetList() {
    const listRes = await fetchWithFallback(SOURCE_URL);
    if (!listRes.ok) {
        return { targets: [], error: 'Cannot fetch target list from SOURCE_URL' };
    }
    const targets = listRes.content
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));

    if (targets.length === 0) {
        return { targets: [], error: 'Target list is empty' };
    }
    return { targets, error: null };
}

// ============================================
// FETCH + PARSE SATU TARGET
// ============================================
async function fetchAndParseTarget(url, cache, now) {
    const res = await fetchWithFallback(url);

    const pids = {};
    let error = null;
    let raw = '';

    if (!res.ok) {
        error = 'C2 unreachable';
    } else {
        raw = res.content.trim();

        // ===== IDENTIK DENGAN PHP =====
        const regex = /([a-z])(\d+)/g;
        let match;
        while ((match = regex.exec(raw)) !== null) {
            pids[match[1]] = parseInt(match[2], 10);
        }

        if (Object.keys(pids).length === 0) error = 'No valid PID data';
        // ===============================
    }

    // --- Last Modified tracking (hash based) ---
    const rawHash = raw ? crypto.createHash('md5').update(raw).digest('hex') : null;
    if (!cache[url]) cache[url] = { hash: null, ts: null };
    const c = cache[url];

    let lastModifiedTs = null;
    if (rawHash !== null) {
        if (c.hash === rawHash && c.ts) {
            lastModifiedTs = c.ts;
        } else {
            lastModifiedTs = now;
            c.hash = rawHash;
            c.ts = now;
        }
    } else {
        lastModifiedTs = c.ts;
    }

    const isStale = lastModifiedTs && (now - lastModifiedTs) > STALE_MINUTES * 60;

    const status = {};
    let activeCount = 0;
    for (const p of PROCESSES) {
        const pid = pids[p.key] || 0;
        const active = pid > 0;
        if (active) activeCount++;
        status[p.key] = { label: p.label, pid, active };
    }
    const totalCount = PROCESSES.length;
    const deadCount  = totalCount - activeCount;

    const targetActive = (error === null && activeCount > 0 && !isStale) ? 1 : 0;

    let reason = 'OK';
    if (error !== null) reason = error;
    else if (isStale) reason = `Stale > ${STALE_MINUTES}m`;
    else if (activeCount === 0) reason = 'All PID dead';

    return {
        url,
        raw,
        lastModifiedTs,
        viaProxy: res.viaProxy,
        status,
        activeCount,
        deadCount,
        totalCount,
        targetActive,
        reason,
        error,
        isStale,
    };
}

// ============================================
// STATIC: public/index.html
// ============================================
app.use(express.static(path.join(__dirname, 'public')));

// ============================================
// ROUTES
// ============================================

// GET /api/targets — hanya list URL (cepat, tanpa fetch semua target)
app.get('/api/targets', async (req, res) => {
    try {
        const { targets, error } = await fetchTargetList();
        res.json({
            targets,
            listError: error,
            processes: PROCESSES,
            autoRefresh: AUTO_REFRESH,
            staleMinutes: STALE_MINUTES,
            lastCheck: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).replace('T', ' ') + ' WIB',
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/target?url=... — satu target (per-target countdown)
app.get('/api/target', async (req, res) => {
    try {
        const targetUrl = req.query.url;
        if (!targetUrl) {
            return res.status(400).json({ error: 'Missing url parameter' });
        }

        const cache = loadCache();
        const now = Math.floor(Date.now() / 1000);

        const result = await fetchAndParseTarget(targetUrl, cache, now);
        saveCache(cache);

        res.json({
            ...result,
            processes: PROCESSES,
            lastCheck: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).replace('T', ' ') + ' WIB',
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/data — semua target (backward compat, untuk debug)
app.get('/api/data', async (req, res) => {
    try {
        const cache = loadCache();
        const now = Math.floor(Date.now() / 1000);
        const { targets, error: listError } = await fetchTargetList();

        const results = await Promise.all(
            targets.map(url => fetchAndParseTarget(url, cache, now))
        );
        saveCache(cache);

        const activeTargets = results.filter(r => r.targetActive).length;
        const deadTargets   = results.length - activeTargets;

        res.json({
            listError,
            targets: results,
            summary: {
                total: results.length,
                active: activeTargets,
                dead: deadTargets,
            },
            lastCheck: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).replace('T', ' ') + ' WIB',
            processes: PROCESSES,
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================
// START
// ============================================
app.listen(PORT, () => {
    console.log(`C2 Dashboard running on port ${PORT}`);
    console.log(`SOURCE_URL = ${SOURCE_URL}`);
    console.log(`CORS_PROXY = ${CORS_PROXY}`);
    console.log(`STALE_MINUTES = ${STALE_MINUTES}`);
    console.log(`AUTO_REFRESH = ${AUTO_REFRESH}`);
});
