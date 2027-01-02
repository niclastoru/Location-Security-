// ListenBrainz: öffentliche Hördaten, kostenlos und ohne Key (gemeinnützig, nur für nicht-kommerzielle Nutzung gratis).
// Die Cover kommen von Deezer.
const API = 'https://api.listenbrainz.org/1';
const HEADERS = { 'User-Agent': 'AkhiBot/1.0 (https://akhibot.com)' };

// Zeitraum -> der laufende, sonst der letzte volle. Am Montag gibt es für die neue Woche noch nichts.
const PERIODS = {
    week: [['this_week', 'this week'], ['week', 'last week']],
    month: [['this_month', 'this month'], ['month', 'last month']],
    year: [['this_year', 'this year'], ['year', 'last year']],
    all: [['all_time', 'all time']]
};
const KINDS = { artists: ['artists', 'artist_name'], songs: ['recordings', 'track_name'], albums: ['releases', 'release_name'] };

class FmError extends Error {} // Meldung ist für Nutzer gedacht
const OFFLINE = 'ListenBrainz does not answer right now. Please try again later.';

// Das erste Verbinden hängt dort manchmal, der zweite Versuch klappt dann meistens
async function load(path) {
    const get = async ms => {
        const res = await fetch(`${API}/${path}`, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
        if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
        return res;
    };
    return get(5000).catch(() => get(10000));
}

// null = noch keine Daten
async function call(path) {
    try {
        const res = await load(path);
        if (res.status === 204) return null;
        if (res.status === 404) throw new FmError('This ListenBrainz user does not exist.');
        if (res.status === 429) throw new FmError('ListenBrainz is busy. Please try again in a minute.');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()).payload;
    } catch (error) {
        if (error instanceof FmError) throw error;
        console.error('ListenBrainz:', error.message);
        throw new FmError(OFFLINE);
    }
}
const userPath = name => `user/${encodeURIComponent(name)}`;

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

// Richtige Schreibweise des Namens. Die Gesamtzahl antwortet bei falschen Namen nicht, deshalb diese Abfrage.
const findUser = async name => (await call(`${userPath(name)}/playing-now`))?.user_id || name;

// Gehörte Songs insgesamt, null = unbekannt
const getCount = name => call(`${userPath(name)}/listen-count`).then(data => data?.count ?? null, () => null);

const toTrack = ({ track_metadata: t, listened_at: at }, playing) =>
    ({ name: t.track_name || '', artist: t.artist_name || '', album: t.release_name || '', at: playing ? null : at || null, playing });

// Der laufende oder letzte Song und die davor
async function getRecent(name, limit = 4) {
    const [now, old] = await Promise.all([call(`${userPath(name)}/playing-now`).catch(() => null), call(`${userPath(name)}/listens?count=${limit}`)]);
    const tracks = [...(now?.listens || []).map(l => toTrack(l, true)), ...(old?.listens || []).map(l => toTrack(l, false))].slice(0, limit);
    if (tracks[0]) tracks[0].image = await findPicture('songs', tracks[0].artist, tracks[0].name);
    return tracks;
}

// { rows, label } oder null, wenn es für den Zeitraum nichts gibt
async function getTop(name, kind, period, limit = 5) {
    const [key, field] = KINDS[kind];
    for (const [range, label] of PERIODS[period]) {
        const list = (await call(`stats/${userPath(name)}/${key}?range=${range}&count=${limit}`))?.[key];
        if (!list?.length) continue;
        const rows = await Promise.all(list.slice(0, limit).map(async entry => {
            const artist = kind === 'artists' ? '' : entry.artist_name || '';
            return { name: entry[field] || '', artist, plays: entry.listen_count || 0, image: await findPicture(kind, artist, entry[field] || '') };
        }));
        return { rows, label };
    }
    return null;
}

module.exports = { FmError, findUser, getCount, getRecent, getTop, PERIODS, KINDS };
