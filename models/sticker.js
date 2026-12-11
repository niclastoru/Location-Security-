// commands/sticker.js
const { AttachmentBuilder } = require('discord.js');
const sharp = require('sharp');

module.exports = {
    name: 'clone',
    alias: ['steal', 'take'],
    description: 'Clone a sticker from an image or a replied sticker',
    category: 'Sticker',
    usage: '!clone [name] | [tags]',

    async execute(message, args, client, prefix) {
        try {
            // 1. Ziel-Nachricht bestimmen: Reply oder Anhang in der Nachricht
            const target = message.reference
                ? await message.channel.messages.fetch(message.reference.messageId)
                : message;

            // 2. Anhang / Sticker finden
            let attachment = target.attachments?.first();

            // Falls es ein "echter" Discord-Sticker ist (kein Attachment)
            if (!attachment && target.stickers?.size > 0) {
                const sticker = target.stickers.first();
                // Discord-Sticker sind .png (bzw. .json bei Lottie – die können wir nicht klonen)
                if (sticker.format === 3) {
                    return message.reply('❌ **Error:** Lottie (JSON) stickers cannot be cloned.');
                }
                attachment = { url: sticker.url, contentType: 'image/png', size: 0 };
            }

            if (!attachment) {
                return message.reply(
                    `❌ **Error:** Reply to a sticker/image or attach one.\nUsage: \`${prefix}clone [name] | [tags]\``
                );
            }

            // 3. Typ prüfen
            if (attachment.contentType && !attachment.contentType.startsWith('image/')) {
                return message.reply('❌ **Error:** The file is not an image or sticker.');
            }

            // 4. Name & Tags aus Args holen (Format: !clone MeinName | 😀,😎)
            let name = `clone_${Date.now()}`;
            let tags = '🎨';
            if (args.length > 0) {
                const raw = args.join(' ');
                const [n, t] = raw.split('|').map(s => s?.trim());
                if (n) name = n;
                if (t) tags = t;
            }

            // 5. Download + Resize auf 320x320 PNG
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
            const buffer = Buffer.from(await response.arrayBuffer());

            const resized = await sharp(buffer, { animated: true })
                .resize(320, 320, {
                    fit: 'contain',
                    background: { r: 0, g: 0, b: 0, alpha: 0 }
                })
                .png()
                .toBuffer();

            const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_');
            const file = new AttachmentBuilder(resized, { name: `${safeName}.png` });

            // 6. Zurückschicken
            return message.reply({
                content: `✅ **Sticker cloned!**\n> **Name:** \`${name}\`\n> **Tags:** ${tags}`,
                files: [file]
            });

        } catch (error) {
            console.error('Clone command error:', error);
            return message.reply(`❌ **Error:** \`${error.message}\``);
        }
    }
};
