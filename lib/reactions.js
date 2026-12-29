// Jugendfreie Anime-GIFs für Fun-Befehle. Quellen werden der Reihe nach probiert.
const SOURCES = [
    async name => {
        const { results } = await getJson(`https://nekos.best/api/v2/${name}`);
        return { gif: results[0].url, credit: results[0].anime_name };
    },
    async name => ({ gif: (await getJson(`https://api.otakugifs.xyz/gif?reaction=${name}&format=gif`)).url })
];

async function getJson(url) {
    const res = await fetch(url, { headers: { 'User-Agent': 'DiscordBot (fun commands)' }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

// { gif, credit } oder null, wenn keine Quelle ein GIF hat
async function getReaction(name) {
    for (const source of SOURCES) {
        try {
            const reaction = await source(name);
            if (reaction.gif?.startsWith('https://')) return reaction;
        } catch {
            // nächste Quelle probieren
        }
    }
    return null;
}

module.exports = { getReaction };
