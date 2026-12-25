// 鳥取陸協「競技会情報・結果」のページから、大会と資料（PDF）の一覧を取り出す
// ・今年度は /competition/、前の年度は /competition-2025/ のように移る（4月ごろ R8 → R9 に切り替わる）
// ・年は、月の見出しの目印（id="2026-apr"）→ ページの「2027（R9）」→ 今日の年度、の順で決める（4〜12月はその年、1〜3月は次の年）
export const JAAF_URL = 'https://jaaf-tottori.com/competition/';
export const jaafArchiveUrl = (fy) => 'https://jaaf-tottori.com/competition-' + fy + '/';
const strip = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

/** 今日（日本時間）の年度：4月〜翌3月 */
export function fiscalYear(d) {
  const t = new Date((d || Date.now()) + 9 * 3600000);
  return t.getUTCMonth() + 1 >= 4 ? t.getUTCFullYear() : t.getUTCFullYear() - 1;
}
/** ページに書かれた年度（「2027（R9）」「R9年度」「令和9年度」）。いちばん新しいもの */
export function pageFiscalYear(html) {
  const ys = [];
  let m; const re = /(20\d\d)\s*[（(]\s*R\s*(\d{1,2})\s*[）)]|(?:R|令和)\s*(\d{1,2})\s*年度/g;
  while ((m = re.exec(html))) ys.push(m[1] ? Number(m[1]) : 2018 + Number(m[3]));
  return ys.length ? Math.max.apply(null, ys) : 0;
}

export function parseJaaf(html, opt) {
  opt = opt || {};
  // 年度：月の見出しの目印（いちばん確か）→ ページの「2027（R9）」→ 今日の年度
  // （R8 のページに R9 の予定表PDFが先に載ることがあるので、目印を先に見る）
  const cnt = {}; let am; const ar = /id="(\d{4})-([a-z]{3})"/g;
  while ((am = ar.exec(html))) { const f = ['jan', 'feb', 'mar'].indexOf(am[2]) >= 0 ? Number(am[1]) - 1 : Number(am[1]); cnt[f] = (cnt[f] || 0) + 1; }
  const fyA = Number(Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || 0);
  const fy = fyA || pageFiscalYear(html) || opt.fy || fiscalYear(opt.now);
  const yearOf = (mo) => (mo >= 4 ? fy : fy + 1);
  const out = [];
  const re = /id="(\d{4})-([a-z]{3})"|<strong>(?:<strong>)*(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})(?![\d\/])(?:<strong>)*(?:[（(][^）)]*[）)])?[^<]{0,12}<\/strong>/g;
  const marks = []; let m, anchor = null;
  while ((m = re.exec(html))) {
    if (m[1]) { anchor = { y: Number(m[1]), mon: m[2] }; continue; }
    const mo = Number(m[4]);
    // 目印の年は、その月の見出しのときだけ使う（目印がない・ずれているときは年度から）
    const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const y = m[3] ? Number(m[3]) : anchor && MON[mo - 1] === anchor.mon ? anchor.y : yearOf(mo);
    marks.push({ i: m.index, y, mo, d: Number(m[5]) });
  }
  const docsIn = (block) => {
    const docs = [];
    const lr = /(?:【([^】]{1,8})】)?<a [^>]*href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>(?:（([^）]{1,12})）)?/g; let a;
    while ((a = lr.exec(block))) docs.push({ url: a[2], label: (a[1] ? '【' + a[1] + '】' : '') + strip(a[3]), note: a[4] || '' });
    return docs;
  };
  // 一覧の上にある、年間の資料（大会予定一覧・要項一括・エントリー方法など）
  const head = docsIn(html.slice(0, marks.length ? marks[0].i : html.length));
  if (head.length) out.push({ date: '', title: fy + '（R' + (fy - 2018) + '）年間の資料', docs: head, year: true });
  marks.forEach((k, n) => {
    const block = html.slice(k.i, n + 1 < marks.length ? marks[n + 1].i : html.length);
    const t = block.match(/font-size:20px"><strong>([\s\S]*?)<\/strong>/);
    if (!t) return;
    out.push({ date: k.y + '-' + pad(k.mo) + '-' + pad(k.d), title: strip(t[1]), docs: docsIn(block) });
  });
  return out;
}

/** いくつかのページの一覧を1つに（同じ日・同じ大会は資料をまとめる） */
export function mergeJaaf(lists) {
  const map = new Map();
  lists.flat().forEach((r) => {
    const k = r.date + '|' + r.title, x = map.get(k);
    if (!x) return map.set(k, { date: r.date, title: r.title, docs: r.docs.slice(), year: r.year });
    const seen = new Set(x.docs.map((d) => d.url)); r.docs.forEach((d) => { if (!seen.has(d.url)) x.docs.push(d); });
  });
  return [...map.values()];
}

/** 前回との差：新しい大会・新しい資料 */
export function diffJaaf(prev, now) {
  const seen = new Set(); (prev || []).forEach((r) => r.docs.forEach((d) => seen.add(d.url)));
  const known = new Set((prev || []).map((r) => r.date + '|' + r.title));
  const news = [];
  now.forEach((r) => {
    const nd = r.docs.filter((d) => !seen.has(d.url));
    if (!known.has(r.date + '|' + r.title)) news.push({ kind: r.year ? 'docs' : 'race', race: r, docs: nd });
    else if (nd.length) news.push({ kind: 'docs', race: r, docs: nd });
  });
  return news.filter((n) => n.kind === 'race' || n.docs.length);
}
