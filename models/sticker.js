const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

module.exports = {
    name: 'clone',
    alias: ['steal', 'take'],
    desc: 'Klont einen Sticker',
    category: 'Sticker',
    usage: '!clone',
    
    async execute(sock, m, args, prefix) {
        try {
            const quoted = m.quoted;
            
            if (!quoted) {
                return sock.sendMessage(m.chat, {
                    text: `❌ Antworte auf einen Sticker mit *${prefix}clone*`
                }, { quoted: m });
            }
            
            if (quoted.mtype !== 'stickerMessage') {
                return sock.sendMessage(m.chat, {
                    text: `❌ Das ist kein Sticker!`
                }, { quoted: m });
            }
            
            await sock.sendMessage(m.chat, { react: { text: '⏳', key: m.key } });
            
            // Sticker herunterladen
            const stream = await downloadContentFromMessage(
                quoted.message.stickerMessage,
                'sticker'
            );
            
            let buffer = Buffer.from([]);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }
            
            // Sticker senden
            await sock.sendMessage(m.chat, {
                sticker: buffer
            }, { quoted: m });
            
            await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
            
        } catch (error) {
            console.error('Clone Error:', error);
            await sock.sendMessage(m.chat, {
                text: `❌ Fehler: ${error.message}`
            }, { quoted: m });
        }
    }
};
