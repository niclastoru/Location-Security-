const { isDeveloper } = require('./dev');

module.exports = {
    name: 'debug',
    category: 'Developer',
    description: 'Debug command',
    async execute(message, args, { client }) {
        if (!isDeveloper(message.author.id)) return message.reply('❌ Developer only.');
        const lines = [...client.commands].map(([name, command]) =>
            `${name} | ${command.category || '-'} | ${command.permissions || 'everyone'} | ${command.description || '-'}`);
        const categories = [...new Set([...client.commands.values()].map(c => c.category).filter(Boolean))];
        const output = `Total: ${client.commands.size}\nCategories: ${categories.join(', ')}\n\n${lines.join('\n')}`;
        return message.reply({ files: [{ attachment: Buffer.from(output), name: 'commands.txt' }] });
    }
};
