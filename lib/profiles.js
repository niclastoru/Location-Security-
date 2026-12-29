// Öffentliche Profile laden. Alle Plattformen liefern dasselbe Format:
// { url, username, name, avatar, bio, verified, stats: [[Name, Zahl]], postsTitle, posts: [{ image, count }], note }
// Nur Roblox bietet dafür eine öffentliche Schnittstelle, die anderen können Abfragen jederzeit blockieren.

class ProfileError extends Error {} // Meldung ist für Nutzer gedacht
const notFound = () => new ProfileError('This user does not exist.');
const blocked = platform => new ProfileError(`${platform} is not answering right now. Try again later.`);

const BROWSER = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9'
};
const MAX_POSTS = 5;

async function request(url, options = {}) {
    const res = await fetch(url, { ...options, headers: { ...BROWSER, ...options.headers }, signal: AbortSignal.timeout(10000) });
    if (res.status === 404) throw notFound();
    if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
    return res;
}
const getJson = async (url, options) => (await request(url, options)).json();

// JSON aus einem <script id="..."> der Seite
async function pageData(url, id) {
    const html = await (await request(url)).text();
    const match = html.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`));
    if (!match) throw new Error(`${new URL(url).hostname}: no profile data`);
    return JSON.parse(match[1]);
}

// Zusatzdaten dürfen fehlen, das Profil soll trotzdem erscheinen
const optional = (promise, fallback) => promise.catch(error => {
    console.warn('Profil:', error.message);
    return fallback;
});

// ===================== TIKTOK =====================
async function tiktokUser(name) {
    try {
        const data = await pageData(`https://www.tiktok.com/@${name}`, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
        const info = data.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo;
        if (info?.user?.uniqueId) return info;
    } catch (error) {
        console.warn('TikTok:', error.message);
    }
    const { code, data, msg } = await getJson(`https://www.tikwm.com/api/user/info?unique_id=${name}`);
    if (code === 0 && data?.user) return data;
    if (/exist|not found|invalid|unique_id/i.test(msg || '')) throw notFound();
    throw new Error(`tikwm: ${msg}`);
}

async function tiktok(name) {
    const { user, stats } = await tiktokUser(name);
    const result = user.privateAccount ? null
        : await optional(getJson(`https://www.tikwm.com/api/user/posts?unique_id=${name}&count=${MAX_POSTS + 3}`), null);
    return {
        url: `https://www.tiktok.com/@${user.uniqueId}`,
        username: user.uniqueId, name: user.nickname, avatar: user.avatarLarger, bio: user.signature, verified: user.verified,
        stats: [['Followers', stats.followerCount], ['Following', stats.followingCount],
            ['Likes', stats.heartCount ?? stats.heart], ['Videos', stats.videoCount]],
        postsTitle: 'LATEST VIDEOS',
        posts: (result?.data?.videos || [])
            .sort((a, b) => b.create_time - a.create_time) // angepinnte stehen sonst vorne
            .map(v => ({ image: v.cover, count: v.play_count })),
        note: user.privateAccount ? 'This account is private' : 'No videos available'
    };
}

// ===================== INSTAGRAM =====================
async function instagram(name) {
    const { data } = await getJson(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${name}`,
        { headers: { 'X-IG-App-ID': '936619743392459' } });
    const user = data?.user;
    if (!user) throw notFound();
    const media = user.edge_owner_to_timeline_media;
    return {
        url: `https://www.instagram.com/${user.username}/`,
        username: user.username, name: user.full_name, avatar: user.profile_pic_url_hd || user.profile_pic_url,
        bio: user.biography, verified: user.is_verified,
        stats: [['Followers', user.edge_followed_by?.count], ['Following', user.edge_follow?.count], ['Posts', media?.count]],
        postsTitle: 'LATEST POSTS',
        posts: (media?.edges || []).map(({ node }) => ({ image: node.thumbnail_src || node.display_url, count: node.edge_liked_by?.count })),
        note: user.is_private ? 'This account is private' : 'No posts available'
    };
}

// ===================== SNAPCHAT =====================
async function snapchat(name) {
    const { props } = await pageData(`https://www.snapchat.com/@${name}`, '__NEXT_DATA__');
    const page = props?.pageProps || {};
    const profile = page.userProfile?.publicProfileInfo;
    const user = profile || page.userProfile?.userInfo;
    if (!user) throw notFound();
    const link = value => (typeof value === 'string' ? value : value?.value);
    const snaps = (page.story?.snapList || []).map(s => ({ image: link(s.snapUrls?.mediaPreviewUrl) }));
    const highlights = [...(page.spotlightHighlights || []), ...(page.curatedHighlights || [])].map(h => ({ image: link(h.thumbnailUrl) }));
    return {
        url: `https://www.snapchat.com/@${name}`,
        username: user.username || name, name: user.title || user.displayName,
        avatar: link(user.profilePictureUrl) || link(user.bitmoji3d?.avatarImage?.fallbackUrl) || link(user.snapcodeImageUrl),
        bio: user.bio, verified: false,
        // 0 heißt: Zahl ist verborgen
        stats: [['Subscribers', Number(user.subscriberCount) || null], ['Public snaps', snaps.length + highlights.length]],
        postsTitle: 'PUBLIC SNAPS',
        posts: [...snaps, ...highlights].filter(p => p.image),
        note: profile ? 'No public snaps right now' : 'This user has no public profile'
    };
}

// ===================== ROBLOX =====================
async function roblox(name) {
    const { data: [match] } = await getJson('https://users.roblox.com/v1/usernames/users', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [name], excludeBannedUsers: false })
    });
    if (!match) throw notFound();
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
const CACHE_MS = 5 * 60 * 1000;

function getProfile(platform, name) {
    const key = `${platform}:${name.toLowerCase()}`;
    if (cache.has(key)) return cache.get(key);
    const loading = PLATFORMS[platform](name)
        .then(profile => ({ ...profile, platform, posts: profile.posts.slice(0, MAX_POSTS) }))
        .catch(error => {
            if (error instanceof ProfileError) throw error;
            console.error(`${platform}:`, error.message);
            throw blocked(platform);
        });
    cache.set(key, loading);
    setTimeout(() => cache.delete(key), CACHE_MS).unref();
    // Ausfälle nicht merken
    loading.catch(error => { if (error.message !== notFound().message) cache.delete(key); });
    return loading;
}

module.exports = { getProfile, ProfileError, MAX_POSTS };
