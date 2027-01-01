// Suche für !google. Mit SERPER_API_KEY kommen Antwort und Bilder von Google (serper.dev), ohne Schlüssel oder bei Ausfall von Wikipedia.
const HEADERS = { 'User-Agent': 'DiscordBot (search command)' };
const MAX_IMAGES = 10;
const CACHE_TIME = 3600000;
const cache = new Map(); // Suche -> { at, result }

async function getJson(url, options = {}, again = true) {
    const res = await fetch(url, { ...options, headers: { ...HEADERS, ...options.headers }, signal: AbortSignal.timeout(8000) });
    // zu viele Anfragen: so lange warten, wie die Seite es möchte, und genau einmal neu versuchen
    const pause = Number(res.headers.get('retry-after') || 2);
    if (res.status === 429 && again && pause <= 8) {
        await new Promise(resolve => setTimeout(resolve, pause * 1000));
        return getJson(url, options, false);
    }
    if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
    return res.json();
}
const isHttps = url => typeof url === 'string' && url.length < 2000 && URL.canParse(url) && new URL(url).protocol === 'https:';
// fertig sortiert, ohne doppelte und ohne unbrauchbare Adressen
const cleanImages = images => [...new Map(images.filter(i => isHttps(i.image)).map(i => [i.image, { ...i, page: isHttps(i.page) ? i.page : null }])).values()].slice(0, MAX_IMAGES);

// ===================== GOOGLE =====================
// Diese Seiten zeigen ihre Bilder nicht auf fremden Seiten, dort nehmen wir die Vorschau von Google
const LOCKED = /(^|\.)(instagram\.com|fbsbx\.com|fbcdn\.net|tiktok\.com|tiktokcdn\.com|cdninstagram\.com)$/;
async function google(query, lang, key) {
    const ask = path => getJson(`https://google.serper.dev/${path}`, {
        method: 'POST', headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ q: query, hl: lang, gl: lang === 'de' ? 'de' : 'us' })
    });
    const [web, pictures] = await Promise.all([ask('search'), ask('images').catch(() => ({}))]);
    const { answerBox: box, knowledgeGraph: graph } = web;
    const organic = (web.organic || []).filter(r => r.title && isHttps(r.link));
    const first = organic[0];
    const text = box?.answer || box?.snippet || graph?.description || first?.snippet;
    if (!text) return null;
    const source = box?.answer || box?.snippet ? { title: box.title, url: box.link } : graph?.description ? { title: graph.title, url: graph.descriptionLink } : { title: first.title, url: first.link };
    return {
        from: 'Google', title: source.title || query, text: String(text), url: isHttps(source.url) ? source.url : first?.link || null,
        more: organic.filter(r => r.link !== source.url).slice(0, 3).map(r => ({ title: r.title, url: r.link })),
        images: cleanImages((pictures.images || []).map(i => ({
            image: isHttps(i.imageUrl) && !LOCKED.test(new URL(i.imageUrl).hostname) ? i.imageUrl : i.thumbnailUrl, title: i.title || '', page: i.link
        })))
    };
}

// ===================== WIKIPEDIA =====================
const QUESTION = /^(?:what|who|where)(?:'s| is| are| was| were)\s+(?:an?\s+|the\s+)?|^(?:was|wer|wo) (?:ist|sind|war|waren) (?:eine?r?\s+|der\s+|die\s+|das\s+)?/i;
const wiki = (lang, params) => getJson(`https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', redirects: '1', ...params })}`);

async function wikipedia(query, lang) {
    const term = query.replace(QUESTION, '').replace(/[?!.]+$/, '').trim() || query;
    const found = await wiki(lang, {
        generator: 'search', gsrsearch: term, gsrlimit: '5', prop: 'extracts|pageimages|pageprops|info', exintro: '1', explaintext: '1', exlimit: '5',
        piprop: 'thumbnail', pithumbsize: '960', pilimit: '5', ppprop: 'disambiguation', inprop: 'url'
    });
    const pages = (found.query?.pages || []).filter(p => p.extract?.trim() && p.pageprops?.disambiguation === undefined).sort((a, b) => a.index - b.index);
    const page = pages[0];
    if (!page) return null;
    const files = await wiki(lang, { titles: page.title, generator: 'images', gimlimit: '50', prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: '960' }).catch(() => ({}));
    const photos = (files.query?.pages || []).filter(f => f.imageinfo?.[0]?.mime === 'image/jpeg' && f.imageinfo[0].width >= 400);
    return {
        from: 'Wikipedia', title: page.title, text: page.extract.trim(), url: page.fullurl, more: pages.slice(1, 4).map(p => ({ title: p.title, url: p.fullurl })),
        images: cleanImages([
            ...(page.thumbnail ? [{ image: page.thumbnail.source, title: page.title, page: page.fullurl }] : []),
            ...photos.map(f => ({ image: f.imageinfo[0].thumburl || f.imageinfo[0].url, title: f.title.replace(/^[^:]+:/, '').replace(/\.\w+$/, '').replace(/_/g, ' '), page: f.imageinfo[0].descriptionurl }))
                // das Hauptbild steht schon vorne
                .filter(f => !page.thumbnail || fileOf(f.image) !== fileOf(page.thumbnail.source))
        ])
    };
}
const fileOf = url => decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/^\d+px-/, '');

// ===================== SUCHEN =====================
const GERMAN = /[äöüß]|\b(?:was|wer|wie|wo|wann|warum|ist|sind|ein|eine|der|die|das|und|wetter)\b/i;
const language = (query, preferred) => (GERMAN.test(query) ? 'de' : preferred === 'de' ? 'de' : 'en');

// Ergebnis: { from, title, text, url, more: [{ title, url }], images: [{ image, title, page }] } oder null
async function search(query, preferred) {
    const lang = language(query, preferred);
    const key = `${lang}:${query.toLowerCase()}`;
    const known = cache.get(key);
    if (known && Date.now() - known.at < CACHE_TIME) return known.result;

    let result = null;
    let failed = null;
    const attempts = [() => wikipedia(query, lang), () => wikipedia(query, lang === 'de' ? 'en' : 'de')];
    if (process.env.SERPER_API_KEY) attempts.unshift(() => google(query, lang, process.env.SERPER_API_KEY.trim()));
    for (const attempt of attempts) {
        try {
            result = await attempt();
            if (result) break;
        } catch (error) {
            failed = error;
            console.warn('Suche:', error.message);
        }
    }
    if (!result && failed) throw failed; // Ausfall ist etwas anderes als "nichts gefunden"
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), result });
    return result;
}

module.exports = { search };
