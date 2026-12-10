// Parola session relay. Cloudflare Worker with one Durable Object per session code.
// It carries the door (knock, admit, deny) and WebRTC signalling. No audio or video passes through here.
// Hibernation API, so an idle session costs nothing.
const MAX_SOCKETS = 8;
const MAX_MESSAGE = 96 * 1024;

function allowed(request, env) {
  if (!env.ORIGINS) return true;
  const origin = request.headers.get('Origin') || '';
  return env.ORIGINS.split(',').map((s) => s.trim()).includes(origin);
}
function cors(request, env) {
  const origin = request.headers.get('Origin') || '*';
  return { 'Access-Control-Allow-Origin': allowed(request, env) ? origin : 'null', Vary: 'Origin' };
}

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }
  sockets() {
    return this.state.getWebSockets().map((ws) => ({ ws, a: ws.deserializeAttachment() || {} }));
  }
  send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {}
  }
  members() {
    return this.sockets().filter((s) => s.a.role === 'host' || s.a.admitted);
  }
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      // a plain request asks whether the session still exists. a guest that was away tells an ended session from a bad network with it
      const open = !!(await this.state.storage.get('hostKey'));
      return new Response(open ? 'open' : 'gone', { status: open ? 200 : 404, headers: { ...cors(request, this.env), 'Cache-Control': 'no-store' } });
    }
    const url = new URL(request.url);
    const id = (url.searchParams.get('id') || '').slice(0, 40);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const key = (url.searchParams.get('key') || '').slice(0, 80);
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return new Response('bad id', { status: 400 });
    const stored = await this.state.storage.get('hostKey');
    if (role === 'host') {
      if (key.length < 16) return new Response('bad key', { status: 400 });
      if (stored && stored !== key) return new Response('taken', { status: 403 });
      if (!stored) await this.state.storage.put({ hostKey: key, hostId: id });
    } else if (!stored) return new Response('no session', { status: 404 });
    if (this.state.getWebSockets().length >= MAX_SOCKETS) return new Response('full', { status: 429 });
    // a second connection with the same id replaces the first
    for (const s of this.sockets()) if (s.a.id === id) try { s.ws.close(4000, 'replaced'); } catch {}

    const pair = new WebSocketPair();
    const server = pair[1];
    this.state.acceptWebSocket(server);
    const admitted = role === 'guest' ? await this.state.storage.get('adm:' + id) : null;
    server.serializeAttachment({ id, role, admitted: !!admitted, name: admitted?.name || '' });
    if (role === 'host') {
      this.send(server, { t: 'open', peers: this.members().filter((s) => s.a.id !== id).map((s) => ({ id: s.a.id, name: s.a.name })) });
      for (const s of this.sockets()) if (s.a.role === 'guest' && s.a.admitted) this.send(s.ws, { t: 'peer', id, host: true });
      for (const s of this.sockets()) if (s.a.role === 'guest' && !s.a.admitted && s.a.knock) this.send(server, { t: 'knock', from: s.a.id, ...s.a.knock });
    } else if (admitted) this.welcome(server, id, admitted.name);
    else this.send(server, { t: 'door', host: this.sockets().some((s) => s.a.role === 'host') });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  welcome(ws, id, name) {
    const others = this.members().filter((s) => s.a.id !== id);
    this.send(ws, { t: 'admitted', peers: others.map((s) => ({ id: s.a.id, name: s.a.name, host: s.a.role === 'host' })) });
    for (const s of others) this.send(s.ws, { t: 'peer', id, name });
  }
  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    const a = ws.deserializeAttachment() || {};
    const find = (id) => this.sockets().find((s) => s.a.id === id);
    if (m.t === 'knock' && a.role === 'guest' && !a.admitted) {
      const knock = { name: String(m.name || '').slice(0, 40), ink: m.ink };
      ws.serializeAttachment({ ...a, knock });
      const host = this.sockets().find((s) => s.a.role === 'host');
      if (host) this.send(host.ws, { t: 'knock', from: a.id, ...knock });
    } else if (m.t === 'admit' && a.role === 'host') {
      const g = find(m.to);
      if (!g || g.a.role !== 'guest') return;
      const name = g.a.knock?.name || '';
      await this.state.storage.put('adm:' + g.a.id, { name });
      g.ws.serializeAttachment({ id: g.a.id, role: 'guest', admitted: true, name });
      this.welcome(g.ws, g.a.id, name);
    } else if (m.t === 'deny' && a.role === 'host') {
      const g = find(m.to);
      if (!g || g.a.role !== 'guest') return;
      this.send(g.ws, { t: 'denied' });
      try { g.ws.close(4003, 'denied'); } catch {}
    } else if (m.t === 'kick' && a.role === 'host') {
      // the admission goes too, so a reload does not bring the guest back in without knocking
      const id = String(m.to || '').slice(0, 40);
      await this.state.storage.delete('adm:' + id);
      const g = find(id);
      if (!g || g.a.role !== 'guest' || !g.a.admitted) return;
      g.ws.serializeAttachment({ id, role: 'guest', admitted: false, name: g.a.name });
      this.send(g.ws, { t: 'removed' });
      for (const s of this.members()) this.send(s.ws, { t: 'left', id, gone: true });
      try { g.ws.close(4003, 'removed'); } catch {}
    } else if (m.t === 'sig' && (a.role === 'host' || a.admitted)) {
      const to = find(m.to);
      if (to && (to.a.role === 'host' || to.a.admitted)) this.send(to.ws, { t: 'sig', from: a.id, data: m.data });
    } else if (m.t === 'end' && a.role === 'host') {
      for (const s of this.sockets()) {
        this.send(s.ws, { t: 'ended' });
        try { s.ws.close(4001, 'ended'); } catch {}
      }
      await this.state.storage.deleteAll();
    }
  }
  leave(ws, gone = false) {
    const a = ws.deserializeAttachment() || {};
    if (a.role !== 'host' && !a.admitted) {
      const host = this.sockets().find((s) => s.a.role === 'host');
      if (host && a.knock) this.send(host.ws, { t: 'unknock', from: a.id });
      return;
    }
    for (const s of this.members()) if (s.ws !== ws) this.send(s.ws, gone ? { t: 'left', id: a.id, gone: true } : { t: 'left', id: a.id });
  }
  webSocketClose(ws, code) {
    // 4002 is someone who walked out on purpose. the others stop showing them instead of waiting for them
    if (code !== 4000) this.leave(ws, code === 4002);
  }
  webSocketError(ws) {
    this.leave(ws);
  }
}

async function ice(env) {
  const servers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  // optional: a Cloudflare Realtime TURN key, for networks that block direct connections
  if (env.TURN_KEY_ID && env.TURN_API_TOKEN) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
      });
      if (r.ok) {
        const j = await r.json();
        if (Array.isArray(j.iceServers)) return j.iceServers;
      }
    } catch {}
  }
  return servers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: { ...cors(request, env), 'Access-Control-Allow-Methods': 'GET' } });
    if (!allowed(request, env)) return new Response('origin not allowed', { status: 403 });
    const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{6,16})$/);
    if (m) return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
    if (url.pathname === '/ice') return Response.json({ iceServers: await ice(env) }, { headers: { ...cors(request, env), 'Cache-Control': 'no-store' } });
    return new Response('parola relay ok', { headers: cors(request, env) });
  },
};
