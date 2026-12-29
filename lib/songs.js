// Songs finden: Deezer liefert Namen, Länge und Charts. Den Ton liefert der offizielle Upload des Künstlers
// auf SoundCloud oder Audius. Viele große Labels verschlüsseln ihre Songs dort, dann bleibt die
// offizielle 30-Sekunden-Vorschau von Deezer.
// Die SoundCloud-Schnittstelle ist die der Webseite, also inoffiziell: Sie kann sich jederzeit ändern.

const AUDIUS = 'https://api.audius.co/v1';
const APP = 'app_name=discord-music-bot';
const HEADERS = { 'User-Agent': 'DiscordBot (music)' };

async function getJson(url, signal = AbortSignal.timeout(10000)) {
    const res = await fetch(url, { headers: HEADERS, signal });
    if (!res.ok) throw Object.assign(new Error(`${new URL(url).hostname}: HTTP ${res.status}`), { status: res.status });
    return res.json();
}
// Ausfall einer Quelle soll die nächste nicht verhindern
const optional = (promise, fallback) => promise.catch(error => {
    console.warn('Musik:', error.message);
    return fallback;
});

const words = value => value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [];
const share = (needed, text) => {
    const available = new Set(words(text));
    const list = words(needed);
    return list.length ? list.filter(w => available.has(w)).length / list.length : 0;
};
// "(feat. X)" und "- Remastered 2011" stören bei der Suche
const plainTitle = title => title.replace(/\s*[([](?:feat|ft|with)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s*[([][^)\]]*\bremaster[^)\]]*[)\]]/gi, '').replace(/\s+-\s+.*(?:remaster|version|edit).*$/i, '').trim() || title;

// Remix, Cover usw. nur, wenn danach gesucht wurde
const VARIANTS = /\b(remix|nightcore|sped|speed|slowed|reverb|cover|karaoke|instrumental|live|8d|bass ?boosted|mashup|edit|loop|hour|type beat|bootleg|flip)\b/gi;
const variants = value => new Set((value.match(VARIANTS) || []).map(v => v.toLowerCase()));

// ===================== DEEZER =====================
const fromDeezer = t => ({
    id: t.id, url: `https://www.deezer.com/track/${t.id}`,
    artist: t.artist.name, track: plainTitle(t.title), duration: t.duration,
    thumbnail: t.album?.cover_big || null
});

async function findInCatalog(query) {
    const { data = [] } = await getJson(`https://api.deezer.com/search?limit=5&q=${encodeURIComponent(query)}`);
    const asked = [...variants(query)];
    const match = data.find(t => share(query, `${t.artist.name} ${t.title}`) >= 0.6 && asked.every(v => variants(t.title).has(v)));
    return match ? fromDeezer(match) : null;
}

async function getCharts(limit = 10) {
    const { data = [] } = await getJson(`https://api.deezer.com/chart/0/tracks?limit=${limit}`);
    return data.map(fromDeezer);
}

// ===================== SOUNDCLOUD =====================
let clientId = null;
async function loadClientId() {
    const res = await fetch('https://soundcloud.com/discover', { headers: HEADERS, signal: AbortSignal.timeout(10000) });
    const id = (await res.text()).match(/"hydratable":"apiClient","data":\{"id":"(\w+)"/)?.[1];
    if (!id) throw new Error('SoundCloud: no client id');
    return id;
}

async function soundcloud(url) {
    const get = async () => {
        clientId ||= await loadClientId();
        return getJson(`${url}${url.includes('?') ? '&' : '?'}client_id=${clientId}`);
    };
    try {
        return await get();
    } catch (error) {
        if (error.status !== 401) throw error;
        clientId = null; // abgelaufen: einmal neu holen
        return get();
    }
}

// Verschlüsselte Fassungen und 30-Sekunden-Ausschnitte (SoundCloud Go+) gehören Abonnenten und werden ausgelassen
const playable = track => ['progressive', 'hls']
    .map(protocol => track.media?.transcodings?.find(t => t.format.protocol === protocol && !t.snipped)).find(Boolean);

// wanted: Eintrag aus dem Katalog. Dann zählt nur der Kanal des Künstlers, damit kein Cover als Original läuft
function rate(track, query, wanted) {
    const allowed = variants(wanted ? wanted.track : query);
    if ([...variants(track.title)].some(v => !allowed.has(v))) return 0;
    if (wanted) {
        const official = track.user.verified && share(track.user.username, wanted.artist) === 1;
        if (!official || share(wanted.track, track.title) < 1 || Math.abs(track.duration / 1000 - wanted.duration) > 8) return 0;
        return 1;
    }
    const points = share(query, `${track.title} ${track.publisher_metadata?.artist || ''} ${track.user.username}`);
    return points < 0.6 ? 0 : points + (track.user.verified ? 0.5 : 0) + Math.log10((track.playback_count || 0) + 1) / 10;
}

async function searchSoundCloud(query, wanted) {
    const text = wanted ? `${wanted.artist} ${wanted.track}` : query;
    const { collection = [] } = await soundcloud(`https://api-v2.soundcloud.com/search/tracks?limit=30&q=${encodeURIComponent(text)}`);
    const [best] = collection.filter(t => t.user && t.title && playable(t))
        .map(track => ({ track, points: rate(track, query, wanted) }))
        .filter(r => r.points > 0).sort((a, b) => b.points - a.points);
    if (!best) return null;
    const { track } = best;
    const artist = wanted?.artist || track.publisher_metadata?.artist || track.user.username;
    return {
        source: 'SoundCloud', id: track.id, url: track.permalink_url,
        title: wanted ? `${wanted.artist} - ${wanted.track}` : track.title,
        artist, track: wanted?.track || track.title,
        duration: Math.round(track.duration / 1000),
        thumbnail: wanted?.thumbnail || track.artwork_url?.replace('-large.', '-t500x500.') || null
    };
}

async function openSoundCloud(song, signal) {
    // Adressen laufen ab, deshalb erst beim Abspielen holen
    const track = await soundcloud(`https://api-v2.soundcloud.com/tracks/${song.id}`);
    const format = playable(track);
    if (!format) throw new Error('SoundCloud: not playable');
    const { url } = await soundcloud(`${format.url}?track_authorization=${encodeURIComponent(track.track_authorization)}`);
    if (!url?.startsWith('https://')) throw new Error('SoundCloud: no stream');
    // HLS besteht aus vielen Teilen, die lädt ffmpeg selbst
    return format.format.protocol === 'hls' ? url : openStream(url, signal);
}

// ===================== AUDIUS =====================
async function searchAudius(query, wanted) {
    const { data = [] } = await getJson(`${AUDIUS}/tracks/search?query=${encodeURIComponent(query)}&${APP}`);
    const track = data.find(t => t.is_streamable !== false && (wanted
        ? share(t.user.name, wanted.artist) === 1 && share(wanted.track, t.title) === 1 && ![...variants(t.title)].some(v => !variants(wanted.track).has(v))
        : share(query, `${t.user.name} ${t.title}`) >= 0.6));
    if (!track) return null;
    return {
        source: 'Audius', id: track.id, url: `https://audius.co${track.permalink}`,
        title: `${track.user.name} - ${track.title}`, artist: track.user.name, track: track.title,
        duration: track.duration, thumbnail: track.artwork?.['480x480'] || null
    };
}

async function openStream(url, signal) {
    const res = await fetch(url, { headers: HEADERS, signal });
    if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
    return res.body;
}

// ===================== ÖFFENTLICH =====================
// query: Suchtext oder ein Eintrag aus getCharts()
async function findSong(query) {
    const wanted = typeof query === 'string' ? await optional(findInCatalog(query), null) : query;
    if (!wanted) return await optional(searchSoundCloud(query), null) || optional(searchAudius(query), null);
    const text = `${wanted.artist} ${wanted.track}`;
    return await optional(searchSoundCloud(text, wanted), null) || await optional(searchAudius(text, wanted), null) ||
        { ...wanted, source: 'Deezer', title: `${wanted.artist} - ${wanted.track}`, duration: 30, preview: true };
}

async function openPreview(song, signal) {
    const { preview } = await getJson(`https://api.deezer.com/track/${song.id}`);
    if (!preview?.startsWith('https://')) throw new Error('Deezer: no preview');
    return openStream(preview, signal);
}

// liefert einen Web-Stream oder die Adresse einer HLS-Liste
function openSong(song, signal) {
    if (song.source === 'SoundCloud') return openSoundCloud(song, signal);
    if (song.source === 'Audius') return openStream(`${AUDIUS}/tracks/${encodeURIComponent(song.id)}/stream?${APP}`, signal);
    if (song.source === 'Deezer') return openPreview(song, signal);
    return openStream(song.stream, signal); // Radio und eigene Dateien
}

// { title, text } oder null. song: { artist, track, duration } oder Suchtext
async function findLyrics(song) {
    const wanted = typeof song === 'string' ? await optional(findInCatalog(song), null) : song;
    const search = params => getJson(`https://lrclib.net/api/search?${new URLSearchParams(params)}`);
    let results = wanted ? await search({ track_name: wanted.track, artist_name: wanted.artist }) : [];
    if (!results.length) {
        const text = typeof song === 'string' ? song : `${song.artist} ${song.track}`;
        results = (await search({ q: text })).filter(r => share(text, `${r.artistName} ${r.trackName}`) >= 0.6);
    }
    const distance = r => (wanted?.duration && !wanted.preview ? Math.abs(r.duration - wanted.duration) : 0);
    const [best] = results.filter(r => r.plainLyrics || r.instrumental).sort((a, b) => distance(a) - distance(b));
    if (!best) return null;
    return { title: `${best.artistName} - ${best.trackName}`, text: best.plainLyrics || '🎹 *Instrumental*' };
}

module.exports = { findSong, openSong, getCharts, findLyrics };
