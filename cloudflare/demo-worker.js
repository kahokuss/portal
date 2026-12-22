// お試しポータルの「みんなで共有するダミーデータ」置き場（Cloudflare Workers + D1）
// 計算はブラウザの中でする。ここは、データ（JSON 1つ）を出し入れするだけ。
// GET  /state?since=版        → {version, state}（同じ版なら 204）
// POST /state?base=版  本文=JSON → 版が合えば保存して {ok, version}、ちがえば 409 と最新 {version, state}
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' };
const MAX = 1800000;

function out(body, status) {
  return new Response(body, { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS) });
}
async function latest(db) {
  return db.prepare('SELECT version, data FROM state WHERE id = 1').first();
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    if (url.pathname !== '/state') return out('{"ok":true,"name":"kahoku-demo"}');
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)').run();
    if (req.method === 'GET') {
      const row = await latest(env.DB);
      if (!row) return out('{"version":0,"state":null}');
      if (url.searchParams.get('since') === String(row.version)) return new Response(null, { status: 204, headers: CORS });
      return out('{"version":' + row.version + ',"state":' + row.data + '}');
    }
    if (req.method === 'POST') {
      const base = Number(url.searchParams.get('base') || 0);
      const body = await req.text();
      if (!body || body.length > MAX || body.charAt(0) !== '{') return out('{"ok":false,"error":"bad body"}', 400);
      const r = await env.DB.prepare('INSERT INTO state (id, version, data, at) VALUES (1, ?1 + 1, ?2, ?3) ' +
        'ON CONFLICT(id) DO UPDATE SET version = state.version + 1, data = excluded.data, at = excluded.at WHERE state.version = ?1')
        .bind(base, body, Date.now()).run();
      if (r.meta && r.meta.changes === 1) return out('{"ok":true,"version":' + (base + 1) + '}');
      const row = await latest(env.DB);
      return out('{"ok":false,"version":' + row.version + ',"state":' + row.data + '}', 409);
    }
    return out('{"ok":false}', 405);
  },
};
