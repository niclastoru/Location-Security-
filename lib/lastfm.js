// Last.fm: öffentliche Hördaten. Braucht LASTFM_API_KEY.
// Bilder kommen von Deezer, denn die Nutzungsregeln von Last.fm erlauben deren Bilder nicht.
const API = 'https://ws.audioscrobbler.com/2.0/';
const HEADERS = { 'User-Agent': 'AkhiBot/1.0 (https://akhibot.com)' };

const PERIODS = { week: '7day', month: '1month', year: '12month', all: 'overall' };
const KINDS = { artists: ['topartists', 'artist'], songs: ['toptracks', 'track'], albums: ['topalbums', 'album'] };

class FmError extends Error {} // Meldung ist für Nutzer gedacht
const MESSAGES = {
    6: 'This Last.fm user does not exist.',
    17: 'This Last.fm profile is private. Turn off "Hide recent listening" in the Last.fm privacy settings.',
    10: 'The Last.fm key of the bot is wrong. The bot owner has to check `LASTFM_API_KEY`.',
    29: 'Last.fm is busy. Please try again in a minute.'
};

const list = value => (value == null ? [] : [].concat(value)); // ein einzelner Eintrag kommt ohne Liste
const hasKey = () => Boolean(process.env.LASTFM_API_KEY);

async function call(method, params) {
    const query = new URLSearchParams({ method, format: 'json', ...params, api_key: process.env.LASTFM_API_KEY });
    let res;
    try {
        res = await fetch(`${API}?${query}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
    } catch (error) {
        console.error('Last.fm:', error.name);
        throw new FmError('Last.fm does not answer right now. Please try again later.');
    }
    const data = await res.json().catch(() => ({})); // Fehler stehen im Text, manchmal trotz Status 200
    if (res.ok && !data.error) return data;
    if (res.status === 429) throw new FmError(MESSAGES[29]);
    if (!MESSAGES[data.error]) console.error(`Last.fm: HTTP ${res.status}, Fehler ${data.error ?? '-'}`); // 26: Key gesperrt
    throw new FmError(MESSAGES[data.error] || 'Last.fm does not answer right now. Please try again later.');
}

// kind -> [Suche bei Deezer, Bild und Künstler des Treffers]
const SOURCES = {
    artists: ['search/artist', hit => [hit.picture_medium, hit.name]],
    songs: ['search', hit => [hit.album?.cover_medium, hit.artist?.name]],
    albums: ['search/album', hit => [hit.cover_medium, hit.artist?.name]]
};
const simple = value => String(value || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
async function findPicture(kind, artist, name) {
    const [path, read] = SOURCES[kind];
    const wanted = simple(kind === 'artists' ? name : artist);
    try {
        const q = kind === 'artists' ? name : `${artist} ${name}`;
        const res = await fetch(`https://api.deezer.com/${path}?limit=5&q=${encodeURIComponent(q)}`, { headers: HEADERS, signal: AbortSignal.timeout(5000) });
        for (const [url, by] of ((await res.json()).data || []).map(read)) {
            const found = simple(by);
            if (url && found && wanted && (found.includes(wanted) || wanted.includes(found))) return url; // sonst lieber kein Bild als ein falsches
        }
    } catch { /* dann ohne Bild */ }
    return null;
}

async function getUser(name) {
    const { user } = await call('user.getinfo', { user: name });
    return { name: user.name, plays: Number(user.playcount) || 0 };
}

// Der laufende oder letzte Song und die davor
async function getRecent(name, limit = 4) {
    const { recenttracks } = await call('user.getrecenttracks', { user: name, limit });
    const tracks = list(recenttracks?.track).map(t => ({
        name: t.name, artist: t.artist?.['#text'] || t.artist?.name || '', album: t.album?.['#text'] || '',
        playing: t['@attr']?.nowplaying === 'true', at: Number(t.date?.uts) || null
    })).slice(0, limit);
    if (tracks[0]) tracks[0].image = await findPicture('songs', tracks[0].artist, tracks[0].name);
    return tracks;
}

// Wie oft der Nutzer den Song schon gehört hat, null = unbekannt
async function getPlays(name, track) {
    try {
        const data = await call('track.getinfo', { username: name, artist: track.artist, track: track.name });
        return data.track?.userplaycount == null ? null : Number(data.track.userplaycount);
    } catch {
        return null;
    }
}

async function getTop(name, kind, period, limit = 5) {
    const [key, item] = KINDS[kind];
    const data = await call(`user.get${key}`, { user: name, period: PERIODS[period], limit });
    return Promise.all(list(data[key]?.[item]).slice(0, limit).map(async entry => {
        const artist = kind === 'artists' ? '' : entry.artist?.name || '';
        return { name: entry.name, artist, plays: Number(entry.playcount) || 0, image: await findPicture(kind, artist, entry.name) };
    }));
}

module.exports = { FmError, hasKey, getUser, getRecent, getPlays, getTop, PERIODS, KINDS };
