// お試しポータル（docs/demo/）の中で動くもの。tools/build-demo.js がこのファイルを埋め込む。
// テスト用の偽サーバー（tests/gas-mock.js と src/*.gs）をブラウザの中で動かし、ダミーの家族20組を入れる。
// 本物のスプレッドシート・LINE・Googleドライブには一切つながらない。
/* global FILES, GAS_MOCK_SRC */
(function () {
  'use strict';

  // ---- MD5（Apps Script の Utilities.computeDigest のまね） ----
  function md5bytes(str) {
    var bytes = Array.from(new TextEncoder().encode(str));
    var K = [], S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    var len = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 0; i < 8; i++) bytes.push(i < 4 ? (len >>> (8 * i)) & 0xff : 0);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (var off = 0; off < bytes.length; off += 64) {
      var M = [];
      for (i = 0; i < 16; i++) M[i] = bytes[off + i * 4] | (bytes[off + i * 4 + 1] << 8) | (bytes[off + i * 4 + 2] << 16) | (bytes[off + i * 4 + 3] << 24);
      var A = a0, B = b0, C = c0, D = d0;
      for (i = 0; i < 64; i++) {
        var F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; } else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    var out = [];
    [a0, b0, c0, d0].forEach(function (w) { for (var j = 0; j < 4; j++) out.push((w >>> (8 * j)) & 0xff); });
    return out;
  }

  // ---- Node の require のかわり（gas-mock.js をそのまま動かすため） ----
  var shim = {
    fs: {
      readFileSync: function (p) { var n = String(p).split('/').pop(); if (!(n in FILES)) throw new Error('no file ' + n); return FILES[n]; },
      readdirSync: function () { return Object.keys(FILES); },
    },
    path: { join: function () { return Array.prototype.slice.call(arguments).join('/'); } },
    crypto: {
      randomUUID: function () { return (self.crypto && self.crypto.randomUUID) ? self.crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); },
      createHash: function () { var s = ''; var h = { update: function (t) { s += t; return h; }, digest: function (enc) { var b = md5bytes(s); return enc === 'hex' ? b.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('') : b; } }; return h; },
    },
    // vm：見えない iframe を Apps Script の「世界」にする（const もふくめて、src/*.gs の上の階層がそのまま使える）
    vm: {
      createContext: function (ctx) {
        var f = document.createElement('iframe');
        f.style.display = 'none';
        document.body.appendChild(f);
        var w = f.contentWindow;
        Object.keys(ctx).forEach(function (k) { w[k] = ctx[k]; });
        ctx.__win = w;
        return ctx;
      },
      runInContext: function (code, ctx) {
        var w = ctx.__win, d = w.document, s = d.createElement('script');
        s.textContent = code.replace(/this\.__run = /, 'window.__run = ');
        d.head.appendChild(s);
        // 関数（doGet・api など）を ctx から呼べるように
        Object.getOwnPropertyNames(w).forEach(function (k) { if (!(k in ctx) && typeof w[k] === 'function') { try { ctx[k] = w[k]; } catch (e) { /* 無視 */ } } });
        ctx.__run = w.__run;
      },
    },
  };
  var module = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', '__dirname', GAS_MOCK_SRC)(function (n) { return shim[n]; }, module, '/tests');
  var createGas = module.exports.createGas;

  // ---- ダミーデータ（名前はすべて架空） ----
  var SEI = ['山田', '佐藤', '鈴木', '高橋', '田中', '伊藤', '渡辺', '中村', '小林', '加藤', '吉田', '山本', '松本', '井上', '木村', '林', '清水', '山口', '森', '池田'];
  var MEI = ['たろう', 'はな', 'けんた', 'さくら', 'ゆうと', 'みお', 'そうた', 'ひなた', 'りく', 'あおい', 'はると', 'ゆい', 'かいと', 'めい', 'こうき', 'りん', 'だいち', 'あかり', 'しょう', 'ここな'];
  function ymd(d) { return new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10); }
  function jst(s) { return new Date(s + '+09:00'); }

  function seed() {
    var now = new Date();
    var gas = createGas({ now: now.toISOString() });
    gas.init();
    var today = ymd(now), day = function (n) { return ymd(new Date(now.getTime() + n * 864e5)); };
    // 練習：火・木 17:00〜18:30、土 9:00〜11:00（8週前から6週先まで）
    for (var i = -56; i <= 42; i++) {
      var ds = day(i), wd = new Date(ds + 'T00:00:00Z').getUTCDay();
      if (wd !== 2 && wd !== 4 && wd !== 6) continue;
      gas.calendar.add({ title: '通常練習', start: jst(ds + 'T' + (wd === 6 ? '09:00' : '17:00') + ':00'), end: jst(ds + 'T' + (wd === 6 ? '11:00' : '18:30') + ':00'), location: wd === 6 ? '市民グラウンド' : '第二小学校 校庭' });
    }
    gas.calendar.add({ title: '第3回 お試し記録会', start: jst(day(10) + 'T00:00:00'), end: jst(day(11) + 'T00:00:00'), allDay: true, location: '市営陸上競技場' });
    gas.calendar.add({ title: 'お試しロードレース大会', start: jst(day(31) + 'T00:00:00'), end: jst(day(32) + 'T00:00:00'), allDay: true, location: '運動公園' });
    gas.calendar.add({ title: '第2回 お試し記録会', start: jst(day(-5) + 'T00:00:00'), end: jst(day(-4) + 'T00:00:00'), allDay: true, location: '市営陸上競技場' });
    gas.calendar.add({ title: '秋の陸上競技会', start: jst(day(-20) + 'T00:00:00'), end: jst(day(-19) + 'T00:00:00'), allDay: true, location: '県営陸上競技場' });
    SEI.forEach(function (s, k) {
      var u = 'U' + (k + 1);
      gas.profiles[u] = s + 'ほごしゃ';
      gas.members.add(u);
      gas.line({ type: 'user', userId: u }, '登録 ' + s + MEI[k] + ' ' + ((k % 6) + 1) + '年');
    });
    gas.login('U1');
    gas.sheet('家族').data.forEach(function (r) { if (['U1', 'U2', 'U3', 'U4'].indexOf(r[0]) >= 0) r[3] = '○'; }); // 役員は4家族
    var keyOf = {};
    var key = function (u) { return keyOf[u] || (keyOf[u] = gas.login(u).key); };
    var api = function (u, a, p) { return gas.ctx.api(key(u), a, p); };
    SEI.forEach(function (s, k) { api('U' + (k + 1), 'saveChildren', { children: [{ name: s + ' ' + MEI[k], grade: (k % 6) + 1, sex: k % 2 ? '女' : '男' }] }); });
    // 係：会長（山田）・副会長で会計係（佐藤）・記録係と当番係（鈴木）・大会係（高橋）
    [['U1', '会長'], ['U2', '副会長・会計係'], ['U3', '記録係・当番係'], ['U4', '大会係']].forEach(function (x) { api('U1', 'setRole', { fam: x[0], role: x[1] }); });
    var st = api('U1', 'bootstrap');
    var race = st.events.find(function (e) { return e.title === '第3回 お試し記録会'; });
    var road = st.events.find(function (e) { return e.title === 'お試しロードレース大会'; });
    var past = st.events.find(function (e) { return e.title === '秋の陸上競技会'; });
    api('U1', 'saveRace', { key: race.key, title: race.title, date: race.date, place: '市営陸上競技場', type: '記録会', target: '全員', fee: 500, deadline: day(5), races: ['100m', '走幅跳', '800m'], items: ['ユニフォーム', 'スパイク', 'ゼッケン', '水筒'], meetTime: '8:00', meetPlace: '正面スタンド下', applyBy: day(7), payBy: day(10) });
    api('U1', 'saveRace', { key: road.key, title: road.title, date: road.date, place: '運動公園', type: '大会', target: '3年生以上', fee: 800, deadline: day(20), races: ['2km', '3km'] });
    api('U1', 'saveRace', { key: past.key, title: past.title, date: past.date, place: '県営陸上競技場', type: '大会', target: '全員', races: ['100m', '走幅跳'] });
    // 当番：過去の練習と大会（前回からの日数がばらばらになるように）、これからの2週間は自動で。その先は空けておく（自動で入れるのを試せる）
    var fams = SEI.map(function (s, k) { return 'U' + (k + 1); });
    var prac = st.events.filter(function (e) { return e.type === '練習' && e.date < today; });
    prac.forEach(function (e, n) { api('U1', 'setDuty', { key: e.key, fam: fams[(n * 7) % fams.length], on: true }); });
    api('U1', 'setDuty', { key: past.key, fam: 'U3', on: true });
    api('U1', 'setDuty', { key: past.key, fam: 'U4', on: true });
    api('U1', 'autoDuty', { type: '練習', days: 6, per: 1 }); // 2週目の当番はわざと空けておく（当番係の「今やること」に出る）
    api('U1', 'setDuty', { key: race.key, fam: 'U5', on: true });
    api('U1', 'setDuty', { key: race.key, fam: 'U6', on: true });
    // エントリー（保護者は参加・不参加、種目は役員が登録）
    SEI.forEach(function (s, k) {
      if (k % 5 === 4) return;
      var u = 'U' + (k + 1), name = s + ' ' + MEI[k];
      api(u, 'saveEntry', { key: race.key, child: name, join: k % 7 === 6 ? '不参加' : '参加' });
      if (k % 7 !== 6) api('U1', 'saveEntry', { key: race.key, child: name, join: '参加', races: (k % 6) + 1 >= 3 && k % 3 === 0 ? ['100m', '走幅跳'] : ['100m'] });
    });
    // 時刻表
    api('U1', 'saveTimetable', { key: race.key, rows: [
      { start: '9:30', race: '100m', group: '1・2年男子', call: '9:10' }, { start: '9:40', race: '100m', group: '1・2年女子', call: '9:20' },
      { start: '10:00', race: '100m', group: '3・4年男子', call: '9:40' }, { start: '10:10', race: '100m', group: '3・4年女子', call: '9:50' },
      { start: '10:30', race: '100m', group: '5・6年男子', call: '10:10' }, { start: '10:40', race: '100m', group: '5・6年女子', call: '10:20' },
      { start: '11:00', race: '走幅跳', group: '3〜6年', call: '10:20' }, { start: '13:00', race: '800m', group: '女子', call: '12:40' }, { start: '13:10', race: '800m', group: '男子', call: '12:50' },
    ] });
    // 休み・お知らせ
    var next = st.events.filter(function (e) { return e.type === '練習' && e.date >= today; })[0];
    if (next) [2, 6, 9].forEach(function (k) { api('U' + (k + 1), 'reportAbsence', { child: SEI[k] + ' ' + MEI[k], date: next.date, reason: '体調不良' }); });
    api('U1', 'saveNotice', { title: 'お試しポータルへようこそ', body: 'ここはダミーデータのお試し用です。自由に押して大丈夫です。本物のデータには何も入りません。', important: false });
    // ---- 役員の係ごとに「今やること」が出るように ----
    var rec = st.events.find(function (e) { return e.title === '第2回 お試し記録会'; });
    api('U1', 'saveRace', { key: rec.key, title: rec.title, date: rec.date, place: '市営陸上競技場', type: '記録会', target: '全員', fee: 400, races: ['50m', '100m', '800m'], payBy: rec.date });
    api('U1', 'saveRace', { key: past.key, title: past.title, date: past.date, place: '県営陸上競技場', type: '大会', target: '全員', fee: 500, races: ['100m', '走幅跳'] });
    SEI.forEach(function (s0, k) {
      var name = s0 + ' ' + MEI[k], g = (k % 6) + 1;
      if (k % 3 !== 2) api('U1', 'saveEntry', { key: rec.key, child: name, join: '参加', races: [g <= 2 ? '50m' : '100m'] }); // 結果はまだ（記録係）
      if (k % 2 === 0) {
        api('U1', 'saveEntry', { key: past.key, child: name, join: '参加', races: ['100m'] });
        api('U1', 'saveResult', { key: past.key, child: name, race: '100m', record: (21 - g * 0.9 + (k % 5) * 0.2).toFixed(2), place: String((k % 8) + 1), kind: '公式' });
      }
    });
    // 練習の記録（記録ダッシュボード用）
    var recs = [];
    SEI.forEach(function (s0, k) { var g = (k % 6) + 1; for (var mth = 5; mth >= 1; mth--) recs.push({ child: s0 + ' ' + MEI[k], race: g <= 2 ? '50m' : '100m', record: (g <= 2 ? 11 - g * 0.4 - (5 - mth) * 0.05 : 21 - g * 0.9 - (5 - mth) * 0.08).toFixed(2), date: day(-mth * 30), meet: '練習', kind: '練習' }); });
    api('U1', 'addRecords', { rows: recs });
    // 会計：年会費の集金（半分くらい済み）、大会の参加費の集金、過去の大会への支払い、年会費の入金
    api('U1', 'saveFee', { name: '年会費', amount: 3000, target: '全員', deadline: day(10) });
    var fee = api('U1', 'bootstrap').fees.find(function (f) { return f.name === '年会費'; });
    if (fee) SEI.forEach(function (s0, k) { if (k % 2 === 0) api('U1', 'setFeePaid', { id: fee.id, child: s0 + ' ' + MEI[k], paid: true }); });
    SEI.forEach(function (s0, k) { if (k % 5 !== 4 && k % 7 !== 6 && k % 3 === 0) api('U1', 'setPaid', { key: race.key, child: s0 + ' ' + MEI[k], paid: true }); });
    api('U1', 'saveLedger', { key: past.key, kind: '支払い', amount: 5000, payee: '県陸上競技協会', note: '参加料（10人）', date: past.date });
    api('U1', 'saveLedger', { kind: '入金', amount: 30000, note: '年会費（10家族分）', date: day(-3) });
    // 全体：ヒヤリハット（対策まだ）、アンケート
    var lastPrac = st.events.filter(function (e) { return e.type === '練習' && e.date < today; }).slice(-1)[0];
    if (lastPrac) api('U6', 'saveComment', { key: lastPrac.key, kind: 'ヒヤリハット', body: '駐車場から車が急に出てきて、子どもとぶつかりそうになった', place: '校庭の駐車場の出入口' });
    api('U1', 'savePoll', { title: '記録会の送迎、車を出せますか', options: ['出せる', '出せない'], deadline: day(6) });
    // 大会：来年への引き継ぎ
    api('U1', 'saveRaceNote', { key: road.key, memo: 'エントリーは先着順。申込開始日（例年10月はじめ）の朝にすぐ申し込む' });
    return { gas: gas, key: key };
  }

  // ---- 画面（ポータル本体は、本物と同じ Portal.html を中の枠で動かす） ----
  var PEOPLE = [['U1', '山田さん（会長）'], ['U2', '佐藤さん（副会長・会計係）'], ['U3', '鈴木さん（記録係・当番係）'], ['U4', '高橋さん（大会係）'], ['U7', '渡辺さん（保護者）'], ['U5', '田中さん（保護者・大会の当番）']];
  var world = null, who = 'U1';
  try { who = sessionStorage.getItem('demoWho') || 'U1'; } catch (e) { /* 無視 */ }
  // ?who=U7 のように、だれで開くかをリンクで決められる
  try { var qw = new URLSearchParams(location.search).get('who'); if (qw && /^U\d+$/.test(qw)) who = qw; } catch (e) { /* 無視 */ }
  var bridge = '<script>(function(){var n=0,cb={};window.addEventListener("message",function(e){var d=e.data;if(!d||!d.__demo)return;var c=cb[d.id];if(!c)return;delete cb[d.id];if(d.err)c.ng(new Error(d.err));else c.ok(d.ok);});' +
    'function runner(){var ok=function(){},ng=function(){};var r={withSuccessHandler:function(f){ok=f;return r},withFailureHandler:function(f){ng=f;return r},api:function(k,a,p){var id=++n;cb[id]={ok:ok,ng:ng};parent.postMessage({__demo:1,id:id,k:k,a:a,p:p},"*");}};return r;}' +
    'window.google={script:{get run(){return runner()}}};' +
    // 保存（PDF・Excel など）は外の画面にわたして保存する（中の枠からだと、名前が「download」になってしまう）
    'var blobs={},cu=URL.createObjectURL;URL.createObjectURL=function(b){var u=cu.call(URL,b);if(b instanceof Blob)blobs[u]=b;return u};' +
    'var oc=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){var a=this;if(a.download&&blobs[a.href]){parent.postMessage({__demoSave:1,name:a.download,blob:blobs[a.href]},"*");return}return oc.call(this)};var od=EventTarget.prototype.dispatchEvent;EventTarget.prototype.dispatchEvent=function(ev){if(this instanceof HTMLAnchorElement&&ev&&ev.type==="click"&&this.download&&blobs[this.href]){this.click();return true}return od.call(this,ev)};' +
    '})();<\/script>';

  function label(u) { var p = PEOPLE.filter(function (x) { return x[0] === u; })[0]; return p ? p[1] : u; }
  function drawMenu() {
    document.getElementById('whoName').textContent = label(who).replace(/さん（/, '（');
    document.getElementById('whoList').innerHTML = PEOPLE.map(function (p) { return '<button type="button" data-who="' + p[0] + '"' + (p[0] === who ? ' class="on"' : '') + '>' + p[1] + '</button>'; }).join('');
  }
  function open(u) {
    who = u;
    drawMenu();
    try { sessionStorage.setItem('demoWho', u); } catch (e) { /* 無視 */ }
    var html = world.gas.login(u).html.replace('<head>', '<head>' + bridge);
    document.getElementById('app').srcdoc = html;
  }
  // ---- みんなで共有するデータ（Cloudflare）。つながらないときは、この端末だけのダミーデータで動く ----
  var API = (typeof DEMO_API === 'string' && DEMO_API) || '';
  try { var qa = new URLSearchParams(location.search).get('api'); if (qa !== null) API = qa; } catch (e) { /* 無視 */ }
  var ver = 0, lastSnap = '', lastCheck = 0, shared = false;
  var FRESH_DAYS = 14; // これより古いダミーデータは、日付がずれるので作り直す
  function snapshot() {
    var g = world.gas, ss = g.ctx.SpreadsheetApp.openById(g.props.SPREADSHEET_ID);
    var o = {
      seededAt: world.seededAt,
      props: g.props,
      sheets: ss.getSheets().map(function (sh) { return { name: sh.name, data: sh.data, maxRows: sh.maxRows }; }),
      cal: { seq: g.calendar.seq, events: g.calendar.events.map(function (e) { return { id: e.id, title: e.title, start: e.start, end: e.end, allDay: !!e.allDay, location: e.location || '' }; }) },
      profiles: g.profiles,
      members: Array.from(g.members),
    };
    return JSON.stringify(o, function (k, v) { var x = this[k]; return x instanceof Date ? { $d: x.getTime() } : v; });
  }
  function restore(text) {
    var g = world.gas, D = g.ctx.Date;
    var o = JSON.parse(text, function (k, v) { return v && typeof v === 'object' && typeof v.$d === 'number' && Object.keys(v).length === 1 ? new D(v.$d) : v; });
    Object.keys(g.props).forEach(function (k) { delete g.props[k]; });
    Object.assign(g.props, o.props);
    var ss;
    try { ss = g.ctx.SpreadsheetApp.openById(o.props.SPREADSHEET_ID); } catch (e) { ss = g.ctx.SpreadsheetApp.create('demo'); g.props.SPREADSHEET_ID = ss.getId(); }
    ss.sheets = [];
    o.sheets.forEach(function (x) { var sh = ss.insertSheet(x.name); sh.data = x.data; sh.maxRows = x.maxRows || 1000; });
    g.calendar.events = []; g.calendar.seq = o.cal.seq;
    o.cal.events.forEach(function (e) { g.calendar.add(e); });
    Object.keys(g.profiles).forEach(function (k) { delete g.profiles[k]; });
    Object.assign(g.profiles, o.profiles);
    g.members.clear(); o.members.forEach(function (m) { g.members.add(m); });
    Object.keys(g.cache).forEach(function (k) { delete g.cache[k]; });
    world.seededAt = o.seededAt || Date.now();
    lastSnap = snapshot();
  }
  function blank() {
    var gas = createGas({ now: new Date().toISOString() });
    return { gas: gas };
  }
  function req(method, q, body) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var t = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : 0;
    return fetch(API + '/state' + q, { method: method, body: body, signal: ctl && ctl.signal, headers: body ? { 'Content-Type': 'text/plain' } : undefined })
      .then(function (r) { clearTimeout(t); if (r.status === 204) return null; return r.text().then(function (x) { return { status: r.status, text: x }; }); });
  }
  // 「{"version":n,"state":…}」から state の部分だけを切り出す（大きいので、全部は読み直さない）
  function split(text) {
    var m = text.match(/^\{"(?:ok":false,")?version":(\d+),"state":/);
    return m ? { version: Number(m[1]), state: text.slice(m[0].length, -1) } : null;
  }
  function stale(text) { try { var m = text.match(/"seededAt":(\d+)/); return !m || Date.now() - Number(m[1]) > FRESH_DAYS * 864e5; } catch (e) { return true; } }
  function push(force) {
    var snap = snapshot();
    if (!shared || (!force && snap === lastSnap)) return Promise.resolve('same');
    return req('POST', '?base=' + ver, snap).then(function (r) {
      if (r.status === 200) { ver = JSON.parse(r.text).version; lastSnap = snap; return 'ok'; }
      if (r.status === 409) { var x = split(r.text); if (x && x.state !== 'null') { ver = x.version; restore(x.state); } return 'conflict'; }
      return 'ng';
    }, function () { return 'ng'; });
  }
  function pull() {
    if (!shared || Date.now() - lastCheck < 3000) return Promise.resolve();
    lastCheck = Date.now();
    return req('GET', '?since=' + ver).then(function (r) {
      if (!r || r.status !== 200) return;
      var x = split(r.text);
      if (x && x.state !== 'null' && x.version !== ver) { ver = x.version; restore(x.state); }
    }, function () { /* つながらないときは、手元のまま */ });
  }
  function seedWorld() { world = seed(); world.seededAt = Date.now(); lastSnap = ''; }
  // 画面にはすぐ答え、共有の置き場への保存はうしろで（スマホでも待たせない）
  var pending = [], syncing = null;
  function run(d) { return JSON.parse(JSON.stringify(world.gas.ctx.api(d.k, d.a, d.p))); }
  function sync() {
    if (!shared) return Promise.resolve();
    if (syncing) return syncing;
    var n = 0;
    var loop = function () {
      return push(false).then(function (st) {
        if (st === 'ok' || st === 'same') { pending = []; return; }
        if (st === 'conflict' && n++ < 3) { // ほかの人が先に変えていたら、最新の上で自分の操作をやり直す
          pending.forEach(function (d) { try { run(d); } catch (e) { /* 無視 */ } });
          return loop();
        }
      });
    };
    syncing = loop().then(function () { syncing = null; if (pending.length) setTimeout(sync, 2000); }, function () { syncing = null; });
    return syncing;
  }
  function call(d) {
    var res = run(d);
    if (shared && snapshot() !== lastSnap) { pending.push(d); setTimeout(sync, 0); }
    return res;
  }
  // ほかの人の変更は、うしろで時々読み込む（自分の保存が終わっているときだけ）
  setInterval(function () { if (shared && !syncing && !pending.length && !document.hidden) pull(); }, 10000);
  window.addEventListener('message', function (e) {
    var d = e.data, f = document.getElementById('app');
    if (d && d.__demoSave && e.source === f.contentWindow && d.blob instanceof Blob) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(d.blob); a.download = String(d.name || 'file'); document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      return;
    }
    if (!d || !d.__demo || e.source !== f.contentWindow) return;
    var res;
    try { res = { ok: call(d) }; } catch (err) { res = { err: String(err && err.message || err) }; }
    res.__demo = 1; res.id = d.id;
    f.contentWindow.postMessage(res, '*');
  });
  function note() {
    var el = document.getElementById('shareNote');
    if (el) el.textContent = shared ? 'お試しのデータは、見ている人みんなで共有です（本物のデータには入りません）' : 'この端末だけのお試しデータです（本物のデータには入りません）';
  }
  function start() {
    var menu = document.getElementById('menu');
    document.getElementById('fab').addEventListener('click', function (e) { e.stopPropagation(); menu.hidden = !menu.hidden; });
    document.getElementById('whoList').addEventListener('click', function (e) { var b = e.target.closest('[data-who]'); if (!b) return; menu.hidden = true; if (b.dataset.who !== who) { lastCheck = 0; open(b.dataset.who); sync(); } });
    document.addEventListener('click', function (e) { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
    document.getElementById('reset').addEventListener('click', function () {
      menu.hidden = true;
      if (!confirm(shared ? 'お試しデータを最初の状態にもどしますか？（見ている人みんなの分がもどります）' : 'ダミーデータを最初の状態にもどしますか？')) return;
      seedWorld(); open(who); pending = []; push(true);
    });
    var ready = function () { note(); open(who); document.getElementById('loading').hidden = true; sync(); };
    if (!API) { seedWorld(); ready(); return; }
    req('GET', '').then(function (r) {
      var x = r && r.status === 200 ? split(r.text) : null;
      if (!x) throw new Error('no state');
      shared = true; ver = x.version; lastCheck = Date.now();
      if (x.state === 'null' || stale(x.state)) seedWorld(); else { world = blank(); restore(x.state); }
      return ready();
    }).catch(function () { shared = false; if (!world) seedWorld(); ready(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(start, 30); }); else setTimeout(start, 30);
})();
