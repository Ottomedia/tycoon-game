// Ufficiarredati.it Tycoon 16.0 beta — server multiplayer
// Stessa logica dell'originale, riformattata, con in più:
//  - pulizia automatica delle stanze inattive (prima restavano in RAM per sempre)
//  - limite al numero di stanze contemporanee e alla coda dei comandi
//  - endpoint /healthz per il controllo di stato dell'hosting
const http = require('http'), fs = require('fs'), crypto = require('crypto');

const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // stanza eliminata dopo 2 ore senza richieste
const MAX_ROOMS = 300;                  // tetto di sicurezza contro la saturazione della memoria
const MAX_COMMANDS = 200;               // coda comandi massima per stanza

const rooms = new Map();
const key = () => crypto.randomBytes(18).toString('hex');
const clean = s => String(s || '').replace(/[<>&"'`]/g, '').trim().slice(0, 24) || 'Giocatore';

setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) if (now - r.lastSeen > ROOM_TTL_MS) rooms.delete(code);
}, 10 * 60 * 1000).unref();

http.createServer(async (req, res) => {
  const send = (v, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(v));
  };
  try {
    const u = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && u.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    }
    if (req.method === 'GET' && ['/', '/online.js'].includes(u.pathname)) {
      res.writeHead(200, { 'Content-Type': u.pathname === '/' ? 'text/html; charset=utf-8' : 'application/javascript' });
      return res.end(fs.readFileSync(__dirname + (u.pathname === '/' ? '/index.html' : '/online.js')));
    }
    if (req.method !== 'POST' || u.pathname != '/api') return send({ error: 'Non trovato' }, 404);

    let raw = '';
    for await (const c of req) {
      raw += c;
      if (raw.length > 1500000) return send({ error: 'Troppo grande' }, 413);
    }
    const d = JSON.parse(raw);
    let r = rooms.get(d.room);
    const i = r?.members.findIndex(m => m.token === d.token);

    if (d.op === 'create') {
      if (rooms.size >= MAX_ROOMS) return send({ error: 'Server pieno, riprova più tardi' }, 503);
      let code;
      do { code = crypto.randomBytes(4).toString('hex').toUpperCase(); } while (rooms.has(code));
      r = { members: [{ name: clean(d.name), token: key() }], started: false, version: 0, state: null, commands: [], seq: 0, lastSeen: Date.now() };
      rooms.set(code, r);
      return send({ room: code, token: r.members[0].token, seat: 0 });
    }
    if (!r) return send({ error: 'Stanza inesistente' }, 404);
    r.lastSeen = Date.now();

    if (d.op === 'join') {
      if (r.started || r.members.length >= 4) return send({ error: 'Stanza chiusa o piena' }, 409);
      const m = { name: clean(d.name), token: key() };
      r.members.push(m);
      return send({ room: d.room, token: m.token, seat: r.members.length - 1 });
    }
    if (i < 0) return send({ error: 'Accesso negato' }, 403);

    if (d.op === 'start' && i === 0 && r.members.length >= 2 && !r.started) r.started = true;
    if (d.op === 'publish' && i === 0 && r.started) { r.state = d.state; r.version++; }
    if (d.op === 'action' && r.started && r.state?.actor === i && d.rev === r.state.rev && r.state.actions.includes(d.action)) {
      if (!r.commands.some(c => c.rev === d.rev)) r.commands.push({ id: ++r.seq, action: d.action, rev: d.rev });
      if (r.commands.length > MAX_COMMANDS) r.commands = r.commands.slice(-MAX_COMMANDS / 2);
    }
    if (d.op === 'poll' || d.op === 'start' || d.op === 'publish' || d.op === 'action') {
      return send({
        names: r.members.map(m => m.name),
        started: r.started,
        version: r.version,
        state: i === 0 ? null : r.state,
        commands: i === 0 ? r.commands.filter(c => c.id > (d.ack || 0)) : []
      });
    }
    return send({ error: 'Operazione non valida' }, 400);
  } catch (e) {
    send({ error: 'Richiesta non valida' }, 400);
  }
}).listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('Tycoon online pronto'));
