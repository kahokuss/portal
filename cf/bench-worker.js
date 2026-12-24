// 計算時間の試し：お試しデータで、本番と同じサーバー処理（bootstrap）を1回動かす
import { createGas } from './gas.js';
export default {
  async fetch(req, env) {
    const row = await env.DB.prepare('SELECT data FROM state WHERE id = 1').first();
    const g = createGas({ now: new Date().toISOString() });
    const D = g.ctx.Date;
    const o = JSON.parse(row.data, (k, v) => (v && typeof v === 'object' && typeof v.$d === 'number' && Object.keys(v).length === 1 ? new D(v.$d) : v));
    Object.assign(g.props, o.props);
    const ss = g.ctx.SpreadsheetApp.create('x'); g.props.SPREADSHEET_ID = ss.getId(); ss.sheets = [];
    o.sheets.forEach((x) => { const sh = ss.insertSheet(x.name); sh.data = x.data; sh.maxRows = x.maxRows || 1000; });
    o.cal.events.forEach((e) => g.calendar.add(e));
    Object.assign(g.profiles, o.profiles); o.members.forEach((m) => g.members.add(m));
    const fam = ss.getSheetByName('家族').data, head = fam[0], ki = head.indexOf('ポータルキー');
    const u1 = fam.find((r) => r[0] === 'U1');
    const n = Number(new URL(req.url).searchParams.get('n') || 1);
    let last;
    for (let i = 0; i < n; i++) last = g.ctx.api(u1[ki], 'bootstrap', {});
    return new Response(JSON.stringify({ ok: true, events: last.events.length, kids: last.kids.length, keyCol: head[ki] }), { headers: { 'Content-Type': 'application/json' } });
  },
};
