// Balanceador mínimo para la prueba de caída de una instancia (hace de ALB en local).
//   node load/lb.mjs 4200 http://127.0.0.1:4101 http://127.0.0.1:4102
//
// Comportamiento parecido al de un ALB:
//   - reparte en round-robin;
//   - si una instancia rechaza la conexión, la marca caída unos segundos y reintenta en otra
//     (solo si la solicitud no llegó a enviarse, así que es seguro);
//   - si la instancia muere con la solicitud en vuelo devuelve 502: el proveedor reintenta y la
//     idempotencia por reserveId evita duplicar el movimiento de dinero.
import http from 'node:http';

const [port, ...targets] = process.argv.slice(2);
const backends = targets.map((t) => {
  const u = new URL(t);
  return { host: u.hostname, port: Number(u.port), downUntil: 0, agent: new http.Agent({ keepAlive: true, maxSockets: 512 }) };
});
let rr = 0;
const stats = { ok: 0, retried: 0, bad_gateway: 0 };

function pickBackend(exclude) {
  const now = Date.now();
  for (let i = 0; i < backends.length; i++) {
    const b = backends[rr++ % backends.length];
    if (b !== exclude && b.downUntil <= now) return b;
  }
  return undefined;
}

function forward(req, res, body, tried) {
  const b = pickBackend(tried);
  if (!b) {
    stats.bad_gateway++;
    res.writeHead(503, { 'Retry-After': '1' }).end('{"error":"sin instancias sanas"}');
    return;
  }
  const out = http.request(
    { host: b.host, port: b.port, method: req.method, path: req.url, headers: req.headers, agent: b.agent },
    (r) => {
      stats.ok++;
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  out.on('error', (err) => {
    b.downUntil = Date.now() + 3000;
    if (!res.headersSent && err.code === 'ECONNREFUSED' && !tried) {
      stats.retried++;
      forward(req, res, body, b);
    } else if (!res.headersSent) {
      stats.bad_gateway++;
      res.writeHead(502).end('{"error":"instancia no disponible"}');
    } else {
      res.destroy();
    }
  });
  out.end(body);
}

http
  .createServer((req, res) => {
    if (req.url === '/__lb/stats') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(stats));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => forward(req, res, Buffer.concat(chunks), undefined));
  })
  .listen(Number(port), () => console.log(`lb en :${port} -> ${targets.join(', ')}`));
