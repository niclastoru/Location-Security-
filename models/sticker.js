// commands/sticker.js
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const os = require('os');

module.exports = {
    name: 'clone',
    aliases: ['clonesticker', 'stealsticker'],
    permissions: 'ManageGuildExpressions',
    description: 'Clone a sticker (static or animated) and save it to the server',
    category: 'Sticker',
    usage: '!clone [name] | [tags]',

    async execute(message, args, { client }) {
        const prefix = client.prefixes.get(message.guild?.id) || '!';
        try {
            if (!message.guild) {
                return message.reply('❌ **Error:** This command can only be used inside a server.');
            }

            // 1. Ziel-Nachricht bestimmen (Reply oder eigene Nachricht)
            const target = message.reference
                ? await message.channel.messages.fetch(message.reference.messageId)
                : message;

            // 2. Anhang / Sticker finden
            let attachment = target.attachments?.first();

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
            }

            if (!attachment || !attachment.url) {
                return message.reply(
                    `❌ **Error:** Reply to a sticker/image or attach one.\nUsage: \`${prefix}clone [name] | [tags]\``
                );
            }

            // 3. Typ prüfen
            const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/apng'];
            const isImage = attachment.contentType ? allowedTypes.includes(attachment.contentType) : true;
            if (!isImage) {
                return message.reply('❌ **Error:** The file is not a supported image (PNG/JPG/WEBP/GIF).');
            }

            // 4. Name & Tags aus Args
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

            // 5. Download
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
            const arrayBuffer = await response.arrayBuffer();
            if (!arrayBuffer || arrayBuffer.byteLength === 0) {
                throw new Error('Downloaded file is empty.');
            }
            const buffer = Buffer.from(arrayBuffer);

            // 6. Animation erkennen
            const metadata = await sharp(buffer, { animated: true }).metadata();
            const isAnimated = (metadata.pages && metadata.pages > 1) ||
                               attachment.contentType === 'image/gif' ||
                               attachment.contentType === 'image/apng';

            // 7. Verarbeitung
            let resizedBuffer;
            let tmpFilePath = null;

            const isApng = attachment.contentType === 'image/apng';
            if (isApng) {
                // sharp kann APNG nicht animiert lesen: Original unverändert hochladen
                resizedBuffer = buffer;
            } else if (isAnimated) {
                // Statt APNG nutzen wir GIF (verhindert die Streifen-Bugs von sharp-apng)
                resizedBuffer = await sharp(buffer, { animated: true })
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .gif()
                    .toBuffer();

                // Temporäre .gif Datei für den Upload erstellen
                tmpFilePath = path.join(os.tmpdir(), `sticker_${Date.now()}.gif`);
                fs.writeFileSync(tmpFilePath, resizedBuffer);
            } else {
                // Statisches Bild als PNG
                resizedBuffer = await sharp(buffer)
                    .resize(320, 320, {
                        fit: 'contain',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .png({ compressionLevel: 9, quality: 80 })
                    .toBuffer();
            }

            // 8. Größenprüfung (Discord-Limit 512 KB)
            if (resizedBuffer.length > 512 * 1024) {
                if (tmpFilePath && fs.existsSync(tmpFilePath)) fs.unlinkSync(tmpFilePath);
                return message.reply(
                    `❌ **Error:** Sticker is too large (${(resizedBuffer.length / 1024).toFixed(1)} KB). Discord limit is **512 KB**.\nTry a shorter GIF.`
                );
            }

            // 9. Berechtigung prüfen
            if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
                if (tmpFilePath && fs.existsSync(tmpFilePath)) fs.unlinkSync(tmpFilePath);
                return message.reply('❌ **Error:** I need the **Manage Expressions** permission to save stickers.');
            }

            // 10. Hochladen
            try {
                let sticker;

                if (isAnimated && tmpFilePath) {
                    // Bei GIFs den Dateipfad übergeben (verhindert Discord API "Invalid Asset" Fehler)
                    sticker = await message.guild.stickers.create({
                        file: tmpFilePath,
                        name: safeName,
                        tags: tags,
                        description: `Cloned by ${message.author.tag} (animated)`
                    });
                } else {
                    // Statische PNGs können als Buffer hochgeladen werden
                    sticker = await message.guild.stickers.create({
                        file: resizedBuffer,
                        name: safeName,
                        tags: tags,
                        description: `Cloned by ${message.author.tag}`
                    });
                }

                return message.reply({
                    content: `✅ **${isAnimated ? 'Animated ' : ''}Sticker cloned and saved to server!**\n> **Name:** \`${sticker.name}\`\n> **Tags:** ${tags}\n> **Type:** ${isAnimated ? `${isApng ? 'APNG' : 'GIF'} (animated)` : 'PNG (static)'}\n> **ID:** \`${sticker.id}\``
                });

            } catch (uploadError) {
                console.error('Sticker upload failed:', uploadError);
                // Fallback: Datei zurücksenden, wenn der Upload fehlschlägt
                const file = new AttachmentBuilder(resizedBuffer, { name: isAnimated ? `${safeName}.${isApng ? 'png' : 'gif'}` : `${safeName}.png` });
                return message.reply({
                    content: `⚠️ **Could not save to server:** \`${uploadError.message}\`\nHere is the cloned sticker instead:`,
                    files: [file]
                });
            } finally {
                // Temporäre Datei aufräumen
                if (tmpFilePath && fs.existsSync(tmpFilePath)) {
                    try { fs.unlinkSync(tmpFilePath); } catch (e) {}
                }
            }

        } catch (error) {
            console.error('Clone command error:', error);
            return message.reply(`❌ **Error:** \`${error.message}\``);
        }
    }
};
