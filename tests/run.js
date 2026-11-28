// サーバー側のテスト（Apps Script のサービスはメモリ上のまねで動かす）: node tests/run.js
const assert = require('assert');
const { createGas } = require('./gas-mock');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e.stack || e.message)); }
}
const plain = (x) => JSON.parse(JSON.stringify(x));

function setupClub() {
  const gas = createGas();
  gas.init();
  const jst = (s) => new Date(s + '+09:00');
  gas.calendar.add({ title: '通常練習', start: jst('2026-10-15T17:00:00'), end: jst('2026-10-15T18:30:00'), location: '第二小学校' });
  gas.calendar.add({ title: '通常練習', start: jst('2026-10-17T09:00:00'), end: jst('2026-10-17T11:00:00'), location: '市民グラウンド' });
  gas.calendar.add({ title: '秋季記録会', start: jst('2026-11-01T00:00:00'), end: jst('2026-11-02T00:00:00'), allDay: true, location: '市営陸上競技場' });
  Object.assign(gas.profiles, { U1: '山田', U2: '鈴木', U3: '佐藤', U4: '山田（父）' });
  ['U1', 'U2', 'U3', 'U4'].forEach((u) => gas.members.add(u));
  return gas;
}
const dm = (userId) => ({ type: 'user', userId });
const group = (userId) => ({ type: 'group', groupId: 'G1', userId });

test('コマンド: 1語目が完全一致したときだけ反応', () => {
  const gas = createGas();
  assert.deepStrictEqual(plain(gas.run("parseCommand_('ポータル 再発行')")), { name: 'portal', args: '再発行' });
  assert.deepStrictEqual(plain(gas.run("parseCommand_('結果　100m　15.2秒')")), { name: 'result', args: '100m　15.2秒' });
  assert.strictEqual(gas.run("parseCommand_('予定は？')"), null);
  assert.strictEqual(gas.run("parseCommand_('結果どうだった？')"), null);
});

test('子どもの登録文を名前と学年に分ける', () => {
  const gas = createGas();
  assert.deepStrictEqual(plain(gas.run("parseChildrenArgs_('山田たろう 3年 山田はなこ１年')")), [{ name: '山田たろう', grade: 3 }, { name: '山田はなこ', grade: 1 }]);
  assert.deepStrictEqual(plain(gas.run("parseChildrenArgs_('たろう、はなこ（2年）')")), [{ name: 'たろう', grade: 0 }, { name: 'はなこ', grade: 2 }]);
});

test('対象学年の判定', () => {
  const gas = createGas();
  assert.strictEqual(gas.run("inTarget_('4年生以上', 3)"), false);
  assert.strictEqual(gas.run("inTarget_('4年生以上', 5)"), true);
  assert.strictEqual(gas.run("inTarget_('全員', 1)"), true);
});

test('LINEログイン: グループのメンバーだけが入れる', () => {
  const gas = setupClub();
  gas.profiles.X9 = '部外者';
  const ok = gas.login('U1');
  assert.ok(ok.key && ok.key.length === 32, ok.error);
  assert.strictEqual(gas.login('U1').key, ok.key, '同じ人には同じキー');
  const ng = gas.login('X9');
  assert.strictEqual(ng.key, null);
  assert.ok(ng.error.includes('メンバーだけ'), ng.error);
  assert.ok(!gas.rows('家族').some((f) => f.userId === 'X9'), 'メンバーでない人は記録しない');
  const html = gas.ctx.doGet({ parameter: {} }).getContent();
  const state = html.match(/state=([A-Za-z0-9]+)/)[1];
  assert.strictEqual(JSON.parse(gas.ctx.doGet({ parameter: { code: 'login:U2', state } }).getContent().match(/var KEY = (".*?");/)[1]), gas.rows('家族').find((f) => f.userId === 'U2')['ポータルキー']);
  const reused = gas.ctx.doGet({ parameter: { code: 'login:U2', state } }).getContent();
  assert.ok(reused.includes('有効期限'), '同じ state は2回使えない');
  assert.ok(gas.ctx.doGet({ parameter: { code: 'login:U2', state: 'forged' } }).getContent().includes('有効期限'));
  assert.throws(() => gas.ctx.api('A'.repeat(32), 'bootstrap'), /ログインが切れ/);
});

test('グループを抜けた人は、確認し直したときに使えなくなる', () => {
  const gas = setupClub();
  const k = gas.login('U2').key;
  assert.ok(gas.ctx.api(k, 'bootstrap'));
  gas.members.delete('U2');
  assert.ok(gas.ctx.api(k, 'bootstrap'), '確認したばかりなので、しばらくは通る');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U2') r[5] = '2026-10-13 09:00:00'; });
  assert.throws(() => gas.ctx.api(k, 'bootstrap'), /グループのメンバーではない/);
});

test('Bot: 登録とポータルのリンク（グループでも出してよい共通リンク）', () => {
  const gas = setupClub();
  const r1 = gas.line(dm('U1'), '登録 山田たろう 3年 山田はなこ 1年');
  assert.ok(r1.includes('山田たろう（3年）'), r1);
  assert.strictEqual(gas.line(group('U1'), 'ポータル'), '', 'グループには返さない');
  const r2 = gas.privateTo('U1');
  assert.ok(r2.includes('https://kahokuss.github.io/portal/'), r2);
  assert.ok(!/k=/.test(r2), '個人キーは出さない');
  const children = gas.rows('子ども');
  assert.deepStrictEqual(children.map((c) => [c['名前'], c['学年'], c['保護者userId']]), [['山田たろう', '3', 'U1'], ['山田はなこ', '1', 'U1']]);
});

test('ポータル: 予定の取り込み・エントリー・締切・集金', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key;
  const kParent = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });

  let st = gas.ctx.api(kParent, 'bootstrap');
  assert.strictEqual(st.me.admin, false);
  assert.deepStrictEqual(plain(st.me.children), [{ name: '鈴木けんた', grade: 5, sex: '' }]);
  const race = st.events.find((e) => e.title === '秋季記録会');
  assert.strictEqual(race.type, '大会', '予定名から大会と判断');
  assert.strictEqual(st.events.filter((e) => e.type === '練習').length, 2);

  assert.throws(() => gas.ctx.api(kParent, 'saveRace', { title: 'x', date: '2026-11-01' }), /役員だけ/);
  st = gas.ctx.api(kAdmin, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', place: '市営陸上競技場', target: '4年生以上', fee: 500, deadline: '2026-10-22', races: ['100m', '走り幅跳び'], items: ['水筒'], meetTime: '7:50' });
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.target, '4年生以上');
  // 案内を直すのはだれでも（漏れに気づいた保護者も）。直したところは履歴に残る
  st = gas.ctx.api(kParent, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', place: '市営陸上競技場', target: '4年生以上', fee: 500, deadline: '2026-10-22', races: ['100m', '走り幅跳び'], items: ['水筒', 'スパイク'], meetTime: '7:30' });
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.meetTime, '7:30');
  const h = st.history.find((x) => x.key === race.key && /直しました/.test(x.text));
  assert.ok(h && h.text.includes('集合時刻 7:50→7:30') && h.text.includes('持ち物 +スパイク') && h.by === '鈴木', JSON.stringify(h));

  assert.throws(() => gas.ctx.api(kParent, 'saveEntry', { key: race.key, child: '山田たろう', join: '参加', races: [] }), /登録されていません/);
  // 保護者は参加・不参加だけ。種目は役員が登録する
  st = gas.ctx.api(kParent, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: ['100m', '砲丸投げ'] });
  assert.deepStrictEqual(plain(st.entries[0].races), [], '保護者が送った種目は使わない');
  st = gas.ctx.api(kAdmin, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: ['100m', '砲丸投げ'] });
  assert.deepStrictEqual(plain(st.entries[0].races), ['100m'], '役員はよその子の種目も登録できる。大会にない種目は入れない');
  st = gas.ctx.api(kAdmin, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: ['100m（5〜6年男子）'] });
  assert.deepStrictEqual(plain(st.entries[0].races), ['100m（5〜6年男子）'], '部つきの種目も入る（もとの種目が大会にあれば）');
  st = gas.ctx.api(kAdmin, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: ['100m'] });
  st = gas.ctx.api(kParent, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: ['走り幅跳び'] });
  assert.deepStrictEqual(plain(st.entries[0].races), ['100m'], '保護者が参加を押し直しても、役員の種目はそのまま');
  assert.strictEqual(gas.rows('エントリー').length, 1, '同じ子は上書き');

  st = gas.ctx.api(kAdmin, 'setPaid', { key: race.key, child: '鈴木けんた', paid: true });
  assert.strictEqual(st.entries[0].paid, true);

  gas.ctx.api(kAdmin, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', place: '市営陸上競技場', target: '4年生以上', fee: 500, deadline: '2026-10-13', races: ['100m'] });
  assert.throws(() => gas.ctx.api(kParent, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '不参加' }), /締切/);
  gas.ctx.api(kAdmin, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '不参加' });
  assert.strictEqual(gas.rows('エントリー')[0]['回答'], '不参加', '役員は締切後も直せる');
});

test('ポータル: 大会を新しく作るとカレンダーにも入る', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const k = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const st = gas.ctx.api(k, 'saveRace', { title: '冬季ロードレース大会', date: '2026-11-22', place: '東中学校', races: ['2km'] });
  assert.ok(st.message.includes('保存'));
  const ce = gas.calendar.events.find((e) => e.title === '冬季ロードレース大会');
  assert.ok(ce && ce.allDay && ce.location === '東中学校');
  const ev = st.events.find((e) => e.title === '冬季ロードレース大会');
  assert.strictEqual(ev.date, '2026-11-22');
  gas.ctx.api(k, 'saveRace', { key: ev.key, title: '冬季ロードレース大会', date: '2026-11-29', place: '東中学校' });
  assert.strictEqual(gas.ctx.Utilities.formatDate(ce.start, 'Asia/Tokyo', 'yyyy-MM-dd'), '2026-11-29', '日付を直すとカレンダーも動く');
  gas.ctx.api(k, 'refresh');
  assert.strictEqual(gas.rows('予定').filter((r) => r['タイトル'] === '冬季ロードレース大会').length, 1, '同期しても重複しない');
});

test('ポータル: 休みの連絡は役員がBotやポータルで見られ、理由は本人と役員だけに見える', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kAdmin = gas.login('U1').key;
  const kParent = gas.login('U2').key;
  const kOther = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });

  assert.throws(() => gas.ctx.api(kParent, 'reportAbsence', { child: '鈴木けんた', date: '2026-10-01', reason: '体調不良' }), /過ぎた日/);
  let st = gas.ctx.api(kParent, 'reportAbsence', { child: '鈴木けんた', date: '2026-10-15', reason: '家の都合', memo: '通院' });
  assert.strictEqual(st.absences.length, 1);
  assert.strictEqual(gas.pushes().length, 0, 'LINEの通知はしない（通数を使わない）');
  assert.ok(gas.line(dm('U1'), '新着').includes('10/15(木) 鈴木けんた（家の都合・通院）'), '役員はBotの「新着」で見られる');
  const seen = gas.ctx.api(kOther, 'bootstrap').absences;
  assert.strictEqual(seen.length, 1, 'だれが休みかはメンバー全員に見える');
  assert.strictEqual(seen[0].child, '鈴木けんた');
  assert.strictEqual(seen[0].reason + seen[0].memo + seen[0].by, '', '理由・ひとこと・連絡者は本人と役員だけ');
  assert.strictEqual(gas.ctx.api(kAdmin, 'bootstrap').absences[0].memo, '通院');

  st = gas.ctx.api(kAdmin, 'ackAbsence', { id: st.absences[0].id });
  assert.strictEqual(st.absences[0].ack, true);
  assert.throws(() => gas.ctx.api(kOther, 'cancelAbsence', { id: st.absences[0].id }), /見つかりません/);
  st = gas.ctx.api(kParent, 'cancelAbsence', { id: st.absences[0].id });
  assert.strictEqual(st.absences.length, 0);
});

test('ポータル: わが家で子どもを直す・両親で同じ子を登録', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう');
  gas.line(dm('U4'), '登録 山田たろう 3年');
  const k = gas.login('U1').key;
  assert.strictEqual(gas.rows('子ども').length, 1);
  assert.strictEqual(gas.rows('子ども')[0]['保護者userId'], 'U1,U4');
  let st = gas.ctx.api(k, 'saveChildren', { children: [{ name: '山田たろう', grade: 4 }, { name: '山田はなこ', grade: 1 }] });
  assert.deepStrictEqual(plain(st.me.children), [{ name: '山田たろう', grade: 4, sex: '' }, { name: '山田はなこ', grade: 1, sex: '' }]);
  // 招待番号を使わずに両親がそれぞれ同じ子を登録 → 1つの家族にまとまる（当番の一覧が2つに分かれない）
  assert.strictEqual(st.families.length, 1);
  assert.strictEqual(st.families[0].label, '山田家（たろう・はなこ）');
  assert.strictEqual(new Set(gas.rows('家族').filter((r) => /^U[14]$/.test(r.userId)).map((r) => r['家族ID'] || r.userId)).size, 1);
  assert.deepStrictEqual(plain(gas.ctx.api(gas.login('U4').key, 'bootstrap').me.children.map((c) => c.name)), ['山田たろう', '山田はなこ'], 'もう一人の親にも見える');
  // 祖父母など3人目が同じ子を登録しても、同じ家族に入る
  gas.line(dm('U3'), '登録 山田たろう');
  st = gas.ctx.api(k, 'bootstrap');
  assert.strictEqual(st.families.length, 1);
  assert.strictEqual(st.me.family.length, 3, JSON.stringify(plain(st.me.family)));
  // いとこ（別の家族の子）を両方登録した祖父母がいても、2つの家族はまとめない
  gas.line(dm('U2'), '登録 鈴木けんた');
  gas.profiles.U5 = '祖母'; gas.members.add('U5');
  gas.line(dm('U5'), '登録 鈴木けんた');
  gas.ctx.api(gas.login('U5').key, 'saveChildren', { children: [{ name: '鈴木けんた' }, { name: '山田たろう' }] });
  assert.ok(gas.rows('子ども').filter((r) => /U5/.test(r['保護者userId'])).length === 2, '祖母は2人の子の保護者');
  st = gas.ctx.api(k, 'bootstrap');
  assert.ok(!st.families.some((f) => /たろう/.test(f.label) && /けんた/.test(f.label) && f.parents.length > 1), JSON.stringify(plain(st.families)));
  assert.strictEqual(st.me.family.length, 3, '山田家はそのまま');
});

test('家族の呼び名：名字家（下の名前）', () => {
  const gas = setupClub();
  const L = (kids, parents, known) => gas.ctx.familyLabel_(kids, parents, known);
  assert.strictEqual(L(['海野 そら'], ['x']), '海野家（そら）');
  assert.strictEqual(L(['川辺りく'], ['川辺 健']), '川辺家（りく）', '空白なし → 保護者のLINEの名前から');
  assert.strictEqual(L(['森あおい', '森ゆう'], ['Ken']), '森家（あおい・ゆう）', 'きょうだいの名前から');
  assert.strictEqual(L(['川辺りく'], ['Ken']), '川辺りく', '分からなければ子どもの名前');
  assert.strictEqual(L(['野々村りく'], ['Ken'], ['野々', '野々村']), '野々村家（りく）', 'ほかの子の名字から（長いほう）');
});

test('家族: 招待番号で夫婦をまとめると、子どもの登録が共通になる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const k1 = gas.login('U1').key;
  const k4 = gas.login('U4').key;
  const inv = gas.ctx.api(k1, 'inviteFamily');
  assert.ok(/^\d{6}$/.test(inv.code) && inv.url.includes('?join=' + inv.code));
  assert.throws(() => gas.ctx.api(k1, 'joinFamily', { code: inv.code }), /自分の招待番号/);
  assert.throws(() => gas.ctx.api(k4, 'joinFamily', { code: '000000' }), /違うか/);
  let st = gas.ctx.api(k4, 'joinFamily', { code: inv.code });
  assert.ok(st.message.includes('山田さんと同じ家族'));
  assert.deepStrictEqual(st.me.children.map((c) => c.name), ['山田たろう'], '相手の子どもが見える');
  assert.deepStrictEqual(plain(st.me.family).sort(), ['山田', '山田（父）'].sort());
  assert.throws(() => gas.ctx.api(k4, 'joinFamily', { code: inv.code }), /違うか/, '番号は1回だけ');
  st = gas.ctx.api(k4, 'saveChildren', { children: [{ name: '山田たろう', grade: 3, sex: '男' }, { name: '山田はなこ', grade: 1, sex: '女' }] });
  st = gas.ctx.api(k1, 'bootstrap');
  assert.deepStrictEqual(plain(st.me.children), [{ name: '山田たろう', grade: 3, sex: '男' }, { name: '山田はなこ', grade: 1, sex: '女' }], 'もう一人が足した子も見える');
  assert.strictEqual(st.families.length, 1);
  assert.strictEqual(st.families[0].label, '山田家（たろう・はなこ）', '名字家（下の名前）');
  st = gas.ctx.api(k4, 'leaveFamily');
  assert.strictEqual(st.me.children.length, 0);
  assert.strictEqual(gas.ctx.api(k1, 'bootstrap').me.children.length, 2);
});

test('休みの通知（オンにしたとき）: 受け取る係とその日の練習当番だけに届く。出欠はみんなに見える', () => {
  const gas = setupClub();
  gas.run('CONFIG.ABSENCE_PUSH_TO_ADMINS = true');
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kAdmin, 'bootstrap');
  const prac = st.events.find((e) => e.date === '2026-10-15');
  gas.ctx.api(kAdmin, 'setDuty', { key: prac.key, fam: 'U3', on: true });
  gas.ctx.api(k2, 'reportAbsence', { child: '鈴木けんた', date: '2026-10-15', reason: '体調不良' });
  assert.deepStrictEqual(gas.pushes().map((f) => f.payload.to).sort(), ['U1', 'U3'], '役員と、その日の当番');
  gas.ctx.api(kAdmin, 'setNotify', { userId: 'U1', on: false });
  gas.ctx.api(k2, 'reportAbsence', { child: '鈴木けんた', date: '2026-10-17', reason: '体調不良' });
  assert.strictEqual(gas.pushes().length, 2, '受け取りをやめた役員と、当番でない日は届かない');
  assert.throws(() => gas.ctx.api(k2, 'setNotify', { userId: 'U2', on: true }), /役員だけ/);
  st = gas.ctx.api(k3, 'bootstrap');
  assert.deepStrictEqual(st.absences.map((a) => a.child), ['鈴木けんた', '鈴木けんた']);
  assert.strictEqual(st.duties[0].fam, 'U3');
});

test('休み: 通知をしなくても、当番の家族はBotの「新着」で休む子が分かる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.login('U3');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const prac = gas.ctx.api(kAdmin, 'bootstrap').events.find((e) => e.date === '2026-10-15');
  gas.ctx.api(kAdmin, 'setDuty', { key: prac.key, fam: 'U3', on: true });
  gas.line(dm('U2'), '休み 明日 体調不良');
  assert.strictEqual(gas.pushes().length, 0);
  assert.ok(gas.line(dm('U3'), '新着').includes('休む子：鈴木けんた'), '当番には名前が出る');
  assert.ok(!gas.line(dm('U3'), '新着').includes('体調不良'), '理由は出さない');
});
test('当番: 前回から日がたっている家族から順に自動で入れる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kAdmin = gas.login('U1').key;
  gas.login('U2'); gas.login('U3');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kAdmin, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kAdmin, 'setDuty', { key: race.key, fam: 'U2', on: true });
  gas.sheet('当番'); appendDuty(gas, 'old', '2026-09-01', '練習', 'U1');
  st = gas.ctx.api(kAdmin, 'autoDuty', { type: '練習', days: 30, per: 1 });
  const prac = st.duties.filter((d) => d.type === '練習' && d.key !== 'old').sort((a, b) => (a.date < b.date ? -1 : 1));
  assert.deepStrictEqual(prac.map((d) => d.fam), ['U3', 'U2'], '練習当番は試合当番と別に数え、まだの家族から（9/1に入った山田家は後回し）');
  st = gas.ctx.api(kAdmin, 'autoDuty', { type: '練習', days: 30, per: 1 });
  assert.ok(st.message.includes('全部入っています'));
  assert.strictEqual(st.duties.find((d) => d.key === race.key).type, '大会');
});
function appendDuty(gas, key, date, type, fam) { gas.run(`appendRow_(SHEETS.DUTIES, { eventKey: ${JSON.stringify(key)}, '日付': ${JSON.stringify(date)}, '種類': ${JSON.stringify(type)}, '家族ID': ${JSON.stringify(fam)} })`); }

test('大会の日: タイムテーブル・招集・手続きの写真', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kAdmin, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  assert.throws(() => gas.ctx.api(k2, 'saveTimetable', { key: race.key, rows: [] }), /大会係の人だけ|当番の人だけ/);
  gas.ctx.api(kAdmin, 'setDuty', { key: race.key, fam: 'U2', on: true });
  st = gas.ctx.api(k2, 'saveTimetable', { key: race.key, rows: [{ start: '1030', race: '100m', group: '5年男子', heat: '2組', call: '10:00' }, { start: '11:00', race: '走り幅跳び', group: '3年', call: '1030' }, { race: '' }] });
  assert.strictEqual(st.timetable.length, 2);
  assert.deepStrictEqual([st.timetable[0].start, st.timetable[0].call], ['10:30', '10:00']);
  assert.deepStrictEqual(plain(st.me.canManage), [race.key]);
  const id = st.timetable[0].id;
  st = gas.ctx.api(k2, 'saveTimetable', { key: race.key, rows: [Object.assign({}, st.timetable[0], { call: '9:55' })] });
  assert.strictEqual(st.timetable.length, 1);
  assert.strictEqual(st.timetable[0].id, id, '直しても同じ行');

  st = gas.ctx.api(k3, 'setTask', { key: race.key, kind: '招集', target: '鈴木けんた|' + id, done: true });
  assert.strictEqual(st.tasks[0].done, true, '招集はだれでも報告できる');
  assert.strictEqual(st.tasks[0].by, '佐藤');
  assert.throws(() => gas.ctx.api(k3, 'setTask', { key: race.key, kind: 'リレー予選', target: 'A', memo: 'x' }), /大会係の人だけ|当番の人だけ/);
  st = gas.ctx.api(k2, 'setTask', { key: race.key, kind: 'リレー決勝', target: 'Aチーム', memo: '1走:鈴木けんた', done: true });
  assert.strictEqual(st.tasks.length, 2);

  const img = 'data:image/jpeg;base64,' + Buffer.from('jpegdata').toString('base64');
  st = gas.ctx.api(k2, 'uploadPhoto', { key: race.key, kind: 'プログラム', target: '', data: img });
  const prog = st.tasks.find((t) => t.kind === 'プログラム');
  assert.ok(prog.done && prog.photos.length === 1, 'プログラムの写真を付けると済');
  assert.strictEqual(st.photos.length, 1);
  const got = gas.ctx.api(k3, 'photo', { id: prog.photos[0] });
  assert.strictEqual(got.data, img, 'メンバーは写真を見られる');
  gas.files.secret = { getBlob: () => ({ getContentType: () => 'text/plain', getBytes: () => [] }) };
  assert.throws(() => gas.ctx.api(k3, 'photo', { id: 'secret' }), /見つかりません/, 'ほかのドライブのファイルは出さない');
  assert.throws(() => gas.ctx.api(k3, 'uploadPhoto', { key: race.key, data: 'data:text/html;base64,AAAA' }), /読み込めません/);
  st = gas.ctx.api(k3, 'uploadPhoto', { key: race.key, data: img });
  assert.strictEqual(st.photos.length, 2, '写真だけならだれでも上げられる');
});

test('結果: その子の家族・役員・当番だけが入れられ、LINEで入れた分も出る', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kAdmin, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  let st = gas.ctx.api(k2, 'saveResult', { key: race.key, child: '鈴木けんた', race: '100m', record: '１５．２１', round: '予選', place: '3位' });
  assert.deepStrictEqual([st.results[0].record, st.results[0].place, st.results[0].round], ['15.21', '3', '予選']);
  assert.throws(() => gas.ctx.api(k3, 'saveResult', { key: race.key, child: '鈴木けんた', race: '100m', record: '1' }), /大会係の人だけ|当番の人だけ/);
  assert.throws(() => gas.ctx.api(k3, 'deleteResult', { id: st.results[0].id }), /大会係の人だけ|当番の人だけ/);
  gas.ctx.api(kAdmin, 'saveResult', { key: race.key, child: '鈴木けんた', race: '走り幅跳び', record: '3m20' });
  gas.line(dm('U2'), '結果 100m 14.9秒');
  st = gas.ctx.api(k3, 'bootstrap');
  assert.strictEqual(st.results.length, 3, 'メンバーはみんな見られる');
  st = gas.ctx.api(k2, 'deleteResult', { id: st.results[0].id });
  assert.strictEqual(st.results.length, 2);
  st = gas.ctx.api(k3, 'setTask', { key: race.key, kind: 'ナンバー', target: '鈴木けんた', memo: '186' });
  assert.strictEqual(st.tasks[0].memo, '186', 'ナンバーはだれでも入れられる');
  assert.throws(() => gas.ctx.api(k3, 'setTask', { key: race.key, kind: '参加費支払い', target: '', done: true }), /大会係の人だけ|当番の人だけ/);
});
test('会計: 大会の支払いを領収書つきで記録し、履歴に残る', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kAdmin, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  assert.throws(() => gas.ctx.api(k2, 'saveLedger', { key: race.key, amount: 6500 }), /大会係の人だけ|当番の人だけ/);
  gas.ctx.api(kAdmin, 'setDuty', { key: race.key, fam: 'U2', on: true });
  const img = 'data:image/jpeg;base64,' + Buffer.from('receipt').toString('base64');
  let st = gas.ctx.api(k2, 'saveLedger', { key: race.key, amount: '６，５００円', payee: '主催者', note: '参加料', data: img });
  assert.deepStrictEqual([st.ledger[0].amount, st.ledger[0].date, st.ledger[0].payee], [6500, '2026-11-01', '主催者']);
  assert.ok(st.tasks.find((t) => t.kind === '参加費支払い').done, '支払いを記録すると手続きも済');
  assert.strictEqual(st.photos.length, 0, '領収書はアルバムには出さない');
  assert.deepStrictEqual(gas.ctx.api(k3, 'bootstrap').ledger, [], '当番でも役員でもない人には見せない');
  assert.throws(() => gas.ctx.api(k2, 'saveLedger', { amount: 1000, note: 'ビブス' }), /役員だけ/);
  st = gas.ctx.api(kAdmin, 'saveLedger', { kind: '入金', amount: 3000, note: '年会費' });
  assert.strictEqual(st.ledger.length, 2);
  st = gas.ctx.api(kAdmin, 'deleteLedger', { id: st.ledger[0].id });
  assert.strictEqual(st.ledger.length, 1);
});
test('コメント・ヒヤリハット: みんなで共有し、役員が対策を書く', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const prac = gas.ctx.api(k2, 'bootstrap').events.find((e) => e.date === '2026-10-15');
  let st = gas.ctx.api(k2, 'saveComment', { key: prac.key, kind: 'ヒヤリハット', body: '駐車場から車が急に出てきた', place: '駐車場の出入口' });
  assert.ok(st.message.includes('共有しました'));
  assert.strictEqual(gas.pushes().length, 0, 'LINEの通知はしない（役員はBotの「新着」やポータルで見る）');
  assert.ok(gas.line(dm('U1'), '新着').includes('対策がまだのヒヤリハット 1件'));
  gas.ctx.api(k2, 'saveComment', { key: prac.key, body: '役員さんだけに相談です', adminOnly: true });
  st = gas.ctx.api(k3, 'bootstrap');
  assert.deepStrictEqual(st.comments.map((c) => c.kind), ['ヒヤリハット'], '「役員だけ」は、ほかの保護者には見えない');
  assert.strictEqual(gas.ctx.api(kAdmin, 'bootstrap').comments.length, 2);
  const id = st.comments[0].id;
  assert.throws(() => gas.ctx.api(k3, 'setMeasure', { id, measure: 'x' }), /役員だけ/);
  st = gas.ctx.api(kAdmin, 'setMeasure', { id, measure: '出入口にコーンを置き、大人が1人立つ' });
  assert.strictEqual(st.comments.find((c) => c.id === id).measureBy, '山田');
  assert.throws(() => gas.ctx.api(k3, 'deleteComment', { id }), /書いた人と役員/);
  assert.throws(() => gas.ctx.api(k2, 'saveComment', { key: prac.key, body: ' ' }), /書いてください/);
});
test('大会の詳細: 主催の申込期限・資料・履歴', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kAdmin, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  let st = gas.ctx.api(kAdmin, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', deadline: '2026-10-15', organizer: '市陸上競技協会', applyBy: '2026-10-18', applyHow: 'Web', payBy: '2026-10-25', reception: '8:00〜 本部', url: 'https://example.com/youkou' });
  const det = st.events.find((e) => e.key === race.key).detail;
  assert.deepStrictEqual([det.organizer, det.applyBy, det.applyHow, det.payBy, det.reception, det.url], ['市陸上競技協会', '2026-10-18', 'Web', '2026-10-25', '8:00〜 本部', 'https://example.com/youkou']);
  assert.ok(gas.line(dm('U1'), '新着').includes('申込期限が近い：秋季記録会'), '役員の新着に出る');
  gas.ctx.api(k2, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加', races: [] });
  assert.throws(() => gas.ctx.api(k2, 'addDoc', { key: race.key, kind: '要項', url: 'https://example.com' }), /大会係の人だけ|当番の人だけ/);
  st = gas.ctx.api(kAdmin, 'addDoc', { key: race.key, kind: '申込書', name: '申込書（記入例）', url: 'https://example.com/form' });
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
  st = gas.ctx.api(kAdmin, 'addDoc', { key: race.key, kind: 'プログラム', name: 'プログラム', data: pdf });
  assert.deepStrictEqual(st.docs.map((x) => x.type), ['link', 'pdf']);
  assert.strictEqual(gas.ctx.api(k3, 'doc', { id: st.docs[1].id }).data, pdf, 'メンバーは資料を見られる');
  assert.throws(() => gas.ctx.api(kAdmin, 'addDoc', { key: race.key, kind: '要項', data: 'data:text/html;base64,AAAA' }), /写真かPDF/);
  assert.strictEqual(st.photos.length, 0, '資料はアルバムに出さない');
  gas.ctx.api(kAdmin, 'setTask', { key: race.key, kind: 'エントリー控え', target: '', done: true });
  gas.ctx.api(kAdmin, 'setTask', { key: race.key, kind: '受付', target: '', done: true });
  st = gas.ctx.api(k3, 'bootstrap');
  const hist = st.history.filter((x) => x.key === race.key).map((x) => x.text);
  assert.deepStrictEqual(hist, ['受付 済', 'エントリー控え 済', '資料を追加：プログラム', '資料を追加：申込書（申込書（記入例））', 'エントリー：鈴木けんた 参加', '大会の案内をつくりました'], '新しい順');
  assert.ok(!gas.line(dm('U1'), '新着').includes('申込期限が近い'), '申込済みなら出ない');
});
test('締切: 手続きごとに日時を入れられ、役員の新着に出る', () => {
  const gas = createGas({ now: '2026-11-01T08:00:00+09:00' });
  gas.init();
  gas.calendar.add({ title: '秋季記録会', start: new Date('2026-11-01T00:00:00+09:00'), end: new Date('2026-11-02T00:00:00+09:00'), allDay: true });
  gas.profiles.U1 = '山田'; gas.profiles.U2 = '鈴木'; gas.members.add('U1'); gas.members.add('U2');
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kAdmin, 'bootstrap').events[0];
  assert.throws(() => gas.ctx.api(k2, 'setDeadline', { key: race.key, kind: 'リレー予選', at: '2026-11-01 10:00' }), /大会係の人だけ|当番の人だけ/);
  assert.throws(() => gas.ctx.api(kAdmin, 'setDeadline', { key: race.key, kind: 'リレー予選', at: '10時' }), /読めません/);
  let st = gas.ctx.api(kAdmin, 'setDeadline', { key: race.key, kind: 'リレー予選', at: '2026-11-01 10:00' });
  assert.strictEqual(st.events[0].detail.deadlines['リレー予選'], '2026-11-01 10:00');
  gas.ctx.api(kAdmin, 'setTask', { key: race.key, kind: 'リレー予選', target: 'Aチーム', memo: '1走 山田たろう' });
  assert.ok(gas.line(dm('U1'), '新着').includes('⏰ リレー予選のオーダー：11/01 10:00まで'));
  gas.ctx.api(kAdmin, 'setTask', { key: race.key, kind: 'リレー予選', target: 'Aチーム', done: true });
  assert.ok(!gas.line(dm('U1'), '新着').includes('リレー予選のオーダー'), '提出済みなら出ない');
  st = gas.ctx.api(kAdmin, 'setDeadline', { key: race.key, kind: 'リレー予選', at: '' });
  assert.deepStrictEqual(plain(st.events[0].detail.deadlines), {});
  assert.ok(st.history.some((h) => h.text === '締切：リレー予選のオーダー 11/1(日) 10:00まで'));
});
test('Bot「今日」: 予選・決勝がある種目は、進むまで「（進んだら）」と出る', () => {
  const gas = createGas({ now: '2026-11-01T08:00:00+09:00' });
  gas.init();
  gas.calendar.add({ title: '秋季記録会', start: new Date('2026-11-01T00:00:00+09:00'), end: new Date('2026-11-02T00:00:00+09:00'), allDay: true });
  gas.profiles.U1 = '山田'; gas.members.add('U1');
  gas.line(dm('U1'), '登録 山田たろう 5年');
  const k = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(k, 'bootstrap').events[0];
  gas.ctx.api(k, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', races: ['100m'] });
  gas.ctx.api(k, 'saveEntry', { key: race.key, child: '山田たろう', join: '参加', races: ['100m'] });
  let st = gas.ctx.api(k, 'saveTimetable', { key: race.key, rows: [{ start: '10:00', race: '100m', group: '5年男子', heat: '予選 1組', call: '9:40' }, { start: '14:00', race: '100m', group: '5年男子', heat: '決勝', call: '13:40' }] });
  let r = gas.line(dm('U1'), '今日');
  assert.ok(r.includes('10:00 100m 予選 1組　招集 9:40') && r.includes('14:00 100m 決勝　招集 13:40（進んだら）'), r);
  const fin = st.timetable.find((x) => x.heat === '決勝');
  gas.ctx.api(k, 'setTask', { key: race.key, kind: '進出', target: '山田たろう|' + fin.id, done: true });
  r = gas.line(dm('U1'), '今日');
  assert.ok(!r.includes('（進んだら）'), r);
});
test('記録: 役員が過去の記録をまとめて入れられる（大会なし）', () => {
  const gas = setupClub();
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(k2, 'addRecords', { rows: [] }), /役員だけ/);
  const st = gas.ctx.api(kAdmin, 'addRecords', { rows: [{ child: '鈴木けんた', race: '100m', record: '１５．８０', date: '2026-06-01', meet: '春季記録会' }, { child: 'だれか', race: '100m', record: '14.0' }] });
  assert.ok(st.message.startsWith('1件の記録を入れました') && st.message.includes('登録されていません'), st.message);
  assert.deepStrictEqual([st.results[0].record, st.results[0].date, st.results[0].meet], ['15.80', '2026-06-01', '2026-06-01 春季記録会']);
});
test('記録: 大会のページで入れた結果は公式、練習の記録は練習（ベストは別々）', () => {
  const gas = setupClub();
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kAdmin, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  let st = gas.ctx.api(k2, 'saveResult', { key: race.key, child: '鈴木けんた', race: '100m', record: '15.2' });
  assert.strictEqual(st.results[0].kind, '公式');
  st = gas.ctx.api(k2, 'saveResult', { key: race.key, child: '鈴木けんた', race: '100m', record: '14.9', kind: '練習' });
  assert.strictEqual(st.results[1].kind, '練習');
  st = gas.ctx.api(kAdmin, 'addRecords', { kind: '練習', rows: [{ child: '鈴木けんた', race: '100m', record: '14.8' }] });
  assert.strictEqual(st.results[2].kind, '練習');
});
test('予定づくり: ポータルでまとめて作る・直す・中止', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const k = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(k, 'savePractices', { dates: ['2026-10-27', '2026-10-29', '2026-10-27'], start: '17:00', end: '18:30', title: '練習', place: '第二小学校' });
  assert.ok(st.message.includes('2日分'));
  const ev = st.events.find((e) => e.date === '2026-10-27');
  assert.deepStrictEqual([ev.start, ev.end, ev.type, ev.place], ['17:00', '18:30', '練習', '第二小学校']);
  st = gas.ctx.api(k, 'editEvent', { key: ev.key, date: '2026-10-28', start: '18:00', end: '19:30', title: '練習', place: '河北中' });
  const moved = st.events.find((e) => e.key === ev.key);
  assert.deepStrictEqual([moved.date, moved.start, moved.place], ['2026-10-28', '18:00', '河北中']);
  st = gas.ctx.api(k, 'cancelEvent', { key: ev.key });
  assert.strictEqual(st.events.find((e) => e.key === ev.key).cancelled, true);
  gas.ctx.api(k, 'refresh');
  assert.strictEqual(gas.rows('予定').find((r) => r.eventKey === ev.key)['状態'], '中止', '同期しても中止のまま');
});

test('予定入力シート: PCで書いた行がカレンダーに入る', () => {
  const gas = setupClub();
  assert.strictEqual(gas.run("parseDateCell_('10/20(火)')"), '2026-10-20');
  assert.strictEqual(gas.run("parseDateCell_('2月3日')"), '2027-02-03', '年を省くと近い先の日付');
  assert.strictEqual(gas.run("parseDateCell_('2026/2/30')"), '');
  assert.strictEqual(gas.run("parseTimeCell_('１８時半')"), '18:30');
  assert.strictEqual(gas.run("parseTimeCell_('1700')"), '17:00');
  assert.strictEqual(gas.run("parseTimeCell_('あさ')"), null);
  const add = (o) => gas.run('appendRow_(SHEETS.SCHEDULE_INPUT, ' + JSON.stringify(o) + ')');
  add({ '日付': '10/27', '開始': '1700', '終了': '18:30', 'タイトル': '練習', '場所': '第二小学校' });
  add({ '日付': '11/15', 'タイトル': '市民マラソン', '種別': '大会' });
  add({ '日付': 'あした', 'タイトル': '練習' });
  assert.strictEqual(gas.run('importScheduleSheet_()'), 2);
  let rows = gas.rows('予定入力');
  assert.ok(rows[0]['状態'].startsWith('✅'));
  assert.strictEqual(rows[0]['日付'], '2026-10-27', '日付の書き方をそろえる');
  assert.ok(rows[2]['状態'].includes('日付が読めません'));
  const ce = gas.calendar.events.find((e) => e.title === '練習' && e.location === '第二小学校' && !e.allDay && gas.ctx.Utilities.formatDate(e.start, '', 'yyyy-MM-dd') === '2026-10-27');
  assert.ok(ce, 'カレンダーに入った');
  assert.ok(gas.calendar.events.find((e) => e.title === '市民マラソン').allDay, '時刻なしは終日');
  assert.strictEqual(gas.rows('予定').find((r) => r['タイトル'] === '市民マラソン')['種別'], '大会');
  assert.strictEqual(gas.run('importScheduleSheet_()'), 0, '変わっていなければ何もしない');
  gas.sheet('予定入力').data[1][1] = '18:00';
  gas.sheet('予定入力').data[1][2] = '19:30';
  assert.strictEqual(gas.run('importScheduleSheet_()'), 1);
  assert.strictEqual(gas.ctx.Utilities.formatDate(ce.start, '', 'HH:mm'), '18:00', '書きかえるとカレンダーも直る');
  gas.sheet('予定入力').data[1][6] = '○';
  gas.run('importScheduleSheet_()');
  assert.ok(!gas.calendar.events.includes(ce), '削除に○でカレンダーから消える');
  assert.strictEqual(gas.rows('予定入力')[0]['状態'], '削除しました');
});

test('前の版のシートに、新しい列の見出しが足される', () => {
  const gas = createGas();
  gas.init();
  const sh = gas.sheet('家族');
  sh.data[0] = sh.data[0].slice(0, 6);
  sh.data.push(['U9', '古い人', '', '', '', '']);
  gas.run("Object.keys(headersChecked__).forEach((k) => delete headersChecked__[k]); resetMemo_();");
  Object.keys(gas.cache).filter((k) => k.startsWith('hdr:')).forEach((k) => delete gas.cache[k]);
  gas.run('readRows_(SHEETS.FAMILIES)');
  assert.deepStrictEqual(sh.data[0].slice(6, 9), ['家族ID', '休み通知', '新着確認']);
  assert.deepStrictEqual(sh.data[0].slice(6), plain(gas.run('SHEETS.FAMILIES.headers')).slice(6), '足りない見出しが全部足される');
  assert.strictEqual(gas.rows('家族')[0].userId, 'U9');
});

test('Bot: グループでの個人的なコマンドは、送った人にだけ届く', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const before = gas.pushes().length;
  assert.strictEqual(gas.line(group('U1'), '記録'), '', 'グループには返さない');
  assert.ok(gas.privateTo('U1').includes('山田たろうさんの記録'), '本人にだけ届く');
  assert.strictEqual(gas.line(dm('U1'), '記録').includes('山田たろうさんの記録'), true, '1対1のトークではふつうに返信（無料）');
  assert.strictEqual(gas.pushes().length, before + 1);
  gas.notFriends.add('U2');
  const r = gas.line(group('U2'), '登録 鈴木けんた 5年');
  assert.ok(r.includes('友だち追加'), '友だちでない人には、グループで案内だけ');
  assert.strictEqual(gas.line(group('U3'), 'ヘルプ'), '', 'ヘルプもグループには返さない');
  assert.ok(gas.privateTo('U3').includes('予定を見る'), 'ヘルプ（メニュー）は本人にだけ');
});

test('一斉通知: Botからグループには送らない（文章をコピーして手で貼る）', () => {
  const gas = setupClub();
  const kAdmin = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(kAdmin, 'broadcast', { text: 'x' }), /不明な操作/);
  assert.ok(!gas.pushes().some((p) => p.payload.to === 'G1'));
});
test('写真: アルバムはポータルで見る。前の版の行も出る。消せるのは上げた人と役員', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const img = 'data:image/jpeg;base64,' + Buffer.from('jpegdata').toString('base64');
  const prac = gas.ctx.api(k2, 'bootstrap').events.find((e) => e.date === '2026-10-15');
  let st = gas.ctx.api(k2, 'uploadPhoto', { key: prac.key, data: img });
  assert.strictEqual(st.photos.length, 1, '練習の写真もアルバムに出る');
  const old = gas.ctx.DriveApp.getFolderById().createFile({ getBytes: () => [1, 2], getContentType: () => 'image/jpeg', name: 'old.jpg' });
  gas.run(`appendRow_(SHEETS.PHOTOS, { '日時': '2026-10-01 10:00:00', eventKey: '', '予定': '', userId: 'U3', '表示名': '佐藤', 'ファイル名': 'old.jpg', URL: 'https://drive.google.com/file/d/${old.getId()}xxxxxxxxxx/view' })`);
  gas.files[old.getId() + 'xxxxxxxxxx'] = old;
  st = gas.ctx.api(k3, 'bootstrap');
  assert.strictEqual(st.photos.length, 2, '前の版（ファイルIDなし）の行も、URLから見つける');
  assert.strictEqual(st.photoFolderUrl, '', 'ドライブのリンクは役員だけ');
  const th = gas.ctx.api(k3, 'thumbs', { ids: st.photos.map((p) => p.id).concat(['secret']) });
  assert.deepStrictEqual(Object.keys(th).length, 2, 'シートにない写真は返さない');
  const mine = st.photos.find((p) => p.by === '鈴木');
  assert.throws(() => gas.ctx.api(k3, 'deletePhoto', { id: mine.id }), /上げた人と役員/);
  st = gas.ctx.api(k2, 'deletePhoto', { id: mine.id });
  assert.strictEqual(st.photos.length, 1);
  assert.ok(gas.files[mine.id].trashed, 'ドライブではゴミ箱へ');
  assert.ok(gas.ctx.api(kAdmin, 'bootstrap').photoFolderUrl);
  gas.line(group('U3'), '写真');
  const r = gas.privateTo('U3');
  assert.ok(r.includes('kahokuss.github.io/portal/?tab=album') && !r.includes('drive.google'), r);
});
test('Bot: 新着・今日・予定・休み・当番・出欠・エントリーに答える（ボタンつき）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kAdmin, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  const prac = st.events.find((e) => e.date === '2026-10-15');
  gas.ctx.api(kAdmin, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', target: '全員', fee: 500, deadline: '2026-10-22', races: ['100m'] });
  gas.ctx.api(kAdmin, 'setDuty', { key: prac.key, fam: 'U2', on: true });
  gas.ctx.api(kAdmin, 'saveNotice', { title: '集合時間の変更', body: '17:15集合です' });

  const news = gas.line(dm('U2'), '新着');
  assert.ok(news.includes('次の練習') && news.includes('10/15(木)'), news);
  assert.ok(news.includes('練習当番'), 'わが家の当番');
  assert.ok(news.includes('鈴木けんた 未回答'), 'エントリーの未回答');
  assert.ok(news.includes('集合時間の変更'), '新しいお知らせ');
  const last = gas.fetches.filter((f) => /reply$/.test(f.url)).pop();
  assert.ok(last.payload.messages.slice(-1)[0].quickReply.items.some((i) => i.action.text === '休み'), 'ボタンが付く');
  assert.ok(!gas.line(dm('U2'), '新着').includes('新しいお知らせ'), '一度見たお知らせは「新しい」にしない');

  const ab = gas.line(dm('U2'), '休み');
  assert.ok(ab.includes('休みの連絡をします'));
  const btns = gas.lastButtons();
  assert.ok(btns.some((b) => b.type === 'datetimepicker' && /a=abs/.test(b.data)), '日付を選ぶボタン');
  const day = btns.find((b) => b.type === 'postback' && /d=2026-10-15/.test(b.data));
  assert.ok(day && day.label.includes('10/15'), '次の練習の日のボタン');
  // 日にちのボタン → 理由のボタン → 押すと連絡（文字を打たなくてよい）
  assert.ok(gas.postback(dm('U2'), day.data).includes('理由を選んでください'));
  const why = gas.lastButtons().find((b) => b.label === '体調不良');
  assert.ok(gas.postback(dm('U2'), why.data).includes('10/15(木) 鈴木けんたのお休みを連絡しました（体調不良）'));
  const undo = gas.lastButtons().find((b) => b.label === '取り消す');
  assert.ok(gas.postback(dm('U2'), undo.data).includes('取り消しました'));
  assert.strictEqual(gas.rows('休み').filter((x) => x.id).length, 0);
  const r = gas.line(dm('U2'), '休み 明日 体調不良 熱っぽい');
  assert.ok(r.includes('10/15(木) 鈴木けんたのお休みを連絡しました（体調不良・熱っぽい）'), r);
  assert.strictEqual(gas.rows('休み')[0]['メモ'], '熱っぽい');
  assert.ok(gas.line(dm('U1'), '新着').includes('確認していない休みの連絡 1件'), '役員には確認待ち');
  assert.ok(gas.line(dm('U1'), '出欠').includes('鈴木けんた（体調不良・熱っぽい）'), '役員には理由も');
  assert.ok(!gas.line(dm('U3'), '出欠').includes('体調不良'), 'ほかの人には名前だけ');
  assert.ok(gas.line(dm('U2'), '休み取消').includes('取り消しました'));
  assert.strictEqual(gas.rows('休み').length, 0);

  assert.ok(gas.line(dm('U2'), '当番').includes('10/15(木)'));
  assert.ok(gas.line(dm('U2'), '予定').includes('秋季記録会'));
  assert.ok(gas.line(dm('U2'), 'エントリー').includes('鈴木けんた：未回答'));
  assert.ok(gas.line(dm('U2'), '今日').includes('今日の予定はありません'));
  assert.ok(gas.line(dm('U3'), '休み').includes('先にお子さんを登録'));
});
test('Bot：カレンダー・予定のカードから押すだけで、休み・エントリー・アンケート・集金・自主トレ', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kA = gas.login('U1').key;
  gas.login('U2');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kA, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', place: '市営陸上競技場', target: '全員', fee: 500, deadline: '2026-10-25', races: ['100m', '走幅跳'], items: ['水筒'], meetTime: '8:00' });

  // 1対1のトークでは「…」を出してから返事する
  const n0 = gas.fetches.length;
  const cal = gas.line(dm('U2'), 'カレンダー');
  assert.ok(gas.fetches.slice(n0).some((f) => /chat\/loading\/start$/.test(f.url)), '読み込み中の「…」');
  assert.ok(cal.includes('2026年10月'), cal.slice(0, 80));
  const days = gas.lastButtons().filter((b) => /a=day&d=/.test(b.data || ''));
  assert.ok(days.some((b) => /2026-10-15/.test(b.data)), '練習の日を押せる');
  assert.ok(gas.lastButtons().some((b) => b.type === 'datetimepicker'), '日付を選ぶ');
  assert.ok(gas.postback(dm('U2'), 'a=cal&m=2026-11').includes('2026年11月'), '次の月');
  assert.ok(gas.postback(dm('U2'), 'a=day', { date: '2026-11-01' }).includes('秋季記録会'), '日付を選ぶとその日の予定');
  assert.ok(gas.postback(dm('U2'), 'a=day&d=2026-10-16').includes('予定がありません'));

  // 予定のカード → 参加 → 種目を押して選ぶ
  const sched = gas.line(dm('U2'), '予定');
  assert.ok(sched.includes('秋季記録会') && sched.includes('鈴木けんた：未回答') && sched.includes('集合 8:00'), sched);
  const join = gas.lastButtons().find((b) => /a=ent/.test(b.data || '') && /j=%E5%8F%82%E5%8A%A0/.test(b.data));
  const r1 = gas.postback(dm('U2'), join.data);
  assert.ok(r1.includes('出る種目：まだ（役員が登録します）') && !r1.includes('出る種目を押して'), r1);
  assert.ok(gas.postback(dm('U2'), 'a=race&k=' + race.key + '&c=' + encodeURIComponent('鈴木けんた') + '&r=100m').includes('役員が登録します'), '保護者は種目を選べない');
  // 役員なら、参加を押したあと種目を押して選べる
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U2') r[3] = '○'; });
  assert.ok(gas.postback(dm('U2'), join.data).includes('出る種目を押してください'));
  gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '＋100m').data);
  assert.ok(gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '＋走幅跳').data).includes('いま：100m・走幅跳'));
  let ent = gas.rows('エントリー').find((r) => r['子ども'] === '鈴木けんた');
  assert.strictEqual(ent['回答'], '参加');
  assert.strictEqual(ent['種目'], '100m,走幅跳');
  gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '✓100m').data);
  assert.strictEqual(gas.rows('エントリー').find((r) => r['子ども'] === '鈴木けんた')['種目'], '走幅跳', 'もう一度押すと外れる');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U2') r[3] = ''; });
  assert.throws(() => { throw new Error(gas.postback(dm('U2'), 'a=ent&k=' + race.key + '&c=' + encodeURIComponent('山田たろう') + '&j=' + encodeURIComponent('参加'))); }, /登録されていません/, 'よその子は押せない');

  // アンケート
  gas.ctx.api(kA, 'savePoll', { title: '送迎の車を出せますか', options: ['出せる', '出せない'], deadline: '2026-10-30' });
  assert.ok(gas.line(dm('U2'), 'アンケート').includes('まだ答えていません'));
  assert.ok(gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '出せる').data).includes('回答しました：出せる'));
  assert.ok(gas.line(dm('U2'), 'アンケート').includes('わが家の回答：出せる'));

  // 集金（大会の参加費も）
  gas.ctx.api(kA, 'saveFee', { name: '年会費', amount: 3000, target: '全員' });
  const fees = gas.line(dm('U2'), '集金');
  assert.ok(fees.includes('年会費 3000円') && fees.includes('秋季記録会 参加費 500円'), fees);

  // 自主トレ
  // ボタンで：自主トレ → 種類 → 量 → 記録。「昨日の分にする」「取り消す」も押すだけ
  assert.ok(gas.line(dm('U2'), '自主トレ').includes('何をしましたか'));
  assert.ok(gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '縄跳び').data).includes('どれくらい'));
  assert.ok(gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '300回').data).includes('縄跳び 300回 を記録しました'));
  const jump = gas.rows('自主トレ').find((r) => r['種類'] === '縄跳び');
  assert.strictEqual(jump['回数'], '300');
  assert.ok(gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '昨日の分にする').data).includes('の記録にしました'));
  assert.strictEqual(gas.rows('自主トレ').find((r) => r.id === jump.id)['日付'], gas.run('addDays_(today_(), -1)'), '過去の日に直せる');
  assert.ok(gas.line(dm('U2'), '自主トレ 記録').includes('縄跳び 300回'), '最近の記録');
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /tab=train/.test(b.uri)), 'ポータルで直すリンク');
  assert.ok(gas.postback(dm('U2'), 'a=trdel&id=' + jump.id).includes('取り消しました'));
  assert.ok(!gas.rows('自主トレ').some((r) => r.id === jump.id));
  assert.ok(gas.line(dm('U2'), '自主トレ ランニング 3km 20分').includes('ランニング 3km 20分 を記録しました'));
  const tr = gas.rows('自主トレ').find((r) => r['子ども'] === '鈴木けんた');
  assert.strictEqual(tr['距離km'], '3');

  // くわしい入力はポータルへ：役員には足りないもの（タイムテーブル）を入れるボタン、保護者には出ない
  assert.ok(gas.line(dm('U1'), '予定').includes('[📝 タイムテーブルを入れる]'));
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /ev=.+&et=%E3%82%BF/.test(b.uri)), 'タイムテーブルのタブを開くリンク');
  assert.ok(!gas.line(dm('U2'), '予定').includes('タイムテーブルを入れる'));
  assert.strictEqual(gas.ctx.api(kA, 'bootstrap').choices.botId, '@kahoku-test', 'ポータルからBotを開くためのID');
  // メニュー・お知らせ
  // メニューは2段：目的を選ぶ → その中の操作
  const menu = gas.line(dm('U2'), 'メニュー');
  assert.ok(menu.includes('予定を見る') && menu.includes('連絡・回答する') && menu.includes('くわしい入力はポータルで'), menu);
  const sub = gas.postback(dm('U2'), gas.lastButtons().find((b) => b.label === '予定を見る').data);
  assert.ok(sub.includes('カレンダー') && sub.includes('日にちを押すとその日の予定'), sub);
  assert.ok(gas.lastButtons().some((b) => b.type === 'message' && b.text === 'カレンダー'));
  gas.ctx.api(kA, 'saveNotice', { title: '集合時間の変更', body: '8時集合です' });
  assert.ok(gas.line(dm('U2'), 'お知らせ').includes('集合時間の変更'));
  // 新着には次の練習・大会のカードも
  assert.ok(gas.line(dm('U2'), '新着').includes('次の練習・大会'));
});

test('タイムテーブル：大会の種目にない種目を入れると、大会の種目に足す（エントリーで選べる）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', races: ['100m'] });
  const st = gas.ctx.api(kA, 'saveTimetable', { key: race.key, rows: [{ start: '9:00', race: '全体アップ' }, { start: '10:00', race: '100m', group: '3年男子' }, { start: '11:00', race: '2km', group: '3年男子' }] });
  assert.ok(st.message.includes('2km を足した'), st.message);
  assert.deepStrictEqual(plain(st.events.find((e) => e.key === race.key).detail.races), ['100m', '2km'], '全体アップは足さない');
  gas.ctx.api(kA, 'saveEntry', { key: race.key, child: '山田たろう', join: '参加', races: ['2km'] });
  assert.strictEqual(gas.rows('エントリー')[0]['種目'], '2km');
});

test('名前に空白を入れて直すと、空白入りの名前になる（エントリー・記録・休みもそろう）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 川辺りく 3年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', races: ['100m'] });
  gas.ctx.api(kA, 'saveEntry', { key: race.key, child: '川辺りく', join: '参加', races: ['100m'] });
  gas.ctx.api(kA, 'addRecords', { rows: [{ child: '川辺りく', race: '100m', record: '16.2', date: '2026-10-01' }] });
  gas.ctx.api(kA, 'reportAbsence', { child: '川辺りく', date: '2026-10-15', reason: '体調不良' });
  const st = gas.ctx.api(kA, 'saveChildren', { children: [{ name: '川辺 りく', grade: 3, sex: '男' }] });
  assert.deepStrictEqual(plain(st.me.children.map((c) => c.name)), ['川辺 りく']);
  assert.strictEqual(gas.rows('子ども').filter((r) => r['名前']).length, 1, 'ふえない');
  assert.strictEqual(gas.rows('エントリー')[0]['子ども'], '川辺 りく');
  assert.ok(gas.rows('結果').every((r) => !r['子ども'] || r['子ども'] === '川辺 りく'));
  assert.strictEqual(gas.rows('休み').find((r) => r.id)['子ども'], '川辺 りく');
  // 空白なしで書き直しても、空白入りのまま
  gas.ctx.api(kA, 'saveChildren', { children: [{ name: '川辺りく', grade: 3, sex: '男' }] });
  assert.strictEqual(gas.rows('子ども').find((r) => r['名前'])['名前'], '川辺 りく');
  // 名簿（役員）で空白入りにしても同じ
  gas.line(dm('U2'), '登録 海野そら 4年');
  gas.ctx.api(kA, 'saveRoster', { rows: [{ name: '海野 そら', grade: 4 }] });
  assert.ok(gas.rows('子ども').some((r) => r['名前'] === '海野 そら'));
});

test('目標管理：目標とやること（曜日）・チェック・途中目標・監督からのミッション', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const today = gas.run('today_()');
  const wd = new Date(today + 'T00:00:00Z').getUTCDay();
  // 家族が目標を立てる（やることは今日の曜日）
  let st = gas.ctx.api(k2, 'saveGoal', { kind: '自分', child: '鈴木けんた', period: '年間', title: '100mで14.50', race: '100m', target: '14.50', deadline: '2027-09-30', actions: [{ t: '坂ダッシュ 10本', days: [wd] }, { t: '', days: [1] }], startRecords: { '鈴木けんた': '15.40' } });
  assert.ok(st.message.includes('目標を立てました'));
  const g = st.goals.list.find((x) => x.child === '鈴木けんた');
  assert.strictEqual(g.actions.length, 1, '空のやることは入れない');
  assert.strictEqual(g.start, '15.40');
  assert.throws(() => gas.ctx.api(k3, 'saveGoal', { kind: '自分', child: '鈴木けんた', title: 'x', deadline: '2027-01-01' }), /わが家/);
  assert.ok(!gas.ctx.api(k3, 'bootstrap').goals.list.some((x) => x.child === '鈴木けんた'), 'よその家族には見えない（家族だけ）');
  // やることのチェック（家族だけ・先の日はだめ）
  st = gas.ctx.api(k2, 'checkGoalAction', { id: g.id, act: 0, date: today, on: true });
  assert.strictEqual(st.goals.log.length, 1);
  gas.ctx.api(k2, 'checkGoalAction', { id: g.id, act: 0, date: today, on: true });
  assert.strictEqual(gas.rows('目標のやること').filter((r) => r.goalId).length, 1, '2重にならない');
  assert.throws(() => gas.ctx.api(k2, 'checkGoalAction', { id: g.id, act: 0, date: '2099-01-01', on: true }), /先の日/);
  assert.throws(() => gas.ctx.api(k3, 'checkGoalAction', { id: g.id, act: 0, date: today, on: true }), /わが家/);
  // Botの「今日」に今日やること
  assert.ok(gas.line(dm('U2'), '今日').includes('✓ 坂ダッシュ 10本'));
  // 途中目標に分ける
  st = gas.ctx.api(k2, 'splitGoal', { id: g.id, unit: '3ヶ月', steps: [{ deadline: '2027-01-28', target: '15.12', title: '100mで 15.12' }, { deadline: '2027-04-28', target: '14.85', title: '100mで 14.85' }, { deadline: '2028-01-01', title: '期限より先は入れない' }] });
  assert.ok(st.message.includes('2つ'));
  assert.strictEqual(st.goals.list.filter((x) => x.parent === g.id).length, 2);
  // 監督（役員）からのミッション：何人でもまとめて
  // ミッションは監督に言われた目標。ふつうは親がわが家の子に入れる（よその子にはまとめて入れられない）
  assert.throws(() => gas.ctx.api(k2, 'saveGoal', { kind: 'ミッション', child: '山田たろう', title: 'x', deadline: '2026-11-01' }), /わが家/);
  st = gas.ctx.api(k2, 'saveGoal', { kind: 'ミッション', child: '鈴木けんた', children: ['山田たろう'], from: '監督', period: '大会', title: 'スタートで出遅れない', deadline: '2026-11-01' });
  assert.ok(st.message.includes('ミッションを入れました'));
  assert.ok(!gas.rows('目標').some((r) => r['子ども'] === '山田たろう'), 'まとめては入れられない');
  // 役員（練習の当番・係も）はまとめて何人にも
  st = gas.ctx.api(kA, 'saveGoal', { kind: 'ミッション', children: ['鈴木けんた', '佐藤さくら'], from: '監督', period: '大会', title: '次の大会で自己ベスト', race: '100m', deadline: '2026-11-01', note: 'スタートを意識' });
  assert.ok(st.message.includes('2人にミッション'));
  const m = gas.ctx.api(k2, 'bootstrap').goals.list.find((x) => x.kind === 'ミッション' && x.title === '次の大会で自己ベスト');
  assert.ok(m && m.by === '監督' && m.note === 'スタートを意識' && m.canEdit, '家族にも見えて、わが家の子の分は直せる');
  st = gas.ctx.api(k2, 'setGoalDone', { id: m.id, done: true });
  assert.ok(st.message.includes('達成'), '達成は家族もつけられる');
  assert.strictEqual(gas.ctx.api(kA, 'bootstrap').goals.list.filter((x) => x.kind === 'ミッション').length, 3, '役員はみんなの分が見られる');
  // 練習当番の家は、その日（前後1日）はまとめて入れられる
  gas.run(`appendRow_(SHEETS.DUTIES, { eventKey: 'p1', '日付': today_(), '種類': '練習', '家族ID': 'U3' })`);
  st = gas.ctx.api(k3, 'saveGoal', { kind: 'ミッション', children: ['鈴木けんた', '山田たろう'], from: '監督', period: '月', title: '腕ふりを大きく', deadline: '2026-11-30' });
  assert.ok(st.message.includes('2人にミッション'), st.message);
  // 消すと途中目標は残る（親を付けかえ）
  gas.ctx.api(k2, 'deleteGoal', { id: g.id });
  assert.ok(gas.ctx.api(k2, 'bootstrap').goals.list.filter((x) => x.child === '鈴木けんた' && x.kind === '自分').every((x) => !x.parent));
});

test('目標の様子：Botの「今日」に連続日数とペース、週のふりかえり、コーチに「止まっている子」', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 2年');
  const kA = gas.login('U1').key;
  gas.login('U2'); gas.login('U3');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const today = gas.run('today_()');
  const ago = (n) => gas.run('addDays_(today_(), ' + (-n) + ')');
  const goal = (id, child, acts) => gas.run(`appendRow_(SHEETS.GOALS, { id: '${id}', '子ども': '${child}', '種類': '自分', '期間': '年間', 'タイトル': '100mで14.50', '種目': '100m', '目標記録': '14.50', '期限': addDays_(today_(), 200), 'やること': JSON.stringify(${JSON.stringify(acts)}), '日時': addDays_(today_(), -10) + ' 10:00' })`);
  goal('g1', '鈴木けんた', [{ t: '坂ダッシュ', days: [0, 1, 2, 3, 4, 5, 6] }]);
  goal('g2', '佐藤さくら', [{ t: '縄跳び', days: [0, 1, 2, 3, 4, 5, 6] }]);
  [1, 2, 3].forEach((n) => gas.run(`appendRow_(SHEETS.GOAL_LOG, { goalId: 'g1', 'やること': '0', '日付': '${ago(n)}', '子ども': '鈴木けんた' })`));
  gas.ctx.api(kA, 'addRecords', { rows: [{ child: '鈴木けんた', race: '100m', record: '15.20', date: ago(60), kind: '練習' }, { child: '鈴木けんた', race: '100m', record: '14.90', date: ago(10), kind: '練習' }] });
  const st = gas.run("kidGoalStats_('鈴木けんた', today_())");
  assert.strictEqual(st.streak, 3, '3日連続（今日はまだなので昨日から）');
  assert.strictEqual(st.done7, 3);
  assert.ok(st.pace && st.pace.race === '100m', 'ペース予想');
  const td = gas.line(dm('U2'), '今日');
  assert.ok(td.includes('🔥 3日連続') && td.includes('100m：') && td.includes('この7日 3/7'), td);
  const rv = gas.line(dm('U2'), 'ふりかえり');
  assert.ok(rv.includes('のふりかえり') && rv.includes('坂ダッシュ'), rv);
  // ミッション：やることが止まっている子（さくら）と、できている子（けんた）
  gas.ctx.api(kA, 'saveGoal', { kind: 'ミッション', children: ['鈴木けんた', '佐藤さくら', '山田たろう'], period: '大会', title: '次の大会で自己ベスト', race: '100m', deadline: '2026-11-01' });
  const mk = gas.ctx.api(kA, 'bootstrap').goals.missionKids;
  assert.strictEqual(mk['鈴木けんた'].done7, 3);
  assert.ok(mk['佐藤さくら'].plan7 > 0 && mk['佐藤さくら'].done7 === 0, '止まっている');
  assert.strictEqual(mk['山田たろう'].hasActs, false, 'やること未定');
  assert.deepStrictEqual(plain(gas.ctx.api(gas.login('U2').key, 'bootstrap').goals.missionKids), {}, '保護者には出さない');
});

test('参考動画：だれでも足せる（YouTubeは題名を自動で）・同じ動画は2重にしない・消せるのは足した人と役員・やることに付けられる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(k2, 'addVideo', { url: 'https://youtu.be/abcdefghijk?si=xyz', kind: 'スタート', memo: '一歩目' });
  assert.ok(st.message.includes('スタートのコツ（テスト）'), st.message);
  const v = st.videos[0];
  assert.ok(v.yt === 'abcdefghijk' && v.kind === 'スタート' && v.mine && v.by === '鈴木');
  assert.throws(() => gas.ctx.api(k3, 'addVideo', { url: 'https://www.youtube.com/watch?v=abcdefghijk' }), /もう入っています/);
  assert.throws(() => gas.ctx.api(k3, 'addVideo', { url: 'javascript:alert(1)' }), /https/);
  st = gas.ctx.api(k3, 'addVideo', { url: 'https://example.com/drill', title: '縄跳びの練習', kind: 'なわとび' });
  assert.strictEqual(st.videos.length, 2);
  assert.ok(!gas.ctx.api(k3, 'bootstrap').videos.find((x) => x.id === v.id).mine, 'ほかの人のは自分のではない');
  assert.throws(() => gas.ctx.api(k3, 'deleteVideo', { id: v.id }), /足した人と役員/);
  // やることに動画を付ける
  st = gas.ctx.api(k2, 'saveGoal', { kind: '自分', child: '鈴木けんた', period: '月', title: 'スタート', deadline: '2026-11-30', actions: [{ t: 'スタート練習', days: [1], v: v.id }] });
  assert.strictEqual(st.goals.list.find((g) => g.title === 'スタート').actions[0].v, v.id);
  st = gas.ctx.api(kA, 'deleteVideo', { id: v.id });
  assert.strictEqual(st.videos.length, 1, '役員は消せる');
});

test('資料の保存：LINEのブラウザ向けに、ふつうのブラウザで開く保存用ページ（10分・1回だけ）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
  const st = gas.ctx.api(kA, 'addDoc', { key: race.key, kind: '要項', name: '大会要項', data: pdf });
  const doc = st.docs.find((d) => d.name === '大会要項');
  const r = gas.ctx.api(gas.login('U2').key, 'docLink', { id: doc.id });
  const token = r.url.match(/\?dl=([A-Za-z0-9]+)/)[1];
  const html = gas.ctx.doGet({ parameter: { dl: token } }).getContent();
  assert.ok(html.includes('download="大会要項.pdf"') && html.includes('data:application/pdf;base64,'), '保存のボタン');
  assert.ok(gas.ctx.doGet({ parameter: { dl: token } }).getContent().includes('期限が切れました'), '1回だけ');
  assert.ok(gas.ctx.doGet({ parameter: { dl: 'zzz' } }).getContent().includes('期限が切れました'));
});

test('種目を外す：大会の種目・エントリーの種目から外し、えらべば時刻表の行も消す（役員・当番）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveRace', { key: race.key, title: '秋季記録会', date: '2026-11-01', races: ['100m', '園児600m'] });
  gas.ctx.api(kA, 'saveTimetable', { key: race.key, rows: [{ start: '9:45', race: '園児600m' }, { start: '10:00', race: '100m', group: '3年' }] });
  gas.ctx.api(kA, 'saveEntry', { key: race.key, child: '山田たろう', join: '参加', races: ['100m', '園児600m'] });
  assert.throws(() => gas.ctx.api(k2, 'removeEventRace', { key: race.key, race: '園児600m' }), /役員/);
  const st = gas.ctx.api(kA, 'removeEventRace', { key: race.key, race: '園児600m', withTimetable: true });
  assert.ok(st.message.includes('1人のエントリーからも') && st.message.includes('時刻表の 1行も'), st.message);
  assert.deepStrictEqual(plain(st.events.find((e) => e.key === race.key).detail.races), ['100m']);
  assert.strictEqual(gas.rows('エントリー')[0]['種目'], '100m');
  assert.ok(!gas.rows('タイムテーブル').some((r) => r['種目'] === '園児600m'));
});

test('スプレッドシート: 書きかえてよい列は緑、裏方の列はかくし、「使い方」を前に', () => {
  const gas = createGas();
  gas.init();
  gas.run('decorateSheets_(); decorateSheets_();');
  const ss = gas.ctx.SpreadsheetApp.openById(gas.props.SPREADSHEET_ID);
  assert.deepStrictEqual(ss.getSheets().slice(0, 2).map((x) => x.getName()), ['使い方', '予定入力']);
  const fam = gas.sheet('家族');
  assert.strictEqual(fam.backgrounds[4], '#d9ead3', '役員の列は緑');
  assert.strictEqual(fam.backgrounds[1], '#eeeeee', 'userId は灰色');
  assert.ok(fam.hidden.includes(1) && fam.hidden.includes(3), 'userId とポータルキーはかくす');
  assert.strictEqual(fam.protections.filter((p) => p.desc === '自動で入る列：userId').length, 1, '2回実行しても保護は1つ');
  assert.ok(gas.sheet('使い方').data[0][0].includes('ポータルとLINE Botのデータ'));
});
test('ダウン: グループの「ダウン入ります」で時刻だけ記録（返事なし）、ポータルとBotに出る', () => {
  const gas = createGas({ now: '2026-10-15T18:20:00+09:00' });
  gas.init();
  const jst = (x) => new Date(x + '+09:00');
  gas.calendar.add({ title: '通常練習', start: jst('2026-10-15T17:00:00'), end: jst('2026-10-15T18:30:00'), location: '第二小学校' });
  Object.assign(gas.profiles, { U1: '山田', U2: '鈴木', U3: '佐藤' });
  ['U1', 'U2', 'U3'].forEach((u) => gas.members.add(u));
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kAdmin, 'bootstrap');
  const before = gas.fetches.length;
  assert.strictEqual(gas.line(group('U3'), 'ダウン入ります！'), '', 'グループには返さない');
  assert.strictEqual(gas.fetches.slice(before).filter((f) => /push|reply/.test(f.url)).length, 0, '通数は使わない');
  let st = gas.ctx.api(k3, 'bootstrap');
  assert.strictEqual(st.events[0].down, '18:20');
  assert.ok(gas.line(dm('U2'), '今日').includes('ダウンに入りました（18:20）'));
  assert.strictEqual(gas.line(group('U3'), 'ダウンジャケット忘れた'), '', 'ほかの話には反応しない');
  assert.strictEqual(gas.ctx.api(k3, 'bootstrap').events[0].down, '18:20');
  assert.throws(() => gas.ctx.api(k2, 'markDown', { key: st.events[0].key }), /大会係の人だけ|当番の人だけ/);
  gas.ctx.api(kAdmin, 'setDuty', { key: st.events[0].key, fam: 'U2', on: true });
  st = gas.ctx.api(k2, 'markDown', { key: st.events[0].key, clear: true });
  assert.strictEqual(st.events[0].down, '');
});
test('変更連絡: 読み取り（日にち・時刻・場所・中止）', () => {
  const gas = createGas({ now: '2026-10-20T18:40:00+09:00' });
  const parse = (x) => plain(gas.run('parseScheduleNotice_(' + JSON.stringify(x) + ', "2026-10-20")'));
  assert.deepStrictEqual(parse('次の木曜日の練習について連絡です🫡\n\n16時50分から競技場で練習します🏃\n暗くなるのが早いので、少し早めに始められたらと思います。'), { date: '2026-10-22', start: '16:50', end: '', place: '競技場', cancel: false });
  assert.deepStrictEqual(parse('明日の練習は雨のため中止です'), { date: '2026-10-21', start: '', end: '', place: '', cancel: true });
  assert.deepStrictEqual(parse('10/24(土)の練習は9時〜11時、場所：河北中学校'), { date: '2026-10-24', start: '09:00', end: '11:00', place: '河北中学校', cancel: false });
  assert.deepStrictEqual(parse('来週の火曜の練習は5時半からです'), { date: '2026-10-27', start: '17:30', end: '', place: '', cancel: false });
  assert.strictEqual(parse('今日の練習ありがとうございました！'), null, '時刻・場所・中止がなければ連絡ではない');
  assert.strictEqual(parse('お疲れ様です！用事の為お休みします'), null);
});

test('変更連絡: グループの連絡を練習に結びつけ（返事なし）、役員がボタンで予定に反映', () => {
  const gas = createGas({ now: '2026-10-20T18:40:00+09:00' });
  gas.init();
  const jst = (x) => new Date(x + '+09:00');
  gas.calendar.add({ title: '練習', start: jst('2026-10-22T17:00:00'), end: jst('2026-10-22T18:30:00'), location: '第二小学校' });
  gas.calendar.add({ title: '練習', start: jst('2026-10-21T17:00:00'), end: jst('2026-10-21T18:30:00'), location: '第二小学校' });
  Object.assign(gas.profiles, { U1: '山田', U2: '彩' });
  ['U1', 'U2'].forEach((u) => gas.members.add(u));
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kAdmin, 'bootstrap');
  const before = gas.fetches.filter((f) => /push|reply/.test(f.url)).length;
  assert.strictEqual(gas.line(group('U2'), '次の木曜日の練習について連絡です\n16時50分から競技場で練習します'), '');
  gas.line(group('U2'), '明日の練習は雨のため中止です');
  gas.line(group('U2'), '10/31の練習は9時から河北中で練習します');
  assert.strictEqual(gas.fetches.filter((f) => /push|reply/.test(f.url)).length, before, '返事はしない（通数なし）');
  let st = gas.ctx.api(k2, 'bootstrap');
  const notes = st.comments.filter((c) => c.kind === '変更連絡');
  assert.strictEqual(notes.length, 3);
  const thu = st.events.find((e) => e.date === '2026-10-22');
  assert.strictEqual(notes[0].key, thu.key, '木曜の練習に結びつく');
  assert.ok(gas.line(dm('U1'), '予定').includes('📣 変更連絡あり（彩さん）'));
  assert.ok(gas.line(dm('U1'), '新着').includes('予定にまだ反映していない変更連絡 3件'));
  assert.throws(() => gas.ctx.api(k2, 'applyNotice', { id: notes[0].id }), /役員だけ/);
  st = gas.ctx.api(kAdmin, 'applyNotice', { id: notes[0].id });
  const moved = st.events.find((e) => e.key === thu.key);
  assert.deepStrictEqual([moved.start, moved.end, moved.place], ['16:50', '18:20', '競技場'], '長さはそのまま');
  st = gas.ctx.api(kAdmin, 'applyNotice', { id: notes[1].id });
  assert.strictEqual(st.events.find((e) => e.date === '2026-10-21').cancelled, true, '中止');
  st = gas.ctx.api(kAdmin, 'applyNotice', { id: notes[2].id });
  const made = st.events.find((e) => e.date === '2026-10-31');
  assert.deepStrictEqual([made.start, made.end, made.place], ['09:00', '10:30', '河北中'], '予定にない日は練習をつくる');
  assert.ok(st.comments.filter((c) => c.kind === '変更連絡').every((c) => c.measure === '予定に反映しました'));
});

test('変更連絡: 「今週の土曜日」「雨の場合は15時30分頃に連絡」「〜に変更です」', () => {
  const gas = createGas({ now: '2026-10-23T08:40:00+09:00' });
  const parse = (x, d) => plain(gas.run('parseScheduleNotice_(' + JSON.stringify(x) + ', ' + JSON.stringify(d) + ')'));
  assert.deepStrictEqual(parse('今週の土曜日の練習について連絡です🏃\n\nスポレク出場選手は16時から総産で練習があります。\n雨の場合は15時30分頃に有無等の連絡をします。\nよろしくお願いします', '2026-10-22'),
    { date: '2026-10-24', start: '16:00', end: '', place: '総産', cancel: false }, '15時30分は終わりの時刻ではない');
  assert.deepStrictEqual(parse('明日の練習について連絡です\n\n13時30分から河北小の体育館に変更です🏃\n\nよろしくお願いします', '2026-10-23'),
    { date: '2026-10-24', start: '13:30', end: '', place: '河北小の体育館', cancel: false });
  assert.deepStrictEqual(parse('土曜の練習は9時〜11時です', '2026-10-23'), { date: '2026-10-24', start: '09:00', end: '11:00', place: '', cancel: false }, '幅で書けば終わりの時刻も');
});
test('ダウン: 「ダウンです。」でも記録する', () => {
  const gas = createGas();
  assert.ok(gas.run("DOWN_PATTERN.test('ダウンです。')"));
  assert.ok(gas.run("DOWN_PATTERN.test('今からダウンします')"));
  assert.ok(!gas.run("DOWN_PATTERN.test('ダウンジャケット忘れた')"));
});
test('Bot: 今月の通数を使い切ったら、グループには「1対1で送って」と案内（返信は無料）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.quotaUsed.n = 200;
  const r = gas.line(group('U1'), '新着');
  assert.ok(r.includes('無料の通数を使い切った') && !r.includes('友だち追加'), r);
  assert.ok(gas.line(dm('U1'), '新着').includes('新着'), '1対1のトークは返信なので使える');
});
test('役員: 役員がポータルでほかの人を役員にでき、最後の1人は外せない', () => {
  const gas = setupClub();
  const kAdmin = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(k2, 'setAdmin', { userId: 'U2', on: true }), /役員だけ/);
  assert.throws(() => gas.ctx.api(kAdmin, 'setAdmin', { userId: 'U1', on: false }), /1家族もいなくなる/);
  gas.ctx.api(kAdmin, 'setAdmin', { userId: 'U2', on: true });
  assert.strictEqual(gas.ctx.api(k2, 'bootstrap').me.admin, true);
  gas.ctx.api(k2, 'setAdmin', { userId: 'U1', on: false });
  assert.strictEqual(gas.ctx.api(kAdmin, 'bootstrap').me.admin, false);
});
test('予定を表でまとめて直す: 何件かまとめて直し・中止できる', () => {
  const gas = setupClub();
  const k = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const evs = gas.ctx.api(k, 'bootstrap').events.filter((e) => e.type === '練習');
  assert.throws(() => gas.ctx.api(k2, 'bulkEditEvents', { rows: [] }), /役員だけ/);
  const st = gas.ctx.api(k, 'bulkEditEvents', { rows: [
    { key: evs[0].key, date: evs[0].date, start: '16:50', end: '18:20', title: '練習', place: '競技場' },
    { key: evs[1].key, cancel: true },
    { key: 'nope', date: '2026-10-30', title: 'x' },
  ] });
  assert.ok(st.message.startsWith('2件を直しました') && st.message.includes('直せなかったもの'), st.message);
  const a = st.events.find((e) => e.key === evs[0].key);
  assert.deepStrictEqual([a.start, a.end, a.place], ['16:50', '18:20', '競技場']);
  assert.strictEqual(st.events.find((e) => e.key === evs[1].key).cancelled, true);
});
test('PCログイン: スマホで出した番号でPCから入れる（5分・1回だけ・まちがいが続いたら止める）', () => {
  const gas = setupClub();
  const k = gas.login('U2').key;
  const post = (body) => JSON.parse(gas.ctx.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } }).text);
  const c = gas.ctx.api(k, 'pcCode');
  assert.ok(/^\d{6}$/.test(c.code));
  const r = post({ action: 'codeLogin', payload: { code: c.code } });
  assert.strictEqual(r.ok.key, k, '同じ人としてログイン');
  assert.ok(post({ action: 'codeLogin', payload: { code: c.code } }).error.includes('ちがうか'), '1回だけ');
  for (let i = 0; i < 20; i++) post({ action: 'codeLogin', payload: { code: '000000' } });
  const c2 = gas.ctx.api(k, 'pcCode');
  assert.ok(post({ action: 'codeLogin', payload: { code: c2.code } }).error.includes('待って'), 'まちがいが続いたら止める');
});
test('陣地: 大会の日の「場所を取りました」と写真が、その大会の陣地に入る（返事なし）', () => {
  const gas = createGas({ now: '2026-10-18T07:10:00+09:00' });
  gas.init();
  gas.calendar.add({ title: '打吹・羽衣クロスカントリー大会', start: new Date('2026-10-18T00:00:00+09:00'), end: new Date('2026-10-19T00:00:00+09:00'), allDay: true });
  Object.assign(gas.profiles, { U1: '山田', U2: '鈴木' });
  ['U1', 'U2'].forEach((u) => gas.members.add(u));
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const k = gas.login('U2').key;
  gas.ctx.api(k, 'bootstrap');
  const before = gas.fetches.filter((f) => /push|reply/.test(f.url)).length;
  assert.strictEqual(gas.line(group('U1'), 'おはようございます☀\n本部に向かって右側の階段に場所を取りました。'), '');
  gas.ctx.doPost({ parameter: { token: 'hook' }, postData: { contents: JSON.stringify({ events: [{ type: 'message', webhookEventId: 'img1', replyToken: 'r', timestamp: new Date('2026-10-18T07:11:00+09:00').getTime(), source: group('U1'), message: { type: 'image', id: 'm1' } }] }) } });
  assert.strictEqual(gas.fetches.filter((f) => /push|reply/.test(f.url)).length, before, '返事はしない');
  const st = gas.ctx.api(k, 'bootstrap');
  const t = st.tasks.find((x) => x.kind === '陣地');
  assert.ok(t && t.memo.includes('右側の階段') && t.photos.length === 1, JSON.stringify(t));
  assert.ok(gas.line(dm('U2'), '今日').includes('📍 陣地：おはようございます☀ 本部に向かって右側の階段'));
  const st2 = gas.ctx.api(k, 'setTask', { key: t.key, kind: '陣地', target: '', memo: '本部の右の階段（青いシート）', done: true });
  assert.strictEqual(st2.tasks.find((x) => x.kind === '陣地').memo, '本部の右の階段（青いシート）', 'だれでも直せる');
});
test('速さ: 読んだ表を覚えて使い回し、書きこんだら版を上げて読み直す', () => {
  const gas = setupClub();
  delete gas.props.NO_TABLE_CACHE;
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const k = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.run('invalidateAllTables_()');
  let reads = 0;
  const orig = gas.sheet('予定').getRange.bind(gas.sheet('予定'));
  gas.sheet('予定').getRange = (...a) => { reads++; return orig(...a); };
  gas.ctx.api(k, 'bootstrap');
  const first = reads;
  gas.cacheCalls.n = 0;
  gas.ctx.api(k, 'bootstrap');
  assert.strictEqual(reads, first, '2回目はシートを読まない');
  assert.ok(gas.cacheCalls.n <= 4, '覚えている表はまとめて1回で取り出す（往復 ' + gas.cacheCalls.n + '回）');
  let st = gas.ctx.api(k, 'savePractices', { dates: ['2026-10-28'], start: '17:00', end: '18:30', title: '練習', place: 'A' });
  assert.ok(st.events.some((e) => e.date === '2026-10-28'), '書きこんだら新しい内容');
  gas.sheet('子ども').data[1][1] = '4';
  assert.strictEqual(gas.ctx.api(k, 'bootstrap').kids[0].grade, 3, '手で直しても、編集のトリガーが来るまでは前のまま');
  gas.ctx.onScheduleSheetEdit({ range: { getSheet: () => gas.sheet('子ども') } });
  assert.strictEqual(gas.ctx.api(k, 'bootstrap').kids[0].grade, 4, '編集のトリガーで読み直す');
});
test('ポータル画面: URLに付けたキーでは開けない（ログインが必要）', () => {
  const gas = setupClub();
  const k = gas.login('U1').key;
  const html = gas.ctx.doGet({ parameter: { k: k } }).getContent();
  assert.ok(html.includes('var KEY = "";'));
  assert.ok(html.includes('access.line.me/oauth2/v2.1/authorize'));
  assert.ok(html.includes(encodeURIComponent('https://script.google.com/macros/s/TEST/exec')), 'Apps Script の画面から始めたログインは Apps Script に戻る');
});

test('既読・アンケート・集金（未納は本人と役員だけに見える）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤ゆい 2年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  // 既読
  gas.ctx.api(kA, 'saveNotice', { title: 'ゼッケン配布', body: '次の練習で', important: true });
  let st = gas.ctx.api(k2, 'bootstrap');
  const n = st.notices[0];
  assert.ok(n.important && !n.read && n.unread === undefined, '保護者には既読の一覧を見せない');
  assert.strictEqual(gas.ctx.api(k2, 'markRead', { ids: [n.id] }), '', '既読は軽く返す');
  gas.ctx.api(k2, 'markRead', { ids: [n.id] });
  assert.ok(gas.ctx.api(k2, 'bootstrap').notices[0].read);
  st = gas.ctx.api(kA, 'bootstrap');
  assert.strictEqual(st.notices[0].readCount, 1, '2回押しても1人');
  assert.ok(st.notices[0].unread.includes('佐藤') && !st.notices[0].unread.includes('鈴木'), JSON.stringify(st.notices[0]));
  // アンケート
  assert.throws(() => gas.ctx.api(k2, 'savePoll', { title: 'x', options: ['a', 'b'] }), /役員/);
  gas.ctx.api(kA, 'savePoll', { title: '送迎の車を出せますか', options: ['出せる', '出せない'], deadline: '2026-10-30' });
  let p = gas.ctx.api(k2, 'bootstrap').polls[0];
  gas.ctx.api(k2, 'answerPoll', { id: p.id, answers: ['出せる', 'ずる'] });
  gas.ctx.api(k3, 'answerPoll', { id: p.id, answers: ['出せない'] });
  gas.ctx.api(k3, 'answerPoll', { id: p.id, answers: ['出せる'] });
  p = gas.ctx.api(kA, 'bootstrap').polls[0];
  assert.deepStrictEqual(plain(p.counts), { '出せる': 2, '出せない': 0 }, '答え直しは上書き・選択肢にないものは捨てる');
  assert.strictEqual(p.total, 2);
  assert.ok(p.unanswered.some((x) => x.includes('山田')), JSON.stringify(p.unanswered));
  gas.ctx.api(kA, 'closePoll', { id: p.id });
  assert.throws(() => gas.ctx.api(k2, 'answerPoll', { id: p.id, answers: ['出せない'] }), /締め切/);
  gas.ctx.api(kA, 'closePoll', { id: p.id, reopen: true });
  assert.ok(!gas.ctx.api(k2, 'bootstrap').polls[0].closed);
  // 集金
  gas.ctx.api(kA, 'saveFee', { name: '年会費', amount: '３,０００', target: '3年生以上', deadline: '2026-11-30' });
  let f = gas.ctx.api(kA, 'bootstrap').fees[0];
  assert.strictEqual(f.amount, 3000);
  assert.deepStrictEqual(plain(f.kids).sort(), ['山田たろう', '鈴木けんた'].sort(), '対象の学年だけ');
  gas.ctx.api(kA, 'setFeePaid', { id: f.id, child: '山田たろう', paid: true });
  assert.throws(() => gas.ctx.api(k2, 'setFeePaid', { id: f.id, child: '鈴木けんた', paid: true }), /役員/);
  const f2 = gas.ctx.api(k2, 'bootstrap').fees[0];
  assert.deepStrictEqual(plain(f2.kids), ['鈴木けんた'], '保護者には自分の子の分だけ');
  assert.deepStrictEqual(plain(f2.paid), [], 'ほかの家が払ったかは見えない');
  assert.strictEqual(gas.ctx.api(k3, 'bootstrap').fees[0].kids.length, 0, '対象外の家');
  gas.ctx.api(kA, 'setFeePaid', { id: f.id, child: '山田たろう', paid: false });
  assert.deepStrictEqual(plain(gas.ctx.api(kA, 'bootstrap').fees[0].paid), []);
  // 催促は手作業：LINEには送らず、催促した日だけ記録（役員だけ）
  gas.ctx.api(kA, 'setFeePaid', { id: f.id, child: '山田たろう', paid: true });
  assert.throws(() => gas.ctx.api(k2, 'feeRemind', { id: f.id }), /役員/);
  const before = gas.fetches.length;
  st = gas.ctx.api(kA, 'feeRemind', { id: f.id });
  assert.ok(/催促した/.test(st.message), st.message);
  assert.ok(!gas.fetches.slice(before).some((x) => /message\/push/.test(x.url)), 'LINEには送らない');
  assert.ok(gas.ctx.api(kA, 'bootstrap').fees[0].remindAt, '催促した日');
  // 予算：科目ごと（同じ年度・区分・科目は上書き）、会計の記録に科目
  st = gas.ctx.api(kA, 'saveBudget', { fy: 2026, kind: '支出', cat: '用具・消耗品', amount: '２０,０００' });
  st = gas.ctx.api(kA, 'saveBudget', { fy: 2026, kind: '支出', cat: '用具・消耗品', amount: 25000 });
  assert.deepStrictEqual(plain(st.budget).map((b) => [b.fy, b.kind, b.cat, b.amount]), [[2026, '支出', '用具・消耗品', 25000]]);
  assert.throws(() => gas.ctx.api(k2, 'saveBudget', { fy: 2026, kind: '支出', cat: 'x', amount: 1 }), /役員/);
  assert.strictEqual(gas.ctx.api(k2, 'bootstrap').budget.length, 0, '予算は役員だけに見える');
  st = gas.ctx.api(kA, 'saveLedger', { kind: '支払い', amount: 4800, cat: '用具・消耗品', payee: 'スポーツ店' });
  assert.strictEqual(plain(st.ledger)[0].cat, '用具・消耗品');
  // 会計の記録を直す（前の値は修正履歴に）・領収書を付ける・取り消す（行は残る）
  const lid = plain(st.ledger)[0].id;
  assert.throws(() => gas.ctx.api(k2, 'updateLedger', { id: lid, amount: 100 }), /役員/);
  st = gas.ctx.api(kA, 'updateLedger', { id: lid, amount: '５,０００', cat: '用具・消耗品' });
  assert.ok(/4800→5000/.test(st.message), st.message);
  assert.strictEqual(plain(st.ledger)[0].amount, 5000);
  assert.ok(/4800→5000/.test(gas.rows('会計').find((x) => x.id === lid)['修正履歴']), '修正履歴が残る');
  st = gas.ctx.api(kA, 'ledgerPhoto', { id: lid, data: 'data:image/jpeg;base64,' + Buffer.from('jpg').toString('base64') });
  assert.ok(plain(st.ledger)[0].photo, '領収書の写真');
  st = gas.ctx.api(kA, 'deleteLedger', { id: lid });
  assert.ok(!plain(st.ledger).some((x) => x.id === lid), '取り消した記録は出ない');
  assert.ok(gas.rows('会計').find((x) => x.id === lid)['取消'], 'シートには「取消」として残る');
  st = gas.ctx.api(kA, 'bootstrap');
  st = gas.ctx.api(kA, 'saveBudget', { id: st.budget[0].id, remove: true });
  assert.strictEqual(st.budget.length, 0);
});

test('練習の出席（✓）と休みは入れかわる・練習のタイムは記録になり、同じ本目は上書き', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 1年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(k2, 'bootstrap');
  const prac = st.events.find((e) => e.date === '2026-10-15');
  assert.throws(() => gas.ctx.api(k2, 'setAttend', { key: prac.key, child: '山田たろう', on: true }), /お子さん/);
  gas.ctx.api(k2, 'reportAbsence', { child: '鈴木けんた', date: prac.date, reason: '体調不良' });
  gas.ctx.api(k2, 'setAttend', { key: prac.key, child: '鈴木けんた', on: true });
  st = gas.ctx.api(k2, 'bootstrap');
  assert.deepStrictEqual(plain(st.attends.map((a) => a.child)), ['鈴木けんた']);
  assert.ok(!st.absences.some((a) => a.child === '鈴木けんた'), '出席にすると休みは消える');
  gas.ctx.api(k2, 'reportAbsence', { child: '鈴木けんた', date: prac.date, reason: '家の都合' });
  st = gas.ctx.api(k2, 'bootstrap');
  assert.strictEqual(st.attends.length, 0, '休みにすると出席は消える');
  // タイム
  assert.throws(() => gas.ctx.api(k2, 'saveTimes', { key: prac.key, name: '加速走', run: 1, rows: [{ child: '鈴木けんた', race: '50m', record: '9.43' }] }), /当番/);
  // 加速走は、区分が空の古い記録でも「練習」に（公式にしない）
  gas.sheet('結果').data.push(['2026-10-01 10:00', 'race-x', '2026-10-01 記録会', '鈴木けんた', '50m', '8.90', '加速走 2本目', 'U1', '山田', 'old1', '', '', '']);
  const oldR = gas.ctx.api(kA, 'bootstrap').results.find((r) => r.id === 'old1');
  assert.ok(oldR && oldR.kind === '練習', '加速走は練習 ' + JSON.stringify(oldR));
  gas.ctx.api(kA, 'saveTimes', { key: prac.key, name: '加速走', run: 1, rows: [{ child: '鈴木けんた', race: '50m', record: '9.43' }, { child: '山田たろう', race: '100m', record: '１７．１４' }, { child: 'だれか', race: '50m', record: '1' }] });
  gas.ctx.api(kA, 'saveTimes', { key: prac.key, name: '加速走', run: 1, rows: [{ child: '鈴木けんた', race: '50m', record: '9.38' }, { child: '山田たろう', race: '100m', record: '' }] });
  gas.ctx.api(kA, 'saveTimes', { key: prac.key, name: '加速走', run: 2, rows: [{ child: '鈴木けんた', race: '50m', record: '9.48' }] });
  const res = gas.ctx.api(k2, 'bootstrap').results.filter((r) => r.key === prac.key);
  assert.deepStrictEqual(plain(res.map((r) => [r.child, r.race, r.record, r.memo, r.kind])).sort(), [['鈴木けんた', '50m', '9.38', '加速走 1本目', '練習'], ['鈴木けんた', '50m', '9.48', '加速走 2本目', '練習']]);
});

test('自主トレ：家族だけが見られる・直す・消す・先の日は入れられない', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const st0 = gas.ctx.api(k2, 'bootstrap');
  assert.throws(() => gas.ctx.api(k2, 'saveTraining', { date: st0.today, child: '山田たろう', kind: 'ランニング', km: 3 }), /わが家/);
  assert.throws(() => gas.ctx.api(k2, 'saveTraining', { date: '2099-01-01', child: '鈴木けんた', kind: 'ランニング', km: 3 }), /先の日/);
  assert.throws(() => gas.ctx.api(k2, 'saveTraining', { date: st0.today, child: '鈴木けんた', kind: '腹筋' }), /どれか/);
  gas.ctx.api(k2, 'saveTraining', { date: st0.today, child: '鈴木けんた', kind: 'ランニング', km: '３．５', min: 25, feel: '◎' });
  gas.ctx.api(k2, 'saveTraining', { date: st0.today, child: '鈴木けんた', kind: '腹筋', count: 30 });
  let t = gas.ctx.api(k2, 'bootstrap').training;
  assert.strictEqual(t.length, 2);
  assert.ok(t.some((x) => x.kind === 'ランニング' && x.km === 3.5 && x.min === 25 && x.feel === '◎'));
  assert.strictEqual(gas.ctx.api(kA, 'bootstrap').training.length, 0, '役員でもほかの家の記録は見えない');
  const run = t.find((x) => x.kind === 'ランニング');
  assert.throws(() => gas.ctx.api(kA, 'deleteTraining', { id: run.id }), /見つかりません/);
  gas.ctx.api(k2, 'saveTraining', { id: run.id, date: st0.today, child: '鈴木けんた', kind: 'ランニング', km: 4 });
  t = gas.ctx.api(k2, 'bootstrap').training;
  assert.strictEqual(t.length, 2, '直すと増えない');
  assert.strictEqual(t.find((x) => x.id === run.id).km, 4);
  gas.ctx.api(k2, 'deleteTraining', { id: run.id });
  assert.strictEqual(gas.ctx.api(k2, 'bootstrap').training.length, 1);
});

test('自主トレ：家族が「コーチに見せる」にした子だけ、コーチが見られる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  gas.line(dm('U3'), '登録 佐藤さくら 4年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key, k4 = gas.login('U4').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const today = gas.ctx.api(k2, 'bootstrap').today;
  gas.ctx.api(k2, 'saveTraining', { date: today, child: '鈴木けんた', kind: 'ランニング', km: 3 });
  gas.ctx.api(k3, 'saveTraining', { date: today, child: '佐藤さくら', kind: '腹筋', count: 20 });
  assert.throws(() => gas.ctx.api(k4, 'setCoach', { userId: 'U4', on: true }), /役員/);
  gas.ctx.api(kA, 'setCoach', { userId: 'U4', on: true });
  let st = gas.ctx.api(k4, 'bootstrap');
  assert.ok(st.me.coach);
  assert.strictEqual(st.training.length, 0, 'まだだれも見せていない');
  assert.throws(() => gas.ctx.api(k2, 'setTrainShare', { child: '佐藤さくら', on: true }), /わが家/);
  gas.ctx.api(k2, 'setTrainShare', { child: '鈴木けんた', on: true });
  assert.deepStrictEqual(plain(gas.ctx.api(k2, 'bootstrap').trainShare.mine), { '鈴木けんた': 'coach' });
  st = gas.ctx.api(k4, 'bootstrap');
  assert.deepStrictEqual(plain(st.trainShare.kids), [{ name: '鈴木けんた', grade: 5, level: 'coach' }]);
  assert.strictEqual(gas.ctx.api(k3, 'bootstrap').training.filter((t) => t.child === '鈴木けんた').length, 0, 'コーチでない人には見えない');
  // コメント：コーチ ↔ 家族
  assert.throws(() => gas.ctx.api(k3, 'addTrainComment', { child: '鈴木けんた', text: 'がんばって' }), /書きこめません/);
  gas.ctx.api(k4, 'addTrainComment', { child: '鈴木けんた', text: 'ペースが安定してきたね' });
  let tc = gas.ctx.api(k2, 'bootstrap').trainComments;
  assert.strictEqual(tc.list.length, 1);
  assert.ok(tc.list[0].coach && tc.list[0].text.includes('ペース'));
  assert.ok(!tc.read['鈴木けんた'], 'まだ読んでいない');
  gas.ctx.api(k2, 'markTrainRead', { child: '鈴木けんた' });
  assert.ok(gas.ctx.api(k2, 'bootstrap').trainComments.read['鈴木けんた'], '読んだ');
  gas.ctx.api(k2, 'addTrainComment', { child: '鈴木けんた', text: 'ありがとうございます' });
  tc = gas.ctx.api(k4, 'bootstrap').trainComments;
  assert.strictEqual(tc.list.length, 2);
  assert.ok(!tc.list.find((c) => c.text.includes('ありがとう')).coach, '家族の書きこみはコーチの印なし');
  assert.strictEqual(gas.ctx.api(k3, 'bootstrap').trainComments.list.length, 0, 'ほかの家には見えない');
  assert.throws(() => gas.ctx.api(k4, 'deleteTrainComment', { id: tc.list.find((c) => !c.coach).id }), /見つかりません/, '人のコメントは消せない');
  // みんなに見せる
  gas.ctx.api(k3, 'setTrainShare', { child: '佐藤さくら', level: 'all' });
  const st2 = gas.ctx.api(k2, 'bootstrap');
  assert.deepStrictEqual(plain(st2.trainShare.kids.map((k) => k.name)), ['佐藤さくら'], 'みんなに見せる子は、だれでも見られる');
  assert.ok(st2.training.some((t) => t.child === '佐藤さくら'));
  assert.throws(() => gas.ctx.api(k2, 'addTrainComment', { child: '佐藤さくら', text: 'すごい' }), /書きこめません/, 'コメントはコーチと家族だけ');
  assert.ok(gas.ctx.api(k4, 'bootstrap').trainShare.kids.some((k) => k.name === '佐藤さくら' && k.level === 'all'), 'コーチにも見える');
  assert.deepStrictEqual(plain(st.training.map((t) => t.child)), ['鈴木けんた'], '見せていない子は見えない');
  assert.strictEqual(gas.ctx.api(kA, 'bootstrap').training.filter((t) => t.child === '鈴木けんた').length, 0, 'コーチでない役員には見えない');
  assert.throws(() => gas.ctx.api(k4, 'deleteTraining', { id: st.training[0].id }), /見つかりません/, 'コーチは消せない');
  gas.ctx.api(k2, 'setTrainShare', { child: '鈴木けんた', on: false });
  assert.strictEqual(gas.ctx.api(k4, 'bootstrap').training.filter((t) => t.child === '鈴木けんた').length, 0, 'やめるとすぐ見えなくなる');
});

test('練習に参加した時間：休みの連絡がなかった練習の時間を足す（保護者はわが家だけ、コーチは全員）', () => {
  // カレンダーとの同期の範囲（60日前まで）より前の練習で試す
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k4 = gas.login('U4').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.run("appendRow_(SHEETS.EVENTS, { eventKey: 'p1', '日付': '2026-07-07', '開始': '17:00', '終了': '18:30', 'タイトル': '通常練習', '種別': '練習', '状態': '予定' })");
  gas.run("appendRow_(SHEETS.EVENTS, { eventKey: 'p2', '日付': '2026-07-09', '開始': '17:00', '終了': '19:00', 'タイトル': '通常練習', '種別': '練習', '状態': '予定' })");
  gas.run("appendRow_(SHEETS.EVENTS, { eventKey: 'p3', '日付': '2026-07-10', '開始': '17:00', '終了': '18:00', 'タイトル': '通常練習', '種別': '練習', '状態': '中止' })");
  gas.run("appendRow_(SHEETS.ABSENCES, { id: 'x1', '日付': '2026-07-09', '子ども': '鈴木けんた', '理由': '体調不良' })");
  let p = gas.ctx.api(k2, 'bootstrap').participation.kids;
  assert.deepStrictEqual(Object.keys(p), ['鈴木けんた'], '保護者にはわが家の子だけ');
  assert.strictEqual(p['鈴木けんた'].m['2026-07'], 90, '休んだ日と中止の日は数えない');
  assert.strictEqual(p['鈴木けんた'].n, 1);
  p = gas.ctx.api(kA, 'bootstrap').participation.kids;
  assert.strictEqual(p['山田たろう'].m['2026-07'], 210, '役員には全員');
  gas.ctx.api(kA, 'setCoach', { userId: 'U4', on: true });
  assert.ok(gas.ctx.api(k4, 'bootstrap').participation.kids['鈴木けんた'], 'コーチにも全員');
});

test('役員になる：役員がいなければすぐ・申請して承認・役員の番号', () => {
  const gas = setupClub();
  const k1 = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key, k4 = gas.login('U4').key;
  // 役員がひとりもいない → 最初の人はすぐ役員
  assert.ok(gas.ctx.api(k1, 'requestAdmin', {}).message.includes('役員になりました'));
  assert.ok(gas.ctx.api(k1, 'bootstrap').me.admin);
  // 申請 → 役員に出る → 承認
  let st = gas.ctx.api(k2, 'requestAdmin', {});
  assert.ok(!st.me.admin && st.me.adminRequested);
  assert.ok(gas.ctx.api(k1, 'bootstrap').parents.find((p) => p.id === 'U2').request, '役員に申請が見える');
  assert.throws(() => gas.ctx.api(k3, 'answerAdmin', { userId: 'U2', ok: true }), /役員/);
  gas.ctx.api(k1, 'answerAdmin', { userId: 'U2', ok: true });
  assert.ok(gas.ctx.api(k2, 'bootstrap').me.admin);
  // 断る
  gas.ctx.api(k3, 'requestAdmin', {});
  gas.ctx.api(k1, 'answerAdmin', { userId: 'U3', ok: false });
  st = gas.ctx.api(k3, 'bootstrap');
  assert.ok(!st.me.admin && !st.me.adminRequested);
  // 役員の番号
  assert.throws(() => gas.ctx.api(k4, 'adminCode', {}), /役員/);
  const code = gas.ctx.api(k1, 'adminCode', {}).code;
  assert.ok(/^\d{6}$/.test(code));
  assert.throws(() => gas.ctx.api(k4, 'requestAdmin', { code: code === '111111' ? '222222' : '111111' }), /ちがいます/);
  assert.ok(gas.ctx.api(k4, 'requestAdmin', { code: code }).me.admin, '番号が合えばすぐ役員');
  const code2 = gas.ctx.api(k1, 'adminCode', { renew: true }).code;
  assert.strictEqual(gas.ctx.api(k1, 'adminCode', {}).code, code2, '変えた番号が残る');
});

test('役員と係は家族ごと：父・母どちらも同じ役', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const k1 = gas.login('U1').key, k2 = gas.login('U2').key, k4 = gas.login('U4').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  // 山田（父）U4 が山田の家族に入る → 役員になる
  const inv = gas.ctx.api(k1, 'inviteFamily');
  gas.ctx.api(k4, 'joinFamily', { code: inv.code });
  assert.ok(gas.ctx.api(k4, 'bootstrap').me.admin, '家族のだれかが役員なら、父・母どちらも役員');
  // 鈴木の家族を役員に → 外す
  gas.ctx.api(k1, 'setAdmin', { userId: 'U2', on: true });
  assert.ok(gas.ctx.api(k2, 'bootstrap').me.admin);
  gas.ctx.api(k4, 'setAdmin', { userId: 'U1', on: false });
  assert.ok(!gas.ctx.api(k1, 'bootstrap').me.admin && !gas.ctx.api(k4, 'bootstrap').me.admin, '外すと家族の全員が外れる');
  assert.throws(() => gas.ctx.api(k2, 'setAdmin', { userId: 'U2', on: false }), /1家族もいなく/);
  // 係
  const fam = gas.ctx.api(k2, 'bootstrap').families.find((f) => f.parents.some((x) => /山田/.test(x)));
  assert.throws(() => gas.ctx.api(k1, 'setRole', { fam: fam.id, role: '会計' }), /役員/);
  gas.ctx.api(k2, 'setRole', { fam: fam.id, role: '会計・記録係' });
  const st = gas.ctx.api(k1, 'bootstrap');
  assert.strictEqual(st.families.find((f) => f.id === fam.id).role, '会計・記録係', 'だれでも係が見られる');
  assert.ok(gas.rows('家族').filter((r) => r.userId === 'U1' || r.userId === 'U4').every((r) => r['係'] === '会計・記録係'), '父・母どちらの行にも');
});

test('Botのグループ：ほかのグループでは反応しない・管理者が切りかえの準備をすると、次に招待したグループに切りかわる', () => {
  const gas = setupClub();
  const k1 = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const join = (gid) => { const before = gas.fetches.length; gas.ctx.doPost({ parameter: { token: gas.props.WEBHOOK_TOKEN }, postData: { contents: JSON.stringify({ events: [{ type: 'join', webhookEventId: 'j' + gid + Math.random(), replyToken: 'r', timestamp: Date.now(), source: { type: 'group', groupId: gid } }] }) } }); return JSON.stringify(gas.fetches.slice(before).map((f) => f.payload)); };
  assert.ok(/反応しません/.test(join('G_TEST')), 'ほかのグループ');
  assert.strictEqual(gas.props.GROUP_ID, 'G1');
  assert.throws(() => gas.ctx.api(k1, 'switchGroup', {}), /管理者だけ/);
  gas.ctx.api(k2, 'becomeOwner', { code: gas.run('ownerCode_()') });
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U2') r[3] = '○'; });
  gas.ctx.api(k2, 'switchGroup', {});
  assert.ok(gas.ctx.api(k1, 'groupInfo', {}).next, '切りかえの準備中');
  assert.ok(/使えるようになりました/.test(join('G_REAL')));
  assert.strictEqual(gas.props.GROUP_ID, 'G_REAL');
  assert.ok(!gas.ctx.api(k1, 'groupInfo', {}).next);
});

test('管理者：Apps Scriptの番号を入れた人だけ。いつでも役員、ほかの人を管理者にできるのは管理者だけ', () => {
  const gas = setupClub();
  const k1 = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const code = gas.run('ownerCode_()');
  assert.ok(/^\d{8}$/.test(code));
  assert.throws(() => gas.ctx.api(k2, 'becomeOwner', { code: '12345678' === code ? '87654321' : '12345678' }), /ちがいます/);
  let st = gas.ctx.api(k2, 'becomeOwner', { code: code });
  assert.ok(st.me.owner && st.me.admin, '管理者は役員としても使える');
  assert.ok(gas.ctx.api(k1, 'bootstrap').parents.find((p) => p.id === 'U2').owner);
  // 役員が管理者の家族を役員から外しても、管理者は役員のまま
  gas.ctx.api(k1, 'setAdmin', { userId: 'U2', on: false });
  assert.ok(gas.ctx.api(k2, 'bootstrap').me.admin);
  assert.throws(() => gas.ctx.api(k1, 'setOwner', { userId: 'U1', on: true }), /管理者だけ/);
  gas.ctx.api(k2, 'setOwner', { userId: 'U1', on: true });
  assert.ok(gas.ctx.api(k1, 'bootstrap').me.owner);
  gas.ctx.api(k1, 'setOwner', { userId: 'U2', on: false });
  assert.throws(() => gas.ctx.api(k1, 'setOwner', { userId: 'U1', on: false }), /一人もいなく/);
  // 5回まちがえると、しばらく入れられない
  for (let i = 0; i < 5; i++) assert.throws(() => gas.ctx.api(k3, 'becomeOwner', { code: '0' }));
  assert.throws(() => gas.ctx.api(k3, 'becomeOwner', { code: code }), /しばらく/);
});

test('名簿：役員がまとめて入れた子に、保護者が同じ名前（空白ちがいOK）で登録すると結びつく', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(k2, 'saveRoster', { rows: [{ name: 'x' }] }), /役員/);
  gas.ctx.api(kA, 'saveRoster', { rows: [{ name: '海野 そら', grade: '５年', sex: '女' }, { name: '川辺 りく', grade: 3, sex: '男' }, { name: '  ' }] });
  let st = gas.ctx.api(k2, 'bootstrap');
  assert.deepStrictEqual(plain(st.kids.map((k) => [k.name, k.grade, k.sex, k.free])).sort(), [['川辺 りく', 3, '男', true], ['海野 そら', 5, '女', true]]);
  // 名簿の子にも記録を入れられる
  assert.ok(gas.ctx.api(kA, 'addRecords', { rows: [{ child: '海野 そら', race: '100m', record: '15.5', date: '2026-10-01' }] }).message.includes('1件'));
  // 保護者が空白なしで登録 → 名簿の子に結びつく（ふえない）
  gas.ctx.api(k2, 'saveChildren', { children: [{ name: '海野そら', grade: 5, sex: '女' }] });
  st = gas.ctx.api(k2, 'bootstrap');
  assert.strictEqual(st.kids.length, 2, '同じ子がふえない');
  assert.deepStrictEqual(plain(st.me.children.map((c) => c.name)), ['海野 そら'], '名前は名簿のまま');
  assert.ok(!st.kids.find((k) => k.name === '海野 そら').free);
  // 外す：保護者がまだの子は消える、登録済みの子は残る
  gas.ctx.api(kA, 'removeRoster', { name: '川辺 りく' });
  gas.ctx.api(kA, 'removeRoster', { name: '海野 そら' });
  st = gas.ctx.api(kA, 'bootstrap');
  assert.deepStrictEqual(plain(st.kids.map((k) => k.name)), ['海野 そら']);
});

test('当番表の取り込み：名字（と下の名前の頭）で家族をさがす・保護者がまだの子は登録後に結びつく', () => {
  const gas = setupClub();
  gas.line(dm('U2'), '登録 川辺りく 3年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kA, 'saveRoster', { rows: [{ name: '川辺 みお', grade: 5, sex: '女' }, { name: '海野 そら', grade: 4, sex: '女' }, { name: '海野 なぎ', grade: 2, sex: '男' }] });
  let st = gas.ctx.api(kA, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  assert.throws(() => gas.ctx.api(k2, 'importDuties', { rows: [] }), /役員/);
  const rows = [
    { date: '2026-10-15', type: '練習', names: '川辺(り)' },
    { date: race.date, type: '大会', names: '海野・川辺(み)(サブ)' },
    { date: '2027-01-05', type: '練習', names: '海野' },
    { date: '2027-01-07', type: '練習', names: '川辺・山本・なし' },
  ];
  const msg = gas.ctx.api(kA, 'importDuties', { rows }).message;
  assert.ok(msg.startsWith('4件'), msg);
  assert.ok(msg.includes('予定がまだない日の 1件'), msg);
  assert.ok(msg.includes('「川辺」はだれか分かりません'), '同じ名字で家族がちがうときは下の名前の頭がいる');
  assert.ok(msg.includes('「山本」の子が名簿にいません'), msg);
  assert.ok(gas.ctx.api(kA, 'importDuties', { rows }).message.includes('4件はもう入っていました'), '2回貼っても2重にならない');
  st = gas.ctx.api(kA, 'bootstrap');
  const on = (d) => plain(st.duties.filter((x) => x.date === d).map((x) => [x.key ? 'ev' : '', x.type, x.fam]).sort());
  assert.deepStrictEqual(on('2026-10-15'), [['ev', '練習', 'U2']]);
  assert.deepStrictEqual(on(race.date), [['ev', '大会', 'kid:川辺 みお'], ['ev', '大会', 'kid:海野 そら']], 'きょうだい（海野）は1家族');
  assert.deepStrictEqual(on('2027-01-05'), [['', '練習', 'kid:海野 そら']]);
  // 海野家の保護者が登録すると、その家族の当番になる
  gas.line(dm('U3'), '登録 海野そら 4年');
  gas.login('U3');
  st = gas.ctx.api(kA, 'bootstrap');
  assert.deepStrictEqual(on(race.date), [['ev', '大会', 'U3'], ['ev', '大会', 'kid:川辺 みお']]);
});

test('記録の取り込み：同じ表を2回貼っても2重にならない・2重の分を消せる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const rows = [{ child: '山田たろう', race: '100m', record: '17.14', date: '2026-10-22', meet: '加速走1本目', kind: '練習' }, { child: '山田たろう', race: '100m', record: '17.65', date: '2026-10-22', meet: '加速走2本目', kind: '練習' }];
  assert.ok(gas.ctx.api(kA, 'addRecords', { rows }).message.startsWith('2件'));
  assert.ok(gas.ctx.api(kA, 'addRecords', { rows }).message.includes('もう入っています'));
  assert.ok(gas.ctx.api(kA, 'addRecords', { rows: rows.concat([{ child: '山田たろう', race: '100m', record: '16.90', date: '2026-10-29', meet: '加速走', kind: '練習' }]) }).message.includes('1件の記録を入れました（2件はもう入っていた'));
  assert.strictEqual(gas.rows('結果').filter((r) => r['記録']).length, 3);
  // 前の版で2重に入ってしまった分を消す
  gas.run("appendRow_(SHEETS.RESULTS, { '子ども': '山田たろう', '種目': '100m', '記録': '17.14', '大会・練習': '2026-10-22 加速走1本目', '区分': '練習', id: 'dup1' })");
  assert.ok(gas.ctx.api(kA, 'removeDuplicateRecords', {}).message.includes('1件'));
  assert.strictEqual(gas.rows('結果').filter((r) => r['記録']).length, 3);
});

test('記録の取り込み：その日の大会に結びつき、大会のページの「結果」に出る（前に入れた分も）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  // 前の版で、結びつかずに入った記録
  gas.run("appendRow_(SHEETS.RESULTS, { '子ども': '山田たろう', '種目': '100m', '記録': '17.00', '大会・練習': '2026-11-01 秋季記録会', '区分': '公式', id: 'old1' })");
  const rows = [{ child: '山田たろう', race: '走幅跳', record: '3m10', date: '2026-11-01', meet: '秋季記録会', kind: '公式', round: '決勝', place: '3' }];
  const msg = gas.ctx.api(kA, 'addRecords', { rows }).message;
  assert.ok(msg.includes('大会・練習のページ'), msg);
  const res = gas.ctx.api(kA, 'bootstrap').results.filter((r) => r.key === race.key);
  assert.deepStrictEqual(plain(res.map((r) => [r.race, r.record, r.round, r.place])).sort(), [['100m', '17.00', '', ''], ['走幅跳', '3m10', '決勝', '3']]);
  // 同じ表をもう一度貼っても、結びつけだけする
  assert.ok(gas.ctx.api(kA, 'addRecords', { rows }).message.includes('もう入っています'));
});

test('記録の種類：大会名が加速走などは「練習」として入る・前に「公式」で入った分を直せる', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 4年');
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kA, 'addRecords', { kind: '公式', rows: [{ child: '山田たろう', race: '50m', record: '8.51', date: '2026-09-19', meet: '50m加速走' }, { child: '山田たろう', race: '100m', record: '17.76', date: '2026-09-27', meet: '県小学生陸上競技大会' }] });
  let res = gas.ctx.api(kA, 'bootstrap').results;
  assert.strictEqual(res.find((r) => r.race === '50m').kind, '練習', '「公式」を選んでいても、加速走は練習');
  assert.strictEqual(res.find((r) => r.race === '100m').kind, '公式');
  // 前の版で「公式」のまま入った分
  gas.run("appendRow_(SHEETS.RESULTS, { '子ども': '山田たろう', '種目': '50m', '記録': '8.80', '大会・練習': '2026-07-18 50m加速走', '区分': '公式', id: 'w1' })");
  assert.ok(gas.ctx.api(kA, 'fixPracticeKinds', {}).message.startsWith('1件'));
  res = gas.ctx.api(kA, 'bootstrap').results;
  assert.ok(res.filter((r) => r.race === '50m').every((r) => r.kind === '練習'));
  assert.strictEqual(res.find((r) => r.race === '100m').kind, '公式', '大会の記録はそのまま');
});

test('Strava：管理者が設定 → 家族がつなぐ → 子どもの名前が入った活動だけ自主トレに入る（家族だけに見える）', () => {
  const gas = setupClub();
  gas.line(dm('U1'), '登録 山田たろう 3年');
  gas.line(dm('U2'), '登録 鈴木けんた 5年');
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k4 = gas.login('U4').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.ok(!gas.ctx.api(k2, 'bootstrap').strava.configured);
  assert.throws(() => gas.ctx.api(k2, 'stravaAuthUrl', {}), /設定/);
  assert.throws(() => gas.ctx.api(kA, 'setStravaKeys', { id: '123', secret: 'abcdef0123456789abcdef0123456789abcdef01' }), /管理者/);
  gas.ctx.api(gas.login('U1').key, 'becomeOwner', { code: gas.run('ownerCode_()') });
  gas.ctx.api(kA, 'setStravaKeys', { id: '123', secret: 'abcdef0123456789abcdef0123456789abcdef01' });
  assert.ok(gas.ctx.api(k2, 'bootstrap').strava.configured);
  const url = gas.ctx.api(k2, 'stravaAuthUrl', {}).url;
  assert.ok(url.startsWith('https://www.strava.com/oauth/authorize?client_id=123') && url.includes(encodeURIComponent('https://kahokuss.github.io/portal/?strava=1')), url);
  const state = url.match(/state=(sv\w+)/)[1];
  const now = Date.now();
  gas.strava.activities.push(
    { id: 1, name: 'けんた 朝ラン', sport_type: 'Run', distance: 3210, moving_time: 1260, start_date: new Date(now - 864e5).toISOString(), start_date_local: '2026-10-13T07:00:00Z' },
    { id: 2, name: '父のジョグ', sport_type: 'Run', distance: 8000, moving_time: 2700, start_date: new Date(now - 864e5).toISOString(), start_date_local: '2026-10-13T06:00:00Z' },
    { id: 3, name: '鈴木けんた サイクリング', sport_type: 'Ride', distance: 12000, moving_time: 2400, start_date: new Date(now - 2 * 864e5).toISOString(), start_date_local: '2026-10-12T09:00:00Z' });
  assert.throws(() => gas.ctx.api(kA, 'stravaConnect', { code: 'sv:ok', state, scope: 'read,activity:read_all' }), /時間が切れ/, 'ほかの人の state では入れない');
  const st = gas.ctx.api(k2, 'stravaConnect', { code: 'sv:ok', state, scope: 'read,activity:read_all' });
  assert.ok(st.message.includes('2件'), st.message);
  assert.ok(st.strava.connected && st.strava.name === 'Taro Y');
  const t = st.training.filter((x) => x.strava);
  assert.deepStrictEqual(plain(t.map((x) => [x.kind, x.km, x.min])).sort(), [['ランニング', 3.21, 21], ['自転車', 12, 40]], '名前の入った活動だけ');
  assert.strictEqual(gas.ctx.api(k2, 'stravaSync', {}).message.startsWith('新しい活動はありません'), true, '2重に取り込まない');
  // みんなに見せる設定でも、Strava の分はほかの家族やコーチには見せない
  gas.ctx.api(k2, 'setTrainShare', { child: '鈴木けんた', level: 'all' });
  gas.ctx.api(k2, 'saveTraining', { date: '2026-10-13', child: '鈴木けんた', kind: '腹筋', count: 30 });
  gas.ctx.api(kA, 'setCoach', { userId: 'U4', on: true });
  const others = gas.ctx.api(k4, 'bootstrap').training.filter((x) => x.child === '鈴木けんた');
  assert.deepStrictEqual(plain(others.map((x) => x.kind)), ['腹筋'], '自分で入れた分だけ見える');
  // つながりを切る（取り込んだ分も消す）
  const d = gas.ctx.api(k2, 'stravaDisconnect', { remove: true });
  assert.ok(d.message.includes('2件') && !d.strava.connected && gas.strava.deauthorized === 1, d.message);
});

test('アプリ連携の要望：「使いたい」を数える（人数は役員だけ）', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key, k2 = gas.login('U2').key, k3 = gas.login('U3').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(k2, 'appRequest', { app: 'なにか', on: true }), /選べません/);
  gas.ctx.api(k2, 'appRequest', { app: 'Garmin Connect', on: true });
  gas.ctx.api(k2, 'appRequest', { app: 'Garmin Connect', on: true });
  gas.ctx.api(k3, 'appRequest', { app: 'Garmin Connect', on: true });
  gas.ctx.api(k3, 'appRequest', { app: 'Strava', on: true });
  let r = gas.ctx.api(k2, 'bootstrap').appRequests;
  assert.deepStrictEqual(plain(r.mine), ['Garmin Connect']);
  assert.deepStrictEqual(plain(r.counts), {}, '保護者には人数を見せない');
  r = gas.ctx.api(kA, 'bootstrap').appRequests;
  assert.deepStrictEqual(plain(r.counts), { 'Garmin Connect': 2, Strava: 1 }, '同じ人は1回');
  gas.ctx.api(k3, 'appRequest', { app: 'Strava', on: false });
  assert.deepStrictEqual(plain(gas.ctx.api(kA, 'bootstrap').appRequests.counts), { 'Garmin Connect': 2 });
});

test('種目の見分け：リレーの種類・距離・ハードルを分ける／保護者の部には子どもは出ない', () => {
  const gas = setupClub();
  const S = (a, b) => gas.ctx.sameRaceGs_(a, b);
  assert.ok(!S('4×100mR', 'クロカンリレー'), '4×100mRとクロカンリレーは別');
  assert.ok(S('リレー', 'クロカンリレー') && S('リレー', '4×100mR'), 'ただの「リレー」はどのリレーにも合う');
  assert.ok(S('4×100mR', '4x100mリレー') && S('クロカンリレー', 'クロカン リレー'));
  assert.ok(!S('クロカン', 'クロカンリレー'), 'クロカンとクロカンリレーは別');
  assert.ok(!S('60m', '60mH') && !S('100m', '1000m') && S('100m', '3年100m') && S('走り幅跳び', '走幅跳'));
  assert.ok(!gas.ctx.groupMatchGs_('保護者', { grade: 4, sex: '男' }) && gas.ctx.groupMatchGs_('男子', { grade: 4, sex: '男' }));
  // 部つきの種目（クロカンリレー（男子））は、時刻表のその部の行だけ
  assert.ok(gas.ctx.qualOkGs_('クロカンリレー（男子）', '男子') && !gas.ctx.qualOkGs_('クロカンリレー（男子）', '1・2・3・4年男女'));
  assert.ok(gas.ctx.qualOkGs_('クロカンリレー（1〜4年男女）', '1・2・3・4年男女') && gas.ctx.qualOkGs_('クロカンリレー', '女子'));
});

test('来年への引き継ぎ：大会名（第◯回・年を除く）ごとに残し、役員と当番だけに見せる', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const k2 = gas.login('U2').key;
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  assert.throws(() => gas.ctx.api(k2, 'saveRaceNote', { key: race.key, memo: 'x' }), /役員/);
  const st = gas.ctx.api(kA, 'saveRaceNote', { key: race.key, memo: 'エントリーは先着順。申込開始日にすぐ' });
  assert.ok(st.message.includes('秋季記録会'), st.message);
  assert.strictEqual(gas.ctx.raceSeriesName_('第12回 秋季記録会 2027'), '秋季記録会');
  assert.strictEqual(plain(st.raceNotes)[0].memo, 'エントリーは先着順。申込開始日にすぐ');
  assert.strictEqual(gas.ctx.api(k2, 'bootstrap').raceNotes.length, 0, '当番でない保護者には出さない');
  gas.ctx.api(kA, 'saveRaceNote', { name: '第13回秋季記録会', memo: '先着順（2回目）' });
  assert.strictEqual(gas.rows('大会の引き継ぎ').filter((r) => r['メモ']).length, 1, '同じ大会は上書き');
});

test('大会は3年分残す（練習は60日）', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.ctx.api(kA, 'bootstrap');
  gas.sheet('予定').data.push(['old-race', '2024-11-10', '', '', '第3回 布勢スプリント', '布勢', '', '', '予定', '', '']);
  gas.sheet('予定').data.push(['old-prac', '2024-11-12', '17:00', '18:30', '通常練習', '校庭', '', '練習', '予定', '', '']);
  gas.sheet('予定').data.push(['too-old', '2022-06-01', '', '', '第1回 布勢スプリント', '布勢', '', '', '予定', '', '']);
  const keys = gas.ctx.api(kA, 'bootstrap').events.map((e) => e.key);
  assert.ok(keys.includes('old-race'), '2年前の大会は出る');
  assert.ok(!keys.includes('old-prac'), '古い練習は出さない');
  assert.ok(!keys.includes('too-old'), '3年より前は出さない');
});

test('テスト家族（親A〜E）：入れる・その家族で使う（LINEには送らない）・まとめて消す', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  assert.throws(() => gas.ctx.api(gas.login('U2').key, 'testFamilies', { on: true }), /役員/);
  let st = gas.ctx.api(kA, 'testFamilies', { on: true });
  assert.strictEqual(plain(st.testFamilies).length, 5);
  assert.strictEqual(plain(st.testFamilies).find((f) => f.id === 'TEST_C').guardians.length, 2, '親Cは父と祖母');
  // 仮の役員：係ごと
  assert.strictEqual(plain(st.testFamilies).find((f) => f.id === 'TEST_B').role, '副会長・会計係');
  const tb = gas.ctx.api(gas.ctx.api(kA, 'testLogin', { id: 'TEST_B' }).key, 'bootstrap');
  assert.ok(tb.me.admin, '親Bは仮の役員');
  assert.strictEqual(tb.families.find((f) => f.id === 'TEST_B').role, '副会長・会計係');
  assert.ok(st.kids.some((k) => k.name === 'テストC2'));
  const t = gas.ctx.api(kA, 'testLogin', { id: 'TEST_B' });
  const before = gas.fetches.length;
  const sb = gas.ctx.api(t.key, 'bootstrap');
  assert.strictEqual(sb.me.name, '親B（母）');
  // 同じ家族の2人目（祖母）も、子ども2人の保護者として紐付いている
  const tc2 = gas.ctx.api(gas.ctx.api(kA, 'testLogin', { id: 'TEST_C2' }).key, 'bootstrap');
  assert.deepStrictEqual(plain(tc2.me.children).map((k) => k.name).sort(), ['テストC', 'テストC2']);
  assert.ok(!gas.fetches.slice(before).some((f) => /TEST_/.test(f.url + JSON.stringify(f.payload || ''))), 'LINEに聞かない・送らない');
  const race = sb.events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(t.key, 'saveEntry', { key: race.key, child: 'テストB', join: '参加' });
  gas.ctx.api(t.key, 'reportAbsence', { child: 'テストB', date: race.date, reason: '体調不良' });
  gas.ctx.api(kA, 'setDuty', { key: race.key, fam: 'TEST_B', on: true });
  gas.ctx.api(kA, 'setDuty', { key: race.key, fam: 'TEST_C', on: true });
  assert.ok(gas.ctx.api(gas.ctx.api(kA, 'testLogin', { id: 'TEST_C2' }).key, 'bootstrap').me.canManage.indexOf(race.key) >= 0, '家族の当番は祖母にも');
  // 親E はふつうの保護者。大会係に選ぶと、役員でなくても、その大会の入力ができる（番号はいらない）
  const kE = gas.ctx.api(kA, 'testLogin', { id: 'TEST_E' }).key;
  let se = gas.ctx.api(kE, 'bootstrap');
  assert.ok(!se.me.admin, '親Eは役員でない');
  assert.strictEqual(se.me.canManage.indexOf(race.key), -1);
  assert.throws(() => gas.ctx.api(kE, 'setDuty', { key: race.key, fam: 'TEST_E', on: true, kind: '大会係' }), /役員/);
  se = gas.ctx.api(kA, 'setDuty', { key: race.key, fam: 'TEST_E', on: true, kind: '大会係' });
  assert.deepStrictEqual(plain(se.raceStaff).filter((x) => x.key === race.key).map((x) => x.fam), ['TEST_E']);
  assert.ok(!plain(se.duties).some((x) => x.key === race.key && x.fam === 'TEST_E'), '大会係は当番に数えない');
  se = gas.ctx.api(kE, 'bootstrap');
  assert.ok(se.me.canManage.indexOf(race.key) >= 0, '大会係は、その大会の入力ができる');
  const other = se.events.find((e) => e.race && e.key !== race.key);
  if (other) assert.strictEqual(se.me.canManage.indexOf(other.key), -1, 'ほかの大会はできない');
  const prac = se.events.find((e) => e.type === '練習');
  assert.throws(() => gas.ctx.api(kA, 'setDuty', { key: prac.key, fam: 'TEST_E', on: true, kind: '大会係' }), /大会だけ/);
  assert.throws(() => gas.ctx.api(kA, 'testLogin', { id: 'U2' }), /テスト家族だけ/);
  st = gas.ctx.api(kA, 'testFamilies', { off: true });
  assert.ok(/消しました/.test(st.message), st.message);
  assert.strictEqual(plain(st.testFamilies).length, 0);
  assert.ok(!gas.rows('子ども').some((c) => /^テスト/.test(c['名前'])));
  assert.ok(!gas.rows('エントリー').some((x) => x['子ども'] === 'テストB'));
  assert.ok(!gas.rows('休み').some((x) => x['子ども'] === 'テストB'));
  assert.ok(!gas.rows('当番').some((x) => /^TEST_/.test(x['家族ID'])));
  assert.ok(gas.rows('家族').some((f) => f.userId === 'U1' && f['役員'] === '○'), '本物の家族（役員）は残る');
});

test('まとめて保存（batch）：当番・支払いを一度に書いて、役員だけの操作は役員だけ', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key, kB = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kA, 'bootstrap');
  const evs = st.events.filter((e) => !e.cancelled).slice(0, 3);
  const fam = gas.ctx.api(kB, 'bootstrap').me.fam;
  st = gas.ctx.api(kA, 'batch', { ops: evs.map((e) => ({ a: 'setDuty', p: { key: e.key, fam: fam, on: true } })) });
  assert.ok(!st.message, st.message);
  assert.strictEqual(gas.rows('当番').filter((d) => d['家族ID'] === fam).length, 3);
  // 役員でない人：当番は書けない（ほかの分は書ける）
  st = gas.ctx.api(kB, 'batch', { ops: [{ a: 'setDuty', p: { key: evs[0].key, fam: fam, on: false } }] });
  assert.ok(/役員だけ/.test(st.message), st.message);
  assert.strictEqual(gas.rows('当番').filter((d) => d['家族ID'] === fam).length, 3);
  // まとめられない操作は断る
  st = gas.ctx.api(kA, 'batch', { ops: [{ a: 'setAdmin', p: {} }] });
  assert.ok(/まとめて保存できない/.test(st.message), st.message);
});

test('当番の交代：お願い → 代わりに入る（先着）で入れかわり、次の自動割り当てで回数を調整', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kA, 'testFamilies', { on: true });
  const tk = (id) => gas.ctx.api(kA, 'testLogin', { id: id }).key;
  const kB = tk('TEST_B'), kC = tk('TEST_C'), kD = tk('TEST_D');
  let st = gas.ctx.api(kA, 'bootstrap');
  const prac = st.events.filter((e) => e.type === '練習' && e.date >= st.today)[0];
  gas.ctx.api(kA, 'setDuty', { key: prac.key, fam: 'TEST_B', on: true });
  assert.throws(() => gas.ctx.api(kC, 'swapRequest', { key: prac.key }), /わが家ではありません/);
  st = gas.ctx.api(kB, 'swapRequest', { key: prac.key, reason: '仕事が入った' });
  assert.ok(/お願いしました/.test(st.message));
  const sw = plain(st.swaps).find((x) => x.key === prac.key);
  assert.strictEqual(sw.status, '募集中');
  assert.throws(() => gas.ctx.api(kB, 'swapVolunteer', { id: sw.id }), /自分の家/);
  st = gas.ctx.api(kC, 'swapVolunteer', { id: sw.id });
  assert.ok(/代わりに入りました/.test(st.message), st.message);
  assert.deepStrictEqual(plain(st.duties).filter((x) => x.key === prac.key).map((x) => x.fam), ['TEST_C']);
  assert.throws(() => gas.ctx.api(kD, 'swapVolunteer', { id: sw.id }), /もう終わって/);
  assert.strictEqual(plain(gas.ctx.api(kB, 'bootstrap').swaps).find((x) => x.id === sw.id).status, '決定');
  // 取り消し：お願いした家族か役員だけ
  gas.ctx.api(kA, 'setDuty', { key: prac.key, fam: 'TEST_D', on: true });
  st = gas.ctx.api(kD, 'swapRequest', { key: prac.key });
  const sw2 = plain(st.swaps).find((x) => x.fam === 'TEST_D' && x.status === '募集中');
  assert.throws(() => gas.ctx.api(tk('TEST_E'), 'swapCancel', { id: sw2.id }), /お願いした家族と役員/);
  gas.ctx.api(kD, 'swapCancel', { id: sw2.id });
  // テスト家族を消すと、交代の行も消える
  gas.ctx.api(kA, 'testFamilies', { off: true });
  assert.ok(!gas.rows('当番の交代').some((x) => /^TEST_/.test(x['依頼家族ID'])));
});

test('当番の順番：役員が並べた順で自動で埋まる（回数が少ない家族が先）・今年度の回数はこれからの分も', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kA, 'testFamilies', { on: true });
  assert.throws(() => gas.ctx.api(gas.ctx.api(kA, 'testLogin', { id: 'TEST_E' }).key, 'setDutyOrder', { type: '練習', order: [] }), /役員/);
  let st = gas.ctx.api(kA, 'setDutyOrder', { type: '練習', order: ['TEST_E', 'TEST_D', 'TEST_C', 'TEST_B', 'TEST_A'] });
  assert.deepStrictEqual(plain(st.dutyOrder['練習']).slice(0, 2), ['TEST_E', 'TEST_D']);
  gas.ctx.api(kA, 'bootstrap'); // 予定をカレンダーから読みこむ
  gas.ctx.api(kA, 'autoDuty', { type: '練習', days: 60 });
  st = gas.ctx.api(kA, 'bootstrap');
  const prac = st.events.filter((e) => e.type === '練習' && e.date >= st.today);
  const first = (k) => plain(st.duties).filter((x) => x.key === k).map((x) => x.fam)[0];
  assert.strictEqual(first(prac[0].key), 'TEST_E', '並べた順の先頭から');
  assert.strictEqual(first(prac[1].key), 'TEST_D');
  // 当番は子ども1人ずつ：きょうだい2人の家（親C：テストC・テストC2）は、ほかの家の2回分
  const nC = prac.filter((e) => first(e.key) === 'TEST_C').length, nA = prac.filter((e) => first(e.key) === 'TEST_A').length;
  if (prac.length >= 12) assert.ok(nC >= 2 * nA - 1 && nC > nA, 'きょうだい2人は2回分 C=' + nC + ' A=' + nA);
  // 子ども1人あたりの回数がそろう
  const n = {};
  prac.forEach((e) => { const f = first(e.key); if (f) n[f] = (n[f] || 0) + (f === 'TEST_C' ? 0.5 : 1); });
  const counts = Object.keys(n).map((k) => n[k]);
  assert.ok(Math.max.apply(null, counts) - Math.min.apply(null, counts) <= 1, JSON.stringify(n));
});

test('大会の参加費：空は「まだ決まっていない」、0は「なし」。集金締切は入れた画面からだけ変わる', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kA, 'bootstrap');
  const race = st.events.find((e) => e.title === '秋季記録会');
  const base = { key: race.key, title: '秋季記録会', date: race.date, target: '全員', deadline: '2026-10-22', races: ['100m'], items: ['水筒'] };
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: '' }));
  let det = st.events.find((e) => e.key === race.key).detail;
  assert.ok(!det.feeSet && det.fee === 0, '未定');
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: '0' }));
  assert.ok(st.events.find((e) => e.key === race.key).detail.feeSet, '0円＝なし（決まった）');
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: '４００', collectBy: '2026-10-25' }));
  det = st.events.find((e) => e.key === race.key).detail;
  assert.strictEqual(det.fee, 400);
  assert.strictEqual(det.collectBy, '2026-10-25');
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: 400 }));
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.collectBy, '2026-10-25', 'ほかの画面からの保存では消えない');
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.feeUnit, '人', 'ふつうは1人あたり');
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: 400, feeUnit: '種目' }));
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.feeUnit, '種目', '1種目あたり');
  st = gas.ctx.api(kA, 'saveRace', Object.assign({}, base, { fee: 400 }));
  assert.strictEqual(st.events.find((e) => e.key === race.key).detail.feeUnit, '種目', 'ほかの画面からの保存では変わらない');
});

test('大会を消す：まちがえて登録した大会はカレンダーからも消える。回答・結果・お金の記録があれば消せない（中止に）', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kA, 'saveRace', { title: 'まちがい大会', date: '2026-12-20', target: '全員', races: ['100m'], items: [] });
  const ev = st.events.find((e) => e.title === 'まちがい大会');
  assert.ok(gas.calendar.getEvents(new Date('2026-12-19'), new Date('2026-12-22')).some((c) => c.getTitle() === 'まちがい大会'));
  assert.throws(() => gas.ctx.api(k2, 'deleteEvent', { key: ev.key }), /役員/);
  st = gas.ctx.api(kA, 'deleteEvent', { key: ev.key });
  assert.ok(/消しました/.test(st.message), st.message);
  assert.ok(!st.events.some((e) => e.key === ev.key), '一覧から消える');
  assert.ok(!gas.calendar.getEvents(new Date('2026-12-19'), new Date('2026-12-22')).some((c) => c.getTitle() === 'まちがい大会'), 'カレンダーからも');
  assert.ok(!gas.ctx.api(kA, 'refresh').events.some((e) => e.title === 'まちがい大会'), '読み直してももどらない');
  // 回答がある大会は消せない
  const race = gas.ctx.api(kA, 'bootstrap').events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveRace', { key: race.key, title: '秋季記録会', date: race.date, target: '全員', races: ['100m'], items: [] });
  gas.line({ type: 'user', userId: 'U2' }, '登録 鈴木けんた 5年');
  gas.ctx.api(k2, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加' });
  assert.throws(() => gas.ctx.api(kA, 'deleteEvent', { key: race.key }), /参加の回答.*中止/);
  // まちがえて登録した大会なら、回答ごと消せる
  st = gas.ctx.api(kA, 'deleteEvent', { key: race.key, force: true });
  assert.ok(!st.events.some((e) => e.key === race.key) && !gas.rows('エントリー').some((x) => x.eventKey === race.key), '回答ごと消える');
});

test('大会当番はメインとサブの2家族：自動で2家族（回数が少ない家族がメイン）・入れかえ', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.ctx.api(kA, 'testFamilies', { on: true });
  let st = gas.ctx.api(kA, 'bootstrap');
  const race = st.events.find((e) => e.type !== '練習' && e.date >= st.today);
  gas.ctx.api(kA, 'autoDuty', { type: '大会', days: 120 });
  st = gas.ctx.api(kA, 'bootstrap');
  const ds = plain(st.duties).filter((x) => x.key === race.key);
  assert.strictEqual(ds.length, 2, '大会は2家族');
  assert.deepStrictEqual(ds.map((x) => x.role).sort(), ['サブ', 'メイン']);
  const sub = ds.find((x) => x.role === 'サブ').fam, main = ds.find((x) => x.role === 'メイン').fam;
  st = gas.ctx.api(kA, 'setDuty', { key: race.key, fam: sub, on: true, role: 'メイン' });
  const ds2 = plain(st.duties).filter((x) => x.key === race.key);
  assert.strictEqual(ds2.find((x) => x.fam === sub).role, 'メイン');
  assert.strictEqual(ds2.find((x) => x.fam === main).role, 'サブ', '入れかわる');
  // 手で入れると：メインがいればサブ
  gas.ctx.api(kA, 'setDuty', { key: race.key, fam: main, on: false });
  st = gas.ctx.api(kA, 'setDuty', { key: race.key, fam: 'TEST_E', on: true });
  assert.strictEqual(plain(st.duties).find((x) => x.key === race.key && x.fam === 'TEST_E').role, 'サブ');
});

test('当番表の備考メモ：練習の日にも書ける（役員・当番）', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key, k2 = gas.login('U2').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  let st = gas.ctx.api(kA, 'bootstrap');
  const prac = st.events.find((e) => e.type === '練習');
  assert.throws(() => gas.ctx.api(k2, 'setTask', { key: prac.key, kind: '当番表メモ', target: '', memo: 'x' }), /役員|当番/);
  st = gas.ctx.api(kA, 'setTask', { key: prac.key, kind: '当番表メモ', target: '', memo: '雨天時は体育館' });
  assert.strictEqual(plain(st.tasks).find((t) => t.key === prac.key && t.kind === '当番表メモ').memo, '雨天時は体育館');
});

test('Bot：役員には当番カレンダー（輪番づくり）を開くリンク', () => {
  const gas = setupClub();
  gas.login('U1');
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  const dm = (u) => ({ type: 'user', userId: u });
  assert.ok(gas.line(dm('U1'), '当番').includes('adm=dutycal'), '役員の「当番」に当番カレンダー');
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /adm=dutycal/.test(b.uri)), 'ボタンもある');
  gas.line(dm('U1'), '当番カレンダー');
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /adm=dutycal/.test(b.uri) && /当番カレンダー/.test(b.label)), '「当番カレンダー」でボタン');
  assert.ok(!gas.line(dm('U2'), '当番').includes('adm=dutycal'), '保護者には出さない');
  assert.ok(!gas.line(dm('U2'), '輪番').includes('adm=dutycal'), '保護者が「輪番」と送っても、わが家の当番');
  // 役員ページ：「役員」「管理」でボタン、メニューにも役員だけボタン
  gas.line(dm('U1'), '役員');
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /役員ページ/.test(b.label)), '「役員」で役員ページのボタン');
  gas.line(dm('U1'), 'メニュー');
  assert.ok(gas.lastButtons().some((b) => b.type === 'uri' && /役員ページ/.test(b.label)), 'メニューにも（役員）');
  gas.line(dm('U2'), 'メニュー');
  assert.ok(!gas.lastButtons().some((b) => /役員ページ/.test(b.label || '')), '保護者のメニューには出さない');
  assert.ok(gas.line(dm('U2'), '管理').includes('役員だけ'), '保護者が「管理」と送っても開かない');
});

test('画面のデータは、表が変わっていなければ前に作った分を使う（変わればすぐ作り直す）', () => {
  const gas = setupClub();
  const kA = gas.login('U1').key;
  gas.sheet('家族').data.forEach((r) => { if (r[0] === 'U1') r[3] = '○'; });
  gas.props.NO_TABLE_CACHE = '';
  gas.ctx.api(kA, 'refresh'); // 表をおぼえなおす
  gas.run('globalThis.__built = 0; var __bs = buildState_; buildState_ = function (c) { globalThis.__built++; return __bs(c); }');
  const a = gas.ctx.api(kA, 'bootstrap');
  const n1 = gas.run('globalThis.__built');
  const b = gas.ctx.api(kA, 'bootstrap');
  assert.strictEqual(gas.run('globalThis.__built'), n1, '2回目は作らない');
  assert.strictEqual(JSON.stringify(b), JSON.stringify(a), '同じ中身');
  const race = a.events.find((e) => e.title === '秋季記録会');
  gas.ctx.api(kA, 'saveEntry', { key: race.key, child: '鈴木けんた', join: '参加' });
  const c = gas.ctx.api(kA, 'bootstrap');
  assert.ok(c.entries.some((x) => x.child === '鈴木けんた' && x.join === '参加'), '書きかえたらすぐ新しい中身');
  const k2 = gas.login('U2').key;
  assert.strictEqual(gas.ctx.api(k2, 'bootstrap').me.name, '鈴木', 'ほかの人の分はまざらない');
  gas.props.NO_TABLE_CACHE = '1';
});

test('ポータル画面（別の場所に置いた画面）からのPOSTでログインと操作ができる', () => {
  const gas = setupClub();
  const post = (body) => JSON.parse(gas.ctx.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } }).text);
  const url = post({ action: 'loginUrl' }).ok.url;
  const state = url.match(/state=([A-Za-z0-9]+)/)[1];
  assert.ok(url.includes('redirect_uri=' + encodeURIComponent('https://kahokuss.github.io/portal/')), 'GitHub Pages の画面に戻る');
  const login = post({ action: 'login', payload: { code: 'login:U2', state } });
  assert.ok(login.ok && login.ok.key, JSON.stringify(login));
  const st = post({ action: 'bootstrap', key: login.ok.key });
  assert.strictEqual(st.ok.me.name, '鈴木');
  assert.ok(post({ action: 'bootstrap', key: 'B'.repeat(32) }).error.includes('ログインが切れ'));
  assert.ok(post({ action: 'login', payload: { code: 'login:U2', state } }).error.includes('有効期限'), 'state は使い捨て');
  assert.strictEqual(gas.ctx.doPost({ parameter: { token: 'wrong' }, postData: { contents: '{}' } }).text, 'OK', 'token付きはLINEの受付として扱う');
});

test('管理用の関数はWebアプリからは動かない', () => {
  const gas = setupClub();
  assert.throws(() => gas.ctx.setup(), /持ち主/);
});

test('GitHub Pages 用の画面（docs/index.html）が最新', () => {
  require('child_process').execFileSync('node', [require('path').join(__dirname, '../tools/build-pages.js'), '--check']);
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
