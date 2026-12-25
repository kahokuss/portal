// 河北SSポータル Cloudflare 版のサーバー（Workers + D1）
// ・今のサーバーの処理（src/*.gs）を、そのまま動かす（cf/build.js が gas.js に埋め込む）
// ・スプレッドシートのかわりに D1 に保存する（シート1つ＝1行）
// ・LINE は使わない。リンクを知っている人が「わが家」を選んで使う。役員の家も選ぶだけ（合言葉なし）がいる
import { createGas } from './gas.js';
import { PAGES } from './pages.js';
import { checkJaaf, jaafInfo, lineSet, linePush, lineWebhook } from './notify.mjs';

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
const STAFF_ID = 'STAFF'; // 役員ページのリンクで開く、共通の役員（人が変わっても設定いらず）
/** えらぶ一覧：名簿の子ども。保護者がまだの子は「kid:名前」、もういる子はその家族 */
function families(g) {
  const fam = g.rows('家族').filter((f) => f.userId !== STAFF_ID && f.userId !== 'SYS'), kids = g.rows('子ども');
  const famId = (f) => f['家族ID'] || f.userId;
  const groups = {};
  kids.filter((k) => k['名前'] && (k['名簿'] === '○' || k['保護者userId'])).forEach((k) => {
    const ps = String(k['保護者userId'] || '').split(/[,、\s]+/).filter(Boolean);
    const f = fam.find((x) => ps.indexOf(x.userId) >= 0);
    const id = f ? famId(f) : 'kid:' + k['名前'];
    (groups[id] = groups[id] || { id, kids: [], grade: Number(k['学年']) || 0 }).kids.push(k['名前']);
  });
  return Object.values(groups).sort((a, b) => a.kids[0].localeCompare(b.kids[0], 'ja'));
}
/** 保護者が「わが家」をえらんだ（使いはじめた）日時。家族の「グループ確認」に入れる（LINE 版ではグループの確認日時） */
function usedNow(g, userId) {
  const sh = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('家族'), h = sh.data[0], c = h.indexOf('グループ確認');
  const r = sh.data.find((x, i) => i && x[h.indexOf('userId')] === userId);
  if (r && c >= 0 && !r[c]) r[c] = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}
function keyOf(g, userId) {
  const f = g.rows('家族').find((x) => x.userId === userId);
  return f && f['ポータルキー'] ? f['ポータルキー'] : null;
}
async function officerOnly(env, origin, key) {
  const ok = await run(env, origin, (g) => g.rows('家族').some((f) => key && f['ポータルキー'] === key && (f['役員'] === '○' || f['管理者'])));
  if (!ok) throw new Error('役員だけが使えます。');
}
async function special(env, origin, action, p, key) {
  if (action === 'jaafInfo') return jaafInfo(env);
  if (action === 'jaafCheck') { await checkJaaf(env, origin, { manual: true }); return jaafInfo(env); }
  if (action === 'lineSet' || action === 'lineTest') await officerOnly(env, origin, key);
  if (action === 'lineSet') { await lineSet(env, p); return jaafInfo(env); }
  if (action === 'lineTest') {
    const r = await linePush(env, '✓ ポータルからのテストです。陸協HPの新着は、このグループに届きます。');
    if (!r.ok) throw new Error(r.why);
    return true;
  }
  // 役員の合言葉で、まとめて入れる（名簿・予定・当番表の取り込みなど）。一時的な役員として動かし、終わったら消す
  if (action === 'system') {
    if (!env.OFFICER_PIN || String(p.pin || '') !== String(env.OFFICER_PIN)) throw new Error('役員の合言葉がちがいます。');
    return run(env, origin, (g) => {
      const ss = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID);
      const key = g.ctx.portalKeyFor_('SYS', '（取り込み）', false), sh = ss.getSheetByName('家族'), h = sh.data[0];
      sh.data.find((r) => r[0] === 'SYS')[h.indexOf('役員')] = '○';
      const out = (p.calls || []).slice(0, 20).map((c) => { const t = g.ctx.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: c.action, key, payload: c.payload || {} }) } }).text; const o = JSON.parse(t); return o.error ? { error: o.error } : { message: (o.ok && o.ok.message) || 'ok' }; });
      const sh2 = ss.getSheetByName('家族'); sh2.data = sh2.data.filter((r, i) => !i || r[0] !== 'SYS');
      return out;
    });
  }
  if (action === 'families') return run(env, origin, (g) => ({ list: families(g) }));
  if (action === 'pick') {
    return run(env, origin, (g) => {
      const x = families(g).find((f) => f.id === p.id);
      if (!x) throw new Error('見つかりません。もう一度えらんでください。');
      if (!/^kid:/.test(x.id)) {
        const u = g.rows('家族').find((f) => (f['家族ID'] || f.userId) === x.id);
        const k = keyOf(g, u.userId) || g.ctx.portalKeyFor_(u.userId, u['表示名'] || '', false);
        usedNow(g, u.userId);
        return { key: k };
      }
      // はじめて：この子の家族をつくって、子どもに結びつける（名前を打たなくていい）
      const kid = x.id.slice(4), userId = 'W' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const k = g.ctx.portalKeyFor_(userId, kid.split(' ')[0], false);
      const sh = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('子ども'), h = sh.data[0];
      const row = sh.data.find((r, i) => i && r[h.indexOf('名前')] === kid);
      const c = h.indexOf('保護者userId'); row[c] = [row[c], userId].filter(Boolean).join(',');
      usedNow(g, userId);
      return { key: k };
    });
  }
  // 役員：OB（卒業した子）の記録を入れる。名前はイニシャル（例：Y.R.（2025年度卒））。区分は「OB」で、いまの部員の記録とは分ける
  if (action === 'addObRecords') {
    await officerOnly(env, origin, key);
    return run(env, origin, (g) => {
      const sh = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('結果'), h = sh.data[0], col = (n) => h.indexOf(n);
      const sig = (c, r, v, d) => [c, r, v, d].join('|');
      const have = new Set(sh.data.slice(1).map((r) => sig(r[col('子ども')], r[col('種目')], r[col('記録')], String(r[col('大会・練習')]).slice(0, 10))));
      let n = 0;
      (p.rows || []).slice(0, 1000).forEach((x) => {
        const child = String(x.child || '').slice(0, 30), race = String(x.race || '').slice(0, 30), rec = String(x.record || '').slice(0, 20), date = /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : '';
        if (!/^OB /.test(child) || !race || !rec || !date || have.has(sig(child, race, rec, date))) return;
        have.add(sig(child, race, rec, date));
        const r = h.map(() => '');
        Object.entries({ '日時': new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' '), '大会・練習': date + ' ' + String(x.meet || '').slice(0, 60), '子ども': child, '種目': race, '記録': rec, 'メモ': String(x.memo || '').slice(0, 100), id: crypto.randomUUID().slice(0, 10), '区分': 'OB', '表示名': '役員', userId: 'STAFF' }).forEach(([k, v]) => { if (col(k) >= 0) r[col(k)] = v; });
        sh.data.push(r); n++;
      });
      return n + '件のOBの記録を入れました';
    });
  }
  // 役員：子どもの名前を直す（当番・エントリーなどもいっしょに）＋ きょうだいを1つの家族にする
  if (action === 'kidsFix') {
    await officerOnly(env, origin, key);
    return run(env, origin, (g) => {
      const C = g.ctx, out = [];
      (p.renames || []).forEach(([from, to]) => {
        const row = C.readRows_(C.SHEETS.CHILDREN).find((r) => r['名前'] === from);
        if (!row) return out.push('見つからない：' + from);
        C.renameKid_(row, to); out.push(from + ' → ' + to);
      });
      // 保護者が使っている印（used: [[家族ID, true/false]]）。役員がまとめただけの家族を「保護者まだ」に戻すときなど
      (p.used || []).forEach(([fid, on]) => {
        const fs = C.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('家族'), fh = fs.data[0], c = fh.indexOf('グループ確認');
        fs.data.forEach((r, i) => { if (i && (r[fh.indexOf('家族ID')] || r[fh.indexOf('userId')]) === fid) r[c] = on ? (r[c] || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ')) : ''; });
        out.push((on ? '使っている：' : '保護者まだ：') + fid);
      });
      const sh = C.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('子ども'), h = sh.data[0];
      const col = (n) => h.indexOf(n), rowOf = (n) => sh.data.find((r, i) => i && r[col('名前')] === n);
      (p.siblings || []).forEach((names) => {
        names.forEach((n) => { if (!rowOf(n)) { const r = h.map(() => ''); r[col('名前')] = n; r[col('名簿')] = '○'; sh.data.push(r); } });
        const linked = names.map((n) => String(rowOf(n)[col('保護者userId')] || '')).find(Boolean);
        const uid = linked ? linked.split(',')[0] : 'W' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        if (!linked) C.portalKeyFor_(uid, names[0].split(' ')[0], false);
        names.forEach((n) => { const r = rowOf(n), c = col('保護者userId'); if (String(r[c] || '').split(',').indexOf(uid) < 0) r[c] = [r[c], uid].filter(Boolean).join(','); });
        out.push('きょうだい：' + names.join('・'));
      });
      return out;
    });
  }
  if (action === 'staffKey') {
    return run(env, origin, (g) => {
      const k = keyOf(g, STAFF_ID) || g.ctx.portalKeyFor_(STAFF_ID, '役員', false);
      const sh = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID).getSheetByName('家族'), h = sh.data[0], row = sh.data.find((r) => r[0] === STAFF_ID);
      row[h.indexOf('役員')] = '○'; row[h.indexOf('管理者')] = '○';
      return { key: k };
    });
  }
  if (action === 'register') {
    const name = String(p.name || '').trim().slice(0, 30);
    if (!name) throw new Error('名前を入れてください。');
    return run(env, origin, (g) => {
      const first = !g.rows('家族').length;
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
  async scheduled(ev, env, ctx) { await schema(env.DB); ctx.waitUntil(checkJaaf(env, env.ORIGIN || 'https://kahoku-portal.kahokuss-rikujyo.workers.dev')); },
  async fetch(req, env) {
    const url = new URL(req.url), origin = url.origin;
    await schema(env.DB);
    if (req.method === 'GET') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
      const page = url.pathname.replace(/\/+$/, '') === '/staff' ? PAGES.staff : url.pathname === '/' ? PAGES.lite : null;
      if (!page) return url.pathname === '/staff' ? Response.redirect(origin + '/staff/', 301) : new Response('見つかりません', { status: 404 });
      return new Response(page.split('__ORIGIN__').join(origin), { headers: HTML });
    }
    if (req.method === 'POST' && url.pathname === '/line') return lineWebhook(req, env);
    if (req.method === 'POST' && url.pathname === '/api') {
      const text = await req.text();
      let body = {};
      try { body = JSON.parse(text || '{}'); } catch (e) { return new Response('{"error":"bad request"}', { status: 400, headers: JSONH }); }
      try {
        const sp = await special(env, origin, body.action, body.payload || {}, body.key || '');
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
