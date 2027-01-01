// Suche für !google, nur mit kostenlosen Quellen ohne Schlüssel: Wikipedia, DuckDuckGo und Open-Meteo (Wetter, kostenlos nur für nicht kommerzielle Bots)
const HEADERS = { 'User-Agent': 'DiscordBot (search command)' };
// Wikipedia möchte laut seinen Regeln wissen, welcher Bot fragt und wo man ihn erreicht
const WIKI_HEADERS = { 'User-Agent': 'AkhiBot/1.0 (https://akhibot.com)' };
const MAX_IMAGES = 10;
const ENOUGH = 5; // ab so vielen Bildern wird nicht weitergesucht
const CACHE_TIME = 12 * 3600000; // spart Anfragen, die Dienste begrenzen sie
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

// ===================== WIKIPEDIA =====================
const QUESTION = /^(?:what|who|where)(?:'s| is| are| was| were)\s+(?:an?\s+|the\s+)?|^(?:was|wer|wo) (?:ist|sind|war|waren) (?:eine?r?\s+|der\s+|die\s+|das\s+)?/i;
const wiki = (lang, params) => getJson(`https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', redirects: '1', ...params })}`, { headers: WIKI_HEADERS });

async function wikipedia(query, lang) {
    const term = query.replace(QUESTION, '').replace(/[?!.]+$/, '').trim() || query;
    const found = await wiki(lang, {
        generator: 'search', gsrsearch: term, gsrlimit: '5', prop: 'extracts|pageimages|pageprops|info', exintro: '1', explaintext: '1', exlimit: '5',
        piprop: 'thumbnail', pithumbsize: '960', pilimit: '5', ppprop: 'disambiguation', inprop: 'url'
    });
    const pages = (found.query?.pages || []).filter(p => p.extract?.trim() && p.pageprops?.disambiguation === undefined).sort((a, b) => a.index - b.index);
    const page = pages[0];
    if (!page) return null;
    const images = [...(page.thumbnail ? [{ image: page.thumbnail.source, title: page.title, page: page.fullurl }] : []), ...await photosOf(lang, page.title)];
    if (images.length < ENOUGH) {
        // derselbe Artikel in der anderen Sprache hat oft weitere Bilder
        const other = lang === 'de' ? 'en' : 'de';
        const translated = (await wiki(lang, { titles: page.title, prop: 'langlinks', lllang: other }).catch(() => ({}))).query?.pages?.[0]?.langlinks?.[0]?.title;
        if (translated) images.push(...await photosOf(other, translated));
    }
    const names = new Set();
    return {
        from: 'Wikipedia', title: page.title, text: page.extract.trim(), url: page.fullurl, more: pages.slice(1, 4).map(p => ({ title: p.title, url: p.fullurl })),
        // dasselbe Bild gibt es oft in mehreren Größen und Artikeln
        images: cleanImages(images.filter(i => !names.has(fileOf(i.image)) && names.add(fileOf(i.image))))
    };
}
async function photosOf(lang, title) {
    const files = await wiki(lang, { titles: title, generator: 'images', gimlimit: '50', prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: '960' }).catch(() => ({}));
    return (files.query?.pages || []).filter(f => f.imageinfo?.[0]?.mime === 'image/jpeg' && f.imageinfo[0].width >= 400).map(({ title: name, imageinfo: [info] }) => ({
        image: info.thumburl || info.url, title: name.replace(/^[^:]+:/, '').replace(/\.\w+$/, '').replace(/_/g, ' '), page: info.descriptionurl
    }));
}
const fileOf = url => decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/^\d+px-/, '');

// ===================== DUCKDUCKGO =====================
async function duckduckgo(query) {
    const data = await getJson(`https://api.duckduckgo.com/?${new URLSearchParams({ q: query, format: 'json', no_html: '1', skip_disambig: '1' })}`);
    const text = [data.Answer, data.AbstractText, data.Definition].find(t => typeof t === 'string' && t.trim());
    if (!text) return null;
    const url = [data.AbstractURL, data.DefinitionURL].find(isHttps) || null;
    return {
        from: data.AbstractSource ? `${data.AbstractSource} via DuckDuckGo` : 'DuckDuckGo', title: data.Heading || query, text: text.trim(), url, more: [],
        images: cleanImages(data.Image ? [{ image: new URL(data.Image, 'https://duckduckgo.com').href, title: data.Heading || query, page: url }] : [])
    };
}

// ===================== WETTER =====================
const WEATHER = /\b(?:wetter(?:bericht|vorhersage)?|weather|forecast)\b/i;
const FILLER = /\b(?:wetter\w*|weather|forecast|wie|wird|ist|das|was|what|what's|how|is|the|in|for|at|of|für|von|heute|morgen|gerade|aktuell|today|tomorrow|now|current)\b/gi;
// Wettercodes der WMO: [bis Code, Symbol, Deutsch, Englisch]
const SKY = [
    [0, '☀️', 'klar', 'clear'], [2, '⛅', 'leicht bewölkt', 'partly cloudy'], [3, '☁️', 'bewölkt', 'cloudy'], [48, '🌫️', 'Nebel', 'fog'],
    [57, '🌦️', 'Nieselregen', 'drizzle'], [67, '🌧️', 'Regen', 'rain'], [77, '🌨️', 'Schnee', 'snow'], [82, '🌧️', 'Regenschauer', 'rain showers'],
    [86, '🌨️', 'Schneeschauer', 'snow showers'], [99, '⛈️', 'Gewitter', 'thunderstorm']
];
const sky = code => SKY.find(([until]) => code <= until) || SKY[2];

async function weather(query, lang) {
    const place = query.replace(FILLER, ' ').replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!place) return null;
    const found = await getJson(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: place, count: '1', language: lang, format: 'json' })}`);
    const city = found.results?.[0];
    if (!city) return null;
    const [data, photos] = await Promise.all([
        getJson(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({
            latitude: city.latitude, longitude: city.longitude, timezone: 'auto', forecast_days: '4',
            current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
            daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
        })}`),
        wikipedia(city.name, lang).then(r => r?.images || [], () => [])
    ]);
    const de = lang === 'de';
    const { current: now, daily } = data;
    const degrees = value => `${Math.round(value)}°C${city.country_code === 'US' ? ` (${Math.round(value * 1.8 + 32)}°F)` : ''}`;
    const [, icon, german, english] = sky(now.weather_code);
    const days = daily.time.map((date, i) => {
        const day = new Date(`${date}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-US', { weekday: 'short', timeZone: 'UTC' });
        const rain = daily.precipitation_probability_max[i];
        return `${sky(daily.weather_code[i])[1]} ${i ? day : de ? 'Heute' : 'Today'}: ${degrees(daily.temperature_2m_min[i])} – ${degrees(daily.temperature_2m_max[i])}${rain === null ? '' : ` • 💧 ${rain}%`}`;
    });
    return {
        from: 'Open-Meteo', title: `${now.weather_code === 0 && !now.is_day ? '🌙' : icon} ${city.name}${city.country ? `, ${city.country}` : ''}`,
        text: [
            `${degrees(now.temperature_2m)}, ${de ? german : english}`,
            `${de ? 'Gefühlt' : 'Feels like'} ${degrees(now.apparent_temperature)} • 💨 ${Math.round(now.wind_speed_10m)} km/h • 💧 ${now.relative_humidity_2m}%`, '', ...days
        ].join('\n'),
        url: 'https://open-meteo.com/', more: [], images: photos, keep: 15 * 60000
    };
}

// ===================== SUCHEN =====================
const GERMAN = /[äöüß]|\b(?:was|wer|wie|wo|wann|warum|ist|sind|ein|eine|der|die|das|und|wetter)\b/i;
const language = (query, preferred) => (GERMAN.test(query) ? 'de' : preferred === 'de' ? 'de' : 'en');

// Ergebnis: { from, title, text, url, more: [{ title, url }], images: [{ image, title, page }] } oder null
async function search(query, preferred) {
    const lang = language(query, preferred);
    const key = `${lang}:${query.toLowerCase()}`;
    const known = cache.get(key);
    if (known && Date.now() - known.at < (known.result?.keep || CACHE_TIME)) return known.result;

    // fällt das Wetter aus, wäre ein Artikel über die Stadt die falsche Antwort
    let result = WEATHER.test(query) ? await weather(query, lang) : null;
    let failed = null;
    const attempts = [() => wikipedia(query, lang), () => duckduckgo(query), () => wikipedia(query, lang === 'de' ? 'en' : 'de')];
    for (const attempt of result ? [] : attempts) {
        try {
            result = await attempt();
            if (result) break;
        } catch (error) {
            failed = error;
            console.warn('Suche:', error.message);
        }
    }
    if (!result && failed) throw failed; // Ausfall ist etwas anderes als "nichts gefunden"
    if (result && failed) result.keep = 5 * 60000; // nur Ersatz, bald noch einmal richtig suchen
    if (cache.size > 1000) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), result });
    setTimeout(() => cache.delete(key), CACHE_TIME).unref(); // steht so in der Datenschutzerklärung: nach 12 Stunden weg
    return result;
}

module.exports = { search };
