// 鳥取陸協「競技会情報・結果」のページから、大会と資料（PDF）の一覧を取り出す
export const JAAF_URL = 'https://jaaf-tottori.com/competition/';
const strip = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function parseJaaf(html) {
  const out = [];
  // 月の見出し（id="2026-apr"）で年をとる
  const re = /id="(\d{4})-[a-z]{3}"|<strong>(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})(?:[（(][^）)]*[）)])?[^<]{0,12}<\/strong>/g;
  const marks = []; let m, year = 0;
  while ((m = re.exec(html))) {
    if (m[1]) { year = Number(m[1]); continue; }
    marks.push({ i: m.index, y: m[2] ? Number(m[2]) : year, mo: Number(m[3]), d: Number(m[4]) });
  }
  marks.forEach((k, n) => {
    const block = html.slice(k.i, n + 1 < marks.length ? marks[n + 1].i : html.length);
    const t = block.match(/font-size:20px"><strong>([\s\S]*?)<\/strong>/);
    if (!t) return;
    const date = k.y ? k.y + '-' + String(k.mo).padStart(2, '0') + '-' + String(k.d).padStart(2, '0') : '';
    const docs = [];
    const lr = /(?:【([^】]{1,8})】)?<a [^>]*href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>(?:（([^）]{1,12})）)?/g; let a;
    while ((a = lr.exec(block))) docs.push({ url: a[2], label: (a[1] ? '【' + a[1] + '】' : '') + strip(a[3]), note: a[4] || '' });
    out.push({ date, title: strip(t[1]), docs });
  });
  return out;
}

/** 前回との差：新しい大会・新しい資料 */
export function diffJaaf(prev, now) {
  const seen = new Set(); (prev || []).forEach((r) => r.docs.forEach((d) => seen.add(d.url)));
  const known = new Set((prev || []).map((r) => r.date + '|' + r.title));
  const news = [];
  now.forEach((r) => {
    const nd = r.docs.filter((d) => !seen.has(d.url));
    if (!known.has(r.date + '|' + r.title)) news.push({ kind: 'race', race: r, docs: nd });
    else if (nd.length) news.push({ kind: 'docs', race: r, docs: nd });
  });
  return news;
}
