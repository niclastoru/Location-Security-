// Medien: !tts liest vor, !tweet macht einen Post als Bild, !wanted ein Steckbrief, !text lustige Schriften
const sharp = require('sharp');
const { MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { clean, text, compact, loadImage, textImage } = require('../lib/draw');
const { VOICES, installed, install } = require('../lib/voices');
const { checkText } = require('../lib/text-filter');
const { speak } = require('../lib/tts');
const { sayInVoice } = require('./music');

const MAX_TTS = 300, MAX_POST = 280;
const COOLDOWN_MS = 5000;
const prefix = message => message.client.prefixes?.get(message.guild.id) || '!';
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const image = (message, attachment, name) => message.reply({ files: [{ attachment, name }], allowedMentions: { parse: [] } });
const avatarOf = user => user.displayAvatarURL({ extension: 'png', size: 512 });
const randomFrom = list => list[Math.floor(Math.random() * list.length)];

// Namen statt IDs, ohne Formatierung
const plain = content => content.replace(/<a?:(\w+):\d+>/g, '$1').replace(/\|\|[\s\S]+?\|\|/g, '…').replace(/\*\*|__|~~|`/g, '').trim();
const readable = (message, value) => plain(value.replace(/<@!?(\d+)>/g, (all, id) => message.mentions.members?.get(id)?.displayName || message.mentions.users.get(id)?.username || 'someone')
    .replace(/<@&(\d+)>/g, (all, id) => message.guild.roles.cache.get(id)?.name || 'role').replace(/<#(\d+)>/g, (all, id) => message.guild.channels.cache.get(id)?.name || 'channel'));

const lastUse = new Map(); // userId -> Zeitpunkt
const command = (description, aliases, execute) => ({
    category: 'Media', description, aliases,
    async execute(message, args, context) {
        const { id } = message.author;
        if (Date.now() - (lastUse.get(id) || 0) < COOLDOWN_MS) return hint(message, '⏳ Please wait a few seconds.');
        lastUse.set(id, Date.now());
        setTimeout(() => lastUse.delete(id), COOLDOWN_MS).unref();
        return execute(message, args, context);
    }
});

// Nachricht, auf die geantwortet wurde, nur von echten Leuten. null = keine, undefined = nicht erlaubt
async function repliedTo(message) {
    if (!message.reference) return null;
    const source = await message.fetchReference().catch(() => null);
    return source && source.guildId === message.guild.id && !source.author.bot && !source.webhookId ? source : undefined;
}

// ===================== TTS =====================
// Deutsch oder Englisch? Häufige Wörter zählen reicht hier
const GERMAN = /[äöüß]|\b(ich|du|er|wir|ihr|und|ist|nicht|das|der|die|den|ein|eine|hallo|was|wie|geht|bin|hat|mit|auf|ja|nein|mal|auch|aber|heute|leute|für|dir|mir)\b/gi;
const ENGLISH = /\b(i|you|he|she|we|they|and|is|are|not|the|a|an|hello|what|how|with|on|yes|no|this|that|it|to|of|for|my|your|have)\b/gi;
const guessVoice = value => ((value.match(GERMAN) || []).length >= (value.match(ENGLISH) || []).length && GERMAN.test(value) ? 'max' : 'emma');

const voiceList = () => Object.entries(VOICES).map(([id, v]) => `\`${id}\` · ${v.language}`).join('\n');

async function tts(message, args) {
    let voice = null, aloud = false;
    const words = [...args];
    // Wünsche stehen am Anfang (Prefix) oder als --name am Ende (Slash)
    const option = word => {
        const name = word?.replace(/^--/, '').toLowerCase();
        if (!voice && Object.hasOwn(VOICES, name || '')) return Boolean(voice = name);
        if (word === '--file') return true;
        return !aloud && name === 'vc' && (aloud = true);
    };
    while (words.at(-1)?.startsWith('--') && option(words.at(-1))) words.pop();
    while (words.length && option(words[0])) words.shift();
    if (words.length === 1 && words[0].toLowerCase() === 'voices') {
        return hint(message, `🗣️ **Voices**\n${voiceList()}\n-# Example: \`${prefix(message)}tts lena Hallo zusammen\` · Voices: Piper, Thorsten and Kerstin (CC0), LibriTTS-R (CC BY 4.0)`);
    }
    const source = words.length ? null : await repliedTo(message);
    const value = source ? plain(source.cleanContent) : readable(message, words.join(' '));
    const spoken = value.replace(/https?:\/\/\S+/g, 'link').replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(spoken)) {
        const p = prefix(message);
        return hint(message, `🗣️ \`${p}tts <text>\` or reply to a message with \`${p}tts\`\n\`${p}tts vc <text>\` says it in your voice channel\n\`${p}tts voices\` shows all voices`);
    }
    if ([...spoken].length > MAX_TTS) return hint(message, `❌ This is too long (max. ${MAX_TTS} characters).`);
    if (!installed()) return hint(message, '⏳ My voices are still loading. Please try again in a few minutes.');
    voice ||= guessVoice(spoken);

    const problem = aloud && sayInVoice.problem(message.member, message.guild);
    if (problem) return hint(message, `❌ ${problem}`);
    await message.channel.sendTyping().catch(() => {});
    let sound;
    try {
        sound = await speak(voice, spoken);
    } catch (error) {
        console.error('TTS:', error.message);
        return hint(message, '❌ I could not say this. Please try again.');
    }
    if (!aloud) return message.reply({ files: [{ attachment: sound.audio, name: `${VOICES[voice].label.toLowerCase()}.mp3` }], allowedMentions: { parse: [] } });
    const error = await sayInVoice(message, { ...sound, title: spoken.slice(0, 80) });
    return hint(message, error ? `❌ ${error}` : `🗣️ **${VOICES[voice].label}** says it in your voice channel.`);
}

// ===================== TWEET =====================
async function drawPost({ name, username, avatar, content, at }) {
    const W = 1000;
    const [picture, body, title, handle] = await Promise.all([
        loadImage(avatar, 96, 96, 48), textImage(content, { width: 900, height: 620, size: 42, min: 22 }),
        textImage(name, { width: 640, height: 40, size: 30, bold: true }), textImage(`@${username}`, { width: 640, height: 32, size: 24, color: '#8b98a5' })
    ]);
    const bottom = 180 + (body?.height || 0);
    const H = bottom + 190;
    const likes = Math.floor(Math.random() ** 3 * 900000) + 12;
    const stats = [[likes / 9, 'Reposts'], [likes / 30, 'Quotes'], [likes, 'Likes'], [likes / 50, 'Bookmarks']];
    const time = at.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Europe/Berlin' });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" rx="28" fill="#15171c"/>
        <rect x="50" y="${bottom + 62}" width="900" height="1" fill="#fff" fill-opacity="0.15"/><rect x="50" y="${bottom + 130}" width="900" height="1" fill="#fff" fill-opacity="0.15"/>
        ${text(50, bottom + 38, clean(time, 40), 21, { bold: false, color: '#8b98a5' })}
        ${stats.map(([n, label], i) => text(50 + i * 225, bottom + 106, `${compact(Math.floor(n))} <tspan font-weight="400" fill="#8b98a5">${label}</tspan>`, 23)).join('')}
        ${text(50, bottom + 166, 'Made with Akhi · not a real post, numbers are random', 17, { bold: false, opacity: 0.45 })}</svg>`;
    const layers = [{ input: picture, left: 50, top: 48 }];
    for (const [part, left, top] of [[title, 166, 56], [handle, 166, 100], [body, 50, 172]]) if (part) layers.push({ input: part.input, left, top });
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

// Nur der eigene Text oder eine echte Nachricht, damit man niemandem Worte in den Mund legen kann
async function tweet(message, args) {
    const source = args.length ? null : await repliedTo(message);
    if (source === undefined) return hint(message, '❌ I only use messages from real people.');
    const content = source ? plain(source.cleanContent) : readable(message, args.join(' '));
    if (!content) return hint(message, `\`${prefix(message)}tweet <text>\` or reply to a message with \`${prefix(message)}tweet\``);
    if ([...content].length > MAX_POST) return hint(message, `❌ This is too long (max. ${MAX_POST} characters).`);
    const user = source?.author || message.author;
    const member = source ? source.member : message.member;
    await message.channel.sendTyping().catch(() => {});
    return image(message, await drawPost({
        name: member?.displayName || user.username, username: user.username, avatar: avatarOf(member || user), content, at: source?.createdAt || new Date()
    }), 'post.png');
}

// ===================== WANTED =====================
const CRIMES = [
    'Stealing the last slice of pizza', 'Leaving everyone on read', 'Saying "one last game" 12 times', 'Being too quiet in voice chat',
    'Eating cereal with water', 'Sending 27 messages instead of one', 'Camping in every game', 'Laughing at their own jokes',
    'Putting pineapple on everything', 'Going AFK in the final round', 'Singing with an open mic', 'Saying "5 minutes" and coming after 2 hours',
    'Blaming the lag every time', 'Stealing memes without credit', 'Having 4,000 unread messages', 'Hiding the good snacks'
];
async function drawWanted(name, avatar) {
    const W = 800, H = 1100;
    const reward = Math.floor(Math.random() * 990 + 10) * 1000;
    const words = randomFrom(CRIMES);
    const [raw, title, crime] = await Promise.all([
        loadImage(avatar, 460, 460, 0), textImage(name, { width: 660, height: 62, size: 50, bold: true, color: '#3b2412', align: 'centre' }),
        textImage(words, { width: 640, height: 76, size: 30, color: '#5a3a1e', align: 'centre' })
    ]);
    const photo = await sharp(raw).flatten({ background: '#c9a874' }).grayscale().tint('#d8b98a').png().toBuffer();
    const ink = { color: '#3b2412', anchor: 'middle' };
    const spots = Array.from({ length: 26 }, () => `<circle cx="${Math.random() * W | 0}" cy="${Math.random() * H | 0}" r="${Math.random() * 46 + 8 | 0}" fill="#8a5a2b" fill-opacity="0.07"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs><radialGradient id="p" r="0.75"><stop offset="0" stop-color="#ecd3a2"/><stop offset="0.7" stop-color="#dcb97c"/><stop offset="1" stop-color="#a8773d"/></radialGradient></defs>
        <rect width="${W}" height="${H}" fill="url(#p)"/>${spots}
        <rect x="28" y="28" width="${W - 56}" height="${H - 56}" fill="none" stroke="#3b2412" stroke-width="6"/><rect x="42" y="42" width="${W - 84}" height="${H - 84}" fill="none" stroke="#3b2412" stroke-width="2"/>
        ${[[70, 70], [730, 70], [70, 1030], [730, 1030]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="9" fill="#3b2412"/>`).join('')}
        ${text(400, 168, 'WANTED', 124, ink)}${text(400, 218, 'HAVE YOU SEEN THIS PERSON?', 25, ink)}
        <rect x="160" y="248" width="480" height="480" fill="#3b2412"/>
        ${text(400, 930, 'REWARD', 30, ink)}${text(400, 1008, `${reward.toLocaleString('en-US')} COINS`, 66, ink)}</svg>`;
    const layers = [{ input: photo, left: 170, top: 258 }];
    for (const [part, top] of [[title, 748], [crime, 818]]) if (part) layers.push({ input: part.input, left: Math.round(400 - part.width / 2), top });
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

async function wanted(message) {
    const user = message.mentions.users.first() || message.author;
    const member = message.mentions.members?.first() || (user.id === message.author.id ? message.member : null);
    await message.channel.sendTyping().catch(() => {});
    return image(message, await drawWanted(member?.displayName || user.username, avatarOf(member || user)), 'wanted.png');
}

// ===================== TEXT =====================
// Buchstaben eines anderen Unicode-Alphabets, Ausnahmen stehen nicht an ihrem Platz
const alphabet = (upper, lower, except = {}) => value => value.replace(/[a-z]/gi, c =>
    except[c] || String.fromCodePoint(c < 'a' ? upper + c.charCodeAt(0) - 65 : lower + c.charCodeAt(0) - 97));
const FLIP = Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz?!.,'].map((c, i) => [c, [...'ɐqɔpǝɟƃɥᴉɾʞlɯuodbɹsʇnʌʍxʎz¿¡˙\''][i]]));
const STYLES = {
    mock: value => [...value].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join(''),
    reverse: value => [...value].reverse().join(''),
    flip: value => [...value.toLowerCase()].reverse().map(c => FLIP[c] || c).join(''),
    clap: value => value.split(/\s+/).join(' 👏 '),
    uwu: value => `${value.replace(/[rl]/g, 'w').replace(/[RL]/g, 'W').replace(/n([aeiou])/g, 'ny$1')} ${randomFrom(['uwu', 'owo', '>w<', '^w^'])}`,
    fancy: alphabet(0x1D4D0, 0x1D4EA),
    gothic: alphabet(0x1D56C, 0x1D586),
    bubble: alphabet(0x24B6, 0x24D0),
    wide: value => value.replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xFEE0)).replace(/ /g, '　')
};
async function style(message, args, { supabase }) {
    const name = args[0]?.toLowerCase();
    const source = args.length > 1 ? null : await repliedTo(message);
    const value = source ? plain(source.cleanContent) : readable(message, args.slice(1).join(' '));
    if (!Object.hasOwn(STYLES, name || '') || !value) {
        return hint(message, `✨ \`${prefix(message)}text <style> <text>\`\nStyles: ${Object.keys(STYLES).map(s => `\`${s}\``).join(' ')}`);
    }
    if ([...value].length > MAX_TTS) return hint(message, `❌ This is too long (max. ${MAX_TTS} characters).`);
    const result = STYLES[name](value);
    // rückwärts geschrieben käme sonst jedes verbotene Wort durch den Filter
    const problem = await checkText(supabase, message.guild.id, result);
    if (problem) return hint(message, `❌ ${problem}`);
    // als Karte mit ausgeschalteten Erwähnungen, gedrehter Text könnte sonst jemanden pingen
    return message.reply({ components: [new ContainerBuilder().setAccentColor(0x8B5CF6).addTextDisplayComponents(new TextDisplayBuilder()
        .setContent(result.replace(/([\\*_~|`<>#[\]])/g, '\\$1')))], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
}

module.exports = {
    category: 'Media', drawPost, drawWanted, STYLES, guessVoice,
    init() {
        if (!installed()) install().then(() => console.log('🗣️ Stimmen geladen'), error => console.error('Stimmen laden:', error.message));
    },
    subCommands: {
        tts: command('Read a text out loud: [vc] [voice] <text>', ['texttospeech', 'speak'], tts),
        tweet: command('Turn your text or a replied message into a post', ['fakepost', 'post'], tweet),
        wanted: command('Make a wanted poster of someone', ['bounty'], wanted),
        text: command('Write in a funny style: <style> <text>', ['style', 'font'], style)
    }
};
