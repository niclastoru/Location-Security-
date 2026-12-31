// Schnittstelle für die Webseite. Öffentlich sind nur Status und Befehlsliste.
// Alles andere braucht DASHBOARD_SECRET, das auch bei der Webseite (Vercel) eingetragen ist.
const http = require('http');
const { createHash, timingSafeEqual } = require('crypto');
const { uniqueCommands, ICONS } = require('../models/help');
const { allowedSections, accessOf, powerRoles } = require('./web-access');
const { profile } = require('./web-stats');
const { SetupError, listSections, saveSection, runAction, overview } = require('./dashboard');

const MAX_BODY = 200000;
const hash = value => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function readBody(req) {
    const parts = [];
    let size = 0;
    for await (const part of req) {
        size += part.length;
        if (size > MAX_BODY) throw new HttpError(413, 'Too much text.');
        parts.push(part);
    }
    try {
        const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
        if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch { /* unten */ }
    throw new HttpError(400, 'Invalid request.');
}

// Die Befehlsliste kommt direkt aus dem laufenden Bot, neue Befehle erscheinen also von selbst
function commandList(client) {
    const commands = uniqueCommands(client).filter(c => c.category !== 'Developer')
        .map(c => ({ ...c, permissions: c.permissions ? String(c.permissions).replace(/([a-z])([A-Z])/g, '$1 $2') : null }));
    const names = [...new Set(commands.map(c => c.category))].sort();
    return {
        total: commands.length,
        categories: names.map(name => ({ name, icon: ICONS[name] || '📁', commands: commands.filter(c => c.category === name).map(({ category, ...c }) => c) }))
    };
}

const status = client => ({
    online: client.isReady(), servers: client.guilds.cache.size,
    users: client.guilds.cache.reduce((sum, g) => sum + (g.memberCount || 0), 0),
    ping: Math.max(0, Math.round(client.ws.ping)), since: client.readyTimestamp, commands: commandList(client).total,
    avatar: client.user?.displayAvatarURL({ size: 256 }) || null
});

const userOf = req => {
    const userId = String(req.headers['x-user-id'] || '');
    if (!/^\d{17,20}$/.test(userId)) throw new HttpError(401, 'Please log in again.');
    return userId;
};

async function context(client, supabase, req, guildId, own = false) {
    const userId = userOf(req);
    if (client.blacklist?.has(userId)) throw new HttpError(403, 'You cannot use this bot.');
    const guild = client.guilds.cache.get(guildId);
    if (!guild?.available) throw new HttpError(404, 'Akhi is not on this server.');
    // Rechte immer frisch bei Discord prüfen, nicht dem Browser glauben
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) throw new HttpError(403, 'You are not on this server.');
    const ctx = { client, supabase, guild, member, user: member.user };
    if (own) return ctx; // eigenes Profil darf jeder sehen
    const allowed = await allowedSections(supabase, member);
    if (allowed && !allowed.size) throw new HttpError(403, 'You need Administrator on this server, or a role with dashboard access.');
    return { ...ctx, allowed, powerRoles: await powerRoles(supabase, guild.id) };
}

async function route(client, supabase, req) {
    const { pathname, searchParams } = new URL(req.url, 'http://bot');
    if (pathname === '/api/status') return status(client);
    if (pathname === '/api/commands') return commandList(client);

    const secret = process.env.DASHBOARD_SECRET || '';
    if (secret.length < 20) throw new HttpError(503, 'The dashboard is not set up yet.');
    if (!same(req.headers.authorization || '', `Bearer ${secret}`)) throw new HttpError(401, 'Wrong key.');
    if (!client.isReady()) throw new HttpError(503, 'Akhi is starting. Please try again in a moment.');

    if (pathname === '/api/guilds') {
        const ids = (searchParams.get('ids') || '').split(',').slice(0, 250);
        const userId = userOf(req);
        const shared = ids.map(id => client.guilds.cache.get(id)).filter(Boolean);
        return { guilds: Object.fromEntries(await Promise.all(shared.map(async g => [g.id, { members: g.memberCount, access: await accessOf(supabase, g, userId) }]))) };
    }
    const mine = /^\/api\/me\/(\d{17,20})$/.exec(pathname);
    if (mine) return profile(await context(client, supabase, req, mine[1], true));
    const match = /^\/api\/guild\/(\d{17,20})(?:\/([a-z]+)(?:\/([a-z]+))?)?$/.exec(pathname);
    if (!match) throw new HttpError(404, 'Not found.');
    const [, guildId, section, action] = match;
    const ctx = await context(client, supabase, req, guildId);
    if (!section) return req.method === 'GET' ? overview(ctx) : Promise.reject(new HttpError(405, 'Not allowed.'));
    if (req.method === 'GET') return listSections(ctx, section);
    if (req.method !== 'POST') throw new HttpError(405, 'Not allowed.');
    const body = await readBody(req);
    return action ? runAction(ctx, section, action, body) : saveSection(ctx, section, body);
}

function startWeb(client, supabase) {
    // Railway setzt PORT selbst. Ohne PORT und ohne Schlüssel läuft der Bot ohne Webseite.
    const port = process.env.PORT || (process.env.DASHBOARD_SECRET && 8080);
    if (!port) return null;
    const server = http.createServer(async (req, res) => {
        const send = (code, data) => {
            res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        try {
            if (req.url === '/' || req.url === '/health') return send(client.isReady() ? 200 : 503, { ok: client.isReady() });
            return send(200, await route(client, supabase, req));
        } catch (error) {
            const known = error instanceof HttpError || error instanceof SetupError;
            if (!known) console.error('Webseite:', error);
            return send(error.status || (known ? 400 : 500), {
                error: known ? error.message : error.missingTable ? 'A table is missing in the database.' : 'Something went wrong. Please try again.'
            });
        }
    });
    server.requestTimeout = 15000;
    server.on('error', error => console.error('Webseite:', error.message));
    server.listen(port, () => console.log(`🌐 Schnittstelle für die Webseite auf Port ${port}${(process.env.DASHBOARD_SECRET || '').length < 20 ? ' (Dashboard aus: DASHBOARD_SECRET fehlt)' : ''}`));
    return server;
}

module.exports = { startWeb, commandList };
