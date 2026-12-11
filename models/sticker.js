// commands/sticker.js
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const sharp = require('sharp');

module.exports = {
    name: 'clone',
    alias: ['steal', 'take'],
    description: 'Clone a sticker (static or animated GIF) and save it to the server',
    category: 'Sticker',
    usage: '!clone [name] | [tags]',

    async execute(message, args, client, prefix) {
        try {
            // 1. Server-Check
            if (!message.guild) {
                return message.reply('❌ **Error:** This command can only be used inside a server.');
            }

            // 2. Ziel-Nachricht bestimmen
            const target = message.reference
                ? await message.channel.messages.fetch(message.reference.messageId)
                : message;

            // 3. Anhang / Sticker finden
            let attachment = target.attachments?.first();
            let isDiscordSticker = false;

            if (!attachment && target.stickers?.size > 0) {
                const sticker = target.stickers.first();
                if (sticker.format === 3) {
                    return message.reply('❌ **Error:** Lottie (JSON) stickers cannot be cloned.');
                }
                // format 1 = PNG, 2 = APNG (animated), 3 = Lottie
                attachment = {
                    url: sticker.url,
                    contentType: sticker.format === 2 ? 'image/apng' : 'image/png',
                    size: 0
                };
                isDiscordSticker = true;
            }

            if (!attachment) {
                return message.reply(
                    `❌ **Error:** Reply to a sticker/image or attach one.\nUsage: \`${prefix}clone [name] | [tags]\``
                );
            }

            // 4. Typ prüfen – jetzt auch GIF & APNG erlaubt
            const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/apng'];
            const isImage = attachment.contentType
                ? allowedTypes.includes(attachment.contentType)
                : true; // Discord-Sticker ohne contentType durchlassen

            if (!isImage) {
                return message.reply('❌ **Error:** The file is not a supported image (PNG/JPG/WEBP/GIF).');
            }

            // 5. Name & Tags
            let name = `clone_${Date.now()}`;
            let tags = '🎨';
            if (args.length > 0) {
                const raw = args.join(' ');
                const [n, t] = raw.split('|').map(s => s?.trim());
                if (n) name = n;
                if (t) tags = t;
            }

            let safeName = name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 30);
            if (safeName.length < 2) safeName = `clone_${Date.now()}`.slice(0, 30);

            // 6. Download
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
            const buffer = Buffer.from(await response.arrayBuffer());

            // 7. Prüfen ob animiert (GIF oder APNG)
            const metadata = await sharp(buffer, { animated: true }).metadata();
            const isAnimated = (metadata.pages && metadata.pages > 1) || attachment.contentType === 'image/gif';

            // 8. Resize auf 320x320 + als APNG (animiert) oder PNG (statisch) ausgeben
            let resized;
            if (isAnimated) {
                // Animiertes PNG (APNG) erstellen – Discord-Sticker-Standard
                resized = await sharp(buffer, { animated: true })
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .png({
                        compressionLevel: 9,
                        quality: 80,
                        // Wichtig: diese Option erhält die Animation als APNG
                        force: true
                    })
                    .toBuffer();
            } else {
                // Statisches PNG
                resized = await sharp(buffer)
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .png({ compressionLevel: 9, quality: 80 })
                    .toBuffer();
            }

            // 9. Größe prüfen (512 KB Limit)
            if (resized.length > 512 * 1024) {
                return message.reply(
                    `❌ **Error:** Sticker is too large after compression (${(resized.length / 1024).toFixed(1)} KB). Discord limit is **512 KB**.`
                );
            }

            // 10. Berechtigung prüfen
            if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
                return message.reply(
                    '❌ **Error:** I need the **Manage Expressions** permission to save stickers.'
                );
            }

            // 11. Upload zum Server
            try {
                const sticker = await message.guild.stickers.create({
                    file: resized,
                    name: safeName,
                    tags: tags,
                    description: `Cloned by ${message.author.tag}${isAnimated ? ' (animated)' : ''}`
                });

                return message.reply({
                    content: `✅ **${isAnimated ? 'Animated ' : ''}Sticker cloned and saved to server!**\n> **Name:** \`${sticker.name}\`\n> **Tags:** ${tags}\n> **Type:** ${isAnimated ? 'APNG (animated)' : 'PNG (static)'}\n> **ID:** \`${sticker.id}\``
                });

            } catch (uploadError) {
                console.error('Sticker upload failed:', uploadError);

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
