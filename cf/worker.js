// 河北SSポータル Cloudflare 版のサーバー（Workers + D1）
// ・今のサーバーの処理（src/*.gs）を、そのまま動かす（cf/build.js が gas.js に埋め込む）
// ・スプレッドシートのかわりに D1 に保存する（シート1つ＝1行）
// ・LINE は使わない。リンクを知っている人が「わが家」を選んで使う。役員の家だけ合言葉がいる
import { createGas } from './gas.js';
import { PAGES } from './pages.js';

const KEEP_CACHE = /^(fam:|pc:|dl:)/; // 招待番号など、次の呼び出しまで覚えておくもの

// ---- D1 との出し入れ ----
async function schema(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS sheets (name TEXT PRIMARY KEY, ord INTEGER NOT NULL, data TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
  ]);
}
function reviver(D) { return (k, v) => (v && typeof v === 'object' && typeof v.$d === 'number' && Object.keys(v).length === 1 ? new D(v.$d) : v); }
function enc(o) { return JSON.stringify(o, function (k, v) { const x = this[k]; return x instanceof Date ? { $d: x.getTime() } : v; }); }

async function load(env, origin) {
  const [sh, me] = await env.DB.batch([
    env.DB.prepare('SELECT name, ord, data FROM sheets ORDER BY ord'),
    env.DB.prepare('SELECT k, v FROM meta'),
  ]);
  const meta = {}; (me.results || []).forEach((r) => { meta[r.k] = r.v; });
  const g = createGas({ now: new Date().toISOString() });
  const R = reviver(g.ctx.Date);
  const raw = {};
  // LINE は使わないので、グループのメンバー確認はいつも「メンバー」
  g.members.has = () => true;
  g.ctx.ScriptApp.getService = () => ({ getUrl: () => origin + '/' });
  if (!sh.results || !sh.results.length) {
    g.init();
    g.props.GROUP_ID = ''; g.props.LINE_CHANNEL_ACCESS_TOKEN = '';
    return { g, raw, meta, ver: 0, fresh: true };
  }
  Object.assign(g.props, JSON.parse(meta.props || '{}'));
  const ss = g.ctx.SpreadsheetApp.create('portal'); g.props.SPREADSHEET_ID = ss.getId(); ss.sheets = [];
  sh.results.forEach((r) => { raw[r.name] = r.data; const o = JSON.parse(r.data, R); const s = ss.insertSheet(r.name); s.data = o.data; s.maxRows = o.maxRows || 1000; });
  const cal = JSON.parse(meta.cal || '{"seq":0,"events":[]}', R);
  cal.events.forEach((e) => g.calendar.add(e)); g.calendar.seq = cal.seq;
  Object.assign(g.cache, JSON.parse(meta.cache || '{}'));
  return { g, raw, meta, ver: Number(meta.ver || 0), fresh: false };
}

/** 変わったシートだけ書く。ほかの人が先に書いていたら false（やり直す） */
async function save(env, w) {
  const g = w.g, ss = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID), st = [];
  ss.getSheets().forEach((s, i) => {
    const t = enc({ data: s.data, maxRows: s.maxRows });
    if (w.raw[s.name] !== t) st.push(env.DB.prepare('INSERT INTO sheets (name, ord, data) SELECT ?1, ?2, ?3 WHERE (SELECT COALESCE((SELECT v FROM meta WHERE k = \'ver\'), \'0\')) = ?4 ON CONFLICT(name) DO UPDATE SET data = excluded.data, ord = excluded.ord').bind(s.name, i, t, String(w.ver)));
  });
  const props = Object.assign({}, g.props); delete props.SPREADSHEET_ID;
  const cache = {}; Object.keys(g.cache).forEach((k) => { if (KEEP_CACHE.test(k)) cache[k] = g.cache[k]; });
  const m = { props: JSON.stringify(props), cal: enc({ seq: g.calendar.seq, events: g.calendar.events.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: !!e.allDay, location: e.location || '' })) }), cache: JSON.stringify(cache) };
  Object.keys(m).forEach((k) => { if (w.meta[k] !== m[k]) st.push(env.DB.prepare('INSERT INTO meta (k, v) SELECT ?1, ?2 WHERE (SELECT COALESCE((SELECT v FROM meta WHERE k = \'ver\'), \'0\')) = ?3 ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, m[k], String(w.ver))); });
  if (!st.length) return true;
  // 最後に版を1つ進める（ここまでの書き込みは、版が読んだときのままなら入る。D1 の batch は1つの取引）
  st.push(env.DB.prepare('INSERT INTO meta (k, v) SELECT \'ver\', ?1 WHERE (SELECT COALESCE((SELECT v FROM meta WHERE k = \'ver\'), \'0\')) = ?2 ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(String(w.ver + 1), String(w.ver)));
  const res = await env.DB.batch(st);
  return res[res.length - 1].meta.changes === 1;
}

/** 読む → 動かす → 書く。ほかの人と同時に書いたら、最新を読み直してやり直す */
async function run(env, origin, fn) {
  for (let i = 0; i < 4; i++) {
    const w = await load(env, origin);
    const out = fn(w.g);
    if (await save(env, w)) return out;
  }
  throw new Error('混み合っています。もう一度お試しください。');
}

// ---- 「わが家」をえらぶ（LINE ログインのかわり） ----
function families(g) {
  const fam = g.rows('家族'), kids = g.rows('子ども');
  const famId = (f) => f['家族ID'] || f.userId;
  const groups = {};
  fam.forEach((f) => { const id = famId(f); (groups[id] = groups[id] || { id, users: [], kids: [], officer: false }).users.push(f); if (f['役員'] === '○' || f['管理者']) groups[id].officer = true; });
  kids.forEach((k) => { const f = fam.find((x) => x.userId === k['保護者userId']); const id = f ? famId(f) : ''; if (groups[id] && k['名前']) groups[id].kids.push(k['名前']); });
  return Object.values(groups).map((x) => ({ id: x.id, name: x.users.map((u) => u['表示名']).filter(Boolean)[0] || '（名前なし）', kids: x.kids, officer: x.officer }))
    .sort((a, b) => (a.kids[0] || a.name).localeCompare(b.kids[0] || b.name, 'ja'));
}
function keyOf(g, userId) {
  const f = g.rows('家族').find((x) => x.userId === userId);
  return f && f['ポータルキー'] ? f['ポータルキー'] : null;
}
async function special(env, origin, action, p) {
  if (action === 'families') return run(env, origin, (g) => ({ list: families(g), first: !g.rows('家族').length }));
  if (action === 'pick') {
    return run(env, origin, (g) => {
      const list = families(g), x = list.find((f) => f.id === p.id);
      if (!x) throw new Error('見つかりません。もう一度えらんでください。');
      if (x.officer && String(p.pin || '') !== String(env.OFFICER_PIN || '')) throw new Error(env.OFFICER_PIN ? '役員の合言葉がちがいます。' : '役員の合言葉がまだ決まっていません。');
      const u = g.rows('家族').find((f) => (f['家族ID'] || f.userId) === x.id);
      // キーがなければ作る（今のサーバーの処理のまま）
      const k = keyOf(g, u.userId) || g.ctx.portalKeyFor_(u.userId, u['表示名'] || '', false);
      return { key: k };
    });
  }
  if (action === 'register') {
    const name = String(p.name || '').trim().slice(0, 30);
    if (!name) throw new Error('名前を入れてください。');
    return run(env, origin, (g) => {
      const first = !g.rows('家族').length;
      if (first && String(p.pin || '') !== String(env.OFFICER_PIN || '')) throw new Error('はじめの家族（役員）は、役員の合言葉を入れてください。');
      const userId = 'W' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const k = g.ctx.portalKeyFor_(userId, name, false);
      if (first) { // はじめの家族は、役員・管理者
        const ss = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID), sh = ss.getSheetByName('家族'), h = sh.data[0];
        const row = sh.data.find((r) => r[0] === userId);
        row[h.indexOf('役員')] = '○'; row[h.indexOf('管理者')] = '○';
      }
      return { key: k };
    });
  }
  return undefined;
}

// ---- 入り口 ----
const HTML = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' };
const JSONH = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), origin = url.origin;
    await schema(env.DB);
    if (req.method === 'GET') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
      const page = url.pathname.replace(/\/+$/, '') === '/staff' ? PAGES.staff : url.pathname === '/' ? PAGES.lite : null;
      if (!page) return url.pathname === '/staff' ? Response.redirect(origin + '/staff/', 301) : new Response('見つかりません', { status: 404 });
      return new Response(page.split('__ORIGIN__').join(origin), { headers: HTML });
    }
    if (req.method === 'POST' && url.pathname === '/api') {
      const text = await req.text();
      let body = {};
      try { body = JSON.parse(text || '{}'); } catch (e) { return new Response('{"error":"bad request"}', { status: 400, headers: JSONH }); }
      try {
        const sp = await special(env, origin, body.action, body.payload || {});
        if (sp !== undefined) return new Response(JSON.stringify({ ok: sp }), { headers: JSONH });
        const out = await run(env, origin, (g) => g.ctx.doPost({ parameter: {}, postData: { contents: text } }).text);
        return new Response(out.replace(/もう一度「LINEでログイン」を押してください。?/g, '「わが家」をえらびなおしてください。'), { headers: JSONH });
      } catch (err) {
        return new Response(JSON.stringify({ error: String((err && err.message) || err) }), { headers: JSONH });
      }
    }
    return new Response('見つかりません', { status: 404 });
  },
};
