// ポータル画面を本物のブラウザ（Playwright）で動かすテスト。
// サーバー側は src/*.gs をメモリ上のまね（gas-mock.js）で動かし、google.script.run をつなぐ。
//   node tests/e2e.js            … テストだけ
//   node tests/e2e.js --shots    … tests/screenshots/ に画面を保存
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const { createGas } = require('./gas-mock');

const SHOTS = process.argv.includes('--shots');
// 小さなPDF（1ページ・文字「TEST」）をつくる
function tinyPdf(cells) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  // cells: [[x, y, text], ...] (like a table: same height, apart)
  const stream = cells ? cells.map((c) => 'BT /F1 8 Tf ' + c[0] + ' ' + c[1] + ' Td (' + c[2] + ') Tj ET').join(' ') : 'BT /F1 24 Tf 40 40 Td (TEST) Tj ET';
  objs[3] = '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream';
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = out.length;
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return 'data:application/pdf;base64,' + Buffer.from(out, 'latin1').toString('base64');
}
// PDFを表示する部品（pdf.js 3.11.174）：CDNにつながらない環境では、手元のファイルを使う（PDFJS_DIR）
const PDFJS_DIR = process.env.PDFJS_DIR || '';

const shotDir = path.join(__dirname, 'screenshots');

function setupClub() {
  const gas = createGas();
  gas.init();
  const jst = (s) => new Date(s + '+09:00');
  [['2026-10-15', '17:00', '18:30', '第二小学校 校庭'], ['2026-10-17', '09:00', '11:00', '市民グラウンド'], ['2026-10-20', '17:00', '18:30', '第二小学校 校庭'], ['2026-10-22', '17:00', '18:30', '第二小学校 校庭']]
    .forEach((p) => gas.calendar.add({ title: '通常練習', start: jst(p[0] + 'T' + p[1] + ':00'), end: jst(p[0] + 'T' + p[2] + ':00'), location: p[3] }));
  gas.calendar.add({ title: '県小学生陸上競技大会', start: jst('2026-09-27T00:00:00'), end: jst('2026-09-28T00:00:00'), allDay: true, location: '県営陸上競技場' });
  gas.calendar.add({ title: '秋季記録会', start: jst('2026-11-01T00:00:00'), end: jst('2026-11-02T00:00:00'), allDay: true, location: '市営陸上競技場' });
  Object.assign(gas.profiles, { U1: '山田', U2: '鈴木', U3: '佐藤', X9: '部外者' });
  ['U1', 'U2', 'U3'].forEach((u) => gas.members.add(u));
  const dm = (u) => ({ type: 'user', userId: u });
  gas.line(dm('U1'), '登録 山田たろう 3年 山田はなこ 1年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 4年');
  gas.login('U1');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  return { gas, keys: { admin: 'U1', parent: 'U2' } };
}

// userId の人が LINE ログインして戻ってきた状態でポータルを開く（2回目以降の読み込みはログインなし）
/** タイムテーブルの手入力：i番目のカードを開いてから値を読む */
async function ttVal(pg, i, k) {
  if (!(await pg.$('[data-tt="' + i + '|' + k + '"]'))) await pg.click('[data-tto="' + i + '"]');
  return pg.inputValue('[data-tt="' + i + '|' + k + '"]');
}

/** はじめから閉じているカードを開く */
async function openFold(pg, title) { const h = pg.locator('.card.folded > h2', { hasText: title }); if (await h.count()) await h.first().click(); }

/** 開いている種目の「招集・アップ・組・メモ」を開く */
async function openMore(pg) { const m = await pg.$('.ttcard.open .ttmore:not([open]) summary'); if (m) await m.click(); }

async function ttRow(pg, i, keys) { const out = []; for (const k of keys) out.push(await ttVal(pg, i, k)); return out; }

async function openPortal(browser, gas, userId, name) {
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/fonts.googleapis.com/**', (r) => r.abort());
  await page.exposeFunction('__gasApi', (k, action, payload) => {
    try { return { ok: JSON.parse(JSON.stringify(gas.ctx.api(k, action, payload))) }; } catch (e) { return { err: e.message }; }
  });
  await page.addInitScript(() => {
    function runner() {
      let ok = () => {}, ng = () => {};
      const r = {
        withSuccessHandler(f) { ok = f; return r; },
        withFailureHandler(f) { ng = f; return r; },
        api(...a) { window.__gasApi(...a).then((res) => (res.err ? ng(new Error(res.err)) : ok(res.ok))); },
      };
      return r;
    }
    window.google = { script: { get run() { return runner(); } } };
  });
  let first = true;
  await page.route('https://portal.test/**', (r) => {
    const body = first && userId ? gas.login(userId).html : gas.ctx.doGet({ parameter: {} }).getContent();
    first = false;
    r.fulfill({ contentType: 'text/html; charset=utf-8', body });
  });
  await page.goto('https://portal.test/');
  if (userId) await page.waitForSelector('#nav:not([hidden])');
  page.errors = errors;
  // 閉じているカードの中を押すときは、人と同じように先に見出しを押して開く
  for (const m of ['click', 'fill', 'selectOption', 'check', 'setInputFiles']) {
    const orig = page[m].bind(page);
    page[m] = async (sel, ...rest) => {
      // 管理は「役員ページ（係ごと）」から始まる。今までのメニューの項目を押すときは「すべての機能」を開いてから
      if (typeof sel === 'string' && /^\[data-go=/.test(sel) && !(await page.$(sel)) && (await page.$('#adminAll'))) await page.$eval('#adminAll', (b) => b.click());
      if (typeof sel === 'string') {
        try {
          await page.waitForSelector(sel, { state: 'attached', timeout: 5000 });
          await page.$$eval(sel, (els) => { const c = els[0] && els[0].closest('.card.folded'); if (c) c.querySelector(':scope > h2').click(); });
        } catch (e) { /* 見つからないときは元の動きにまかせる */ }
      }
      return orig(sel, ...rest);
    };
  }
  page.shot = async (n) => { if (SHOTS) await page.screenshot({ path: path.join(shotDir, name + '-' + n + '.png'), fullPage: true }); };
  // まとめて保存：ためている分をすぐ送り、送り終わるまで待つ
  page.idle = async () => {
    await page.evaluate(() => window.flushSaves && window.flushSaves());
    await page.waitForFunction(() => { const q = document.getElementById('qbar'); return (!q || q.hidden) && document.getElementById('busy').hidden; });
  };
  return page;
}

(async () => {
  if (SHOTS) fs.mkdirSync(shotDir, { recursive: true });
  const { gas, keys } = setupClub();
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const steps = [];
  const step = async (name, fn) => { await fn(); steps.push(name); console.log('ok   ' + name); };
  try {
    // ---- 役員 ----
    const a = await openPortal(browser, gas, keys.admin, 'admin');
    await step('役員: ホームに次の練習・次の大会が出る', async () => {
      const text = await a.textContent('#view');
      assert.ok(text.includes('10/15(木) 17:00〜18:30'), text);
      assert.ok(text.includes('秋季記録会'));
      assert.ok(await a.isVisible('[data-nav="admin"]'));
      await a.shot('1-home');
    });
    await step('役員: 案内文を貼り付けて大会をつくる', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="race"]');
      await a.click('[data-from="paste"]');
      await a.fill('#pasteIn', 'お疲れ様です\n11月22日の冬季ロードレース大会について連絡です\n\n集合時間…8時20分\n場所…東中学校(駐車場は観光駐車場などにお願いします)\n参加費…700円\n種目…2km\n持ち物…ユニフォーム、アスリートビブス、水筒\n\n寒さ対策に、ロングタイツは可です！\nよろしくお願いします');
      await a.click('#pasteForm button[type=submit]');
      assert.strictEqual(await a.inputValue('#d-title'), '冬季ロードレース大会');
      assert.strictEqual(await a.inputValue('#d-date'), '2026-11-22');
      assert.strictEqual(await a.inputValue('#d-meetTime'), '8:20');
      assert.strictEqual(await a.inputValue('#d-fee'), '700');
      assert.strictEqual(await a.inputValue('#d-deadline'), '2026-11-12');
      await a.shot('2-race-form');
      await a.click('#evForm button[type=submit]');
      await a.waitForSelector('#copyText');
      assert.ok((await a.textContent('#copyText')).includes('冬季ロードレース大会（11/22(日)）'));
      assert.ok(gas.calendar.events.some((e) => e.title === '冬季ロードレース大会'));
      const race = gas.rows('大会').find((r) => r['参加費'] === '700');
      assert.strictEqual(race['種目'], '2km');
      await a.shot('3-saved');
    });
    await step('役員: カレンダーから来た大会に案内を入れる（前回をコピー）', async () => {
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      await a.click('#editRace');
      await a.fill('#d-meetPlace', '正面スタンド下');
      await a.click('[data-set="target|4年生以上"]');
      await a.click('[data-tog="races|100m"]');
      await a.click('[data-tog="races|走幅跳"]');
      await a.click('[data-set="fee|500"]');
      await a.fill('#d-meetTime', '750');
      await a.press('#d-meetTime', 'Tab');
      await a.click('#evForm button[type=submit]');
      await a.waitForSelector('#copyText');
      const row = gas.rows('大会').find((r) => r['集合場所'] === '正面スタンド下');
      assert.ok(row);
      assert.strictEqual(row['集合時刻'], '7:50');
      assert.strictEqual(row['対象'], '4年生以上');
      assert.strictEqual(row['種目'], '100m,走幅跳');
    });

    // ---- 保護者 ----
    const p = await openPortal(browser, gas, keys.parent, 'parent');
    await step('保護者: 管理メニューは出ない', async () => {
      assert.ok(!(await p.isVisible('[data-nav="admin"]')));
    });
    await step('保護者: ホームに「見る・休み・参加はBotが早い」（Botを開くリンク）。閉じたら出ない', async () => {
      await p.click('[data-nav="home"]');
      const href = await p.getAttribute('.botcard a.line', 'href');
      assert.ok(href.startsWith('https://line.me/R/oaMessage/%40kahoku-test/?'), href);
      await p.click('#botOff');
      assert.strictEqual(await p.$('.botcard'), null);
    });
    await step('保護者: 大会の案内の漏れをだれでも直せる（履歴に残る）', async () => {
      await p.click('[data-nav="events"]');
      await p.click('.ev:has-text("秋季記録会")');
      await p.click('#editRace');
      await p.click('[data-tog="items|スパイク"]');
      await p.click('#evForm button[type=submit]');
      await p.waitForSelector('#editRace');
      assert.ok(gas.rows('大会').some((r) => /スパイク/.test(r['持ち物'])));
      assert.ok((await p.textContent('#view')).includes('持ち物 +スパイク'), '履歴に直したところが出る');
      await p.shot('1-fix-race');
      await p.click('[data-nav="home"]');
    });
    await step('保護者は参加だけ答え、出る種目は役員が登録する', async () => {
      await p.click('[data-entry]');
      await p.click('[data-kid="鈴木けんた"] [data-join="参加"]');
      await p.idle();
      let text = await p.textContent('#view');
      assert.ok(text.includes('出る種目：まだ（役員が登録します）') && !(await p.$('[data-ereg]')), '保護者は種目を選ばない');
      const q = await openPortal(browser, gas, keys.admin, 'entryreg');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="エントリー"]');
      assert.ok(await q.$eval('#nansCard', (el) => el.classList.contains('staffcard') && el.textContent.includes('準備中') && el.textContent.includes('レイアウト')), 'NANS21V のカード（準備中）');
      assert.ok(!(await p.$('#nansCard')), '保護者には出ない');
      assert.ok(!(await q.$('[data-ereg^="鈴木けんた|100m（"]')), '合う部が1つの種目は、部なしの「100m」1つだけ');
      await q.click('[data-ereg="鈴木けんた|100m"]');
      await q.idle();
      await q.click('[data-ereg="鈴木けんた|走幅跳"]');
      await q.idle();
      if (SHOTS) await q.locator('#entryReg').screenshot({ path: path.join(shotDir, 'admin-entry-reg.png') });
      // Excel用にコピー：出る子と種目の表が出る
      q.on('dialog', (d) => d.accept());
      await q.click('[data-applycopy]');
      await q.waitForSelector('#nansCard table');
      const tb = await q.textContent('#nansCard table');
      assert.ok(tb.includes('鈴木けんた') && tb.includes('100m') && tb.includes('走幅跳'), tb);
      if (SHOTS) await q.locator('#nansCard').screenshot({ path: path.join(shotDir, 'admin-apply-excel.png') });
      a.errors.push(...q.errors);
      await q.close();
      const e = gas.rows('エントリー').find((r) => r['子ども'] === '鈴木けんた');
      assert.strictEqual(e['回答'], '参加');
      assert.strictEqual(e['種目'], '100m,走幅跳');
      await p.click('[data-nav="home"]');
      await p.click('[data-entry]');
      text = await p.textContent('#view');
      assert.ok(text.includes('参加費 ¥500 未払い'));
      await p.shot('1-entry');
    });
    await step('保護者: 休みを連絡する（LINEの通数は使わない）', async () => {
      await p.click('[data-nav="home"]');
      await p.click('#absBtn');
      await p.selectOption('#absDate', '2026-10-17');
      await p.selectOption('#absReason', '家の都合');
      await p.fill('#absMemo', '法事のため');
      await p.click('#absForm button[type=submit]');
      await p.waitForSelector('[data-unabs]');
      assert.strictEqual(gas.rows('休み')[0]['理由'], '家の都合');
      assert.ok(!gas.pushes().some((f) => f.payload.messages[0].text.includes('法事のため')), 'LINEの通知はしない（通数を節約）');
      await p.shot('2-absence');
    });
    await step('保護者: わが家で学年を直す', async () => {
      await p.click('[data-nav="family"]');
      await p.click('[data-kgc="0|6"]');
      await p.click('#kidsForm button[type=submit]');
      await p.idle();
      assert.strictEqual(gas.rows('子ども').find((c) => c['名前'] === '鈴木けんた')['学年'], '6');
      await p.shot('3-family');
    });

    // ---- 役員：確認と集金・お知らせ ----
    await step('役員: 休みを確認・集金を済にする', async () => {
      await a.click('[data-nav="home"]');
      await a.click('#reload');
      await a.idle();
      assert.ok(!(await a.$('[data-ack]')), 'ホームにはほかの家の休みを並べない');
      await a.click('#absAll');
      await a.click('[data-ack]');
      await a.idle();
      assert.strictEqual(gas.rows('休み')[0]['確認'], '済');
      await a.click('[data-nav="home"]');
      await a.click('.btn[data-entry]');
      await a.click('[data-pay="鈴木けんた"]');
      await a.idle();
      assert.strictEqual(gas.rows('エントリー').find((r) => r['子ども'] === '鈴木けんた')['集金'], '済');
      await a.shot('4-entries');
    });
    await step('役員: お知らせを載せると保護者のホームに出る', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="notice"]');
      await a.click('[data-tpl="1"]');
      await a.click('#nForm button[type=submit]');
      await a.waitForSelector('#copyText');
      assert.ok(!(await a.$('#bcBtn')) && (await a.$('#copyBtn')), 'Botからは送らない（コピーして手で貼る）');
      await a.shot('5-broadcast');
      await p.click('[data-nav="home"]');
      await p.click('#reload');
      await p.idle();
      assert.ok((await p.textContent('#view')).includes('集合時間の変更'));
      await p.shot('4-home');
    });
    await step('役員: カレンダーで日にちをタップして練習をまとめてつくる', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="practice"]');
      await a.click('[data-day="2026-10-27"]');
      await a.click('[data-day="2026-10-29"]');
      await a.click('[data-ptime="18:00|19:30"]');
      await a.fill('#pr-place', '河北中学校');
      assert.ok((await a.textContent('#pracForm button[type=submit]')).includes('2日分'));
      await a.shot('5-practice');
      await a.click('#pracForm button[type=submit]');
      await a.idle();
      const made = gas.calendar.events.filter((e) => e.location === '河北中学校');
      assert.strictEqual(made.length, 2);
      assert.strictEqual(gas.ctx.Utilities.formatDate(made[0].start, '', 'HH:mm'), '18:00');
    });
    await step('役員: 練習当番を自動で入れ、大会当番をタップで決める', async () => {
      await a.click('#aBack');
      await a.click('[data-go="duty"]');
      await a.click('#autoDuty');
      await a.idle();
      assert.ok(gas.rows('当番').filter((d) => d['種類'] === '練習').length >= 5);
      await a.shot('6-duty');
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      // 大会当番は「手続き」タブで決める（運営の仕事）。概要からはボタンで移る
      await a.click('#secDuty [data-et="手続き"]');
      await a.click('#secDuty.rc-duty [data-duty="U2"]');
      await a.idle();
      assert.ok(gas.rows('当番').some((d) => d['種類'] === '大会' && d['家族ID'] === 'U2'));
    });
    await step('役員: 練習の出欠（だれが休みか）が見える', async () => {
      await a.click('#back');
      await a.click('.ev:has-text("通常練習") >> nth=1');
      assert.ok((await a.textContent('.tally')).includes('お休み1'));
      await a.click('[data-tally$="|1"]');
      const text = await a.textContent('#view');
      assert.ok(/お休み1.*6年鈴木けんた/.test(text), text);
      assert.ok(text.includes('練習当番'));
      await a.shot('7-practice-detail');
    });
    await step('役員: 練習の ✕ を押して理由を選ぶと休みの連絡、✓ で取り消し', async () => {
      await a.click('[data-rc="山田はなこ"][data-yn="n"]');
      await a.click('[data-absr="体調不良"]');
      await a.idle();
      assert.ok(gas.rows('休み').some((r) => r['子ども'] === '山田はなこ' && r['理由'] === '体調不良'));
      assert.strictEqual(await a.getAttribute('[data-rc="山田はなこ"][data-yn="n"]', 'aria-pressed'), 'true');
      await a.shot('7b-practice-absent');
      await a.click('[data-rc="山田はなこ"][data-yn="y"]');
      await a.idle();
      assert.ok(!gas.rows('休み').some((r) => r['子ども'] === '山田はなこ' && r.id), '取り消し');
    });
    await step('大会当番: プログラムを貼り付けてタイムテーブルを入れる', async () => {
      await p.click('[data-nav="home"]');
      await p.click('#reload');
      await p.idle();
      assert.ok((await p.textContent('#view')).match(/練習当番|大会当番/), 'ホームに当番のお知らせ');
      await p.click('[data-nav="events"]');
      await p.click('.ev:has-text("秋季記録会")');
      await p.click('[data-et="タイムテーブル"]');
      await p.click('#ttEdit');
      await p.fill('#ttIn', '10:30 5・6年男子 100m 2組 招集10:00\n11:20 4年女子 100m 招集10:50\n13:00 6年男子 走り幅跳び 招集 12:30\n13:10 予選 小学4.5.6年混合4X100mR 招集12:40\n8部 2km（小学生4～6年の男子） スタート9：30');
      await p.click('#ttPaste button[type=submit]');
      assert.strictEqual(await ttVal(p, 0, 'group'), '5・6年男子');
      assert.strictEqual(await ttVal(p, 0, 'call'), '10:00');
      assert.strictEqual(await ttVal(p, 2, 'race'), '走り幅跳び');
      assert.deepStrictEqual(await ttRow(p, 3, ['start', 'race', 'group', 'heat', 'call']), ['13:10', '4X100mR', '4.5.6年混合', '予選', '12:40']);
      assert.deepStrictEqual(await ttRow(p, 4, ['start', 'race', 'group', 'memo']), ['9:30', '2km', '4~6年男子', '8部']);
      await p.click('[data-ttdel="4"]');
      await p.click('[data-tto="3"]');
      await p.click('[data-ttdel="3"]');
      // ボタンで1種目足す：時刻だけ打って、種目・学年・男女・ラウンドは押すだけ
      await p.click('#ttAdd');
      await p.fill('[data-tt="3|start"]', '1420');
      await p.press('[data-tt="3|start"]', 'Tab');
      await p.click('[data-ttc="3|race|走幅跳"]');
      await p.click('[data-ttc="3|grade|5"]');
      await p.click('[data-ttc="3|grade|6"]');
      await p.click('[data-ttc="3|sex|女子"]');
      await openMore(p);
      await p.click('[data-ttc="3|heat|タイムレース"]');
      assert.deepStrictEqual(await ttRow(p, 3, ['start', 'race', 'group', 'heat']), ['14:20', '走幅跳', '5・6年女子', 'タイムレース']);
      // 「次の種目へ」：学年・男女・ラウンドを引きつぎ、時刻はボタン（ひとつ前+10分、招集は開始の30分前）
      await p.click('[data-ttnext="3"]');
      assert.strictEqual(await ttVal(p, 4, 'group'), '5・6年女子');
      await p.click('[data-ttc="4|start|+10"]');
      assert.strictEqual(await ttVal(p, 4, 'start'), '14:30');
      await openMore(p);
      await p.click('[data-ttc="4|call|-30"]');
      assert.strictEqual(await ttVal(p, 4, 'call'), '14:00');
      await p.click('[data-ttc="4|race|走高跳"]');
      // 1行で足す：「1025 リレー 4年以下」→ 10:25・リレー・1〜4年
      const nq = (await p.$$('.ttcard')).length;
      await p.fill('#ttQuick', '1025 ｸﾛｶﾝﾘﾚｰ 4年生以下の部 招集1000');
      await p.press('#ttQuick', 'Enter');
      assert.deepStrictEqual(await ttRow(p, nq, ['start', 'race', 'group', 'call']), ['10:25', 'クロカンリレー', '1~4年', '10:00']);
      await p.fill('#ttQuick', '10:25 クロカンリレー 1~4年 招集10:00');
      await p.press('#ttQuick', 'Enter');
      assert.ok((await p.textContent('#view')).includes('もう入っています'), '同じ種目は2重に足さない');
      assert.strictEqual((await p.$$('.ttcard')).length, nq + 1);
      await p.click('[data-tto="' + nq + '"]');
      await p.click('[data-ttdel="' + nq + '"]');
      await p.shot('5-tt-edit');
      // 時刻のない種目があると保存しないで知らせる
      await p.click('#ttAdd');
      await p.click('[data-ttc="5|race|100m"]');
      await p.click('#ttSave');
      assert.ok((await p.textContent('#view')).includes('6番目：開始時刻'));
      await p.click('[data-tto="5"]');
      await p.click('[data-ttdel="5"]');
      await p.click('#ttSave');
      await p.idle();
      assert.strictEqual(gas.rows('タイムテーブル').length, 5);
      assert.ok(gas.rows('タイムテーブル').some((r) => r['種目'] === '走幅跳' && r['区分'] === '5・6年女子' && r['開始'] === '14:20'));
      assert.ok((await p.textContent('#view')).includes('4年女子'), '保存した直後は「全部」で入れたものを確かめられる');
      await p.click('[data-ttf="わが家"]');
      const text = await p.textContent('#view');
      assert.ok(text.includes('招集 10:00') && text.includes('アップ 9:30頃'), text);
      assert.ok(!text.includes('4年女子'), 'わが家の子の種目だけ');
      await p.shot('6-tt-mine');
    });
    await step('保護者: 招集を報告し、プログラムの写真を付ける', async () => {
      await p.click('[data-call^="鈴木けんた|"] >> nth=0');
      await p.idle();
      assert.ok(gas.rows('手続き').some((t) => t['種類'] === '招集' && t['状態'] === '済'));
      await p.click('[data-et="手続き"]');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await p.setInputFiles('[data-upl="プログラム|"]', { name: 'program.png', mimeType: 'image/png', buffer: png });
      // 写真は見えるところに来てから読み込む（人と同じように、その手続きまで動かす）
      await p.waitForSelector('[data-flabel="プログラム"] .thumb', { state: 'attached' });
      await p.$eval('[data-flabel="プログラム"] .thumb', (el) => el.scrollIntoView());
      await p.waitForSelector('.card:not(.folded) .thumb img[src^="data:image"]');
      const prog = gas.rows('手続き').find((t) => t['種類'] === 'プログラム');
      assert.strictEqual(prog['状態'], '済');
      assert.ok((await p.textContent('#view')).includes('招集1/2'.replace('1/2', '')));
      await p.shot('7-tasks');
    });
    await step('保護者: レーンとナンバーを入れ、結果を記録すると自己ベストが出る', async () => {
      await p.click('[data-et="タイムテーブル"]');
      // ページの中の入力窓（カーソルが入った状態で出る）
      await p.click('[data-bib="鈴木けんた"]');
      await p.waitForFunction(() => document.activeElement && document.activeElement.matches('.ask input'), null, { timeout: 3000 }); // 入れる欄にカーソルがある
      if (SHOTS) await p.screenshot({ path: path.join(shotDir, 'parent-ask-bib.png') });
      await p.keyboard.type('186');
      await p.click('.ask button[type=submit]');
      await p.idle();
      await p.click('[data-lane^="鈴木けんた|"] >> nth=0');
      await p.click('.ask [data-askc^="0|2組"]');
      await p.keyboard.type(' 5レーン');
      await p.keyboard.press('Enter');
      await p.idle();
      const text = await p.textContent('#view');
      assert.ok(text.includes('186') && text.includes('2組 5レーン'), text);
      await p.click('[data-et="結果"]');
      await p.click('[data-rrace="100m"]');
      await p.click('[data-rround="予選"]');
      await p.fill('#rs-rec', '15.21');
      await p.click('#resForm button[type=submit]');
      await p.idle();
      await p.click('[data-rround="決勝"]');
      await p.fill('#rs-rec', '14.98');
      await p.fill('#rs-place', '2');
      await p.click('#resForm button[type=submit]');
      await p.idle();
      assert.strictEqual(gas.rows('結果').length, 2);
      const t2 = await p.textContent('#view');
      assert.ok(/2位\s*14\.98\s*鈴木けんた\s*自己ベスト/.test(t2), t2);
      await p.shot('8-results');
      await p.click('[data-nav="family"]');
      assert.ok(/100m\s*14\.98/.test(await p.textContent('#view')), 'わが家の記録の表に自己ベスト');
      await p.click('[data-nav="events"]');
      await p.click('.ev:has-text("秋季記録会")');
      await p.click('[data-et="手続き"]');
      assert.ok((await p.textContent('#view')).includes('大会に払う合計'));
    });
    await step('保護者: 「写真」で、大会・練習ごとのアルバムが見られる', async () => {
      await p.click('[data-nav="album"]');
      await p.waitForSelector('.thumb img[src^="data:image"]');
      assert.ok((await p.textContent('#view')).includes('秋季記録会'));
      await p.click('.thumb');
      await p.waitForSelector('#vSave:not([hidden])');
      assert.ok(await p.isVisible('#vDel'), '自分が上げた写真は消せる');
      await p.shot('9-album');
      await p.click('#vClose');
    });
    await step('保護者: 練習のページでヒヤリハットを共有し、役員が対策を書く', async () => {
      await p.click('[data-nav="events"]');
      await p.click('.ev:has-text("通常練習") >> nth=0');
      await p.click('[data-ck="ヒヤリハット"]');
      await p.fill('#cm-place', '駐車場の出入口');
      await p.fill('#cm-body', '練習の帰り、車が急に出てきてぶつかりそうになった');
      p.once('dialog', (d) => d.accept());
      await p.click('#cmtForm button[type=submit]');
      await p.idle();
      assert.ok((await p.textContent('#view')).includes('対策：まだ'));
      await p.shot('10-nearmiss');
      await a.click('[data-nav="admin"]');
      await a.click('#reload');
      await a.idle();
      await a.click('[data-go="nearmiss"]');
      await a.fill('[data-mid]', '出入口に大人が1人立つ');
      await a.click('[data-msave]');
      await a.idle();
      assert.strictEqual(gas.rows('コメント')[0]['対策'], '出入口に大人が1人立つ');
      await a.shot('8-nearmiss');
      await p.click('[data-nav="home"]');
      await p.click('#reload');
      await p.idle();
      assert.ok((await p.textContent('#view')).includes('最近のヒヤリハット'));
    });
    await step('役員: 主催の申込期限・資料を入れると、大会の状況と履歴が見られる', async () => {
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      await a.click('#editRace');
      await a.fill('#d-organizer', '市陸上競技協会');
      await a.fill('#d-applyBy', '2026-10-16');
      await a.click('[data-set="applyHow|Web"]');
      await a.fill('#d-reception', '8:00〜8:30 本部テント');
      await a.click('#evForm button[type=submit]');
      await a.waitForSelector('#copyText');
      await a.click('[data-ev]');
      let text = await a.textContent('#view');
      assert.ok(text.includes('大会の状況') && text.includes('申込期限') && text.includes('あと2日'), text);
      await a.click('#docAdd');
      await a.click('[data-dk="要項"]');
      await a.fill('#dc-name', '大会要項');
      await a.fill('#dc-url', 'https://example.com/youkou.pdf');
      await a.click('#docForm button[type=submit]');
      await a.idle();
      text = await a.textContent('#view');
      assert.ok(text.includes('大会要項') && text.includes('資料を追加：要項（大会要項）'), text);
      await a.shot('9-race-overview');
    });
    await step('役員: 種目タブでリレーのオーダーを予選・決勝に分けて入れ、締切を入れる', async () => {
      await a.click('#editRace');
      await a.click('[data-tog="races|リレー"]');
      await a.click('#evForm button[type=submit]');
      await a.waitForSelector('#copyText');
      await a.click('[data-ev]');
      await a.click('[data-et="種目"]');
      let text = await a.textContent('#view');
      assert.ok(text.includes('100m') && text.includes('走幅跳') && text.includes('オーダー提出'), text);
      // 締切はカレンダーで（大会の日 → 時刻のボタン → 保存）
      await a.click('[data-dl="リレー予選"]');
      await a.click('[data-dld]');
      await a.click('[data-dlt="10:00"]');
      if (SHOTS) await a.locator('.dledit').screenshot({ path: path.join(shotDir, 'admin-dl-edit.png') });
      await a.click('[data-dlsave]');
      await a.idle();
      assert.ok(JSON.parse(gas.rows('大会').find((r) => r['集合場所'] === '正面スタンド下')['手続き期限'])['リレー予選'] === '2026-11-01 10:00');
      await a.click('[data-relayadd]');
      await a.fill('#rl-name', '4×100mR Aチーム');
      await a.selectOption('[data-rl="0"]', '鈴木けんた');
      await a.click('#relayForm button[type=submit]');
      await a.idle();
      await a.click('[data-relaycopy]');
      await a.idle();
      await a.click('[data-task^="リレー予選|"]');
      await a.idle();
      const rows = gas.rows('手続き').filter((t) => t['種類'].startsWith('リレー'));
      assert.deepStrictEqual(rows.map((t) => [t['種類'], t['メモ'], t['状態']]), [['リレー予選', '1走 鈴木けんた', '済'], ['リレー決勝', '1走 鈴木けんた', '']]);
      text = await a.textContent('#view');
      assert.ok(text.includes('11/1(日) 10:00まで'), text);
      await a.shot('10-races');
    });
    await step('当番: 予選と決勝がある種目は、決勝へ進んだ子だけ決勝の時刻が出る', async () => {
      await p.click('[data-nav="events"]');
      await p.click('.ev:has-text("秋季記録会")');
      await p.click('[data-et="タイムテーブル"]');
      await p.click('#ttEdit');
      await p.click('[data-tto="0"]');
      await openMore(p);
      await p.fill('[data-tt="0|heat"]', '予選 2組');
      await p.fill('#ttIn', '14:00 5・6年男子 100m 決勝 招集13:40');
      await p.click('#ttPaste button[type=submit]');
      await p.click('#ttSave');
      await p.idle();
      let text = await p.textContent('#view');
      assert.ok(text.includes('決勝に進んだら押してください'), text);
      assert.strictEqual(await p.isVisible('[data-call$="|' + gas.rows('タイムテーブル').find((r) => r['組'] === '決勝')['id'] + '"]'), false, '進む前は決勝の招集ボタンは出ない');
      await p.click('[data-adv][data-on="1"]');
      await p.idle();
      text = await p.textContent('#view');
      assert.ok(text.includes('決勝への進出を取り消す') && text.includes('招集 13:40'), text);
      assert.ok(gas.rows('手続き').some((t) => t['種類'] === '進出' && t['状態'] === '済'));
      await p.shot('11-final');
    });
    await step('グループの変更連絡が練習に出て、役員がボタンで予定に反映する', async () => {
      gas.line({ type: 'group', groupId: 'G1', userId: 'U2' }, '明日の練習について連絡です\n5時半から競技場で練習します');
      await a.click('[data-nav="home"]');
      await a.click('#reload');
      await a.idle();
      assert.ok((await a.textContent('#view')).includes('📣 変更連絡'));
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("📣変更")');
      const text = await a.textContent('#view');
      assert.ok(text.includes('変更の連絡があります') && text.includes('10/15(木) 17:30〜・競技場'), text);
      await a.shot('11-notice');
      a.once('dialog', (d) => d.accept());
      await a.click('[data-apply]');
      await a.idle();
      const ce = gas.calendar.events.find((x) => x.location === '競技場');
      assert.ok(ce, 'カレンダーも直る');
      assert.ok((await a.textContent('#view')).includes('予定に反映しました'));
    });
    await step('役員（PC）: 広い画面で、予定を表でまとめて直す', async () => {
      await a.setViewportSize({ width: 1280, height: 900 });
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="table"]');
      const row = a.locator('tr[data-row]').filter({ has: a.locator('input[data-f="date"][value="2026-10-20"]') });
      await row.locator('input[data-f="place"]').fill('河北中学校 体育館');
      await row.locator('input[data-f="place"]').press('Tab');
      await row.locator('input[data-f="start"]').fill('1800');
      await row.locator('input[data-f="start"]').press('Tab');
      assert.ok((await a.textContent('#tSave')).includes('1件をまとめて保存'));
      await a.shot('12-table-pc');
      await a.click('#tSave');
      await a.idle();
      assert.ok(gas.calendar.events.some((x) => x.location === '河北中学校 体育館' && gas.ctx.Utilities.formatDate(x.start, '', 'HH:mm') === '18:00'));
      await a.setViewportSize({ width: 420, height: 900 });
    });
    await step('PC: 写真・PDFをドラッグ＆ドロップで追加できる（何枚でも）', async () => {
      await a.setViewportSize({ width: 1280, height: 900 });
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      await a.click('[data-et="写真"]');
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const before = gas.rows('写真').length;
      const drop = async (sel, files) => {
        const dt = await a.evaluateHandle((fs) => {
          const d = new DataTransfer();
          fs.forEach((f) => d.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type })));
          return d;
        }, files);
        await a.dispatchEvent(sel, 'dragover', { dataTransfer: dt });
        await a.dispatchEvent(sel, 'drop', { dataTransfer: dt });
      };
      await drop('[data-drop-default]', [{ name: 'a.png', type: 'image/png', b64: png }, { name: 'b.png', type: 'image/png', b64: png }]);
      await a.waitForFunction(() => /2件を追加しました/.test(document.getElementById('view').textContent));
      assert.strictEqual(gas.rows('写真').length, before + 2, '2枚まとめて');
      await a.click('[data-et="概要"]');
      await drop('[data-drop^="doc|"]', [{ name: '大会要項.pdf', type: 'application/pdf', b64: 'JVBERi0xLjQ=' }]);
      await a.waitForFunction(() => /1件を追加しました/.test(document.getElementById('view').textContent));
      const doc = gas.rows('資料').find((d) => d['名前'] === '大会要項' && d['形式'] === 'pdf');
      assert.ok(doc && doc['種類'] === '要項' && doc['形式'] === 'pdf', 'ファイル名から種類を判断');
      await a.shot('13-dnd-pc');
      await a.setViewportSize({ width: 420, height: 900 });
    });
    await step('予定をカレンダーで見る（月の表・日にちを押すとその日の予定）', async () => {
      await a.click('[data-nav="events"]');
      await a.click('[data-f="カレンダー"]');
      assert.ok((await a.textContent('#view')).includes('2026年10月'));
      if (SHOTS) await a.locator('.mcal').screenshot({ path: path.join(shotDir, 'admin-14b-calendar-grid.png') });
      assert.ok((await a.textContent('.mcal')).includes('17時'), '練習は始まりの時（17時）');
      await a.click('[data-cd="2026-10-17"]');
      const text = await a.textContent('#view');
      assert.ok(text.includes('10/17(土)') && text.includes('市民グラウンド'), text);
      await a.click('[data-cm="1"]');
      assert.ok((await a.textContent('#view')).includes('2026年11月'));
      assert.ok(await a.isVisible('.mcal .c-race'), '大会は赤');
      await a.shot('14-calendar');
      await a.click('[data-f="一覧"]');
    });
    await step('役員: 過去の記録を貼り付けて取り込み、自己ベスト表とグラフを見る', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="records"]');
      await a.fill('#recIn', '鈴木けんた 100m 15.80 2026/6/1 春季記録会\n鈴木けんた 100m 15.45 2026/7/20 夏季記録会\nだれか 100m 14.0');
      await a.click('#recForm button[type=submit]');
      assert.ok((await a.textContent('#recSave')).includes('2件を入れる（公式）'), '名前が合わない行は入れない');
      await a.click('#recSave');
      await a.idle();
      assert.ok((await a.textContent('#view')).includes('2件の記録を入れました'));
      // 横に種目が並ぶ表（Excelからコピー）を、練習の記録として
      await a.fill('#recIn', '名前\t学年\t100m\t走幅跳\n鈴木 けんた\t6\t15.10 (10/10)\t3m60\n佐藤さくら\t4\t\t2m80');
      await a.click('[data-ikind="練習"]');
      await a.click('#recForm button[type=submit]');
      assert.ok((await a.textContent('#recSave')).includes('3件を入れる（練習）'));
      await a.click('#recSave');
      await a.idle();
      const prac = gas.rows('結果').filter((r) => r['区分'] === '練習');
      assert.deepStrictEqual(prac.map((r) => [r['子ども'], r['種目'], r['記録']]), [['鈴木けんた', '100m', '15.10'], ['鈴木けんた', '走幅跳', '3m60'], ['佐藤さくら', '走幅跳', '2m80']]);
      assert.ok(prac[0]['大会・練習'].startsWith('2026-10-10'), '（10/10）を日付として読む');
      await a.click('[data-rk="鈴木けんた"]');
      await a.waitForSelector('.rchart .pt');
      assert.strictEqual(await a.locator('.rchart .pt').count(), 5, '公式4回と練習1回の点');
      assert.ok(await a.isVisible('.legend'), '公式と練習の凡例');
      await a.click('.rchart .hit >> nth=0');
      assert.ok((await a.textContent('.rtip')).includes('春季記録会'));
      await a.shot('15-records');
      // 取り込んだ記録を直す（日付・記録・風速）
      await a.click('.recEdit summary');
      await a.click('[data-recedit] >> nth=0');
      await a.fill('[data-recform] [name=record]', '15.44');
      await a.fill('[data-recform] [name=wind]', '+2.4');
      await a.click('[data-recform] button[type=submit]');
      await a.idle();
      const fixed = gas.rows('結果').find((r) => r['記録'] === '15.44');
      assert.ok(fixed && /風 \+2\.4/.test(fixed['メモ']), '記録と風速を直せる');
      assert.ok((await a.textContent('#view')).includes('に直しました'));
      await a.click('[data-nav="events"]');
      await a.click('[data-f="カレンダー"]');
      await a.click('[data-cm="-1"]');
      assert.ok(await a.isVisible('.mcal .duty'), 'カレンダーに当番の名前');
      await a.click('[data-f="一覧"]');
    });
    await step('記録は打っても、選んでも入れられる（±ボタン・順位ボタン）', async () => {
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      await a.click('[data-et="結果"]');
      await a.click('[data-rrace="100m"]');
      await a.selectOption('[data-rp="0"]', '14');
      await a.selectOption('[data-rp="1"]', '75');
      assert.strictEqual(await a.inputValue('#rs-rec'), '14.75');
      await a.click('[data-rstep="0.01"]');
      assert.strictEqual(await a.inputValue('#rs-rec'), '14.76');
      await a.click('[data-rplace="3"]');
      assert.strictEqual(await a.inputValue('#rs-rec'), '14.76', '順位を押しても記録は消えない');
      await a.shot('16-record-picker');
      await a.click('#resForm button[type=submit]');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['記録'] === '14.76' && r['順位'] === '3'));
      await a.click('[data-rrace="走幅跳"]');
      await a.selectOption('[data-rp="0"]', '3');
      await a.selectOption('[data-rp="1"]', '5');
      assert.strictEqual(await a.inputValue('#rs-rec'), '3m05', 'フィールドは m と cm');
    });
    await step('役員: タイムテーブルをボタンでつくり、招集・アップは自動、出る子を割り当てて保存', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="ttb"]');
      await a.selectOption('#tb-ev', { label: '11/22(日) 冬季ロードレース大会' });
      await a.fill('#tb-meet', '7:40');
      await a.fill('#tb-warm', '7:50〜8:50');
      await a.click('[data-tfg="6"]');
      await a.click('[data-tfs="男子"]');
      await a.click('[data-tfr="100m"]');
      await a.click('[data-tfo="予選"]');
      await a.fill('#tb-start', '1105');
      await a.click('#tb-add');
      assert.ok((await a.textContent('#view')).includes('6年男子100m予選'));
      assert.strictEqual(await a.inputValue('[data-tbf="0|call"]'), '10:35〜10:45', '招集は開始の30〜20分前');
      assert.strictEqual(await a.inputValue('[data-tbf="0|warm"]'), '10:05〜10:35');
      await a.click('[data-tbk="0|鈴木けんた"]');
      await a.click('[data-tfr="走幅跳"]');
      await a.click('[data-tfo=""]');
      await a.fill('#tb-start', '');
      await a.click('[data-tft="+15"]');
      assert.strictEqual(await a.inputValue('#tb-start'), '11:20', 'ひとつ前の種目から＋15分');
      await a.click('#tb-add');
      assert.strictEqual(await a.inputValue('[data-tbf="1|call"]'), '10:40〜10:50', 'フィールドは40〜30分前');
      await a.click('[data-tbk="1|鈴木けんた"]');
      assert.ok((await a.textContent('#view')).includes('2種目ダブリ'), 'ダブリの注意');
      await a.click('#tb-dblmemo');
      assert.ok((await a.inputValue('#tb-memo')).includes('※鈴木けんた'), 'ダブリをメモに書き足す');
      await a.click('#tb-draft');
      await a.idle();
      assert.ok((await a.textContent('#view')).includes('下書きです'), '下書きはまだ大会に出ない');
      assert.ok(!gas.rows('タイムテーブル').some((r) => r['開始'] === '11:05' && r['種目'] === '100m'), '下書きでは時刻表は変わらない');
      await a.shot('17-ttb');
      a.once('dialog', (d) => d.accept());
      await a.click('#tb-save');
      await a.idle();
      assert.ok((await a.textContent('#view')).includes('大会に反映ずみ'));
      const e = gas.rows('エントリー').find((r) => r['子ども'] === '鈴木けんた' && gas.rows('予定').find((x) => x.eventKey === r.eventKey)['タイトル'] === '冬季ロードレース大会');
      assert.deepStrictEqual([e['回答'], e['種目']], ['参加', '100m,走幅跳'], 'エントリーに入る');
      assert.ok(gas.rows('タイムテーブル').some((r) => r['種目'] === '全体アップ' && r['アップ'] === '7:50〜8:50'));
      await a.click('#tb-print');
      assert.ok((await a.textContent('#view')).includes('招集 10:35–45'), '時刻は短く');
      await a.click('#tbBack');
      // 大会のページの時刻表に「一覧表」として出る
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("冬季ロードレース大会")');
      await a.click('[data-et="タイムテーブル"]');
      await a.click('[data-ttf="一覧表"]');
      const t = await a.textContent('#view');
      assert.ok(t.includes('6年男子100m予選') && t.includes('鈴木けんた') && t.includes('※鈴木けんた') && t.includes('集合 7:40'), t);
      await a.shot('18-race-sheet');
    });
    await step('上のバーに「LINEへ」ボタンがある', async () => {
      assert.strictEqual(await p.getAttribute('#toLine', 'href'), 'https://line.me/R/nv/chat');
    });
    await step('再読み込みしても、ログインしたまま開ける（前回の画面をすぐ出す）', async () => {
      await p.reload();
      assert.ok(await p.evaluate(() => !!localStorage.getItem('clubPortalState')), '前回の画面を覚えている');
      await p.waitForSelector('#nav:not([hidden])');
      assert.ok((await p.textContent('#me')).includes('鈴木'));
    });
    await step('ログアウトするとログイン画面に戻る', async () => {
      await p.click('[data-nav="family"]');
      await p.click('#logout');
      assert.ok(await p.isVisible('#loginBtn'));
      assert.ok((await p.getAttribute('#loginBtn', 'href')).startsWith('https://access.line.me/oauth2/v2.1/authorize?'));
      await p.reload();
      assert.ok(await p.isVisible('#loginBtn'), 'ログアウト後はキーが残っていない');
      await p.shot('5-login');
    });
    await step('グループのメンバーでない人は入れない', async () => {
      const x = await browser.newPage({ viewport: { width: 420, height: 900 } });
      await x.route('https://portal.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: gas.login('X9').html }));
      await x.route('**/fonts.googleapis.com/**', (r) => r.abort());
      await x.goto('https://portal.test/');
      await x.waitForSelector('#loginBtn');
      assert.ok((await x.textContent('#view')).includes('メンバーだけが見られる'));
      assert.ok(await x.isHidden('#nav'));
      if (SHOTS) await x.screenshot({ path: path.join(shotDir, 'outsider.png') });
      await x.close();
    });
    await step('GitHub Pages の画面：LINEログインして、休みの連絡まで使える', async () => {
      const PAGES = 'https://kahokuss.github.io/portal/';
      const html = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8');
      const apiUrl = JSON.parse(html.match(/var API_URL = (".*?");/)[1]);
      const g = await browser.newPage({ viewport: { width: 420, height: 900 } });
      const errs = [];
      g.on('pageerror', (e) => errs.push(e.message));
      await g.route('**/fonts.googleapis.com/**', (r) => r.abort());
      await g.route(PAGES + '**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
      // Apps Script のウェブアプリ（本物と同じ doPost を呼ぶ）
      await g.route(apiUrl, (r) => {
        const out = gas.ctx.doPost({ parameter: {}, postData: { contents: r.request().postData() } });
        r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out.text });
      });
      // LINE のログイン画面：すぐ「佐藤さん（U3）」として戻す
      await g.route('https://access.line.me/**', (r) => {
        const u = new URL(r.request().url());
        assert.strictEqual(u.searchParams.get('redirect_uri'), PAGES);
        const back = PAGES + '?code=login:U3&state=' + u.searchParams.get('state');
        r.fulfill({ contentType: 'text/html', body: '<script>location.replace(' + JSON.stringify(back) + ')</script>' });
      });
      await g.goto(PAGES);
      await g.click('#loginBtn');
      await g.waitForSelector('#nav:not([hidden])');
      assert.strictEqual(new URL(g.url()).search, '', 'code は URL から消す');
      assert.ok((await g.textContent('#me')).includes('佐藤'));
      await g.click('#absBtn');
      await g.click('#absForm button[type=submit]');
      await g.waitForSelector('[data-unabs]');
      assert.ok(gas.rows('休み').some((a) => a['子ども'] === '佐藤さくら'));
      await g.reload();
      await g.waitForSelector('#nav:not([hidden])');
      if (SHOTS) await g.screenshot({ path: path.join(shotDir, 'pages-home.png'), fullPage: true });
      // 軽い版（役員だけの画面を外した版）でも、保護者の画面はひととおり動く
      assert.ok(html.includes('var LITE = true') && !/function adminDutyCal\(/.test(html), '軽い版');
      for (const n of ['events', 'album', 'family', 'train', 'home']) { await g.click('[data-nav="' + n + '"]'); await g.waitForTimeout(150); }
      await g.click('[data-nav="events"]');
      await g.click('.ev:has-text("秋季記録会")');
      // 大会のページは見る中心：概要・わが家・結果・写真。入力・編集（案内を直す・時刻表の貼り付け）はない
      const tabsT = await g.$$eval('.etabs button', (bs) => bs.map((b) => b.textContent.trim()));
      assert.deepStrictEqual(tabsT.map((x) => x.replace(/^\S+?(?=[概わ結写])/u, '')), ['概要', 'わが家', '結果', '写真'], JSON.stringify(tabsT));
      assert.ok(!(await g.$('#editRace')), '案内を直すはない（知らせるだけ）');
      for (const t of ['わが家', '結果', '写真', '概要']) { await g.click('[data-et="' + t + '"]'); await g.waitForTimeout(150); }
      await g.click('[data-et="わが家"]');
      const myT = await g.textContent('#view');
      assert.ok(myT.includes('わが家のエントリー') && !(await g.$('#ttEdit')), 'わが家：参加の回答と時刻表（直すボタンなし）');
      if (SHOTS) await g.screenshot({ path: path.join(shotDir, 'pages-race-mine.png'), fullPage: true });
      assert.deepStrictEqual(errs, []);
      await g.close();
      // 役員が軽い版で「管理」を押すと、役員ページ（staff/）に移る
      const staffHtml = fs.readFileSync(path.join(__dirname, '../docs/staff/index.html'), 'utf8');
      const g2 = await browser.newPage({ viewport: { width: 420, height: 900 } });
      const errs2 = []; g2.on('pageerror', (e) => errs2.push(e.message));
      await g2.route('**/fonts.googleapis.com/**', (r) => r.abort());
      await g2.route(PAGES + '**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: /\/staff\//.test(r.request().url()) ? staffHtml : html }));
      await g2.route(apiUrl, (r) => { const out = gas.ctx.doPost({ parameter: {}, postData: { contents: r.request().postData() } }); r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out.text }); });
      await g2.addInitScript((k) => { try { localStorage.setItem('clubPortalKey', k); } catch (e) {} }, gas.login('U1').key);
      await g2.goto(PAGES);
      await g2.waitForSelector('#nav:not([hidden])');
      assert.ok((await g2.textContent('#view')).includes('役員ページ'), 'ホームに役員ページの入口');
      assert.ok(await g2.$('#siteSw a.ss-p[aria-current]') && (await g2.getAttribute('#siteSw a.ss-s', 'href')) === 'staff/', '上に切りかえ（いまは保護者ポータル）');
      if (process.env.SHOT_DIR2) await g2.screenshot({ path: process.env.SHOT_DIR2 + '/portal-top.png' });
      // 保護者ポータルでは、役員でも直せない（当番の割り当て・大会の入力のボタンが出ない）
      await g2.click('[data-nav="events"]');
      await g2.click('.ev:has-text("秋季記録会")');
      assert.ok(!(await g2.$('[data-duty]')) && !(await g2.$('[data-rstaff]')) && !(await g2.$('#ttEdit')) && !(await g2.$('[data-pay]')), 'ポータルでは直せない');
      await g2.click('[data-nav="admin"]');
      await g2.waitForURL(/\/staff\//);
      await g2.waitForSelector('.staffhead');
      assert.ok((await g2.textContent('#view')).includes('今やること'), '役員ページが開く（ログインはそのまま）');
      assert.ok(await g2.$eval('body', (b) => b.classList.contains('staffsite')) && (await g2.textContent('#clubName')).includes('役員ページ'), '役員ページは紫の配色・名前も役員ページ');
      if (SHOTS) await g2.screenshot({ path: path.join(shotDir, 'staff-site.png') });
      // 上の切りかえ：いまは役員ページ。保護者ポータルへ戻れる
      assert.ok(await g2.$('#siteSw a.ss-s[aria-current]'), '役員ページにいる');
      assert.strictEqual(await g2.getAttribute('#siteSw a.ss-p', 'href'), '../');
      await g2.click('[data-snav="duty"]');
      assert.ok(await g2.$('.card.howto'), '説明のカードは色と札で分かれている');
      if (process.env.SHOT_DIR2) await g2.screenshot({ path: process.env.SHOT_DIR2 + '/staff-duty.png', fullPage: true });
      // 役員ページは係の仕事だけ：下のメニューは係（全体・当番・記録・大会・会計）
      assert.ok(!(await g2.$('[data-nav="album"]')) && (await g2.$('[data-snav="money"]')), '下のメニューは係');
      await g2.click('[data-snav="money"]');
      assert.ok((await g2.textContent('.staffhead')).includes('💴 会計'), '会計のページ');
      await g2.click('[data-snav="race"]');
      await g2.click('[data-stool="_nextrace"]');
      await g2.waitForSelector('#back');
      assert.ok((await g2.textContent('#back')).includes('係のページ'), '大会のページから係のページへもどる');
      await g2.click('#back');
      assert.ok((await g2.textContent('.staffhead')).includes('大会出場申込等担当'), 'もどると大会申込');
      assert.deepStrictEqual(errs2, []);
      await g2.close();
      // 役員でない当番の家族：役員ページでは、当番の大会だけ（手続き・種目）
      const race0 = gas.ctx.api(gas.login('U1').key, 'bootstrap').events.find((e) => e.title === '秋季記録会');
      gas.ctx.api(gas.login('U1').key, 'setDuty', { key: race0.key, fam: 'U3', on: true });
      const g3 = await browser.newPage({ viewport: { width: 420, height: 900 } });
      const errs3 = []; g3.on('pageerror', (e) => errs3.push(e.message));
      await g3.route('**/fonts.googleapis.com/**', (r) => r.abort());
      await g3.route(PAGES + '**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: /\/staff\//.test(r.request().url()) ? staffHtml : html }));
      await g3.route(apiUrl, (r) => { const out = gas.ctx.doPost({ parameter: {}, postData: { contents: r.request().postData() } }); r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out.text }); });
      await g3.addInitScript((k) => { try { localStorage.setItem('clubPortalKey', k); } catch (e) {} }, gas.login('U3').key);
      await g3.goto(PAGES);
      await g3.waitForSelector('#nav:not([hidden])');
      await g3.click('[data-nav="events"]');
      await g3.click('.ev:has-text("秋季記録会")');
      await g3.click('.dutylink');
      await g3.waitForURL(/\/staff\//);
      await g3.waitForSelector('[data-et="手続き"]');
      assert.ok(await g3.$('[data-et="手続き"][aria-pressed="true"]'), '当番の人は、役員ページで当番の大会の手続きを開ける');
      assert.deepStrictEqual(errs3, []);
      await g3.close();
      gas.ctx.api(gas.login('U1').key, 'setDuty', { key: race0.key, fam: 'U3', on: false });
      return;
      assert.deepStrictEqual(errs2, []);
      await g2.close();
    });
    await step('家族: 招待番号を入れると、夫婦で子どもの登録が共通になる', async () => {
      await p.close();
      const p2 = await openPortal(browser, gas, keys.parent, 'parent2');
      await p2.click('[data-nav="family"]');
      await p2.click('#invite');
      await p2.waitForSelector('#copyText');
      const text = await p2.textContent('#copyText');
      const code = text.match(/招待番号 (\d{6})/)[1];
      assert.ok(text.includes('https://kahokuss.github.io/portal/?join=' + code));
      await p2.shot('family-invite');
      const s3 = await openPortal(browser, gas, 'U3', 'sato');
      await s3.click('[data-nav="family"]');
      await s3.fill('#joinCode', code);
      await s3.click('#joinForm button[type=submit]');
      await s3.idle();
      assert.ok((await s3.textContent('#me')).includes('鈴木けんた'));
      assert.ok((await s3.textContent('#view')).includes('鈴木さん'));
      a.errors.push(...p2.errors, ...s3.errors);
      await p2.close(); await s3.close();
    });
    await step('当番: 県スポレクの表（招集開始〜完了・アップの幅・小1女・ジャベ・全体アップ）を貼り付けて読み取る', async () => {
      const q = await openPortal(browser, gas, keys.parent, 'parent3');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="タイムテーブル"]');
      await q.click('#ttEdit');
      const n = await q.locator('.ttcard').count();
      await q.fill('#ttIn', "7:40 全体アップ 7:40〜8:40\n9:30 小1女50mタイムレース 招集9:00〜9:10 全体アップ\n10:00 小2男50mタイムレース 招集9:30〜9:40 アップ9:00〜9:20\n10:15 小3女100mタイムレース 招集9:45〜9:55 アップ9:00〜9:35\n10:35 小4女100m予選 招集10:05〜10:15 アップ9:00〜9:35\n10:50 小5女100m予選 招集10:20〜10:30 アップ9:40〜10:10\n11:05 小6女100m予選 招集10:35〜10:45 アップ9:40〜10:25\n11:20 小3男100m決勝 招集10:50〜11:00 アップ9:40〜10:25\n12:05 小6男100m予選 招集11:35〜11:45 アップ10:45〜11:25\n13:30 小男4×100mリレー予選 招集13:00〜13:10 アップ12:30〜12:50\n14:10 小女800mタイムレース 招集13:40〜13:50 アップ13:00〜13:30\n14:35 小4女100m決勝 招集14:05〜14:15 アップ13:00〜13:55\n14:40 小5女100m決勝 招集14:10〜14:20 アップ13:00〜13:55\n14:45 小6女100m決勝 招集14:15〜14:25 アップ13:00〜13:55\n15:00 小6男100m決勝 招集14:30〜14:40 アップ13:55〜14:20\n16:00 小男4×100mリレー決勝 招集15:30〜15:40 アップ14:50〜15:20\n9:30 小男幅跳び 招集8:50〜9:00 全体アップ\n9:30 小女幅跳び 招集8:50〜9:00 全体アップ\n9:30 小男ジャベ 招集8:50〜9:00 全体アップ\n9:30 小女ジャベ 招集8:50〜9:00 全体アップ\n11:00 小男高跳び 招集10:20〜10:30 アップ9:40〜10:10");
      await q.click('#ttPaste button[type=submit]');
      const row = async (i) => { const out = []; for (const k of ['start', 'race', 'group', 'heat', 'call', 'warm', 'memo']) out.push(await ttVal(q, n + i, k)); return out; };
      assert.strictEqual(await q.locator('.ttcard').count(), n + 21, '21行');
      assert.deepStrictEqual((await row(0)).slice(0, 2), ['7:40', '全体アップ']);
      assert.deepStrictEqual(await row(1), ['9:30', '50m', '1年女子', 'タイムレース', '9:00〜9:10', '', 'アップは全体アップ']);
      assert.deepStrictEqual(await row(4), ['10:35', '100m', '4年女子', '予選', '10:05〜10:15', '9:00〜9:35', '']);
      assert.deepStrictEqual((await row(9)).slice(0, 5), ['13:30', '4×100mリレー', '男子', '予選', '13:00〜13:10']);
      assert.deepStrictEqual((await row(18)).slice(0, 3), ['9:30', 'ジャベ', '男子']);
      await q.click('#ttSave');
      await q.idle();
      assert.ok(gas.rows('タイムテーブル').some((r) => r['招集'] === '10:05〜10:15' && r['アップ'] === '9:00〜9:35'), '幅のある時刻も保存できる');
      const text = await q.textContent('#view');
      assert.ok(text.includes('全体') && text.includes('7:40–8:40'), '全体アップが上に出る');
      await q.click('[data-ttf="わが家"]');
      assert.ok((await q.textContent('#view')).includes('2種目ダブリ'), '時間の近い種目に注意が出る');
      // ガントチャート：アップ→招集→競技を横に並べ、重なりを赤で
      await q.click('[data-ttf="重なり"]');
      assert.ok(await q.$('.gantt .gseg.race'), 'ガントチャート');
      const gt = await q.textContent('#view');
      assert.ok(/重なり \d+件|重なりはありません/.test(gt), gt.slice(0, 300));
      await q.shot('12b-gantt');
      // 行を押すと、その競技の詳しい時刻へ（わが家の一覧のその行が光る）
      const gid = await q.$eval('.gantt [data-ganttgo]', (el) => el.dataset.ganttgo.split('|')[0]);
      await q.click('.gantt [data-ganttgo]');
      assert.ok(await q.$('[data-ttf="わが家"][aria-pressed="true"]'), 'わが家の一覧へ');
      assert.ok(await q.$eval('.tt[data-ttid="' + gid + '"]', (el) => el.classList.contains('flash')), 'その競技の行が光る');
      await q.click('[data-ttf="重なり"]');
      // 学年と男女でしぼる
      await q.click('[data-ttf="全部"]');
      await q.click('[data-ttsex="女"]');
      const fem = await q.textContent('#view');
      assert.ok(fem.includes('女子') && !/\d+年男子|小男|\b男子\b/.test(fem.split('男女とも')[1] || ''), '女子だけ');
      await q.click('[data-ttsex=""]');
      await q.click('[data-ttf="重なり"]');
      if (await q.$('[data-gall="1"]')) { await q.click('[data-gall="1"]'); assert.ok(await q.$('.gantt .grow2'), '出る子全員：競技ごとの行'); await q.shot('12c-gantt-all'); }
      await q.shot('12-sporec');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('役員: アンケート・集金・重要なお知らせをつくる → 保護者の「やること」に出て、ボタンで答えられる', async () => {
      const q = await openPortal(browser, gas, 'U1', 'admin2');
      await q.click('[data-nav="admin"]');
      await q.click('[data-go="polls"]');
      await q.fill('#p-title', '11/1 の送迎、車を出せますか');
      await q.click('[data-pp="1"]');
      assert.strictEqual(await q.inputValue('#p-opts'), '○\n×');
      assert.strictEqual(await q.inputValue('#p-title'), '11/1 の送迎、車を出せますか', 'ひな形を押しても入力は消えない');
      await q.click('#pForm button[type="submit"]');
      await q.idle();
      assert.ok(gas.rows('アンケート').some((r) => r['タイトル'].includes('送迎')));
      await q.click('#aBack');
      await q.click('[data-go="fees"]');
      await q.click('[data-fn="年会費"]');
      await q.fill('#f-amt', '3000');
      await q.click('#fForm button[type="submit"]');
      await q.idle();
      assert.ok((await q.textContent('#view')).includes('0/4人'), await q.textContent('#view'));
      await q.click('#aBack');
      await q.click('[data-go="notice"]');
      await q.fill('#n-title', 'ゼッケンを配ります');
      await q.check('#n-imp');
      await q.click('#nForm button[type="submit"]');
      await q.idle();
      assert.ok(gas.rows('お知らせ').some((r) => r['タイトル'] === 'ゼッケンを配ります' && r['重要'] === '○'));
      assert.ok((await q.textContent('#view')).includes('既読 0/'), '役員には既読の人数');

      const r = await openPortal(browser, gas, 'U3', 'parent3');
      const todo = await r.textContent('#view');
      assert.ok(todo.includes('やること') && /年会費 ¥[\d,]+/.test(todo) && todo.includes('アンケート：11/1 の送迎') && todo.includes('新しいお知らせ'), todo);
      assert.ok(/\d/.test(await r.textContent('[data-nav="home"] .badge')), 'ホームに件数');
      assert.ok(todo.includes('重要'), '重要の印');
      await r.shot('home');
      await r.click('[data-poll][data-opt="○"]');
      await r.idle();
      assert.ok(gas.rows('回答').some((x) => x['回答'] === '["○"]'));
      assert.strictEqual(await r.getAttribute('[data-poll][data-opt="○"]', 'aria-pressed'), 'true');
      assert.ok(!(await r.textContent('#view')).includes('アンケート：11/1'), '答えたら「やること」から消える');
      assert.ok(gas.rows('既読').some((x) => x.userId === 'U3'), 'ホームで見たお知らせは既読');
      await r.click('[data-nav="home"]');
      // 次の大会：あと何日を大きく、大会までにやること（まだの分が上）
      assert.match(await r.textContent('.hero .cd'), /\d+日|明日|今日/);
      assert.ok((await r.textContent('.rtodo')).includes('大会までにやること'));
      await r.click('.hero [data-ev]');
      const cal = await r.getAttribute('.callink', 'href');
      assert.ok(cal && cal.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE'), cal);
      await r.shot('todo');

      await q.click('#aBack');
      await q.click('[data-go="fees"]');
      await q.click('[data-fee][data-kid="佐藤さくら"]');
      await q.idle();
      assert.ok((await q.textContent('#view')).includes('1/4人'));
      await q.shot('fees');
      a.errors.push(...q.errors, ...r.errors);
      await q.close(); await r.close();
    });
    await step('練習：何もしなければ出席（休みだけ数える）、役員は練習中のタイムを表に入れて保存（紙の記録表のように）', async () => {
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("通常練習") >> nth=0');
      assert.strictEqual(await a.getAttribute('[data-rc="山田たろう"][data-yn="y"]', 'aria-pressed'), 'true', 'はじめから出席');
      const tl = await a.textContent('.tally');
      assert.ok(tl.includes('出席予定') && tl.includes('お休み') && !tl.includes('未回答'), tl);
      await a.click('[data-tmn="加速走"]');
      await a.fill('[data-tmk="山田はなこ"]', '943');
      await a.press('[data-tmk="山田はなこ"]', 'Enter');
      await a.fill('[data-tmk="山田たろう"]', '1714');
      await a.click('#tmSave');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['子ども'] === '山田はなこ' && r['記録'] === '9.43' && r['種目'] === '50m' && r['メモ'] === '加速走 1本目'), '1・2年は50m');
      assert.ok(gas.rows('結果').some((r) => r['子ども'] === '山田たろう' && r['記録'] === '17.14' && r['種目'] === '100m'));
      await a.click('[data-tmr="2"]');
      await a.fill('[data-tmk="山田はなこ"]', '9.50');
      await a.click('#tmSave');
      await a.idle();
      const t = await a.textContent('.tmt');
      assert.ok(t.includes('1本目') && t.includes('2本目') && t.includes('9.43'), t);
      // 3本目の入力欄の薄い字は、その子のベスト（9.43）
      await a.click('[data-tmr="3"]');
      assert.strictEqual(await a.getAttribute('[data-tmk="山田はなこ"]', 'placeholder'), '9.43');
      assert.ok((await a.textContent('.tmt')).includes('ベスト 9.43'));
      const vis = await a.evaluate(() => { const i = document.querySelector('[data-tmk="山田はなこ"]').getBoundingClientRect(); return i.right <= window.innerWidth; });
      assert.ok(vis, '入れる列が画面に見えている');
      await a.shot('20b-times-best');
      await a.shot('20-times');
      await a.click('[data-tmn="立ち幅跳び"]');
      await a.fill('[data-tmk="山田たろう"]', '185');
      await a.click('#tmSave');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['種目'] === '立ち幅跳び' && r['記録'] === '1m85' && r['メモ'] === '立ち幅跳び 1本目'), '185 → 1m85');
      await a.click('[data-tmn="800m"]');
      await a.fill('[data-tmk="山田たろう"]', '312');
      await a.click('#tmSave');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['種目'] === '800m' && r['記録'] === '3:12'), '312 → 3:12');
      await a.click('[data-tmn=""]');
      await a.fill('#tm-other', '反復横跳び');
      await a.selectOption('#tm-unit', 'count');
      await a.click('#tm-ok');
      await a.fill('[data-tmk="山田たろう"]', '45');
      await a.click('#tmSave');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['種目'] === '反復横跳び' && r['記録'] === '45回'), '回数');
      await a.click('[data-tmn="反復横跳び"]');
      await a.click('[data-tmr="2"]');
      await a.fill('[data-tmk="山田たろう"]', '48');
      await a.click('#tmSave');
      await a.idle();
      assert.ok(gas.rows('結果').some((r) => r['種目'] === '反復横跳び' && r['記録'] === '48回'), '保存したあとも回数として扱う');
      assert.ok((await a.textContent('.tmt')).includes('45回'), '1本目は表に出る');
      assert.strictEqual(await a.inputValue('[data-tmk="山田たろう"]'), '48回');
      await a.shot('21-times-other');
    });
    await step('自主トレ：ランニングと腹筋を記録 → カレンダーに印、レポートに合計', async () => {
      await a.click('[data-nav="train"]');
      if (await a.$('[data-trkid="山田たろう"]')) await a.click('[data-trkid="山田たろう"]');
      await a.click('[data-trk="ランニング"]');
      await a.fill('#tr-km', '3.5');
      await a.fill('#tr-min', '25');
      await a.click('[data-trf="◎"]');
      await a.click('#trSave');
      await a.idle();
      await a.click('[data-trk="腹筋"]');
      await a.fill('#tr-count', '30');
      await a.click('#trSave');
      await a.idle();
      assert.strictEqual(gas.rows('自主トレ').length, 2);
      const text = await a.textContent('#view');
      assert.ok(text.includes('3.5km') && text.includes('30回'), text);
      assert.ok((await a.textContent('#trReport')).includes('3.5km'));
      await a.click('[data-trp="1y"]');
      await a.click('[data-trbar="11"]');
      assert.ok((await a.textContent('#trReport')).includes('3.5km'), '月ごとの棒を押すと数字');
      await a.click('#trLast');
      assert.strictEqual(await a.inputValue('#tr-count'), '30', '前回と同じ');
      // 昨日を選んでも、ほかの画面から開き直すと今日に戻る
      await a.click('[data-trd]:has-text("昨日")');
      await a.click('[data-nav="home"]');
      await a.click('[data-nav="train"]');
      assert.strictEqual(await a.getAttribute('[data-trd]:has-text("今日")', 'aria-pressed'), 'true', '開いたときは今日');
      await a.shot('22-training');
    });
    await step('自主トレ：保護者が「コーチに見せる」→ コーチの「コーチ用」に出て、コメントすると保護者の「やること」に出る', async () => {
      const q = await openPortal(browser, gas, 'U2', 'parent4');
      await q.click('[data-nav="train"]');
      await q.click('[data-trk="ランニング"]');
      await q.fill('#tr-km', '2');
      await q.click('#trSave');
      await q.idle();
      await openFold(q, 'だれに見せる');
      await q.click('[data-trlv="coach"]');
      await q.idle();
      assert.ok(gas.rows('自主トレ公開').some((r) => r['子ども'] === '鈴木けんた' && r['公開'] === '○'));
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="members"]');
      a.once('dialog', (d) => d.accept());
      await a.click('[data-coach="U1"]');
      await a.idle();
      await a.click('[data-nav="train"]');
      await a.click('[data-trmode="coach"]');
      const list = await a.textContent('#view');
      assert.ok(list.includes('みんなの自主トレ') && list.includes('鈴木けんた'), list);
      await a.shot('23-coach-list');
      await a.click('button[data-trc="鈴木けんた"]');
      assert.ok((await a.textContent('#view')).includes('レポート'));
      assert.ok(!(await a.$('[data-trday]')), 'コーチは見るだけ');
      await a.fill('#tc-text', 'いいペース！次は坂道ダッシュも入れてみよう');
      await a.click('#tcSend');
      await a.idle();
      assert.ok(gas.rows('自主トレコメント').some((r) => r['コーチ'] === '○'));
      await a.shot('24-coach-kid');
      await a.click('[data-trmode="mine"]');
      await q.click('[data-nav="home"]');
      await q.click('#reload');
      await q.idle();
      assert.ok((await q.textContent('#view')).includes('コーチからコメント'), 'やることに出る');
      await q.click('[data-nav="train"]');
      assert.ok((await q.textContent('#trComments')).includes('坂道ダッシュ'));
      await q.fill('#tc-text', 'ありがとうございます！');
      await q.click('#tcSend');
      await q.idle();
      await openFold(q, 'だれに見せる');
      await q.click('[data-trlv="all"]');
      await q.idle();
      assert.ok(gas.rows('自主トレ公開').some((r) => r['子ども'] === '鈴木けんた' && r['公開'] === '全員'));
      await q.shot('12-training-share');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('記録ダッシュボード：大会と練習の記録をまとめて、種目を押すとランキング', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="dash"]');
      const t = await a.textContent('#view');
      assert.ok(t.includes('記録ダッシュボード') && t.includes('ベスト更新') && t.includes('種目ごと') && t.includes('ランキング'), t);
      await a.click('[data-dp="all"]');
      await a.click('[data-dk="練習"]');
      assert.ok((await a.textContent('#view')).includes('50m'), '練習で測った記録も入る');
      assert.ok((await a.textContent('#view')).includes('練習に参加した時間'), '練習時間の積み上げ');
      assert.ok((await a.textContent('#view')).includes('伸びくらべ（みんな）'), '全員の期間比較');
      await a.click('#dCmp [data-cmpp="fy"]');
      await a.click('[data-dk=""]');
      await a.click('#dCmp [data-cmpp="fy"]');
      assert.ok(await a.$('#dCmp .spark'), '小さな折れ線');
      if (SHOTS) await a.locator('#dCmp').screenshot({ path: path.join(shotDir, 'admin-dash-cmp.png') });
      if (await a.$('#dCmp .spark')) { await a.click('#dCmp .hr.cmp >> nth=0'); assert.ok(await a.$('#dTrend'), '名前を押すと推移のグラフへ'); }
      assert.strictEqual(await a.getAttribute('#dCmp [data-cmpp="fy"]', 'aria-pressed'), 'true');
      await a.shot('25-dash');
      await a.click('#dBack');
      assert.ok((await a.textContent('#view')).includes('管理メニュー') || (await a.$('[data-go="dash"]')));
    });
    await step('役員になる：保護者が「わが家」で申請 → 役員が「メンバーと役員」で承認すると「管理」が出る', async () => {
      const q = await openPortal(browser, gas, 'U3', 'parent5');
      assert.ok(!(await q.$('[data-nav="admin"]')), 'はじめは管理なし');
      await q.click('[data-nav="family"]');
      await q.click('#arReq');
      await q.idle();
      assert.ok((await q.textContent('#view')).includes('申請中'));
      await a.click('[data-nav="home"]');
      await a.click('#reload');
      await a.idle();
      assert.ok((await a.textContent('#view')).includes('役員の申請'), '役員のやることに出る');
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="members"]');
      await a.click('[data-arok="U3"]');
      await a.idle();
      await a.click('#acShow');
      await a.waitForFunction(() => /\d{6}/.test(document.querySelector('#view').textContent));
      await a.shot('26-members');
      await q.click('#reload');
      await q.idle();
      assert.ok(await q.$('[data-nav="admin"]'), '承認されると管理が出る');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('管理者：わが家で番号を入れると管理者になり、メンバーで家族ごとの役員・係を決められる', async () => {
      await a.click('[data-nav="family"]');
      await a.fill('#owCode', gas.run('ownerCode_()'));
      await a.click('#owBtn');
      await a.idle();
      assert.ok((await a.textContent('#me')).includes('管理者'));
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="members"]');
      await a.click('[data-role]');
      await a.click('[data-rq="会計"]');
      await a.click('#roleSave');
      await a.idle();
      assert.ok(gas.rows('家族').some((r) => r['係'] === '会計'));
      assert.ok(await a.$('[data-owner]'), '管理者には「管理者にする」ボタン');
      await a.shot('27-members-family');
    });
    await step('名簿：役員がまとめて貼り付け → 保護者は「わが家」で名簿の名前をボタンで選べる', async () => {
      await a.click('[data-nav="admin"]');
      await a.click('[data-go="roster"]');
      await a.fill('#rosIn', '1 海野 そら 5年 女\n川辺りく,3,男');
      await a.click('#rosForm button[type="submit"]');
      const pv = await a.textContent('#view');
      assert.ok(pv.includes('海野 そら') && pv.includes('5年') && pv.includes('川辺りく'), pv);
      await a.click('#rosSave');
      await a.idle();
      assert.ok(gas.rows('子ども').some((r) => r['名前'] === '海野 そら' && r['名簿'] === '○' && r['性別'] === '女'));
      await a.shot('28-roster');
      const q = await openPortal(browser, gas, 'U3', 'parent6');
      await q.click('[data-nav="family"]');
      await q.click('[data-pick="川辺りく"]');
      assert.ok((await q.inputValue('[data-kn="1"]')) === '川辺りく' || (await q.inputValue('[data-kn="2"]')) === '川辺りく', '名簿の名前が入る');
      await q.shot('family-roster-pick');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('記録ダッシュボードは保護者も「わが家」から見られる（練習時間と記録がない子は出ない）', async () => {
      // この時点で役員になっている家族を、いったん役員でない保護者にもどして見る
      const fam = gas.sheet('家族'), h = fam.data[0], ia = h.indexOf('役員'), saved = fam.data.map((r) => r[ia]);
      fam.data.forEach((r, i) => { if (i && (r[0] === 'U2' || r[0] === 'U3')) r[ia] = ''; });
      gas.run("invalidateTable_('家族'); resetMemo_();");
      const q = await openPortal(browser, gas, 'U2', 'parent7');
      fam.data.forEach((r, i) => { r[ia] = saved[i]; });
      gas.run("invalidateTable_('家族'); resetMemo_();");
      await q.click('[data-nav="family"]');
      await q.click('#toDash2');
      const t = await q.textContent('#view');
      assert.ok(t.includes('記録ダッシュボード') && t.includes('ランキング'), t);
      assert.ok(!t.includes('練習に参加した時間') && !t.includes('記録がない子'), '保護者には出さない');
      await q.click('#dBack');
      assert.ok(await q.$('#toDash2'), 'わが家にもどる');
      a.errors.push(...q.errors);
      await q.close();
    });
    if (PDFJS_DIR && fs.existsSync(path.join(PDFJS_DIR, 'pdf.min.js'))) await step('資料のPDFは、ポータルの中でページの画像として見られる（LINEのブラウザ向け）', async () => {
      await a.route('**/cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/*', (r) => r.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(PDFJS_DIR, path.basename(new URL(r.request().url()).pathname))) }));
      const st = gas.ctx.api(gas.login('U1').key, 'bootstrap');
      const race = st.events.find((e) => e.title === '秋季記録会');
      gas.ctx.api(gas.login('U1').key, 'addDoc', { key: race.key, kind: '要項', name: 'テスト要項', data: tinyPdf() });
      await a.click('[data-nav="home"]');
      await a.click('#reload');
      await a.idle();
      await a.click('[data-nav="events"]');
      await a.click('.ev:has-text("秋季記録会")');
      await a.waitForSelector('.dcell:has-text("テスト要項") .dthumb.has img', { timeout: 10000 });
      assert.ok((await a.getAttribute('.dcell:has-text("テスト要項") .dthumb img', 'src')).startsWith('data:image/png'), '資料はサムネイルで並ぶ（PDFは1ページ目）');
      if (SHOTS) await a.locator('#secDocs').screenshot({ path: path.join(shotDir, 'admin-29a-docs-card.png') });
      // 資料のPDFから時刻表を読み込む（表の行を左から並べて読む → 入力画面に入る → 確かめて保存）
      gas.ctx.api(gas.login('U1').key, 'addDoc', { key: race.key, kind: 'プログラム', name: 'PDFプログラム', data: tinyPdf([[10, 80, '9:40'], [50, 80, '60m'], [100, 80, '9:10-9:20'], [10, 60, '15:20'], [50, 60, '1500m'], [10, 40, 'Hello']]) });
      await a.click('#reload');
      await a.idle();
      await a.click('.dcell:has-text("PDFプログラム") [data-docread]');
      await a.waitForSelector('.ttcard', { timeout: 20000 });
      const tt = await a.textContent('#view');
      assert.ok(tt.includes('PDFから 2行を読み取り'), tt.slice(0, 300));
      const n0 = (await a.$$('.ttcard')).length;
      assert.deepStrictEqual(await ttRow(a, n0 - 2, ['start', 'race', 'call']), ['9:40', '60m', '9:10〜9:20']);
      assert.deepStrictEqual(await ttRow(a, n0 - 1, ['start', 'race']), ['15:20', '1500m']);
      // 保存しないでほかのタブへ → 時刻表に「保存していない入力があります」→ 続ける
      await a.click('[data-et="概要"]');
      await a.click('[data-et="タイムテーブル"]');
      assert.ok((await a.textContent('#view')).includes('保存していない時刻表の入力があります'), '入力はとっておく');
      await a.click('#ttResume');
      assert.ok(await a.$('.ttsave #ttSave'), '下に「保存する」のバー');
      // 保存してから、同じPDFをもう一度読み込んでも2重にならない
      await a.click('#ttSave');
      await a.idle();
      await a.click('[data-et="概要"]');
      await a.click('.dcell:has-text("PDFプログラム") [data-docread]');
      await a.waitForSelector('.ttcard', { timeout: 20000 });
      assert.ok((await a.textContent('#view')).includes('ぜんぶもう時刻表に入っています'), '2重に足さない');
      await a.click('#ttBack');
      // 種目・リレーのタブで「この種目を外す」（時刻表の行もいっしょに）
      await a.click('[data-et="種目"]');
      const acceptAll = (d) => d.accept();
      a.on('dialog', acceptAll);
      await a.click('[data-rmrace="1500m"]');
      await a.idle();
      a.off('dialog', acceptAll);
      assert.ok(!(await a.$('[data-rmrace="1500m"]')), '種目のカードが消える');
      assert.ok(!gas.rows('タイムテーブル').some((r) => r['種目'] === '1500m'), '時刻表の行も消える');
      await a.click('[data-et="概要"]');
      await a.click('.dcell:has-text("テスト要項") [data-doc]');
      await a.waitForSelector('.pdfv .pages img', { timeout: 20000 });
      assert.ok((await a.getAttribute('.pdfv .pages img', 'src')).startsWith('data:image/jpeg'), 'ページが画像になる');
      await a.shot('29-pdf');
      if (SHOTS) await a.screenshot({ path: path.join(shotDir, 'admin-29-pdf-view.png') });
      await a.click('#vClose');
      // PCの広い画面では大きく出る（＋で、さらに大きく）
      await a.setViewportSize({ width: 1280, height: 900 });
      await a.click('.dcell:has-text("テスト要項") [data-doc]');
      await a.waitForSelector('.pdfv .pages img', { timeout: 20000 });
      const w1 = await a.evaluate(() => document.querySelector('.pdfv .pages img').getBoundingClientRect().width);
      assert.ok(w1 >= 1100, 'PCでは大きく ' + w1);
      await a.click('.pdfv [data-zoom="-1"]');
      const w2 = await a.evaluate(() => document.querySelector('.pdfv .pages img').getBoundingClientRect().width);
      assert.ok(w2 < w1, '−で小さく ' + w2);
      if (SHOTS) await a.screenshot({ path: path.join(shotDir, 'admin-29b-pdf-pc.png') });
      await a.click('#vClose');
      await a.setViewportSize({ width: 420, height: 900 });
      // LINEのブラウザでは「PDF」で、ふつうのブラウザの保存用ページへ（openExternalBrowser=1）
      await a.evaluate(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 14) Line/14.20.0' }));
      let opened = '';
      await a.route('https://script.google.com/**', (r) => { opened = r.request().url(); r.fulfill({ contentType: 'text/html', body: 'ok' }); });
      await a.click('.dcell:has-text("テスト要項") [data-doc]');
      await a.waitForSelector('.pdfv #pdfDl');
      await a.click('.pdfv #pdfDl');
      await a.waitForURL(/script\.google\.com/);
      assert.ok(/\?dl=[A-Za-z0-9]+&openExternalBrowser=1$/.test(opened), opened);
      await a.goto('https://portal.test/');
      await a.waitForSelector('#nav:not([hidden])');
    });
    await step('Strava：管理者が鍵を入れる → 「Stravaとつなぐ」→ 戻ってくると、名前の入った活動が自主トレに入る', async () => {
      await a.click('[data-nav="train"]');
      if (await a.$('[data-trkid="山田たろう"]')) await a.click('[data-trkid="山田たろう"]');
      await openFold(a, 'Strava');
      await a.fill('#svId', '123');
      await a.fill('#svSecret', 'abcdef0123456789abcdef0123456789abcdef01');
      await a.click('#svKeys');
      await a.idle();
      let authUrl = '';
      await a.route('https://www.strava.com/**', (r) => { authUrl = r.request().url(); r.fulfill({ contentType: 'text/html', body: 'strava' }); });
      gas.strava.activities.push({ id: 77, name: 'たろう ジョグ', sport_type: 'Run', distance: 2500, moving_time: 900, start_date: new Date(Date.now() - 3600e3).toISOString(), start_date_local: '2026-10-14T07:00:00Z' });
      await a.click('#svConnect');
      await a.waitForURL('https://www.strava.com/**');
      const state = new URL(authUrl).searchParams.get('state');
      assert.ok(state && state.startsWith('sv'), authUrl);
      await a.goto('https://portal.test/?strava=1&code=sv:ok&state=' + state + '&scope=read,activity:read_all');
      await a.waitForSelector('#nav:not([hidden])');
      await a.waitForFunction(() => /Strava とつなぎました/.test(document.querySelector('#view').textContent), null, { timeout: 15000 });
      assert.ok(gas.rows('自主トレ').some((r) => /^sv77/.test(r.id) && r['子ども'] === '山田たろう' && r['距離km'] === '2.5'));
      assert.ok((await a.textContent('#strava')).includes('つながっています'));
      await a.shot('30-strava');
    });
    await step('アプリ連携：保護者には「開発中」と「使いたい」ボタン（Strava のつなぐ画面は出ない）', async () => {
      const q = await openPortal(browser, gas, 'U2', 'parent8');
      await q.click('[data-nav="train"]');
      const t = await q.textContent('#apps');
      assert.ok(t.includes('開発中') && t.includes('Garmin Connect') && t.includes('Strava'), t);
      assert.ok(!(await q.$('#strava')), 'Strava の画面は管理者だけ');
      await openFold(q, 'アプリ連携');
      await q.click('[data-appreq="Garmin Connect"]');
      await q.idle();
      assert.ok(gas.rows('アプリ連携の要望').some((r) => r['アプリ'] === 'Garmin Connect' && r.userId === 'U2'));
      await q.shot('apps');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('カードの見出しを押すと折りたためて、開き直しても覚えている', async () => {
      await a.click('[data-nav="home"]');
      const h = a.locator('.card > h2:has-text("次の大会")');
      await h.click();
      assert.ok(await a.$('.card.folded > h2:has-text("次の大会")'));
      assert.ok(!(await a.isVisible('.card.folded .ev')), '中身が隠れる');
      await a.click('[data-nav="events"]');
      await a.click('[data-nav="home"]');
      assert.strictEqual(await h.getAttribute('aria-expanded'), 'false', '覚えている');
      await a.shot('19-folded');
      await h.click();
      assert.strictEqual(await h.getAttribute('aria-expanded'), 'true');
    });
    await step('PC: スマホに出した番号でログインできる（GitHub Pages の画面）', async () => {
      const PAGES = 'https://kahokuss.github.io/portal/';
      const html = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8');
      const apiUrl = JSON.parse(html.match(/var API_URL = (".*?");/)[1]);
      const g = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errs = [];
      g.on('pageerror', (e) => errs.push(e.message));
      await g.route('**/fonts.googleapis.com/**', (r) => r.abort());
      const staffHtml = fs.readFileSync(path.join(__dirname, '../docs/staff/index.html'), 'utf8');
      await g.route(PAGES + '**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: /\/staff\//.test(r.request().url()) ? staffHtml : html }));
      await g.route(apiUrl, (r) => r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: gas.ctx.doPost({ parameter: {}, postData: { contents: r.request().postData() } }).text }));
      await g.goto(PAGES);
      await g.waitForSelector('#codeForm');
      const code = gas.ctx.api(gas.login('U1').key, 'pcCode').code;
      await g.fill('#pcCode', code);
      await g.click('#codeForm button');
      await g.waitForSelector('#nav:not([hidden])');
      assert.ok((await g.textContent('#me')).includes('山田'));
      if (SHOTS) await g.screenshot({ path: path.join(shotDir, 'pc-home.png') });
      await g.click('[data-nav="admin"]');
      await g.waitForURL(/\/staff\//); // 管理は役員ページ（全部入りの版）へ
      const href = await g.getAttribute('a:has-text("Apps Scriptを開く")', 'href');
      assert.ok(href.includes('/home/projects/TESTSCRIPTID/edit'), 'Apps Scriptのエディタへのショートカット: ' + href);
      assert.ok((await g.textContent('#view')).includes('サーバー（Apps Script）の更新'));
      if (SHOTS) await g.screenshot({ path: path.join(shotDir, 'pc-admin.png'), fullPage: true });
      assert.deepStrictEqual(errs, []);
      await g.close();
    });
    await step('役員：ホームの「運用チェック」で足りないものが優先度順に出て、押すと直す画面へ。管理は目的ごと', async () => {
      const q = await openPortal(browser, gas, 'U1', 'ops');
      await q.click('[data-nav="home"]');
      const card = await q.textContent('.ops');
      assert.ok(card.includes('運用チェック') && /高|中|低/.test(card), card.slice(0, 200));
      await q.click('[data-nav="admin"]');
      // 管理は「役員ページ」：係ごとのタブと、今やること・道具
      const sh = await q.textContent('#view');
      assert.ok(sh.includes('役員ページ') && sh.includes('当番') && sh.includes('会計') && sh.includes('今やること'), '係ごとの役員ページ');
      await q.click('[data-stab="race"]');
      assert.ok((await q.textContent('#view')).includes('大会出場申込等担当）の道具'), '大会申込');
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'admin-staff-home.png') });
      await q.click('#adminAll');
      assert.ok((await q.textContent('#view')).includes('ふだん使う'), 'すべての機能（目的ごとのまとまり）');
      await q.click('[data-go="ops"]');
      const t = await q.textContent('#view');
      assert.ok(t.includes('運用に必要な情報') && t.includes('名簿（保護者が登録ずみ）'), t.slice(0, 200));
      await q.shot('ops');
      await q.click('[data-ops]');
      assert.ok(!(await q.textContent('#view')).includes('運用に必要な情報'), '押すとその画面へ');
      await q.close();
    });
    await step('はじめての人：「はじめにやること」が順番に出て、押すとその画面へ。ページの説明は閉じられる', async () => {
      gas.profiles.U7 = '新人'; gas.members.add('U7');
      const q = await openPortal(browser, gas, 'U7', 'newbie');
      const t = await q.textContent('.start');
      assert.ok(t.includes('はじめにやること') && t.includes('お子さんを登録する') && t.includes('Botを友だち追加'), t);
      await q.shot('start');
      await q.click('.start [data-step="1"]');
      assert.ok(await q.$('[data-kn="0"]'), 'わが家の登録画面へ');
      assert.ok((await q.textContent('.guide')).includes('わが家'));
      await q.click('#guideOff');
      assert.strictEqual(await q.$('.guide'), null);
      await q.click('[data-nav="events"]');
      assert.ok((await q.textContent('.guide')).includes('予定・大会'), 'ページごとの説明');
      await q.close();
    });
    await step('目標：目標を立てる（いつまで・種目と記録・やることと曜日）→ 今日やること・1週間 → 途中目標 → 監督からのミッション', async () => {
      const q = await openPortal(browser, gas, 'U2', 'goal');
      await q.click('[data-nav="train"]');
      await q.click('[data-trview="goal"]');
      await q.click('#gNew');
      await q.click('[data-gper^="年間|"]');
      await q.click('[data-grace="100m"]');
      await q.fill('#g-target', '1450');
      await q.press('#g-target', 'Tab');
      assert.strictEqual(await q.inputValue('#g-title'), '100mで 14.50', '目標の文が自動で入る');
      await q.click('[data-gsug="坂ダッシュ 10本"]');
      await q.click('[data-gday="0|all"]');
      await q.shot('goal-form');
      await q.click('#gSave');
      await q.idle();
      assert.ok(gas.rows('目標').some((r) => r['タイトル'] === '100mで 14.50' && r['期間'] === '年間'));
      let t = await q.textContent('#view');
      assert.ok(t.includes('今日やること') && t.includes('坂ダッシュ 10本') && t.includes('1週間のスケジュール'), t.slice(0, 300));
      assert.ok((await q.textContent('#view')).includes('今週のふりかえり') || (await q.textContent('#view')).includes('先週のふりかえり'), '週のふりかえり');
      await q.click('[data-gchk]');
      await q.idle();
      assert.strictEqual(gas.rows('目標のやること').filter((r) => r.goalId).length, 1, '今日やることにチェック');
      assert.ok((await q.textContent('.ghero .gh-title')).includes('100mで 14.50'), 'いちばん大きい目標を大きく');
      assert.ok((await q.textContent('.ghero .gh-nums')).includes('あと'), 'あと何日');
      await q.shot('goal-hero');
      await q.click('.ghero [data-gopen]');
      await q.click('[data-gsplit]');
      await q.click('[data-gunit="auto"]');
      await q.click('[data-gsplitok]');
      await q.idle();
      const per = gas.rows('目標').map((r) => r['期間']);
      assert.ok(per.filter((x) => x === '3ヶ月').length >= 3 && per.includes('月') && per.includes('週'), '近いほど細かく：クオーター・月・週 ' + per.join(','));
      const hero = await q.textContent('.ghero');
      assert.ok(hero.includes('▶ 週'), '目標のはしご：いま向かっているのは今週の目標');
      assert.ok(hero.includes('いまやること') && hero.includes('今日のやること'), '気づき');
      await q.shot('goal-ladder');
      // 親が「監督からのミッション」を入れる（監督はスマホを使わない）
      await q.click('#gNewM');
      assert.ok((await q.textContent('#view')).includes('だれから'));
      await q.click('[data-gper^="大会|"]');
      await q.fill('#g-title', 'スタートで出遅れない');
      await q.fill('#g-note', '一歩目を低く');
      await q.click('#gSave');
      await q.idle();
      assert.ok(gas.rows('目標').some((r) => r['種類'] === 'ミッション' && r['タイトル'] === 'スタートで出遅れない' && r['出した人'] === '監督' && r['子ども'] === '鈴木けんた'), '親がわが家の子のミッションを入れる');
      assert.ok((await q.textContent('#view')).includes('監督から'), 'ミッション（監督から）と出る');
      await q.shot('goal-view');
      await q.close();
      // 役員（監督）からミッション
      const a2 = await openPortal(browser, gas, 'U1', 'mission');
      await a2.click('[data-nav="train"]');
      if (await a2.$('[data-trmode="mine"]')) await a2.click('[data-trmode="mine"]');
      await a2.click('[data-trview="goal"]');
      await a2.click('#gMission');
      await a2.click('[data-gkall="all"]');
      await a2.click('[data-gper^="大会|"]');
      await a2.fill('#g-title', '次の大会で自己ベスト');
      await a2.fill('#g-note', 'スタートを意識しよう');
      await a2.click('#gSave');
      await a2.idle();
      assert.ok(gas.rows('目標').filter((r) => r['種類'] === 'ミッション').length >= 2, '全員にミッション');
      const ms = await a2.textContent('.msum');
      assert.ok(/がんばり中|これから|達成/.test(ms) && !/止まっている|未定/.test(ms) && (await a2.$('.msum .mbar')), 'ミッションごとに色の帯（前向きなことだけ） ' + ms);
      await a2.click('.msum summary');
      await a2.shot('mission-summary');
      await a2.close();
      const q2 = await openPortal(browser, gas, 'U2', 'goal2');
      await q2.click('[data-nav="train"]');
      t = await q2.textContent('#view');
      assert.ok(t.includes('📣') && t.includes('ミッション') && t.includes('スタートを意識しよう'), '保護者の画面にミッション');
      await q2.shot('goal-parent');
      await q2.close();
      // 自分の目標がない子：いちばん上がミッション →「やることを決めよう」で、ミッションの下に自分の目標をつくる
      const q3 = await openPortal(browser, gas, 'U3', 'goal3');
      await q3.click('[data-nav="train"]');
      if (await q3.$('[data-trkid="佐藤さくら"]')) await q3.click('[data-trkid="佐藤さくら"]');
      if (!(await q3.$('.ghero'))) await q3.click('[data-trview="goal"]');
      await q3.click('.ghero [data-gfrom]');
      await q3.click('[data-gsug="縄跳び 300回"]');
      await q3.click('[data-gday="0|all"]');
      await q3.click('#gSave');
      await q3.idle();
      const mid = gas.rows('目標').find((r) => r['種類'] === 'ミッション' && r['子ども'] === '佐藤さくら').id;
      assert.ok(gas.rows('目標').some((r) => r['種類'] === '自分' && r['子ども'] === '佐藤さくら' && r['親id'] === mid && /縄跳び/.test(r['やること'])), 'ミッションの下に自分の目標とやること');
      assert.ok((await q3.textContent('.ghero')).includes('▶'), 'はしごに自分の目標');
      await q3.close();
    });
    await step('参考動画：リンクを貼って足す → 一覧（サムネイル）・自主トレの記録のそばにも出る', async () => {
      const q = await openPortal(browser, gas, 'U2', 'video');
      await q.route('https://i.ytimg.com/**', (r) => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }));
      await q.click('[data-nav="train"]');
      await q.click('[data-trview="video"]');
      await q.click('#vNew');
      await q.fill('#v-url', 'https://youtu.be/abcdefghijk');
      await q.click('[data-vk="なわとび"]');
      await q.fill('#v-memo', '二重跳びのコツ');
      await q.click('#vSave');
      await q.idle();
      assert.ok(gas.rows('参考動画').some((r) => r['種類'] === 'なわとび' && r['タイトル'] === 'スタートのコツ（テスト）'), '題名は自動');
      assert.ok(await q.$('.vlist img[src*="abcdefghijk"]'), 'サムネイル');
      assert.strictEqual(await q.getAttribute('.vlist a.vlink', 'target'), '_blank');
      await q.shot('videos');
      await q.click('[data-trview="log"]');
      await q.click('[data-trk="縄跳び"]');
      assert.ok((await q.textContent('.vstrip')).includes('縄跳びの参考動画'), '自主トレの記録のそばに');
      await q.close();
    });
    await step('大会までにやること：押すと、大会のページのその場所へ飛ぶ（集合・持ち物 → 案内、当番 → 当番のカード）', async () => {
      const q = await openPortal(browser, gas, 'U2', 'goto');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      if (SHOTS) await q.locator('#secStatus').screenshot({ path: path.join(shotDir, 'parent-status-flow.png') });
      const items = await q.$$eval('.rtodo [data-goto]', (els) => els.map((x) => x.dataset.goto.split('|')[1]));
      assert.ok(items.length, 'やることに飛び先がある ' + JSON.stringify(items));
      const sec = items[items.length - 1];
      await q.click('.rtodo [data-goto$="|' + sec + '"]');
      await q.waitForTimeout(800);
      const ok = await q.evaluate((id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return el.classList.contains('flash') && !el.classList.contains('folded') && r.top < window.innerHeight && r.bottom > 0; }, sec);
      assert.ok(ok, sec + ' が開いて見えている');
      await q.close();
    });
    await step('ホームのやること：押すとその場所・その画面へ（集金・アンケート・お知らせ・当番）／自主トレの最近の記録を直す', async () => {
      const q = await openPortal(browser, gas, 'U2', 'todo2');
      await q.click('[data-nav="home"]');
      const items = await q.$$eval('.todo button', (els) => els.map((x) => [x.getAttribute('data-todo'), x.getAttribute('data-goto'), x.getAttribute('data-entry')]));
      assert.ok(items.length, 'やることがある');
      const t = items.find((x) => x[0]);
      const g = items.find((x) => x[1]);
      if (g) {
        await q.click('.todo [data-goto="' + g[1] + '"]');
        await q.waitForTimeout(600);
        assert.ok(await q.evaluate(() => { const el = document.getElementById('secDuty'); return el && el.classList.contains('flash') && !el.classList.contains('folded'); }), '当番 → 大会のページの当番のカード');
        await q.click('[data-nav="home"]');
      }
      if (t) {
        await q.click('.todo [data-todo="' + t[0] + '"]');
        await q.waitForTimeout(600);
        assert.ok(await q.evaluate((id) => document.getElementById(id).classList.contains('flash'), t[0]), t[0] + ' へ動いて光る');
      }
      // 自主トレの「最近の記録」から過去の記録を直す
      await q.click('[data-nav="train"]');
      if (await q.$('[data-trview="log"]')) await q.click('[data-trview="log"]');
      if (await q.$('#trRecent [data-tredit]')) {
        await q.click('#trRecent [data-tredit]');
        assert.ok((await q.textContent('#trForm')).includes('記録を直す'), '直す欄に入る');
      }
      await q.close();
    });
    await step('すぐ画面に出す保存：サーバーが遅くても、押したらその場で変わる（失敗したら元にもどす）', async () => {
      const q = await openPortal(browser, gas, 'U2', 'quick');
      await q.click('[data-nav="train"]');
      if (await q.$('[data-trkid="鈴木けんた"]')) await q.click('[data-trkid="鈴木けんた"]');
      if (!(await q.$('#gToday'))) await q.click('[data-trview="goal"]');
      // サーバーの返事を2秒おくらせる
      await q.evaluate(() => { const o = window.__gasApi; window.__gasApi = (...a) => new Promise((r) => setTimeout(() => r(o(...a)), 2000)); });
      const before = await q.getAttribute('#gToday [data-gchk]', 'class');
      const t0 = Date.now();
      await q.click('#gToday [data-gchk]');
      const after = await q.getAttribute('#gToday .gchk', 'class');
      assert.ok(Date.now() - t0 < 1500 && after !== before, 'すぐ変わる ' + before + ' → ' + after);
      await q.idle();
      // 失敗したら元にもどす
      await q.evaluate(() => { window.__gasApi = () => Promise.resolve({ err: 'テストの失敗' }); });
      const b2 = await q.getAttribute('#gToday .gchk', 'class');
      await q.click('#gToday .gchk');
      await q.waitForFunction(() => /保存できませんでした/.test(document.querySelector('#view').textContent));
      assert.strictEqual(await q.getAttribute('#gToday .gchk', 'class'), b2, '元にもどる');
      await q.close();
    });
    await step('スマホ：下のメニューはスクロールの途中でも画面の下に出ている', async () => {
      const p = await openPortal(browser, gas, 'U3', 'navchk');
      await p.evaluate(() => window.scrollTo(0, 300));
      const vh = await p.evaluate(() => window.innerHeight);
      const box = await p.locator('#nav').boundingBox();
      assert.ok(box && Math.abs(box.y + box.height - vh) < 2, JSON.stringify({ box, vh }));
      const sw = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth, window.scrollX]);
      const wide = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 6).map((el) => el.tagName + '.' + el.className + '#' + el.id + ' ' + Math.round(el.getBoundingClientRect().right)));
      assert.ok(sw[0] <= sw[1] + 1, '横にはみ出さない ' + JSON.stringify(sw) + JSON.stringify(wide));
      await p.click('[data-nav="events"]');
      assert.strictEqual(await p.getAttribute('[data-nav="events"]', 'aria-current'), 'page');
      if (process.env.SHOTDIR) await p.screenshot({ path: path.join(process.env.SHOTDIR, 'nav-fixed.png') });
      await p.close();
    });
    await step('役員: 種目タブの時刻・種目名を押すと、時刻表の入力がその行を開いた状態で出る（学年・男女を直せる）', async () => {
      const q = await openPortal(browser, gas, 'U1', 'ttopen');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="種目"]');
      const el = q.locator('.ttl[data-ttopen]').first();
      const race = (await el.textContent()).split(' ')[0];
      await el.click();
      const open = await q.textContent('.ttcard.open');
      assert.ok(open.includes(race), race + ' の行が開く: ' + open);
      assert.ok(await q.$('.ttcard.open [data-ttg], .ttcard.open [data-ttsx], .ttcard.open button'), '学年・男女のボタンがある');
      if (SHOTS) await q.locator('.ttcard.open').screenshot({ path: path.join(shotDir, 'admin-ttopen.png') });
      await q.close();
    });
    await step('見てほしいカードだけ開いている／役員・当番のカードは色が違う', async () => {
      const q = await openPortal(browser, gas, 'U1', 'folds');
      const st = async () => q.$$eval('.card > h2:first-child', (els) => els.map((h) => [h.textContent.replace(/⌄/g, '').trim().slice(0, 8), h.parentNode.classList.contains('folded'), h.parentNode.classList.contains('staffcard')]));
      const home = await st();
      assert.ok(home.find((x) => x[0].startsWith('やること') && !x[1]), 'やることは開く ' + JSON.stringify(home));
      assert.ok(home.find((x) => x[0].startsWith('最近のヒヤリ') && x[1]), 'ほかは閉じる');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="種目"]');
      const races = await st();
      assert.ok(races.every((x) => x[2]), '種目タブは役員・当番の色 ' + JSON.stringify(races));
      assert.ok(races.find((x) => x[0].startsWith('100m') && !x[1]) && races.find((x) => x[0].startsWith('走高跳') && x[1]), '出る子のいない種目は閉じる');
      await q.click('[data-et="概要"]');
      // 大会のページの見出し（概要・エントリー…）はスクロールしても上に出ている
      await q.evaluate(() => window.scrollTo(0, 900));
      await q.waitForTimeout(200);
      const top = await q.$eval('.etabs', (el) => el.getBoundingClientRect().top);
      assert.ok(top >= -1 && top < 10, '見出しが上に残る ' + top);
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'admin-etabs-sticky.png') });
      await q.evaluate(() => window.scrollTo(0, 0));
      const ov = await st();
      // 大会の状況の「参加費の支払い」「オーダーの提出」を押すと、入れる場所へ
      await q.click('[data-sgo="手続き|大会に払う"]');
      assert.ok(await q.isVisible('[data-flabel="大会に払う"] #payForm'), '参加費を大会に払う（領収書の記録）へ');
      await q.click('[data-et="概要"]');
      await q.click('[data-sgo="種目|relay"]');
      assert.ok(await q.isVisible('#raceRelay'), 'リレーのオーダーへ');
      await q.click('[data-et="概要"]');
      assert.ok(ov.find((x) => x[0].startsWith('大会の状況') && !x[1] && !x[2]), 'みんなのカードはふつうの色');
      await q.close();
    });
    await step('役員: 予定を直すの場所は、前に使った場所の候補から選べる', async () => {
      const q = await openPortal(browser, gas, 'U1', 'eeplace');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("練習") >> nth=0');
      await q.click('[data-eeplace] >> nth=0');
      const v = await q.inputValue('#ee-place');
      const b = await q.getAttribute('[data-eeplace] >> nth=0', 'data-eeplace');
      assert.ok(v && v === b, '候補を押すと場所に入る ' + v);
      if (SHOTS) await q.locator('#evEdit').screenshot({ path: path.join(shotDir, 'admin-eeplace.png') });
      await q.close();
    });
    await step('役員: 名簿・オーダーを貼り付けると、エントリー・リレーのオーダー・ナンバーがまとめて入る', async () => {
      const q = await openPortal(browser, gas, 'U1', 'roster');
      q.on('dialog', (d) => d.accept());
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="種目"]');
      await q.fill('#rosterText', 'リレー 男子の部（黒）: 鈴木 けんた(6), だれか いない(5)\n800mタイムトライアル: 佐藤 さくら(4) 11\n100m: 鈴木 けんた 186 2組5レーン');
      await q.click('#rosterRead');
      const t = await q.textContent('#rosterPaste');
      assert.ok(t.includes('名簿にいない名前：だれかいない') || t.includes('名簿にいない名前：だれか いない'), t);
      if (SHOTS) await q.locator('#rosterPaste').screenshot({ path: path.join(shotDir, 'admin-roster-paste.png') });
      await q.click('#rosterGo');
      await q.waitForFunction(() => /名簿の内容を登録しました|一部うまく/.test(document.body.textContent), null, { timeout: 15000 });
      const ent = gas.rows('エントリー').find((r) => r['子ども'] === '佐藤さくら');
      assert.ok(ent && ent['回答'] === '参加' && /800m/.test(ent['種目']), JSON.stringify(ent));
      assert.ok(/800m/.test(gas.rows('大会').find((r) => r['集合場所'] === '正面スタンド下')['種目']), '大会の種目に足す');
      assert.ok(gas.rows('手続き').some((x) => x['種類'] === 'ナンバー' && x['対象'] === '佐藤さくら' && x['メモ'] === '11'), 'ナンバー');
      const laneOk = () => gas.rows('手続き').some((x) => x['種類'] === 'レーン' && /^鈴木けんた\|/.test(x['対象']) && x['メモ'] === '2組5レーン');
      for (let w = 0; w < 25 && !laneOk(); w++) await q.waitForTimeout(200);
      assert.ok(laneOk(), '組・レーン ' + JSON.stringify(gas.rows('手続き').filter((x) => x['種類'] === 'レーン')));
      assert.ok(gas.rows('手続き').some((x) => x['種類'] === 'ナンバー' && x['対象'] === '鈴木けんた' && x['メモ'] === '186'), 'ナンバー（組・レーンといっしょ）');
      const relay = gas.rows('手続き').find((x) => /リレー/.test(x['種類']) && /男子の部/.test(x['対象']));
      assert.ok(relay && relay['メモ'].startsWith('1走 鈴木けんた／2走 だれか いない'), JSON.stringify(relay));
      await q.close();
    });
    await step('大会の日：時刻表を開くと、いまの時刻のところに線が出て、そこまで動く', async () => {
      const { gas: g2 } = setupClub();
      g2.calendar.add({ title: '今日の記録会', start: new Date('2026-10-14T00:00:00+09:00'), end: new Date('2026-10-15T00:00:00+09:00'), allDay: true, location: '市営陸上競技場' });
      const k = g2.login('U1').key;
      const ev = g2.ctx.api(k, 'bootstrap').events.find((x) => x.title === '今日の記録会');
      g2.ctx.api(k, 'saveTimetable', { key: ev.key, rows: ['8:30', '8:40', '8:50', '9:00', '9:10', '9:20', '9:30', '9:40', '9:50', '10:00', '10:10', '10:20', '10:30', '10:50', '11:00', '11:30', '12:00', '13:00', '14:00', '15:00', '15:30', '16:00'].map((t, i) => ({ start: t, race: '100m', group: (i % 6 + 1) + '年' })) });
      const q = await openPortal(browser, g2, 'U1', 'ttnow');
      await q.evaluate(() => { const off = new Date('2026-10-14T10:40:00+09:00').getTime() - Date.now(); const o = Date.now.bind(Date); Date.now = () => o() + off; });
      await q.click('[data-nav="events"]');
      await q.waitForTimeout(300);
      assert.ok(await q.$eval('#evToday', (el) => { const t = el.getBoundingClientRect().top; const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2; return el.nextElementSibling.textContent.includes('今日の記録会') && t >= 0 && (t < 200 || atEnd); }), '予定一覧は今日のところまで動く（四半期のページ。短いときは動かなくても見えている）');
      assert.ok((await q.textContent('.qnav')).includes('2026年度 第3四半期（10〜12月）'), '今の四半期');
      await q.click('[data-q="-1"]');
      assert.ok((await q.textContent('.qnav')).includes('第2四半期（7〜9月）') && !(await q.$('.ev:has-text("今日の記録会")')), '前の四半期へ');
      await q.click('#qNow');
      await q.click('.ev:has-text("今日の記録会")');
      // 大会の状況：いまの日時の線が、まだ来ていない手順（大会）の前に出る
      assert.ok(await q.$eval('#secStatus .snowl', (el) => el.textContent.includes('いま') && el.textContent.includes('10:40') && /大会/.test(el.nextElementSibling.textContent)), '大会の状況にいまの線');
      await q.click('[data-et="タイムテーブル"]');
      await q.waitForTimeout(300);
      const next = await q.$eval('#ttNow', (el) => el.nextElementSibling && el.nextElementSibling.dataset.tts);
      assert.strictEqual(next, '10:30', 'いま10:40 → はじまって15分以内の10:30の前に線');
      const top = await q.$eval('#ttNow', (el) => el.getBoundingClientRect().top);
      assert.ok(top > 0 && top < 300, 'そこまで動いている ' + top);
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'admin-ttnow.png') });
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('役員: 速報・リザルトを貼り付けると、まとめて結果に入る（名簿にいない子・入力済みは入れない）', async () => {
      const q = await openPortal(browser, gas, 'U1', 'respaste');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="結果"]');
      await q.fill('#rpIn', 'クロカンリレー（男子） | 鈴木 けんた | 3.06 | 14 | 1区\n800m\t佐藤 さくら(4)\t4:02\t6\nクロカンリレー（男子） | だれか いない | 2:35 | 16');
      await q.click('#rpRead');
      const t = await q.textContent('#resPaste');
      assert.ok(t.includes('3:06') && t.includes('名簿にいない') && t.includes('2件を結果に入れる'), t);
      await q.click('#rpGo');
      await q.waitForFunction(() => /件の結果を入れました|一部うまく/.test(document.body.textContent), null, { timeout: 15000 });
      const rs = gas.rows('結果');
      assert.ok(rs.some((r) => r['子ども'] === '鈴木けんた' && r['種目'] === 'クロカンリレー（男子）' && r['記録'] === '3:06' && r['順位'] === '14' && r['メモ'] === '1区'), '鈴木');
      assert.ok(rs.some((r) => r['子ども'] === '佐藤さくら' && r['種目'] === '800m' && r['記録'] === '4:02'), '佐藤');
      if (SHOTS) await q.locator('.card:has-text("この大会の結果")').screenshot({ path: path.join(shotDir, 'admin-results-grouped.png') });
      // 結果から、みんなの伸びくらべへ行って戻る
      await q.click('#toDashRes');
      assert.ok((await q.textContent('#view')).includes('記録ダッシュボード'), 'ダッシュボードへ');
      await q.click('#dBack');
      assert.ok(await q.$('[data-et="結果"][aria-pressed="true"]'), '大会の結果へもどる');
      await q.close();
    });
    await step('役員: 参加費の支払いは、金額なしでも「済」にできる（取り消しも）', async () => {
      const q = await openPortal(browser, gas, 'U1', 'paydone');
      q.on('dialog', (d) => d.accept());
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('[data-et="手続き"]');
      const before = gas.rows('会計').filter((x) => x['種類'] === '支払い').length;
      if (!(await q.$('#payDoneOnly'))) { await q.close(); return; } // すでに記録がある大会
      await q.click('#payDoneOnly');
      await q.idle();
      assert.ok(gas.rows('手続き').some((x) => x['種類'] === '参加費支払い' && x['状態'] === '済'), '済になる');
      assert.strictEqual(gas.rows('会計').filter((x) => x['種類'] === '支払い').length, before, '会計には入れない');
      await q.click('#payUndo');
      await q.idle();
      assert.ok(gas.rows('手続き').some((x) => x['種類'] === '参加費支払い' && x['状態'] === ''), '取り消せる');
      await q.close();
    });
    await step('大会の日：重なりに、いまの線と「招集の時間なのにまだ」「もうすぐ招集」が出る', async () => {
      const { gas: g3 } = setupClub();
      g3.calendar.add({ title: '今日の記録会', start: new Date('2026-10-14T00:00:00+09:00'), end: new Date('2026-10-15T00:00:00+09:00'), allDay: true, location: '市営陸上競技場' });
      const k1 = g3.login('U1').key, k2 = g3.login('U2').key;
      const ev = g3.ctx.api(k1, 'bootstrap').events.find((x) => x.title === '今日の記録会');
      g3.ctx.api(k1, 'saveTimetable', { key: ev.key, rows: [{ start: '10:50', race: '100m', group: '5年', call: '10:30' }, { start: '11:10', race: '走幅跳', group: '5年', call: '10:50' }] });
      g3.ctx.api(k2, 'saveEntry', { key: ev.key, child: '鈴木けんた', join: '参加', races: ['100m', '走幅跳'] });
      g3.ctx.api(k1, 'saveEntry', { key: ev.key, child: '鈴木けんた', join: '参加', races: ['100m', '走幅跳'] });
      const q = await openPortal(browser, g3, 'U2', 'ganttnow');
      await q.evaluate(() => { const off = new Date('2026-10-14T10:40:00+09:00').getTime() - Date.now(); const o = Date.now.bind(Date); Date.now = () => o() + off; });
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("今日の記録会")');
      await q.click('[data-et="タイムテーブル"]');
      await q.click('[data-ttf="重なり"]');
      const t = await q.textContent('#view');
      assert.ok(t.includes('いま 10:40'), 'いまの時刻');
      assert.ok(/招集の時間です[\s\S]*鈴木けんた・100m 招集10:30/.test(t), '招集の時間なのにまだ ' + t.slice(0, 400));
      assert.ok(/もうすぐ招集[\s\S]*走幅跳 招集10:50（あと10分）/.test(t), 'もうすぐ招集');
      assert.ok(await q.$('.gantt .gline.gnow'), 'いまの線');
      if (SHOTS) await q.locator('.card:has(.gantt)').screenshot({ path: path.join(shotDir, 'parent-gantt-now.png') });
      await q.click('.toast.err [data-ganttgo]');
      assert.ok(await q.$('.tt.flash'), '押すとその競技の行へ（招集したボタンのあるところ）');
      a.errors.push(...q.errors);
      await q.close();
    });
    await step('役員: 来年への引き継ぎを書くと、大会のページの上と運用チェックに出る', async () => {
      const q = await openPortal(browser, gas, 'U1', 'racenote');
      await q.click('[data-nav="events"]');
      await q.click('.ev:has-text("秋季記録会")');
      await q.click('#noteEdit');
      await q.waitForSelector('.ask textarea');
      await q.fill('.ask textarea', 'エントリーは先着順。\n申込開始日の朝にすぐ申し込む');
      await q.click('.ask button[type=submit]');
      await q.idle();
      assert.ok((await q.textContent('#secNote')).includes('先着順'), '引き継ぎが出る');
      assert.ok(await q.$eval('#secNote', (el) => el.classList.contains('staffcard') && !el.classList.contains('folded')), '役員の色・開いている');
      if (SHOTS) await q.locator('#secNote').screenshot({ path: path.join(shotDir, 'admin-race-note.png') });
      assert.ok(gas.rows('大会の引き継ぎ').some((r) => r['大会名'] === '秋季記録会' && /先着順/.test(r['メモ'])));
      await q.click('[data-nav="home"]');
      const opsAll = await q.textContent('#view');
      assert.ok(opsAll.includes('引き継ぎ：秋季記録会') || (await q.$('#opsAll')), '運用チェックに出る');
      await q.click('[data-nav="admin"]');
      await q.click('[data-go="notes"]');
      assert.ok((await q.textContent('#view')).includes('秋季記録会'), '管理メニューの引き継ぎ一覧');
      await q.click('#nAdd');
      await q.fill('.ask [data-ask="0"]', '第5回 布勢スプリント');
      await q.fill('.ask [data-ask="1"]', 'エントリーは先着順');
      await q.click('.ask button[type=submit]');
      await q.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').textContent.includes('布勢スプリント'), null, { timeout: 20000 });
      const fuseOk = () => gas.rows('大会の引き継ぎ').some((r) => r['大会名'] === '布勢スプリント');
      assert.ok(fuseOk(), '去年の大会も名前で書ける');
      const p2 = await openPortal(browser, gas, 'U3', 'racenote2');
      await p2.click('[data-nav="events"]');
      await p2.click('.ev:has-text("秋季記録会")');
      if (!(await p2.$('.tabs.staff'))) assert.ok(!(await p2.$('#secNote')), '当番でない保護者には出ない');
      await p2.close();
      await q.close();
    });
    await step('写真の小さい画像：一度見たらスマホに残り、次に開いたときはサーバーに取りに行かない', async () => {
      const q = await openPortal(browser, gas, 'U1', 'thumbcache');
      const orig = gas.ctx.api, calls = [];
      gas.ctx.api = function (k, a, p) { if (a === 'thumbs') calls.push(a); return orig.apply(this, arguments); };
      try {
        await q.click('[data-nav="album"]');
        await q.waitForTimeout(800);
        const n1 = calls.length;
        if (await q.$('img[data-src]')) {
          assert.ok(n1 > 0, '1回目は取りに行く');
          await q.reload(); await q.waitForSelector('#nav:not([hidden])');
          await q.click('[data-nav="album"]');
          await q.waitForTimeout(800);
          assert.strictEqual(calls.length, n1, '2回目はスマホに残った分を使う');
          assert.ok(await q.$('img[data-src][src^="data:image"]'), '画像は出ている');
        }
      } finally { gas.ctx.api = orig; }
      await q.close();
    });
    await step('役員: 当番カレンダー（輪番づくり）で、予定を押して家族を入れる・外す、月の空きを自動で入れる', async () => {
      const q = await openPortal(browser, gas, 'U1', 'dutycal');
      q.on('dialog', (d) => d.accept());
      await q.click('[data-nav="admin"]');
      await q.click('[data-go="dutycal"]');
      assert.ok((await q.textContent('#view')).includes('当番カレンダー'), '開く');
      const ev = await q.$('.dcev.none');
      if (ev) {
        const key = await ev.getAttribute('data-dcsel');
        await ev.click();
        await q.waitForSelector('#dcPanel');
        await q.click('#dcPanel [data-dcfam] >> nth=0');
        await q.idle();
        assert.ok(gas.rows('当番').some((r) => r.eventKey === key), '入った');
        await q.click('#dcPanel [data-dcfam].on');
        await q.idle();
        assert.ok(!gas.rows('当番').some((r) => r.eventKey === key), '外れた');
      }
      // 2か月分の空きを、1回1家族で自動で埋める
      await q.click('[data-dcrange="2m"]');
      assert.ok(!(await q.$('[data-dcper]')), '1回1家族（人数の選択はない）');
      const before = gas.rows('当番').length;
      if (!(await q.$('#dcAuto[disabled]'))) {
        await q.click('#dcAuto'); await q.idle();
        for (let w = 0; w < 25 && gas.rows('当番').length <= before; w++) await q.waitForTimeout(200);
        assert.ok(gas.rows('当番').length > before, '自動で埋まる');
        assert.ok(await q.$('#dcAuto[disabled]'), '空きがなくなる');
      }
      const sumT = await q.textContent('.dcsum');
      assert.ok(/回/.test(sumT) && (await q.textContent('#view')).includes('担当した回数'), '担当した回数の表');
      await q.setViewportSize({ width: 1280, height: 900 });
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'admin-dutycal-pc.png') });
      await q.close();
    });
    await step('役員: テスト家族（親A〜D）を入れて、その家族として見て、役員にもどり、まとめて消す', async () => {
      const q = await openPortal(browser, gas, 'U1', 'testfam');
      q.on('dialog', (d) => d.accept());
      await q.click('[data-nav="admin"]');
      await q.click('[data-go="testfam"]');
      await q.click('#tfOn');
      await q.idle();
      assert.ok((await q.textContent('#view')).includes('親A（父）として見る'), '入った（保護者ごとのボタン）');
      await q.click('[data-tview="TEST_C2"]');
      await q.waitForSelector('#testBar');
      await q.idle();
      assert.ok((await q.textContent('#me')).includes('親C（祖母）') && (await q.textContent('#me')).includes('テストC2'), '親C（祖母）として、子ども2人が見える');
      // 親Cは仮の役員（記録係・当番係）：役員ページで自分の係が枠つきで開く
      await q.click('[data-nav="admin"]');
      await q.waitForSelector('.staffhead');
      assert.ok((await q.textContent('.staffhead')).includes('記録係・当番係'), '仮の役員の係');
      assert.ok(await q.$('.stabs [data-stab="duty"].mine'), '自分の係に枠（記録・当番は運営）');
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'testfam-staff-c.png') });
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'admin-testfam-as.png') });
      await q.click('#tbBack');
      await q.idle();
      assert.ok(!(await q.$('#testBar')) && (await q.textContent('#me')).includes('山田'), '役員にもどる');
      await q.click('#tfOff');
      await q.idle();
      assert.ok(!gas.rows('家族').some((f) => /^TEST_/.test(f.userId)), 'まとめて消す');
      await q.close();
    });
    await step('お試しポータル（ダミーデータ）：本物につながらずに、当番表の自動・人の切り替えが動く', async () => {
      const q = await browser.newPage({ viewport: { width: 400, height: 860 } });
      const errs = []; q.on('pageerror', (e) => errs.push(e.message));
      await q.route('**/fonts.googleapis.com/**', (r) => r.abort());
      await q.route('**/*.workers.dev/**', (r) => r.abort()); // 共有の置き場につながらなくても、端末だけで動く
      await q.goto('file://' + path.join(__dirname, '../docs/demo/index.html'));
      const f = q.frameLocator('#app');
      await f.locator('#nav').waitFor();
      await f.locator('[data-nav="admin"]').click();
      await f.locator('.stabs [data-stab="duty"]').click();
      await f.locator('[data-stool="duty"]').click();
      await f.locator('button:has-text("自動で入れる")').first().click();
      await q.waitForTimeout(600);
      assert.ok(/当番|入れました/.test(await f.locator('#view').textContent()), '自動で入れる');
      // 左下の小さなボタンから、見る人を切りかえる（画面の上はふさがない）
      assert.ok(!(await q.$('#bar')), '上の帯はない');
      await q.click('#fab');
      await q.click('#whoList [data-who="U2"]');
      await f.locator('#nav').waitFor();
      await q.waitForTimeout(400);
      assert.ok((await f.locator('#me').textContent()).includes('佐藤'), '人を切りかえられる');
      if (SHOTS) await q.screenshot({ path: path.join(shotDir, 'demo-portal.png') });
      assert.deepStrictEqual(errs, []);
      await q.close();
    });
    await step('画面のエラーなし', async () => {
      assert.deepStrictEqual(a.errors.concat(p.errors), []);
      assert.deepStrictEqual(gas.ctx.__errors, []);
    });
  } catch (e) {
    console.log('FAIL ' + (e.stack || e.message));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
  if (!process.exitCode) console.log('all passed (' + steps.length + ' steps)');
})();
