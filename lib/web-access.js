// Wer darf welche Bereiche des Dashboards öffnen? Administratoren alles, Team-Rollen nur, was eingestellt ist.
const { getConfig } = require('./mod-config');

// Diese Bereiche könnten dem Team selbst mehr Rechte geben oder den Schutz abschalten
const ADMIN_ONLY = ['access', 'antinuke', 'modroles'];

// null = alles (Administrator), sonst die erlaubten Bereiche (leer = kein Zugang)
async function allowedSections(supabase, member) {
    if (member.permissions.has('Administrator')) return null;
    const { webRoles } = await getConfig(supabase, member.guild.id);
    return new Set(Object.entries(webRoles).filter(([role]) => member.roles.cache.has(role))
        .flatMap(([, sections]) => sections).filter(id => !ADMIN_ONLY.includes(id)));
}

// Für die Server-Auswahl: 'admin', 'team' oder null. Fragt Discord nur, wenn der Server überhaupt Team-Rollen hat.
async function accessOf(supabase, guild, userId) {
    const { webRoles } = await getConfig(supabase, guild.id).catch(() => ({ webRoles: {} }));
    const known = guild.members.cache.get(userId);
    if (!known && !Object.keys(webRoles).length) return null;
    const member = known || await guild.members.fetch(userId).catch(() => null);
    if (!member) return null;
    const allowed = await allowedSections(supabase, member).catch(() => new Set());
    return !allowed ? 'admin' : allowed.size ? 'team' : null;
}

// Rollen mit Dashboard-Zugang oder Mod-Rechten darf niemand kaufen, verdienen oder automatisch bekommen
async function powerRoles(supabase, guildId) {
    const { webRoles, modroles } = await getConfig(supabase, guildId);
    return new Set([...Object.keys(webRoles), ...Object.keys(modroles)]);
}

module.exports = { ADMIN_ONLY, allowedSections, accessOf, powerRoles };
