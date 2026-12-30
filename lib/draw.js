// Gemeinsame Teile zum Zeichnen von Bildern
const fs = require('fs');
const sharp = require('sharp');

const FONT = 'DejaVu Sans, sans-serif';
// Schrift für Emojis, siehe Dockerfile und nixpacks.toml
const HAS_EMOJI = ['/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf', '/usr/share/fonts/noto/NotoColorEmoji.ttf'].some(f => fs.existsSync(f));
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u20E3\u200D]/gu;

const escape = value => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const shorten = (value, max) => {
    const chars = [...value];
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value;
};
// Für SVG: ohne Emojis, in einer Zeile
const clean = (value, max) => escape(shorten(String(value ?? '').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ').trim(), max));
const text = (x, y, value, size, { color = '#fff', bold = true, anchor = 'start', opacity = 1 } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${color}" fill-opacity="${opacity}" text-anchor="${anchor}">${value}</text>`;
const compact = value => (value == null ? '-' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value));

async function loadImage(url, w, h, radius) {
    const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${radius}"/></svg>`);
    const shape = image => image.composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    try {
        const res = await fetch(url, { headers: { Accept: 'image/jpeg,image/png,image/webp' }, signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await shape(sharp(Buffer.from(await res.arrayBuffer())).resize(w, h));
    } catch (error) {
        console.warn('Bild laden:', error.message);
        return shape(sharp({ create: { width: w, height: h, channels: 4, background: '#33353c' } }));
    }
}

// Text mit Umbruch und Emojis. Wird kleiner, bis er in width x height passt. null, wenn nichts zu sehen wäre.
async function textImage(value, { width, height, size, min = 14, color = '#ffffff', bold = false, align = 'left' }) {
    const content = (HAS_EMOJI ? value : value.replace(EMOJI, '')).trim();
    if (!content) return null;
    const markup = `<span foreground="${color}"${bold ? ' weight="bold"' : ''}>${escape(content)}</span>`;
    try {
        for (let px = size; ; px -= 4) {
            const last = px - 4 < min;
            const { data, info } = await sharp({ text: { text: markup, font: `DejaVu Sans ${px}`, dpi: 72, width, align, rgba: true, wrap: 'word-char' } })
                .png().toBuffer({ resolveWithObject: true });
            if (info.width <= width && info.height <= height) return { input: data, width: info.width, height: info.height };
            if (last) {
                const small = await sharp(data).resize({ width, height, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
                return { input: small.data, width: small.info.width, height: small.info.height };
            }
        }
    } catch (error) {
        console.warn('Text zeichnen:', error.message);
        return null;
    }
}

module.exports = { clean, text, compact, loadImage, textImage };
