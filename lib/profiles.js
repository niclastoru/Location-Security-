// Öffentliche Profile laden. Alle Plattformen liefern dasselbe Format:
// { url, username, name, avatar, bio, verified, stats: [[Name, Zahl]], postsTitle, posts: [{ image, count }], note }
// Roblox und Instagram haben eine offizielle Schnittstelle. TikTok und Snapchat werden aus den
// öffentlichen Seiten gelesen: Ändern sie den Aufbau, muss der Code hier angepasst werden.

class ProfileError extends Error {} // Meldung ist für Nutzer gedacht
class NotFound extends ProfileError {
    constructor() { super('This user does not exist.'); }
}

const HEADERS = { 'User-Agent': 'DiscordBot (profile card)', 'Accept-Language': 'en-US,en;q=0.9' };
const MAX_POSTS = 5;

async function request(url, options = {}) {
    const res = await fetch(url, { ...options, headers: { ...HEADERS, ...options.headers }, signal: AbortSignal.timeout(10000) });
    if (res.status === 404) throw new NotFound();
    if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
    return res;
}
const getJson = async (url, options) => (await request(url, options)).json();

// Zusatzdaten dürfen fehlen, das Profil soll trotzdem erscheinen
const optional = (promise, fallback) => promise.catch(error => {
    console.warn('Profil:', error.message);
    return fallback;
});

// ===================== TIKTOK =====================
const decode = value => value.replace(/&#x([\da-f]+);/gi, (all, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (all, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// "2.8m" -> 2800000
const parseCount = value => Math.round(parseFloat(value) * ({ k: 1e3, m: 1e6, b: 1e9 }[value.slice(-1).toLowerCase()] || 1));

// Link-Vorschau, die TikTok für Bots bereitstellt: gerundete Zahlen, keine Videos
async function tiktokPreview(name) {
    const html = await (await request(`https://www.tiktok.com/@${name}`)).text();
    const meta = key => decode(html.match(new RegExp(`property="og:${key}" content="([^"]*)"`))?.[1] || '');
    const counts = meta('description').match(/([\d.]+[kmb]?) Followers, ([\d.]+[kmb]?) Following, ([\d.]+[kmb]?) Likes/i);
    if (!counts) {
        if (/Visit TikTok/.test(meta('title'))) throw new NotFound();
        throw new Error('TikTok: no profile data');
    }
    const [followerCount, followingCount, heartCount] = counts.slice(1).map(parseCount);
    return { nickname: meta('title').replace(/ on TikTok$/, ''), avatarThumbUrl: meta('image'), followerCount, followingCount, heartCount };
}

// Einbettung für andere Webseiten: genaue Zahlen und neueste Videos, aber nur wenige Abfragen erlaubt
async function tiktokEmbed(name) {
    const html = await (await request(`https://www.tiktok.com/embed/@${name}`)).text();
    const match = html.match(/<script[^>]*id="__FRONTITY_CONNECT_STATE__"[^>]*>([\s\S]*?)<\/script>/);
    const data = match && Object.values(JSON.parse(match[1]).source.data).find(d => d.videoList);
    if (!data) throw new Error('TikTok: no videos');
    return data;
}

async function tiktok(name) {
    const [preview, embed] = await Promise.all([tiktokPreview(name), optional(tiktokEmbed(name), null)]);
    const user = { ...preview, ...embed?.userInfo, avatarThumbUrl: preview.avatarThumbUrl || embed?.userInfo.avatarThumbUrl };
    return {
        url: `https://www.tiktok.com/@${name}`,
        username: user.uniqueId || name, name: user.nickname, avatar: user.avatarThumbUrl, bio: user.signature, verified: user.verified,
        stats: [['Followers', user.followerCount], ['Following', user.followingCount], ['Likes', user.heartCount]],
        postsTitle: 'LATEST VIDEOS',
        posts: (embed?.videoList || []).filter(v => !v.privateItem)
            // neue Videos haben höhere IDs, angepinnte stehen sonst vorne
            .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
            .map(v => ({ image: v.coverUrl, count: v.playCount })),
        note: user.privateAccount ? 'This account is private' : embed ? 'No videos yet' : 'Videos are not available right now',
        partial: !embed // Videos beim nächsten Aufruf noch einmal versuchen
    };
}

// ===================== INSTAGRAM =====================
// Ohne Anmeldung zeigt Instagram keine Profile. Die offizielle Schnittstelle (Business Discovery) braucht
// INSTAGRAM_TOKEN und INSTAGRAM_ID und findet nur Business- und Creator-Konten.
async function instagram(name) {
    const { INSTAGRAM_TOKEN: token, INSTAGRAM_ID: id } = process.env;
    if (!token || !id) throw new ProfileError('Instagram is not set up on this bot yet.');
    const fields = `business_discovery.username(${name}){username,name,biography,profile_picture_url,followers_count,` +
        `follows_count,media_count,media.limit(${MAX_POSTS}){media_type,media_url,thumbnail_url,like_count}}`;
    const res = await fetch(`https://graph.facebook.com/${id}?fields=${encodeURIComponent(fields)}`,
        { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    const { business_discovery: user, error } = await res.json();
    if (error?.error_subcode === 2207013) throw new ProfileError('Not found. Only public business and creator accounts can be shown.');
    if (!user) throw new Error(error?.message || `HTTP ${res.status}`);
    return {
        url: `https://www.instagram.com/${user.username}/`,
        username: user.username, name: user.name, avatar: user.profile_picture_url, bio: user.biography, verified: false,
        stats: [['Followers', user.followers_count], ['Following', user.follows_count], ['Posts', user.media_count]],
        postsTitle: 'LATEST POSTS',
        posts: (user.media?.data || []).map(m => ({ image: m.thumbnail_url || m.media_url, count: m.like_count })),
        note: 'No posts available'
    };
}

// ===================== SNAPCHAT =====================
// Alle Objekte hinter "key": aus dem Seitentext lesen
function objectsAfter(source, key) {
    const found = [];
    const marker = `"${key}":{`;
    for (let at = source.indexOf(marker); at !== -1; at = source.indexOf(marker, at + 1)) {
        const start = at + marker.length - 1;
        let depth = 0;
        let inString = false;
        for (let i = start; i < source.length; i++) {
            const c = source[i];
            if (inString) {
                if (c === '\\') i++;
                else if (c === '"') inString = false;
            } else if (c === '"') inString = true;
            else if (c === '{') depth++;
            else if (c === '}' && --depth === 0) {
                try {
                    found.push(JSON.parse(source.slice(start, i + 1)));
                } catch {
                    // kein reines JSON, überspringen
                }
                break;
            }
        }
    }
    return found;
}

async function snapchat(name) {
    const html = await (await request(`https://www.snapchat.com/@${name}`)).text();
    const source = [...html.matchAll(/self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g)]
        .map(match => JSON.parse(match[1])[1] || '').join('');
    if (!source) throw new Error('Snapchat: no profile data');
    const user = objectsAfter(source, 'publicProfile')[0];
    const tiles = new Map(objectsAfter(source, 'tile')
        .filter(t => t.thumbnailUrl && t.href?.toLowerCase().startsWith(`/@${name.toLowerCase()}/`)).map(t => [t.id, t]));
    return {
        url: `https://www.snapchat.com/@${name}`,
        username: user?.username || name, name: user?.title, avatar: user?.profilePictureUrl, bio: user?.bio, verified: Boolean(user?.badge),
        // 0 heißt: Zahl ist verborgen
        stats: [['Subscribers', user?.subscriberCount || null], ['Public snaps', tiles.size]],
        postsTitle: 'PUBLIC SNAPS',
        posts: [...tiles.values()].map(t => ({ image: t.thumbnailUrl, count: t.likeCount || null })),
        note: user ? 'No public snaps right now' : 'This user has no public profile'
    };
}

// ===================== ROBLOX =====================
async function roblox(name) {
    const { data: [match] } = await getJson('https://users.roblox.com/v1/usernames/users', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [name], excludeBannedUsers: false })
    });
    if (!match) throw new NotFound();
    const { id } = match;
    const count = kind => optional(getJson(`https://friends.roblox.com/v1/users/${id}/${kind}/count`).then(r => r.count), null);
    const [user, friends, followers, following, picture, games] = await Promise.all([
        getJson(`https://users.roblox.com/v1/users/${id}`),
        count('friends'), count('followers'), count('followings'),
        optional(getJson(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=420x420&format=Png&isCircular=false`), null),
        optional(getJson(`https://games.roblox.com/v2/users/${id}/games?accessFilter=2&limit=10&sortOrder=Desc`).then(r => r.data), [])
    ]);
    const shown = games.slice(0, MAX_POSTS);
    const icons = shown.length ? await optional(getJson(
        `https://thumbnails.roblox.com/v1/games/icons?universeIds=${shown.map(g => g.id).join(',')}&size=256x256&format=Png&isCircular=false`
    ).then(r => r.data), []) : [];
    return {
        url: `https://www.roblox.com/users/${id}/profile`,
        username: user.name, name: user.displayName, avatar: picture?.data?.[0]?.imageUrl, bio: user.description,
        verified: user.hasVerifiedBadge,
        stats: [['Friends', friends], ['Followers', followers], ['Following', following], ['Joined', new Date(user.created).getUTCFullYear()]],
        postsTitle: 'CREATED GAMES',
        posts: shown.map(g => ({ image: icons.find(i => i.targetId === g.id)?.imageUrl, count: g.placeVisits })),
        note: user.isBanned ? 'This account is banned' : 'No public games'
    };
}

// ===================== LADEN MIT CACHE =====================
const PLATFORMS = { TikTok: tiktok, Instagram: instagram, Snapchat: snapchat, Roblox: roblox };
const cache = new Map(); // merkt sich Profile kurz, damit die Seiten den Bot nicht sperren
const CACHE_MS = 15 * 60 * 1000;
const PARTIAL_CACHE_MS = 60 * 1000;

function getProfile(platform, name) {
    const key = `${platform}:${name.toLowerCase()}`;
    if (cache.has(key)) return cache.get(key);
    const loading = PLATFORMS[platform](name)
        .then(profile => ({ ...profile, platform, posts: profile.posts.slice(0, MAX_POSTS) }))
        .catch(error => {
            if (error instanceof ProfileError) throw error;
            console.error('Profil:', platform, error.message);
            throw new ProfileError(`${platform} is not answering right now. Try again later.`);
        });
    cache.set(key, loading);
    setTimeout(() => cache.delete(key), CACHE_MS).unref();
    // Ausfälle nicht merken, unvollständige Profile nur kurz
    loading.then(profile => { if (profile.partial) setTimeout(() => cache.delete(key), PARTIAL_CACHE_MS).unref(); },
        error => { if (!(error instanceof NotFound)) cache.delete(key); });
    return loading;
}

module.exports = { getProfile, ProfileError, MAX_POSTS };
