const sharp = require('sharp');
const {
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { getProfile, ProfileError, MAX_POSTS } = require('../lib/profiles');

const W = 1000, H = 700;
const FONT = 'DejaVu Sans, sans-serif';
const TILE = { w: 172, h: 230, gap: 15, x: 40, y: 430 };

// Farbe, Verlauf im Hintergrund, erlaubte Namen
const STYLE = {
    TikTok: { color: '#fe2c55', glow: '#0b4a4d', pattern: /^[\w.]{2,24}$/ },
    Instagram: { color: '#e1306c', glow: '#5b2a86', pattern: /^[\w.]{1,30}$/ },
    Snapchat: { color: '#fffc00', glow: '#5c5a00', pattern: /^[\w.-]{3,15}$/ },
    Roblox: { color: '#4f8cff', glow: '#1b3a75', pattern: /^\w{3,20}$/ }
};

// ===================== ZEICHNEN =====================
const clean = (value, max) => {
    const chars = [...String(value ?? '').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()];
    return (chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''))
        .replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
};
const text = (x, y, value, size, { color = '#fff', bold = true, anchor = 'start', opacity = 1 } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${color}" fill-opacity="${opacity}" text-anchor="${anchor}">${value}</text>`;
const compact = value => (value == null ? '-' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value));
const showStat = (label, value) => (label === 'Joined' ? String(value) : compact(value));

async function loadImage(url, w, h, radius) {
    const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${radius}"/></svg>`);
    const shape = image => image.composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    try {
        const res = await fetch(url, { headers: { Accept: 'image/jpeg,image/png,image/webp' }, signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await shape(sharp(Buffer.from(await res.arrayBuffer())).resize(w, h));
    } catch (error) {
        console.warn('Profilbild:', error.message);
        return shape(sharp({ create: { width: w, height: h, channels: 4, background: '#33353c' } }));
    }
}

async function renderProfile(p) {
    const { color, glow } = STYLE[p.platform];
    const statWidth = (W - 80 - (p.stats.length - 1) * 15) / p.stats.length;
    const stats = p.stats.map(([label, value], i) => {
        const x = 40 + i * (statWidth + 15);
        return `<rect x="${x}" y="265" width="${statWidth}" height="95" rx="16" fill="#fff" fill-opacity="0.07" stroke="#fff" stroke-opacity="0.1"/>` +
            text(x + statWidth / 2, 312, showStat(label, value), 34, { anchor: 'middle' }) +
            text(x + statWidth / 2, 343, label, 17, { anchor: 'middle', bold: false, opacity: 0.6 });
    }).join('');
    const tileX = i => TILE.x + i * (TILE.w + TILE.gap);

    const back = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs><radialGradient id="glow" cx="0.9" cy="0.1" r="0.8"><stop offset="0" stop-color="${glow}"/><stop offset="1" stop-color="#101116"/></radialGradient></defs>
        <rect width="${W}" height="${H}" rx="28" fill="url(#glow)"/>
        <circle cx="135" cy="140" r="91" fill="${color}"/>
        ${text(255, 118, clean(p.name || p.username, 24), 40)}
        ${text(255, 158, `@${clean(p.username, 30)}${p.verified ? ' · verified' : ''}`, 22, { color })}
        ${text(255, 200, clean(p.bio, 58), 18, { bold: false, opacity: 0.75 })}
        ${text(960, 55, p.platform.toUpperCase(), 20, { color, anchor: 'end' })}
        ${stats}
        ${text(40, 408, p.postsTitle, 18, { opacity: 0.6 })}
        ${p.posts.length ? '' : text(W / 2, 555, clean(p.note, 60), 24, { anchor: 'middle', bold: false, opacity: 0.6 })}
    </svg>`;
    // Zahlen liegen über den Vorschaubildern
    const front = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${p.posts.map(({ count }, i) => {
        if (count == null || count < 0) return '';
        const x = tileX(i) + 8, y = TILE.y + TILE.h - 40;
        const mark = ['Instagram', 'Snapchat'].includes(p.platform) // Likes, sonst Aufrufe
            ? `<path transform="translate(${x + 19} ${y + 18}) scale(0.17)" fill="#fff" d="M0 40C-75-10-50-55-20-50C-8-48 0-38 0-32C0-38 8-48 20-50C50-55 75-10 0 40Z"/>`
            : `<path fill="#fff" d="M${x + 13} ${y + 8}l13 8l-13 8z"/>`;
        return `<rect x="${x}" y="${y}" width="116" height="32" rx="10" fill="#000" fill-opacity="0.65"/>${mark}${text(x + 34, y + 22, compact(count), 17)}`;
    }).join('')}</svg>`;

    const layers = await Promise.all([
        loadImage(p.avatar, 170, 170, 85).then(input => ({ input, left: 50, top: 55 })),
        ...p.posts.slice(0, MAX_POSTS).map((post, i) =>
            loadImage(post.image, TILE.w, TILE.h, 14).then(input => ({ input, left: tileX(i), top: TILE.y })))
    ]);
    return sharp(Buffer.from(back)).composite([...layers, { input: Buffer.from(front), left: 0, top: 0 }]).png().toBuffer();
}

// ===================== COMMANDS =====================
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const COOLDOWN_MS = 5000;
const lastUse = new Map(); // userId -> Zeitpunkt

function profileCommand(platform, name, aliases) {
    const { color, pattern } = STYLE[platform];
    return {
        category: 'Social', aliases, description: `Show a ${platform} profile`,
        async execute(message, args, { client }) {
            const username = args[0]?.replace(/^@/, '');
            if (!pattern.test(username || '')) {
                return hint(message, `\`${client.prefixes.get(message.guild.id) || '!'}${name} <${platform} name>\``);
            }
            const { id } = message.author;
            if (Date.now() - (lastUse.get(id) || 0) < COOLDOWN_MS) return hint(message, '⏳ Please wait a few seconds.');
            lastUse.set(id, Date.now());
            setTimeout(() => lastUse.delete(id), COOLDOWN_MS).unref();

            await message.channel.sendTyping().catch(() => {});
            let profile;
            try {
                profile = await getProfile(platform, username);
            } catch (error) {
                if (error instanceof ProfileError) return hint(message, `❌ ${error.message}`);
                throw error;
            }
            const box = new ContainerBuilder().setAccentColor(parseInt(color.slice(1), 16))
                .addMediaGalleryComponents(new MediaGalleryBuilder()
                    .addItems(new MediaGalleryItemBuilder().setURL('attachment://profile.png')))
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${platform} · public profile`))
                .addActionRowComponents(new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setLabel('Open profile').setStyle(ButtonStyle.Link).setURL(profile.url)));
            return message.reply({
                components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                files: [{ attachment: await renderProfile(profile), name: 'profile.png' }]
            });
        }
    };
}

module.exports = {
    category: 'Social',
    subCommands: {
        tiktok: profileCommand('TikTok', 'tiktok', ['tt']),
        instagram: profileCommand('Instagram', 'instagram', ['insta', 'ig']),
        snapchat: profileCommand('Snapchat', 'snapchat', ['snap']),
        roblox: profileCommand('Roblox', 'roblox', ['rbx'])
    }
};
