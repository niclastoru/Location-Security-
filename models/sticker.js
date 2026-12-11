// commands/sticker.js
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const sharp = require('sharp');
const apng = require('sharp-apng');

module.exports = {
    name: 'clone',
    alias: ['steal', 'take'],
    description: 'Clone a sticker (static or animated GIF/APNG) and save it to the server',
    category: 'Sticker',
    usage: '!clone [name] | [tags]',

    async execute(message, args, client, prefix) {
        try {
            // 1. Server check
            if (!message.guild) {
                return message.reply('❌ **Error:** This command can only be used inside a server.');
            }

            // 2. Determine target message
            const target = message.reference
                ? await message.channel.messages.fetch(message.reference.messageId)
                : message;

            // 3. Find attachment / sticker
            let attachment = target.attachments?.first();
            let isDiscordSticker = false;

            if (!attachment && target.stickers?.size > 0) {
                const sticker = target.stickers.first();
                if (sticker.format === 3) {
                    return message.reply('❌ **Error:** Lottie (JSON) stickers cannot be cloned.');
                }
                attachment = {
                    url: sticker.url,
                    contentType: sticker.format === 2 ? 'image/apng' : (sticker.format === 4 ? 'image/gif' : 'image/png'),
                    size: 0
                };
                isDiscordSticker = true;
            }

            if (!attachment) {
                return message.reply(
                    `❌ **Error:** Reply to a sticker/image or attach one.\nUsage: \`${prefix}clone [name] | [tags]\``
                );
            }

            // 4. Type check
            const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/apng'];
            const isImage = attachment.contentType
                ? allowedTypes.includes(attachment.contentType)
                : true;

            if (!isImage) {
                return message.reply('❌ **Error:** The file is not a supported image (PNG/JPG/WEBP/GIF).');
            }

            // 5. Parse name & tags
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

            // 7. Detect animation (metadata.pages > 1 or GIF/APNG type)
            const metadata = await sharp(buffer, { animated: true }).metadata();
            const isAnimated = (metadata.pages && metadata.pages > 1) ||
                               attachment.contentType === 'image/gif' ||
                               attachment.contentType === 'image/apng';

            // 8. Resize & encode — key: use sharp-apng for animated images
            let resized;
            if (isAnimated) {
                // Resize first with sharp, then convert to APNG
                const sharpInstance = sharp(buffer, { animated: true })
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    });

                // Core: generate animated PNG (APNG) instead of static PNG
                resized = await apng.sharpToApng(sharpInstance);
            } else {
                // Static images use normal PNG
                resized = await sharp(buffer)
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .png({ compressionLevel: 9, quality: 80 })
                    .toBuffer();
            }

            // 9. Size check (Discord limit 512 KB)
            if (resized.length > 512 * 1024) {
                return message.reply(
                    `❌ **Error:** Sticker is too large after compression (${(resized.length / 1024).toFixed(1)} KB). Discord limit is **512 KB**.\nTry a shorter GIF or a simpler image.`
                );
            }

            // 10. Permission check
            if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
                return message.reply(
                    '❌ **Error:** I need the **Manage Expressions** permission to save stickers.'
                );
            }

            // 11. Upload to server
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
