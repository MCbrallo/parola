// Runs relay/worker.js on this machine with the same Durable Object behaviour, for tests and development.
// usage: node tools/relay-local.mjs [port]
import { WebSocketServer } from 'ws';
import http from 'node:http';
import { Room } from '../relay/worker.js';

globalThis.WebSocketRequestResponsePair = class {
  constructor(a, b) {
    this.request = a;
    this.response = b;
  }
};
const rooms = new Map();
function makeState() {
  const data = new Map();
  const sockets = new Set();
  return {
    sockets,
    setWebSocketAutoResponse(p) {
      this.auto = p;
    },
    getWebSockets: () => [...sockets],
    acceptWebSocket() {},
    storage: {
      get: async (k) => data.get(k),
      put: async (k, v) => (typeof k === 'object' ? Object.entries(k).forEach(([a, b]) => data.set(a, b)) : data.set(k, v)),
      delete: async (k) => data.delete(k),
      deleteAll: async () => data.clear(),
    },
  };
}
const port = Number(process.argv[2] || 8787);
const wss = new WebSocketServer({ noServer: true });
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/ice') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ iceServers: [] }));
  }
  // the same answer the worker gives to a plain request: does this session still exist
  const m = new URL(req.url, 'http://x').pathname.match(/^\/room\/([A-Za-z0-9]{6,16})$/);
  if (m) {
    const r = rooms.has(m[1]) ? await rooms.get(m[1]).room.fetch({ url: 'http://x' + req.url, headers: { get: () => undefined } }) : { status: 404, body: 'gone' };
    res.statusCode = r.status;
    return res.end(r.body);
  }
  res.end('parola relay ok (local)');
});
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{6,16})$/);
  if (!m) return socket.destroy();
  if (!rooms.has(m[1])) {
    const state = makeState();
    rooms.set(m[1], { state, room: new Room(state, {}) });
  }
  const { state, room } = rooms.get(m[1]);
  // the worker creates a WebSocketPair. here the pair is the real socket plus a thin wrapper
  let server_ws = null;
  globalThis.WebSocketPair = class {
    constructor() {
      let att = null;
      const wrap = {
        send: (d) => server_ws?.readyState === 1 && server_ws.send(d),
        close: (c, r) => server_ws?.close(c, r),
        serializeAttachment: (a) => (att = a),
        deserializeAttachment: () => att,
        queue: [],
      };
      this[0] = {};
      this[1] = wrap;
      this.wrap = wrap;
    }
  };
  let wrap = null;
  const Orig = globalThis.WebSocketPair;
  globalThis.WebSocketPair = class extends Orig {
    constructor() {
      super();
      wrap = this.wrap;
      const send = wrap.send;
      wrap.send = (d) => (server_ws ? send(d) : wrap.queue.push(d));
    }
  };
  const headers = new Map([['Upgrade', 'websocket']]);
  const r = await room.fetch({ url: 'http://x' + req.url, headers: { get: (k) => headers.get(k) } }).catch((e) => ({ status: 500, e }));
  if (!wrap || (r.status && r.status !== 101 && r.status !== 200)) {
    socket.write(`HTTP/1.1 ${r.status || 500} no\r\n\r\n`);
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    server_ws = ws;
    state.sockets.add(wrap);
    for (const d of wrap.queue.splice(0)) ws.send(d);
    ws.on('message', (d, bin) => {
      const s = bin ? d : d.toString();
      if (state.auto && s === state.auto.request) return ws.send(state.auto.response);
      room.webSocketMessage(wrap, s);
    });
    ws.on('close', (code) => {
      state.sockets.delete(wrap);
      room.webSocketClose(wrap, code);
    });
  });
});
globalThis.Response = class {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.body = body;
  }
};
server.listen(port, () => console.log('parola relay on ' + port));
