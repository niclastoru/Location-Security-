// Radiosender aus dem freien Verzeichnis radio-browser.info
const { isIP } = require('net');

const SERVERS = ['https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info', 'https://all.api.radio-browser.info'];
const HEADERS = { 'User-Agent': 'DiscordBot (music)' };

async function search(params) {
    const query = new URLSearchParams({ hidebroken: 'true', is_https: 'true', order: 'clickcount', reverse: 'true', limit: '40', ...params });
    let lastError;
    for (const server of SERVERS) {
        try {
            const res = await fetch(`${server}/json/stations/search?${query}`, { headers: HEADERS, signal: AbortSignal.timeout(6000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
        } catch (error) {
            lastError = error;
        }
    }
    throw new Error(`Radio: ${lastError.message}`);
}

// Einträge kann jeder anlegen: nur https mit echtem Domainnamen, damit der Bot keine internen Adressen aufruft
function safeUrl(value) {
    try {
        const { protocol, hostname } = new URL(value);
        return protocol === 'https:' && hostname.includes('.') && !hostname.startsWith('[') && !isIP(hostname) && !/\.(local|internal|localhost)$/.test(hostname);
    } catch {
        return false;
    }
}

function toSongs(stations) {
    const seen = new Set();
    return stations.filter(s => !s.hls && safeUrl(s.url_resolved) && !seen.has(s.name.trim().toLowerCase()) && seen.add(s.name.trim().toLowerCase()))
        .map(s => ({
            source: 'Radio', live: true, id: s.stationuuid, stream: s.url_resolved, duration: 0,
            title: s.name.replace(/[_*`|]+/g, ' ').replace(/^[\s#-]+/, '').trim().slice(0, 80) || 'Radio', url: safeUrl(s.homepage) ? s.homepage : 'https://www.radio-browser.info',
            thumbnail: safeUrl(s.favicon) ? s.favicon : null
        }));
}

// ohne Suchtext: beliebte deutsche Sender mit aktuellen Hits
async function findStations(query) {
    if (!query) return toSongs(await search({ countrycode: 'DE', tagList: 'pop' }));
    const byName = toSongs(await search({ name: query }));
    return byName.length ? byName : toSongs(await search({ tag: query.toLowerCase() }));
}

// Viele Sender schicken alle paar Sekunden "Künstler - Titel" im Ton mit (ICY-Metadaten)
async function currentTitle(streamUrl) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
        const res = await fetch(streamUrl, { headers: { ...HEADERS, 'Icy-MetaData': '1' }, signal: abort.signal });
        const interval = Number(res.headers.get('icy-metaint'));
        if (!res.ok || !interval || interval > 1e6) return null;
        let data = Buffer.alloc(0);
        for await (const chunk of res.body) {
            data = Buffer.concat([data, chunk]);
            const length = data.length > interval ? data[interval] * 16 : null;
            if (length === null || data.length < interval + 1 + length) continue;
            const meta = data.subarray(interval + 1, interval + 1 + length).toString('utf8');
            return meta.match(/StreamTitle='(.*?)';/)?.[1].trim() || null;
        }
        return null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        abort.abort(); // Verbindung schließen
    }
}

module.exports = { findStations, currentTitle };
