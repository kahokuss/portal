// 鳥取陸協HPの自動チェック（毎朝）と、役員グループLINEへのお知らせ
import { JAAF_URL, parseJaaf, diffJaaf } from './jaaf.mjs';

async function getMeta(env, k, def) { const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?1').bind(k).first(); return r ? JSON.parse(r.v) : def; }
async function setMeta(env, k, v) { await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(v)).run(); }
const jst = (d) => new Date((d || Date.now()) + 9 * 3600000).toISOString();
const md = (s) => s ? Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) : '';

// ---- LINE ----
export async function lineConf(env) { return getMeta(env, 'line', {}); }
export async function linePush(env, text) {
  const c = await lineConf(env);
  if (!c.token || !c.group) return { ok: false, why: !c.token ? 'LINEの設定がまだです' : '役員グループがまだ登録されていません' };
  const r = await fetch('https://api.line.me/v2/bot/message/push', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.token }, body: JSON.stringify({ to: c.group, messages: [{ type: 'text', text: text.slice(0, 4900) }] }) });
  return r.ok ? { ok: true } : { ok: false, why: 'LINEに送れませんでした（' + r.status + '）' };
}
async function lineReply(c, token, text) {
  await fetch('https://api.line.me/v2/bot/message/reply', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.token }, body: JSON.stringify({ replyToken: token, messages: [{ type: 'text', text }] }) });
}
/** LINE からの呼び出し（Webhook）。役員グループで「登録」と送ると、そのグループに知らせるようになる */
export async function lineWebhook(req, env) {
  const c = await lineConf(env), body = await req.text();
  if (!c.secret) return new Response('not set', { status: 200 });
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(c.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))));
  if (sig !== req.headers.get('x-line-signature')) return new Response('bad signature', { status: 401 });
  const ev = (JSON.parse(body).events || []);
  for (const e of ev) {
    const g = e.source && e.source.type === 'group' ? e.source.groupId : '';
    if (e.type === 'join' && g) await lineReply(c, e.replyToken, 'このグループに、鳥取陸協HPの新着をお知らせできます。\n役員の方が「登録」と送ってください。');
    if (e.type === 'message' && e.message.type === 'text') {
      const m = /^登録$/.test(e.message.text.trim());
      if (m && g) {
        { c.group = g; c.groupAt = jst().slice(0, 16).replace('T', ' '); await setMeta(env, 'line', c); await lineReply(c, e.replyToken, '✓ 登録しました。毎朝、鳥取陸協HPに新しい大会・資料が出たら、このグループにお知らせします。'); }
      }
      if (/^解除$/.test(e.message.text.trim()) && g && g === c.group) { c.group = ''; await setMeta(env, 'line', c); await lineReply(c, e.replyToken, 'お知らせを止めました。'); }
    }
  }
  return new Response('ok');
}

// ---- 陸協HPのチェック ----
function message(news, origin) {
  const lines = ['🔔 鳥取陸協HPの新着（' + md(jst().slice(0, 10)) + '）'];
  news.slice(0, 12).forEach((n) => {
    lines.push('', (n.kind === 'race' ? '🆕 ' : '📄 ') + md(n.race.date) + ' ' + n.race.title);
    n.docs.slice(0, 4).forEach((d) => lines.push('・' + d.label + (d.note ? '（' + d.note + '）' : '') + '\n' + encodeURI(decodeURI(d.url))));
    if (n.docs.length > 4) lines.push('・ほか ' + (n.docs.length - 4) + '件');
  });
  if (news.length > 12) lines.push('', 'ほか ' + (news.length - 12) + '件');
  lines.push('', '一覧：' + JAAF_URL, '役員ページ：' + origin + '/staff/');
  return lines.join('\n');
}
export async function checkJaaf(env, origin, opt) {
  opt = opt || {};
  const st = await getMeta(env, 'jaafState', { at: 0 });
  if (opt.manual && Date.now() - st.at < 10 * 60000) return { skipped: true };
  const r = await fetch(JAAF_URL, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; club-portal; once a day)' } });
  if (!r.ok) { st.at = Date.now(); st.err = 'HTTP ' + r.status; await setMeta(env, 'jaafState', st); return { error: st.err }; }
  const now = parseJaaf(await r.text());
  if (!now.length) { st.at = Date.now(); st.err = '一覧を読めませんでした（ページの作りが変わったかもしれません）'; await setMeta(env, 'jaafState', st); return { error: st.err }; }
  const prev = await getMeta(env, 'jaaf', null);
  const today = jst().slice(0, 10), cut = new Date(Date.now() - 30 * 86400000 + 9 * 3600000).toISOString().slice(0, 10);
  // はじめての時は、今ある分を「既読」にする（全部が新着にならないよう）
  const news = prev ? diffJaaf(prev, now).filter((n) => !n.race.date || n.race.date >= cut) : [];
  await setMeta(env, 'jaaf', now);
  const log = await getMeta(env, 'jaafNews', []);
  const found = jst().slice(0, 16).replace('T', ' ');
  news.forEach((n) => log.unshift({ at: found, kind: n.kind, date: n.race.date, title: n.race.title, docs: n.docs }));
  await setMeta(env, 'jaafNews', log.slice(0, 60));
  let sent = null;
  if (news.length) sent = await linePush(env, message(news, origin));
  Object.assign(st, { at: Date.now(), err: '', last: found, count: news.length, sent: sent ? (sent.ok ? '送りました' : sent.why) : '' });
  await setMeta(env, 'jaafState', st);
  return { news: news.length, sent, today };
}
export async function jaafInfo(env) {
  const [news, st, c, list] = await Promise.all([getMeta(env, 'jaafNews', []), getMeta(env, 'jaafState', {}), lineConf(env), getMeta(env, 'jaaf', [])]);
  return { news, last: st.last || '', err: st.err || '', sent: st.sent || '', races: list.length, line: { token: !!c.token, secret: !!c.secret, group: !!c.group, groupAt: c.groupAt || '' } };
}
export async function lineSet(env, p) {
  const c = await lineConf(env);
  if (p.token) c.token = String(p.token).trim();
  if (p.secret) c.secret = String(p.secret).trim();
  await setMeta(env, 'line', c);
  return true;
}
