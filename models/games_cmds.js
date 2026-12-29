const { playRPS, playPPDuel, playMemory } = require('./games');

module.exports = {
    category: 'Games',
    subCommands: {
        memory: {
            aliases: ['mem', 'cardgame'], description: 'Play Memory card game', category: 'Games',
            execute: (message, args, { client }) => playMemory(message, client)
        },
        rps: {
            aliases: ['rockpaperscissors', 'rpsgame'], description: 'Play Rock Paper Scissors', category: 'Games',
            execute: (message, args, { client }) => playRPS(message, args, client)
        },
        ppduel: {
            aliases: ['pp', 'duel', 'ppbattle'], description: 'Challenge someone to a PP duel', category: 'Games',
            execute: (message, args, { client }) => playPPDuel(message, args, client)
        }
    }
};
