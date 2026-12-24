// Cloudflare 版を手元で動かす（D1 のかわりに Node の SQLite）。
//   node cf/build.js && node cf/local.mjs [port]  → http://localhost:8788/
// テストからは startLocal() を使う
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

function d1(file) {
  const db = new DatabaseSync(file || ':memory:');
  const wrap = (sql, args) => ({
    bind: (...a) => wrap(sql, a),
    _run() {
      const st = db.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql)) return { results: st.all(...(args || [])), meta: { changes: 0 } };
      const r = st.run(...(args || []));
      return { results: [], meta: { changes: Number(r.changes) } };
    },
    async first() { const r = this._run().results; return r[0] || null; },
    async all() { return this._run(); },
    async run() { return this._run(); },
  });
  return {
    prepare: (sql) => wrap(sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map((s) => s._run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

export async function startLocal(port, env) {
  const worker = (await import('./dist/worker.js')).default;
  const E = Object.assign({ DB: d1(), OFFICER_PIN: '1234' }, env || {});
  const srv = http.createServer(async (req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const r = await worker.fetch(new Request('http://localhost:' + port + req.url, { method: req.method, body: req.method === 'GET' ? undefined : body, headers: req.headers }), E);
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
    });
  });
  await new Promise((ok) => srv.listen(port, ok));
  srv.env = E;
  return srv;
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const port = Number(process.argv[2] || 8788);
  await startLocal(port);
  console.log('http://localhost:' + port + '/');
}
