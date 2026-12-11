// commands/sticker.js
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const sharp = require('sharp');

module.exports = {
    name: 'clone',
    alias: ['steal', 'take'],
    description: 'Clone a sticker and save it to the server',
    category: 'Sticker',
    usage: '!clone [name] | [tags]',

    async execute(message, args, client, prefix) {
        try {
            // 1. Prüfen ob in einem Server
            if (!message.guild) {
                return message.reply('❌ **Error:** This command can only be used inside a server.');
            }

            // 2. Ziel-Nachricht bestimmen (Reply oder eigene Nachricht)
            const target = message.reference
                ? await message.channel.messages.fetch(message.reference.messageId)
                : message;

            // 3. Anhang / Sticker finden
            let attachment = target.attachments?.first();

            // Echter Discord-Sticker (kein Attachment)
            if (!attachment && target.stickers?.size > 0) {
                const sticker = target.stickers.first();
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

            // 4. Typ prüfen
            if (attachment.contentType && !attachment.contentType.startsWith('image/')) {
                return message.reply('❌ **Error:** The file is not an image or sticker.');
            }

            // 5. Name & Tags aus Args holen (!clone MeinName | 😀,😎)
            let name = `clone_${Date.now()}`;
            let tags = '🎨';
            if (args.length > 0) {
                const raw = args.join(' ');
                const [n, t] = raw.split('|').map(s => s?.trim());
                if (n) name = n;
                if (t) tags = t;
            }

            // Name bereinigen (Discord: 2-30 Zeichen, alphanumerisch + _)
            let safeName = name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 30);
            if (safeName.length < 2) safeName = `clone_${Date.now()}`.slice(0, 30);

            // 6. Download
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
            const buffer = Buffer.from(await response.arrayBuffer());

            // 7. Resize auf 320x320 PNG + Kompression (max 512 KB!)
            const resized = await sharp(buffer, { animated: true })
                .resize(320, 320, {
                    fit: 'contain',
                    background: { r: 0, g: 0, b: 0, alpha: 0 }
                })
                .png({ compressionLevel: 9, quality: 80 })
                .toBuffer();

            // 8. Größe prüfen (Discord-Limit: 512 KB)
            if (resized.length > 512 * 1024) {
                return message.reply(
                    `❌ **Error:** Sticker is too large after compression (${(resized.length / 1024).toFixed(1)} KB). Discord limit is **512 KB**.`
                );
            }

            // 9. Berechtigung prüfen
            if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
                return message.reply(
                    '❌ **Error:** I need the **Manage Expressions** permission to save stickers.'
                );
            }

            // 10. Upload zum Server
            try {
                const sticker = await message.guild.stickers.create({
                    file: resized,
                    name: safeName,
                    tags: tags,
                    description: `Cloned by ${message.author.tag}`
                });

                return message.reply({
                    content: `✅ **Sticker cloned and saved to server!**\n> **Name:** \`${sticker.name}\`\n> **Tags:** ${tags}\n> **ID:** \`${sticker.id}\``
                });

            } catch (uploadError) {
                console.error('Sticker upload failed:', uploadError);

                // Fallback: Sticker trotzdem als Datei zurückschicken
                const file = new AttachmentBuilder(resized, { name: `${safeName}.png` });
                return message.reply({
                    content: `⚠️ **Could not save to server:** \`${uploadError.message}\`\nHere is the cloned sticker instead:`,
                    files: [file]
                });
            }

        } catch (error) {
            console.error('Clone command error:', error);
            return message.reply(`❌ **Error:** \`${error.message}\``);
        }
    }
};
