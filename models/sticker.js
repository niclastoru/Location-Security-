// commands/sticker.js
const {
    SlashCommandBuilder,
    AttachmentBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');
const sharp = require('sharp');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('clone')
        .setDescription('Clone a sticker from an image or another sticker')
        .addAttachmentOption(option =>
            option.setName('file')
                .setDescription('The image or sticker to clone')
                .setRequired(true)
        )
        .addStringOption(option =>
            option.setName('name')
                .setDescription('Name for the cloned sticker (2-30 characters)')
                .setRequired(false)
                .setMinLength(2)
                .setMaxLength(30)
        )
        .addStringOption(option =>
            option.setName('tags')
                .setDescription('Emoji tags for the sticker (e.g. 😀,😎)')
                .setRequired(false)
        )
        .addBooleanOption(option =>
            option.setName('upload')
                .setDescription('Upload directly to this server as a sticker (requires Manage Expressions)')
                .setRequired(false)
        ),

    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const attachment = interaction.options.getAttachment('file');
        const name = interaction.options.getString('name') || `clone_${Date.now()}`;
        const tags = interaction.options.getString('tags') || '🎨';
        const shouldUpload = interaction.options.getBoolean('upload') ?? false;

        // Prüfen ob es ein Bild ist
        if (!attachment.contentType?.startsWith('image/')) {
            return interaction.editReply({
                content: '❌ **Error:** The provided file is not an image or sticker.'
            });
        }

        // Größe prüfen (max 8MB)
        if (attachment.size > 8 * 1024 * 1024) {
            return interaction.editReply({
                content: '❌ **Error:** File is too large. Maximum size is **8MB**.'
            });
        }

        try {
            // Datei herunterladen
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error(`Failed to download: ${response.statusText}`);
            const buffer = Buffer.from(await response.arrayBuffer());

            // Auf 320x320 PNG resizen (Discord-Standard)
            const resized = await sharp(buffer, { animated: true })
                .resize(320, 320, {
                    fit: 'contain',
                    background: { r: 0, g: 0, b: 0, alpha: 0 }
                })
                .png()
                .toBuffer();

            const fileName = `${name.replace(/[^a-zA-Z0-9_]/g, '_')}.png`;
            const file = new AttachmentBuilder(resized, { name: fileName });

            // Optional: direkt als Server-Sticker hochladen
            if (shouldUpload) {
                if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuildExpressions)) {
                    return interaction.editReply({
                        content: '❌ **Error:** You need the **Manage Expressions** permission to upload stickers.'
                    });
                }

                if (!interaction.guild) {
                    return interaction.editReply({
                        content: '❌ **Error:** This command can only upload stickers inside a server.'
                    });
                }

                try {
                    const sticker = await interaction.guild.stickers.create({
                        file: resized,
                        name: name,
                        tags: tags,
                        description: `Cloned by ${interaction.user.tag}`
                    });

                    return interaction.editReply({
                        content: `✅ **Sticker cloned and uploaded!**\n> **Name:** ${sticker.name}\n> **ID:** \`${sticker.id}\``,
                        files: [file]
                    });
                } catch (uploadError) {
                    console.error('Sticker upload error:', uploadError);
                    return interaction.editReply({
                        content: `⚠️ **Cloned locally, but upload failed:** ${uploadError.message}\nHere is your cloned sticker:`,
                        files: [file]
                    });
                }
            }

            // Standard: geklonten Sticker zurückschicken
            return interaction.editReply({
                content: `✅ **Sticker cloned successfully!**\n> **Name:** \`${name}\``,
                files: [file]
            });

        } catch (error) {
            console.error('Clone command error:', error);
            return interaction.editReply({
                content: `❌ **Error while cloning sticker:**\n\`\`\`\n${error.message}\n\`\`\``
            });
        }
    }
};
