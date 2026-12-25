// 河北SS ポータル（Apps Script）。このファイルは tools/build-pages.js が src/*.gs をつなげて作ります。
// 更新のしかた：Apps Script のエディタで「コード.gs」の中身を全部消して、このファイルの中身を全部貼り付け、保存します。
// そのあと「デプロイ」→「デプロイを管理」→ 鉛筆 →「新バージョン」→「デプロイ」。

// ===== Bot.gs =====
/**
 * Botに聞くと答える機能（返信なので、1対1のトークなら通数はかかりません）。
 *   新着 … わが家にかかわること（次の練習・当番・エントリーの締切・新しいお知らせ・ヒヤリハット）。役員には確認待ちの休みなども
 *   今日 … 今日の予定。大会の日は、わが家の子の時刻・招集・ナンバー
 *   予定 … これからの予定5件
 *   休み … 休みの連絡（「休み 明日」「休み たろう 10/20 体調不良」）。ボタンからも選べる
 *   当番 … わが家の当番
 *   出欠 … 次の練習の休みの人
 *   エントリー … 大会のエントリーの状況と締切
 */

/** 返事の下に出すボタン（クイックリプライ） */
function quickItems_(labels) {
  return {
    items: labels.slice(0, 13).map((x) => {
      if (x && x.type === 'uri') return { type: 'action', action: { type: 'uri', label: String(x.label).slice(0, 20), uri: x.uri } };
      const label = typeof x === 'string' ? x : x[0];
      const text = typeof x === 'string' ? x : x[1];
      return { type: 'action', action: { type: 'message', label: label.slice(0, 20), text: text } };
    }),
  };
}

const MAIN_QUICK = ['メニュー', '新着', 'カレンダー', '休み'];

/** 「カレンダー 12」→ 今日から見て近いほうの12月 */
function botMonthOf_(m) {
  const t = today_(), y = Number(t.slice(0, 4)), now = Number(t.slice(5, 7));
  const yy = m < now - 3 ? y + 1 : y;
  return yy + '-' + ('0' + Math.min(12, Math.max(1, m))).slice(-2);
}

/** 文章の配列を、最後にボタンを付けた返事にする */
function botMessages_(texts, quick) {
  const msgs = texts.filter(Boolean).slice(0, 5).map((t) => text_(t));
  if (msgs.length) msgs[msgs.length - 1].quickReply = quickItems_(quick || MAIN_QUICK);
  return msgs;
}

function botData_() {
  const today = today_();
  const races = {};
  readRows_(SHEETS.RACES).forEach((r) => (races[r.eventKey] = r));
  const events = readRows_(SHEETS.EVENTS)
    .filter((e) => e['状態'] !== '中止' && e['日付'] >= today)
    .sort(compareEvents_)
    .map((e) => ({ row: e, key: e.eventKey, date: e['日付'], title: e['タイトル'], place: e['場所'], race: !!races[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習', detail: races[e.eventKey] ? raceToObj_(races[e.eventKey]) : null }));
  return { today: today, events: events, races: races };
}

function famLabelMap_() {
  const map = {};
  familiesList_(readRows_(SHEETS.FAMILIES), activeChildren_()).forEach((f) => (map[f.id] = f.label));
  return map;
}

/** まだ予定に反映していない、LINEの変更連絡（その予定の分） */
function pendingNotices_() {
  const out = {};
  readRows_(SHEETS.COMMENTS).forEach((c) => {
    if (c.id && c['種類'] === '変更連絡' && !c['対策'] && c.eventKey) (out[c.eventKey] = out[c.eventKey] || []).push(c);
  });
  return out;
}

function noticeLine_(list) {
  return list && list.length ? '📣 変更連絡あり（' + list[list.length - 1]['表示名'] + 'さん）：' + String(list[list.length - 1]['本文']).replace(/\s+/g, ' ').slice(0, 60) : '';
}

function whenText_(e) {
  return formatWhen_(e.row) + ' ' + e.title + (e.place ? '（' + e.place + '）' : '');
}

function dayWord_(date, today) {
  const n = Math.round((new Date(date + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000);
  return n === 0 ? '今日' : n === 1 ? '明日' : n === 2 ? 'あさって' : 'あと' + n + '日';
}

function botUser_(ev) {
  const userId = ev.source.userId;
  const family = findFamily_(userId);
  const kids = childrenOf_(userId);
  return { userId: userId, family: family, admin: isAdmin_(family), famId: family ? famIdOf_(family) : userId, kids: kids, name: (family && family['表示名']) || '' };
}

function needRegister_(ev) {
  respond_(ev, botMessages_(['先にお子さんを登録してください。\n「登録 山田たろう 3年」と送るか、ポータルの「わが家」から登録できます。\n' + portalUrl_()], ['ヘルプ', 'ポータル']));
}

// ---- 新着 ----

function handleNews_(ev) {
  const u = botUser_(ev);
  const d = botData_();
  const lines = ['🔔 ' + CONFIG.CLUB_NAME + ' 新着（' + formatDate_(d.today) + '）'];
  const absences = readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['日付'] >= d.today);
  const duties = readRows_(SHEETS.DUTIES).filter((x) => x['日付'] >= d.today && !isRaceStaffRow_(x));
  const labels = famLabelMap_();

  const np = d.events.find((e) => !e.race);
  if (np) {
    const off = absences.filter((a) => a['日付'] === np.date);
    const duty = duties.filter((x) => x.eventKey === np.key).map((x) => labels[x['家族ID']] || '').filter(Boolean);
    lines.push('', '🏃 次の練習（' + dayWord_(np.date, d.today) + '）', whenText_(np), '休み ' + off.length + '人' + (duty.length ? '・当番 ' + duty.join('、') : ''));
    if (duties.some((x) => x.eventKey === np.key && x['家族ID'] === u.famId) && off.length) lines.push('（当番のため表示）休む子：' + off.map((a) => a['子ども']).join('、'));
    const nl = noticeLine_(pendingNotices_()[np.key]);
    if (nl) lines.push(nl);
  }

  const mine = duties.filter((x) => x['家族ID'] === u.famId && x['日付'] <= addDays_(d.today, 14));
  if (mine.length) {
    lines.push('', '🧹 わが家の当番');
    mine.forEach((x) => { const e = d.events.find((y) => y.key === x.eventKey); if (e) lines.push('・' + formatDate_(e.date) + ' ' + x['種類'] + '当番' + (x['役割'] ? '・' + x['役割'] : '') + '（' + e.title + '）'); });
  }

  const entries = readRows_(SHEETS.ENTRIES);
  const todo = [];
  d.events.filter((e) => e.race && e.detail && e.detail.deadline && e.detail.deadline >= d.today).forEach((e) => {
    u.kids.forEach((k) => {
      if (!inTarget_(e.detail.target, k.grade)) return;
      if (!entries.some((x) => x.eventKey === e.key && x['子ども'] === k.name)) todo.push('・' + e.title + '：' + k.name + ' 未回答（締切 ' + formatDate_(e.detail.deadline) + '）');
    });
  });
  if (todo.length) lines.push('', '✅ エントリーの回答がまだです', ...todo.slice(0, 5));

  const seen = (u.family && u.family['新着確認']) || '';
  const notices = readRows_(SHEETS.NOTICES).filter((n) => n.id && n['日時'] > (seen || now_().slice(0, 10) + ' 00')).sort((a, b) => (a['日時'] < b['日時'] ? 1 : -1));
  const recent = notices.length ? notices : readRows_(SHEETS.NOTICES).filter((n) => n.id && n['日付'] >= addDays_(d.today, -7));
  if (recent.length) {
    lines.push('', notices.length ? '📢 新しいお知らせ' : '📢 最近のお知らせ');
    recent.slice(0, 3).forEach((n) => lines.push('・' + n['タイトル'] + (n['本文'] ? '：' + String(n['本文']).slice(0, 40) : '')));
  }

  const nm = readRows_(SHEETS.COMMENTS).filter((c) => c.id && c['種類'] === 'ヒヤリハット' && c['公開'] !== '役員' && String(c['日時']).slice(0, 10) >= addDays_(d.today, -14));
  if (nm.length) {
    lines.push('', '⚠ ヒヤリハット（2週間以内）');
    nm.slice(-3).forEach((c) => lines.push('・' + (c['場所'] ? c['場所'] + '：' : '') + String(c['本文']).slice(0, 40) + (c['対策'] ? '\n　→ 対策：' + String(c['対策']).slice(0, 40) : '（対策まだ）')));
  }

  const adminLines = [];
  if (u.admin) {
    const unack = absences.filter((a) => a['確認'] !== '済');
    if (unack.length) {
      adminLines.push('🙋 確認していない休みの連絡 ' + unack.length + '件');
      unack.slice(0, 8).forEach((a) => adminLines.push('・' + formatDate_(a['日付']) + ' ' + a['子ども'] + '（' + a['理由'] + (a['メモ'] ? '・' + a['メモ'] : '') + '）'));
    }
    const pend = readRows_(SHEETS.COMMENTS).filter((c) => c.id && c['種類'] === '変更連絡' && !c['対策']);
    if (pend.length) adminLines.push('📣 予定にまだ反映していない変更連絡 ' + pend.length + '件（ポータルの練習のページで「予定に反映する」）');
    const open = readRows_(SHEETS.COMMENTS).filter((c) => c.id && c['種類'] === 'ヒヤリハット' && !c['対策']);
    if (open.length) adminLines.push('⚠ 対策がまだのヒヤリハット ' + open.length + '件');
    const tasks = readRows_(SHEETS.TASKS);
    d.events.filter((e) => e.detail && e.detail.applyBy && e.detail.applyBy <= addDays_(d.today, 7)).forEach((e) => {
      const done = tasks.some((t) => t.eventKey === e.key && t['種類'] === 'エントリー控え' && t['状態'] === '済');
      if (!done) adminLines.push('📮 申込期限が近い：' + e.title + '（' + formatDate_(e.detail.applyBy) + '・' + dayWord_(e.detail.applyBy, d.today).replace('今日', '今日まで') + '）');
    });
    const nowStr = now_().slice(0, 16), soon = fmt_(new Date(Date.now() + 24 * 3600000), 'yyyy-MM-dd HH:mm');
    d.events.filter((e) => e.detail).forEach((e) => {
      Object.keys(e.detail.deadlines || {}).forEach((k) => {
        const at = e.detail.deadlines[k];
        if (at < nowStr || at > soon) return;
        const done = tasks.filter((t) => t.eventKey === e.key && t['種類'] === k);
        if (done.length && done.every((t) => t['状態'] === '済')) return;
        adminLines.push('⏰ ' + deadlineLabel_(k) + '：' + at.slice(5, 10).replace('-', '/') + ' ' + at.slice(11) + 'まで（' + e.title + '）');
      });
    });
    const noDuty = d.events.filter((e) => e.date <= addDays_(d.today, 14) && !duties.some((x) => x.eventKey === e.key));
    if (noDuty.length) adminLines.push('🧹 当番が決まっていない予定（2週間以内）' + noDuty.length + '件');
    if (adminLines.length) adminLines.unshift('【役員向け】');
  }

  if (lines.length === 1) lines.push('', '新しいことはありません。');
  if (u.family) withLock_(() => { const f = findFamily_(u.userId); if (f) { f['新着確認'] = now_(); updateRow_(SHEETS.FAMILIES, f); } });
  const msgs = botMessages_([lines.join('\n'), adminLines.length ? adminLines.join('\n') + '\n\n詳しくはポータルの管理メニューで\n' + portalUrl_() : '']);
  // 次の練習・次の大会をカードでも（休み・参加をそのまま押せる）
  const cards = [d.events.find((e) => !e.race), d.events.find((e) => e.race)].filter(Boolean);
  if (cards.length && u.kids.length) { try { msgs.push(eventsCarousel_(cards, u, d, '次の練習・大会')); } catch (err) { console.warn(err); } }
  respond_(ev, msgs);
}

// ---- 今日・予定 ----

/** 今日の「やること」（目標）の文。なければ空 */
function goalTodayText_(u, today) {
  const list = todayGoalActions_(u.kids.map((k) => k.name), today);
  const lines = [];
  if (list.length) lines.push('🎯 今日やること（目標）', ...list.map((x) => (x.done ? '✓ ' : '□ ') + (u.kids.length > 1 ? x.child + '：' : '') + x.t));
  // 連続日数・この7日・ペース予想（目標がある子だけ）
  u.kids.forEach((k) => {
    const st = kidGoalStats_(k.name, today);
    if (!st.hero) return;
    const who = u.kids.length > 1 ? k.name + '：' : '';
    const bits = [];
    if (st.streak >= 2) bits.push('🔥 ' + st.streak + '日連続');
    if (st.plan7 >= 3) bits.push('この7日 ' + st.done7 + '/' + st.plan7);
    if (bits.length) lines.push(who + bits.join('・'));
    if (st.pace) lines.push(who + (st.pace.ok ? '👍 ' + st.pace.race + '：このペースなら届きそう（' + formatDate_(st.pace.at) + 'に ' + st.pace.pred + ' の予想）' : '⏱ ' + st.pace.race + '：このままだと ' + formatDate_(st.pace.at) + 'に ' + st.pace.pred + '（あと ' + st.pace.gap + '）'));
    if (!st.hasActs) lines.push(who + '⚠ 目標に向けた「やること」がまだ決まっていません');
  });
  if (!lines.length) return '';
  if (list.length) lines.push('できたらポータルの「目標・自主トレ」でチェック');
  // 土・日は週のふりかえりも
  const wd = new Date(today + 'T00:00:00Z').getUTCDay();
  if (wd === 0 || wd === 6) u.kids.forEach((k) => { if (kidGoalStats_(k.name, today).hero) lines.push('', weekReviewText_(k.name, today)); });
  return lines.join('\n');
}

/** 「ふりかえり」：今週（月曜は先週）のできた・できなかった */
function handleReview_(ev) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  respond_(ev, botMessages_(u.kids.slice(0, 4).map((k) => weekReviewText_(k.name, today_()))));
}

function handleToday_(ev) {
  const u = botUser_(ev);
  const d = botData_();
  const todays = d.events.filter((e) => e.date === d.today);
  const goalText = goalTodayText_(u, d.today);
  if (!todays.length) {
    const next = d.events[0];
    return respond_(ev, botMessages_(['今日の予定はありません。' + (next ? '\n次は ' + whenText_(next) + '（' + dayWord_(next.date, d.today) + '）' : ''), goalText]));
  }
  const tasks = readRows_(SHEETS.TASKS);
  const entries = readRows_(SHEETS.ENTRIES);
  const notices = pendingNotices_();
  const out = todays.map((e) => {
    const lines = ['📅 今日 ' + whenText_(e)];
    if (notices[e.key]) lines.push(noticeLine_(notices[e.key]));
    if (e.race && e.detail && (e.detail.meetTime || e.detail.meetPlace)) lines.push('集合 ' + [e.detail.meetTime, e.detail.meetPlace].filter(Boolean).join(' '));
    const jin = e.race && tasks.find((t) => t.eventKey === e.key && t['種類'] === '陣地');
    if (jin && (jin['メモ'] || jin['写真ID'])) lines.push('📍 陣地：' + (jin['メモ'] ? String(jin['メモ']).replace(/\s+/g, ' ').slice(0, 80) : '写真あり') + (jin['写真ID'] ? '（写真はポータルで）' : ''));
    if (e.race) {
      const rows = readRows_(SHEETS.TIMETABLE).filter((r) => r.id && r.eventKey === e.key);
      u.kids.forEach((k) => {
        const x = entries.find((y) => y.eventKey === e.key && y['子ども'] === k.name);
        if (!x || x['回答'] !== '参加') return;
        const bib = tasks.find((t) => t.eventKey === e.key && t['種類'] === 'ナンバー' && t['対象'] === k.name);
        lines.push('', '👟 ' + k.name + (bib && bib['メモ'] ? '（ナンバー ' + bib['メモ'] + '）' : ''));
        const mine = rows.filter((r) => splitNames_(x['種目']).some((q) => sameRaceGs_(r['種目'], q) && qualOkGs_(q, r['区分'])) && groupMatchGs_(r['区分'], k)).sort((a, b) => (padTime_(a['開始']) < padTime_(b['開始']) ? -1 : 1));
        const adv = (r) => !needsAdvanceGs_(rows, r) || tasks.some((t) => t.eventKey === e.key && t['種類'] === '進出' && t['対象'] === k.name + '|' + r.id && t['状態'] === '済');
        if (!mine.length) lines.push('　種目：' + (x['種目'] || '—') + '（タイムテーブルはまだ）');
        mine.forEach((r) => {
          const lane = tasks.find((t) => t.eventKey === e.key && t['種類'] === 'レーン' && t['対象'] === k.name + '|' + r.id);
          lines.push('　' + (r['開始'] || '—') + ' ' + r['種目'] + (r['組'] ? ' ' + r['組'] : '') + (r['招集'] ? '　招集 ' + r['招集'] : '') + (lane && lane['メモ'] ? '　' + lane['メモ'] : '') + (adv(r) ? '' : '（進んだら）'));
        });
      });
    } else {
      if (e.row['ダウン']) lines.push('🏃 ダウンに入りました（' + e.row['ダウン'].replace(/^0/, '') + '）。お迎えをお願いします');
      const off = readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['日付'] === e.date).map((a) => a['子ども']);
      lines.push('休み ' + off.length + '人' + (off.length ? '：' + off.join('、') : ''));
    }
    return lines.join('\n');
  });
  if (goalText) out.push(goalText);
  respond_(ev, botMessages_(out.slice(0, 5)));
}

function handleSchedule_(ev) {
  const d = botData_();
  const list = d.events.slice(0, 6);
  if (!list.length) return respond_(ev, botMessages_(['これからの予定はありません。']));
  // カードで出す（休み・エントリーをそのまま押せる）。カードが出せないときは文章
  try { return respond_(ev, [eventsCarousel_(d.events.slice(0, 10), botUser_(ev), d, 'これからの予定：' + list.slice(0, 3).map((e) => formatDate_(e.date) + ' ' + e.title).join('、'))]); } catch (err) { console.warn(err); }
  const lines = ['📅 これからの予定'];
  const notices = pendingNotices_();
  list.forEach((e) => lines.push((e.race ? '🏅 ' : '・') + whenText_(e) + (e.race && e.detail && e.detail.deadline && e.detail.deadline >= d.today ? '\n　締切 ' + formatDate_(e.detail.deadline) : '') + (notices[e.key] ? '\n　' + noticeLine_(notices[e.key]) : '')));
  lines.push('', 'ぜんぶ見るときはポータルで\n' + portalUrl_());
  respond_(ev, botMessages_([lines.join('\n')]));
}

// ---- 休み ----

/** 「休み 明日」「休み たろう 10/20 体調不良 熱があります」を読み取る */
function parseAbsenceArgs_(args, kids, practiceDates, today) {
  const tokens = toHalfWidth_(args || '').trim().split(/\s+/).filter(Boolean);
  let child = kids.length === 1 ? kids[0].name : '';
  let date = '';
  let reason = '';
  const memo = [];
  tokens.forEach((t) => {
    const k = kids.find((c) => c.name === t || c.name.indexOf(t) >= 0);
    if (k && !child) { child = k.name; return; }
    if (k && child === k.name) return;
    const dd = t === '今日' ? today : t === '明日' ? addDays_(today, 1) : t === 'あさって' ? addDays_(today, 2) : parseDateCell_(t.replace(/^(\d{1,2})日$/, (m, n) => today.slice(5, 7) + '/' + n));
    if (dd && !date) { date = dd; return; }
    if (!reason && CHOICES.ABSENCE_REASONS.indexOf(t) >= 0) { reason = t; return; }
    memo.push(t);
  });
  if (!date) date = practiceDates[0] || '';
  return { child: child, date: date, reason: reason || 'その他', memo: memo.join(' ') };
}

function handleAbsence_(ev, args) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  const d = botData_();
  const practices = d.events.filter((e) => !e.race).slice(0, 4);
  if (!args) {
    const quick = [];
    practices.slice(0, u.kids.length > 1 ? 3 : 4).forEach((e) => u.kids.forEach((k) => quick.push([(u.kids.length > 1 ? short_(k.name) + ' ' : '') + formatDate_(e.date), { a: 'abs', d: e.date, c: k.name }, formatDate_(e.date) + ' ' + k.name + 'は休み'])));
    const picks = u.kids.map((k) => ({ type: 'datetimepicker', label: ('📅 ' + (u.kids.length > 1 ? short_(k.name) + ' ' : '') + '日付を選ぶ').slice(0, 20), data: pbData_({ a: 'abs', c: k.name }), mode: 'date', initial: d.today, min: d.today }));
    return respond_(ev, [Object.assign(text_('休みの連絡をします。下のボタンから選ぶか、\n「休み 明日」「休み ' + u.kids[0].name + ' 10/20 体調不良」\nのように送ってください。\n理由とひとことは、役員と本人だけに見えます。'), { quickReply: quickPb_(picks.concat(quick.slice(0, 12 - picks.length))) })]);
  }
  const p = parseAbsenceArgs_(args, u.kids, practices.map((e) => e.date), d.today);
  if (!p.child) return respond_(ev, botMessages_(['だれのお休みか、名前も書いてください。\n例：休み ' + u.kids[0].name + ' 明日'], u.kids.map((k) => ['休み ' + k.name.slice(-6), '休み ' + k.name + ' ' + (p.date || '')])));
  if (!p.date) return respond_(ev, botMessages_(['日にちが分かりませんでした。例：休み 明日、休み 10/20']));
  try {
    const msg = reportAbsenceAction_({ userId: u.userId, name: u.name || getDisplayName_(ev.source), admin: u.admin }, p);
    const onDay = d.events.find((e) => e.date === p.date);
    respond_(ev, botMessages_(['✅ ' + msg + '（' + p.reason + (p.memo ? '・' + p.memo : '') + '）' + (onDay ? '\n' + whenText_(onDay) : '\n※この日は予定が入っていません') + '\n取り消すときは「休み取消」と送ってください。'], ['休み取消', '新着', '予定']));
  } catch (err) {
    respond_(ev, botMessages_(['⚠ ' + String(err.message || err)]));
  }
}

function handleAbsenceCancel_(ev) {
  const u = botUser_(ev);
  const mine = readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['連絡者userId'] === u.userId && a['日付'] >= today_()).sort((a, b) => (a['日時'] < b['日時'] ? 1 : -1));
  if (!mine.length) return respond_(ev, botMessages_(['取り消せる休みの連絡はありません。']));
  const a = mine[0];
  withLock_(() => clearRow_(SHEETS.ABSENCES, a));
  respond_(ev, botMessages_(['🗑 ' + formatDate_(a['日付']) + ' ' + a['子ども'] + 'の休みの連絡を取り消しました。' + (mine.length > 1 ? '\nほかにもあれば、もう一度「休み取消」と送ってください（新しい順に取り消します）。' : '')]));
}

// ---- 当番・出欠・エントリー ----

function handleDuty_(ev) {
  const u = botUser_(ev);
  const d = botData_();
  const labels = famLabelMap_();
  const all = readRows_(SHEETS.DUTIES).filter((x) => x['日付'] >= d.today);
  const duties = all.filter((x) => !isRaceStaffRow_(x));
  const mine = all.filter((x) => x['家族ID'] === u.famId);
  const lines = ['🧹 わが家の当番'];
  if (!mine.length) lines.push('これからの当番はありません。');
  mine.forEach((x) => { const e = d.events.find((y) => y.key === x.eventKey); if (e) lines.push('・' + formatDate_(e.date) + '（' + dayWord_(e.date, d.today) + '）' + (isRaceStaffRow_(x) ? '大会係（入力の担当）' : x['種類'] + '当番' + (x['役割'] ? '（' + x['役割'] + '）' : '')) + '\n　' + e.title + (e.place ? '・' + e.place : '')); });
  const next = d.events.slice(0, 5).map((e) => '・' + formatDate_(e.date) + ' ' + e.title + '：' + (duties.filter((x) => x.eventKey === e.key).map((x) => labels[x['家族ID']]).filter(Boolean).join('、') || '未定'));
  // 役員には、当番カレンダー（輪番づくり）を開くボタン
  if (u.admin) return respond_(ev, botMessages_([lines.join('\n'), '📋 これからの当番\n' + next.join('\n'), '🗓 当番の入れかえ・空きの自動割り当ては「当番カレンダー」で\n' + dutyCalUrl_()], [{ type: 'uri', label: '🗓 当番カレンダー', uri: dutyCalUrl_() }].concat(MAIN_QUICK)));
  respond_(ev, botMessages_([lines.join('\n'), '📋 これからの当番\n' + next.join('\n')]));
}

/** 当番カレンダー（輪番づくり・役員）を開くアドレス */
function dutyCalUrl_() {
  // GitHub Pages のポータルなら、役員ページ（staff/）を直接開く
  if (CONFIG.PORTAL_URL) return String(CONFIG.PORTAL_URL).replace(/\/?$/, '/') + 'staff/?adm=dutycal';
  const u = portalUrl_();
  return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'adm=dutycal';
}

/** 「当番カレンダー」「輪番」と送られたとき：役員にはボタン、ほかの人には自分の当番 */
function handleDutyCal_(ev) {
  const u = botUser_(ev);
  if (!u.admin) return handleDuty_(ev);
  respond_(ev, [flex_('当番カレンダー', { type: 'bubble', body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', contents: [
    txt_('🗓 当番カレンダー（輪番づくり）', { weight: 'bold', size: 'md' }),
    txt_('月のカレンダーで、練習・大会の当番を入れる・入れかえる・空きを自動で入れる（役員）', { size: 'xs', color: C_SUB }),
    btn_(uriAction_('当番カレンダーを開く', dutyCalUrl_()), 'primary', C_RACE),
  ] } })]);
}

function handleAttendance_(ev) {
  const u = botUser_(ev);
  const d = botData_();
  const np = d.events.find((e) => !e.race);
  if (!np) return respond_(ev, botMessages_(['練習の予定がありません。']));
  const off = readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['日付'] === np.date);
  const all = activeChildren_();
  const lines = ['🏃 ' + whenText_(np) + '（' + dayWord_(np.date, d.today) + '）', '出席予定 ' + (all.length - off.length) + '人・休み ' + off.length + '人'];
  off.forEach((a) => lines.push('・' + a['子ども'] + (u.admin ? '（' + a['理由'] + (a['メモ'] ? '・' + a['メモ'] : '') + '）' : '')));
  respond_(ev, botMessages_([lines.join('\n')]));
}

function handleEntries_(ev) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  const d = botData_();
  const entries = readRows_(SHEETS.ENTRIES);
  const races = d.events.filter((e) => e.race).slice(0, 5);
  if (!races.length) return respond_(ev, botMessages_(['予定されている大会はありません。']));
  const lines = ['🏅 大会のエントリー'];
  races.forEach((e) => {
    const det = e.detail || {};
    lines.push('', formatDate_(e.date) + ' ' + e.title + (det.deadline ? '（締切 ' + formatDate_(det.deadline) + (det.deadline < d.today ? '・締切済み' : '') + '）' : ''));
    u.kids.forEach((k) => {
      if (!inTarget_(det.target, k.grade)) return lines.push('・' + k.name + '：対象外');
      const x = entries.find((y) => y.eventKey === e.key && y['子ども'] === k.name);
      lines.push('・' + k.name + '：' + (x ? x['回答'] + (x['種目'] ? '（' + x['種目'].replace(/,/g, '・') + '）' : '') + (det.fee && x['回答'] === '参加' ? (x['集金'] === '済' ? ' 参加費済' : ' 参加費まだ') : '') : '未回答'));
    });
  });
  lines.push('', '回答はポータルから\n' + portalUrl_());
  respond_(ev, botMessages_([lines.join('\n')]));
}

// ---- 画面と同じ照合（タイムテーブルの区分・種目） ----

const ROUND_ORDER_GS = ['予選', '準決勝', '決勝'];

function roundOfGs_(r) {
  const m = String(r['組'] || '').match(/準決勝|予選|決勝|タイムレース/);
  return m ? m[0] : '';
}

/** 同じ種目・区分に、前のラウンド（予選・準決勝）の行がある決勝・準決勝か */
function needsAdvanceGs_(rows, r) {
  const ri = ROUND_ORDER_GS.indexOf(roundOfGs_(r));
  if (ri <= 0) return false;
  const g = toHalfWidth_(r['区分'] || '').replace(/\s/g, '');
  return rows.some((x) => {
    const xi = ROUND_ORDER_GS.indexOf(roundOfGs_(x));
    return x.id !== r.id && xi >= 0 && xi < ri && sameRaceGs_(x['種目'], r['種目']) && toHalfWidth_(x['区分'] || '').replace(/\s/g, '') === g;
  });
}

function padTime_(t) {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '99:99';
}

function canonRaceGs_(r) {
  r = toHalfWidth_(r || '').toLowerCase().replace(/\s/g, '').replace(/[×x]/g, 'x').replace(/\(.*?\)/g, '');
  if (/リレー|\dx\d+m/.test(r)) return 'リレー' + ((r.match(/\dx\d+m/) || [''])[0]) + (/クロカン/.test(r) ? 'クロカン' : '');
  return r.replace('走り幅跳び', '走幅跳').replace('走り高跳び', '走高跳').replace(/幅跳び?$/, '幅跳').replace(/高跳び?$/, '高跳')
    .replace(/ジャベ(?:リック)?ボール(?:投げ?|スロー)|ボール(?:投げ?|スロー)|ジャベリックスロー|ジャベ$/, 'ボール投').replace(/ハードル/, 'h').replace(/^小学|^[1-6・.]+年|男子|女子|混合/g, '');
}

function sameRaceGs_(a, b) {
  a = canonRaceGs_(a);
  b = canonRaceGs_(b);
  if (!a || !b) return false;
  if (a === b) return true;
  // リレーとリレーでないもの・距離のちがうもの・ハードルとそうでないものは別（ポータルの sameCanon と同じ）
  const rel = (x) => x.indexOf('リレー') === 0, num = (x) => (x.match(/\d+/g) || []).join('x'), hur = (x) => /\dmh|^h|h$/.test(x);
  if (rel(a) !== rel(b) || hur(a) !== hur(b)) return false;
  if (num(a) && num(b) && num(a) !== num(b)) return false;
  return a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
}

/** エントリーの種目に「（男子）」のように部が付いていたら、時刻表のその区分の行だけ */
function qualOkGs_(q, group) {
  const m = String(q || '').match(/[（(]([^）)]*)[）)]\s*$/);
  const n = (v) => toHalfWidth_(v || '').replace(/\s/g, '');
  if (!m || n(m[1]) === n(group)) return true;
  // 「1・2・3・4年男女」と「1〜4年男女」は同じ部
  const parse = (v) => {
    v = n(v); let gs = [];
    const g = v.match(/([1-6](?:[・,、~〜\-][1-6])*)年/);
    if (g) { const d = g[1].match(/[1-6]/g).map(Number); if (/[~〜\-]/.test(g[1]) && d.length === 2) { for (let i = d[0]; i <= d[1]; i++) gs.push(i); } else gs = d; }
    return gs.sort().join() + '|' + (/男女|混合/.test(v) ? '男女' : /男/.test(v) ? '男子' : /女/.test(v) ? '女子' : '');
  };
  return parse(m[1]) !== '|' && parse(m[1]) === parse(group);
}

function groupMatchGs_(g, k) {
  g = toHalfWidth_(g || '').replace(/[〜～]/g, '~');
  if (/保護者|大人|一般|父|母|中学|高校|OB|OG|シニア|マスターズ/.test(g)) return false; // 保護者・一般などの部には子どもは出ない
  const sex = /男女|混合/.test(g) ? '' : /男/.test(g) ? '男' : /女/.test(g) ? '女' : '';
  if (sex && k.sex && sex !== k.sex) return false;
  let grades = [];
  if (/低学年/.test(g)) grades = [1, 2, 3];
  if (/中学年/.test(g)) grades = [3, 4];
  if (/高学年/.test(g)) grades = [4, 5, 6];
  const re = /([1-6](?:\s*[~\-－・.,、]\s*[1-6])*)\s*年/g;
  let m;
  while ((m = re.exec(g))) {
    const nums = m[1].match(/[1-6]/g).map(Number);
    if (/[~\-－]/.test(m[1]) && nums.length === 2) { for (let i = nums[0]; i <= nums[1]; i++) grades.push(i); }
    else grades = grades.concat(nums);
  }
  return !grades.length || !k.grade || grades.indexOf(k.grade) >= 0;
}

// ---- リッチメニュー（Botとの1対1のトークの下に出るボタン） ----

/**
 * Botとのトーク画面の下に、ボタンのメニューを出す。エディタから1回だけ実行する。
 * 画像は GitHub Pages の richmenu.png（tools/build-richmenu.js で作る）。
 */
function setupRichMenu() {
  requireOwner_();
  const W = 2500, H = 843, cw = W / 3, ch = H / 2;
  const cells = [['新着', '新着'], ['今日', '今日'], ['休み', '休み'], ['カレンダー', 'カレンダー'], ['メニュー', 'メニュー'], ['uri', portalUrl_()]];
  const menu = {
    size: { width: W, height: H }, selected: true, name: CONFIG.CLUB_NAME + ' メニュー', chatBarText: 'メニュー',
    areas: cells.map((c, i) => ({
      bounds: { x: Math.round((i % 3) * cw), y: Math.round(Math.floor(i / 3) * ch), width: Math.round(cw), height: Math.round(ch) },
      action: c[0] === 'uri' ? { type: 'uri', label: 'ポータル', uri: c[1] } : { type: 'message', label: c[0], text: c[1] },
    })),
  };
  const id = JSON.parse(lineFetch_(LINE_API + '/richmenu', 'post', menu).getContentText()).richMenuId;
  const image = UrlFetchApp.fetch(String(CONFIG.PORTAL_URL || '').replace(/\/?$/, '/') + 'richmenu.png').getBlob();
  UrlFetchApp.fetch(LINE_DATA_API + '/richmenu/' + id + '/content', {
    method: 'post', contentType: 'image/png', payload: image.getBytes(),
    headers: { Authorization: 'Bearer ' + requireProp_('LINE_CHANNEL_ACCESS_TOKEN') },
  });
  lineFetch_(LINE_API + '/user/all/richmenu/' + id, 'post');
  console.log('リッチメニューを設定しました: ' + id);
}

// ===== BotUi.gs =====
/**
 * Botのボタン操作（カレンダー・予定のカード・押すだけで休み／エントリー／アンケート）。
 * 押したボタンは postback で届く（data は「a=ev&k=…」の形。LINEの上限300文字）。
 * 1対1のトークでは、考えている間「…」を出して待たせない。
 */

const C_RACE = '#c4512f', C_PRAC = '#2f6fae', C_OK = '#237a55', C_SUB = '#5f7079', C_LINE = '#d6dfe3';

/** 1対1のトークで「…」（読み込み中）を出す。失敗しても気にしない */
function startLoading_(ev) {
  if (!ev.source || ev.source.type !== 'user') return;
  try { lineFetch_(LINE_API + '/chat/loading/start', 'post', { chatId: ev.source.userId, loadingSeconds: 10 }); } catch (err) { console.warn(err); }
}

function pbData_(o) { return Object.keys(o).map((k) => k + '=' + encodeURIComponent(o[k])).join('&').slice(0, 300); }
function pbParse_(s) {
  const o = {};
  String(s || '').split('&').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
  return o;
}
function pbAction_(label, data, display) { return { type: 'postback', label: String(label).slice(0, 20), data: pbData_(data), displayText: display ? String(display).slice(0, 300) : undefined }; }
function uriAction_(label, uri) { return { type: 'uri', label: String(label).slice(0, 20), uri: uri }; }
function evUrl_(key, tab) { const u = portalUrl_(); return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'ev=' + encodeURIComponent(key) + (tab ? '&et=' + encodeURIComponent(tab) : ''); }
function flex_(alt, contents) { return { type: 'flex', altText: String(alt).slice(0, 400), contents: contents }; }
function txt_(t, o) { return Object.assign({ type: 'text', text: String(t === '' || t == null ? ' ' : t), wrap: true, size: 'sm' }, o || {}); }
function btn_(action, style, color) { return { type: 'button', action: action, style: style || 'secondary', height: 'sm', color: color }; }
function quickPb_(items) {
  return { items: items.slice(0, 13).map((x) => ({ type: 'action', action: x.type ? x : x.length === 2 && typeof x[1] === 'string' ? { type: 'message', label: x[0].slice(0, 20), text: x[1] } : pbAction_(x[0], x[1], x[2]) })) };
}

/** ボタン操作で使う「だれが」（ポータルの操作と同じ形）。グループのメンバーか確かめる */
function botCtx_(ev) {
  const family = findFamily_(ev.source.userId);
  if (!family) throw new Error('先にお子さんを登録してください（「登録 山田たろう 3年」）。');
  ensureMember_(family);
  return { family: family, userId: family.userId, famId: famIdOf_(family), name: family['表示名'] || getDisplayName_(ev.source) || '保護者', admin: isAdmin_(family), coach: isCoach_(family), owner: isOwner_(family) };
}

// ---- 予定のカード ----

/** 1件の予定のカード。わが家の休み・エントリー・当番も出して、その場で押せるようにする */
function eventBubble_(e, u, d, ctxData) {
  const dt = e.date.split('-').map(Number);
  const color = e.race ? C_RACE : C_PRAC;
  const det = e.detail || {};
  const body = [txt_(e.title, { weight: 'bold', size: 'md' }), txt_(e.row['開始'] === '終日' ? '終日' : formatWhen_(e.row).replace(/^\S+\s?/, '') || '時間は未定', { color: C_SUB })];
  if (e.place) body.push(txt_('📍 ' + e.place, { color: C_SUB }));
  const nl = noticeLine_((ctxData.notices || {})[e.key]);
  if (nl) body.push(txt_(nl, { size: 'xs', color: C_RACE }));
  if (e.race && (det.meetTime || det.meetPlace)) body.push(txt_('集合 ' + [det.meetTime, det.meetPlace].filter(Boolean).join(' ')));
  if (e.race && det.items && det.items.length) body.push(txt_('🎒 ' + det.items.join('・'), { color: C_SUB, size: 'xs' }));
  const duty = ctxData.duties.filter((x) => x.eventKey === e.key);
  if (duty.length) body.push(txt_('🧹 当番：' + duty.map((x) => ctxData.labels[x['家族ID']] || '').filter(Boolean).join('、') + (duty.some((x) => x['家族ID'] === u.famId) ? '（わが家）' : ''), { size: 'xs', color: duty.some((x) => x['家族ID'] === u.famId) ? C_RACE : C_SUB }));
  const buttons = [];
  if (e.race) {
    if (det.deadline) body.push(txt_('エントリー締切 ' + formatDate_(det.deadline) + (det.deadline < d.today ? '（締切済み）' : ''), { size: 'xs', color: det.deadline < d.today ? C_SUB : C_RACE }));
    u.kids.forEach((k) => {
      if (!inTarget_(det.target, k.grade)) return body.push(txt_(k.name + '：対象外', { size: 'xs', color: C_SUB }));
      const x = ctxData.entries.find((y) => y.eventKey === e.key && y['子ども'] === k.name);
      body.push(txt_(k.name + '：' + (x ? x['回答'] + (x['種目'] ? '（' + x['種目'].replace(/,/g, '・') + '）' : '') : '未回答'), { size: 'xs', weight: 'bold', color: x ? (x['回答'] === '参加' ? C_OK : C_SUB) : C_RACE }));
      if (!(det.deadline && det.deadline < d.today) && e.detail) {
        if (!x || x['回答'] !== '参加') buttons.push(btn_(pbAction_((u.kids.length > 1 ? short_(k.name) + ' ' : '') + '参加する', { a: 'ent', k: e.key, c: k.name, j: '参加' }, k.name + '：' + e.title + 'に参加'), 'primary', C_OK));
        if (!x || x['回答'] !== '不参加') buttons.push(btn_(pbAction_((u.kids.length > 1 ? short_(k.name) + ' ' : '') + '不参加', { a: 'ent', k: e.key, c: k.name, j: '不参加' }, k.name + '：' + e.title + 'は不参加')));
      }
    });
  } else {
    u.kids.forEach((k) => {
      const a = ctxData.absences.find((y) => y['日付'] === e.date && y['子ども'] === k.name);
      body.push(txt_(k.name + '：' + (a ? 'お休み（' + a['理由'] + '）' : '出席予定'), { size: 'xs', weight: 'bold', color: a ? C_RACE : C_OK }));
      if (a && a['連絡者userId'] === u.userId) buttons.push(btn_(pbAction_((u.kids.length > 1 ? short_(k.name) + ' ' : '') + '休みを取り消す', { a: 'absc', id: a.id }, formatDate_(e.date) + ' ' + k.name + 'の休みを取り消す')));
      else if (!a) buttons.push(btn_(pbAction_((u.kids.length > 1 ? short_(k.name) + ' ' : '') + '休みを連絡', { a: 'abs', d: e.date, c: k.name }, formatDate_(e.date) + ' ' + k.name + 'は休み')));
    });
    if (e.row['ダウン']) body.push(txt_('🏃 ダウンに入りました（' + String(e.row['ダウン']).replace(/^0/, '') + '）', { size: 'xs', color: C_RACE }));
  }
  // くわしい入力はポータルで（役員・その日の当番に、足りないものを入れるボタン）
  const canEdit = u.admin || duty.some((x) => x['家族ID'] === u.famId);
  if (e.race && canEdit && !e.detail) buttons.push(btn_(uriAction_('📝 案内を入れる', evUrl_(e.key)), 'link'));
  else if (e.race && canEdit && !(ctxData.ttKeys || {})[e.key]) buttons.push(btn_(uriAction_('📝 タイムテーブルを入れる', evUrl_(e.key, 'タイムテーブル')), 'link'));
  else if (!e.race && canEdit) buttons.push(btn_(uriAction_('⏱ タイムを入れる', evUrl_(e.key)), 'link'));
  buttons.push(btn_(uriAction_('ポータルで開く', evUrl_(e.key)), 'link'));
  return {
    type: 'bubble', size: 'kilo',
    header: { type: 'box', layout: 'horizontal', backgroundColor: color, paddingAll: '10px', contents: [
      txt_(dt[1] + '/' + dt[2] + '（' + WEEKDAYS[new Date(Date.UTC(dt[0], dt[1] - 1, dt[2])).getUTCDay()] + '）', { color: '#ffffff', weight: 'bold', size: 'lg', flex: 0 }),
      txt_((e.race ? '大会' : '練習') + '・' + dayWord_(e.date, d.today), { color: '#ffffff', size: 'xs', align: 'end', gravity: 'center' }),
    ] },
    body: { type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '8px', contents: buttons.slice(0, 6) },
  };
}

function short_(name) { const t = String(name).trim().split(/[\s　]+/); return (t[1] || t[0]).slice(0, 4); }

function botCtxData_() {
  return {
    duties: readRows_(SHEETS.DUTIES).filter((x) => x['日付'] >= addDays_(today_(), -1) && !isRaceStaffRow_(x)),
    labels: famLabelMap_(),
    entries: readRows_(SHEETS.ENTRIES),
    absences: readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['日付'] >= today_()),
    notices: pendingNotices_(),
    ttKeys: readRows_(SHEETS.TIMETABLE).reduce((m, r) => { if (r.id) m[r.eventKey] = true; return m; }, {}),
  };
}

/** 予定のカードを横に並べる（最大10件） */
function eventsCarousel_(events, u, d, alt) {
  const cd = botCtxData_();
  return flex_(alt || '予定', { type: 'carousel', contents: events.slice(0, 10).map((e) => eventBubble_(e, u, d, cd)) });
}

// ---- カレンダー ----

/** 月のカレンダー。予定のある日を押すと、その日の予定のカードが出る */
function calendarBubble_(ym, d) {
  const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
  const first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const prefix = ym + '-';
  const byDay = {};
  readRows_(SHEETS.EVENTS).filter((e) => e['状態'] !== '中止' && String(e['日付']).indexOf(prefix) === 0).forEach((e) => {
    const dd = Number(e['日付'].slice(8, 10));
    const race = d.races[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習';
    byDay[dd] = byDay[dd] === 'race' || race ? 'race' : 'prac';
  });
  const rows = [{ type: 'box', layout: 'horizontal', contents: WEEKDAYS.map((w, i) => txt_(w, { size: 'xs', align: 'center', color: i === 0 ? C_RACE : i === 6 ? C_PRAC : C_SUB, wrap: false })) }];
  let cells = [];
  for (let i = 0; i < first.getUTCDay(); i++) cells.push({ type: 'box', layout: 'vertical', flex: 1, contents: [] });
  for (let dd = 1; dd <= days; dd++) {
    const date = prefix + ('0' + dd).slice(-2), kind = byDay[dd], today = date === d.today;
    const cell = { type: 'box', layout: 'vertical', flex: 1, paddingAll: '4px', cornerRadius: '6px', contents: [txt_(String(dd), { size: 'sm', align: 'center', wrap: false, weight: kind || today ? 'bold' : 'regular', color: kind ? '#ffffff' : today ? C_OK : '#182328' })] };
    if (kind) { cell.backgroundColor = kind === 'race' ? C_RACE : C_PRAC; cell.action = pbAction_(m + '/' + dd, { a: 'day', d: date }, m + '/' + dd + 'の予定'); }
    else if (today) { cell.borderWidth = '1px'; cell.borderColor = C_OK; }
    cells.push(cell);
    if (cells.length === 7) { rows.push({ type: 'box', layout: 'horizontal', spacing: '2px', contents: cells }); cells = []; }
  }
  if (cells.length) { while (cells.length < 7) cells.push({ type: 'box', layout: 'vertical', flex: 1, contents: [] }); rows.push({ type: 'box', layout: 'horizontal', spacing: '2px', contents: cells }); }
  const prev = fmtYm_(y, m - 1), next = fmtYm_(y, m + 1);
  return {
    type: 'bubble',
    header: { type: 'box', layout: 'horizontal', paddingAll: '10px', contents: [
      { type: 'text', text: '◀', size: 'lg', color: C_SUB, flex: 0, action: pbAction_('前の月', { a: 'cal', m: prev }) },
      txt_(y + '年' + m + '月', { weight: 'bold', size: 'lg', align: 'center' }),
      { type: 'text', text: '▶', size: 'lg', color: C_SUB, flex: 0, action: pbAction_('次の月', { a: 'cal', m: next }) },
    ] },
    body: { type: 'box', layout: 'vertical', spacing: '4px', paddingAll: '10px', contents: rows.concat([{ type: 'box', layout: 'horizontal', margin: 'md', spacing: 'sm', contents: [
      txt_('■ 練習', { size: 'xxs', color: C_PRAC, flex: 0, wrap: false }), txt_('■ 大会', { size: 'xxs', color: C_RACE, flex: 0, wrap: false }), txt_('色の日を押すと、その日の予定', { size: 'xxs', color: C_SUB }),
    ] }]) },
    footer: { type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '8px', contents: [
      btn_({ type: 'datetimepicker', label: '日付を選ぶ', data: pbData_({ a: 'day' }), mode: 'date', initial: d.today }),
      btn_(pbAction_('これからの予定', { a: 'list' }, '予定')),
    ] },
  };
}
function fmtYm_(y, m) { const t = new Date(Date.UTC(y, m - 1, 1)); return t.getUTCFullYear() + '-' + ('0' + (t.getUTCMonth() + 1)).slice(-2); }

function handleCalendar_(ev, ym) {
  const d = botData_();
  const m = /^\d{4}-\d{2}$/.test(ym || '') ? ym : d.today.slice(0, 7);
  respond_(ev, [flex_(Number(m.slice(5)) + '月のカレンダー', calendarBubble_(m, d))]);
}

/** その日の予定（なければカレンダーに戻るボタン） */
function handleDay_(ev, date) {
  const u = botUser_(ev);
  const d = botData_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return handleCalendar_(ev);
  const list = readRows_(SHEETS.EVENTS).filter((e) => e['状態'] !== '中止' && e['日付'] === date).sort(compareEvents_)
    .map((e) => ({ row: e, key: e.eventKey, date: e['日付'], title: e['タイトル'], place: e['場所'], race: !!d.races[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習', detail: d.races[e.eventKey] ? raceToObj_(d.races[e.eventKey]) : null }));
  if (!list.length) return respond_(ev, [Object.assign(text_(formatDate_(date) + 'は予定がありません。'), { quickReply: quickPb_([['カレンダー', { a: 'cal', m: date.slice(0, 7) }], ['予定', '予定'], ['新着', '新着']]) })]);
  respond_(ev, [eventsCarousel_(list, u, d, formatDate_(date) + 'の予定')]);
}

// ---- 押すだけの操作 ----

function handlePostback_(ev) {
  const p = pbParse_(ev.postback && ev.postback.data);
  const params = (ev.postback && ev.postback.params) || {};
  ev.privateAnswer = CONFIG.GROUP_PRIVATE_REPLY && ev.source.type === 'group';
  try {
    switch (p.a) {
      case 'cal': return handleCalendar_(ev, p.m);
      case 'day': return handleDay_(ev, params.date || p.d);
      case 'list': return handleSchedule_(ev);
      case 'ev': return handleOneEvent_(ev, p.k);
      case 'abs': return askAbsenceReason_(ev, p.d || params.date, p.c);
      case 'absr': return doAbsence_(ev, p.d, p.c, p.r);
      case 'absc': return doCancelAbsence_(ev, p.id);
      case 'ent': return doEntry_(ev, p.k, p.c, p.j);
      case 'race': return doRaceToggle_(ev, p.k, p.c, p.r);
      case 'poll': return doPoll_(ev, p.id, p.o);
      case 'tr': return handleTraining_(ev, p.t || '');
      case 'trc': { const u = botUser_(ev); return p.c ? askTrainKind_(ev, u, p.c) : askTrainKid_(ev, u); }
      case 'trk': return askTrainAmount_(ev, p.c, p.k);
      case 'trs': {
        const v = toHalfWidth_(p.v || ''), m = v.match(/^(\d+(?:\.\d+)?)(km|分|回|本)$/);
        if (!m) throw new Error('量が読めませんでした。');
        return saveTrainingBot_(ev, p.c, { kind: p.k, km: m[2] === 'km' ? m[1] : '', min: m[2] === '分' ? m[1] : '', count: m[2] === '回' || m[2] === '本' ? m[1] : '' });
      }
      case 'trmv': return moveTrainingBot_(ev, p.id);
      case 'trdel': return deleteTrainingBot_(ev, p.id);
      case 'trlog': return showTrainingLog_(ev, botUser_(ev));
      case 'menu': return respond_(ev, [p.g ? subMenuBubble_(p.g) : helpBubble_(botUser_(ev).admin)]);
    }
  } catch (err) {
    respond_(ev, botMessages_(['⚠ ' + String((err && err.message) || err)]));
  }
}

function handleOneEvent_(ev, key) {
  const u = botUser_(ev);
  const d = botData_();
  const e = d.events.find((x) => x.key === key);
  if (!e) return respond_(ev, botMessages_(['この予定は見つかりません（終わったか、中止になりました）。']));
  respond_(ev, [eventsCarousel_([e], u, d, e.title)]);
}

/** 休みの理由をボタンで選んでもらう */
function askAbsenceReason_(ev, date, child) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  if (!child) child = u.kids[0].name;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return respond_(ev, botMessages_(['日にちが分かりませんでした。']));
  const items = CHOICES.ABSENCE_REASONS.map((r) => [r, { a: 'absr', d: date, c: child, r: r }, r]);
  respond_(ev, [Object.assign(text_(formatDate_(date) + ' ' + child + 'のお休み。理由を選んでください（理由は役員と本人だけに見えます）。'), { quickReply: quickPb_(items.concat([['やめる', '新着']])) })]);
}

function doAbsence_(ev, date, child, reason) {
  const ctx = botCtx_(ev);
  const msg = reportAbsenceAction_(ctx, { child: child, date: date, reason: reason });
  const d = botData_();
  const onDay = d.events.find((e) => e.date === date);
  const mine = readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['連絡者userId'] === ctx.userId && a['日付'] === date && a['子ども'] === child).pop();
  respond_(ev, [Object.assign(text_('✅ ' + msg + '（' + reason + '）' + (onDay ? '\n' + whenText_(onDay) : '\n※この日は予定が入っていません')),
    { quickReply: quickPb_((mine ? [['取り消す', { a: 'absc', id: mine.id }, '休みを取り消す']] : []).concat([['ひとこと添える', '休み ' + child + ' ' + date + ' ' + reason + ' ']], [['新着', '新着'], ['カレンダー', 'カレンダー']])) })]);
}

function doCancelAbsence_(ev, id) {
  const ctx = botCtx_(ev);
  const a = readRows_(SHEETS.ABSENCES).find((x) => x.id === id);
  cancelAbsenceAction_(ctx, { id: id });
  respond_(ev, botMessages_(['🗑 ' + (a ? formatDate_(a['日付']) + ' ' + a['子ども'] + 'の' : '') + '休みの連絡を取り消しました。']));
}

function doEntry_(ev, key, child, join) {
  const ctx = botCtx_(ev);
  const race = readRows_(SHEETS.RACES).find((r) => r.eventKey === key);
  const det = race ? raceToObj_(race) : { races: [] };
  const old = readRows_(SHEETS.ENTRIES).find((x) => x.eventKey === key && x['子ども'] === child);
  const keep = old && old['回答'] === '参加' ? splitNames_(old['種目']) : [];
  saveEntryAction_(ctx, { key: key, child: child, join: join, races: join === '参加' ? (keep.length ? keep : det.races.length === 1 ? det.races.slice() : []) : [] });
  const ev2 = findEvent_(key);
  const title = ev2 ? ev2['タイトル'] : '大会';
  if (join === '参加' && det.races.length > 1 && isManager_(ctx, key)) return askRaces_(ev, key, child, '✅ ' + child + '：' + title + 'に参加で回答しました。');
  const now = readRows_(SHEETS.ENTRIES).find((x) => x.eventKey === key && x['子ども'] === child);
  const rs = now ? splitNames_(now['種目']) : [];
  const raceLine = join === '参加' && det.races.length > 1 ? '\n出る種目：' + (rs.length ? rs.join('・') : 'まだ（役員が登録します）') : '';
  respond_(ev, botMessages_(['✅ ' + child + '：' + title + 'に' + join + 'で回答しました。' + raceLine + (join === '参加' && det.fee ? '\n参加費 ' + det.fee + '円は役員へ。' : '')], ['新着', 'エントリー', 'カレンダー']));
}

/** 出る種目をボタンで選ぶ（押すたびに付け外し） */
function askRaces_(ev, key, child, head) {
  const race = readRows_(SHEETS.RACES).find((r) => r.eventKey === key);
  const det = race ? raceToObj_(race) : { races: [] };
  const x = readRows_(SHEETS.ENTRIES).find((y) => y.eventKey === key && y['子ども'] === child);
  const chosen = x ? splitNames_(x['種目']) : [];
  const items = det.races.slice(0, 11).map((r) => [(chosen.indexOf(r) >= 0 ? '✓' : '＋') + r, { a: 'race', k: key, c: child, r: r }, (chosen.indexOf(r) >= 0 ? '外す：' : '出る：') + r]);
  respond_(ev, [Object.assign(text_((head ? head + '\n' : '') + '出る種目を押してください（もう一度押すと外れます）。\nいま：' + (chosen.length ? chosen.join('・') : 'まだ選んでいません')), { quickReply: quickPb_(items.concat([['決定', '新着']])) })]);
}

function doRaceToggle_(ev, key, child, r) {
  const ctx = botCtx_(ev);
  if (!isManager_(ctx, key)) return respond_(ev, botMessages_(['出る種目は役員が登録します。変えたいときは役員に連絡してください。']));
  const x = readRows_(SHEETS.ENTRIES).find((y) => y.eventKey === key && y['子ども'] === child);
  const chosen = x && x['回答'] === '参加' ? splitNames_(x['種目']) : [];
  const next = chosen.indexOf(r) >= 0 ? chosen.filter((q) => q !== r) : chosen.concat([r]);
  saveEntryAction_(ctx, { key: key, child: child, join: '参加', races: next });
  askRaces_(ev, key, child, '');
}

// ---- アンケート・集金・お知らせ・自主トレ ----

function handlePolls_(ev) {
  const u = botUser_(ev);
  const today = today_();
  const polls = readRows_(SHEETS.POLLS).filter((p) => p.id && p['終了'] !== '○' && !(p['締切'] && today > p['締切']));
  if (!polls.length) return respond_(ev, botMessages_(['いま答えられるアンケートはありません。']));
  const answers = readRows_(SHEETS.ANSWERS);
  const bubbles = polls.slice(-10).map((p) => {
    const opts = JSON.parse(p['選択肢'] || '[]');
    const mine = answers.find((a) => a['アンケートid'] === p.id && a['家族ID'] === u.famId);
    const chosen = mine ? JSON.parse(mine['回答'] || '[]') : [];
    return {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px', contents: [
        txt_('🗳 ' + p['タイトル'], { weight: 'bold', size: 'md' }),
        p['説明'] ? txt_(String(p['説明']).slice(0, 200), { color: C_SUB, size: 'xs' }) : txt_(p['複数'] === '○' ? '（いくつでも選べます）' : '（1つ選んでください）', { color: C_SUB, size: 'xs' }),
        p['締切'] ? txt_('締切 ' + formatDate_(p['締切']), { size: 'xs', color: C_RACE }) : txt_(' ', { size: 'xxs' }),
        txt_(chosen.length ? 'わが家の回答：' + chosen.join('・') : 'まだ答えていません', { size: 'xs', weight: 'bold', color: chosen.length ? C_OK : C_RACE }),
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '8px', contents: opts.slice(0, 8).map((o) => btn_(pbAction_((chosen.indexOf(o) >= 0 ? '✓ ' : '') + o, { a: 'poll', id: p.id, o: o }, p['タイトル'].slice(0, 30) + '：' + o), chosen.indexOf(o) >= 0 ? 'primary' : 'secondary', chosen.indexOf(o) >= 0 ? C_OK : undefined)) },
    };
  });
  respond_(ev, [flex_('アンケート', { type: 'carousel', contents: bubbles })]);
}

function doPoll_(ev, id, o) {
  const ctx = botCtx_(ev);
  const poll = readRows_(SHEETS.POLLS).find((x) => x.id === id);
  if (!poll) throw new Error('アンケートが見つかりません。');
  const mine = readRows_(SHEETS.ANSWERS).find((a) => a['アンケートid'] === id && a['家族ID'] === ctx.famId);
  const chosen = mine ? JSON.parse(mine['回答'] || '[]') : [];
  const next = poll['複数'] === '○' ? (chosen.indexOf(o) >= 0 ? chosen.filter((x) => x !== o) : chosen.concat([o])) : [o];
  const msg = answerPollAction_(ctx, { id: id, answers: next, comment: mine ? mine['コメント'] : '' });
  respond_(ev, botMessages_(['✅ ' + poll['タイトル'] + '：' + msg], ['アンケート', '新着']));
}

function handleFees_(ev) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  const names = u.kids.map((k) => k.name);
  const paid = readRows_(SHEETS.FEE_PAID);
  const lines = ['💴 わが家の集金'];
  readRows_(SHEETS.FEES).filter((f) => f.id && f['終了'] !== '○').forEach((f) => {
    const kids = activeChildren_().filter((k) => names.indexOf(k.name) >= 0 && (!f['対象'] || f['対象'] === '全員' || inTarget_(f['対象'], k.grade)));
    const due = kids.filter((k) => !paid.some((x) => x['集金id'] === f.id && x['子ども'] === k.name && x['状態'] === '済'));
    if (due.length) lines.push('・' + f['名前'] + ' ' + Number(f['金額']) * due.length + '円' + (due.length > 1 ? '（' + due.length + '人分）' : '') + (f['期限'] ? '　期限 ' + formatDate_(f['期限']) : ''));
  });
  const d = botData_();
  const entries = readRows_(SHEETS.ENTRIES);
  d.events.filter((e) => e.race && e.detail && Number(e.detail.fee)).forEach((e) => {
    const due = entries.filter((x) => x.eventKey === e.key && names.indexOf(x['子ども']) >= 0 && x['回答'] === '参加' && x['集金'] !== '済');
    if (due.length) lines.push('・' + e.title + ' 参加費 ' + Number(e.detail.fee) * due.length + '円（' + due.map((x) => x['子ども']).join('・') + '）');
  });
  if (lines.length === 1) lines.push('払っていないものはありません。');
  else lines.push('', '役員（集金係）に渡してください。');
  respond_(ev, botMessages_([lines.join('\n')]));
}

function handleNotices_(ev) {
  const list = readRows_(SHEETS.NOTICES).filter((n) => n.id).sort((a, b) => (a['日時'] < b['日時'] ? 1 : -1)).slice(0, 5);
  if (!list.length) return respond_(ev, botMessages_(['お知らせはありません。']));
  respond_(ev, botMessages_(['📢 お知らせ（新しい順）\n\n' + list.map((n) => (n['重要'] === '○' ? '❗' : '・') + formatDate_(String(n['日付'] || n['日時']).slice(0, 10)) + ' ' + n['タイトル'] + (n['本文'] ? '\n　' + String(n['本文']).replace(/\s+/g, ' ').slice(0, 80) : '')).join('\n\n') + '\n\nくわしくはポータルで\n' + portalUrl_()]));
}

const BOT_TRAIN_KINDS = ['ランニング', 'ダッシュ', '坂道・階段', '縄跳び', '筋トレ', 'ストレッチ', '体幹'];

/** ボタンで選ぶ自主トレの量（種類ごと） */
const BOT_TRAIN_AMOUNTS = {
  'ランニング': ['1km', '2km', '3km', '5km', '15分', '30分'], 'ダッシュ': ['5本', '10本', '15本', '20本'], '坂道・階段': ['5本', '10本', '15本', '20本'],
  '縄跳び': ['100回', '200回', '300回', '500回', '1000回'], '筋トレ': ['10分', '15分', '20分', '30分'], 'ストレッチ': ['5分', '10分', '15分'], '体幹': ['3分', '5分', '10分'],
};
function botKid_(u, name) { return u.kids.find((k) => k.name === name) || (u.kids.length === 1 ? u.kids[0] : null); }

/** 「自主トレ ランニング 3km 20分」「自主トレ たろう 縄跳び 300回」「自主トレ 記録」。何も書かなければボタンで選ぶ */
function handleTraining_(ev, args) {
  const u = botUser_(ev);
  if (!u.kids.length) return needRegister_(ev);
  if (/^(記録|きろく|一覧|見る)$/.test(String(args || '').trim())) return showTrainingLog_(ev, u);
  const tokens = toHalfWidth_(args || '').trim().split(/\s+/).filter(Boolean);
  let child = u.kids.length === 1 ? u.kids[0].name : '', kind = '', km = '', min = '', count = '';
  const memo = [];
  tokens.forEach((t) => {
    const k = u.kids.find((c) => c.name === t || c.name.replace(/[\s　]/g, '').indexOf(t) >= 0);
    if (k) { child = k.name; return; }
    let m;
    if ((m = t.match(/^(\d+(?:\.\d+)?)(km|キロ)$/i))) { km = m[1]; return; }
    if ((m = t.match(/^(\d+)(分|min)$/))) { min = m[1]; return; }
    if ((m = t.match(/^(\d+)(回|本|周)$/))) { count = m[1]; return; }
    if (!kind && BOT_TRAIN_KINDS.indexOf(t) >= 0) { kind = t; return; }
    if (!kind && /^ラン|^走/.test(t)) { kind = 'ランニング'; return; }
    memo.push(t);
  });
  if (!tokens.length) return askTrainKid_(ev, u);
  if (!kind || (!km && !min && !count)) return askTrainKind_(ev, u, child);
  if (!child) return askTrainKid_(ev, u);
  return saveTrainingBot_(ev, child, { kind: kind, km: km, min: min, count: count, memo: memo.join(' ') });
}

function askTrainKid_(ev, u) {
  if (u.kids.length === 1) return askTrainKind_(ev, u, u.kids[0].name);
  respond_(ev, [Object.assign(text_('🏃 だれの自主トレですか？'), { quickReply: quickPb_(u.kids.map((k) => [short_(k.name), { a: 'trc', c: k.name }, k.name])) })]);
}
function askTrainKind_(ev, u, child) {
  respond_(ev, [Object.assign(text_('🏃 ' + child + 'の今日の自主トレ。何をしましたか？\\n（文字でも「自主トレ 縄跳び 350回」のように送れます）'),
    { quickReply: quickPb_(BOT_TRAIN_KINDS.map((k) => [k, { a: 'trk', c: child, k: k }, k]).concat([['記録を見る', { a: 'trlog' }, '自主トレの記録']])) })]);
}
function askTrainAmount_(ev, child, kind) {
  const list = BOT_TRAIN_AMOUNTS[kind] || ['10分', '20分', '30分'];
  respond_(ev, [Object.assign(text_(child + '：' + kind + '。どれくらい？\\n（ほかの数は「自主トレ ' + kind + ' 25分」のように送ってください）'),
    { quickReply: quickPb_(list.map((a) => [a, { a: 'trs', c: child, k: kind, v: a }, kind + ' ' + a])) })]);
}
/** 保存して、「昨日の分にする」「取り消す」「もう1つ」のボタン */
function saveTrainingBot_(ev, child, p, date) {
  const ctx = botCtx_(ev);
  saveTrainingAction_(ctx, Object.assign({ child: child, date: date || today_() }, p));
  const id = ctx.savedId, amt = [p.km && p.km + 'km', p.min && p.min + '分', p.count && p.count + (/ダッシュ|坂道/.test(p.kind) ? '本' : '回')].filter(Boolean).join(' ');
  const st = trainWeek_(child);
  respond_(ev, [Object.assign(text_('✅ ' + child + '：' + p.kind + ' ' + amt + ' を記録しました（' + formatDate_(date || today_()) + '）\\nこの7日：' + st), {
    quickReply: quickPb_([['昨日の分にする', { a: 'trmv', id: id }, '昨日の分にする'], ['取り消す', { a: 'trdel', id: id }, '取り消す'], ['もう1つ記録', { a: 'trc', c: child }, '自主トレ'], ['記録を見る', { a: 'trlog' }, '自主トレの記録'], ['メニュー', 'メニュー']]),
  })]);
}
function trainWeek_(child) {
  const from = addDays_(today_(), -6), rows = readRows_(SHEETS.TRAINING).filter((t) => t.id && t['子ども'] === child && t['日付'] >= from);
  const days = {}; rows.forEach((t) => (days[t['日付']] = true));
  return Object.keys(days).length + '日・' + rows.length + '件';
}
/** 最近1週間の記録（Botは見る・取り消すまで。直すのはポータルで） */
function showTrainingLog_(ev, u) {
  const names = u.kids.map((k) => k.name), from = addDays_(today_(), -6);
  const rows = readRows_(SHEETS.TRAINING).filter((t) => t.id && names.indexOf(t['子ども']) >= 0 && t['日付'] >= from).sort((a, b) => (a['日付'] < b['日付'] ? 1 : -1));
  const lines = ['🏃 この1週間の自主トレ'];
  if (!rows.length) lines.push('まだ記録はありません。');
  rows.slice(0, 15).forEach((t) => lines.push(formatDate_(t['日付']) + ' ' + (u.kids.length > 1 ? t['子ども'] + '：' : '') + t['種類'] + ' ' + [t['距離km'] && t['距離km'] + 'km', t['時間分'] && t['時間分'] + '分', t['回数'] && t['回数'] + '回'].filter(Boolean).join(' ')));
  const mine = rows.filter((t) => !/^sv/.test(t.id))[0];
  lines.push('', '前の日の記録を直すときは、ポータルの「目標・自主トレ」→「記録」→「最近の記録」の「直す」から。');
  const q = [['記録する', { a: 'trc', c: u.kids.length === 1 ? u.kids[0].name : '' }, '自主トレ']];
  if (mine) q.push(['最新を取り消す', { a: 'trdel', id: mine.id }, '最新の記録を取り消す']);
  q.push({ type: 'uri', label: 'ポータルで直す', uri: portalUrl_() + (portalUrl_().indexOf('?') >= 0 ? '&' : '?') + 'tab=train&trv=log' });
  respond_(ev, [Object.assign(text_(lines.join('\\n')), { quickReply: quickPb_(q) })]);
}
function moveTrainingBot_(ev, id) {
  const ctx = botCtx_(ev);
  const t = readRows_(SHEETS.TRAINING).find((x) => x.id === id);
  if (!t) throw new Error('記録が見つかりません。');
  const y = addDays_(today_(), -1);
  saveTrainingAction_(ctx, { id: id, child: t['子ども'], date: y, kind: t['種類'], km: t['距離km'], min: t['時間分'], count: t['回数'], feel: t['調子'], memo: t['メモ'] });
  respond_(ev, botMessages_(['📅 ' + t['子ども'] + '：' + t['種類'] + 'を ' + formatDate_(y) + ' の記録にしました。'], ['自主トレ', 'メニュー']));
}
function deleteTrainingBot_(ev, id) {
  const ctx = botCtx_(ev);
  const t = readRows_(SHEETS.TRAINING).find((x) => x.id === id);
  deleteTrainingAction_(ctx, { id: id });
  respond_(ev, botMessages_(['🗑 ' + (t ? formatDate_(t['日付']) + ' ' + t['子ども'] + '：' + t['種類'] + 'の' : '') + '記録を取り消しました。'], ['自主トレ', 'メニュー']));
}

/** メニューの分け方：まず目的（4つ）を選び、次にその中の操作を選ぶ */
const BOT_MENU = [
  { id: 'see', icon: '📅', t: '予定を見る', d: 'カレンダー・これからの予定・今日', items: [
    ['カレンダー', '月の表。日にちを押すとその日の予定'], ['予定', 'これからの予定（カードから休み・参加も）'], ['今日', '今日の予定。大会の日は時刻・招集'],
  ] },
  { id: 'send', icon: '🙋', t: '連絡・回答する', d: '休み・大会の参加・アンケート', items: [
    ['休み', '休みの連絡（日付と理由を押すだけ）'], ['エントリー', '大会に出るか（種目は役員が登録）'], ['アンケート', 'ボタンで回答'],
  ] },
  { id: 'home', icon: '🏠', t: 'わが家のこと', d: '当番・集金・記録・自主トレ・ふりかえり', items: [
    ['当番', 'わが家の当番と、これからの当番（役員は当番カレンダーも）'], ['集金', '払っていない集金・参加費'], ['記録', 'お子さんの記録'], ['自主トレ', '自主トレを記録する'], ['ふりかえり', '今週のやること・できた／できなかった'],
  ] },
  { id: 'club', icon: '📢', t: 'クラブの様子', d: '新着・お知らせ・出欠・写真', items: [
    ['新着', 'わが家に関係することをまとめて'], ['お知らせ', '最近のお知らせ'], ['出欠', '次の練習で休む人'], ['写真', 'アルバム（ポータル）'],
  ] },
];

/** 押せる1行（左にアイコン、名前と説明、右に ›）。文字が切れないよう横いっぱい */
function menuRow_(icon, title, desc, action) {
  return { type: 'box', layout: 'horizontal', spacing: 'md', paddingAll: '10px', backgroundColor: '#f3f6f7', cornerRadius: '10px', action: action, contents: [
    icon ? txt_(icon, { size: 'xl', flex: 0, gravity: 'center', wrap: false }) : null,
    { type: 'box', layout: 'vertical', flex: 1, contents: [txt_(title, { weight: 'bold', size: 'md' }), txt_(desc, { size: 'xs', color: C_SUB })] },
    txt_('›', { size: 'xl', color: C_SUB, flex: 0, gravity: 'center', wrap: false }),
  ].filter(Boolean) };
}

/** メニュー（1段目：目的を選ぶ） */
/** 役員ページ（係ごとの今やること・道具）。GitHub Pages のポータルなら staff/ を直接 */
function staffUrl_() {
  if (CONFIG.PORTAL_URL) return String(CONFIG.PORTAL_URL).replace(/\/?$/, '/') + 'staff/';
  const u = portalUrl_();
  return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'tab=admin';
}

function helpBubble_(admin) {
  return flex_('メニュー', {
    type: 'bubble',
    body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', contents: [
      txt_('🏃 ' + CONFIG.CLUB_NAME + ' メニュー', { weight: 'bold', size: 'lg' }),
      txt_('したいことを選んでください', { color: C_SUB, size: 'xs' }),
    ].concat(BOT_MENU.map((g) => menuRow_(g.icon, g.t, g.d, pbAction_(g.t, { a: 'menu', g: g.id }, g.t)))).concat([
      txt_('💻 タイムテーブル・記録・大会の案内・名簿など、くわしい入力はポータルで', { size: 'xs', color: C_SUB, margin: 'md' }),
      btn_(uriAction_('ポータルを開く', portalUrl_()), 'primary', C_RACE),
    ]).concat(admin ? [btn_(uriAction_('🛠 役員ページを開く', staffUrl_()), 'secondary')] : []) },
  });
}

/** メニュー（2段目：その中の操作） */
function subMenuBubble_(id) {
  const g = BOT_MENU.find((x) => x.id === id) || BOT_MENU[0];
  return flex_(g.t, {
    type: 'bubble',
    body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', contents: [
      txt_(g.icon + ' ' + g.t, { weight: 'bold', size: 'lg' }),
    ].concat(g.items.map((x) => menuRow_('', x[0], x[1], { type: 'message', label: x[0], text: x[0] }))).concat([
      { type: 'text', text: '‹ メニューにもどる', size: 'sm', color: C_PRAC, margin: 'md', action: pbAction_('メニュー', { a: 'menu' }, 'メニュー') },
    ]) },
  });
}

// ===== Calendar.gs =====
/**
 * カレンダーの予定に対応するキー。
 * 繰り返し予定は各回が同じ ID を持つので日付を足して区別する。
 */
function eventKey_(calEvent) {
  let base = calEvent.getId();
  if (calEvent.isRecurringEvent()) base += '|' + fmt_(calEvent.getStartTime(), 'yyyy-MM-dd');
  return md5Hex_(base).slice(0, 12);
}

function calendar_() {
  const calendar = CalendarApp.getCalendarById(requireProp_('CALENDAR_ID'));
  if (!calendar) throw new Error('カレンダーが見つかりません。CALENDAR_ID と共有設定を確認してください');
  return calendar;
}

/** 予定名から種別を判断する */
function guessType_(title) {
  return CONFIG.RACE_KEYWORDS.test(title) ? '大会' : '練習';
}

function calEventToRow_(ce) {
  const allDay = ce.isAllDayEvent();
  return {
    eventKey: eventKey_(ce),
    '日付': fmt_(allDay ? ce.getAllDayStartDate() : ce.getStartTime(), 'yyyy-MM-dd'),
    '開始': allDay ? '終日' : fmt_(ce.getStartTime(), 'HH:mm'),
    '終了': allDay ? '' : fmt_(ce.getEndTime(), 'HH:mm'),
    'タイトル': ce.getTitle(),
    '場所': ce.getLocation(),
    'カレンダーID': ce.getId(),
  };
}

const EVENT_FIELDS = ['日付', '開始', '終了', 'タイトル', '場所'];

function syncRange_() {
  const today = today_();
  const first = addDays_(today, -CONFIG.SYNC_DAYS_BEFORE);
  const last = addDays_(today, CONFIG.SYNC_DAYS_AHEAD);
  return { first: first, last: last, start: new Date(first + 'T00:00:00+09:00'), end: new Date(addDays_(last, 1) + 'T00:00:00+09:00') };
}

/** Google カレンダーの予定を「予定」シートに取り込む */
function syncCalendar_() {
  const range = syncRange_();
  return withLock_(() => {
    const rows = readRows_(SHEETS.EVENTS);
    const byKey = {};
    rows.forEach((r) => (byKey[r.eventKey] = r));
    const seen = {};

    calendar_().getEvents(range.start, range.end).forEach((ce) => {
      const data = calEventToRow_(ce);
      seen[data.eventKey] = true;
      const row = byKey[data.eventKey];
      if (!row) {
        appendRow_(SHEETS.EVENTS, Object.assign(data, { '種別': guessType_(data['タイトル']), '状態': '予定', '更新日時': now_() }));
        return;
      }
      const changed = EVENT_FIELDS.some((f) => row[f] !== data[f]);
      if (!changed && row['状態'] !== '中止') return;
      Object.assign(row, data, { '状態': '予定', '更新日時': now_() });
      if (!row['種別']) row['種別'] = guessType_(row['タイトル']);
      updateRow_(SHEETS.EVENTS, row);
    });

    // 期間内なのにカレンダーから消えた予定は中止扱い
    rows.forEach((r) => {
      if (seen[r.eventKey] || r['状態'] === '中止') return;
      if (r['日付'] < range.first || r['日付'] > range.last) return;
      r['状態'] = '中止';
      r['更新日時'] = now_();
      updateRow_(SHEETS.EVENTS, r);
    });
    setProp_('LAST_SYNC', String(Date.now()));
  });
}

/** 前回の同期から時間がたっていればカレンダーを読み直す */
function syncIfStale_() {
  const last = Number(prop_('LAST_SYNC') || 0);
  if (Date.now() - last < CONFIG.SYNC_INTERVAL_MINUTES * 60000) return;
  importScheduleSafely_();
  try {
    syncCalendar_();
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
  }
}

/** カレンダーの予定から「予定」シートの行を作る・直す。type を渡すと種別も決める */
function upsertEventRow_(ce, type) {
  const data = calEventToRow_(ce);
  const row = findEvent_(data.eventKey);
  if (row) {
    Object.assign(row, data, { '状態': '予定', '更新日時': now_() });
    if (type) row['種別'] = type;
    updateRow_(SHEETS.EVENTS, row);
    return row;
  }
  return appendRow_(SHEETS.EVENTS, Object.assign(data, { '種別': type || guessType_(data['タイトル']), '状態': '予定', '更新日時': now_() }));
}

function timeOn_(date, hhmm) {
  return new Date(date + 'T' + ('0' + hhmm).slice(-5) + ':00+09:00');
}

/**
 * 予定をカレンダーに作る。start が空なら終日の予定。
 * @return {CalendarEvent}
 */
function createCalEvent_(o) {
  const cal = calendar_();
  const opt = { location: o.place || '' };
  if (!o.start) return cal.createAllDayEvent(o.title, new Date(o.date + 'T00:00:00+09:00'), opt);
  return cal.createEvent(o.title, timeOn_(o.date, o.start), timeOn_(o.date, o.end || o.start), opt);
}

/** カレンダーの予定を o の内容に直す */
function updateCalEvent_(ce, o) {
  ce.setTitle(o.title);
  ce.setLocation(o.place || '');
  if (!o.start) ce.setAllDayDate(new Date(o.date + 'T00:00:00+09:00'));
  else ce.setTime(timeOn_(o.date, o.start), timeOn_(o.date, o.end || o.start));
}

/** 「予定」シートの行に対応するカレンダーの予定（繰り返し予定は直せないので null） */
function editableCalEvent_(row) {
  const ce = row && row['カレンダーID'] ? calendar_().getEventById(row['カレンダーID']) : null;
  if (!ce) return null;
  if (ce.isRecurringEvent()) throw new Error('この予定はGoogleカレンダーの「繰り返し予定」なので、カレンダーのほうで直してください。');
  return ce;
}

/**
 * ポータルで作った・直した大会をカレンダーにも反映し、「予定」シートの行を返す。
 * 大会はカレンダーでは終日の予定にする（集合時刻などはポータル側で持つ）。
 */
function upsertRaceEvent_(eventKey, title, date, place) {
  const cal = calendar_();
  const d = new Date(date + 'T00:00:00+09:00');
  let row = eventKey ? findEvent_(eventKey) : null;
  if (row) {
    const ce = cal.getEventById(row['カレンダーID']);
    if (ce && !ce.isRecurringEvent()) {
      ce.setTitle(title);
      ce.setLocation(place || '');
      ce.setAllDayDate(d);
    }
    Object.assign(row, { '日付': date, '開始': '終日', '終了': '', 'タイトル': title, '場所': place || '', '種別': '大会', '状態': '予定', '更新日時': now_() });
    updateRow_(SHEETS.EVENTS, row);
    return row;
  }
  const ce = cal.createAllDayEvent(title, d, { location: place || '' });
  const data = calEventToRow_(ce);
  return appendRow_(SHEETS.EVENTS, Object.assign(data, { '種別': '大会', '状態': '予定', '更新日時': now_() }));
}

/** 予定入力シートの反映（失敗してもポータルは開けるようにする） */
function importScheduleSafely_() {
  try {
    importScheduleSheet_();
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
  }
}

// ===== Commands.gs =====
/**
 * コマンドへの返事。1対1のトークでは、ふつうに返信する（無料）。
 * グループで送られた個人的なコマンドは、グループには出さず、送った人だけに1対1で届ける
 * （プッシュなので1通ぶん無料枠を使う。Botを友だち追加していない人には届かないので、そのときだけグループで案内する）。
 */
function respond_(ev, messages) {
  // 返事の下に、よく使うボタンを出す（押すとその言葉が送られる）
  const last = messages[messages.length - 1];
  if (last && !last.quickReply) last.quickReply = quickItems_(MAIN_QUICK);
  if (!ev.privateAnswer) return reply_(ev.replyToken, messages);
  try {
    push_(ev.source.userId, messages);
  } catch (err) {
    console.warn('個別の返事に失敗: ' + err);
    // 429 は、今月の無料の通数（プッシュ）を使い切ったとき。返信（リプライ）は無料なので、グループに案内だけ出す
    const overQuota = / 429 /.test(String(err));
    reply_(ev.replyToken, [text_(overQuota
      ? '今月のBotの無料の通数を使い切ったため、グループからは個別にお返事できません。Botとの1対1のトークで送ってください（1対1なら無料でお返事できます）。'
      : 'お返事は、送った人だけに届くようにしています。Bot「' + CONFIG.CLUB_NAME + '」を友だち追加して、1対1のトークで送ってください。')]);
  }
}

/** 使い方の文章（CONFIG を使うので、ファイルの読み込み順に左右されないよう関数にする） */
function helpText_() {
  return [
    '🏃 ' + CONFIG.CLUB_NAME + ' Botの使い方',
    '下のボタンか、メニューから選べます。',
    '',
    '新着 … 次の練習・わが家の当番・エントリーの締切・お知らせなど、まとめて',
    '今日 … 今日の予定（大会の日は、子どもの時刻・招集・ナンバー）',
    'カレンダー … 月のカレンダー（日にちを押すと、その日の予定）',
    '予定 … これからの予定（カードから休み・エントリーをそのまま押せます）',
    '休み … 休みの連絡（例：休み 明日／休み たろう 10/20 体調不良）。「休み取消」で取り消し',
    '当番 … わが家の当番と、これからの当番',
    '出欠 … 次の練習で休む人',
    'エントリー … 大会のエントリーの状況',
    'アンケート … 答えていないアンケートにボタンで回答',
    '集金 … わが家の払っていない集金・参加費',
    'お知らせ … 最近のお知らせ',
    '自主トレ … 自主トレを記録（例：自主トレ ランニング 3km 20分）',
    'ポータル … 予定・大会のエントリー・休みの連絡ができるページのリンク（グループのメンバーだけが見られます）',
    '登録 名前 学年 … お子さんを登録（例：登録 山田たろう 3年 山田はなこ 1年）。ポータルの「わが家」からもできます',
    '結果 種目 記録 … レース結果を記録（例：結果 100m 15.2秒）',
    '記録 … お子さんの記録一覧',
    '写真 … アルバム（ポータル）のリンク',
    '',
    '📷 グループに送った写真は自動で保存され、ポータルの「写真」で大会・練習ごとに見られます。',
    '🔒 Botの返事は、グループで送っても、送った人にだけ届きます（Botを友だち追加してください）。Botとの1対1のトークで送るのがおすすめです。',
  ].join('\n');
}

/**
 * 1語目をコマンドとして解釈する。普段の会話に反応しないよう、
 * 1語目がコマンド名と完全に一致したときだけ反応する。
 * @return {{name: string, args: string}|null}
 */
function parseCommand_(text) {
  const m = String(text).trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const word = toHalfWidth_(m[1]).toLowerCase();
  const aliases = {
    'ヘルプ': 'help', '使い方': 'help', 'help': 'help',
    '登録': 'register',
    'ポータル': 'portal', 'portal': 'portal',
    '役員': 'staff', '役員ページ': 'staff', '管理': 'staff', '役員サイト': 'staff',
    '新着': 'news', '確認': 'news', 'お知らせ': 'notices', 'メニュー': 'help', 'もっと': 'help',
    'カレンダー': 'calendar', '月': 'calendar', 'アンケート': 'polls', '集金': 'fees', '自主トレ': 'training', 'トレーニング': 'training', 'ふりかえり': 'review', '振り返り': 'review',
    '今日': 'today', 'きょう': 'today',
    '予定': 'schedule', '次': 'schedule', 'スケジュール': 'schedule',
    '休み': 'absence', '欠席': 'absence', 'やすみ': 'absence',
    '休み取消': 'absenceCancel', '取消': 'absenceCancel', '取り消し': 'absenceCancel',
    '当番': 'duty',
    '当番カレンダー': 'dutyCal', '輪番': 'dutyCal', '当番表': 'dutyCal',
    '出欠': 'attendance',
    'エントリー': 'entries',
    '結果': 'result',
    '記録': 'records',
    '写真': 'photos', 'アルバム': 'photos',
  };
  const name = aliases[word];
  if (!name) return null;
  return { name: name, args: (m[2] || '').trim() };
}

/** グループで送られても、みんなに見せる返事。いまはなし（Botの返事はすべて、送った人にだけ届ける） */
const PUBLIC_COMMANDS = [];

/** グループで「ダウン入ります」「ダウンに入りました」などと送られたか（返事はしない） */
const DOWN_PATTERN = /^(?:今から|いまから)?(?:クール)?ダウン(?:です|でーす|になります|します|しま|中|に入|入|はい|開始|始|スタート)/;

function handleText_(ev) {
  if (ev.source.type === 'group' && DOWN_PATTERN.test(String(ev.message.text).trim())) {
    // 保護者へのお知らせは、送った人のメッセージそのもの（通数はかからない）。Botは時刻を記録するだけ
    recordDown_(new Date(ev.timestamp), getDisplayName_(ev.source));
    return;
  }
  // 練習の変更の連絡（「次の木曜日は16時50分から競技場で練習します」など）は、記録だけして返事はしない
  // 大会の日の「場所を取りました」は、その大会の陣地（集合場所）として記録する（返事はしない）
  if (ev.source.type === 'group' && !parseCommand_(ev.message.text) && recordJinchi_(ev)) return;
  if (ev.source.type === 'group' && !parseCommand_(ev.message.text) && recordScheduleNotice_(ev)) return;
  const cmd = parseCommand_(ev.message.text);
  if (!cmd) return;
  ev.privateAnswer = CONFIG.GROUP_PRIVATE_REPLY && ev.source.type === 'group' && PUBLIC_COMMANDS.indexOf(cmd.name) < 0;
  switch (cmd.name) {
    case 'help':
      return respond_(ev, [helpBubble_(botUser_(ev).admin)]);
    case 'calendar':
      return handleCalendar_(ev, /^\d{1,2}$/.test(toHalfWidth_(cmd.args)) ? botMonthOf_(Number(toHalfWidth_(cmd.args))) : '');
    case 'notices':
      return handleNotices_(ev);
    case 'polls':
      return handlePolls_(ev);
    case 'fees':
      return handleFees_(ev);
    case 'training':
      return handleTraining_(ev, cmd.args);
    case 'review':
      return handleReview_(ev);
    case 'register':
      return handleRegister_(ev, cmd.args);
    case 'portal':
      return handlePortal_(ev);
    case 'staff':
      return handleStaff_(ev);
    case 'news':
      return handleNews_(ev);
    case 'today':
      return handleToday_(ev);
    case 'schedule':
      return handleSchedule_(ev);
    case 'absence':
      return handleAbsence_(ev, cmd.args);
    case 'absenceCancel':
      return handleAbsenceCancel_(ev);
    case 'duty':
      return handleDuty_(ev);
    case 'dutyCal':
      return handleDutyCal_(ev);
    case 'attendance':
      return handleAttendance_(ev);
    case 'entries':
      return handleEntries_(ev);
    case 'result':
      return handleResultCommand_(ev, cmd.args);
    case 'records':
      return handleRecordsCommand_(ev, cmd.args);
    case 'photos':
      return respond_(ev, [text_('📷 アルバム（LINEグループのメンバーだけが見られます）\n' + portalUrl_() + (portalUrl_().indexOf('?') >= 0 ? '&' : '?') + 'tab=album')]);
  }
}

function handleRegister_(ev, args) {
  const userId = ev.source.userId;
  const list = parseChildrenArgs_(args);
  if (!list.length) {
    const children = childrenOf_(userId);
    return respond_(ev, [
      text_(
        children.length
          ? '登録中のお子さん：' + children.map((c) => c.name + (c.grade ? '（' + c.grade + '年）' : '')).join('、') + '\n変更するときは「登録 名前 学年」を送り直すか、ポータルの「わが家」から直してください。'
          : '「登録 山田たろう 3年」のように、お子さんの名前と学年を送ってください。'
      ),
    ]);
  }
  ensureFamily_(userId, getDisplayName_(ev.source));
  saveChildren_(userId, list);
  const noGrade = list.some((c) => !c.grade);
  respond_(ev, [
    text_('登録しました：' + list.map((c) => c.name + (c.grade ? '（' + c.grade + '年）' : '')).join('、') + (noGrade ? '\n学年はポータルの「わが家」から入れられます。' : '') +
      '\nポータル：' + portalUrl_()),
  ]);
}

/**
 * ポータルのリンクはみんな同じ。開くと LINE ログインがあり、グループのメンバーだけが入れるので、グループに出してよい。
 */
function handlePortal_(ev) {
  const admin = botUser_(ev).admin;
  respond_(ev, [
    text_('🏃 ' + CONFIG.CLUB_NAME + ' ポータル\n' + portalUrl_() + '\n\n開くと「LINEでログイン」が出ます。' + CONFIG.CLUB_NAME + 'のLINEグループのメンバーだけが見られます。' + (admin ? '\n\n🛠 役員ページ\n' + staffUrl_() : '')),
  ]);
}

/** 「役員」「役員ページ」「管理」：役員には役員ページ（係ごと）を開くボタン */
function handleStaff_(ev) {
  if (!botUser_(ev).admin) return respond_(ev, botMessages_(['役員ページは役員だけが使えます。ポータルはこちら\n' + portalUrl_()]));
  respond_(ev, [flex_('役員ページ', { type: 'bubble', body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', contents: [
    txt_('🛠 役員ページ', { weight: 'bold', size: 'md' }),
    txt_('係ごと（全体・当番・記録・大会・会計）の「今やること」と道具', { size: 'xs', color: C_SUB }),
    btn_(uriAction_('役員ページを開く', staffUrl_()), 'primary', C_RACE),
    btn_(uriAction_('🗓 当番カレンダー', dutyCalUrl_()), 'secondary'),
  ] } })]);
}

// ===== Config.gs =====
/**
 * 設定値。クラブの運用に合わせてここを書き換えてください。
 *
 * 秘密の値（アクセストークンなど）はコードに書かず、
 * 「プロジェクトの設定 > スクリプト プロパティ」に保存します。
 *   LINE_CHANNEL_ACCESS_TOKEN … LINE Developers で発行したチャネルアクセストークン（必須）
 *   CALENDAR_ID               … 練習・大会を登録する Google カレンダーの ID（必須）
 *   SPREADSHEET_ID            … setup() が自動で作成・保存します
 *   PHOTO_FOLDER_ID           … setup() が自動で作成・保存します
 *   WEBHOOK_TOKEN             … setup() が自動で作成・保存します
 *   GROUP_ID                  … Bot をグループに招待すると自動で保存されます
 *   LINE_LOGIN_CHANNEL_ID     … LINE ログインのチャネル ID（ポータルのログインに使う・必須）
 *   LINE_LOGIN_CHANNEL_SECRET … LINE ログインのチャネルシークレット（必須）
 */
/** サーバー（Apps Script）の版。tools/build-pages.js が dist/Code.gs を作るときに入れる（画面の版とくらべて、古いままなら知らせる） */
const SERVER_VERSION = 'e19b6acb93';

const CONFIG = {
  TIMEZONE: 'Asia/Tokyo',
  CLUB_NAME: '河北SS',

  // ポータルの画面の場所（GitHub Pages）。
  // 空のときは Apps Script のウェブアプリの画面を使う
  PORTAL_URL: 'https://kahokuss.github.io/portal/',

  // カレンダーから取り込む範囲（今日から何日前〜何日先まで）
  SYNC_DAYS_BEFORE: 60,
  // 大会・記録会は、ポータルに3年分残す（去年・おととしの案内や時刻表・手続き・結果を見られるように）。練習は SYNC_DAYS_BEFORE まで
  RACE_KEEP_DAYS: 1100,
  SYNC_DAYS_AHEAD: 180,
  // ポータルを開いたとき、前回の同期から何分たっていたらカレンダーを読み直すか
  // （ふだんは15分ごとのトリガー syncJob が裏で読み直すので、開くときは待たせない）
  SYNC_INTERVAL_MINUTES: 90,
  // 毎日カレンダーを同期する時刻
  DAILY_HOUR: 5,

  // カレンダーの予定名にこの言葉が入っていたら「大会」として扱う（ポータルで変更もできます）
  RACE_KEYWORDS: /大会|記録会|競技会|選手権|マラソン|駅伝|ロードレース|リレー|スプリント|クロスカントリー|クロカン|陸上競技|カップ|杯/,
  // 大会を作るとき、エントリー締切を何日前に自動で入れるか
  DEADLINE_DAYS_BEFORE: 10,
  // 当番の仕事（練習のページの「当番」と、当番表の画面に出す）。体育館の使い方が変わったらここを直す
  DUTY_GUIDE: [
    '【当番】体育館のカギを、利用当日（火・木）に上井コミュニティセンターで借りる（土曜日の練習は、金曜日17時までに借りる）',
    '【当番】使用日誌を書く',
    '【当番】体育館を使わないときは、当日17時までに上井コミュニティセンターに連絡（土曜日の練習は金曜日17時まで）',
    '【次回の当番】練習のあと体育館のカギをかけ、カギを翌日の午前中に返す（土曜日の練習のあとは月曜日の午前中）。むずかしいときは返せる人にお願いする',
    '【次回の当番】最後に忘れ物などを確かめてから帰る',
    'カギの借り受け・返却や、体育館を使わない連絡をしたら、LINEで報告する',
    '上井コミュニティセンター：開館 9:00〜17:00',
  ],

  // 練習の予定をポータルで作るときの時間の候補（夏・秋〜春）
  PRACTICE_TIMES: [['17:00', '18:30'], ['18:00', '19:30']],
  // タイムテーブルで「アップ」を空にしたとき、招集の何分前を目安に出すか
  WARM_UP_MINUTES_BEFORE_CALL: 30,
  // 家族の招待番号の有効時間（時間。最大6）
  INVITE_HOURS: 6,

  // ポータルを使っている人が、まだクラブのLINEグループにいるかを何時間ごとに確かめ直すか
  MEMBER_RECHECK_HOURS: 12,

  // グループで送られたコマンドの返事を、グループに出さず、送った人にだけ1対1で返すか
  GROUP_PRIVATE_REPLY: true,

  // 休みの連絡を、役員にLINEで個別に知らせるか（1件につき役員の人数分の通数を使います）
  // （通数を節約するため、いまは止めています。役員と当番は、Botの「新着」「出欠」とポータルの出欠で確認します）
  ABSENCE_PUSH_TO_ADMINS: false,

  // ヒヤリハットが書かれたら、役員にLINEで個別に知らせるか（1件につき役員の人数分の通数を使います）
  NEAR_MISS_PUSH_TO_ADMINS: false,

  // グループに投稿された写真をすべてドライブに保存するか
  SAVE_ALL_PHOTOS: true,
  // 写真を何日前までの予定に紐づけるか（大会の翌日に写真を上げる場合など）
  PHOTO_EVENT_LOOKBACK_DAYS: 2,
  // 結果を何日前までの予定に紐づけるか
  RESULT_EVENT_LOOKBACK_DAYS: 7,
};

/** 大会の種目・持ち物・会場の候補（ポータルの入力補助に使います） */
const CHOICES = {
  RACES: ['50m', '100m', '80mH', '800m', '1000m', '走幅跳', '走高跳', 'ジャベボール投', 'リレー', '1km', '2km', '駅伝'],
  ITEMS: ['ユニフォーム', 'アスリートビブス', 'ゼッケン', 'スパイク', '弁当', '水筒', '帽子', 'レジャーシート', 'ベンチコート', 'タオル', '着替え', '雨具'],
  // 持ち物の意味（まぎらわしいもの）。選ぶとき・大会のページに出す
  ITEM_NOTES: {
    'ユニフォーム': 'クラブのユニフォーム（シャツ・パンツ）',
    'アスリートビブス': '陸協に登録した子の番号カード（その年度のもの。登録していない子は不要）',
    'ゼッケン': '大会が当日配る・貸す番号布（返すものもある）',
    'スパイク': 'ピン・ピン外しも',
  },
  TARGETS: ['全員', '3年生以上', '4年生以上', '希望者'],
  ABSENCE_REASONS: ['体調不良', '家の都合', '学校行事', 'その他'],
  // 大会の手続き（チェックリスト）の種類
  TASKS: ['部内案内', '情報入力', '参加費入力', 'エントリー控え', '参加費支払い', 'プログラム', '受付', '招集', '進出', 'リレー予選', 'リレー決勝', 'レーン', 'ナンバー', 'リザルト', '陣地', '集金催促', 'エントリー催促', '参加費の受け渡し', '結果入力催促', '当番表メモ', '会長へ提出', '監督の了承', '集合の周知', '記録の更新'],
  // だれでも報告できる手続き（会場で助け合えるように）。ほかは役員と当番だけ
  OPEN_TASKS: ['招集', '進出', 'レーン', 'ナンバー', 'リザルト', '陣地'],
  ROUNDS: ['予選', '準決勝', '決勝', 'タイムレース'],
  // 大会の申込方法と、資料の種類
  APPLY_HOW: ['Web', 'メール', 'FAX', '郵送', '持参', '当日'],
  DOC_KINDS: ['要項', '申込書', 'プログラム', '地図', 'リザルト', 'その他'],
};

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function setProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, value);
}

function requireProp_(key) {
  const value = prop_(key);
  if (!value) throw new Error('スクリプト プロパティ ' + key + ' が設定されていません');
  return value;
}

// ===== Decorate.gs =====
/**
 * スプレッドシートを、PCで直接さわりやすくする（setup() から呼ぶ）。
 *   ・書きかえてよい列の見出しは緑、自動で入る列は灰色。見出しにメモ
 *   ・ID などの裏方の列はかくす
 *   ・自動の列を書きかえようとすると、確認が出る（止めはしない）
 *   ・いちばん前に「使い方」シート、その次に「予定入力」シート
 */
const SHEET_GUIDE = {
  '家族': { edit: ['役員', '休み通知'], hide: ['userId', 'ポータルキー', 'グループ確認', '家族ID', '新着確認'], note: '役員には「役員」に ○。休みの連絡をLINEで受け取る人は「休み通知」に ○（受け取らないなら ×）' },
  '子ども': { edit: ['名前', '学年', '性別'], hide: ['保護者userId'], note: '4月に学年を1つ上げてください。性別は 男 か 女' },
  '予定入力': { edit: ['日付', '開始', '終了', 'タイトル', '場所', '種別', '削除'], hide: ['カレンダーID', '反映内容'], note: '1行に1つの予定。書くとすぐGoogleカレンダーとポータルに入ります' },
  '予定': { edit: [], hide: ['eventKey', 'カレンダーID'], note: 'Googleカレンダーから自動で取り込みます。直すときは「予定入力」シートかポータルで' },
  '大会': { edit: ['種別', '対象', '参加費', '締切', '集合時刻', '集合場所', '種目', '持ち物', '注意', '主催', '申込期限', '申込方法', '支払期限', '受付', '要項URL', '集金締切', '参加費の単位'], hide: ['eventKey', '手続き期限'], note: '大会の案内。ポータルの「案内を直す」と同じ内容です' },
  'エントリー': { edit: ['回答', '種目', '集金'], hide: ['eventKey'], note: '回答は 参加 / 不参加、集金は 済 か空欄' },
  '休み': { edit: ['理由', 'メモ', '確認'], hide: ['id', '連絡者userId'], note: '' },
  'お知らせ': { edit: ['タイトル', '本文'], hide: ['id', 'eventKey'], note: '' },
  '写真': { edit: [], hide: ['eventKey', 'userId', 'ファイルID'], note: '写真を消すときは、ポータルの「消す」で' },
  '結果': { edit: ['種目', '記録', '順位', 'ラウンド', 'メモ'], hide: ['eventKey', 'userId', 'id'], note: '' },
  'タイムテーブル': { edit: ['開始', '種目', '区分', '組', '招集', 'アップ', 'メモ'], hide: ['id', 'eventKey'], note: '' },
  '手続き': { edit: ['状態', 'メモ'], hide: ['id', 'eventKey', '写真ID'], note: '' },
  '当番': { edit: [], hide: ['eventKey'], note: '当番はポータルの「当番表」か、予定のページで決めてください' },
  'コメント': { edit: ['本文', '場所', '対策'], hide: ['id', 'eventKey', 'userId', '写真ID'], note: 'ヒヤリハットの一覧にも使えます（「種類」で絞り込み）' },
  '資料': { edit: ['種類', '名前', 'URL'], hide: ['id', 'eventKey', 'ファイルID'], note: '' },
  '履歴': { edit: [], hide: ['eventKey'], note: 'だれがいつ何をしたかの記録です' },
  '会計': { edit: ['日付', '種類', '金額', '相手', '但し書き'], hide: ['id', 'eventKey', '写真ID'], note: '' },
};

const GUIDE_ROWS = [
  ['このスプレッドシートは、ポータルとLINE Botのデータです（クラブ共用アカウントのものです）'],
  [''],
  ['■ PCで書きかえてよいところ'],
  ['・見出しが緑の列は、書きかえてOKです。灰色の列は自動で入るので、さわらないでください（さわろうとすると確認が出ます）'],
  ['・「予定入力」シート：練習や大会を1行ずつ書くと、すぐGoogleカレンダーとポータルに入ります。コピー＆貼り付けでまとめて入れられます'],
  ['　　日付：2026-10-20、10/20　　開始・終了：17:00、1700（空なら終日）　　種別：練習・大会・記録会　　削除：○ でカレンダーから消える'],
  ['・「家族」シート：役員に ○、休みの連絡を受け取る人に ○'],
  ['・「子ども」シート：名前の書き間違い、4月の学年の繰り上げ、男女'],
  [''],
  ['■ 注意'],
  ['・見出し（1行目）の名前や、列の順番は変えないでください'],
  ['・かくしてある列（ID など）は、つながりを保つためのものです。表示しても書きかえないでください'],
  ['・日付は 2026-10-20、時刻は 17:00 の形で書くと確実です'],
  ['・まちがえたら「ファイル → 変更履歴」で前の状態に戻せます'],
  ['・写真や資料のファイルは、ドライブで直接消さず、ポータルの「消す」を使ってください'],
];

function decorateSheets_() {
  const ss = ss_();
  Object.keys(SHEETS).forEach((k) => {
    const def = SHEETS[k];
    const guide = SHEET_GUIDE[def.name];
    if (!guide) return;
    try {
      decorateSheet_(sheet_(def), def, guide);
    } catch (err) {
      console.warn('シートの見た目を整えられませんでした: ' + def.name + ' ' + err);
    }
  });
  try {
    let g = ss.getSheetByName('使い方');
    if (!g) g = ss.insertSheet('使い方');
    g.getRange(1, 1, GUIDE_ROWS.length, 1).setValues(GUIDE_ROWS);
    g.getRange(1, 1).setFontWeight('bold');
    g.setColumnWidth(1, 900);
    g.setTabColor('#2f6fae');
    ss.setActiveSheet(g);
    ss.moveActiveSheet(1);
    const input = ss.getSheetByName(SHEETS.SCHEDULE_INPUT.name);
    if (input) {
      input.setTabColor('#237a55');
      ss.setActiveSheet(input);
      ss.moveActiveSheet(2);
      const col = (h) => SHEETS.SCHEDULE_INPUT.headers.indexOf(h) + 1;
      const rows = Math.max(1, input.getMaxRows() - 1);
      input.getRange(2, col('種別'), rows, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['練習', '大会', '記録会'], true).setAllowInvalid(true).build());
      input.getRange(2, col('削除'), rows, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['○'], true).setAllowInvalid(true).build());
    }
    ss.setActiveSheet(g);
  } catch (err) {
    console.warn('使い方シートを作れませんでした: ' + err);
  }
}

function decorateSheet_(sh, def, guide) {
  const n = def.headers.length;
  def.headers.forEach((h, i) => {
    const editable = guide.edit.indexOf(h) >= 0;
    const cell = sh.getRange(1, i + 1);
    cell.setBackground(editable ? '#d9ead3' : '#eeeeee');
    cell.setNote(editable ? '書きかえてOK' + (i === 0 && guide.note ? '\n' + guide.note : '') : '自動で入ります。さわらないでください' + (i === 0 && guide.note ? '\n' + guide.note : ''));
  });
  if (guide.note) sh.getRange(1, 1).setNote(guide.note);
  // 前に付けた「自動の列」の保護をはずしてから付け直す（確認が出るだけで、止めはしない）
  sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach((p) => {
    if (String(p.getDescription()).indexOf('自動で入る列') === 0) p.remove();
  });
  def.headers.forEach((h, i) => {
    if (guide.edit.indexOf(h) >= 0) return;
    sh.getRange(1, i + 1, sh.getMaxRows(), 1).protect().setDescription('自動で入る列：' + h).setWarningOnly(true);
  });
  sh.getRange(1, 1, 1, n).protect().setDescription('自動で入る列：見出し').setWarningOnly(true);
  guide.hide.forEach((h) => {
    const i = def.headers.indexOf(h);
    if (i >= 0) sh.hideColumns(i + 1);
  });
}

// ===== Goals.gs =====
/**
 * 目標管理：目標（いつまでに・何を）と、そのためにやること（曜日つきで毎週のスケジュールに）。
 * 種類は「自分」（家族が立てる）と「ミッション」（監督から言われた目標）。監督はスマホを使わないので、ミッションはふつう親がわが家の子の分を入れる。
 * 役員はまとめて何人にも入れられる。
 * 期間は 大会／年間／半年／3ヶ月／月。大きな目標は、途中目標（半年・3ヶ月・月）に分けられる。
 * 見られる人は自主トレと同じ（家族・「コーチに見せる」ならコーチ・「みんなに見せる」ならみんな）。ミッションは出した側（コーチ・役員）も見られる。
 */

const GOAL_PERIODS = ['大会', '年間', '半年', '3ヶ月', '月', '週'];

/** ミッションをまとめて何人にも入れられる人：役員・コーチ・「練習」の係の家・その日（前後1日）の練習当番の家 */
function canMission_(ctx) {
  if (ctx.admin || ctx.coach) return true;
  if (ctx.missionOk !== undefined) return ctx.missionOk;
  const today = today_();
  const role = readRows_(SHEETS.FAMILIES).some((f) => famIdOf_(f) === ctx.famId && /練習|コーチ/.test(f['係'] || ''));
  const duty = readRows_(SHEETS.DUTIES).some((d) => d['家族ID'] === ctx.famId && d['種類'] === '練習' && d['日付'] >= addDays_(today, -1) && d['日付'] <= addDays_(today, 1));
  ctx.missionOk = role || duty;
  return ctx.missionOk;
}

function goalsFor_(ctx, children) {
  const own = children.filter((c) => c.parents.indexOf(ctx.userId) >= 0).map((c) => c.name);
  const see = own.concat(viewableTrainKids_(ctx));
  const boss = canMission_(ctx);
  const rows = readRows_(SHEETS.GOALS).filter((g) => g.id && (see.indexOf(g['子ども']) >= 0 || (boss && g['種類'] === 'ミッション')));
  const ids = {};
  rows.forEach((g) => (ids[g.id] = true));
  const from = addDays_(today_(), -120);
  return {
    list: rows.map((g) => {
      let acts = [];
      try { acts = JSON.parse(g['やること'] || '[]'); } catch (err) { acts = []; }
      return {
        id: g.id, child: g['子ども'], kind: g['種類'] || '自分', period: g['期間'], title: g['タイトル'], race: g['種目'], target: g['目標記録'], start: g['開始記録'],
        deadline: g['期限'], key: g.eventKey, actions: acts, parent: g['親id'], done: g['状態'] === '達成', doneAt: g['達成日'], note: g['ひとこと'], by: g['出した人'], at: String(g['日時']).slice(0, 10),
        mine: own.indexOf(g['子ども']) >= 0, canEdit: own.indexOf(g['子ども']) >= 0 || boss,
      };
    }),
    log: readRows_(SHEETS.GOAL_LOG).filter((x) => ids[x.goalId] && x['日付'] >= from).map((x) => ({ goal: x.goalId, act: Number(x['やること']) || 0, date: x['日付'] })),
    missionKids: boss ? missionKidStats_(today_()) : {},
  };
}

function cleanActions_(list) {
  return (list || []).slice(0, 8).map((a) => {
    const x = { t: String((a && a.t) || '').trim().slice(0, 40), days: ((a && a.days) || []).map(Number).filter((d, i, arr) => d >= 0 && d <= 6 && arr.indexOf(d) === i).sort() };
    if (a && /^[A-Za-z0-9]{6,12}$/.test(a.v || '')) x.v = a.v; // 参考動画
    return x;
  }).filter((a) => a.t);
}

/** 目標を立てる・直す。ミッションは、家族ならわが家の子に、役員・コーチなら children（何人でも）にまとめて */
function saveGoalAction_(ctx, p) {
  const mission = p.kind === 'ミッション';
  const own = myKidNames_(ctx);
  const many = mission && canMission_(ctx) && (p.children || []).length;
  const kids = (many ? p.children : [p.child]).filter(Boolean);
  if (!kids.length) throw new Error('だれの目標かを選んでください。');
  if (!many && own.indexOf(kids[0]) < 0 && !canMission_(ctx)) throw new Error('わが家のお子さんを選んでください。');
  const title = String(p.title || '').trim().slice(0, 60);
  if (!title) throw new Error('目標を書いてください（例：100mで14秒50を切る）。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.deadline || '')) throw new Error('いつまでの目標かを選んでください。');
  const base = {
    '種類': mission ? 'ミッション' : '自分', '期間': GOAL_PERIODS.indexOf(p.period) >= 0 ? p.period : '月', 'タイトル': title,
    '種目': String(p.race || '').trim().slice(0, 30), '目標記録': String(p.target || '').trim().slice(0, 20), '期限': p.deadline, eventKey: String(p.key || '').slice(0, 40),
    'やること': JSON.stringify(cleanActions_(p.actions)), '親id': String(p.parent || '').slice(0, 20), 'ひとこと': String(p.note || '').slice(0, 200), '更新日時': now_(),
    '出した人': mission ? String(p.from || '監督').trim().slice(0, 20) || '監督' : '',
  };
  let n = 0;
  withLock_(() => {
    if (p.id) {
      const g = readRows_(SHEETS.GOALS).find((x) => x.id === p.id);
      if (!g) throw new Error('目標が見つかりません。');
      if (own.indexOf(g['子ども']) < 0 && !canMission_(ctx)) throw new Error('この目標は直せません。');
      Object.assign(g, base, { '種類': g['種類'] });
      updateRow_(SHEETS.GOALS, g);
      n = 1;
      return;
    }
    kids.forEach((child) => {
      appendRow_(SHEETS.GOALS, Object.assign({ id: randomKey_().slice(0, 10), '子ども': child, '開始記録': String(p.startRecords && p.startRecords[child] || p.start || '').slice(0, 20), '状態': '', userId: ctx.userId, '日時': now_() }, base));
      n++;
    });
  });
  return p.id ? '目標を直しました' : mission ? (n > 1 ? n + '人にミッションを入れました' : 'ミッションを入れました：' + title) : '目標を立てました：' + title;
}

function findGoalFor_(ctx, id, needEdit) {
  const g = readRows_(SHEETS.GOALS).find((x) => x.id && x.id === id);
  if (!g) throw new Error('目標が見つかりません。');
  const own = myKidNames_(ctx).indexOf(g['子ども']) >= 0;
  const ok = own || canMission_(ctx);
  if (!ok) throw new Error('この目標は操作できません。');
  return g;
}

function deleteGoalAction_(ctx, p) {
  withLock_(() => {
    const g = findGoalFor_(ctx, p.id, true);
    readRows_(SHEETS.GOALS).filter((x) => x['親id'] === g.id).forEach((x) => { x['親id'] = g['親id'] || ''; updateRow_(SHEETS.GOALS, x); });
    clearRow_(SHEETS.GOALS, g);
  });
  return '目標を消しました';
}

/** 達成にする・もどす（家族もコーチも） */
function setGoalDoneAction_(ctx, p) {
  let t = '';
  withLock_(() => {
    const g = findGoalFor_(ctx, p.id, false);
    g['状態'] = p.done ? '達成' : '';
    g['達成日'] = p.done ? today_() : '';
    g['更新日時'] = now_();
    updateRow_(SHEETS.GOALS, g);
    t = g['タイトル'];
  });
  return p.done ? '🎉 達成！' + t : '達成をもどしました';
}

/** やることの「できた」（日付ごと）。家族だけ */
function checkGoalActionAction_(ctx, p) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : today_();
  if (date > today_()) throw new Error('先の日はまだチェックできません。');
  withLock_(() => {
    const g = readRows_(SHEETS.GOALS).find((x) => x.id && x.id === p.id);
    if (!g || myKidNames_(ctx).indexOf(g['子ども']) < 0) throw new Error('わが家の子の目標だけチェックできます。');
    const idx = String(Number(p.act) || 0);
    const row = readRows_(SHEETS.GOAL_LOG).find((x) => x.goalId === p.id && x['やること'] === idx && x['日付'] === date);
    if (p.on && !row) appendRow_(SHEETS.GOAL_LOG, { goalId: p.id, 'やること': idx, '日付': date, '子ども': g['子ども'], userId: ctx.userId, '日時': now_() });
    if (!p.on && row) clearRow_(SHEETS.GOAL_LOG, row);
  });
  return p.on ? 'できた！' : 'チェックを外しました';
}

/**
 * 大きな目標を途中目標に分ける。steps は画面で計算したもの：{deadline, target, title, unit, children: [...]}（入れ子にすると「近いほど細かく」）。
 * 記録の目標なら、今の記録から目標記録まで日にちに合わせて少しずつ近づく目標記録が入っている
 */
function splitGoalAction_(ctx, p) {
  const UNITS = ['半年', '3ヶ月', '月', '週'];
  let n = 0;
  withLock_(() => {
    const g = findGoalFor_(ctx, p.id, true);
    const make = (steps, parent, limit) => {
      (steps || []).slice(0, 30).forEach((x) => {
        const unit = x.unit || p.unit;
        if (n >= 60 || !/^\d{4}-\d{2}-\d{2}$/.test(x.deadline || '') || x.deadline > limit || UNITS.indexOf(unit) < 0) return;
        const id = randomKey_().slice(0, 10);
        appendRow_(SHEETS.GOALS, {
          id: id, '子ども': g['子ども'], '種類': g['種類'], '期間': unit, 'タイトル': String(x.title || '').slice(0, 60) || g['タイトル'],
          '種目': g['種目'], '目標記録': String(x.target || '').slice(0, 20), '開始記録': g['開始記録'], '期限': x.deadline, eventKey: '', 'やること': '[]', '親id': parent,
          '状態': '', '達成日': '', 'ひとこと': '', '出した人': g['出した人'], userId: ctx.userId, '日時': now_(), '更新日時': now_(),
        });
        n++;
        make(x.children, id, x.deadline);
      });
    };
    make(p.steps, g.id, g['期限']);
    if (!n) throw new Error('期限までが短いので、分けられません。');
  });
  return n + 'つの途中目標をつくりました';
}

/** Bot用：今日やること（わが家の子の、期限前・未達成の目標のうち今日の曜日のもの） */
function todayGoalActions_(kidNames, date) {
  const wd = new Date(date + 'T00:00:00Z').getUTCDay();
  const done = {};
  readRows_(SHEETS.GOAL_LOG).filter((x) => x['日付'] === date).forEach((x) => (done[x.goalId + '|' + x['やること']] = true));
  const out = [];
  readRows_(SHEETS.GOALS).filter((g) => g.id && kidNames.indexOf(g['子ども']) >= 0 && g['状態'] !== '達成' && g['期限'] >= date).forEach((g) => {
    let acts = [];
    try { acts = JSON.parse(g['やること'] || '[]'); } catch (err) { acts = []; }
    acts.forEach((a, i) => { if ((a.days || []).indexOf(wd) >= 0) out.push({ child: g['子ども'], goal: g['タイトル'], t: a.t, done: !!done[g.id + '|' + i], id: g.id, i: i }); });
  });
  return out;
}

// ---- 目標の様子（Botの「今日」・週のふりかえり・コーチの「止まっている子」で使う） ----

/** '1:01.27' '14.50' '15.2秒' → 秒、'3m20' '3.20m' → m、'45回' → 回。読めなければ null（画面の markValue と同じ） */
function markValueGs_(rec) {
  const r = toHalfWidth_(String(rec || '')).replace(/\s/g, '');
  let m;
  if ((m = r.match(/^(\d+)m(\d{1,2})$/))) return +m[1] + +m[2] / 100;
  if ((m = r.match(/^(\d+(?:\.\d+)?)m$/))) return +m[1];
  if ((m = r.match(/^(\d+)[:'分](\d{1,2}(?:\.\d+)?)"?秒?$/))) return +m[1] * 60 + +m[2];
  if ((m = r.match(/^(\d+(?:\.\d+)?)秒?$/))) return +m[1];
  if ((m = r.match(/^(\d+)回$/))) return +m[1];
  return null;
}
function higherBetterGs_(race, sample) { return /跳|投|ボール/.test(race || '') || /回$/.test(sample || ''); }
function fmtMarkGs_(v, race, sample) {
  if (/回$/.test(sample || '')) return Math.round(v) + '回';
  if (/跳|投|ボール/.test(race || '')) { let m = Math.floor(v), cm = Math.round((v - m) * 100); if (cm === 100) { m++; cm = 0; } return m + 'm' + ('0' + cm).slice(-2); }
  if (v >= 60) { const mm = Math.floor(v / 60), ss = v - mm * 60; return mm + ':' + (ss < 10 ? '0' : '') + ss.toFixed(2); }
  return v.toFixed(2);
}
function goalActs_(g) { try { return JSON.parse(g['やること'] || '[]'); } catch (err) { return []; } }

/** 子どもの記録（日付つき）。種目は sameRaceGs_ でそろえる */
function kidResults_(child) {
  return readRows_(SHEETS.RESULTS).filter((x) => x['子ども'] === child && x['記録']).map((x) => ({ date: String(x['大会・練習'] || x['日時']).slice(0, 10), race: x['種目'], record: x['記録'] }));
}
function bestOf_(results, race, sample, until) {
  let best = null;
  results.forEach((r) => {
    if (!sameRaceGs_(r.race, race) || (until && r.date > until)) return;
    const v = markValueGs_(r.record);
    if (v === null) return;
    if (best === null || (higherBetterGs_(race, sample) ? v > best.v : v < best.v)) best = { v: v, record: r.record, date: r.date };
  });
  return best;
}

/** その子の目標の様子：連続日数・この7日・最後にできた日・やることがあるか・いちばん大きい目標とペース */
function kidGoalStats_(child, today) {
  const goals = readRows_(SHEETS.GOALS).filter((g) => g.id && g['子ども'] === child);
  const logs = {};
  let last = '';
  readRows_(SHEETS.GOAL_LOG).filter((x) => x['子ども'] === child).forEach((x) => { logs[x.goalId + '|' + x['やること'] + '|' + x['日付']] = true; if (x['日付'] > last) last = x['日付']; });
  const active = (g, date) => g['状態'] !== '達成' && g['期限'] >= date && String(g['日時']).slice(0, 10) <= date;
  const todo = (date) => {
    const wd = new Date(date + 'T00:00:00Z').getUTCDay(), out = [];
    goals.filter((g) => active(g, date)).forEach((g) => goalActs_(g).forEach((a, i) => { if ((a.days || []).indexOf(wd) >= 0) out.push({ g: g, t: a.t, done: !!logs[g.id + '|' + i + '|' + date] }); }));
    return out;
  };
  let streak = 0;
  for (let n = 0; n < 60; n++) {
    const list = todo(addDays_(today, -n));
    if (!list.length) continue;
    const all = list.every((x) => x.done);
    if (n === 0 && !all) continue;
    if (!all) break;
    streak++;
  }
  let plan7 = 0, done7 = 0;
  for (let n = 0; n < 7; n++) { const l = todo(addDays_(today, -n)); plan7 += l.length; done7 += l.filter((x) => x.done).length; }
  const hasActs = goals.some((g) => active(g, today) && goalActs_(g).length);
  // いちばん大きい目標（自分の目標を先に。期間の長い順）と、いま向かっている小さい目標
  const tops = goals.filter((g) => active(g, today) && !(g['親id'] && goals.some((p) => p.id === g['親id']))).sort((a, b) => (a['種類'] === 'ミッション') - (b['種類'] === 'ミッション') || GOAL_PERIODS.indexOf(a['期間']) - GOAL_PERIODS.indexOf(b['期間']) || (a['期限'] < b['期限'] ? -1 : 1));
  const hero = tops[0] || null;
  let step = hero;
  for (let k = 0; step && k < 6; k++) { const nx = goals.filter((g) => g['親id'] === step.id && active(g, today)).sort((a, b) => (a['期限'] < b['期限'] ? -1 : 1))[0]; if (!nx) break; step = nx; }
  const pace = step ? goalPaceGs_(child, step.race ? step : hero, today) : null;
  return { streak: streak, plan7: plan7, done7: done7, last: last, hasActs: hasActs, hero: hero, step: step, pace: pace, todo: todo };
}

/** 最近120日の記録の伸びから、期限の日の記録を予想（画面の goalPace と同じ考え方） */
function goalPaceGs_(child, g, today) {
  if (!g || !g['種目'] || markValueGs_(g['目標記録']) === null) return null;
  const race = g['種目'], target = g['目標記録'], from = addDays_(today, -120), res = kidResults_(child);
  const pts = {};
  res.forEach((r) => {
    if (!sameRaceGs_(r.race, race) || r.date < from) return;
    const v = markValueGs_(r.record);
    if (v === null) return;
    if (pts[r.date] === undefined || (higherBetterGs_(race, target) ? v > pts[r.date] : v < pts[r.date])) pts[r.date] = v;
  });
  const ds = Object.keys(pts);
  if (ds.length < 2) return null;
  const day = (x) => Math.round((new Date(x + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000);
  const xs = ds.map(day), ys = ds.map((x) => pts[x]), n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0;
  xs.forEach((x, i) => { sxx += (x - mx) * (x - mx); sxy += (x - mx) * (ys[i] - my); });
  if (!sxx) return null;
  const hb = higherBetterGs_(race, target), tv = markValueGs_(target);
  let pred = my + (sxy / sxx) * (day(g['期限']) - mx);
  const best = bestOf_(res, race, target);
  if (best && (hb ? pred < best.v : pred > best.v)) pred = best.v;
  const ok = hb ? pred >= tv : pred <= tv, gap = Math.abs(pred - tv);
  return { at: g['期限'], race: race, pred: fmtMarkGs_(pred, race, target), ok: ok, gap: /跳|投|ボール/.test(race) ? Math.round(gap * 100) + 'cm' : /回$/.test(target) ? Math.round(gap) + '回' : gap.toFixed(2) + '秒' };
}

/** 週のはじめ（月曜） */
function weekStart_(date) { const wd = new Date(date + 'T00:00:00Z').getUTCDay(); return addDays_(date, -((wd + 6) % 7)); }

/** 週のふりかえりの文（Bot用）。月曜は先週、ほかの日は今週 */
function weekReviewText_(child, today) {
  const st = kidGoalStats_(child, today);
  const mon = new Date(today + 'T00:00:00Z').getUTCDay() === 1 ? addDays_(weekStart_(today), -7) : weekStart_(today);
  const end = addDays_(mon, 6), until = end < today ? end : today;
  const acts = {};
  for (let d = mon; d <= until; d = addDays_(d, 1)) st.todo(d).forEach((x) => { const a = acts[x.t] || (acts[x.t] = { p: 0, ok: 0 }); a.p++; if (x.done) a.ok++; });
  const names = Object.keys(acts);
  const lines = ['📅 ' + child + 'の' + (mon < weekStart_(today) ? '先週' : '今週') + 'のふりかえり（' + formatDate_(mon) + '〜' + formatDate_(end) + '）'];
  if (!names.length) lines.push('この週の「やること」はありません。ポータルの「目標」で、やることと曜日を決めましょう。');
  let p = 0, ok = 0;
  names.forEach((t) => { p += acts[t].p; ok += acts[t].ok; lines.push((acts[t].ok === acts[t].p ? '◎ ' : acts[t].ok ? '○ ' : '✕ ') + t + '　' + acts[t].ok + '/' + acts[t].p); });
  if (p) lines.push('できた ' + ok + '/' + p + '（' + Math.round(ok * 100 / p) + '%）' + (ok === p ? ' 🎉 パーフェクト！' : ok / p >= 0.7 ? ' よくがんばりました' : ' 来週はできる曜日に変えてみよう'));
  // この週に出たベスト
  const res = kidResults_(child), pbs = [];
  res.filter((r) => r.date >= mon && r.date <= end).forEach((r) => {
    const before = bestOf_(res.filter((x) => x.date < mon), r.race, r.record);
    const v = markValueGs_(r.record);
    if (v !== null && (!before || (higherBetterGs_(r.race, r.record) ? v > before.v : v < before.v)) && pbs.indexOf(r.race + ' ' + r.record) < 0) pbs.push(r.race + ' ' + r.record);
  });
  if (pbs.length) lines.push('🏅 ベスト更新：' + pbs.join('、'));
  if (st.streak >= 2) lines.push('🔥 ' + st.streak + '日連続でできています');
  return lines.join('\n');
}

/** コーチ・役員用：ミッションの子ごとの、やることの様子（数だけ。中身は出さない） */
function missionKidStats_(today) {
  const kids = {};
  readRows_(SHEETS.GOALS).filter((g) => g.id && g['種類'] === 'ミッション').forEach((g) => (kids[g['子ども']] = true));
  const out = {};
  Object.keys(kids).forEach((k) => { const s = kidGoalStats_(k, today); out[k] = { plan7: s.plan7, done7: s.done7, last: s.last, hasActs: s.hasActs, streak: s.streak }; });
  return out;
}

// ===== Line.gs =====
const LINE_API = 'https://api.line.me/v2/bot';
const LINE_DATA_API = 'https://api-data.line.me/v2/bot';

function lineFetch_(url, method, payload) {
  const options = {
    method: method,
    headers: { Authorization: 'Bearer ' + requireProp_('LINE_CHANNEL_ACCESS_TOKEN') },
    muteHttpExceptions: true,
  };
  if (payload) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  const res = UrlFetchApp.fetch(url, options);
  const code = res.getResponseCode();
  if (code >= 300) {
    throw new Error('LINE API ' + code + ' ' + url + ': ' + res.getContentText());
  }
  return res;
}

/** 返信（無料・通数にカウントされない）。メッセージは1回5件まで */
function reply_(replyToken, messages) {
  if (!replyToken || !messages || !messages.length) return;
  lineFetch_(LINE_API + '/message/reply', 'post', { replyToken: replyToken, messages: messages.slice(0, 5) });
}

/** プッシュ（無料枠の通数にカウントされる）。5件ずつ送る */
function push_(to, messages) {
  if (isTestUser_(to)) return; // テスト家族には送らない
  for (let i = 0; i < messages.length; i += 5) {
    lineFetch_(LINE_API + '/message/push', 'post', { to: to, messages: messages.slice(i, i + 5) });
  }
}

function getMessageContent_(messageId) {
  return lineFetch_(LINE_DATA_API + '/message/' + messageId + '/content', 'get').getBlob();
}

/** 送信者の LINE の表示名（取れなければ空文字） */
function getDisplayName_(source) {
  try {
    let url;
    if (source.type === 'group') {
      url = LINE_API + '/group/' + source.groupId + '/member/' + source.userId;
    } else if (source.type === 'room') {
      url = LINE_API + '/room/' + source.roomId + '/member/' + source.userId;
    } else {
      url = LINE_API + '/profile/' + source.userId;
    }
    return JSON.parse(lineFetch_(url, 'get').getContentText()).displayName || '';
  } catch (err) {
    console.warn(err);
    return '';
  }
}

/** Botの LINE ID（@から始まる）。ポータルから「Botで開く」リンクを作るのに使う。1回だけ調べて覚える */
function botBasicId_() {
  const saved = prop_('BOT_BASIC_ID');
  if (saved) return saved === '-' ? '' : saved;
  try {
    const id = JSON.parse(lineFetch_(LINE_API + '/info', 'get').getContentText()).basicId || '';
    setProp_('BOT_BASIC_ID', id || '-');
    return id;
  } catch (err) {
    console.warn(err);
    return '';
  }
}

function text_(t) {
  return { type: 'text', text: String(t).slice(0, 5000) };
}

/**
 * 今月のメッセージ通数（無料枠）と、グループの人数。グループに送ると人数分の通数を使う。
 * 10分だけ覚えておく。取れなかった値は null
 */
function pushQuota_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('pushQuota');
  if (hit) return JSON.parse(hit);
  const get = (url) => {
    try { return JSON.parse(lineFetch_(url, 'get').getContentText()); } catch (err) { console.warn(err); return null; }
  };
  const quota = get(LINE_API + '/message/quota');
  const used = get(LINE_API + '/message/quota/consumption');
  const groupId = prop_('GROUP_ID');
  const members = groupId ? get(LINE_API + '/group/' + groupId + '/members/count') : null;
  const limit = quota && quota.type === 'limited' ? Number(quota.value) : null;
  const out = {
    limit: limit,
    used: used ? Number(used.totalUsage) : null,
    remaining: limit !== null && used ? Math.max(0, limit - Number(used.totalUsage)) : null,
    members: members ? Number(members.count) : null,
  };
  cache.put('pushQuota', JSON.stringify(out), 600);
  return out;
}

// ===== Login.gs =====
/**
 * ポータルのログイン（LINEログイン）と、LINEグループのメンバー確認。
 *
 * 流れ：
 *   1. グループに貼った共通のリンク（Webアプリの URL）を開く
 *   2. 「LINEでログイン」→ LINE の画面で許可（LINEアプリ内ならほぼ自動）
 *   3. LINE から ?code=...&state=... 付きでこの Webアプリに戻ってくる
 *   4. code を ID トークンに替えて LINE のユーザー ID を確かめ、
 *      Bot が入っているクラブのグループのメンバーかどうかを Messaging API で確認する
 *   5. メンバーなら、その人用のキーを発行してポータルを表示する
 *
 * スクリプト プロパティ：
 *   LINE_LOGIN_CHANNEL_ID / LINE_LOGIN_CHANNEL_SECRET … LINE ログインのチャネル（Messaging API と同じプロバイダーに作る）
 */
const LINE_AUTH_URL = 'https://access.line.me/oauth2/v2.1/authorize';
const LINE_TOKEN_URL = 'https://api.line.me/oauth2/v2.1/token';
const LINE_VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';

/**
 * LINE ログイン画面への URL。state は使い捨てで10分だけ有効。
 * redirectUri はログイン後に戻る画面（GitHub Pages か、Apps Script のウェブアプリ）。
 */
function loginUrl_(redirectUri) {
  const state = randomKey_();
  CacheService.getScriptCache().put('login:' + state, redirectUri, 600);
  return LINE_AUTH_URL + '?' + buildQuery_({
    response_type: 'code',
    client_id: requireProp_('LINE_LOGIN_CHANNEL_ID'),
    redirect_uri: redirectUri,
    state: state,
    scope: 'profile openid',
  });
}

function postForm_(url, form) {
  const res = UrlFetchApp.fetch(url, { method: 'post', payload: form, muteHttpExceptions: true });
  const code = res.getResponseCode();
  const body = JSON.parse(res.getContentText() || '{}');
  if (code >= 300) throw new Error('LINEログインに失敗しました（' + code + ' ' + (body.error_description || body.error || '') + '）');
  return body;
}

/**
 * LINE ログインから戻ってきたときの処理。
 * @return {{key: string}|{error: string}}
 */
function handleLoginCallback_(code, state) {
  const cache = CacheService.getScriptCache();
  const redirectUri = state ? cache.get('login:' + state) : null;
  if (!redirectUri) return { error: 'ログインの有効期限が切れました。もう一度「LINEでログイン」を押してください。' };
  cache.remove('login:' + state);
  let profile;
  try {
    const token = postForm_(LINE_TOKEN_URL, {
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: redirectUri,
      client_id: requireProp_('LINE_LOGIN_CHANNEL_ID'),
      client_secret: requireProp_('LINE_LOGIN_CHANNEL_SECRET'),
    });
    profile = postForm_(LINE_VERIFY_URL, { id_token: token.id_token, client_id: requireProp_('LINE_LOGIN_CHANNEL_ID') });
  } catch (err) {
    console.error(err);
    return { error: 'LINEログインに失敗しました。もう一度お試しください。' };
  }
  const userId = profile.sub;
  if (!userId) return { error: 'LINEのユーザーを確認できませんでした。' };
  if (!isGroupMember_(userId)) {
    return { error: CONFIG.CLUB_NAME + 'のLINEグループのメンバーだけが見られるページです。グループに入っているLINEアカウントでログインしてください。' };
  }
  const key = portalKeyFor_(userId, profile.name || '', false);
  markMemberChecked_(userId);
  return { key: key };
}

/** Bot が入っているクラブのグループに、この人がいるか */
function isGroupMember_(userId) {
  const groupId = requireProp_('GROUP_ID');
  const res = UrlFetchApp.fetch(LINE_API + '/group/' + groupId + '/member/' + userId, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + requireProp_('LINE_CHANNEL_ACCESS_TOKEN') },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 200) return true;
  if (code === 404) return false;
  throw new Error('グループのメンバー確認に失敗しました（' + code + '）');
}

/** Botが使っているグループの名前と人数（役員ページに出す）。1時間おぼえる */
function groupInfo_() {
  const id = prop_('GROUP_ID');
  if (!id) return { name: '', count: 0, next: prop_('NEXT_GROUP') === '1' };
  const cache = CacheService.getScriptCache();
  const hit = cache.get('grpinfo');
  let info = hit ? JSON.parse(hit) : null;
  if (!info) {
    info = { name: '', count: 0 };
    try { info.name = JSON.parse(lineFetch_(LINE_API + '/group/' + id + '/summary', 'get').getContentText()).groupName || ''; } catch (e) { console.warn(e); }
    try { info.count = JSON.parse(lineFetch_(LINE_API + '/group/' + id + '/members/count', 'get').getContentText()).count || 0; } catch (e) { console.warn(e); }
    cache.put('grpinfo', JSON.stringify(info), 3600);
  }
  info.next = prop_('NEXT_GROUP') === '1';
  return info;
}

/** 管理者だけ：次にBotを招待したグループを、クラブのグループに切りかえる（cancel で取り消し） */
function switchGroupAction_(ctx, p) {
  if (!ctx.owner) throw new Error('この操作は管理者だけができます。');
  if (p.cancel) { PropertiesService.getScriptProperties().deleteProperty('NEXT_GROUP'); return '切りかえを取り消しました'; }
  setProp_('NEXT_GROUP', '1');
  return '切りかえの準備をしました。新しいグループにBotを招待すると、そのグループに切りかわります';
}

function markMemberChecked_(userId) {
  withLock_(() => {
    const f = findFamily_(userId);
    if (!f) return;
    f['グループ確認'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
  });
}

/**
 * ポータルを使うたびに、ときどきグループのメンバーかを確かめ直す。
 * グループを抜けた人は使えなくなる。確認に失敗したとき（LINE 側の一時的なエラー）は通す。
 */
function ensureMember_(family) {
  if (isTestUser_(family.userId)) return; // テスト家族（親A〜E）は LINE に聞かない
  const last = family['グループ確認'] ? new Date(family['グループ確認'].replace(' ', 'T') + '+09:00').getTime() : 0;
  if (Date.now() - last < CONFIG.MEMBER_RECHECK_HOURS * 3600000) return;
  let member;
  try {
    member = isGroupMember_(family.userId);
  } catch (err) {
    console.warn(err);
    return;
  }
  if (!member) throw new Error(CONFIG.CLUB_NAME + 'のLINEグループのメンバーではないため、ポータルを使えません。');
  markMemberChecked_(family.userId);
}

/** グループのメンバーにだけ出す共通のリンク */
function portalUrl_() {
  return CONFIG.PORTAL_URL || ScriptApp.getService().getUrl();
}

// ---- PCでのログイン（スマホに出した番号で入る） ----

/**
 * スマホでログインしている人が、PCで使うための番号（6けた・5分・1回だけ）を出す。
 * PCで番号を入れると、その人としてログインできる（パスワードは使わない）
 */
function pcCodeAction_(ctx) {
  const cache = CacheService.getScriptCache();
  let code = '';
  for (let i = 0; i < 5 && !code; i++) {
    const c = String(100000 + (parseInt(randomKey_().slice(0, 8), 16) % 900000));
    if (!cache.get('pc:' + c)) code = c;
  }
  if (!code) throw new Error('もう一度お試しください。');
  cache.put('pc:' + code, ctx.userId, 300);
  return { code: code, minutes: 5 };
}

/** PCで番号を入れたとき。まちがいが続いたら、しばらく受け付けない（当てずっぽうを防ぐ） */
function codeLogin_(code) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pcFails') || 0);
  if (fails >= 20) throw new Error('番号のまちがいが続いたので、10分ほど待ってからお試しください。');
  const c = toHalfWidth_(code).replace(/\D/g, '');
  const userId = c.length === 6 ? cache.get('pc:' + c) : null;
  if (!userId) {
    cache.put('pcFails', String(fails + 1), 600);
    throw new Error('番号がちがうか、期限（5分）が切れています。スマホでもう一度番号を出してください。');
  }
  cache.remove('pc:' + c);
  const f = findFamily_(userId);
  if (!f) throw new Error('ログインできませんでした。');
  ensureMember_(f);
  return { key: portalKeyFor_(userId, '', false) };
}

// ===== Main.gs =====
/**
 * ポータルの画面を返す。
 * LINE ログインから戻ってきたとき（?code=）は、グループのメンバーか確かめてからキーを渡す。
 * それ以外は、ブラウザに保存したキーで開くか、ログインボタンを出す。
 */
function doGet(e) {
  resetMemo_();
  const p = (e && e.parameter) || {};
  if (p.dl) return docDownloadPage_(String(p.dl));
  let key = '';
  let error = '';
  if (p.code) {
    const r = handleLoginCallback_(p.code, p.state);
    key = r.key || '';
    error = r.error || '';
  } else if (p.error) {
    error = 'LINEログインがキャンセルされました。';
  }
  const t = HtmlService.createTemplateFromFile('Portal');
  t.key = key;
  t.error = error;
  t.login = loginUrl_(ScriptApp.getService().getUrl());
  t.apiUrl = '';
  t.build = '';
  t.server = '';
  t.lite = false; // Apps Script の画面は全部入り（役員の画面もふくむ）
  t.home = ScriptApp.getService().getUrl();
  t.club = CONFIG.CLUB_NAME;
  return t.evaluate()
    .setTitle(CONFIG.CLUB_NAME + ' ポータル')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/**
 * POST を受け取る。
 *   ?token=… 付き … LINE からの Webhook。Apps Script ではリクエストヘッダー（署名）を読めないため、
 *                    Webhook URL に付けた token が一致するリクエストだけを処理する
 *   token なし   … GitHub Pages のポータル画面からの操作（apiPost_）
 */
function doPost(e) {
  resetMemo_();
  const p = (e && e.parameter) || {};
  if (p.token === undefined) return apiPost_(e);
  if (p.token !== prop_('WEBHOOK_TOKEN')) return ok_();
  const body = JSON.parse(e.postData.contents);
  const t0 = Date.now();
  (body.events || []).forEach((ev) => {
    try {
      if (isDuplicate_(ev)) return;
      handleEvent_(ev);
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
    }
  });
  if ((body.events || []).length) console.log('Bot: ' + (body.events || []).map((x) => x.type).join(',') + ' ' + (Date.now() - t0) + 'ms');
  return ok_();
}

function ok_() {
  return ContentService.createTextOutput('OK');
}

/**
 * GitHub Pages のポータル画面からの操作。本文は {action, key, payload} の JSON。
 * 返事は {ok: …} か {error: '…'}。
 */
function apiPost_(e) {
  let out;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'loginUrl') {
      out = { ok: { url: loginUrl_(portalUrl_()) } };
    } else if (body.action === 'login') {
      const r = handleLoginCallback_(String((body.payload || {}).code || ''), String((body.payload || {}).state || ''));
      out = r.key ? { ok: { key: r.key } } : { error: r.error };
    } else if (body.action === 'codeLogin') {
      out = { ok: codeLogin_(String((body.payload || {}).code || '')) };
    } else {
      out = { ok: api(body.key, body.action, body.payload) };
    }
  } catch (err) {
    out = { error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** LINE の再送で同じイベントを二重に処理しないようにする */
function isDuplicate_(ev) {
  if (!ev.webhookEventId) return false;
  const cache = CacheService.getScriptCache();
  if (cache.get(ev.webhookEventId)) return true;
  cache.put(ev.webhookEventId, '1', 3600);
  return false;
}

function handleEvent_(ev) {
  const source = ev.source || {};

  if (ev.type === 'join') {
    if (source.type === 'group') {
      // 最初に招待されたグループ（または管理者が「切りかえ」を押したあとに招待されたグループ）を、クラブのグループにする
      const cur = prop_('GROUP_ID');
      if (!cur || prop_('NEXT_GROUP') === '1') {
        setProp_('GROUP_ID', source.groupId);
        PropertiesService.getScriptProperties().deleteProperty('NEXT_GROUP');
        CacheService.getScriptCache().remove('grpinfo');
        reply_(ev.replyToken, [text_('招待ありがとうございます！' + CONFIG.CLUB_NAME + 'のBotです。\nこのグループのメンバーが、ポータルとBotを使えるようになりました。\n使い方は、Botを友だち追加して、1対1のトークで「ヘルプ」と送ってください。')]);
      } else if (cur !== source.groupId) {
        reply_(ev.replyToken, [text_(CONFIG.CLUB_NAME + 'のBotは、登録済みのグループだけで動きます。このグループでは反応しません。')]);
      }
    }
    return;
  }
  if (ev.type === 'follow') {
    reply_(ev.replyToken, [text_('友だち追加ありがとうございます！\nはじめに、ポータルの「わが家」でお子さんを登録してください。\n' + portalUrl_()), helpBubble_()]);
    return;
  }

  // 登録済みのグループ以外のグループからは反応しない（1対1のトークはOK）
  const groupId = prop_('GROUP_ID');
  if (source.type === 'group' && groupId && source.groupId !== groupId) return;
  if (source.type === 'room') return;
  if (!source.userId) return;

  if (ev.type === 'postback') { startLoading_(ev); prefetchTables_(); return handlePostback_(ev); }
  if (ev.type === 'message' && ev.message.type === 'text') {
    if (source.type === 'user' && parseCommand_(ev.message.text)) { startLoading_(ev); prefetchTables_(); }
    return handleText_(ev);
  }
  if (ev.type === 'message' && ev.message.type === 'image' && source.type === 'group') return handleImage_(ev);
}

/** 毎日トリガーで実行：カレンダーの予定を取り込む */
/** 15分ごとのトリガー：Googleカレンダーと予定入力シートを読み直す（ポータルを開くときに待たせないため） */
function syncJob() {
  resetMemo_();
  importScheduleSafely_();
  syncCalendar_();
  try { stravaSyncAll_(); } catch (err) { console.warn('Strava: ' + err); }
}

function dailyJob() {
  resetMemo_();
  importScheduleSafely_();
  syncCalendar_();
}

/**
 * Webアプリからは google.script.run で公開関数を呼べてしまうので、
 * 管理用の関数はスクリプトの持ち主（クラブ共用アカウント）がエディタから実行したときだけ動かす。
 */
function requireOwner_() {
  const active = Session.getActiveUser().getEmail();
  if (!active || active !== Session.getEffectiveUser().getEmail()) {
    throw new Error('この関数は、スクリプトの持ち主がエディタから実行してください');
  }
}

/**
 * 最初に1回だけ手動で実行する。
 * スプレッドシート・写真フォルダ・Webhook 用トークン・毎日のトリガーを用意する。
 */
function setup() {
  requireOwner_();
  requireProp_('LINE_CHANNEL_ACCESS_TOKEN');
  requireProp_('CALENDAR_ID');

  if (!prop_('SPREADSHEET_ID')) {
    setProp_('SPREADSHEET_ID', SpreadsheetApp.create(CONFIG.CLUB_NAME + ' ポータル データ').getId());
  }
  Object.keys(SHEETS).forEach((k) => sheet_(SHEETS[k]));
  const defaultSheet = ss_().getSheetByName('シート1') || ss_().getSheetByName('Sheet1');
  if (defaultSheet && ss_().getSheets().length > 1) ss_().deleteSheet(defaultSheet);
  decorateSheets_();

  if (!prop_('PHOTO_FOLDER_ID')) {
    setProp_('PHOTO_FOLDER_ID', DriveApp.createFolder(CONFIG.CLUB_NAME + ' 写真').getId());
  }
  if (!prop_('WEBHOOK_TOKEN')) {
    setProp_('WEBHOOK_TOKEN', Utilities.getUuid().replace(/-/g, ''));
  }

  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'dailyJob')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(CONFIG.DAILY_HOUR).create();
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncJob')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncJob').timeBased().everyMinutes(15).create();

  // スプレッドシートの「予定入力」シートを書きかえたら、すぐカレンダーに入れる
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'onScheduleSheetEdit')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onScheduleSheetEdit').forSpreadsheet(ss_()).onEdit().create();

  syncCalendar_();

  console.log('スプレッドシート: ' + ss_().getUrl());
  console.log('写真フォルダ: ' + photoFolderUrl_());
  console.log('Webhook URL: <ウェブアプリのURL>?token=' + prop_('WEBHOOK_TOKEN'));
  console.log('管理者の番号: ' + ownerCode_() + '（ポータルの「わが家」→「管理者になる」に入れると、その人が管理者になります。人に教えないでください）');
}

/** 管理者の番号をログに出す（setup をしなくても見られる） */
function showOwnerCode() {
  requireOwner_();
  console.log('管理者の番号: ' + ownerCode_());
}

/** 動作確認用：カレンダーをすぐ同期する */
function syncNow() {
  syncCalendar_();
  console.log('同期しました');
}

// ===== Money.gs =====
/**
 * 会計係：年度（4月はじまり）の予算と実績、集金の催促した日の記録（催促は手作業。LINEでは送らない）。
 * 実績は「会計」の記録（科目つき）と、集金で受け取った分（集金の名前＝科目）から数える
 */

function fyStart_(date) {
  const y = Number(String(date).slice(0, 4)), m = Number(String(date).slice(5, 7));
  return (m >= 4 ? y : y - 1) + '-04-01';
}

function budgetFor_(ctx) {
  if (!ctx.admin) return [];
  return readRows_(SHEETS.BUDGET).filter((x) => x.id).map((x) => ({ id: x.id, fy: Number(x['年度']) || 0, kind: x['区分'] === '収入' ? '収入' : '支出', cat: x['科目'], amount: Number(x['金額']) || 0, memo: x['メモ'] || '' }));
}

/** 予算の行を入れる・直す・消す（年度・区分・科目・金額） */
function saveBudgetAction_(ctx, p) {
  if (p.remove) {
    withLock_(() => { const row = readRows_(SHEETS.BUDGET).find((x) => x.id && x.id === p.id); if (row) clearRow_(SHEETS.BUDGET, row); });
    return '予算の行を消しました';
  }
  const fy = Number(p.fy) || Number(fyStart_(today_()).slice(0, 4));
  const kind = p.kind === '収入' ? '収入' : '支出';
  const cat = String(p.cat || '').trim().slice(0, 30);
  if (!cat) throw new Error('科目を入れてください（例：年会費、大会参加費）。');
  const amount = Number(toHalfWidth_(String(p.amount || '')).replace(/[^0-9]/g, '')) || 0;
  withLock_(() => {
    const rows = readRows_(SHEETS.BUDGET);
    const row = (p.id && rows.find((x) => x.id === p.id)) || rows.find((x) => x.id && Number(x['年度']) === fy && x['区分'] === kind && x['科目'] === cat);
    const data = { '年度': String(fy), '区分': kind, '科目': cat, '金額': String(amount), 'メモ': String(p.memo || '').slice(0, 100), '更新者': ctx.name, '日時': now_() };
    if (row) updateRow_(SHEETS.BUDGET, Object.assign(row, data));
    else appendRow_(SHEETS.BUDGET, Object.assign({ id: randomKey_().slice(0, 10) }, data));
  });
  return fy + '年度の予算「' + cat + '」を保存しました';
}

/** 集金の催促は手作業（LINEでは送らない）。役員が催促したら、その日を記録だけする */
function feeRemindAction_(ctx, p) {
  withLock_(() => {
    const fee = readRows_(SHEETS.FEES).find((x) => x.id && x.id === p.id);
    if (!fee) throw new Error('集金が見つかりません。');
    fee['催促'] = p.clear ? '' : today_();
    updateRow_(SHEETS.FEES, fee);
  });
  return p.clear ? '催促した日の記録を消しました' : '「' + formatDate_(today_()) + 'に催促した」と記録しました';
}

// ===== Notice.gs =====
/**
 * グループに流れた「練習の変更の連絡」を拾って、その日の練習に結びつけて残す（Botは返事をしない）。
 *   例：「次の木曜日の練習について連絡です。16時50分から競技場で練習します」
 *       「明日の練習は雨のため中止です」
 * ポータルの練習のページとBotの「今日」「予定」「新着」に出し、役員がボタン1つで予定（カレンダー）に反映できる。
 * カレンダーを勝手には書きかえない。
 */

const WEEKDAY_CHARS = '日月火水木金土';

/**
 * 変更の連絡かどうかを読み取る。ちがえば null
 * @return {{date: string, start: string, end: string, place: string, cancel: boolean}|null}
 */
function parseScheduleNotice_(text, today) {
  const t = toHalfWidth_(text || '').replace(/\s+/g, ' ');
  if (!/練習|れんしゅう/.test(t)) return null;
  const date = noticeDate_(t, today);
  if (!date) return null;
  const cancel = /中止|練習(?:は|も)?(?:なし|ありません|お休み(?:です|にします|になります))/.test(t);
  const times = [];
  const re = /(\d{1,2})(?:時(?:(\d{1,2})分|半)?|:(\d{2}))/g;
  let m;
  while ((m = re.exec(t))) {
    let h = +m[1];
    const mi = m[2] ? +m[2] : m[3] ? +m[3] : /半/.test(m[0]) ? 30 : 0;
    if (h < 9) h += 12; // 「5時から」は夕方
    if (h <= 23 && mi <= 59) times.push(('0' + h).slice(-2) + ':' + ('0' + mi).slice(-2));
  }
  const pm = t.match(/(?:場所[はは:：]?\s*)([^\s、。]{2,15})/) || t.match(/([^\s、。]{2,15}?)(?:で|にて)(?:の)?(?:練習|集合|行い|やり|実施|します)/) || t.match(/([^\s、。]{2,15}?)に(?:集合|変更)/);
  let place = pm ? pm[1].replace(/^.*(?:から|は|、)/, '').replace(/^(?:の|で)/, '') : '';
  if (/^(?:今日|明日|次|練習|こちら|現地|いつも)/.test(place) || /\d/.test(place)) place = '';
  if (!cancel && !times.length && !place) return null;
  // 終わりの時刻は「16時〜18時」「16時から18時まで」のように幅で書かれたときだけ（「15時30分頃に連絡」などは使わない）
  const T = '(\\d{1,2})(?:時(?:(\\d{1,2})分|半)?|:(\\d{2}))';
  const rg = t.match(new RegExp(T + '\\s*(?:〜|~|-|－|ー|から)\\s*' + T + '(?:まで)?'));
  let end = '';
  if (rg && times.length >= 2) {
    const hm = (h, a, b, half) => { let x = +h; if (x < 9) x += 12; return ('0' + x).slice(-2) + ':' + ('0' + (a ? +a : b ? +b : half ? 30 : 0)).slice(-2); };
    const s0 = hm(rg[1], rg[2], rg[3], /^\d{1,2}時半/.test(rg[0])), e0 = hm(rg[4], rg[5], rg[6], /半(?:まで)?$/.test(rg[0]));
    if (s0 === times[0] && e0 > s0) end = e0;
  }
  return { date: date, start: cancel ? '' : times[0] || '', end: cancel ? '' : end, place: cancel ? '' : place, cancel: cancel };
}

/** 「今日」「明日」「あさって」「次の木曜日」「木曜」「10/23」「10月23日」「23日」を日付にする */
function noticeDate_(t, today) {
  if (/今日|本日/.test(t)) return today;
  if (/明日|あした/.test(t)) return addDays_(today, 1);
  if (/あさって|明後日/.test(t)) return addDays_(today, 2);
  let m = t.match(/(\d{1,2})[\/月](\d{1,2})日?/);
  if (m) return parseDateCell_(m[1] + '/' + m[2]);
  m = t.match(/(次の|来週の?|今週の?)?([日月火水木金土])曜/);
  if (m) {
    const want = WEEKDAY_CHARS.indexOf(m[2]);
    const now = new Date(today + 'T00:00:00Z').getUTCDay();
    if (/来週/.test(m[1] || '')) {
      const toMonday = (8 - now) % 7 || 7;
      return addDays_(today, toMonday + (want + 6) % 7);
    }
    let n = (want - now + 7) % 7;
    if (n === 0 && m[1]) n = 7;
    return addDays_(today, n);
  }
  m = t.match(/(\d{1,2})日(?:\(.\)|（.）)?の/);
  if (m) {
    const d = +m[1];
    let mo = +today.slice(5, 7);
    if (d < +today.slice(8, 10)) mo = mo % 12 + 1;
    return parseDateCell_(mo + '/' + d);
  }
  return '';
}

/** グループのメッセージが練習の変更の連絡なら、「コメント」シートに「変更連絡」として残す */
function recordScheduleNotice_(ev) {
  const text = String(ev.message.text || '');
  const today = fmt_(new Date(ev.timestamp), 'yyyy-MM-dd');
  const p = parseScheduleNotice_(text, today);
  if (!p) return false;
  const target = readRows_(SHEETS.EVENTS).find((e) => e['日付'] === p.date && e['状態'] !== '中止' && (e['種別'] || guessType_(e['タイトル'])) === '練習');
  withLock_(() => {
    appendRow_(SHEETS.COMMENTS, {
      id: randomKey_().slice(0, 10), eventKey: target ? target.eventKey : '', '種類': '変更連絡', '本文': text.slice(0, 1000), '場所': p.place,
      '公開': '全員', '写真ID': '', userId: ev.source.userId, '表示名': getDisplayName_(ev.source), '日時': now_(), '提案': JSON.stringify(p),
    });
  });
  return true;
}

/** 変更連絡の内容で、予定（カレンダー）を直す・中止にする・ない日なら練習をつくる（役員） */
function applyNoticeAction_(ctx, p) {
  const row = readRows_(SHEETS.COMMENTS).find((x) => x.id && x.id === p.id && x['種類'] === '変更連絡');
  if (!row) throw new Error('変更連絡が見つかりません。');
  let s;
  try { s = JSON.parse(row['提案'] || '{}'); } catch (err) { s = {}; }
  if (p.start !== undefined) s.start = parseTimeCell_(p.start) || '';
  if (p.end !== undefined) s.end = parseTimeCell_(p.end) || '';
  if (p.place !== undefined) s.place = String(p.place || '').trim().slice(0, 80);
  const ev = row.eventKey ? findEvent_(row.eventKey) : null;
  let msg;
  if (s.cancel) {
    if (!ev) throw new Error('この日の練習は、もともと予定に入っていません。');
    msg = cancelEventAction_(ctx, { key: ev.eventKey });
  } else if (ev) {
    const len = ev['開始'] && ev['終了'] && ev['開始'] !== '終日' ? toMin_(ev['終了']) - toMin_(ev['開始']) : 90;
    const start = s.start || (ev['開始'] === '終日' ? '' : ev['開始']);
    const end = s.end || (s.start ? minToHm_(toMin_(s.start) + len) : ev['終了']);
    msg = editEventAction_(ctx, { key: ev.eventKey, date: ev['日付'], start: start, end: end, title: ev['タイトル'], place: s.place || ev['場所'] });
  } else {
    if (!s.start) throw new Error('時刻が分からないので、ポータルの「練習の予定をつくる」から入れてください。');
    msg = savePracticesAction_(ctx, { dates: [s.date], start: s.start, end: s.end || minToHm_(toMin_(s.start) + 90), title: '練習', place: s.place });
  }
  withLock_(() => {
    const r = readRows_(SHEETS.COMMENTS).find((x) => x.id === p.id);
    if (!r) return;
    if (!r.eventKey) {
      const made = readRows_(SHEETS.EVENTS).find((e) => e['日付'] === s.date && e['状態'] !== '中止');
      if (made) r.eventKey = made.eventKey;
    }
    r['対策'] = '予定に反映しました';
    r['対策者'] = ctx.name;
    r['対策日時'] = now_();
    updateRow_(SHEETS.COMMENTS, r);
  });
  return msg;
}

function minToHm_(n) {
  return ('0' + Math.floor(n / 60)).slice(-2) + ':' + ('0' + (n % 60)).slice(-2);
}

// ---- 大会の陣地（場所取り・集合場所） ----

const JINCHI_PATTERN = /場所(?:を)?(?:取|と)り|場所取り|陣地/;

/** その日の大会（練習でない予定） */
function raceOn_(date) {
  const races = {};
  readRows_(SHEETS.RACES).forEach((r) => (races[r.eventKey] = true));
  return readRows_(SHEETS.EVENTS).find((e) => e['日付'] === date && e['状態'] !== '中止' && (races[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習')) || null;
}

/** 大会の日に「本部の右側の階段に場所を取りました」などと送られたら、陣地として残す */
function recordJinchi_(ev) {
  const text = String(ev.message.text || '');
  if (!JINCHI_PATTERN.test(text)) return false;
  const race = raceOn_(fmt_(new Date(ev.timestamp), 'yyyy-MM-dd'));
  if (!race) return false;
  const ctx = { name: getDisplayName_(ev.source) || '保護者' };
  upsertTask_(ctx, race.eventKey, '陣地', '', (t) => { t['メモ'] = text.slice(0, 300); t['状態'] = '済'; });
  logHistory_(race.eventKey, ctx, '陣地：' + text.slice(0, 40));
  return true;
}

/** 陣地を書いた人が、そのあと20分以内にグループに送った写真は、陣地の写真にする */
function attachJinchiPhoto_(displayName, fileId, posted) {
  if (!displayName || !fileId) return;
  const date = fmt_(posted, 'yyyy-MM-dd');
  const t = readRows_(SHEETS.TASKS).find((x) => x.id && x['種類'] === '陣地' && x['更新者'] === displayName && String(x['日時']).slice(0, 10) === date &&
    Math.abs(posted.getTime() - new Date(String(x['日時']).replace(' ', 'T') + '+09:00').getTime()) <= 20 * 60000);
  if (!t) return;
  withLock_(() => {
    const row = readRows_(SHEETS.TASKS).find((x) => x.id === t.id);
    row['写真ID'] = splitNames_(row['写真ID']).concat([fileId]).join(',');
    updateRow_(SHEETS.TASKS, row);
  });
}

// ===== Photos.gs =====
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

function photoRoot_() {
  return DriveApp.getFolderById(requireProp_('PHOTO_FOLDER_ID'));
}

function subfolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** フォルダ名に使えない文字を除く */
function safeName_(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
}

/**
 * グループに投稿された写真をドライブに保存する。
 * 直近の予定（大会・練習）ごとのフォルダに分け、なければ日付のフォルダに入れる。
 */
function handleImage_(ev) {
  if (!CONFIG.SAVE_ALL_PHOTOS) return;
  // 外部 URL の画像（LINE 以外の配信元）は対象外
  if (ev.message.contentProvider && ev.message.contentProvider.type !== 'line') return;

  const posted = new Date(ev.timestamp);
  const date = fmt_(posted, 'yyyy-MM-dd');
  const event = recentEvent_(date, CONFIG.PHOTO_EVENT_LOOKBACK_DAYS);
  const folderName = event ? event['日付'] + ' ' + safeName_(event['タイトル']) : date;
  const folder = subfolder_(photoRoot_(), folderName);

  const displayName = getDisplayName_(ev.source);
  const blob = getMessageContent_(ev.message.id);
  const ext = EXTENSIONS[blob.getContentType()] || 'jpg';
  const fileName = fmt_(posted, 'yyyyMMdd_HHmmss') + '_' + (safeName_(displayName) || 'photo') + '_' + ev.message.id + '.' + ext;
  const file = folder.createFile(blob.setName(fileName));

  appendRow_(SHEETS.PHOTOS, {
    '日時': fmt_(posted, 'yyyy-MM-dd HH:mm:ss'),
    eventKey: event ? event.eventKey : '',
    '予定': event ? event['タイトル'] : '',
    userId: ev.source.userId,
    '表示名': displayName,
    'ファイル名': fileName,
    URL: file.getUrl(),
    'ファイルID': file.getId(),
    '種類': 'LINE',
  });
  attachJinchiPhoto_(displayName, file.getId(), posted);
}

/** 写真フォルダのURL（ドライブに問い合わせず、IDから作る） */
function photoFolderUrl_() {
  return 'https://drive.google.com/drive/folders/' + requireProp_('PHOTO_FOLDER_ID');
}

// ===== Portal.gs =====
/**
 * ポータル（Webアプリ）のサーバー側。
 * 画面からは google.script.run.api(key, action, payload) だけを呼ぶ。
 * key は LINE ログイン（Login.gs）でグループのメンバーと確認できた人に発行するキー。
 */
function api(key, action, payload) {
  resetMemo_();
  const t0 = Date.now();
  prefetchTables_();
  const family = findFamilyByKey_(key);
  if (!family) throw new Error('ログインが切れました。もう一度「LINEでログイン」を押してください。');
  ensureMember_(family);
  const handler = API_ACTIONS[action];
  if (!handler) throw new Error('不明な操作です: ' + action);
  if (handler.admin && !isAdmin_(family)) throw new Error('この操作は役員だけができます。');
  const ctx = { family: family, userId: family.userId, famId: famIdOf_(family), name: family['表示名'] || '保護者', admin: isAdmin_(family), coach: isCoach_(family), owner: isOwner_(family) };
  const message = handler.run(ctx, payload || {});
  // 写真などは、画面の状態ではなく結果だけを返す
  if (handler.raw) return message;
  // 家族をまとめた・外れた、コーチになったときなどは、その場で画面に反映する
  const fresh = findFamily_(ctx.userId);
  if (fresh) { ctx.famId = famIdOf_(fresh); ctx.coach = isCoach_(fresh); ctx.admin = isAdmin_(fresh); ctx.owner = isOwner_(fresh); }
  const t1 = Date.now();
  prefetchTables_(); // 書きかえた表だけ読み直し、ほかは覚えている分をまとめて
  // 画面のデータ：表の版（どれか書きかわると変わる）・人・日付が同じなら、前に作った分をそのまま使う
  const sKey = stateCacheKey_(ctx);
  const cache = CacheService.getScriptCache();
  if (sKey) {
    let hit = null;
    try { hit = cache.get(sKey); } catch (e) { /* なければ作る */ }
    if (hit) {
      const st0 = JSON.parse(hit);
      if (message) st0.message = message;
      console.log('api ' + action + '：操作 ' + (t1 - t0) + 'ms・画面（おぼえていた分） ' + (Date.now() - t1) + 'ms');
      return st0;
    }
  }
  const state = buildState_(ctx);
  if (sKey) { try { const js = JSON.stringify(state); if (js.length < 95000) cache.put(sKey, js, 600); } catch (e) { /* 大きすぎるときは覚えない */ } }
  if (message) state.message = message;
  console.log('api ' + action + '：操作 ' + (t1 - t0) + 'ms・画面 ' + (Date.now() - t1) + 'ms');
  return state;
}

/** まとめて保存：画面でためた ✓（当番・エントリー・支払い）を一度に書いて、画面のデータは1回だけ作る */
const BATCHABLE_ = ['setDuty', 'saveEntry', 'setPaid', 'setFeePaid'];
function batchAction_(ctx, p) {
  const ops = (p.ops || []).slice(0, 300), ng = [];
  let ok = 0;
  ops.forEach((o) => {
    const h = BATCHABLE_.indexOf(o && o.a) >= 0 ? API_ACTIONS[o.a] : null;
    if (!h) return ng.push('まとめて保存できない操作です');
    if (h.admin && !ctx.admin) return ng.push('役員だけができる操作です');
    try { h.run(ctx, o.p || {}); ok++; } catch (e) { ng.push(String(e.message || e).replace(/^Error:\s*/, '')); }
  });
  return ng.length ? (ok ? ok + '件は保存しました。' : '') + '保存できなかったもの ' + ng.length + '件：' + ng.filter((x, i, a) => a.indexOf(x) === i).slice(0, 3).join('／') : '';
}

/** 画面のデータを覚えておくときの名前。表の版（TV_*）・サーバーの版・人・今日が同じなら同じ名前 */
function stateCacheKey_(ctx) {
  if (!tableCacheOn_()) return '';
  const props = PropertiesService.getScriptProperties().getProperties();
  const tv = Object.keys(props).filter((k) => /^TV_/.test(k)).sort().map((k) => k + '=' + props[k]).join('&');
  const raw = [SERVER_VERSION, ctx.userId, ctx.famId, ctx.admin, ctx.coach, today_(), tv].join('|');
  return 'st:' + Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw, Utilities.Charset.UTF_8).map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

const API_ACTIONS = {
  bootstrap: { run: () => { syncIfStale_(); } },
  refresh: { run: () => { invalidateAllTables_(); importScheduleSafely_(); syncCalendar_(); } },
  saveChildren: { run: saveChildrenAction_ },
  inviteFamily: { raw: true, run: inviteFamilyAction_ },
  pcCode: { raw: true, run: pcCodeAction_ },
  joinFamily: { run: joinFamilyAction_ },
  leaveFamily: { run: (ctx) => { leaveFamily_(ctx.userId); return '家族のまとまりから外れました'; } },
  setNotify: { admin: true, run: setNotifyAction_ },
  setAdmin: { admin: true, run: setAdminAction_ },
  setDuty: { admin: true, run: setDutyAction_ },
  saveBudget: { admin: true, run: saveBudgetAction_ },
  setDutyOrder: { admin: true, run: setDutyOrderAction_ },
  groupInfo: { admin: true, raw: true, run: () => groupInfo_() },
  switchGroup: { admin: true, run: switchGroupAction_ },
  feeRemind: { admin: true, run: feeRemindAction_ },
  swapRequest: { run: swapRequestAction_ },
  swapVolunteer: { run: swapVolunteerAction_ },
  swapCancel: { run: swapCancelAction_ },
  batch: { run: (ctx, p) => batchAction_(ctx, p) },
  importDuties: { admin: true, run: importDutiesAction_ },
  autoDuty: { admin: true, run: autoDutyAction_ },
  saveTimetable: { run: saveTimetableAction_ },
  removeEventRace: { run: removeEventRaceAction_ },
  saveTimetablePlan: { run: saveTimetablePlanAction_ },
  saveTimetableDraft: { run: saveTimetableDraftAction_ },
  setTask: { run: setTaskAction_ },
  uploadPhoto: { run: uploadPhotoAction_ },
  photo: { raw: true, run: photoAction_ },
  thumbs: { raw: true, run: thumbsAction_ },
  deletePhoto: { run: deletePhotoAction_ },
  savePractices: { admin: true, run: savePracticesAction_ },
  editEvent: { admin: true, run: editEventAction_ },
  bulkEditEvents: { admin: true, run: bulkEditEventsAction_ },
  cancelEvent: { admin: true, run: cancelEventAction_ },
  deleteEvent: { admin: true, run: deleteEventAction_ },
  saveResult: { run: saveResultAction_ },
  saveLedger: { run: saveLedgerAction_ },
  saveComment: { run: saveCommentAction_ },
  addDoc: { run: addDocAction_ },
  deleteDoc: { run: deleteDocAction_ },
  doc: { raw: true, run: docAction_ },
  docThumbs: { raw: true, run: docThumbsAction_ },
  docLink: { raw: true, run: docLinkAction_ },
  setDeadline: { run: setDeadlineAction_ },
  markDown: { run: markDownAction_ },
  applyNotice: { admin: true, run: applyNoticeAction_ },
  deleteComment: { run: deleteCommentAction_ },
  setMeasure: { admin: true, run: setMeasureAction_ },
  deleteLedger: { admin: true, run: deleteLedgerAction_ },
  updateLedger: { run: updateLedgerAction_ },
  ledgerPhoto: { run: ledgerPhotoAction_ },
  deleteResult: { run: deleteResultAction_ },
  addRecords: { admin: true, run: addRecordsAction_ },
  removeDuplicateRecords: { admin: true, run: removeDuplicateRecordsAction_ },
  fixPracticeKinds: { admin: true, run: fixPracticeKindsAction_ },
  saveEntry: { run: saveEntryAction_ },
  setPaid: { admin: true, run: setPaidAction_ },
  reportAbsence: { run: reportAbsenceAction_ },
  cancelAbsence: { run: cancelAbsenceAction_ },
  ackAbsence: { admin: true, run: ackAbsenceAction_ },
  saveRace: { run: saveRaceAction_ }, // 直すのはだれでも（漏れに気づいた保護者も）。新しく作るのは役員だけ
  setEventType: { admin: true, run: setEventTypeAction_ },
  saveNotice: { admin: true, run: saveNoticeAction_ },
  markRead: { raw: true, run: markReadAction_ },
  savePoll: { admin: true, run: savePollAction_ },
  closePoll: { admin: true, run: closePollAction_ },
  answerPoll: { run: answerPollAction_ },
  saveFee: { admin: true, run: saveFeeAction_ },
  closeFee: { admin: true, run: closeFeeAction_ },
  setFeePaid: { admin: true, run: setFeePaidAction_ },
  setAttend: { run: setAttendAction_ },
  saveTraining: { run: saveTrainingAction_ },
  saveGoal: { run: saveGoalAction_ },
  addVideo: { run: addVideoAction_ },
  saveRaceNote: { run: saveRaceNoteAction_ },
  testFamilies: { admin: true, run: testFamiliesAction_ },
  testLogin: { admin: true, raw: true, run: testLoginAction_ },
  deleteVideo: { run: deleteVideoAction_ },
  deleteGoal: { run: deleteGoalAction_ },
  setGoalDone: { run: setGoalDoneAction_ },
  checkGoalAction: { run: checkGoalActionAction_ },
  splitGoal: { run: splitGoalAction_ },
  setStravaKeys: { admin: true, run: setStravaKeysAction_ },
  stravaAuthUrl: { raw: true, run: stravaAuthUrlAction_ },
  appRequest: { run: appRequestAction_ },
  stravaConnect: { run: stravaConnectAction_ },
  stravaKeywords: { run: stravaKeywordsAction_ },
  stravaSync: { run: stravaSyncAction_ },
  stravaDisconnect: { run: stravaDisconnectAction_ },
  setTrainShare: { run: setTrainShareAction_ },
  addTrainComment: { run: addTrainCommentAction_ },
  deleteTrainComment: { run: deleteTrainCommentAction_ },
  markTrainRead: { raw: true, run: markTrainReadAction_ },
  setCoach: { admin: true, run: setCoachAction_ },
  requestAdmin: { run: requestAdminAction_ },
  answerAdmin: { admin: true, run: answerAdminAction_ },
  setRole: { admin: true, run: setRoleAction_ },
  saveRoster: { admin: true, run: saveRosterAction_ },
  removeRoster: { admin: true, run: removeRosterAction_ },
  graduateKid: { admin: true, run: graduateKidAction_ },
  editRecord: { run: editRecordAction_ },
  becomeOwner: { run: becomeOwnerAction_ },
  setOwner: { admin: true, run: setOwnerAction_ },
  adminCode: { admin: true, raw: true, run: adminCodeAction_ },
  deleteTraining: { run: deleteTrainingAction_ },
  saveTimes: { run: saveTimesAction_ },
  deleteNotice: { admin: true, run: deleteNoticeAction_ },
};

// ---- 画面に渡すデータ ----

function raceToObj_(r) {
  return {
    target: r['対象'] || '全員',
    fee: Number(r['参加費']) || 0,
    feeSet: String(r['参加費'] || '') !== '', // 参加費（1人）が決まったか（0円＝なし も決まった扱い）
    collectBy: r['集金締切'] || '',
    feeUnit: r['参加費の単位'] === '種目' ? '種目' : '人', // 参加費は1人いくら／1種目いくら
    deadline: r['締切'],
    meetTime: r['集合時刻'],
    meetPlace: r['集合場所'],
    races: splitNames_(r['種目']),
    items: splitNames_(r['持ち物']),
    notes: r['注意'],
    organizer: r['主催'] || '',
    applyBy: r['申込期限'] || '',
    applyHow: r['申込方法'] || '',
    payBy: r['支払期限'] || '',
    reception: r['受付'] || '',
    url: r['要項URL'] || '',
    deadlines: parseDeadlines_(r['手続き期限']),
    ttMemo: r['時刻表メモ'] || '',
    ttDraft: r['時刻表下書き'] || '',
  };
}

/** 手続きごとの締切（{ 'リレー予選': '2026-11-01 10:00', … }） */
function parseDeadlines_(s) {
  try {
    const o = JSON.parse(s || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (err) {
    return {};
  }
}

function buildState_(ctx) {
  if (mergeSameKidFamilies_()) { const f = findFamily_(ctx.userId); if (f) ctx.famId = famIdOf_(f); }
  const today = today_();
  const range = syncRange_();
  const races = {};
  readRows_(SHEETS.RACES).forEach((r) => (races[r.eventKey] = r));

  const events = readRows_(SHEETS.EVENTS)
    .filter((e) => {
      if (e['日付'] > range.last) return false;
      if (e['日付'] >= range.first) return true;
      const isRace = !!races[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習';
      return isRace && e['日付'] >= addDays_(today, -CONFIG.RACE_KEEP_DAYS);
    })
    .sort(compareEvents_)
    .map((e) => {
      const race = races[e.eventKey];
      return {
        key: e.eventKey,
        date: e['日付'],
        start: e['開始'],
        end: e['終了'],
        title: e['タイトル'],
        place: e['場所'],
        type: race ? race['種別'] || '大会' : e['種別'] || guessType_(e['タイトル']),
        cancelled: e['状態'] === '中止',
        down: e['日付'] === today ? e['ダウン'] || '' : '',
        detail: race ? raceToObj_(race) : null,
      };
    });
  const raceKeys = {};
  events.forEach((e) => { if (e.type !== '練習') raceKeys[e.key] = true; });

  const entries = readRows_(SHEETS.ENTRIES)
    .filter((x) => raceKeys[x.eventKey])
    .map((x) => ({ key: x.eventKey, child: x['子ども'], join: x['回答'], races: splitNames_(x['種目']), paid: x['集金'] === '済', by: x['更新者'] }));

  // だれが休みかはメンバー全員に見せる（いままでのグループのトークと同じ）。理由とひとことは本人と役員だけ
  const absences = readRows_(SHEETS.ABSENCES)
    .filter((a) => a.id && a['日付'] >= addDays_(today, -7))
    .map((a) => {
      const mine = a['連絡者userId'] === ctx.userId, full = mine || ctx.admin;
      return { id: a.id, date: a['日付'], child: a['子ども'], reason: full ? a['理由'] : '', memo: full ? a['メモ'] : '', by: full ? a['連絡者'] : '', mine: mine, ack: a['確認'] === '済', ackBy: full ? a['確認者'] : '' };
    })
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  const notices = readRows_(SHEETS.NOTICES)
    .filter((n) => n.id)
    .sort((a, b) => (a['日時'] < b['日時'] ? 1 : -1))
    .slice(0, 10)
    .map((n) => ({ id: n.id, date: n['日付'], title: n['タイトル'], body: n['本文'], key: n.eventKey, by: n['作成者'], important: n['重要'] === '○' }));
  // 既読：自分が読んだか。役員には、読んだ人数と、まだの人
  const reads = readRows_(SHEETS.READS);
  const memberNames = {};
  readRows_(SHEETS.FAMILIES).forEach((f) => (memberNames[f.userId] = f['表示名'] || '（名前なし）'));
  notices.forEach((n) => {
    const who = reads.filter((r) => r['お知らせid'] === n.id).map((r) => r.userId);
    n.read = who.indexOf(ctx.userId) >= 0;
    if (ctx.admin) { n.readCount = who.length; n.members = Object.keys(memberNames).length; n.unread = Object.keys(memberNames).filter((u) => who.indexOf(u) < 0).map((u) => memberNames[u]); }
  });

  const children = activeChildren_();
  const familyRows = readRows_(SHEETS.FAMILIES);
  const families = familiesList_(familyRows, children);
  const myFam = families.find((f) => f.id === ctx.famId);
  const inRange = {};
  events.forEach((e) => (inRange[e.key] = true));

  // 当番は、前回からどれくらいたったかを見るために1年分を渡す
  // 当番：取り込んだときに予定がなかった分はその日の予定に、保護者がまだだった子（kid:名前）は今の家族に結びつける
  const kidFam = dutyFamResolver_();
  const evOn = {};
  events.forEach((e) => { if (!e.cancelled) (evOn[e.date] = evOn[e.date] || []).push(e); });
  const dutyRows = readRows_(SHEETS.DUTIES).filter((x) => x['家族ID'] && x['日付'] >= addDays_(today, -400));
  // 大会係（大会ごと）は、当番とは分けて返す
  const raceStaff = dutyRows.filter(isRaceStaffRow_).map((x) => ({ key: x.eventKey, fam: x['家族ID'] }));
  const duties = dutyRows.filter((x) => !isRaceStaffRow_(x))
    .map((x) => {
      let key = x.eventKey;
      if (!key) { const e = (evOn[x['日付']] || []).find((y) => (y.type !== '練習') === (x['種類'] === '大会')); key = e ? e.key : ''; }
      return { key: key, date: x['日付'], type: x['種類'], fam: kidFam(x['家族ID']), role: x['役割'] || '' };
    });

  const raceKeysAll = Object.keys(raceKeys);
  const timetable = readRows_(SHEETS.TIMETABLE)
    .filter((x) => x.id && raceKeys[x.eventKey])
    .map((x) => ({ id: x.id, key: x.eventKey, start: x['開始'], race: x['種目'], group: x['区分'], heat: x['組'], call: x['招集'], warm: x['アップ'], memo: x['メモ'] }));
  const tasks = readRows_(SHEETS.TASKS)
    .filter((x) => x.id && (raceKeys[x.eventKey] || x['種類'] === '当番表メモ')) // 当番表のメモは練習の日にも
    .map((x) => ({ id: x.id, key: x.eventKey, kind: x['種類'], target: x['対象'], done: x['状態'] === '済', memo: x['メモ'], photos: splitNames_(x['写真ID']), by: x['更新者'], at: x['日時'] }));
  // アルバム：1年分の写真（LINEグループに送られた写真と、ポータルから上げた写真）
  const photos = readRows_(SHEETS.PHOTOS)
    .filter((x) => photoIdOf_(x) && ['領収書', 'ヒヤリハット', 'コメント', '資料'].indexOf(x['種類']) < 0 && String(x['日時']).slice(0, 10) >= addDays_(today, -400))
    .map((x) => ({ id: photoIdOf_(x), key: x.eventKey, title: x['予定'], date: String(x['日時']).slice(0, 10), by: x['表示名'], at: x['日時'], kind: x['種類'] || 'LINE', mine: x.userId === ctx.userId }))
    .reverse();

  // 記録はクラブの子どもの分をすべて（自己ベストを出すため）。LINEの「結果」コマンドで入れた分も入る
  const kidNames = {};
  children.forEach((c) => (kidNames[c.name] = true));
  // 区分が空の古い記録：練習の日の記録は「練習」、加速走も「練習」
  const pracKeys = {};
  readRows_(SHEETS.EVENTS).forEach((e) => { if (!races[e.eventKey] && (e['種別'] || guessType_(e['タイトル'])) === '練習') pracKeys[e.eventKey] = true; });
  const results = readRows_(SHEETS.RESULTS)
    .filter((x) => (kidNames[x['子ども']] || x['区分'] === 'OB') && x['記録'])
    .map((x, i) => ({ id: x.id || '', key: x.eventKey, meet: x['大会・練習'] || String(x['日時']).slice(0, 10), date: (x['大会・練習'] || x['日時']).slice(0, 10), child: x['子ども'], race: x['種目'], record: x['記録'], place: x['順位'], round: x['ラウンド'], memo: x['メモ'], kind: /加速/.test(String(x['メモ'] || '')) ? '練習' : x['区分'] || (x.eventKey && !pracKeys[x.eventKey] ? '公式' : '練習') }));

  const manageKeys = raceKeysAll.filter((k) => ctx.admin || duties.some((x) => x.key === k && x.fam === ctx.famId) || raceStaff.some((x) => x.key === k && x.fam === ctx.famId));
  const me = familyRows.find((f) => f.userId === ctx.userId) || {};
  return {
    club: CONFIG.CLUB_NAME,
    server: SERVER_VERSION,
    today: today,
    me: {
      name: ctx.name,
      admin: ctx.admin,
      coach: !!ctx.coach,
      owner: !!ctx.owner,
      hasOwner: familyRows.some(isOwner_),
      adminRequested: !ctx.admin && !!(me['役員申請']),
      fam: ctx.famId,
      canManage: manageKeys,
      notify: wantsAbsenceNotice_(me),
      family: myFam ? myFam.parents : [ctx.name],
      children: children.filter((c) => c.parents.indexOf(ctx.userId) >= 0).map((c) => ({ name: c.name, grade: c.grade, sex: c.sex })),
    },
    // 保護者まだ：保護者がまだポータルを使っていない（役員がきょうだいをまとめただけの家族もふくむ）。「グループ確認」は、保護者が使いはじめた日時
    kids: children.map((c) => ({ name: c.name, grade: c.grade, sex: c.sex, free: !c.parents.some((u) => familyRows.some((f) => f.userId === u && f['グループ確認'])) })),
    families: families.map((f) => ({ id: f.id, label: f.label, parents: f.parents, role: (familyRows.find((x) => famIdOf_(x) === f.id && x['係']) || {})['係'] || '', admin: familyRows.some((x) => famIdOf_(x) === f.id && isAdminRow_(x)), kids: f.kids, pending: f.pending || undefined })),
    scriptUrl: ctx.admin ? scriptEditorUrl_() : '',
    sheetUrl: ctx.admin ? 'https://docs.google.com/spreadsheets/d/' + requireProp_('SPREADSHEET_ID') + '/edit' : '',
    photoFolderUrl: ctx.admin ? photoFolderUrl_() : '',
    parents: ctx.admin ? familyRows.map((f) => ({ id: f.userId, name: f['表示名'] || '（名前なし）', fam: famIdOf_(f), admin: isAdmin_(f), owner: isOwner_(f), coach: isCoach_(f), request: !isAdmin_(f) && f['役員申請'] ? String(f['役員申請']) : '', notify: wantsAbsenceNotice_(f), me: f.userId === ctx.userId, kids: children.filter((c) => c.parents.indexOf(f.userId) >= 0).map((c) => c.name), seen: f['グループ確認'] || f['更新日時'] || '' })) : [],
    events: events,
    entries: entries,
    absences: absences,
    training: trainingFor_(ctx, children),
    goals: goalsFor_(ctx, children),
    videos: videosFor_(ctx),
    testFamilies: testFamiliesFor_(ctx),
    // 来年への引き継ぎ（大会名ごと）：役員と、当番のある家族だけに
    raceNotes: ctx.admin || manageKeys.length ? readRows_(SHEETS.RACE_NOTES).filter((n) => n.id && n['メモ']).map((n) => ({ id: n.id, name: n['大会名'], memo: n['メモ'], by: n['更新者'], at: String(n['日時']).slice(0, 10) })) : [],
    strava: stravaStateFor_(ctx),
    appRequests: appRequestsFor_(ctx),
    trainShare: trainShareFor_(ctx, children),
    trainComments: trainCommentsFor_(ctx, children),
    participation: participationFor_(ctx, children),
    attends: readRows_(SHEETS.ATTEND).filter((x) => x['子ども'] && x['日付'] >= addDays_(today, -7)).map((x) => ({ date: x['日付'], key: x.eventKey, child: x['子ども'] })),
    notices: notices,
    duties: duties,
    raceStaff: raceStaff,
    swaps: swapsFor_(today),
    timetable: timetable,
    tasks: tasks,
    photos: photos,
    results: results,
    ledger: ledgerFor_(ctx, manageKeys),
    budget: budgetFor_(ctx),
    dutyOrder: ctx.admin ? { '練習': dutyOrder_('練習'), '大会': dutyOrder_('大会') } : {},
    comments: commentsFor_(ctx),
    polls: pollsFor_(ctx, families),
    fees: feesFor_(ctx, children),
    docs: readRows_(SHEETS.DOCS).filter((x) => x.id && raceKeys[x.eventKey]).map((x) => ({ id: x.id, key: x.eventKey, kind: x['種類'], name: x['名前'], url: x.URL, file: x['ファイルID'], type: x['形式'], by: x['追加者'], at: x['日時'] })),
    history: readRows_(SHEETS.HISTORY).filter((x) => raceKeys[x.eventKey]).map((x) => ({ key: x.eventKey, at: x['日時'], by: x['表示名'], text: x['内容'] })).reverse(),
    choices: { races: CHOICES.RACES, items: CHOICES.ITEMS, itemNotes: CHOICES.ITEM_NOTES || {}, targets: CHOICES.TARGETS, reasons: CHOICES.ABSENCE_REASONS, deadlineDays: CONFIG.DEADLINE_DAYS_BEFORE, practiceTimes: CONFIG.PRACTICE_TIMES, rounds: CHOICES.ROUNDS, applyHow: CHOICES.APPLY_HOW, docKinds: CHOICES.DOC_KINDS, warmMinutes: CONFIG.WARM_UP_MINUTES_BEFORE_CALL, dutyGuide: CONFIG.DUTY_GUIDE || [], videoKinds: VIDEO_KINDS, botId: botBasicId_(), absencePush: CONFIG.ABSENCE_PUSH_TO_ADMINS },
  };
}

/**
 * 子どものいる家族の一覧（当番表に使う）。名前は「子どもの名前」で表す。
 * @return {{id: string, label: string, parents: string[], userIds: string[]}[]}
 */
function familiesList_(familyRows, children) {
  const byId = {};
  familyRows.forEach((f) => {
    const id = famIdOf_(f);
    const x = byId[id] || (byId[id] = { id: id, parents: [], userIds: [], kids: [] });
    x.parents.push(f['表示名'] || '保護者');
    x.userIds.push(f.userId);
  });
  children.forEach((c) => {
    Object.keys(byId).forEach((id) => {
      const x = byId[id];
      if (c.parents.some((u) => x.userIds.indexOf(u) >= 0) && x.kids.indexOf(c) < 0) x.kids.push(c);
    });
  });
  // 空白入りで登録された子の名字（「海野 そら」→ 海野）。空白なしの子の名字さがしに使う
  const knownSur = children.map((c) => String(c.name).trim().split(/[\s　]+/)).filter((x) => x.length > 1).map((x) => x[0]);
  // 名簿にいて、保護者がまだ選んでいない子も、当番の候補に（家族ID は 'kid:名前'。保護者が選んだら、読むときにその家族へ結びつく）
  const linked = new Set(); Object.keys(byId).forEach((id) => byId[id].kids.forEach((c) => linked.add(c)));
  children.filter((c) => !linked.has(c) && !c.parents.length).forEach((c) => (byId['kid:' + c.name] = { id: 'kid:' + c.name, parents: [], userIds: [], kids: [c], pending: true }));
  Object.keys(byId).forEach((id) => { if (!byId[id].pending) byId[id].pending = !familyRows.some((f) => famIdOf_(f) === id && f['グループ確認']); });
  return Object.keys(byId).map((id) => byId[id]).filter((x) => x.kids.length)
    .map((x) => ({ id: x.id, label: familyLabel_(x.kids.sort((a, b) => b.grade - a.grade).map((c) => c.name), x.parents, knownSur), parents: x.parents, userIds: x.userIds, kids: x.kids.map((c) => c.name), pending: !!x.pending }))
    .sort((a, b) => (a.label < b.label ? -1 : 1));
}

/**
 * 家族の呼び名：「名字家（子どもの下の名前）」。例：海野家（そら）、森家（あおい・ゆう）
 * 名字は、子どもの名前の空白の前。空白がなければ、ほかの子の名字（空白入りで登録された子）、保護者のLINEの名前、きょうだいの名前の頭の共通部分から。
 * 分からなければ子どもの名前をそのまま
 */
function familyLabel_(kids, parents, knownSur) {
  const strip = (s) => String(s || '').replace(/[\s　]/g, '');
  const common = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };
  let sur = '';
  const sp = kids.map((k) => String(k).trim().split(/[\s　]+/)).find((x) => x.length > 1);
  if (sp) sur = sp[0];
  else {
    const k0 = strip(kids[0]);
    const fromParent = Math.max.apply(null, [0].concat(parents.map((p) => common(k0, strip(p)))));
    const fromSib = kids.length > 1 ? Math.min.apply(null, kids.slice(1).map((k) => common(k0, strip(k)))) : 0;
    const known = (knownSur || []).filter((x) => k0.indexOf(x) === 0 && k0.length > x.length).sort((a, b) => b.length - a.length)[0];
    const n = known ? known.length : fromParent || fromSib;
    if (n > 0 && n < k0.length) sur = k0.slice(0, Math.min(n, 4));
  }
  if (!sur) return kids.join('・');
  const given = kids.map((k) => { const t = strip(k); return t.indexOf(sur) === 0 && t.length > sur.length ? t.slice(sur.length) : t; });
  return sur + '家（' + given.join('・') + '）';
}

/** 休みの連絡をLINEで受け取るか。「休み通知」が ○ の人、または役員（× にした人を除く） */
function wantsAbsenceNotice_(f) {
  const v = String(f['休み通知'] || '').trim();
  if (/^(○|◯|〇|o|1|true)$/i.test(v)) return true;
  if (/^(×|x|0|false)$/i.test(v)) return false;
  return isAdmin_(f);
}

// ---- 操作 ----

/** 役員か、この大会の当番の家族 */
function isManager_(ctx, key) {
  if (ctx.admin) return true;
  return !!key && readRows_(SHEETS.DUTIES).some((d) => d.eventKey === key && d['家族ID'] === ctx.famId);
}

function requireMyChild_(ctx, name) {
  const mine = childrenOf_(ctx.userId).some((c) => c.name === name);
  if (!mine && !ctx.admin) throw new Error(name + 'さんは、あなたのお子さんとして登録されていません。');
}

function saveChildrenAction_(ctx, p) {
  const list = (p.children || [])
    .map((c) => ({ name: String(c.name || '').trim().slice(0, 30), grade: Math.max(0, Math.min(6, Number(c.grade) || 0)), sex: c.sex === '男' || c.sex === '女' ? c.sex : '' }))
    .filter((c) => c.name);
  saveChildren_(ctx.userId, list);
  return list.length ? '登録しました：' + list.map((c) => c.name).join('、') : '登録を消しました';
}

/** 大会の対象学年に入っているか */
function inTarget_(target, grade) {
  const m = String(target || '').match(/([1-6])年生?以上/);
  return !m || !grade || grade >= Number(m[1]);
}

/**
 * エントリー。保護者は「参加・不参加」だけ。出る種目は役員（とこの大会の当番）が登録する。
 * 保護者が送った種目は使わず、役員が入れた種目をそのまま残す（種目が1つだけの大会は自動でそれ）
 */
function saveEntryAction_(ctx, p) {
  const mgr = isManager_(ctx, p.key);
  if (!mgr) requireMyChild_(ctx, p.child);
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  const race = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
  const detail = race ? raceToObj_(race) : { races: [], deadline: '' };
  if (!mgr && detail.deadline && today_() > detail.deadline) throw new Error('エントリーの締切（' + formatDate_(detail.deadline) + '）を過ぎています。役員に連絡してください。');
  if (p.join !== '参加' && p.join !== '不参加') throw new Error('参加か不参加を選んでください。');
  // 「クロカンリレー（男子）」のように部を付けたものは、もとの種目が大会にあればよい
  const okRace = (r) => !detail.races.length || detail.races.indexOf(r) >= 0 || detail.races.indexOf(String(r).replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim()) >= 0;
  let races = [];
  withLock_(() => {
    const rows = readRows_(SHEETS.ENTRIES);
    const row = rows.find((x) => x.eventKey === p.key && x['子ども'] === p.child);
    if (p.join === '参加') {
      if (mgr && p.races) races = p.races.filter(okRace);
      else races = row ? splitNames_(row['種目']).filter(okRace) : [];
      if (!races.length && detail.races.length === 1) races = detail.races.slice();
    }
    const data = { eventKey: p.key, '子ども': p.child, '回答': p.join, '種目': races.join(','), '更新者': ctx.name, '更新日時': now_() };
    if (row) updateRow_(SHEETS.ENTRIES, Object.assign(row, data));
    else appendRow_(SHEETS.ENTRIES, Object.assign(data, { '集金': '' }));
  });
  logHistory_(p.key, ctx, 'エントリー：' + p.child + ' ' + p.join + (races.length ? '（' + races.join('・') + '）' : ''));
  return p.child + '：' + p.join + (races.length ? '（' + races.join('・') + '）' : '') + 'で受け付けました';
}

function setPaidAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.ENTRIES).find((x) => x.eventKey === p.key && x['子ども'] === p.child);
    if (!row) throw new Error('エントリーが見つかりません。');
    row['集金'] = p.paid ? '済' : '';
    row['更新日時'] = now_();
    updateRow_(SHEETS.ENTRIES, row);
  });
  logHistory_(p.key, ctx, '集金：' + p.child + (p.paid ? ' 済' : ' 未にもどす'));
  return '';
}

function reportAbsenceAction_(ctx, p) {
  requireMyChild_(ctx, p.child);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || '')) throw new Error('日にちを選んでください。');
  if (p.date < today_()) throw new Error('過ぎた日の連絡はできません。');
  const reason = CHOICES.ABSENCE_REASONS.indexOf(p.reason) >= 0 ? p.reason : 'その他';
  const memo = String(p.memo || '').slice(0, 200);
  withLock_(() => {
    clearAttend_(p.date, p.child);
    appendRow_(SHEETS.ABSENCES, { id: randomKey_().slice(0, 10), '日付': p.date, '子ども': p.child, '理由': reason, 'メモ': memo, '連絡者userId': ctx.userId, '連絡者': ctx.name, '確認': '', '確認者': '', '日時': now_() });
  });
  if (CONFIG.ABSENCE_PUSH_TO_ADMINS) notifyAbsence_(p.date, '🏃 休みの連絡\n' + formatDate_(p.date) + ' ' + p.child + '（' + reason + '）' + (memo ? '\n' + memo : '') + '\n連絡：' + ctx.name + 'さん', ctx.userId);
  return formatDate_(p.date) + ' ' + p.child + 'のお休みを連絡しました';
}

/**
 * 休みの連絡を、受け取る係の人（役員など）と、その日の練習の当番の家族に、1対1のLINEで送る。
 * Botを友だち追加している人にだけ届く。1人につき1通、無料枠の通数を使う。
 */
function absenceRecipients_(date) {
  const families = readRows_(SHEETS.FAMILIES);
  const dutyFams = readRows_(SHEETS.DUTIES).filter((d) => d['日付'] === date && d['種類'] === '練習').map((d) => d['家族ID']);
  return families.filter((f) => wantsAbsenceNotice_(f) || dutyFams.indexOf(famIdOf_(f)) >= 0).map((f) => f.userId);
}

function notifyAbsence_(date, text, exceptUserId) {
  absenceRecipients_(date).filter((u) => u !== exceptUserId).forEach((u) => {
    try {
      push_(u, [text_(text)]);
    } catch (err) {
      console.warn('休みの通知に失敗: ' + u + ' ' + err);
    }
  });
}

function findAbsence_(id) {
  return readRows_(SHEETS.ABSENCES).find((a) => a.id && a.id === id) || null;
}

function cancelAbsenceAction_(ctx, p) {
  withLock_(() => {
    const a = findAbsence_(p.id);
    if (!a || (a['連絡者userId'] !== ctx.userId && !ctx.admin)) throw new Error('取り消せる連絡が見つかりません。');
    clearRow_(SHEETS.ABSENCES, a);
  });
  return '休みの連絡を取り消しました';
}

function ackAbsenceAction_(ctx, p) {
  withLock_(() => {
    const a = findAbsence_(p.id);
    if (!a) throw new Error('連絡が見つかりません。');
    a['確認'] = a['確認'] === '済' ? '' : '済';
    a['確認者'] = a['確認'] ? ctx.name : '';
    updateRow_(SHEETS.ABSENCES, a);
  });
  return '';
}

function cleanList_(list, max) {
  return (list || []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).slice(0, max || 30);
}

function saveRaceAction_(ctx, p) {
  const title = String(p.title || '').trim().slice(0, 80);
  if (!title) throw new Error('大会名を入れてください。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || '')) throw new Error('日付を入れてください。');
  const place = String(p.place || '').trim().slice(0, 80);
  const prev = p.key ? readRows_(SHEETS.EVENTS).find((e) => e.eventKey === p.key) : null;
  if (!ctx.admin && !prev) throw new Error('新しい大会を作るのは役員だけです。');
  const ev = upsertRaceEvent_(p.key || '', title, p.date, place);
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(p.deadline || '') ? p.deadline : '';
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  const url = /^https?:\/\/\S+$/.test(String(p.url || '').trim()) ? String(p.url).trim().slice(0, 300) : '';
  const data = {
    eventKey: ev.eventKey,
    '種別': ['大会', '記録会', '練習試合'].indexOf(p.type) >= 0 ? p.type : '大会',
    '対象': String(p.target || '全員').slice(0, 20),
    // 参加費：空なら「まだ決まっていない」（0 は「なし」）
    '参加費': p.fee === '' || p.fee == null ? '' : String(Math.max(0, Number(toHalfWidth_(String(p.fee)).replace(/[^0-9]/g, '')) || 0)),
    '集金締切': ymd(p.collectBy),
    '参加費の単位': p.feeUnit === '種目' ? '種目' : '人',
    '締切': deadline,
    '集合時刻': String(p.meetTime || '').slice(0, 10),
    '集合場所': String(p.meetPlace || '').slice(0, 80),
    '種目': cleanList_(p.races, 120).join(','),
    '持ち物': cleanList_(p.items).join(','),
    '注意': String(p.notes || '').slice(0, 1000),
    '更新日時': now_(),
    '主催': String(p.organizer || '').trim().slice(0, 60),
    '申込期限': ymd(p.applyBy),
    '申込方法': CHOICES.APPLY_HOW.indexOf(p.applyHow) >= 0 ? p.applyHow : '',
    '支払期限': ymd(p.payBy),
    '受付': String(p.reception || '').trim().slice(0, 80),
    '要項URL': url,
  };
  // 集金締切を送ってこない画面（ほかの入力）からの保存では、今の値を残す
  if (p.collectBy === undefined) delete data['集金締切'];
  if (p.feeUnit === undefined) delete data['参加費の単位'];
  let created = false, changes = [];
  withLock_(() => {
    const row = readRows_(SHEETS.RACES).find((r) => r.eventKey === ev.eventKey);
    if (row) { changes = raceChanges_(row, data); updateRow_(SHEETS.RACES, Object.assign(row, data)); }
    else { appendRow_(SHEETS.RACES, data); created = true; }
  });
  if (prev) {
    if (String(prev['タイトル']) !== title) changes.unshift('大会名');
    if (String(prev['日付']) !== p.date) changes.unshift('日付 ' + String(prev['日付']).slice(5).replace('-', '/') + '→' + p.date.slice(5).replace('-', '/'));
    if (String(prev['場所'] || '') !== place) changes.push('会場');
  }
  logHistory_(ev.eventKey, ctx, created ? '大会の案内をつくりました' : '大会の案内を直しました' + (changes.length ? '（' + changes.join('、') + '）' : ''));
  return '「' + title + '」を保存しました';
}

/** 大会の案内で変わったところ（履歴に残して、みんなで確かめられるように） */
function raceChanges_(before, after) {
  const out = [];
  const short = { '集合時刻': 1, '参加費': 1, '締切': 1, '申込期限': 1, '支払期限': 1, '集金締切': 1, '対象': 1, '種別': 1 };
  const md = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.slice(5).replace('-', '/') : v);
  Object.keys(after).forEach((k) => {
    if (k === 'eventKey' || k === '更新日時') return;
    const a = String(before[k] == null ? '' : before[k]), b = String(after[k] == null ? '' : after[k]);
    if (a === b) return;
    if (k === '種目' || k === '持ち物') {
      const A = a ? a.split(',') : [], B = b ? b.split(',') : [];
      const add = B.filter((x) => A.indexOf(x) < 0), del = A.filter((x) => B.indexOf(x) < 0);
      return out.push(k + ' ' + add.map((x) => '+' + x).concat(del.map((x) => '−' + x)).join(' '));
    }
    if (short[k]) return out.push(k + ' ' + (md(a) || 'なし') + '→' + (md(b) || 'なし'));
    out.push(k);
  });
  return out;
}

/** カレンダーから取り込んだ予定の種別（練習／大会）を直す */
function setEventTypeAction_(ctx, p) {
  withLock_(() => {
    const ev = findEvent_(p.key);
    if (!ev) throw new Error('予定が見つかりません。');
    ev['種別'] = p.type === '練習' ? '練習' : '大会';
    updateRow_(SHEETS.EVENTS, ev);
  });
  return '';
}

function saveNoticeAction_(ctx, p) {
  const title = String(p.title || '').trim().slice(0, 80);
  if (!title) throw new Error('タイトルを入れてください。');
  withLock_(() => {
    appendRow_(SHEETS.NOTICES, { id: randomKey_().slice(0, 10), '日付': today_(), 'タイトル': title, '本文': String(p.body || '').slice(0, 2000), eventKey: p.key || '', '作成者': ctx.name, '日時': now_(), '重要': p.important ? '○' : '' });
  });
  return 'お知らせを載せました';
}

/** お知らせを読んだ（画面に出たら、まとめて呼ぶ） */
function markReadAction_(ctx, p) {
  const ids = (p.ids || []).slice(0, 20).map(String);
  if (!ids.length) return '';
  withLock_(() => {
    const have = readRows_(SHEETS.READS).filter((r) => r.userId === ctx.userId).map((r) => r['お知らせid']);
    ids.filter((id) => have.indexOf(id) < 0).forEach((id) => appendRow_(SHEETS.READS, { 'お知らせid': id, userId: ctx.userId, '日時': now_() }));
  });
  return '';
}

function deleteNoticeAction_(ctx, p) {
  withLock_(() => {
    const n = readRows_(SHEETS.NOTICES).find((x) => x.id && x.id === p.id);
    if (n) clearRow_(SHEETS.NOTICES, n);
  });
  return 'お知らせを消しました';
}

/** このApps Scriptのエディタを開くURL（役員の「サーバーの更新」から開く） */
function scriptEditorUrl_() {
  try { return 'https://script.google.com/home/projects/' + ScriptApp.getScriptId() + '/edit'; } catch (err) { return 'https://script.google.com/home'; }
}

// ===== PortalMore.gs =====
/**
 * ポータルの操作（家族・当番・大会の日・写真・予定づくり）。
 * 画面からの呼び出しの入口は Portal.gs の api()。
 */

// ---- 家族 ----

/** 父母・祖父母・兄姉などを同じ家族にまとめるための招待番号（6けた）を作る */
function inviteFamilyAction_(ctx) {
  const cache = CacheService.getScriptCache();
  let code = '';
  for (let i = 0; i < 5 && !code; i++) {
    const c = String(100000 + (parseInt(randomKey_().slice(0, 8), 16) % 900000));
    if (!cache.get('fam:' + c)) code = c;
  }
  if (!code) throw new Error('もう一度お試しください。');
  const hours = Math.min(6, CONFIG.INVITE_HOURS);
  cache.put('fam:' + code, ctx.userId, hours * 3600);
  return { code: code, hours: hours, url: portalUrl_() + (portalUrl_().indexOf('?') >= 0 ? '&' : '?') + 'join=' + code };
}

function joinFamilyAction_(ctx, p) {
  const code = toHalfWidth_(p.code || '').replace(/\D/g, '');
  const cache = CacheService.getScriptCache();
  const inviter = code.length === 6 ? cache.get('fam:' + code) : null;
  if (!inviter) throw new Error('招待番号が違うか、期限が切れています。家族の人に、もう一度番号を出してもらってください。');
  if (inviter === ctx.userId) throw new Error('自分の招待番号です。家族の人のスマホで入れてください。');
  joinFamily_(ctx.userId, inviter);
  cache.remove('fam:' + code);
  const name = (findFamily_(inviter) || {})['表示名'] || '家族';
  return name + 'さんと同じ家族になりました。お子さんの登録も共通になります';
}

/** 役員にする・外す（役員だけ）。役員が1人もいなくなる操作はしない */
function setAdminAction_(ctx, p) {
  withLock_(() => {
    const rows = readRows_(SHEETS.FAMILIES);
    const f = rows.find((x) => x.userId === p.userId);
    if (!f) throw new Error('見つかりません。');
    const id = famIdOf_(f);
    if (!p.on && !rows.some((x) => famIdOf_(x) !== id && isAdminRow_(x))) throw new Error('役員が1家族もいなくなるので、外せません。先にほかの家族を役員にしてください。');
    // 役員は家族ごと：家族のみんなの行もそろえる
    familyRowsOf_(rows, id).forEach((x) => { x['役員'] = p.on ? '○' : ''; x['役員申請'] = ''; x['更新日時'] = now_(); updateRow_(SHEETS.FAMILIES, x); });
  });
  return (p.on ? '役員にしました（家族の全員）' : '役員から外しました（家族の全員）');
}

/** 休みの連絡をLINEで受け取る人を切り替える（役員だけ） */
function setNotifyAction_(ctx, p) {
  withLock_(() => {
    const f = findFamily_(p.userId);
    if (!f) throw new Error('見つかりません。');
    f['休み通知'] = p.on ? '○' : '×';
    f['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
  });
  return '';
}

// ---- 当番 ----

function dutyType_(ev, races) {
  const race = races ? races[ev.eventKey] : readRows_(SHEETS.RACES).find((r) => r.eventKey === ev.eventKey);
  return race || (ev['種別'] || guessType_(ev['タイトル'])) !== '練習' ? '大会' : '練習';
}

/** 大会ごとの「大会係」（役員でなくても、その大会の入力ができる家族）。当番表の行に 種類＝大会係 で残す */
const RACE_STAFF = '大会係';
function isRaceStaffRow_(d) { return d['種類'] === RACE_STAFF; }

function setDutyAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  const fam = String(p.fam || '');
  if (!fam) throw new Error('家族を選んでください。');
  const staff = p.kind === RACE_STAFF;
  if (staff && dutyType_(ev) !== '大会') throw new Error('大会係は、大会だけに決められます。');
  const type = staff ? RACE_STAFF : dutyType_(ev);
  withLock_(() => {
    const all = readRows_(SHEETS.DUTIES);
    const row = all.find((d) => d.eventKey === p.key && d['家族ID'] === fam && isRaceStaffRow_(d) === staff);
    // 大会当番はメインとサブの2家族。メインがいなければメイン、いればサブ（role で指定もできる）
    const others = all.filter((d) => d.eventKey === p.key && !isRaceStaffRow_(d) && d !== row);
    const role = type === '大会' ? (p.role === 'メイン' || p.role === 'サブ' ? p.role : others.some((d) => d['役割'] === 'メイン' || !d['役割']) ? 'サブ' : 'メイン') : '';
    if (p.on && !row) appendRow_(SHEETS.DUTIES, { eventKey: p.key, '日付': ev['日付'], '種類': type, '家族ID': fam, '更新者': ctx.name, '更新日時': now_(), '役割': role });
    else if (p.on && row && p.role && type === '大会') {
      // メインとサブを入れかえる：ほかの家をもう一方の役割に
      row['役割'] = role; updateRow_(SHEETS.DUTIES, row);
      others.filter((d) => (d['役割'] || 'メイン') === role).forEach((d) => { d['役割'] = role === 'メイン' ? 'サブ' : 'メイン'; updateRow_(SHEETS.DUTIES, d); });
    }
    if (!p.on && row) clearRow_(SHEETS.DUTIES, row);
  });
  if (dutyType_(ev) === '大会') logHistory_(p.key, ctx, (staff ? '大会係：' : '当番：') + ((familiesList_(readRows_(SHEETS.FAMILIES), activeChildren_()).find((f) => f.id === fam) || {}).label || '') + (p.on ? ' に決定' : ' を外す'));
  return '';
}

/**
 * まだ当番がいない練習（または大会）に、前回の当番から日がたっている家族から順に入れる。
 * @param {{type: string, days: number, per: number}} p
 */
function autoDutyAction_(ctx, p) {
  const type = p.type === '大会' ? '大会' : '練習';
  const per = type === '大会' ? 2 : 1; // 練習当番は1回1家族、大会当番はメインとサブの2家族
  const days = Math.max(1, Math.min(400, Number(p.days) || 30));
  const today = today_();
  const families = familiesList_(readRows_(SHEETS.FAMILIES), activeChildren_());
  if (!families.length) throw new Error('お子さんを登録している家族がいません。');
  const races = {};
  readRows_(SHEETS.RACES).forEach((r) => (races[r.eventKey] = r));
  let added = 0;
  withLock_(() => {
    const duties = readRows_(SHEETS.DUTIES);
    const last = {};
    const count = {};
    families.forEach((f) => { last[f.id] = ''; count[f.id] = 0; });
    const order = dutyOrder_(type);
    const idx = (id) => { const i = order.indexOf(id); return i < 0 ? 9999 : i; };
    const w = (f) => Math.max(1, (f.kids || []).length); // 子どもの人数（当番は子ども1人ずつ）
    // 回数は今年度（4月から）の分。これからの予定に入っている当番も数える
    const fy0 = fyStart_(today);
    duties.filter((d) => d['種類'] === type && d['日付'] >= addDays_(today, -400)).forEach((d) => {
      if (!(d['家族ID'] in last)) return;
      if (d['日付'] < fy0) { if (d['日付'] > last[d['家族ID']]) last[d['家族ID']] = d['日付']; return; }
      if (d['日付'] > last[d['家族ID']]) last[d['家族ID']] = d['日付'];
      count[d['家族ID']]++;
    });
    const targets = readRows_(SHEETS.EVENTS)
      .filter((e) => e['状態'] !== '中止' && e['日付'] >= today && e['日付'] <= addDays_(today, days) && dutyType_(e, races) === type)
      .sort(compareEvents_);
    targets.forEach((e) => {
      const have = duties.filter((d) => d.eventKey === e.eventKey && !isRaceStaffRow_(d)).map((d) => d['家族ID']);
      for (let n = have.length; n < per; n++) {
        const pick = families
          .filter((f) => have.indexOf(f.id) < 0)
          // 子ども1人あたりの回数が少ない家族から（きょうだい2人の家は2回分）。交代で代わりに入った家族は後回し、代わってもらった家族は先。
          // 同じなら役員が決めた順番、なければ前回から日がたっている順
          .sort((a, b) => count[a.id] * w(b) - count[b.id] * w(a) || idx(a.id) - idx(b.id) || (last[a.id] < last[b.id] ? -1 : last[a.id] > last[b.id] ? 1 : a.label < b.label ? -1 : 1))[0];
        if (!pick) break;
        const row = appendRow_(SHEETS.DUTIES, { eventKey: e.eventKey, '日付': e['日付'], '種類': type, '家族ID': pick.id, '更新者': ctx.name, '更新日時': now_(), '役割': type === '大会' ? (n === 0 ? 'メイン' : 'サブ') : '' });
        duties.push(row);
        have.push(pick.id);
        last[pick.id] = e['日付'];
        count[pick.id]++;
        added++;
      }
    });
  });
  return added ? added + '件の当番を入れました（回数が少ない家族から、当番の順番どおり）' : '当番を入れる予定がありませんでした（もう全部入っています）';
}

/** 当番の順番（役員が並べかえたもの）。家族IDの並び */
function dutyOrder_(type) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('DUTY_ORDER_' + type) || '[]'); } catch (e) { return []; }
}
function setDutyOrderAction_(ctx, p) {
  const type = p.type === '大会' ? '大会' : '練習';
  const ids = (p.order || []).map(String).filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 300);
  PropertiesService.getScriptProperties().setProperty('DUTY_ORDER_' + type, JSON.stringify(ids));
  invalidateTable_(SHEETS.DUTIES.name); // 画面のデータを作り直させる
  return type + '当番の順番を保存しました';
}

/** 大会のタイムテーブル・手続きを直せる人（役員と、その大会の当番・大会係の家族） */
function requireManager_(ctx, key) {
  if (ctx.admin) return;
  const ok = readRows_(SHEETS.DUTIES).some((d) => d.eventKey === key && d['家族ID'] === ctx.famId);
  if (!ok) throw new Error('この操作は、役員と、この予定の当番・大会係の人だけができます。');
}

// ---- タイムテーブル ----

function cleanTime_(s) {
  const t = parseTimeCell_(s || '');
  return t ? t.replace(/^0/, '') : '';
}

/** 「9:00〜9:10」のような幅のある時刻も受け付ける（招集・アップ） */
function cleanTimeRange_(s) {
  const parts = toHalfWidth_(s || '').split(/\s*[〜～~\-－ー]\s*/).filter(Boolean);
  if (parts.length === 2) {
    const a = cleanTime_(parts[0]), b = cleanTime_(parts[1]);
    if (a && b) return a + '〜' + b;
  }
  return cleanTime_(s);
}

function saveTimetableAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  const list = (p.rows || []).slice(0, 200).map((r) => ({
    id: /^[A-Za-z0-9]{6,12}$/.test(r.id || '') ? r.id : '',
    '開始': cleanTime_(r.start),
    '種目': String(r.race || '').trim().slice(0, 30),
    '区分': String(r.group || '').trim().slice(0, 30),
    '組': String(r.heat || '').trim().slice(0, 20),
    '招集': cleanTimeRange_(r.call),
    'アップ': cleanTimeRange_(r.warm),
    'メモ': String(r.memo || '').trim().slice(0, 100),
  })).filter((r) => r['種目']).filter((r, i, all) => {
    // 同じ種目（時刻・種目・区分・組がおなじ）が2つあれば1つにする
    const k = (x) => [x['開始'], x['種目'], String(x['区分']).replace(/\s/g, ''), x['組']].join('|');
    return all.findIndex((x) => k(x) === k(r)) === i;
  });
  withLock_(() => {
    const rows = readRows_(SHEETS.TIMETABLE).filter((x) => x.eventKey === p.key);
    const keep = {};
    list.forEach((r) => {
      const row = r.id && rows.find((x) => x.id === r.id);
      const data = Object.assign({}, r, { eventKey: p.key, '更新日時': now_() });
      if (row) { updateRow_(SHEETS.TIMETABLE, Object.assign(row, data)); keep[row.id] = true; }
      else appendRow_(SHEETS.TIMETABLE, Object.assign(data, { id: randomKey_().slice(0, 10) }));
    });
    rows.filter((x) => !keep[x.id]).forEach((x) => clearRow_(SHEETS.TIMETABLE, x));
  });
  // タイムテーブルにあって大会の「種目」にない種目は、エントリーで選べるよう大会の種目に足す（全体アップなどは除く）
  let added = [];
  withLock_(() => {
    const race = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
    if (!race) return;
    const have = splitNames_(race['種目']);
    list.forEach((r) => {
      const name = r['種目'];
      if (/全体|アップ|集合|開会|閉会|昼|休憩/.test(name)) return;
      if (have.some((h) => sameRaceGs_(h, name)) || added.indexOf(name) >= 0) return;
      added.push(name);
    });
    if (added.length) { race['種目'] = have.concat(added).join(','); race['更新日時'] = now_(); updateRow_(SHEETS.RACES, race); }
  });
  logHistory_(p.key, ctx, 'タイムテーブルを保存（' + list.length + '件）' + (added.length ? '・大会の種目に ' + added.join('・') + ' を追加' : ''));
  return 'タイムテーブルを保存しました（' + list.length + '件）' + (added.length ? '。大会の種目に ' + added.join('・') + ' を足したので、エントリーで選べます' : '');
}

/**
 * 大会の種目から外す（役員・当番）。エントリーで選んでいた子の種目からも外す。
 * withTimetable なら時刻表のその種目の行も消す（残すと、時刻表を保存したときにまた種目に足されるため）
 */
function removeEventRaceAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  const race = String(p.race || '').trim();
  if (!race) throw new Error('種目を選んでください。');
  let tt = 0, ent = 0;
  withLock_(() => {
    const row = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
    if (row) { row['種目'] = splitNames_(row['種目']).filter((x) => !sameRaceGs_(x, race)).join(','); row['更新日時'] = now_(); updateRow_(SHEETS.RACES, row); }
    readRows_(SHEETS.ENTRIES).filter((x) => x.eventKey === p.key && splitNames_(x['種目']).some((q) => sameRaceGs_(q, race))).forEach((x) => {
      x['種目'] = splitNames_(x['種目']).filter((q) => !sameRaceGs_(q, race)).join(','); updateRow_(SHEETS.ENTRIES, x); ent++;
    });
    if (p.withTimetable) readRows_(SHEETS.TIMETABLE).filter((x) => x.id && x.eventKey === p.key && sameRaceGs_(x['種目'], race)).forEach((x) => { clearRow_(SHEETS.TIMETABLE, x); tt++; });
  });
  logHistory_(p.key, ctx, '種目から「' + race + '」を外しました' + (tt ? '（時刻表の' + tt + '行も）' : ''));
  return '「' + race + '」を種目から外しました' + (ent ? '（' + ent + '人のエントリーからも）' : '') + (tt ? '。時刻表の ' + tt + '行も消しました' : '');
}

// ---- 手続き（チェックリスト） ----

/** 招集・レーン・ナンバー・リザルトの写真はだれでも（会場で助け合えるように）。ほかは役員と当番 */
function requireTaskRight_(ctx, key, kind) {
  if (CHOICES.TASKS.indexOf(kind) < 0) throw new Error('不明な手続きです。');
  if (CHOICES.OPEN_TASKS.indexOf(kind) < 0) requireManager_(ctx, key);
}

function upsertTask_(ctx, key, kind, target, fn) {
  return withLock_(() => {
    const row = readRows_(SHEETS.TASKS).find((x) => x.id && x.eventKey === key && x['種類'] === kind && x['対象'] === target);
    const t = row || { id: randomKey_().slice(0, 10), eventKey: key, '種類': kind, '対象': target, '状態': '', 'メモ': '', '写真ID': '' };
    fn(t);
    t['更新者'] = ctx.name;
    t['日時'] = now_();
    if (row) updateRow_(SHEETS.TASKS, t);
    else appendRow_(SHEETS.TASKS, t);
    return t;
  });
}

function setTaskAction_(ctx, p) {
  if (!findEvent_(p.key)) throw new Error('大会が見つかりません。');
  const kind = String(p.kind || '');
  requireTaskRight_(ctx, p.key, kind);
  const target = String(p.target || '').slice(0, 60);
  upsertTask_(ctx, p.key, kind, target, (t) => {
    if (p.done !== undefined) t['状態'] = p.done ? '済' : '';
    if (p.memo !== undefined) t['メモ'] = String(p.memo).slice(0, 500);
  });
  if (kind !== 'レーン' && kind !== 'ナンバー') logHistory_(p.key, ctx, kind + (target && kind !== '招集' ? '（' + target.split('|')[0] + '）' : kind === '招集' ? '：' + target.split('|')[0] : '') + (p.done === true ? ' 済' : p.done === false ? ' 取り消し' : ' を記録'));
  return p.done ? kind + '：済にしました' : '';
}

// ---- 写真 ----

/** ポータルから写真を上げる。kind があれば、その手続きの写真として付ける */
function uploadPhotoAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  const kind = String(p.kind || '');
  if (kind) requireTaskRight_(ctx, p.key, kind);
  const file = savePhotoFile_(ctx, ev, p.data, kind || 'ポータル');
  if (kind) {
    upsertTask_(ctx, p.key, kind, String(p.target || '').slice(0, 60), (t) => {
      t['写真ID'] = splitNames_(t['写真ID']).concat([file.getId()]).join(',');
      if (kind === 'エントリー控え' || kind === 'プログラム' || kind === '参加費支払い' || kind === '陣地') t['状態'] = '済';
    });
  }
  logHistory_(p.key, ctx, (kind ? kind + 'の' : '') + '写真を追加');
  return '写真を保存しました';
}

/** 画面から送られた写真（data URL）をドライブの予定ごとのフォルダに保存し、「写真」シートに記録する */
function savePhotoFile_(ctx, ev, data, kind) {
  const m = String(data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('写真を読み込めませんでした。');
  if (m[2].length > 8 * 1024 * 1024) throw new Error('写真が大きすぎます。');
  const at = now_();
  const ext = EXTENSIONS[m[1]] || 'jpg';
  const fileName = at.replace(/[-: ]/g, '').slice(0, 14) + '_' + (safeName_(kind) || 'photo') + '_' + (safeName_(ctx.name) || 'portal') + '.' + ext;
  const folder = ev ? subfolder_(photoRoot_(), ev['日付'] + ' ' + safeName_(ev['タイトル'])) : subfolder_(photoRoot_(), '会計');
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], fileName));
  appendRow_(SHEETS.PHOTOS, { '日時': at, eventKey: ev ? ev.eventKey : '', '予定': ev ? ev['タイトル'] : '', userId: ctx.userId, '表示名': ctx.name, 'ファイル名': fileName, URL: file.getUrl(), 'ファイルID': file.getId(), '種類': kind });
  return file;
}

/** 「写真」シートの行のドライブのファイルID（前の版の行は URL から取り出す） */
function photoIdOf_(row) {
  if (row['ファイルID']) return row['ファイルID'];
  const m = String(row.URL || '').match(/\/d\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : '';
}

function photoData_(id, thumb) {
  const file = DriveApp.getFileById(id);
  let blob = thumb ? file.getThumbnail() : null;
  if (!blob) blob = file.getBlob();
  return 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

/**
 * 写真を画面に出す。「写真」シートにある写真だけ（ほかのドライブのファイルは出さない）。
 * ドライブのフォルダは共用アカウントだけのものにしておき、保護者はポータル（LINEグループのメンバーだけ）で見る。
 */
function photoAction_(ctx, p) {
  const id = String(p.id || '');
  if (!id || !readRows_(SHEETS.PHOTOS).some((x) => photoIdOf_(x) === id)) throw new Error('写真が見つかりません。');
  return { id: id, data: photoData_(id, !!p.thumb) };
}

/** アルバムの小さい写真をまとめて返す（1回に12枚まで） */
function thumbsAction_(ctx, p) {
  const known = {};
  readRows_(SHEETS.PHOTOS).forEach((x) => { const id = photoIdOf_(x); if (id) known[id] = true; });
  // ドライブから作るのは遅いので、作った小さい写真は6時間おぼえておく（まとめて取り出す）
  const ids = (p.ids || []).slice(0, 12).filter((id) => known[id]);
  const cache = CacheService.getScriptCache(), hit = cache.getAll(ids.map((id) => 'pth:' + id)) || {}, out = {};
  ids.forEach((id) => {
    let data = hit['pth:' + id];
    if (!data) {
      try { data = photoData_(id, true); } catch (err) { console.warn('写真を読めません: ' + id + ' ' + err); return; }
      if (data.length < 95000) { try { cache.put('pth:' + id, data, 21600); } catch (e) { /* 入らなければそのまま */ } }
    }
    out[id] = data;
  });
  return out;
}

/** 写真を消す（上げた本人と役員）。ドライブではゴミ箱に入れる（30日は戻せる） */
function deletePhotoAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.PHOTOS).find((x) => photoIdOf_(x) === p.id);
    if (!row) throw new Error('写真が見つかりません。');
    if (!ctx.admin && row.userId !== ctx.userId) throw new Error('写真を消せるのは、上げた人と役員だけです。');
    try { DriveApp.getFileById(p.id).setTrashed(true); } catch (err) { console.warn(err); }
    clearRow_(SHEETS.PHOTOS, row);
    readRows_(SHEETS.TASKS).filter((t) => splitNames_(t['写真ID']).indexOf(p.id) >= 0).forEach((t) => {
      t['写真ID'] = splitNames_(t['写真ID']).filter((x) => x !== p.id).join(',');
      updateRow_(SHEETS.TASKS, t);
    });
  });
  return '写真を消しました';
}

// ---- 予定づくり（役員） ----

function cleanEventInput_(p, requireDate) {
  const title = String(p.title || '').trim().slice(0, 80);
  if (!title) throw new Error('タイトルを入れてください。');
  const start = parseTimeCell_(p.start || '');
  const end = parseTimeCell_(p.end || '');
  if (start === null || end === null) throw new Error('時刻が読めません。');
  if (start && end && end < start) throw new Error('終わりが始まりより前になっています。');
  const date = String(p.date || '');
  if (requireDate && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付を入れてください。');
  return { date: date, start: start, end: start ? end || start : '', title: title, place: String(p.place || '').trim().slice(0, 80) };
}

/** 練習の予定をまとめて作る（日付を複数選べる） */
function savePracticesAction_(ctx, p) {
  const o = cleanEventInput_(p, false);
  const dates = (p.dates || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).filter((d, i, a) => a.indexOf(d) === i).sort();
  if (!dates.length) throw new Error('日にちを選んでください。');
  if (dates.length > 60) throw new Error('一度に作れるのは60日までです。');
  const type = p.type === '大会' || p.type === '記録会' ? p.type : '練習';
  withLock_(() => {
    dates.forEach((d) => upsertEventRow_(createCalEvent_(Object.assign({}, o, { date: d })), type));
  });
  return dates.length + '日分の「' + o.title + '」をカレンダーに入れました';
}

/** 練習などの予定の日時・場所を直す */
function editEventAction_(ctx, p) {
  const row = findEvent_(p.key);
  if (!row) throw new Error('予定が見つかりません。');
  const o = cleanEventInput_(p, true);
  const ce = editableCalEvent_(row);
  if (!ce) throw new Error('カレンダーに予定が見つかりません。「更新」を押してからやり直してください。');
  withLock_(() => {
    updateCalEvent_(ce, o);
    upsertEventRow_(ce, row['種別']);
    readRows_(SHEETS.DUTIES).filter((d) => d.eventKey === p.key && d['日付'] !== o.date).forEach((d) => { d['日付'] = o.date; updateRow_(SHEETS.DUTIES, d); });
  });
  return '「' + o.title + '」を直しました';
}

/** 予定を中止にする（カレンダーから消す。ポータルでは「中止」と表示が残る） */
function cancelEventAction_(ctx, p) {
  const row = findEvent_(p.key);
  if (!row) throw new Error('予定が見つかりません。');
  const ce = editableCalEvent_(row);
  withLock_(() => {
    if (ce) ce.deleteEvent();
    row['状態'] = '中止';
    row['更新日時'] = now_();
    updateRow_(SHEETS.EVENTS, row);
  });
  return formatDate_(row['日付']) + '「' + row['タイトル'] + '」を中止にしました';
}

/**
 * まちがえて登録した予定を消す（カレンダーからも）。大会の案内・当番・時刻表・手続きもまとめて消す。
 * 参加の回答・結果・お金の記録がある予定は消さない（中止にしてもらう）
 */
function deleteEventAction_(ctx, p) {
  const row = findEvent_(p.key);
  if (!row) throw new Error('予定が見つかりません。');
  const key = row.eventKey;
  // 参加の回答は、force（まちがえて登録した大会なので回答ごと消す）なら消せる。結果・お金の記録は消さない
  const used = [
    !p.force && readRows_(SHEETS.ENTRIES).some((x) => x.eventKey === key) && '参加の回答',
    readRows_(SHEETS.RESULTS).some((x) => x.eventKey === key) && '結果',
    readRows_(SHEETS.LEDGER).some((x) => x.id && !x['取消'] && x.eventKey === key) && 'お金の記録',
  ].filter(Boolean);
  if (used.length) throw new Error(used.join('・') + 'があるので消せません。「中止にする」を使ってください。');
  const ce = editableCalEvent_(row);
  withLock_(() => {
    if (ce) ce.deleteEvent();
    [SHEETS.RACES, SHEETS.DUTIES, SHEETS.TIMETABLE, SHEETS.TASKS].concat(p.force ? [SHEETS.ENTRIES] : []).forEach((def) => {
      readRows_(def).filter((x) => x.eventKey === key).forEach((x) => clearRow_(def, x));
    });
    clearRow_(SHEETS.EVENTS, findEvent_(key));
  });
  return formatDate_(row['日付']) + '「' + row['タイトル'] + '」を消しました';
}

// ---- 結果（記録） ----

/** 結果を入れられる人：その子の家族、役員、その大会の当番 */
function requireResultRight_(ctx, key, child) {
  if (ctx.admin) return;
  if (childrenOf_(ctx.userId).some((c) => c.name === child)) return;
  requireManager_(ctx, key);
}

function saveResultAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  const child = String(p.child || '');
  if (!activeChildren_().some((c) => c.name === child)) throw new Error('お子さんが見つかりません。');
  requireResultRight_(ctx, p.key, child);
  const race = String(p.race || '').trim().slice(0, 30);
  const record = toHalfWidth_(p.record || '').trim().replace(/\s/g, '').slice(0, 20);
  if (!race) throw new Error('種目を選んでください。');
  if (!record) throw new Error('記録を入れてください（例：15.21、1:01.27、3m20）。');
  const data = {
    eventKey: ev.eventKey, '大会・練習': ev['日付'] + ' ' + ev['タイトル'], '子ども': child, '種目': race, '記録': record,
    '順位': String(p.place || '').replace(/[^0-9]/g, '').slice(0, 3), 'ラウンド': CHOICES.ROUNDS.indexOf(p.round) >= 0 ? p.round : '',
    // 加速走（助走つきの計測）は公式記録にしない
    '区分': /加速/.test(String(p.memo || '') + String(p.race || '')) ? '練習' : p.kind === '公式' || p.kind === '練習' ? p.kind : dutyType_(ev) === '大会' ? '公式' : '練習',
    'メモ': String(p.memo || '').slice(0, 100), userId: ctx.userId, '表示名': ctx.name, '日時': now_(),
  };
  withLock_(() => {
    const row = p.id ? readRows_(SHEETS.RESULTS).find((r) => r.id && r.id === p.id) : null;
    if (row) updateRow_(SHEETS.RESULTS, Object.assign(row, data));
    else appendRow_(SHEETS.RESULTS, Object.assign(data, { id: randomKey_().slice(0, 10) }));
  });
  logHistory_(ev.eventKey, ctx, '結果：' + child + ' ' + race + ' ' + record);
  return child + ' ' + race + ' ' + record + ' を記録しました';
}

/**
 * 記録を直す（役員、または自分の子の記録なら保護者も）。取り込んだ過去の記録など、大会に結びつかない記録も直せる。
 * 名前・種目・記録・日付・大会・風速・区分（公式／練習）。風速はメモの「風 +1.2」を書きかえる
 */
function editRecordAction_(ctx, p) {
  const race = String(p.race || '').trim().slice(0, 30);
  const record = toHalfWidth_(p.record || '').trim().replace(/\s/g, '').slice(0, 20);
  const date = toHalfWidth_(p.date || '').trim().replace(/\//g, '-');
  if (!race) throw new Error('種目を入れてください。');
  if (!record) throw new Error('記録を入れてください（例：15.21、1:01.27、3m20）。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付は 2026-09-27 の形で入れてください。');
  const w = toHalfWidth_(p.wind == null ? '' : p.wind).trim().replace(/[‐−–ー]/g, '-');
  if (w && !/^[+-]?\d{1,2}(\.\d)?$/.test(w)) throw new Error('風速は +1.2・-0.5 の形で入れてください（ないときは空欄）。');
  let msg = '';
  withLock_(() => {
    const row = readRows_(SHEETS.RESULTS).find((r) => r.id && r.id === p.id);
    if (!row) throw new Error('記録が見つかりません。');
    const child = String(p.child || row['子ども']).trim();
    // 保護者は、自分の子の記録だけ直せる（名前を別の子に変えるのは役員だけ）
    if (!ctx.admin && !childrenOf_(ctx.userId).some((c) => c.name === row['子ども'])) throw new Error('この記録は直せません（自分の子の記録だけ直せます）。');
    if (!ctx.admin && child !== row['子ども']) throw new Error('名前を変えるのは役員だけです。');
    if (child !== row['子ども'] && !activeChildren_().some((c) => c.name === child)) throw new Error('名簿にない名前です。');
    let memo = String(row['メモ'] || '').split('・').filter((x) => x && !/^風\s*[+-]?\d/.test(x));
    if (w) memo.push('風 ' + (/^[+-]/.test(w) ? w : '+' + w));
    const meet = String(p.meet == null ? String(row['大会・練習'] || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '') : p.meet).trim().slice(0, 60);
    const kind = row['区分'] === 'OB' ? 'OB' : p.kind === '練習' ? '練習' : p.kind === '公式' ? '公式' : row['区分'];
    updateRow_(SHEETS.RESULTS, Object.assign(row, { '子ども': child, '種目': race, '記録': record, '大会・練習': (date + ' ' + meet).trim(), '区分': kind, 'メモ': memo.join('・').slice(0, 100) }));
    msg = child + ' ' + race + ' ' + record + '（' + date + '）に直しました';
  });
  return msg;
}

function deleteResultAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.RESULTS).find((r) => r.id && r.id === p.id);
    if (!row) throw new Error('記録が見つかりません。');
    requireResultRight_(ctx, row.eventKey, row['子ども']);
    clearRow_(SHEETS.RESULTS, row);
  });
  return '記録を消しました';
}

// LINEグループへの一斉通知（Botから送る）はやめた：お知らせは文章をコピーして、手でグループに貼る

// ---- 会計（参加費の支払い・領収書の履歴） ----

/**
 * 支払い（大会への参加費など）や入金を記録する。領収書の写真も付けられる。
 * 大会に結びつけるときは役員かその大会の当番、結びつけないときは役員だけ
 */
function saveLedgerAction_(ctx, p) {
  const ev = p.key ? findEvent_(p.key) : null;
  if (p.key && !ev) throw new Error('大会が見つかりません。');
  if (ev) requireManager_(ctx, ev.eventKey);
  else if (!ctx.admin) throw new Error('この操作は役員だけができます。');
  const amount = Number(toHalfWidth_(p.amount || '').replace(/[^0-9]/g, ''));
  if (!amount) throw new Error('金額を入れてください。');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : ev ? ev['日付'] : today_();
  const kind = p.kind === '入金' ? '入金' : '支払い';
  const photo = p.data ? savePhotoFile_(ctx, ev, p.data, '領収書').getId() : '';
  withLock_(() => {
    appendRow_(SHEETS.LEDGER, {
      id: randomKey_().slice(0, 10), '日付': date, eventKey: ev ? ev.eventKey : '', '種類': kind, '金額': String(amount),
      '相手': String(p.payee || '').trim().slice(0, 60), '但し書き': String(p.note || '').trim().slice(0, 100), '写真ID': photo, '記録者': ctx.name, '日時': now_(),
      '科目': String(p.cat || (ev && kind === '支払い' ? '大会参加費' : '')).trim().slice(0, 30),
    });
  });
  if (ev) logHistory_(ev.eventKey, ctx, kind + ' ¥' + amount.toLocaleString('ja-JP') + (p.payee ? '（' + String(p.payee).slice(0, 30) + '）' : '') + (photo ? '・領収書の写真あり' : ''));
  if (ev && kind === '支払い') upsertTask_(ctx, ev.eventKey, '参加費支払い', '', (t) => { t['状態'] = '済'; if (photo) t['写真ID'] = splitNames_(t['写真ID']).concat([photo]).join(','); });
  return (kind === '入金' ? '入金' : '支払い') + ' ¥' + amount.toLocaleString('ja-JP') + ' を記録しました';
}

/** 会計の記録を取り消す。行は消さずに「取消」の印と日時・人を残す（監査のときに、何を直したか分かるように） */
function deleteLedgerAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.LEDGER).find((x) => x.id && x.id === p.id);
    if (!row) throw new Error('記録が見つかりません。');
    row['取消'] = now_() + ' ' + ctx.name;
    updateRow_(SHEETS.LEDGER, row);
  });
  return '会計の記録を取り消しました（スプレッドシートには「取消」として残ります）';
}

/** 会計の記録に、領収書・レシートの写真をあとから付ける（何枚でも） */
function ledgerPhotoAction_(ctx, p) {
  const row = readRows_(SHEETS.LEDGER).find((x) => x.id && x.id === p.id && !x['取消']);
  if (!row) throw new Error('記録が見つかりません。');
  if (row.eventKey) requireManager_(ctx, row.eventKey); else if (!ctx.admin) throw new Error('この操作は役員だけができます。');
  const ev = row.eventKey ? findEvent_(row.eventKey) : null;
  const id = savePhotoFile_(ctx, ev, p.data, '領収書').getId();
  withLock_(() => {
    const r2 = readRows_(SHEETS.LEDGER).find((x) => x.id === p.id);
    r2['写真ID'] = splitNames_(r2['写真ID']).concat([id]).join(',');
    updateRow_(SHEETS.LEDGER, r2);
  });
  return '領収書の写真を付けました';
}

/** 会計の記録を直す（金額・日付・科目・相手・但し書き）。直す前の値は「修正履歴」に残す */
function updateLedgerAction_(ctx, p) {
  let msg = '';
  withLock_(() => {
    const row = readRows_(SHEETS.LEDGER).find((x) => x.id && x.id === p.id && !x['取消']);
    if (!row) throw new Error('記録が見つかりません。');
    if (row.eventKey) requireManager_(ctx, row.eventKey); else if (!ctx.admin) throw new Error('この操作は役員だけができます。');
    const next = {
      '金額': p.amount != null ? String(Number(toHalfWidth_(String(p.amount)).replace(/[^0-9]/g, '')) || 0) : row['金額'],
      '日付': /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : row['日付'],
      '科目': p.cat != null ? String(p.cat).trim().slice(0, 30) : row['科目'],
      '相手': p.payee != null ? String(p.payee).trim().slice(0, 60) : row['相手'],
      '但し書き': p.note != null ? String(p.note).trim().slice(0, 100) : row['但し書き'],
    };
    if (!Number(next['金額'])) throw new Error('金額を入れてください（取り消すときは「取り消す」を押してください）。');
    const ch = Object.keys(next).filter((k) => String(row[k] || '') !== String(next[k] || '')).map((k) => k + ' ' + (row[k] || '（空）') + '→' + (next[k] || '（空）'));
    if (!ch.length) { msg = '変わったところはありません'; return; }
    row['修正履歴'] = (row['修正履歴'] ? row['修正履歴'] + '\n' : '') + now_() + ' ' + ctx.name + '：' + ch.join('、');
    Object.assign(row, next);
    updateRow_(SHEETS.LEDGER, row);
    msg = '会計の記録を直しました（' + ch.join('、') + '）';
  });
  return msg;
}

/** 画面に渡す会計の記録。役員はすべて、当番は自分の大会の分だけ */
function ledgerFor_(ctx, manageKeys) {
  return readRows_(SHEETS.LEDGER)
    .filter((x) => x.id && !x['取消'] && (ctx.admin || (x.eventKey && manageKeys.indexOf(x.eventKey) >= 0)))
    .map((x) => ({ id: x.id, date: x['日付'], key: x.eventKey, kind: x['種類'], amount: Number(x['金額']) || 0, payee: x['相手'], note: x['但し書き'], photo: x['写真ID'], by: x['記録者'], cat: x['科目'] || '', fixed: x['修正履歴'] ? String(x['修正履歴']).split('\n').pop() : '' }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

// ---- コメント・ヒヤリハット ----

/**
 * 練習・大会への保護者のコメント。種類が「ヒヤリハット」（けがにはならなかったが危なかったこと）のものは、
 * 目立たせて一覧にし、役員が対策を書きこむ。「役員だけ」にすると、書いた人と役員にだけ見える
 */
function saveCommentAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  const kind = p.kind === 'ヒヤリハット' ? 'ヒヤリハット' : 'コメント';
  const body = String(p.body || '').trim().slice(0, 1000);
  if (!body) throw new Error(kind === 'ヒヤリハット' ? '何があったかを書いてください。' : 'コメントを書いてください。');
  const photo = p.data ? savePhotoFile_(ctx, ev, p.data, kind).getId() : '';
  withLock_(() => {
    appendRow_(SHEETS.COMMENTS, {
      id: randomKey_().slice(0, 10), eventKey: ev.eventKey, '種類': kind, '本文': body, '場所': String(p.place || '').trim().slice(0, 60),
      '公開': p.adminOnly ? '役員' : '全員', '写真ID': photo, userId: ctx.userId, '表示名': ctx.name, '日時': now_(),
    });
  });
  if (kind === 'ヒヤリハット' && CONFIG.NEAR_MISS_PUSH_TO_ADMINS) {
    const text = '⚠ ヒヤリハットの報告\n' + formatDate_(ev['日付']) + ' ' + ev['タイトル'] + (p.place ? '（' + String(p.place).slice(0, 60) + '）' : '') + '\n' + body.slice(0, 300) + '\n報告：' + ctx.name + 'さん\n対策はポータルで書きこめます\n' + portalUrl_();
    readRows_(SHEETS.FAMILIES).filter((f) => isAdmin_(f) && f.userId !== ctx.userId).forEach((f) => {
      try { push_(f.userId, [text_(text)]); } catch (err) { console.warn('ヒヤリハットの通知に失敗: ' + err); }
    });
  }
  return kind === 'ヒヤリハット' ? 'ヒヤリハットを共有しました。ありがとうございます' : 'コメントを書きました';
}

function deleteCommentAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.COMMENTS).find((x) => x.id && x.id === p.id);
    if (!row) throw new Error('コメントが見つかりません。');
    if (!ctx.admin && row.userId !== ctx.userId) throw new Error('消せるのは、書いた人と役員だけです。');
    clearRow_(SHEETS.COMMENTS, row);
  });
  return 'コメントを消しました';
}

/** ヒヤリハットへの対策（役員） */
function setMeasureAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.COMMENTS).find((x) => x.id && x.id === p.id);
    if (!row) throw new Error('見つかりません。');
    row['対策'] = String(p.measure || '').trim().slice(0, 500);
    row['対策者'] = row['対策'] ? ctx.name : '';
    row['対策日時'] = row['対策'] ? now_() : '';
    updateRow_(SHEETS.COMMENTS, row);
  });
  return p.measure ? '対策を書きました' : '';
}

/** 画面に渡すコメント（1年分）。「役員だけ」のものは、書いた人と役員にだけ */
function parseSuggest_(s) {
  try { return JSON.parse(s || '{}'); } catch (err) { return {}; }
}

function commentsFor_(ctx) {
  const from = addDays_(today_(), -400);
  const all = {};
  readRows_(SHEETS.EVENTS).forEach((e) => (all[e.eventKey] = e));
  return readRows_(SHEETS.COMMENTS)
    .filter((x) => x.id && String(x['日時']).slice(0, 10) >= from && (x['公開'] !== '役員' || ctx.admin || x.userId === ctx.userId))
    .map((x) => {
      const ev = all[x.eventKey];
      return {
        id: x.id, key: x.eventKey, kind: x['種類'], body: x['本文'], place: x['場所'], adminOnly: x['公開'] === '役員', photo: x['写真ID'],
        by: x['表示名'], at: x['日時'], mine: x.userId === ctx.userId, measure: x['対策'], measureBy: x['対策者'],
        date: ev ? ev['日付'] : String(x['日時']).slice(0, 10), title: ev ? ev['タイトル'] : '',
        suggest: x['種類'] === '変更連絡' ? parseSuggest_(x['提案']) : null,
      };
    })
    .map((c) => {
      if (c.kind === '変更連絡' && !c.key && c.suggest && c.suggest.date) c.date = c.suggest.date;
      return c;
    });
}

// ---- 大会の資料・履歴 ----

/** 大会の履歴に1行足す（だれが・いつ・何をしたか） */
function logHistory_(eventKey, ctx, text) {
  if (!eventKey) return;
  try {
    appendRow_(SHEETS.HISTORY, { '日時': now_(), eventKey: eventKey, '表示名': (ctx && ctx.name) || '', '内容': String(text).slice(0, 200) });
  } catch (err) {
    console.warn('履歴を残せませんでした: ' + err);
  }
}

/**
 * 大会の資料（要項・申込書・プログラム・地図・リザルトなど）を足す。
 * リンク（主催者のページ）か、ファイル（写真・PDF）。メンバー全員が見られる。足せるのは役員と当番
 */
function addDocAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  const kind = CHOICES.DOC_KINDS.indexOf(p.kind) >= 0 ? p.kind : 'その他';
  const url = String(p.url || '').trim();
  let fileId = '';
  let type = 'link';
  if (p.data) {
    const m = String(p.data).match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) throw new Error('写真かPDFを選んでください。');
    if (m[2].length > 14 * 1024 * 1024) throw new Error('ファイルが大きすぎます（10MBまで）。');
    if (m[1] === 'application/pdf') {
      const name = now_().replace(/[-: ]/g, '').slice(0, 14) + '_' + safeName_(kind) + '_' + safeName_(p.name || 'document') + '.pdf';
      const folder = subfolder_(photoRoot_(), ev['日付'] + ' ' + safeName_(ev['タイトル']));
      const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name));
      appendRow_(SHEETS.PHOTOS, { '日時': now_(), eventKey: ev.eventKey, '予定': ev['タイトル'], userId: ctx.userId, '表示名': ctx.name, 'ファイル名': name, URL: file.getUrl(), 'ファイルID': file.getId(), '種類': '資料' });
      fileId = file.getId();
      type = 'pdf';
    } else {
      fileId = savePhotoFile_(ctx, ev, p.data, '資料').getId();
      type = 'image';
    }
  } else if (!/^https?:\/\/\S+$/.test(url)) {
    throw new Error('リンク（https://…）を入れるか、ファイルを選んでください。');
  }
  const name = String(p.name || '').trim().slice(0, 60) || kind;
  withLock_(() => {
    appendRow_(SHEETS.DOCS, { id: randomKey_().slice(0, 10), eventKey: ev.eventKey, '種類': kind, '名前': name, URL: fileId ? '' : url.slice(0, 300), 'ファイルID': fileId, '形式': type, '追加者': ctx.name, '日時': now_() });
  });
  logHistory_(ev.eventKey, ctx, '資料を追加：' + kind + (name !== kind ? '（' + name + '）' : ''));
  return '資料「' + name + '」を追加しました';
}

function deleteDocAction_(ctx, p) {
  const row = readRows_(SHEETS.DOCS).find((x) => x.id && x.id === p.id);
  if (!row) throw new Error('資料が見つかりません。');
  requireManager_(ctx, row.eventKey);
  withLock_(() => clearRow_(SHEETS.DOCS, row));
  logHistory_(row.eventKey, ctx, '資料を削除：' + row['名前']);
  return '資料を消しました';
}

/** 資料のファイル（写真・PDF）を返す。「資料」シートにあるものだけ */
function docAction_(ctx, p) {
  const row = readRows_(SHEETS.DOCS).find((x) => x.id && x.id === p.id && x['ファイルID']);
  if (!row) throw new Error('資料が見つかりません。');
  const blob = DriveApp.getFileById(row['ファイルID']).getBlob();
  return { name: row['名前'], data: 'data:' + (blob.getContentType() || 'application/octet-stream') + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

/**
 * LINEのブラウザはファイルを保存できないので、ふつうのブラウザで開く保存用のページのリンクを作る（10分だけ・1回だけ使える）
 */
function docLinkAction_(ctx, p) {
  const row = readRows_(SHEETS.DOCS).find((x) => x.id && x.id === p.id && x['ファイルID']);
  if (!row) throw new Error('資料が見つかりません。');
  const token = randomKey_();
  CacheService.getScriptCache().put('dl:' + token, row.id, 600);
  return { url: ScriptApp.getService().getUrl() + '?dl=' + token };
}

/** 保存用のページ（ふつうのブラウザで開く）。リンクは1回だけ使える */
function docDownloadPage_(token) {
  const cache = CacheService.getScriptCache(), id = /^[A-Za-z0-9]+$/.test(token) ? cache.get('dl:' + token) : null;
  const page = (body) => HtmlService.createHtmlOutput('<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><div style="font-family:sans-serif;padding:24px;max-width:560px;margin:auto;line-height:1.7">' + body + '</div>').setTitle(CONFIG.CLUB_NAME + ' 資料');
  if (!id) return page('<h3>リンクの期限が切れました</h3><p>ポータルに戻って、もう一度「PDF」を押してください（リンクは10分・1回だけ使えます）。</p>');
  cache.remove('dl:' + token);
  const row = readRows_(SHEETS.DOCS).find((x) => x.id === id && x['ファイルID']);
  if (!row) return page('<h3>資料が見つかりません</h3>');
  const blob = DriveApp.getFileById(row['ファイルID']).getBlob();
  const type = blob.getContentType() || 'application/pdf', name = String(row['名前'] || '資料').replace(/[\\/:*?"<>|]/g, '_') + (/pdf/.test(type) ? '.pdf' : '');
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return page('<h3>' + esc(row['名前'] || '資料') + '</h3><p><a id="dl" download="' + esc(name) + '" href="data:' + type + ';base64,' + Utilities.base64Encode(blob.getBytes()) + '" style="display:inline-block;background:#c4512f;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:bold;font-size:18px">⬇ PDFを保存する</a></p><p style="color:#5f7079;font-size:14px">保存したら、ファイルアプリや「ダウンロード」から開けます。このページは閉じてかまいません。</p>');
}

/** 資料の小さい画像（PDFは1ページ目）。ドライブの縮小画像を使い、6時間覚えておく。1回に12件まで */
function docThumbsAction_(ctx, p) {
  const rows = {};
  readRows_(SHEETS.DOCS).forEach((x) => { if (x.id && x['ファイルID']) rows[x.id] = x; });
  const cache = CacheService.getScriptCache(), out = {};
  (p.ids || []).slice(0, 12).forEach((id) => {
    const row = rows[id];
    if (!row) return;
    const key = 'dth:' + row['ファイルID'];
    try {
      let data = cache.get(key);
      if (!data) {
        const blob = DriveApp.getFileById(row['ファイルID']).getThumbnail();
        if (!blob) return;
        data = 'data:' + (blob.getContentType() || 'image/png') + ';base64,' + Utilities.base64Encode(blob.getBytes());
        if (data.length < 95000) cache.put(key, data, 21600);
      }
      out[id] = data;
    } catch (err) { console.warn('資料の縮小画像を作れません: ' + id + ' ' + err); }
  });
  return out;
}

/**
 * 手続きの締切（日時）を入れる。例：リレー予選のオーダー提出は当日10:00まで。役員と当番
 * @param {{key: string, kind: string, at: string}} p at は 'yyyy-MM-dd HH:mm'（空なら消す）
 */
function setDeadlineAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  if (CHOICES.TASKS.indexOf(p.kind) < 0) throw new Error('不明な手続きです。');
  const at = String(p.at || '').trim();
  if (at && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) throw new Error('締切の日時が読めません。');
  withLock_(() => {
    let row = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
    if (!row) row = appendRow_(SHEETS.RACES, { eventKey: p.key, '種別': '大会', '対象': '全員', '更新日時': now_() });
    const d = parseDeadlines_(row['手続き期限']);
    if (at) d[p.kind] = at; else delete d[p.kind];
    row['手続き期限'] = JSON.stringify(d);
    updateRow_(SHEETS.RACES, row);
  });
  logHistory_(p.key, ctx, '締切：' + deadlineLabel_(p.kind) + (at ? ' ' + formatDate_(at.slice(0, 10)) + ' ' + at.slice(11) + 'まで' : ' を消す'));
  return at ? deadlineLabel_(p.kind) + 'の締切を入れました' : '';
}

function deadlineLabel_(kind) {
  return { 'エントリー控え': 'エントリーの提出', '参加費支払い': '参加費の支払い', 'リレー予選': 'リレー予選のオーダー', 'リレー決勝': 'リレー決勝のオーダー' }[kind] || kind;
}

// ---- 練習のダウン（お迎えの合図） ----

/**
 * 今日の練習に、ダウンに入った時刻を記録する。どの練習か分からないときは、今の時刻にいちばん近い今日の練習
 * @return {Object|null} 記録した「予定」シートの行
 */
function recordDown_(when, by, eventKey) {
  const date = fmt_(when, 'yyyy-MM-dd');
  const hm = fmt_(when, 'HH:mm');
  return withLock_(() => {
    const todays = readRows_(SHEETS.EVENTS).filter((e) => e['日付'] === date && e['状態'] !== '中止' && (eventKey ? e.eventKey === eventKey : (e['種別'] || guessType_(e['タイトル'])) === '練習'));
    if (!todays.length) return null;
    const dist = (e) => (e['開始'] && e['開始'] !== '終日' ? Math.abs(toMin_(e['終了'] || e['開始']) - toMin_(hm)) : 9999);
    const row = todays.sort((a, b) => dist(a) - dist(b))[0];
    row['ダウン'] = hm;
    updateRow_(SHEETS.EVENTS, row);
    return row;
  });
}

function toMin_(hm) {
  const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? +m[1] * 60 + +m[2] : 0;
}

/** ポータルの「ダウンに入った」ボタン（役員と、その日の当番の家族）。押し直すと時刻を直せる。clear で消す */
function markDownAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  if (ev['日付'] !== today_()) throw new Error('今日の練習だけ記録できます。');
  if (!ctx.admin && !readRows_(SHEETS.DUTIES).some((d) => d.eventKey === p.key && d['家族ID'] === ctx.famId)) throw new Error('この操作は、役員とその日の当番の人だけができます。');
  if (p.clear) {
    withLock_(() => { const row = findEvent_(p.key); row['ダウン'] = ''; updateRow_(SHEETS.EVENTS, row); });
    return 'ダウンの記録を消しました';
  }
  const row = recordDown_(new Date(), ctx.name, p.key);
  return 'ダウン ' + row['ダウン'] + ' を記録しました';
}

/** 予定をまとめて直す（ポータルの「予定を表でまとめて直す」）。直せなかった行は理由を返す */
function bulkEditEventsAction_(ctx, p) {
  let ok = 0;
  const ng = [];
  (p.rows || []).slice(0, 200).forEach((r) => {
    try {
      if (r.cancel) cancelEventAction_(ctx, { key: r.key });
      else editEventAction_(ctx, r);
      ok++;
    } catch (err) {
      const ev = findEvent_(r.key);
      ng.push((ev ? formatDate_(ev['日付']) + ' ' + ev['タイトル'] : '予定') + '：' + String(err.message || err));
    }
  });
  if (ng.length && !ok) throw new Error(ng.join('\n'));
  return ok + '件を直しました' + (ng.length ? '（直せなかったもの：' + ng.join('／') + '）' : '');
}

/**
 * 過去の記録（ポータルを使う前の自己ベストなど）をまとめて入れる（役員）。大会に結びつけなくてよい
 * @param {{rows: {child: string, race: string, record: string, date: string, meet: string, place: string, round: string, memo: string}[]}} p
 */
function addRecordsAction_(ctx, p) {
  const kids = {};
  activeChildren_().forEach((c) => (kids[c.name] = true));
  const ok = [];
  const ng = [];
  // 同じ子・同じ種目・同じ記録・同じ日・同じ大会名は、もう入っていれば入れない（同じ表を2回貼っても2重にならない）
  const sig = (child, race, record, meet) => [String(child).replace(/\s|　/g, ''), String(race).trim(), String(record).trim(), String(meet).trim()].join('|');
  const have = {};
  readRows_(SHEETS.RESULTS).forEach((x) => { if (x['記録']) have[sig(x['子ども'], x['種目'], x['記録'], x['大会・練習'])] = true; });
  let dup = 0;
  (p.rows || []).slice(0, 300).forEach((r, i) => {
    const child = String(r.child || '').trim();
    const race = String(r.race || '').trim().slice(0, 30);
    const record = toHalfWidth_(r.record || '').trim().replace(/\s/g, '').slice(0, 20);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : today_();
    if (!kids[child]) return ng.push((i + 1) + '行目：「' + child + '」というお子さんが登録されていません');
    if (!race || !record) return ng.push((i + 1) + '行目：種目と記録を入れてください');
    const meet = date + ' ' + String(r.meet || '過去の記録').trim().slice(0, 60);
    const k = sig(child, race, record, meet);
    if (have[k]) { dup++; return; }
    have[k] = true;
    ok.push({
      '日時': now_(), eventKey: '', '大会・練習': meet, '子ども': child, '種目': race, '記録': record,
      '順位': String(r.place || '').replace(/[^0-9]/g, '').slice(0, 3), 'ラウンド': CHOICES.ROUNDS.indexOf(r.round) >= 0 ? r.round : '',
      '区分': (r.kind || p.kind) === '練習' || PRACTICE_MEET.test(String(r.meet || '')) ? '練習' : '公式',
      'メモ': String(r.memo || '').slice(0, 100), userId: ctx.userId, '表示名': ctx.name, id: randomKey_().slice(0, 10),
    });
  });
  if (!ok.length && dup && !ng.length) {
    const linked = linkResultsToEvents_();
    return 'どの記録も、もう入っています（' + dup + '件）。2重にはしていません' + (linked ? '。' + linked + '件を、その日の大会・練習に結びつけました' : '');
  }
  if (!ok.length) throw new Error(ng.join('\n') || '入れる記録がありません。');
  withLock_(() => ok.forEach((row) => appendRow_(SHEETS.RESULTS, row)));
  const linked = linkResultsToEvents_();
  return ok.length + '件の記録を入れました' + (linked ? '（' + linked + '件はその日の大会・練習のページにも出ます）' : '') + (dup ? '（' + dup + '件はもう入っていたので、とばしました）' : '') + (ng.length ? '（入れられなかったもの：' + ng.join('／') + '）' : '');
}

// ---- タイムテーブルづくり（コーチ・役員が事前に） ----

/**
 * タイムテーブルの表（種目・時刻・招集・アップ・出る子）をまとめて保存する（役員と当番）。
 *   ・時刻表（タイムテーブル）を入れかえる
 *   ・集合時刻を大会の案内に入れ、表の種目を案内の種目に足す
 *   ・出る子のエントリー（参加・種目）を表にそろえる（表にない種目はそのまま残す）
 * @param {{key: string, meetTime: string, rows: Object[]}} p rows の kids に、出る子の名前
 */
function saveTimetablePlanAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  const rows = (p.rows || []).slice(0, 200);
  saveTimetableAction_(ctx, { key: p.key, rows: rows });
  const kids = {};
  activeChildren_().forEach((c) => (kids[c.name] = c));
  const planRaces = rows.map((r) => String(r.race || '').trim()).filter((r) => r && !/全体/.test(r)).filter((r, i, a) => a.indexOf(r) === i);
  const assigned = {};
  rows.forEach((r) => (r.kids || []).forEach((n) => { if (kids[n]) (assigned[n] = assigned[n] || []).push(String(r.race).trim()); }));
  let changed = 0;
  withLock_(() => {
    let race = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
    if (!race) race = appendRow_(SHEETS.RACES, { eventKey: p.key, '種別': '大会', '対象': '全員', '更新日時': now_() });
    const list = splitNames_(race['種目']);
    planRaces.forEach((r) => { if (list.indexOf(r) < 0) list.push(r); });
    race['種目'] = list.join(',');
    const meet = cleanTime_(p.meetTime || '');
    if (meet) race['集合時刻'] = meet;
    race['時刻表メモ'] = String(p.memo || '').slice(0, 1000);
    race['時刻表下書き'] = '';
    race['更新日時'] = now_();
    updateRow_(SHEETS.RACES, race);
    const entries = readRows_(SHEETS.ENTRIES).filter((x) => x.eventKey === p.key);
    Object.keys(kids).forEach((name) => {
      const mine = (assigned[name] || []).filter((r, i, a) => a.indexOf(r) === i);
      const row = entries.find((x) => x['子ども'] === name);
      const before = row ? splitNames_(row['種目']) : [];
      const next = before.filter((r) => planRaces.indexOf(r) < 0).concat(mine);
      if (!row && !mine.length) return;
      if (row && next.join(',') === before.join(',') && (!mine.length || row['回答'] === '参加')) return;
      const data = { eventKey: p.key, '子ども': name, '回答': mine.length ? '参加' : row['回答'], '種目': next.join(','), '更新者': ctx.name, '更新日時': now_() };
      if (row) updateRow_(SHEETS.ENTRIES, Object.assign(row, data));
      else appendRow_(SHEETS.ENTRIES, Object.assign(data, { '集金': '' }));
      changed++;
    });
  });
  logHistory_(p.key, ctx, 'タイムテーブルを大会に反映（' + rows.length + '種目・エントリー ' + changed + '人を更新）');
  return 'タイムテーブルを大会に反映しました（' + rows.length + '件・エントリー ' + changed + '人を更新）';
}

/** タイムテーブルの下書き（まだ大会には出さない）。役員・当番 */
function saveTimetableDraftAction_(ctx, p) {
  if (!findEvent_(p.key)) throw new Error('大会が見つかりません。');
  requireManager_(ctx, p.key);
  const json = p.clear ? '' : JSON.stringify(p.draft || {});
  if (json.length > 45000) throw new Error('下書きが大きすぎます。種目を減らしてください。');
  withLock_(() => {
    let race = readRows_(SHEETS.RACES).find((r) => r.eventKey === p.key);
    if (!race) race = appendRow_(SHEETS.RACES, { eventKey: p.key, '種別': '大会', '対象': '全員', '更新日時': now_() });
    race['時刻表下書き'] = json;
    updateRow_(SHEETS.RACES, race);
  });
  return p.clear ? '下書きを消しました' : '下書きを保存しました（まだ大会には出ていません）';
}

// ---- アンケート（出欠・投票） ----

/** アンケートをつくる（役員）。選択肢はボタンで答える。家族ごとに1つの回答 */
function savePollAction_(ctx, p) {
  const title = String(p.title || '').trim().slice(0, 80);
  const options = (p.options || []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, 12);
  if (!title) throw new Error('タイトルを入れてください。');
  if (options.length < 2) throw new Error('選択肢を2つ以上入れてください。');
  withLock_(() => appendRow_(SHEETS.POLLS, {
    id: randomKey_().slice(0, 10), 'タイトル': title, '説明': String(p.body || '').slice(0, 1000), '選択肢': JSON.stringify(options), '複数': p.multi ? '○' : '',
    '締切': /^\d{4}-\d{2}-\d{2}$/.test(p.deadline || '') ? p.deadline : '', eventKey: p.key || '', '作成者': ctx.name, '日時': now_(), '終了': '',
  }));
  return 'アンケートをつくりました';
}

function closePollAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.POLLS).find((x) => x.id && x.id === p.id);
    if (!row) throw new Error('アンケートが見つかりません。');
    if (p.remove) clearRow_(SHEETS.POLLS, row);
    else {
      row['終了'] = p.reopen ? '' : '○';
      if (p.reopen && row['締切'] && row['締切'] < today_()) row['締切'] = '';
      updateRow_(SHEETS.POLLS, row);
    }
  });
  return p.remove ? 'アンケートを消しました' : p.reopen ? 'アンケートを再開しました' : 'アンケートを締め切りました';
}

function answerPollAction_(ctx, p) {
  const poll = readRows_(SHEETS.POLLS).find((x) => x.id && x.id === p.id);
  if (!poll) throw new Error('アンケートが見つかりません。');
  if (poll['終了'] === '○' || (poll['締切'] && today_() > poll['締切'])) throw new Error('このアンケートは締め切りました。');
  const options = JSON.parse(poll['選択肢'] || '[]');
  let ans = (p.answers || []).map(String).filter((x) => options.indexOf(x) >= 0);
  if (poll['複数'] !== '○') ans = ans.slice(0, 1);
  withLock_(() => {
    const row = readRows_(SHEETS.ANSWERS).find((x) => x['アンケートid'] === p.id && x['家族ID'] === ctx.famId);
    const data = { 'アンケートid': p.id, '家族ID': ctx.famId, '回答': JSON.stringify(ans), 'コメント': String(p.comment || '').slice(0, 200), '更新者': ctx.name, '日時': now_() };
    if (row) updateRow_(SHEETS.ANSWERS, Object.assign(row, data));
    else appendRow_(SHEETS.ANSWERS, data);
  });
  return ans.length ? '回答しました：' + ans.join('・') : '回答を取り消しました';
}

/** 画面に渡すアンケート（終わってから60日まで）。結果の数・わが家の回答。役員には未回答の家族 */
function pollsFor_(ctx, families) {
  const answers = readRows_(SHEETS.ANSWERS);
  const label = {};
  families.forEach((f) => (label[f.id] = f.label));
  return readRows_(SHEETS.POLLS).filter((x) => x.id).reverse().map((x) => {
    const options = JSON.parse(x['選択肢'] || '[]');
    const mine = answers.filter((a) => a['アンケートid'] === x.id);
    const counts = {};
    options.forEach((o) => (counts[o] = 0));
    const who = {};
    mine.forEach((a) => JSON.parse(a['回答'] || '[]').forEach((o) => { counts[o] = (counts[o] || 0) + 1; (who[o] = who[o] || []).push(label[a['家族ID']] || a['更新者']); }));
    const my = mine.find((a) => a['家族ID'] === ctx.famId);
    const closed = x['終了'] === '○' || (x['締切'] && today_() > x['締切']);
    const answered = mine.filter((a) => JSON.parse(a['回答'] || '[]').length).map((a) => a['家族ID']);
    return {
      id: x.id, title: x['タイトル'], body: x['説明'], options: options, multi: x['複数'] === '○', deadline: x['締切'], key: x.eventKey, by: x['作成者'], at: x['日時'], closed: closed,
      counts: counts, who: who, total: answered.length, families: families.length, mine: my ? JSON.parse(my['回答'] || '[]') : [], myComment: my ? my['コメント'] : '',
      unanswered: ctx.admin ? families.filter((f) => answered.indexOf(f.id) < 0).map((f) => f.label) : [],
    };
  }).filter((p) => !p.closed || String(p.at).slice(0, 10) >= addDays_(today_(), -60));
}

// ---- 集金（年会費・ユニフォーム代など） ----

function saveFeeAction_(ctx, p) {
  const name = String(p.name || '').trim().slice(0, 40);
  const amount = Number(toHalfWidth_(p.amount || '').replace(/[^0-9]/g, ''));
  if (!name) throw new Error('名前を入れてください（例：年会費）。');
  if (!amount) throw new Error('金額を入れてください。');
  withLock_(() => appendRow_(SHEETS.FEES, {
    id: randomKey_().slice(0, 10), '名前': name, '金額': String(amount), '対象': String(p.target || '全員').slice(0, 20),
    '期限': /^\d{4}-\d{2}-\d{2}$/.test(p.deadline || '') ? p.deadline : '', 'メモ': String(p.memo || '').slice(0, 200), '作成者': ctx.name, '日時': now_(), '終了': '',
  }));
  return '集金「' + name + '」をつくりました';
}

function closeFeeAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.FEES).find((x) => x.id && x.id === p.id);
    if (!row) throw new Error('見つかりません。');
    if (p.remove) clearRow_(SHEETS.FEES, row);
    else { row['終了'] = p.reopen ? '' : '○'; updateRow_(SHEETS.FEES, row); }
  });
  return p.remove ? '集金を消しました' : p.reopen ? '集金を再開しました' : '集金を終わりにしました';
}

function setFeePaidAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.FEE_PAID).find((x) => x['集金id'] === p.id && x['子ども'] === p.child);
    const data = { '集金id': p.id, '子ども': p.child, '状態': p.paid ? '済' : '', '更新者': ctx.name, '日時': now_() };
    if (row) updateRow_(SHEETS.FEE_PAID, Object.assign(row, data));
    else appendRow_(SHEETS.FEE_PAID, data);
  });
  return '';
}

/** 画面に渡す集金。対象の子ども（学年で決まる）と、済んだ子 */
function feesFor_(ctx, children) {
  const paid = readRows_(SHEETS.FEE_PAID).filter((x) => x['状態'] === '済');
  return readRows_(SHEETS.FEES).filter((x) => x.id).reverse().map((x) => {
    // 役員以外には、自分の子の分だけ見せる（だれが払ったかは役員だけ）
    const target = children.filter((c) => inTarget_(x['対象'], c.grade) && (ctx.admin || c.parents.indexOf(ctx.userId) >= 0)).map((c) => c.name);
    return {
      id: x.id, name: x['名前'], amount: Number(x['金額']) || 0, target: x['対象'], deadline: x['期限'], memo: x['メモ'], closed: x['終了'] === '○', at: x['日時'], remindAt: ctx.admin ? x['催促'] || '' : '',
      kids: target, paid: paid.filter((y) => y['集金id'] === x.id && target.indexOf(y['子ども']) >= 0).map((y) => y['子ども']),
    };
  }).filter((f) => !f.closed || String(f.at).slice(0, 10) >= addDays_(today_(), -120) || (ctx.admin && String(f.at).slice(0, 10) >= fyStart_(today_())));
}

// ---- 練習の出席（✓ を押した子）と、練習中のタイム計測 ----

function clearAttend_(date, child) {
  readRows_(SHEETS.ATTEND).filter((x) => x['日付'] === date && x['子ども'] === child).forEach((x) => clearRow_(SHEETS.ATTEND, x));
}

/** 練習に「出席」と答える（on=false で取り消し）。出席にすると、その日の休みの連絡は取り消す */
function setAttendAction_(ctx, p) {
  requireMyChild_(ctx, p.child);
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  const date = ev['日付'];
  if (date < today_() && !ctx.admin) throw new Error('過ぎた日の出欠は変えられません。');
  withLock_(() => {
    clearAttend_(date, p.child);
    if (!p.on) return;
    readRows_(SHEETS.ABSENCES).filter((a) => a.id && a['日付'] === date && a['子ども'] === p.child).forEach((a) => clearRow_(SHEETS.ABSENCES, a));
    appendRow_(SHEETS.ATTEND, { '日付': date, eventKey: p.key, '子ども': p.child, userId: ctx.userId, '表示名': ctx.name, '日時': now_() });
  });
  return p.on ? p.child + '：出席にしました' : '';
}

/**
 * 練習で測ったタイムを、子どもごとの練習の記録として入れる（役員とその日の当番）。
 * 同じ練習・同じ子・同じ距離・同じ本目は上書き。記録を空にすると消す。
 * @param {{key: string, name: string, run: number, rows: {child: string, race: string, record: string}[]}} p
 */
function saveTimesAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('練習が見つかりません。');
  requireManager_(ctx, p.key);
  const kids = {};
  activeChildren_().forEach((c) => (kids[c.name] = true));
  const name = String(p.name || '').trim().slice(0, 20);
  const run = Math.max(1, Math.min(9, Number(p.run) || 1));
  const memo = (name ? name + ' ' : '') + run + '本目';
  let saved = 0, removed = 0;
  withLock_(() => {
    const all = readRows_(SHEETS.RESULTS);
    (p.rows || []).slice(0, 200).forEach((r) => {
      const child = String(r.child || '').trim();
      const race = String(r.race || '').trim().slice(0, 30);
      const record = toHalfWidth_(r.record || '').trim().replace(/\s/g, '').slice(0, 20);
      if (!kids[child] || !race) return;
      const old = all.find((x) => x.eventKey === p.key && x['子ども'] === child && x['メモ'] === memo);
      if (!record) { if (old) { clearRow_(SHEETS.RESULTS, old); removed++; } return; }
      if (old) {
        if (old['記録'] === record && old['種目'] === race) return;
        Object.assign(old, { '種目': race, '記録': record, '日時': now_(), userId: ctx.userId, '表示名': ctx.name });
        updateRow_(SHEETS.RESULTS, old);
      } else {
        appendRow_(SHEETS.RESULTS, {
          '日時': now_(), eventKey: p.key, '大会・練習': ev['日付'] + ' ' + (ev['タイトル'] || '練習'), '子ども': child, '種目': race, '記録': record,
          '順位': '', 'ラウンド': '', '区分': '練習', 'メモ': memo, userId: ctx.userId, '表示名': ctx.name, id: randomKey_().slice(0, 10),
        });
      }
      saved++;
    });
  });
  if (!saved && !removed) return '変わったところはありません';
  return memo + 'のタイムを' + saved + '人分保存しました' + (removed ? '（' + removed + '人分を消しました）' : '');
}

// ---- 自主トレ（ふだんの日の個人トレーニングの記録）。見られるのは、その子の家族だけ ----

function myKidNames_(ctx) {
  return childrenOf_(ctx.userId).map((c) => c.name);
}

/** 自主トレを見せる範囲：子どもの名前 → 'coach'（コーチに見せる）／'all'（みんなに見せる）。家族だけの子は入らない */
function trainShareLevels_() {
  const lv = {};
  readRows_(SHEETS.TRAIN_SHARE).forEach((x) => {
    if (!x['子ども']) return;
    const v = x['公開'] === '全員' ? 'all' : x['公開'] === '○' ? 'coach' : '';
    if (v) lv[x['子ども']] = v; else delete lv[x['子ども']];
  });
  return lv;
}

/** この人が（わが家の子のほかに）見られる子：コーチは「コーチ」「みんな」の子、ほかの人は「みんな」の子 */
function viewableTrainKids_(ctx) {
  const lv = trainShareLevels_();
  return Object.keys(lv).filter((k) => lv[k] === 'all' || (ctx.coach && lv[k] === 'coach'));
}

/** コーチとやりとりできる子（コーチに見せている子） */
function coachThreadKids_(ctx) {
  if (!ctx.coach) return [];
  const lv = trainShareLevels_();
  return Object.keys(lv);
}

/** mine：わが家の子の見せる範囲／kids：わが家のほかに見られる子（学年・範囲つき） */
function trainShareFor_(ctx, children) {
  const lv = trainShareLevels_();
  const myKids = children.filter((c) => c.parents.indexOf(ctx.userId) >= 0).map((c) => c.name);
  const view = viewableTrainKids_(ctx);
  const mine = {};
  myKids.forEach((k) => (mine[k] = lv[k] || ''));
  return {
    mine: mine,
    kids: children.filter((c) => view.indexOf(c.name) >= 0 && myKids.indexOf(c.name) < 0).map((c) => ({ name: c.name, grade: c.grade, level: lv[c.name] })),
  };
}

function setTrainShareAction_(ctx, p) {
  if (myKidNames_(ctx).indexOf(p.child) < 0) throw new Error('わが家のお子さんを選んでください。');
  const level = p.level !== undefined ? p.level : p.on ? 'coach' : '';
  const v = level === 'all' ? '全員' : level === 'coach' ? '○' : '';
  withLock_(() => {
    const row = readRows_(SHEETS.TRAIN_SHARE).find((x) => x['子ども'] === p.child);
    const data = { '子ども': p.child, '公開': v, '更新者': ctx.name, '日時': now_() };
    if (row) { Object.assign(row, data); updateRow_(SHEETS.TRAIN_SHARE, row); } else appendRow_(SHEETS.TRAIN_SHARE, data);
  });
  return p.child + 'の自主トレを、' + (v === '全員' ? 'みんなに見せる' : v ? 'コーチに見せる' : '家族だけが見る') + 'ようにしました';
}

// ---- 自主トレへのコーチのコメント（その子の家族とコーチのやりとり） ----

function canTrainThread_(ctx, child) {
  return myKidNames_(ctx).indexOf(child) >= 0 || coachThreadKids_(ctx).indexOf(child) >= 0;
}

function trainCommentsFor_(ctx, children) {
  const kids = myKidNames_(ctx).concat(coachThreadKids_(ctx));
  if (!kids.length) return { list: [], read: {} };
  const read = {};
  readRows_(SHEETS.TRAIN_SHARE).forEach((x) => { if (kids.indexOf(x['子ども']) >= 0) read[x['子ども']] = x['家族既読'] || ''; });
  const list = readRows_(SHEETS.TRAIN_COMMENTS).filter((x) => x.id && kids.indexOf(x['子ども']) >= 0).map((x) => ({
    id: x.id, child: x['子ども'], text: x['本文'], by: x['表示名'], coach: x['コーチ'] === '○', at: x['日時'], mine: x.userId === ctx.userId,
  }));
  return { list: list, read: read };
}

function addTrainCommentAction_(ctx, p) {
  if (!canTrainThread_(ctx, p.child)) throw new Error('この子の自主トレには書きこめません。');
  const text = String(p.text || '').trim().slice(0, 500);
  if (!text) throw new Error('コメントを書いてください。');
  const isFamily = myKidNames_(ctx).indexOf(p.child) >= 0;
  withLock_(() => appendRow_(SHEETS.TRAIN_COMMENTS, {
    id: randomKey_().slice(0, 10), '子ども': p.child, '本文': text, userId: ctx.userId, '表示名': ctx.name, 'コーチ': ctx.coach && !isFamily ? '○' : '', '日時': now_(),
  }));
  return 'コメントしました';
}

function deleteTrainCommentAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.TRAIN_COMMENTS).find((x) => x.id && x.id === p.id);
    if (!row || row.userId !== ctx.userId) throw new Error('消せるコメントが見つかりません。');
    clearRow_(SHEETS.TRAIN_COMMENTS, row);
  });
  return 'コメントを消しました';
}

/** 家族が自主トレを開いたら、コーチのコメントを「読んだ」にする */
function markTrainReadAction_(ctx, p) {
  if (myKidNames_(ctx).indexOf(p.child) < 0) return '';
  withLock_(() => {
    const row = readRows_(SHEETS.TRAIN_SHARE).find((x) => x['子ども'] === p.child);
    if (row) { row['家族既読'] = now_(); updateRow_(SHEETS.TRAIN_SHARE, row); } else appendRow_(SHEETS.TRAIN_SHARE, { '子ども': p.child, '公開': '', '更新者': ctx.name, '日時': now_(), '家族既読': now_() });
  });
  return '';
}

/** コーチにする・外す（役員だけ）。コーチは、見せてもらっている子の自主トレを見られる */
function setCoachAction_(ctx, p) {
  withLock_(() => {
    const f = findFamily_(p.userId);
    if (!f) throw new Error('見つかりません。');
    f['コーチ'] = p.on ? '○' : '';
    f['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
  });
  return p.on ? 'コーチにしました' : 'コーチから外しました';
}

function trainingFor_(ctx, children) {
  const own = children.filter((c) => c.parents.indexOf(ctx.userId) >= 0).map((c) => c.name);
  const mine = own.concat(viewableTrainKids_(ctx));
  if (!mine.length) return [];
  const from = addDays_(today_(), -400);
  // Strava から取り込んだ記録（id が sv…）は、Strava の決まりで、その家族だけに見せる
  return readRows_(SHEETS.TRAINING)
    .filter((x) => x.id && mine.indexOf(x['子ども']) >= 0 && x['日付'] >= from && (!/^sv/.test(x.id) || own.indexOf(x['子ども']) >= 0))
    .map((x) => ({ strava: /^sv/.test(x.id), id: x.id, date: x['日付'], child: x['子ども'], kind: x['種類'], km: Number(x['距離km']) || 0, min: Number(x['時間分']) || 0, count: Number(x['回数']) || 0, feel: x['調子'], memo: x['メモ'] }));
}

/** 自主トレを入れる・直す（id があれば直す） */
function saveTrainingAction_(ctx, p) {
  if (myKidNames_(ctx).indexOf(p.child) < 0) throw new Error('わが家のお子さんを選んでください。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || '')) throw new Error('日にちを選んでください。');
  if (p.date > today_()) throw new Error('先の日の記録は入れられません。');
  const kind = String(p.kind || '').trim().slice(0, 20);
  if (!kind) throw new Error('何をしたかを選んでください。');
  const num = (v, max) => { const n = Number(toHalfWidth_(String(v || '')).replace(/[^0-9.]/g, '')); return n > 0 ? Math.min(n, max) : 0; };
  const row = {
    '日付': p.date, '子ども': p.child, '種類': kind, '距離km': num(p.km, 100) ? String(Math.round(num(p.km, 100) * 100) / 100) : '',
    '時間分': num(p.min, 600) ? String(Math.round(num(p.min, 600))) : '', '回数': num(p.count, 10000) ? String(Math.round(num(p.count, 10000))) : '',
    '調子': ['◎', '○', '△'].indexOf(p.feel) >= 0 ? p.feel : '', 'メモ': String(p.memo || '').slice(0, 200), userId: ctx.userId, '表示名': ctx.name, '日時': now_(),
  };
  if (!row['距離km'] && !row['時間分'] && !row['回数'] && !row['メモ']) throw new Error('距離・時間・回数のどれかを入れてください。');
  withLock_(() => {
    const old = p.id ? readRows_(SHEETS.TRAINING).find((x) => x.id && x.id === p.id) : null;
    if (old) {
      if (myKidNames_(ctx).indexOf(old['子ども']) < 0) throw new Error('直せる記録が見つかりません。');
      Object.assign(old, row);
      updateRow_(SHEETS.TRAINING, old);
      ctx.savedId = old.id;
    } else {
      ctx.savedId = randomKey_().slice(0, 10);
      appendRow_(SHEETS.TRAINING, Object.assign({ id: ctx.savedId }, row));
    }
  });
  return p.child + '：' + kind + 'を記録しました';
}

function deleteTrainingAction_(ctx, p) {
  withLock_(() => {
    const old = readRows_(SHEETS.TRAINING).find((x) => x.id && x.id === p.id);
    if (!old || myKidNames_(ctx).indexOf(old['子ども']) < 0) throw new Error('消せる記録が見つかりません。');
    clearRow_(SHEETS.TRAINING, old);
  });
  return '記録を消しました';
}

// ---- 練習に参加した時間の積み上げ（休みの連絡がなかった練習を、参加として数える） ----

/**
 * 子どもごとの、月ごとの練習時間（分）と、出た大会の数。1年分。
 * 役員・コーチにはクラブ全員、ほかの人にはわが家の子だけ。
 * @return {{kids: Object<string, {m: Object<string, number>, n: number, races: number}>}}
 */
function participationFor_(ctx, children) {
  const today = today_(), from = addDays_(today, -365);
  const full = ctx.admin || ctx.coach;
  const visible = (full ? children : children.filter((c) => c.parents.indexOf(ctx.userId) >= 0)).map((c) => c.name);
  const names = children.map((c) => c.name); // 平均を出すため、計算は全員分
  const out = {};
  names.forEach((n) => (out[n] = { m: {}, n: 0, races: 0 }));
  if (!visible.length) return { kids: {}, avg: {} };
  const off = {};
  readRows_(SHEETS.ABSENCES).forEach((a) => { if (a.id && a['日付'] >= from) off[a['日付'] + '|' + a['子ども']] = true; });
  const raceKeys = {};
  readRows_(SHEETS.RACES).forEach((r) => (raceKeys[r.eventKey] = true));
  const events = readRows_(SHEETS.EVENTS).filter((e) => e['日付'] >= from && e['日付'] <= today && e['状態'] !== '中止');
  events.forEach((e) => {
    const type = e['種別'] || guessType_(e['タイトル']);
    if (type !== '練習' || raceKeys[e.eventKey]) return;
    if (e['日付'] === today && e['終了'] && toMin_(e['終了']) > toMin_(fmt_(new Date(), 'HH:mm'))) return; // 今日の練習は終わってから
    const len = e['開始'] && e['開始'] !== '終日' && e['終了'] ? Math.max(0, toMin_(e['終了']) - toMin_(e['開始'])) : 90;
    if (!len) return;
    const mon = e['日付'].slice(0, 7);
    names.forEach((n) => {
      if (off[e['日付'] + '|' + n]) return;
      out[n].m[mon] = (out[n].m[mon] || 0) + len;
      out[n].n++;
    });
  });
  const past = {};
  events.forEach((e) => (past[e.eventKey] = true));
  readRows_(SHEETS.ENTRIES).forEach((x) => { if (past[x.eventKey] && x['回答'] === '参加' && out[x['子ども']]) out[x['子ども']].races++; });
  // 1年の合計時間の平均：チーム・学年・学年と男女。保護者には3人以上の組だけ（だれの時間か分からないように）
  const groups = {};
  const add = (k, v) => { const g = groups[k] || (groups[k] = { sum: 0, n: 0 }); g.sum += v; g.n++; };
  children.forEach((c) => {
    const total = Object.keys(out[c.name].m).reduce((a, m) => a + out[c.name].m[m], 0);
    add('team', total);
    if (c.grade) add('g' + c.grade, total);
    if (c.grade && c.sex) add('g' + c.grade + c.sex, total);
  });
  const avg = {};
  Object.keys(groups).forEach((k) => { if (full || groups[k].n >= 3) avg[k] = { min: Math.round(groups[k].sum / groups[k].n), n: groups[k].n }; });
  const kids = {};
  visible.forEach((n) => (kids[n] = out[n]));
  return { kids: kids, avg: avg };
}

// ---- 役員になる：申請して役員が承認する／合言葉（役員の番号）を入れる／役員がだれもいなければすぐ役員 ----

function adminCode_(renew) {
  const props = PropertiesService.getScriptProperties();
  let code = props.getProperty('ADMIN_CODE');
  if (!code || renew) {
    code = String(Math.floor(100000 + Math.random() * 900000));
    props.setProperty('ADMIN_CODE', code);
  }
  return code;
}

/** 役員の番号を見る・作りなおす（役員だけ） */
function adminCodeAction_(ctx, p) {
  return { code: adminCode_(!!p.renew) };
}

/** 家族ごと役員にする（家族のみんなの行も） */
function makeAdmin_(f) {
  familyRowsOf_(readRows_(SHEETS.FAMILIES), famIdOf_(f)).forEach((x) => {
    x['役員'] = '○';
    x['役員申請'] = '';
    x['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, x);
  });
}

/**
 * 役員になりたいと申請する。code（役員の番号）が合えば、すぐ役員。
 * 役員がひとりもいないときも、すぐ役員（最初の設定のため）。cancel で申請を取り下げる
 */
function requestAdminAction_(ctx, p) {
  if (ctx.admin) return 'すでに役員です';
  const code = String(p.code || '').replace(/[^0-9]/g, '');
  return withLock_(() => {
    const rows = readRows_(SHEETS.FAMILIES);
    const f = rows.find((x) => x.userId === ctx.userId);
    if (!f) throw new Error('見つかりません。');
    if (p.cancel) { f['役員申請'] = ''; updateRow_(SHEETS.FAMILIES, f); return '役員の申請を取り下げました'; }
    if (!rows.some(isAdminRow_)) { makeAdmin_(f); return '役員がまだいなかったので、役員になりました'; }
    if (code) {
      if (code !== adminCode_(false)) throw new Error('役員の番号がちがいます。役員の人に「管理」→「メンバーと役員」で番号を見てもらってください。');
      makeAdmin_(f);
      return '役員になりました';
    }
    f['役員申請'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
    return '役員の申請をしました。役員の人が「管理」→「メンバーと役員」で承認すると、「管理」が出ます';
  });
}

/** 役員の申請を承認する・断る（役員だけ） */
function answerAdminAction_(ctx, p) {
  return withLock_(() => {
    const f = findFamily_(p.userId);
    if (!f) throw new Error('見つかりません。');
    if (p.ok) { makeAdmin_(f); return (f['表示名'] || '') + 'さんの家族を役員にしました'; }
    familyRowsOf_(readRows_(SHEETS.FAMILIES), famIdOf_(f)).forEach((x) => { x['役員申請'] = ''; updateRow_(SHEETS.FAMILIES, x); });
    return '申請を断りました';
  });
}

/** 家族の係（会計・記録係など）を決める（役員だけ）。家族のみんなの行もそろえる */
function setRoleAction_(ctx, p) {
  const role = String(p.role || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  withLock_(() => {
    const rows = familyRowsOf_(readRows_(SHEETS.FAMILIES), String(p.fam || ''));
    if (!rows.length) throw new Error('家族が見つかりません。');
    rows.forEach((x) => { x['係'] = role; x['更新日時'] = now_(); updateRow_(SHEETS.FAMILIES, x); });
  });
  return role ? '係を「' + role + '」にしました' : '係を外しました';
}

// ---- 管理者（ポータルの持ち主）：Apps Script の setup のログに出る番号を入れた人。一人ずつ ----

function ownerCode_() {
  const props = PropertiesService.getScriptProperties();
  let code = props.getProperty('OWNER_CODE');
  if (!code) { code = String(Math.floor(10000000 + Math.random() * 90000000)); props.setProperty('OWNER_CODE', code); }
  return code;
}

/** 管理者の番号を入れて管理者になる（番号は Apps Script の持ち主だけがログで見られる） */
function becomeOwnerAction_(ctx, p) {
  const code = String(p.code || '').replace(/[^0-9]/g, '');
  const now = Date.now(), props = PropertiesService.getScriptProperties();
  const lock = Number(props.getProperty('OWNER_LOCK_' + ctx.userId) || 0);
  if (lock > now) throw new Error('まちがいが続いたので、しばらくしてからもう一度ためしてください。');
  if (!code || code !== ownerCode_()) {
    const miss = Number(props.getProperty('OWNER_MISS_' + ctx.userId) || 0) + 1;
    props.setProperty('OWNER_MISS_' + ctx.userId, String(miss));
    if (miss >= 5) { props.setProperty('OWNER_LOCK_' + ctx.userId, String(now + 30 * 60000)); props.deleteProperty('OWNER_MISS_' + ctx.userId); }
    throw new Error('管理者の番号がちがいます。Apps Script で「setup」か「showOwnerCode」を実行すると、ログに番号が出ます。');
  }
  props.deleteProperty('OWNER_MISS_' + ctx.userId);
  withLock_(() => {
    const f = findFamily_(ctx.userId);
    f['管理者'] = '○';
    f['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
  });
  return '管理者になりました';
}

/** 管理者にする・外す（管理者だけ）。管理者が一人もいなくなる操作はできない */
function setOwnerAction_(ctx, p) {
  if (!ctx.owner) throw new Error('この操作は管理者だけができます。');
  withLock_(() => {
    const rows = readRows_(SHEETS.FAMILIES);
    const f = rows.find((x) => x.userId === p.userId);
    if (!f) throw new Error('見つかりません。');
    if (!p.on && !rows.some((x) => x.userId !== f.userId && isOwner_(x))) throw new Error('管理者が一人もいなくなるので、外せません。');
    f['管理者'] = p.on ? '○' : '';
    f['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, f);
  });
  return p.on ? '管理者にしました' : '管理者から外しました';
}

// ---- 名簿：役員が子どもの名前・学年・男女をまとめて入れる。保護者が同じ名前で登録すると、その子に結びつく ----

/** @param {{rows: {name: string, grade: number, sex: string}[]}} p */
function saveRosterAction_(ctx, p) {
  const list = (p.rows || []).slice(0, 200).map((r) => ({
    name: String(r.name || '').trim().replace(/\s+/g, ' ').slice(0, 30),
    grade: Math.max(0, Math.min(6, Number(toHalfWidth_(String(r.grade || '')).replace(/[^0-9]/g, '')) || 0)),
    sex: /男/.test(r.sex || '') ? '男' : /女/.test(r.sex || '') ? '女' : '',
  })).filter((r) => r.name);
  if (!list.length) throw new Error('名前を入れてください。');
  let added = 0, updated = 0;
  withLock_(() => {
    const rows = readRows_(SHEETS.CHILDREN);
    list.forEach((c) => {
      const row = rows.find((r) => sameKidName_(r['名前'], c.name));
      if (row) {
        if (preferSpacedName_(row['名前'], c.name)) renameKid_(row, c.name);
        row['名簿'] = '○';
        if (c.grade) row['学年'] = String(c.grade);
        if (c.sex) row['性別'] = c.sex;
        row['更新日時'] = now_();
        updateRow_(SHEETS.CHILDREN, row);
        updated++;
      } else {
        const r = { '名前': c.name, '学年': c.grade ? String(c.grade) : '', '保護者userId': '', '性別': c.sex, '更新日時': now_(), '名簿': '○' };
        appendRow_(SHEETS.CHILDREN, r);
        rows.push(r);
        added++;
      }
    });
  });
  return '名簿に' + added + '人を入れました' + (updated ? '（' + updated + '人は学年などを直しました）' : '');
}

/** 名簿から外す。保護者が登録していない子は消える（記録はスプレッドシートに残る） */
function removeRosterAction_(ctx, p) {
  withLock_(() => {
    const row = readRows_(SHEETS.CHILDREN).find((r) => r['名前'] && sameKidName_(r['名前'], p.name));
    if (!row) throw new Error('見つかりません。');
    if (splitNames_(row['保護者userId']).length) { row['名簿'] = ''; row['更新日時'] = now_(); updateRow_(SHEETS.CHILDREN, row); }
    else clearRow_(SHEETS.CHILDREN, row);
  });
  return p.name + 'を名簿から外しました';
}

/**
 * 卒業・退部（役員）：その子の記録を OB の記録（名前はイニシャル）にして、名簿から外す。
 * 公式の記録は区分「OB」になり、記録表の「歴代（OBも）」で見られる。練習の記録は残すが、もう表には出ない。
 * 例：「OB Y.R.（2026年度卒）」「OB Y.R.（元部員）」
 */
function graduateKidAction_(ctx, p) {
  const ini = String(p.initials || '').toUpperCase().replace(/[\s　．。]/g, '.').replace(/\.+/g, '.').replace(/^([A-Z])\.?([A-Z])\.?$/, '$1.$2.');
  if (!/^[A-Z]\.[A-Z]\.$/.test(ini)) throw new Error('イニシャルは「Y.R.」のように、名字・名前の頭文字（ローマ字）で入れてください。');
  const t = new Date(now_().slice(0, 10)), fy = t.getMonth() + 1 >= 4 ? t.getFullYear() : t.getFullYear() - 1;
  const label = 'OB ' + ini + (p.kind === '退部' ? '（元部員）' : '（' + (Number(p.fy) || fy) + '年度卒）');
  let n = 0;
  withLock_(() => {
    const row = readRows_(SHEETS.CHILDREN).find((r) => r['名前'] && sameKidName_(r['名前'], p.name));
    if (!row) throw new Error('見つかりません。');
    readRows_(SHEETS.RESULTS).forEach((r) => {
      if (!sameKidName_(r['子ども'], row['名前'])) return;
      r['子ども'] = label; if (r['区分'] !== '練習') r['区分'] = 'OB';
      updateRow_(SHEETS.RESULTS, r); n++;
    });
    clearRow_(SHEETS.CHILDREN, row);
  });
  return String(p.name).trim() + 'を' + (p.kind === '退部' ? '退部' : '卒業') + 'にしました（記録' + n + '件は「' + label + '」として残ります）';
}

/** 2重に入った記録（同じ子・種目・記録・大会名・区分）を、1つだけ残して消す（役員） */
function removeDuplicateRecordsAction_(ctx) {
  let n = 0;
  withLock_(() => {
    const seen = {};
    readRows_(SHEETS.RESULTS).forEach((x) => {
      if (!x['記録']) return;
      const k = [String(x['子ども']).replace(/\s|　/g, ''), x['種目'], x['記録'], x['大会・練習'], x['区分'], x['メモ']].join('|');
      if (seen[k]) { clearRow_(SHEETS.RESULTS, x); n++; } else seen[k] = true;
    });
  });
  return n ? '2重になっていた記録を' + n + '件消しました' : '2重になっている記録はありません';
}

/**
 * 大会・練習に結びついていない記録を、同じ日の予定に結びつける（大会のページの「結果」に出るように）。
 * 公式の記録はその日の大会に、練習の記録はその日の練習に。その日にひとつだけあるときだけ結びつける。
 * @return {number} 結びつけた件数
 */
function linkResultsToEvents_() {
  const raceKeys = {};
  readRows_(SHEETS.RACES).forEach((r) => (raceKeys[r.eventKey] = true));
  const byDate = {};
  readRows_(SHEETS.EVENTS).forEach((e) => {
    if (!e.eventKey || e['状態'] === '中止') return;
    const race = raceKeys[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習';
    const d = byDate[e['日付']] || (byDate[e['日付']] = { race: [], prac: [] });
    d[race ? 'race' : 'prac'].push(e.eventKey);
  });
  let n = 0;
  withLock_(() => {
    readRows_(SHEETS.RESULTS).forEach((x) => {
      if (!x['記録'] || x.eventKey) return;
      const d = byDate[String(x['大会・練習'] || '').slice(0, 10)];
      if (!d) return;
      const list = x['区分'] === '練習' ? d.prac : d.race;
      if (list.length !== 1) return;
      x.eventKey = list[0];
      updateRow_(SHEETS.RESULTS, x);
      n++;
    });
  });
  return n;
}

/** 大会名が練習のものか（加速走・ダッシュ・1周走など） */
const PRACTICE_MEET = /加速|練習|ダッシュ|1周|一周|坂道|タイム走|計測|トライアル/;

/**
 * 練習の記録なのに「公式」で入ってしまったもの（大会名が加速走など）を「練習」に直す（役員）。
 * 大会に結びついていたら外して、その日の練習に結びつけなおす
 */
function fixPracticeKindsAction_(ctx) {
  const raceKeys = {};
  readRows_(SHEETS.RACES).forEach((r) => (raceKeys[r.eventKey] = true));
  const isRace = {};
  readRows_(SHEETS.EVENTS).forEach((e) => { isRace[e.eventKey] = raceKeys[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習'; });
  let n = 0;
  withLock_(() => {
    readRows_(SHEETS.RESULTS).forEach((x) => {
      if (!x['記録'] || x['区分'] === '練習') return;
      const meet = String(x['大会・練習'] || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '');
      if (!PRACTICE_MEET.test(meet)) return;
      x['区分'] = '練習';
      if (x.eventKey && isRace[x.eventKey]) x.eventKey = '';
      updateRow_(SHEETS.RESULTS, x);
      n++;
    });
  });
  const linked = linkResultsToEvents_();
  return n ? n + '件を「練習」の記録に直しました' + (linked ? '（' + linked + '件をその日の練習に結びつけました）' : '') : '直す記録はありませんでした';
}

// ---- 当番表の取り込み：「日付・種類・当番（名字）」の表から、まとめて当番を入れる ----

/**
 * 名字（と下の名前の頭）から家族をさがす。例：「川辺(り)」→ 川辺 りく の家族。
 * 保護者がまだ登録していない子の家族は 'kid:子どもの名前' にしておき、登録されたら読むときに家族に結びつける。
 * @return {{fam: string}|{error: string}}
 */
function dutyFamOf_(token, kids, famOfUser) {
  const t = String(token || '').replace(/[（(]サブ(?:当番)?[)）]/g, '').trim();
  const m = t.match(/^(.+?)\s*[（(]\s*(.+?)\s*[)）]$/);
  const sur = (m ? m[1] : t).replace(/\s|　/g, ''), hint = m ? m[2] : '';
  if (!sur) return { error: '' };
  let hit = kids.filter((k) => k.name.replace(/\s|　/g, '').indexOf(sur) === 0);
  if (hint) hit = hit.filter((k) => k.name.replace(/\s|　/g, '').slice(sur.length).indexOf(hint) === 0);
  if (!hit.length) return { error: '「' + t + '」の子が名簿にいません' };
  const fams = hit.map((k) => { const u = k.parents.find((p) => famOfUser[p]); return u ? famOfUser[u] : 'kid:' + k.name; });
  const uniq = fams.filter((f, i) => fams.indexOf(f) === i);
  // 同じ名字の子が2人いて、どちらも保護者がまだのときは、きょうだいとして1つの家族にする
  if (uniq.length > 1 && !hint && uniq.every((f) => /^kid:/.test(f))) return { fam: uniq[0] };
  if (uniq.length > 1) return { error: '「' + t + '」はだれか分かりません（「' + sur + '(下の名前の1文字)」と書いてください）' };
  return { fam: uniq[0] };
}

/**
 * 当番表を取り込む（役員）。rows：{date: 'yyyy-MM-dd', type: '練習'|'大会', names: '海野・川辺(り)'}
 * その日の予定（練習・大会）があれば結びつけ、なければ日付だけで入れておく（あとで予定ができたら読むときに結びつく）。
 */
function importDutiesAction_(ctx, p) {
  const kids = activeChildren_();
  const famOfUser = {};
  readRows_(SHEETS.FAMILIES).forEach((f) => (famOfUser[f.userId] = famIdOf_(f)));
  const raceKeys = {};
  readRows_(SHEETS.RACES).forEach((r) => (raceKeys[r.eventKey] = true));
  const events = readRows_(SHEETS.EVENTS).filter((e) => e.eventKey && e['状態'] !== '中止');
  const ng = [];
  let added = 0, linked = 0, same = 0;
  withLock_(() => {
    const all = readRows_(SHEETS.DUTIES);
    (p.rows || []).slice(0, 400).forEach((r, i) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) return ng.push((i + 1) + '行目：日付が読めません');
      const type = r.type === '大会' ? '大会' : '練習';
      const ev = events.find((e) => e['日付'] === r.date && ((raceKeys[e.eventKey] || (e['種別'] || guessType_(e['タイトル'])) !== '練習') === (type === '大会')));
      String(r.names || '').split(/[・、,，\/]/).map((x) => x.trim()).filter((x) => x && x !== 'なし').forEach((token) => {
        const f = dutyFamOf_(token, kids, famOfUser);
        if (f.error) return ng.push(r.date.slice(5).replace('-', '/') + ' ' + f.error);
        if (!f.fam) return;
        if (all.some((d) => d['日付'] === r.date && d['家族ID'] === f.fam && d['種類'] === type)) { same++; return; }
        const row = { eventKey: ev ? ev.eventKey : '', '日付': r.date, '種類': type, '家族ID': f.fam, '更新者': ctx.name, '更新日時': now_() };
        appendRow_(SHEETS.DUTIES, row);
        all.push(row);
        added++;
        if (ev) linked++;
      });
    });
  });
  return added + '件の当番を入れました' + (linked < added ? '（予定がまだない日の ' + (added - linked) + '件は、予定ができたら結びつきます）' : '') + (same ? '（' + same + '件はもう入っていました）' : '') + (ng.length ? '。入れられなかったもの：' + ng.slice(0, 8).join('／') + (ng.length > 8 ? ' ほか' + (ng.length - 8) + '件' : '') : '');
}

// ---- 来年への引き継ぎ（大会名ごと。「第◯回」や年は取って同じ大会とみなす） ----

function raceSeriesName_(title) {
  return toHalfWidth_(String(title || ''))
    .replace(/第\s*\d+\s*回/g, '').replace(/(令和|R)\s*\d+\s*年度?/g, '').replace(/20\d\d\s*年?度?/g, '').replace(/[\s　]/g, '').trim();
}

function saveRaceNoteAction_(ctx, p) {
  const ev = p.key ? findEvent_(p.key) : null;
  if (ev) requireManager_(ctx, ev.eventKey);
  else if (!ctx.admin) throw new Error('この操作は役員だけができます。');
  const name = raceSeriesName_(p.name || (ev ? ev['タイトル'] : ''));
  if (!name) throw new Error('大会名がわかりません。');
  const memo = String(p.memo || '').trim().slice(0, 1000);
  withLock_(() => {
    const row = readRows_(SHEETS.RACE_NOTES).find((n) => n.id && n['大会名'] === name);
    if (row) { Object.assign(row, { 'メモ': memo, '更新者': ctx.name, '日時': now_() }); updateRow_(SHEETS.RACE_NOTES, row); }
    else if (memo) appendRow_(SHEETS.RACE_NOTES, { id: randomKey_().slice(0, 10), '大会名': name, 'メモ': memo, '更新者': ctx.name, '日時': now_() });
  });
  if (ev) logHistory_(ev.eventKey, ctx, '来年への引き継ぎを' + (memo ? '書きました' : '消しました'));
  return memo ? '「' + name + '」の引き継ぎを保存しました（来年もこの大会で出ます）' : '引き継ぎを消しました';
}

// ===== Results.gs =====
/**
 * 「結果」コマンドの引数を解析する。
 *   結果 100m 15.2秒           … 登録している子どもが1人ならその子の記録
 *   結果 たろう 100m 15.2秒    … 子どもの名前を指定
 *   結果 たろう 走り幅跳び 3m20 自己ベスト！ … 3つめ以降はメモ
 * @return {{child: string, item: string, record: string, note: string}|{error: string}}
 */
function parseResultArgs_(args, myChildren) {
  const tokens = splitResultTokens_(args);
  let child = '';
  if (tokens.length && myChildren.indexOf(tokens[0]) >= 0) {
    child = tokens.shift();
  } else if (myChildren.length === 1) {
    child = myChildren[0];
  } else if (myChildren.length === 0) {
    return { error: 'お子さんの名前が未登録です。先に「登録 山田たろう 3年」のように送ってください。' };
  } else {
    return { error: '誰の記録か分かるように、名前から書いてください。\n例：結果 ' + myChildren[0] + ' 100m 15.2秒' };
  }
  if (tokens.length < 2) {
    return { error: '種目と記録を書いてください。\n例：結果 100m 15.2秒' };
  }
  return {
    child: child,
    item: toHalfWidth_(tokens[0]),
    record: toHalfWidth_(tokens[1]),
    note: tokens.slice(2).join(' '),
  };
}

function splitResultTokens_(args) {
  return String(args || '')
    .replace(/　/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function handleResultCommand_(ev, args) {
  const userId = ev.source.userId;
  const parsed = parseResultArgs_(args, childrenOf_(userId).map((c) => c.name));
  if (parsed.error) return respond_(ev, [text_(parsed.error)]);

  const event = recentEvent_(today_(), CONFIG.RESULT_EVENT_LOOKBACK_DAYS);
  appendRow_(SHEETS.RESULTS, {
    '日時': now_(),
    eventKey: event ? event.eventKey : '',
    '大会・練習': event ? event['日付'] + ' ' + event['タイトル'] : '',
    '子ども': parsed.child,
    '種目': parsed.item,
    '記録': parsed.record,
    'メモ': parsed.note,
    userId: userId,
    '表示名': getDisplayName_(ev.source),
    id: randomKey_().slice(0, 10),
    '区分': event && dutyType_(event) === '大会' ? '公式' : '練習',
  });

  let msg = '🏃 記録しました：' + parsed.child + ' ' + parsed.item + ' ' + parsed.record;
  if (event) msg += '\n（' + formatDate_(event['日付']) + ' ' + event['タイトル'] + '）';
  respond_(ev, [text_(msg)]);
}

/** 子どもごとの記録一覧（新しい順に10件） */
function buildRecordsText_(child, results) {
  const mine = results.filter((r) => r['子ども'] === child).reverse().slice(0, 10);
  if (!mine.length) return child + 'さんの記録はまだありません。';
  const lines = ['🏅 ' + child + 'さんの記録'];
  mine.forEach((r) => {
    const when = r['大会・練習'] || r['日時'].slice(0, 10);
    lines.push('・' + r['種目'] + ' ' + r['記録'] + '（' + when + '）' + (r['メモ'] ? ' ' + r['メモ'] : ''));
  });
  return lines.join('\n');
}

function handleRecordsCommand_(ev, args) {
  const names = splitNames_(args);
  const targets = names.length ? names : childrenOf_(ev.source.userId).map((c) => c.name);
  if (!targets.length) {
    return respond_(ev, [text_('「記録 山田たろう」のように名前を書くか、先にお子さんを登録してください。')]);
  }
  const results = readRows_(SHEETS.RESULTS);
  respond_(ev, targets.slice(0, 5).map((c) => text_(buildRecordsText_(c, results))));
}

// ===== Schedule.gs =====
/**
 * スプレッドシートの「予定入力」シートに書いた予定を、Googleカレンダーに入れる。
 * PCでまとめて入れたいとき用。1行が1つの予定。
 *
 *   日付     … 2026-10-20 / 2026/10/20 / 10/20 / 10月20日（年を省くと近い日付）
 *   開始・終了 … 18:00 / 1800 / 18時30分。空なら終日の予定
 *   タイトル  … 例：練習、秋季記録会
 *   場所     … なくてもOK
 *   種別     … 練習 / 大会 / 記録会（空ならタイトルから判断）
 *   削除     … ○ を入れると、カレンダーから消す
 *   状態・カレンダーID・反映内容 … 自動で入ります。さわらないでください
 *
 * 書いたらすぐ（編集のたびに）反映されます。ポータルを開いたときや毎朝の同期でも反映します。
 */

/** 予定入力シートの1行を読み取る。読み取れなければ {error} */
function parseScheduleRow_(row) {
  const date = parseDateCell_(row['日付']);
  if (!date) return { error: '日付が読めません（例：2026-10-20、10/20）' };
  const title = String(row['タイトル'] || '').trim().slice(0, 80);
  if (!title) return { error: 'タイトルを入れてください' };
  const start = parseTimeCell_(row['開始']);
  const end = parseTimeCell_(row['終了']);
  if (start === null || end === null) return { error: '時刻が読めません（例：18:00、1800）' };
  if (!start && end) return { error: '開始の時刻も入れてください' };
  if (start && end && end < start) return { error: '終了が開始より前になっています' };
  const typeText = String(row['種別'] || '').trim();
  const type = typeText ? (/練習/.test(typeText) ? '練習' : /記録会/.test(typeText) ? '記録会' : '大会') : '';
  return { date: date, start: start, end: start ? end || start : '', title: title, place: String(row['場所'] || '').trim().slice(0, 80), type: type };
}

/** 年を省いた日付は、今日の2か月前から10か月後までに入る年にする */
function parseDateCell_(v) {
  const s = toHalfWidth_(v).trim().replace(/\(.\)|（.）/g, '');
  let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[/.月](\d{1,2})日?$/))) {
    mo = +m[1]; d = +m[2];
    const today = today_();
    y = +today.slice(0, 4);
    const pad = (n) => ('0' + n).slice(-2);
    if (y + '-' + pad(mo) + '-' + pad(d) < addDays_(today, -61)) y += 1;
  } else return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return dt.toISOString().slice(0, 10);
}

/** '18:00' '1800' '18時30分' '6:00pm' → '18:00'。空なら ''、読めなければ null */
function parseTimeCell_(v) {
  let s = toHalfWidth_(v).trim().replace(/\s/g, '');
  if (!s || s === '終日') return '';
  const pm = /pm|午後/i.test(s);
  s = s.replace(/am|pm|午前|午後/gi, '');
  const m = s.match(/^(\d{1,2})(?:[:：時.]?(\d{2}))?分?$/) || s.match(/^(\d{1,2})時半$/);
  if (!m) return null;
  let h = +m[1];
  const mi = /半$/.test(s) ? 30 : +(m[2] || 0);
  if (pm && h < 12) h += 12;
  if (h > 23 || mi > 59) return null;
  return ('0' + h).slice(-2) + ':' + ('0' + mi).slice(-2);
}

/** 予定入力シートをカレンダーに反映する。反映した件数を返す */
function importScheduleSheet_() {
  return withLock_(() => {
    let count = 0;
    let cal = null;
    readRows_(SHEETS.SCHEDULE_INPUT).forEach((row) => {
      const del = /^(○|◯|〇|o|x|×|削除|1|true)$/i.test(String(row['削除']).trim());
      if (del) {
        if (!row['カレンダーID'] && row['状態'] === '削除しました') return;
        cal = cal || calendar_();
        const ce = row['カレンダーID'] ? cal.getEventById(row['カレンダーID']) : null;
        if (ce) ce.deleteEvent();
        Object.assign(row, { '状態': '削除しました', 'カレンダーID': '', '反映内容': '' });
        updateRow_(SHEETS.SCHEDULE_INPUT, row);
        count++;
        return;
      }
      if (!row['日付'] && !row['タイトル']) return;
      const o = parseScheduleRow_(row);
      if (o.error) {
        if (row['状態'] !== '⚠ ' + o.error) { row['状態'] = '⚠ ' + o.error; updateRow_(SHEETS.SCHEDULE_INPUT, row); }
        return;
      }
      const sig = [o.date, o.start, o.end, o.title, o.place, o.type].join('|');
      if (row['カレンダーID'] && row['反映内容'] === sig) return;
      cal = cal || calendar_();
      let ce = row['カレンダーID'] ? cal.getEventById(row['カレンダーID']) : null;
      if (row['カレンダーID'] && !ce) {
        // ポータルやカレンダーで消した予定は、作り直さずに「削除」にする
        Object.assign(row, { '削除': '○', '状態': 'カレンダーで消されていたので、削除にしました', 'カレンダーID': '', '反映内容': '' });
        updateRow_(SHEETS.SCHEDULE_INPUT, row);
        return;
      }
      if (ce && ce.isRecurringEvent()) ce = null;
      if (ce) updateCalEvent_(ce, o);
      else ce = createCalEvent_(o);
      upsertEventRow_(ce, o.type);
      Object.assign(row, {
        '日付': o.date, '開始': o.start, '終了': o.end, 'タイトル': o.title, '場所': o.place,
        '状態': '✅ カレンダーに入れました（' + fmt_(new Date(), 'M/d H:mm') + '）', 'カレンダーID': ce.getId(), '反映内容': sig,
      });
      updateRow_(SHEETS.SCHEDULE_INPUT, row);
      count++;
    });
    return count;
  });
}

/** 予定入力シートを編集したとき（setup() で作るトリガーから呼ばれる） */
function onScheduleSheetEdit(e) {
  resetMemo_();
  try {
    const sh = e && e.range && e.range.getSheet();
    // スプレッドシートを手で直したら、ポータルが覚えている表を捨てる
    if (sh) invalidateTable_(sh.getName());
    if (sh && sh.getName() !== SHEETS.SCHEDULE_INPUT.name) return;
    importScheduleSheet_();
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
  }
}

// ===== Sheet.gs =====
/**
 * スプレッドシートを簡易データベースとして使う。
 * どのシートも1行目が見出しで、2行目以降がデータ。値はすべて文字列で保存する。
 */
const SHEETS = {
  FAMILIES: { name: '家族', headers: ['userId', '表示名', 'ポータルキー', '役員', '更新日時', 'グループ確認', '家族ID', '休み通知', '新着確認', 'コーチ', '役員申請', '係', '管理者'] },
  CHILDREN: { name: '子ども', headers: ['名前', '学年', '保護者userId', '更新日時', '性別', '名簿'] },
  EVENTS: { name: '予定', headers: ['eventKey', '日付', '開始', '終了', 'タイトル', '場所', 'カレンダーID', '種別', '状態', '更新日時', 'ダウン'] },
  RACES: { name: '大会', headers: ['eventKey', '種別', '対象', '参加費', '締切', '集合時刻', '集合場所', '種目', '持ち物', '注意', '更新日時', '主催', '申込期限', '申込方法', '支払期限', '受付', '要項URL', '手続き期限', '時刻表メモ', '時刻表下書き', '集金締切', '参加費の単位'] },
  ENTRIES: { name: 'エントリー', headers: ['eventKey', '子ども', '回答', '種目', '集金', '更新者', '更新日時'] },
  ABSENCES: { name: '休み', headers: ['id', '日付', '子ども', '理由', 'メモ', '連絡者userId', '連絡者', '確認', '確認者', '日時'] },
  NOTICES: { name: 'お知らせ', headers: ['id', '日付', 'タイトル', '本文', 'eventKey', '作成者', '日時', '重要'] },
  READS: { name: '既読', headers: ['お知らせid', 'userId', '日時'] },
  POLLS: { name: 'アンケート', headers: ['id', 'タイトル', '説明', '選択肢', '複数', '締切', 'eventKey', '作成者', '日時', '終了'] },
  ANSWERS: { name: '回答', headers: ['アンケートid', '家族ID', '回答', 'コメント', '更新者', '日時'] },
  FEES: { name: '集金', headers: ['id', '名前', '金額', '対象', '期限', 'メモ', '作成者', '日時', '終了', '催促'] },
  FEE_PAID: { name: '集金状況', headers: ['集金id', '子ども', '状態', '更新者', '日時'] },
  TRAINING: { name: '自主トレ', headers: ['id', '日付', '子ども', '種類', '距離km', '時間分', '回数', '調子', 'メモ', 'userId', '表示名', '日時'] },
  TRAIN_SHARE: { name: '自主トレ公開', headers: ['子ども', '公開', '更新者', '日時', '家族既読'] },
  TRAIN_COMMENTS: { name: '自主トレコメント', headers: ['id', '子ども', '本文', 'userId', '表示名', 'コーチ', '日時'] },
  APP_REQ: { name: 'アプリ連携の要望', headers: ['アプリ', 'userId', '表示名', '日時'] },
  ATTEND: { name: '出席', headers: ['日付', 'eventKey', '子ども', 'userId', '表示名', '日時'] },
  PHOTOS: { name: '写真', headers: ['日時', 'eventKey', '予定', 'userId', '表示名', 'ファイル名', 'URL', 'ファイルID', '種類'] },
  RESULTS: { name: '結果', headers: ['日時', 'eventKey', '大会・練習', '子ども', '種目', '記録', 'メモ', 'userId', '表示名', 'id', '順位', 'ラウンド', '区分'] },
  TIMETABLE: { name: 'タイムテーブル', headers: ['id', 'eventKey', '開始', '種目', '区分', '組', '招集', 'アップ', 'メモ', '更新日時'] },
  TASKS: { name: '手続き', headers: ['id', 'eventKey', '種類', '対象', '状態', 'メモ', '写真ID', '更新者', '日時'] },
  DUTIES: { name: '当番', headers: ['eventKey', '日付', '種類', '家族ID', '更新者', '更新日時', '役割'] },
  COMMENTS: { name: 'コメント', headers: ['id', 'eventKey', '種類', '本文', '場所', '公開', '写真ID', 'userId', '表示名', '日時', '対策', '対策者', '対策日時', '提案'] },
  DOCS: { name: '資料', headers: ['id', 'eventKey', '種類', '名前', 'URL', 'ファイルID', '形式', '追加者', '日時'] },
  HISTORY: { name: '履歴', headers: ['日時', 'eventKey', '表示名', '内容'] },
  LEDGER: { name: '会計', headers: ['id', '日付', 'eventKey', '種類', '金額', '相手', '但し書き', '写真ID', '記録者', '日時', '科目', '修正履歴', '取消'] },
  BUDGET: { name: '予算', headers: ['id', '年度', '区分', '科目', '金額', 'メモ', '更新者', '日時'] },
  GOALS: { name: '目標', headers: ['id', '子ども', '種類', '期間', 'タイトル', '種目', '目標記録', '開始記録', '期限', 'eventKey', 'やること', '親id', '状態', '達成日', 'ひとこと', '出した人', 'userId', '日時', '更新日時'] },
  GOAL_LOG: { name: '目標のやること', headers: ['goalId', 'やること', '日付', '子ども', 'userId', '日時'] },
  RACE_NOTES: { name: '大会の引き継ぎ', headers: ['id', '大会名', 'メモ', '更新者', '日時'] },
  SWAPS: { name: '当番の交代', headers: ['id', 'eventKey', '日付', '種類', '依頼家族ID', '依頼者', '理由', '状態', '代わり家族ID', '代わり者', '日時', '更新日時'] },
  VIDEOS: { name: '参考動画', headers: ['id', 'URL', 'タイトル', '種類', 'メモ', '追加者', 'userId', '日時'] },
  SCHEDULE_INPUT: { name: '予定入力', headers: ['日付', '開始', '終了', 'タイトル', '場所', '種別', '削除', '状態', 'カレンダーID', '反映内容'] },
};

let ss__ = null;

function ss_() {
  if (!ss__) ss__ = SpreadsheetApp.openById(requireProp_('SPREADSHEET_ID'));
  return ss__;
}

function sheet_(def) {
  const ss = ss_();
  let sh = ss.getSheetByName(def.name);
  if (!sh) {
    sh = ss.insertSheet(def.name);
    sh.getRange(1, 1, sh.getMaxRows(), def.headers.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (!headersChecked__[def.name] && CacheService.getScriptCache().get('hdr:' + def.name) !== String(def.headers.length)) {
    // 前の版で作ったシートに、あとから増えた列の見出しを足す（列は右端に足すだけなので、今のデータはずれない）
    const width = Math.max(sh.getLastColumn(), 1);
    const have = sh.getRange(1, 1, 1, width).getValues()[0].map(String);
    const missing = def.headers.filter((h) => have.indexOf(h) < 0);
    if (missing.length && def.headers.slice(0, have.filter(Boolean).length).every((h, i) => h === have[i])) {
      const from = have.filter(Boolean).length + 1;
      sh.getRange(1, from, sh.getMaxRows(), missing.length).setNumberFormat('@');
      sh.getRange(1, from, 1, missing.length).setValues([missing]).setFontWeight('bold');
    }
  }
  if (!headersChecked__[def.name]) CacheService.getScriptCache().put('hdr:' + def.name, String(def.headers.length), 21600);
  headersChecked__[def.name] = true;
  return sh;
}

const headersChecked__ = {};

/** 手入力で日付や時刻に自動変換されたセルも文字列に戻す */
function cellToString_(v, header) {
  if (v instanceof Date) {
    if (header.indexOf('日時') >= 0) return fmt_(v, 'yyyy-MM-dd HH:mm:ss');
    if (['開始', '終了', '記録', '集合時刻', '招集', 'アップ'].indexOf(header) >= 0) return fmt_(v, 'H:mm');
    return fmt_(v, 'yyyy-MM-dd');
  }
  return v === null || v === undefined ? '' : String(v);
}

/**
 * 全行をオブジェクトの配列で返す。_row に行番号が入る。
 * 速くするため、読んだ表は「同じ実行の中」と「CacheService（6時間）」に覚えておく。
 * 書きこむと表の版（スクリプト プロパティ TV_シート名）を上げるので、古い表は使われない。
 * スプレッドシートを手で直したときは、onScheduleSheetEdit（編集のトリガー）が版を上げる。
 * ロックの中（書きこむ前の読みこみ）では、必ずシートから読む。
 */
/** 覚えている表を、まとめて1回で取り出しておく（1つずつ取り出すと、表の数だけ往復して遅い） */
let prefetch__ = {};
function prefetchTables_() {
  if (!tableCacheOn_() || lockDepth__) return;
  tableVersion_('', false);
  const keys = Object.keys(SHEETS).map((k) => SHEETS[k]).filter((def) => !memo__[def.name]).map((def) => 'tbl:' + def.name + ':' + tableVersion_(def.name, false) + ':' + def.headers.length).filter((k) => !(k in prefetch__));
  if (!keys.length) return;
  try {
    const got = CacheService.getScriptCache().getAll(keys) || {};
    keys.forEach((k) => (prefetch__[k] = got[k] || null));
  } catch (err) { console.warn(err); }
}

function readRows_(def) {
  const name = def.name;
  if (!lockDepth__ && memo__[name]) return memo__[name].map((o) => Object.assign({}, o));
  const useCache = tableCacheOn_();
  const ver = useCache ? tableVersion_(name, !!lockDepth__) : '';
  const key = 'tbl:' + name + ':' + ver + ':' + def.headers.length;
  let rows = null;
  if (useCache && !lockDepth__) {
    try {
      const hit = key in prefetch__ ? prefetch__[key] : CacheService.getScriptCache().get(key);
      if (hit) rows = JSON.parse(hit);
    } catch (err) { rows = null; }
  }
  if (!rows) {
    rows = readSheetRows_(def);
    if (useCache) {
      try { const json = JSON.stringify(rows); if (json.length < 95000) CacheService.getScriptCache().put(key, json, 21600); } catch (err) { /* 大きすぎる表は覚えない */ }
    }
  }
  memo__[name] = rows;
  return rows.map((o) => Object.assign({}, o));
}

function readSheetRows_(def) {
  const sh = sheet_(def);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const values = sh.getRange(2, 1, last - 1, def.headers.length).getValues();
  return values
    .map((r, i) => {
      const o = { _row: i + 2 };
      def.headers.forEach((h, j) => (o[h] = cellToString_(r[j], h)));
      return o;
    })
    .filter((o) => def.headers.some((h) => o[h] !== ''));
}

let memo__ = {};
let props__ = null;
let lockDepth__ = 0;

/** 実行のはじめに呼ぶ（Webアプリ・LINE・トリガーの入口） */
function resetMemo_() {
  memo__ = {};
  props__ = null;
  prefetch__ = {};
}

function tableCacheOn_() {
  return prop_('NO_TABLE_CACHE') !== '1';
}

function tableVersion_(name, fresh) {
  if (fresh || !props__) props__ = PropertiesService.getScriptProperties().getProperties();
  return props__['TV_' + name] || '0';
}

/** 表を書きかえたら、覚えている表を捨てて版を上げる */
function invalidateTable_(name) {
  delete memo__[name];
  if (!tableCacheOn_()) return;
  const v = String(Date.now()) + Math.floor(Math.random() * 1000);
  PropertiesService.getScriptProperties().setProperty('TV_' + name, v);
  if (props__) props__['TV_' + name] = v;
}

/** すべての表を読み直させる（「更新」ボタン・手での編集） */
function invalidateAllTables_() {
  Object.keys(SHEETS).forEach((k) => invalidateTable_(SHEETS[k].name));
}

function toValues_(def, obj) {
  return def.headers.map((h) => (obj[h] === null || obj[h] === undefined ? '' : String(obj[h])));
}

function appendRow_(def, obj) {
  const sh = sheet_(def);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  // 書式を文字列にしてから書き込み、「3:20」などが時刻に化けるのを防ぐ
  sh.getRange(row, 1, 1, def.headers.length).setNumberFormat('@').setValues([toValues_(def, obj)]);
  obj._row = row;
  invalidateTable_(def.name);
  return obj;
}

function updateRow_(def, obj) {
  sheet_(def).getRange(obj._row, 1, 1, def.headers.length).setNumberFormat('@').setValues([toValues_(def, obj)]);
  invalidateTable_(def.name);
}

/** 行を空にする（行番号がずれないよう、削除ではなく空欄にする） */
function clearRow_(def, obj) {
  sheet_(def).getRange(obj._row, 1, 1, def.headers.length).setValues([def.headers.map(() => '')]);
  invalidateTable_(def.name);
}

/** 複数人が同時に操作しても行が重複しないようにロックして実行する */
function withLock_(fn) {
  if (lockDepth__) return fn();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  lockDepth__++;
  try {
    return fn();
  } finally {
    lockDepth__--;
    lock.releaseLock();
  }
}

// ---- 家族（LINE ユーザー） ----

function findFamily_(userId) {
  return readRows_(SHEETS.FAMILIES).find((f) => f.userId === userId) || null;
}

function findFamilyByKey_(key) {
  if (!key || !/^[A-Za-z0-9]{16,64}$/.test(key)) return null;
  return readRows_(SHEETS.FAMILIES).find((f) => f['ポータルキー'] === key) || null;
}

function isCoach_(family) {
  return !!family && /^(○|◯|〇|o|yes|true|1|コーチ)$/i.test(String(family['コーチ'] || '').trim());
}

function isAdminRow_(family) {
  return !!family && /^(○|◯|〇|o|yes|true|1|役員)$/i.test(String(family['役員']).trim());
}

/** 管理者（ポータルの持ち主）。一人ずつ。管理者はいつでも役員として扱う */
function isOwner_(family) {
  return !!family && /^(○|◯|〇|o|yes|true|1|管理者)$/i.test(String(family['管理者'] || '').trim());
}

/** 役員は家族ごと：家族のだれかに ○ があれば、同じ家族の人はみな役員 */
function isAdmin_(family) {
  if (!family) return false;
  if (isAdminRow_(family) || isOwner_(family)) return true;
  const id = famIdOf_(family);
  return readRows_(SHEETS.FAMILIES).some((f) => famIdOf_(f) === id && isAdminRow_(f));
}

/** 同じ家族の行（家族ごとの設定は、全員の行にそろえて書く） */
function familyRowsOf_(rows, famId) {
  return rows.filter((f) => famIdOf_(f) === famId);
}

/** 家族のまとまり（父母・祖父母・兄姉など）。まとめていない人は userId がそのまま家族ID */
function famIdOf_(family) {
  return family['家族ID'] || family.userId;
}

/** 同じ家族の保護者の userId（自分も入る） */
function familyMembers_(userId, families) {
  const rows = families || readRows_(SHEETS.FAMILIES);
  const me = rows.find((f) => f.userId === userId);
  if (!me) return [userId];
  const id = famIdOf_(me);
  return rows.filter((f) => famIdOf_(f) === id).map((f) => f.userId);
}

/** 家族の行を用意する（なければ作る）。表示名が分かれば更新する */
function ensureFamily_(userId, displayName) {
  return withLock_(() => {
    let f = findFamily_(userId);
    if (!f) {
      f = appendRow_(SHEETS.FAMILIES, { userId: userId, '表示名': displayName || '', 'ポータルキー': '', '役員': '', '更新日時': now_() });
    } else if (displayName && f['表示名'] !== displayName) {
      f['表示名'] = displayName;
      f['更新日時'] = now_();
      updateRow_(SHEETS.FAMILIES, f);
    }
    return f;
  });
}

/** ポータルにログインした人のキー（ブラウザに保存して、次からはログインを省く）。renew が true なら作り直す */
function portalKeyFor_(userId, displayName, renew) {
  const f = ensureFamily_(userId, displayName);
  if (f['ポータルキー'] && !renew) return f['ポータルキー'];
  return withLock_(() => {
    const fresh = findFamily_(userId);
    fresh['ポータルキー'] = randomKey_();
    fresh['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, fresh);
    return fresh['ポータルキー'];
  });
}

// ---- 子ども ----

/** 名前の空白をのぞいてくらべる（「山田 たろう」と「山田たろう」は同じ子） */
function sameKidName_(a, b) {
  return String(a || '').replace(/\s|　/g, '') === String(b || '').replace(/\s|　/g, '');
}

/** 登録されている子ども：保護者が登録した子と、役員が名簿に入れた子（保護者がまだでも） */
function activeChildren_() {
  return readRows_(SHEETS.CHILDREN)
    .filter((c) => c['名前'] && (splitNames_(c['保護者userId']).length || c['名簿'] === '○'))
    .map((c) => ({ name: c['名前'], grade: Number(c['学年']) || 0, sex: c['性別'] === '男' || c['性別'] === '女' ? c['性別'] : '', parents: splitNames_(c['保護者userId']), _row: c._row }));
}

function childrenOf_(userId) {
  return activeChildren_().filter((c) => c.parents.indexOf(userId) >= 0);
}

function allChildren_() {
  return activeChildren_().map((c) => c.name);
}

/**
 * この保護者の子どもを list の内容にそろえる。
 * 同じ名前の子がすでにいれば保護者として追加する（家族のだれが登録してもよい）。
 * @param {{name: string, grade: number}[]} list
 */
function saveChildren_(userId, list) {
  withLock_(() => {
    // 家族をまとめていれば、家族のだれが直しても両方の子どもとして登録される
    const members = familyMembers_(userId);
    const rows = readRows_(SHEETS.CHILDREN);
    const names = list.map((c) => c.name);
    rows.forEach((row) => {
      const parents = splitNames_(row['保護者userId']);
      const keep = names.some((n) => sameKidName_(n, row['名前']));
      const rest = parents.filter((u) => members.indexOf(u) < 0);
      if (!keep && rest.length !== parents.length) {
        row['保護者userId'] = rest.join(',');
        row['更新日時'] = now_();
        updateRow_(SHEETS.CHILDREN, row);
      }
    });
    list.forEach((c) => {
      // 名簿に入っている子なら、その子に保護者を足す（名前は名簿のまま。ただし空白入りで書き直したときは空白入りにする）
      const row = rows.find((r) => sameKidName_(r['名前'], c.name));
      if (row) {
        if (preferSpacedName_(row['名前'], c.name)) renameKid_(row, c.name);
        const parents = splitNames_(row['保護者userId']);
        members.forEach((u) => { if (parents.indexOf(u) < 0) parents.push(u); });
        row['保護者userId'] = parents.join(',');
        if (c.grade) row['学年'] = String(c.grade);
        if (c.sex !== undefined) row['性別'] = c.sex;
        row['更新日時'] = now_();
        updateRow_(SHEETS.CHILDREN, row);
      } else {
        appendRow_(SHEETS.CHILDREN, { '名前': c.name, '学年': c.grade ? String(c.grade) : '', '保護者userId': members.join(','), '性別': c.sex || '', '更新日時': now_() });
      }
    });
  });
}

/** 空白だけちがう名前で、新しいほうに空白がある（「海野そら」→「海野 そら」）ときは、新しいほうにする */
function preferSpacedName_(oldName, newName) {
  const a = String(oldName || '').trim(), b = String(newName || '').trim().replace(/[\s　]+/g, ' ');
  return a !== b && sameKidName_(a, b) && /\s/.test(b);
}

/**
 * 子どもの名前を書きかえる。エントリー・休み・記録・自主トレ・集金・出席・手続き・当番（保護者がまだの家）の名前もそろえる
 */
function renameKid_(row, newName) {
  const oldName = row['名前'];
  newName = String(newName).trim().replace(/[\s　]+/g, ' ');
  if (!oldName || oldName === newName) return;
  row['名前'] = newName;
  row['更新日時'] = now_();
  updateRow_(SHEETS.CHILDREN, row);
  ['ENTRIES', 'ABSENCES', 'FEE_PAID', 'TRAINING', 'TRAIN_SHARE', 'TRAIN_COMMENTS', 'ATTEND', 'RESULTS'].forEach((k) => {
    readRows_(SHEETS[k]).forEach((r) => { if (r['子ども'] === oldName) { r['子ども'] = newName; updateRow_(SHEETS[k], r); } });
  });
  readRows_(SHEETS.TASKS).forEach((r) => {
    const t = String(r['対象'] || '');
    if (t === oldName || t.indexOf(oldName + '|') === 0) { r['対象'] = newName + t.slice(oldName.length); updateRow_(SHEETS.TASKS, r); }
  });
  readRows_(SHEETS.DUTIES).forEach((r) => { if (r['家族ID'] === 'kid:' + oldName) { r['家族ID'] = 'kid:' + newName; updateRow_(SHEETS.DUTIES, r); } });
}

/**
 * userId の人を、inviterId の人の家族に入れる。おたがいの子どもは両方の子どもになる。
 * 当番の記録も新しい家族IDに付け替える。
 */
function joinFamily_(userId, inviterId) {
  withLock_(() => {
    const families = readRows_(SHEETS.FAMILIES);
    const me = families.find((f) => f.userId === userId);
    const inviter = families.find((f) => f.userId === inviterId);
    if (!me || !inviter) throw new Error('家族が見つかりません。');
    const newId = famIdOf_(inviter);
    const oldId = famIdOf_(me);
    if (inviter['家族ID'] !== newId) { inviter['家族ID'] = newId; updateRow_(SHEETS.FAMILIES, inviter); }
    if (oldId !== newId) {
      me['家族ID'] = newId;
      me['更新日時'] = now_();
      updateRow_(SHEETS.FAMILIES, me);
      readRows_(SHEETS.DUTIES).filter((d) => d['家族ID'] === oldId).forEach((d) => { d['家族ID'] = newId; updateRow_(SHEETS.DUTIES, d); });
    }
    const members = families.filter((f) => famIdOf_(f) === newId).map((f) => f.userId);
    readRows_(SHEETS.CHILDREN).forEach((row) => {
      const parents = splitNames_(row['保護者userId']);
      if (!parents.some((u) => members.indexOf(u) >= 0)) return;
      const all = parents.concat(members.filter((u) => parents.indexOf(u) < 0));
      if (all.length === parents.length) return;
      row['保護者userId'] = all.join(',');
      row['更新日時'] = now_();
      updateRow_(SHEETS.CHILDREN, row);
    });
  });
}

/**
 * 同じ子を、別々の家族として登録した保護者（父と母・祖父母などが招待番号を使わずにそれぞれ登録したなど）を1つの家族にまとめる。
 * 当番や家族の一覧が2つに分かれないように。祖父母・兄姉が登録しても同じ家族に入る。まとめたら true
 */
function mergeSameKidFamilies_() {
  let changed = false;
  for (let i = 0; i < 20; i++) {
    const families = readRows_(SHEETS.FAMILIES);
    const famOf = {};
    families.forEach((f) => (famOf[f.userId] = famIdOf_(f)));
    const kids = readRows_(SHEETS.CHILDREN).filter((c) => c['名前']);
    const famKids = {};
    kids.forEach((c) => splitNames_(c['保護者userId']).forEach((u) => { if (famOf[u]) (famKids[famOf[u]] = famKids[famOf[u]] || {})[c['名前']] = true; }));
    const meets = (a, b) => Object.keys(famKids[a] || {}).some((k) => (famKids[b] || {})[k]);
    // 2つの別の家族の子をどちらも登録している人（いとこの祖父母など）は、2つの家族をつながないよう自動ではまとめない
    const bridge = (f) => {
      const others = Object.keys(famKids).filter((g) => g !== f && meets(f, g));
      return others.some((g, i) => others.slice(i + 1).some((h) => !meets(g, h)));
    };
    let pair = null;
    kids.some((c) => {
      const us = splitNames_(c['保護者userId']).filter((u) => famOf[u]);
      us.some((a) => us.some((b) => {
        if (famOf[a] === famOf[b] || bridge(famOf[a]) || bridge(famOf[b])) return false;
        pair = { user: b, into: a };
        return true;
      }));
      return !!pair;
    });
    if (!pair) break;
    joinFamily_(pair.user, pair.into);
    changed = true;
  }
  return changed;
}

/** 家族のまとまりから外れる。登録した子どもは、ほかの家族の人の子どもとして残る */
function leaveFamily_(userId) {
  withLock_(() => {
    const families = readRows_(SHEETS.FAMILIES);
    const me = families.find((f) => f.userId === userId);
    if (!me || famIdOf_(me) === userId) return;
    const others = families.filter((f) => f.userId !== userId && famIdOf_(f) === famIdOf_(me));
    me['家族ID'] = '';
    me['更新日時'] = now_();
    updateRow_(SHEETS.FAMILIES, me);
    readRows_(SHEETS.CHILDREN).forEach((row) => {
      const parents = splitNames_(row['保護者userId']);
      if (parents.indexOf(userId) < 0 || !others.some((f) => parents.indexOf(f.userId) >= 0)) return;
      row['保護者userId'] = parents.filter((u) => u !== userId).join(',');
      updateRow_(SHEETS.CHILDREN, row);
    });
  });
}

// ---- 予定 ----

function findEvent_(eventKey) {
  return readRows_(SHEETS.EVENTS).find((e) => e.eventKey === eventKey) || null;
}

/** 指定日から lookbackDays 日前までで、いちばん新しい予定（写真・結果の紐づけ用） */
function recentEvent_(dateStr, lookbackDays) {
  const from = addDays_(dateStr, -lookbackDays);
  const list = readRows_(SHEETS.EVENTS)
    .filter((e) => e['状態'] !== '中止' && e['日付'] >= from && e['日付'] <= dateStr)
    .sort(compareEvents_);
  return list.length ? list[list.length - 1] : null;
}

function compareEvents_(a, b) {
  const ka = a['日付'] + ' ' + (a['開始'] === '終日' ? '' : a['開始']);
  const kb = b['日付'] + ' ' + (b['開始'] === '終日' ? '' : b['開始']);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

// ===== Strava.gs =====
/**
 * Strava との連携：家族ごとに Strava をつなぐと、子どもの名前がタイトルに入った活動（ランニング・自転車など）を
 * 自主トレに取り込む。取り込んだ記録は、Strava の決まりにあわせて「その家族だけ」に見せる（コーチ・みんなには見せない）。
 *
 * 準備（管理者が1回だけ）：https://www.strava.com/settings/api でアプリを作り、
 *   「Authorization Callback Domain」にポータルのドメイン（例：kahokuss.github.io）を入れ、
 *   Client ID と Client Secret をポータルの「自主トレ」→「Strava」に入れる。
 * 家族の Strava の鍵（トークン）は Apps Script のスクリプト プロパティに入れ、スプレッドシートには書かない。
 */

const STRAVA_API = 'https://www.strava.com';
// 取り込む活動の種類 → 自主トレの種類
const STRAVA_KINDS = {
  Run: 'ランニング', TrailRun: 'ランニング', VirtualRun: 'ランニング',
  Ride: '自転車', VirtualRide: '自転車', MountainBikeRide: '自転車', GravelRide: '自転車',
  Walk: 'ウォーキング', Hike: 'ウォーキング', Swim: '水泳',
};
const STRAVA_SYNC_MINUTES = 60;

function stravaKeys_() {
  const id = prop_('STRAVA_CLIENT_ID'), secret = prop_('STRAVA_CLIENT_SECRET');
  return id && secret ? { id: id, secret: secret } : null;
}

function stravaLoad_(famId) {
  try { return JSON.parse(prop_('SV_' + famId) || 'null'); } catch (err) { return null; }
}

function stravaSave_(famId, data) {
  if (data) setProp_('SV_' + famId, JSON.stringify(data));
  else PropertiesService.getScriptProperties().deleteProperty('SV_' + famId);
}

function stravaRedirect_() {
  return String(CONFIG.PORTAL_URL || '').replace(/\/?$/, '/') + '?strava=1';
}

/** 子どもの名前で活動を見分ける言葉：設定した言葉、空白なしの名前、名字をのぞいた名前 */
function stravaWords_(name, custom) {
  const words = String(custom || '').split(/[,、・\s]+/).filter(Boolean);
  const full = String(name).replace(/\s|　/g, '');
  words.push(full);
  const sp = String(name).trim().split(/\s|　/);
  if (sp.length > 1) words.push(sp[sp.length - 1]);
  const m = full.match(/^[一-龥々]+([ぁ-んァ-ヶー].+)$/);
  if (m) words.push(m[1]);
  return words.filter((w) => w.length >= 2);
}

/** 画面に出す、わが家の Strava の状態 */
function stravaStateFor_(ctx) {
  const s = stravaLoad_(ctx.famId);
  return {
    configured: !!stravaKeys_(),
    domain: String(CONFIG.PORTAL_URL || '').replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
    connected: !!s,
    name: s ? s.name : '',
    last: s ? s.lastAt || '' : '',
    count: s ? s.count || 0 : 0,
    kw: s ? s.kw || {} : {},
  };
}

/** Client ID と Client Secret を入れる（管理者だけ） */
function setStravaKeysAction_(ctx, p) {
  if (!ctx.owner) throw new Error('この設定は管理者だけができます。');
  const id = String(p.id || '').replace(/[^0-9]/g, '');
  const secret = String(p.secret || '').trim();
  if (!id || !/^[0-9a-f]{20,}$/i.test(secret)) throw new Error('Client ID（数字）と Client Secret（英数字）を入れてください。');
  setProp_('STRAVA_CLIENT_ID', id);
  setProp_('STRAVA_CLIENT_SECRET', secret);
  return 'Strava の設定を保存しました。家族ごとに「Stravaとつなぐ」が使えます';
}

/** Strava のログイン画面の URL */
function stravaAuthUrlAction_(ctx) {
  const k = stravaKeys_();
  if (!k) throw new Error('まだ Strava の設定がされていません。管理者に設定をお願いしてください。');
  const state = 'sv' + randomKey_().slice(0, 16);
  CacheService.getScriptCache().put('strava:' + state, ctx.userId, 600);
  return {
    url: STRAVA_API + '/oauth/authorize?client_id=' + encodeURIComponent(k.id) + '&response_type=code&approval_prompt=auto&scope=activity:read_all' +
      '&redirect_uri=' + encodeURIComponent(stravaRedirect_()) + '&state=' + state,
  };
}

function stravaToken_(payload) {
  const k = stravaKeys_();
  if (!k) throw new Error('Strava の設定がありません。');
  const res = UrlFetchApp.fetch(STRAVA_API + '/oauth/token', {
    method: 'post', muteHttpExceptions: true,
    payload: Object.assign({ client_id: k.id, client_secret: k.secret }, payload),
  });
  const body = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() !== 200 || !body.access_token) throw new Error('Strava とつなげませんでした。もう一度ためしてください。');
  return body;
}

/** Strava のログインから戻ってきたとき：鍵を受け取って、わが家につなぐ */
function stravaConnectAction_(ctx, p) {
  if (p.error) throw new Error('Strava の許可がキャンセルされました。');
  const cache = CacheService.getScriptCache();
  const who = cache.get('strava:' + String(p.state || ''));
  if (!who || who !== ctx.userId) throw new Error('Strava とつなぐ時間が切れました。もう一度「Stravaとつなぐ」を押してください。');
  cache.remove('strava:' + p.state);
  if (!/activity:read/.test(String(p.scope || 'activity:read_all'))) throw new Error('「活動を見る」を許可してください。');
  const t = stravaToken_({ code: String(p.code || ''), grant_type: 'authorization_code' });
  const old = stravaLoad_(ctx.famId) || {};
  stravaSave_(ctx.famId, {
    athlete: t.athlete ? t.athlete.id : '', name: t.athlete ? [t.athlete.firstname, t.athlete.lastname].filter(Boolean).join(' ') : '',
    access: t.access_token, refresh: t.refresh_token, exp: t.expires_at, by: ctx.userId,
    after: Math.floor(Date.now() / 1000) - 60 * 86400, // つないだときは、60日前の活動から取り込む
    kw: old.kw || {}, count: old.count || 0,
  });
  const n = stravaSync_(ctx.famId, true);
  return 'Strava とつなぎました' + (n ? '。' + n + '件を自主トレに取り込みました' : '。子どもの名前がタイトルに入った活動を取り込みます');
}

/** 子どもごとの見分ける言葉を保存 */
function stravaKeywordsAction_(ctx, p) {
  const s = stravaLoad_(ctx.famId);
  if (!s) throw new Error('まだ Strava とつながっていません。');
  const mine = childrenOf_(ctx.userId).map((c) => c.name);
  s.kw = {};
  Object.keys(p.kw || {}).forEach((k) => { if (mine.indexOf(k) >= 0) s.kw[k] = String(p.kw[k] || '').slice(0, 40); });
  stravaSave_(ctx.famId, s);
  return '見分ける言葉を保存しました';
}

function stravaSyncAction_(ctx) {
  if (!stravaLoad_(ctx.famId)) throw new Error('まだ Strava とつながっていません。');
  const n = stravaSync_(ctx.famId, true);
  return n ? n + '件を自主トレに取り込みました' : '新しい活動はありませんでした（タイトルに子どもの名前が入った活動だけ取り込みます）';
}

function stravaDisconnectAction_(ctx, p) {
  const s = stravaLoad_(ctx.famId);
  if (s) {
    try { UrlFetchApp.fetch(STRAVA_API + '/oauth/deauthorize', { method: 'post', muteHttpExceptions: true, payload: { access_token: s.access } }); } catch (err) {}
    stravaSave_(ctx.famId, null);
  }
  let removed = 0;
  if (p.remove) {
    const mine = childrenOf_(ctx.userId).map((c) => c.name);
    withLock_(() => readRows_(SHEETS.TRAINING).forEach((x) => { if (/^sv/.test(x.id) && mine.indexOf(x['子ども']) >= 0) { clearRow_(SHEETS.TRAINING, x); removed++; } }));
  }
  return 'Strava とのつながりを切りました' + (removed ? '（取り込んだ ' + removed + '件も消しました）' : '');
}

/**
 * わが家の Strava から、新しい活動を自主トレに取り込む。取り込んだ件数を返す。
 * force でなければ、前回から STRAVA_SYNC_MINUTES たっていないときは何もしない
 */
function stravaSync_(famId, force) {
  const s = stravaLoad_(famId);
  if (!s || !stravaKeys_()) return 0;
  if (!force && s.checked && Date.now() - s.checked < STRAVA_SYNC_MINUTES * 60000) return 0;
  if (!s.exp || s.exp - 300 < Date.now() / 1000) {
    const t = stravaToken_({ grant_type: 'refresh_token', refresh_token: s.refresh });
    s.access = t.access_token; s.refresh = t.refresh_token || s.refresh; s.exp = t.expires_at;
  }
  const res = UrlFetchApp.fetch(STRAVA_API + '/api/v3/athlete/activities?per_page=100&after=' + (s.after || 0), {
    method: 'get', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + s.access },
  });
  s.checked = Date.now();
  if (res.getResponseCode() !== 200) { stravaSave_(famId, s); return 0; }
  const acts = JSON.parse(res.getContentText() || '[]');
  // この家族の子ども
  const fam = readRows_(SHEETS.FAMILIES).filter((f) => famIdOf_(f) === famId).map((f) => f.userId);
  const kids = activeChildren_().filter((c) => c.parents.some((u) => fam.indexOf(u) >= 0));
  let n = 0, maxT = s.after || 0;
  withLock_(() => {
    const have = {};
    readRows_(SHEETS.TRAINING).forEach((x) => { if (/^sv/.test(x.id)) have[x.id] = true; });
    acts.forEach((a) => {
      const t = Math.floor(new Date(a.start_date).getTime() / 1000);
      if (t > maxT) maxT = t;
      const kind = STRAVA_KINDS[a.sport_type] || STRAVA_KINDS[a.type];
      if (!kind) return;
      const title = String(a.name || '');
      kids.filter((k) => stravaWords_(k.name, (s.kw || {})[k.name]).some((w) => title.indexOf(w) >= 0)).forEach((k) => {
        const id = 'sv' + a.id + (kids.length > 1 ? '_' + kids.indexOf(k) : '');
        if (have[id]) return;
        have[id] = true;
        const km = a.distance ? Math.round(a.distance / 10) / 100 : 0;
        const min = a.moving_time ? Math.max(1, Math.round(a.moving_time / 60)) : 0;
        appendRow_(SHEETS.TRAINING, {
          id: id, '日付': String(a.start_date_local || a.start_date || '').slice(0, 10), '子ども': k.name, '種類': kind,
          '距離km': km ? String(km) : '', '時間分': min ? String(min) : '', '回数': '', '調子': '',
          'メモ': ('Strava：' + title).slice(0, 200), userId: s.by || '', '表示名': 'Strava', '日時': now_(),
        });
        n++;
      });
    });
  });
  s.after = maxT;
  s.count = (s.count || 0) + n;
  s.lastAt = now_();
  stravaSave_(famId, s);
  return n;
}

/** 15分ごとの同期から：つないでいる家族を、1時間ごとに取り込む */
function stravaSyncAll_() {
  if (!stravaKeys_()) return;
  const props = PropertiesService.getScriptProperties().getProperties();
  Object.keys(props).filter((k) => /^SV_/.test(k)).forEach((k) => {
    try { stravaSync_(k.slice(3), false); } catch (err) { console.warn('Strava の取り込みに失敗: ' + k + ' ' + err); }
  });
}

// ---- ほかのトレーニングアプリ：いまは「開発中」。使いたい人の数を数えて、多いものから作る ----
const APP_LIST = ['Strava', 'Garmin Connect', 'Apple ヘルスケア', 'Google ヘルスコネクト', 'Fitbit', 'Polar', 'COROS', 'Suunto', 'Nike Run Club'];

function appRequestAction_(ctx, p) {
  if (APP_LIST.indexOf(p.app) < 0) throw new Error('そのアプリは選べません。');
  withLock_(() => {
    const row = readRows_(SHEETS.APP_REQ).find((x) => x['アプリ'] === p.app && x.userId === ctx.userId);
    if (p.on && !row) appendRow_(SHEETS.APP_REQ, { 'アプリ': p.app, userId: ctx.userId, '表示名': ctx.name, '日時': now_() });
    if (!p.on && row) clearRow_(SHEETS.APP_REQ, row);
  });
  return p.on ? p.app + 'の連携を「使いたい」にしました。要望が集まったら作ります' : '';
}

/** mine：自分が「使いたい」にしたアプリ／counts：アプリごとの人数（役員・管理者だけ） */
function appRequestsFor_(ctx) {
  const rows = readRows_(SHEETS.APP_REQ).filter((x) => x['アプリ']);
  const counts = {};
  if (ctx.admin) rows.forEach((x) => (counts[x['アプリ']] = (counts[x['アプリ']] || 0) + 1));
  return { list: APP_LIST, mine: rows.filter((x) => x.userId === ctx.userId).map((x) => x['アプリ']), counts: counts };
}

// ===== Swap.gs =====
/**
 * 当番の交代：当番の家族が「交代をお願いする」→ ほかの家族が「代わりに入る」（先着1家族）で、その場で入れかわる。
 * 回数は当番表の行のとおりに数えるので、代わりに入った家族は次の自動割り当てで後回し、代わってもらった家族は先になる
 */

/** 当番表の家族ID（保護者がまだだった子は kid:名前）を、今の家族IDにする */
function dutyFamResolver_() {
  const famOfUser = {};
  readRows_(SHEETS.FAMILIES).forEach((f) => (famOfUser[f.userId] = famIdOf_(f)));
  const allKids = activeChildren_();
  return (v) => {
    if (!/^kid:/.test(v)) return v;
    const k = allKids.find((c) => c.name === v.slice(4));
    const u = k && k.parents.find((x) => famOfUser[x]);
    return u ? famOfUser[u] : v;
  };
}

/** その予定の、その家族の当番の行（大会係は除く） */
function dutyRowOf_(ev, fam) {
  const res = dutyFamResolver_();
  return readRows_(SHEETS.DUTIES).find((d) => !isRaceStaffRow_(d) && (d.eventKey === ev.eventKey || (!d.eventKey && d['日付'] === ev['日付'] && d['種類'] === dutyType_(ev))) && res(d['家族ID']) === fam);
}

function swapsFor_(today) {
  return readRows_(SHEETS.SWAPS)
    .filter((x) => x.id && x['日付'] >= addDays_(today, -1) && (x['状態'] === '募集中' || x['状態'] === '決定'))
    .map((x) => ({ id: x.id, key: x.eventKey, date: x['日付'], type: x['種類'], fam: x['依頼家族ID'], by: x['依頼者'], reason: x['理由'], status: x['状態'], to: x['代わり家族ID'], toName: x['代わり者'] }));
}

function swapRequestAction_(ctx, p) {
  const ev = findEvent_(p.key);
  if (!ev) throw new Error('予定が見つかりません。');
  if (ev['日付'] < today_()) throw new Error('終わった予定の当番は交代できません。');
  withLock_(() => {
    if (!dutyRowOf_(ev, ctx.famId)) throw new Error('この予定の当番は、わが家ではありません。');
    if (readRows_(SHEETS.SWAPS).some((x) => x.eventKey === ev.eventKey && x['依頼家族ID'] === ctx.famId && x['状態'] === '募集中')) throw new Error('もう交代をお願いしています。');
    appendRow_(SHEETS.SWAPS, { id: randomKey_().slice(0, 10), eventKey: ev.eventKey, '日付': ev['日付'], '種類': dutyType_(ev), '依頼家族ID': ctx.famId, '依頼者': ctx.name, '理由': String(p.reason || '').trim().slice(0, 200), '状態': '募集中', '日時': now_(), '更新日時': now_() });
  });
  logHistory_(ev.eventKey, ctx, '当番の交代をお願いしました');
  return '交代をお願いしました。だれかが「代わりに入る」を押すと、その家族に入れかわります';
}

function swapVolunteerAction_(ctx, p) {
  let ev = null;
  withLock_(() => {
    const sw = readRows_(SHEETS.SWAPS).find((x) => x.id === p.id);
    if (!sw || sw['状態'] !== '募集中') throw new Error('この交代の募集は、もう終わっています。');
    if (sw['依頼家族ID'] === ctx.famId) throw new Error('自分の家の当番には入れません。');
    ev = findEvent_(sw.eventKey);
    if (!ev) throw new Error('予定が見つかりません。');
    if (dutyRowOf_(ev, ctx.famId)) throw new Error('この日は、もうわが家が当番です。');
    const row = dutyRowOf_(ev, sw['依頼家族ID']);
    if (!row) throw new Error('当番が見つかりません（役員が入れかえたかもしれません）。');
    row['家族ID'] = ctx.famId; row['更新者'] = ctx.name + '（交代）'; row['更新日時'] = now_();
    updateRow_(SHEETS.DUTIES, row);
    Object.assign(sw, { '状態': '決定', '代わり家族ID': ctx.famId, '代わり者': ctx.name, '更新日時': now_() });
    updateRow_(SHEETS.SWAPS, sw);
  });
  logHistory_(ev.eventKey, ctx, '当番を交代しました（代わりに入る）');
  return '代わりに入りました。' + formatDate_(ev['日付']) + 'の当番は、わが家です。ありがとうございます';
}

function swapCancelAction_(ctx, p) {
  withLock_(() => {
    const sw = readRows_(SHEETS.SWAPS).find((x) => x.id === p.id);
    if (!sw || sw['状態'] !== '募集中') throw new Error('この交代の募集は、もう終わっています。');
    if (sw['依頼家族ID'] !== ctx.famId && !ctx.admin) throw new Error('お願いした家族と役員だけが取り消せます。');
    Object.assign(sw, { '状態': '取消', '更新日時': now_() });
    updateRow_(SHEETS.SWAPS, sw);
  });
  return '交代のお願いを取り消しました';
}

// ===== TestData.gs =====
/**
 * 本番で試すための「テスト家族」（親A〜親E）。役員が管理画面から入れて、まとめて消す。
 * userId は TEST_ で始め、LINE には送らない（グループの確認・通知の対象にしない）。
 */
// 保護者は家族ごとに1〜2人（父母・祖父母）。同じ家族ID で紐付け、子どもの保護者にも全員を入れる
// 仮の役員：親A＝会長、親B＝副会長・会計係、親C＝記録係・当番係、親D＝大会係（役員ページの係ごとの見え方を試す）
// 親E は役員でないふつうの保護者（大会ごとの「大会係」に選んで、役員でなくても入力できるかを試す）
const TEST_FAMILIES = [
  { id: 'TEST_A', role: '会長', guardians: [['TEST_A', '親A（母）'], ['TEST_A2', '親A（父）']], kids: [{ name: 'テストA', grade: 3, sex: '男' }] },
  { id: 'TEST_B', role: '副会長・会計係', guardians: [['TEST_B', '親B（母）']], kids: [{ name: 'テストB', grade: 5, sex: '女' }] },
  { id: 'TEST_C', role: '記録係・当番係', guardians: [['TEST_C', '親C（父）'], ['TEST_C2', '親C（祖母）']], kids: [{ name: 'テストC', grade: 6, sex: '男' }, { name: 'テストC2', grade: 1, sex: '女' }] },
  { id: 'TEST_D', role: '大会係', guardians: [['TEST_D', '親D（母）'], ['TEST_D2', '親D（祖父）']], kids: [{ name: 'テストD', grade: 4, sex: '女' }] },
  { id: 'TEST_E', role: '', staff: false, guardians: [['TEST_E', '親E（父）']], kids: [{ name: 'テストE', grade: 2, sex: '男' }] },
];

function isTestUser_(userId) {
  return /^TEST_/.test(String(userId || ''));
}

function testKidNames_() {
  const names = {};
  readRows_(SHEETS.CHILDREN).forEach((c) => { if (c['名前'] && splitNames_(c['保護者userId']).some(isTestUser_)) names[c['名前']] = true; });
  TEST_FAMILIES.forEach((f) => f.kids.forEach((k) => (names[k.name] = true)));
  return names;
}

/** テスト家族の一覧（役員の画面用）：家族ごとに、保護者（その人として見られる）と子ども */
function testFamiliesFor_(ctx) {
  if (!ctx.admin) return [];
  const rows = readRows_(SHEETS.FAMILIES).filter((f) => isTestUser_(f.userId));
  const kids = readRows_(SHEETS.CHILDREN);
  const out = [];
  rows.forEach((f) => {
    const id = famIdOf_(f);
    let fam = out.find((x) => x.id === id);
    if (!fam) { fam = { id: id, guardians: [], kids: [], role: '' }; out.push(fam); }
    fam.guardians.push({ id: f.userId, name: f['表示名'] });
    fam.role = f['係'] || fam.role || '';
    kids.filter((c) => splitNames_(c['保護者userId']).indexOf(f.userId) >= 0).forEach((c) => { if (fam.kids.indexOf(c['名前']) < 0) fam.kids.push(c['名前']); });
  });
  return out;
}

/** 入れる（on）／まとめて消す（off） */
function testFamiliesAction_(ctx, p) {
  if (p.off) return clearTestData_();
  let added = 0;
  withLock_(() => {
    const fams = readRows_(SHEETS.FAMILIES), kids = readRows_(SHEETS.CHILDREN);
    TEST_FAMILIES.forEach((t) => {
      const ids = t.guardians.map((g) => g[0]);
      t.guardians.forEach((g) => {
        const f = fams.find((x) => x.userId === g[0]);
        // 仮の役員として、役員の印と係も入れる（親E はふつうの保護者）。入れた後に画面で係を変えたら、そのまま残す
        const mark = t.staff === false ? '' : '○';
        if (!f) { appendRow_(SHEETS.FAMILIES, { userId: g[0], '表示名': g[1], 'ポータルキー': randomKey_(), '更新日時': now_(), 'グループ確認': now_(), '家族ID': t.id, '役員': mark, '係': t.role }); added++; }
        else if (f['家族ID'] !== t.id) { f['家族ID'] = t.id; updateRow_(SHEETS.FAMILIES, f); }
      });
      // 子どもに、家族の保護者をみんな紐付ける
      t.kids.forEach((k) => {
        const c = kids.find((x) => x['名前'] === k.name);
        if (!c) appendRow_(SHEETS.CHILDREN, { '名前': k.name, '学年': String(k.grade), '保護者userId': ids.join(','), '更新日時': now_(), '性別': k.sex, '名簿': '○' });
        else if (ids.some((u) => splitNames_(c['保護者userId']).indexOf(u) < 0)) { c['保護者userId'] = splitNames_(c['保護者userId']).concat(ids).filter((u, i, a) => a.indexOf(u) === i).join(','); updateRow_(SHEETS.CHILDREN, c); }
      });
    });
  });
  return added ? 'テスト家族（親A〜親E、保護者' + added + '人）を入れました。試したら「まとめて消す」を押してください' : 'テスト家族はもう入っています';
}

/** テスト家族と、その子・家族にかかわる行（当番・エントリー・休み・記録・手続きなど）をまとめて消す */
function clearTestData_() {
  const kidNames = testKidNames_();
  let n = 0;
  withLock_(() => {
    Object.keys(SHEETS).forEach((k) => {
      const def = SHEETS[k], h = def.headers;
      const hit = (r) =>
        (h.indexOf('userId') >= 0 && isTestUser_(r.userId)) ||
        (h.indexOf('保護者userId') >= 0 && splitNames_(r['保護者userId']).some(isTestUser_)) ||
        (h.indexOf('連絡者userId') >= 0 && isTestUser_(r['連絡者userId'])) ||
        (h.indexOf('依頼家族ID') >= 0 && (isTestUser_(r['依頼家族ID']) || isTestUser_(r['代わり家族ID']))) ||
        (h.indexOf('家族ID') >= 0 && isTestUser_(r['家族ID'])) ||
        (h.indexOf('子ども') >= 0 && kidNames[r['子ども']]) ||
        (h.indexOf('対象') >= 0 && kidNames[String(r['対象'] || '').split('|')[0]]);
      readRows_(def).filter(hit).forEach((r) => { clearRow_(def, r); n++; });
    });
  });
  return 'テスト家族と、かかわるデータ ' + n + '件を消しました';
}

/** 役員が、テスト家族としてポータルを見る（その家族のキーを返す） */
function testLoginAction_(ctx, p) {
  if (!isTestUser_(p.id)) throw new Error('テスト家族だけ切りかえられます。');
  const f = readRows_(SHEETS.FAMILIES).find((x) => x.userId === p.id);
  if (!f) throw new Error('テスト家族がいません。先に「テスト家族を入れる」を押してください。');
  return { key: f['ポータルキー'], name: f['表示名'] };
}

// ===== Util.gs =====
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function fmt_(date, pattern) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, pattern);
}

function today_() {
  return fmt_(new Date(), 'yyyy-MM-dd');
}

function now_() {
  return fmt_(new Date(), 'yyyy-MM-dd HH:mm:ss');
}

/** 'yyyy-MM-dd' の日付文字列に n 日足す */
function addDays_(dateStr, n) {
  const p = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.toISOString().slice(0, 10);
}

/** '2026-10-18' → '10/18(日)' */
function formatDate_(dateStr) {
  const p = dateStr.split('-').map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
  return p[1] + '/' + p[2] + '(' + wd + ')';
}

/** 予定の日時を「10/18(日) 9:00〜12:00」の形にする */
function formatWhen_(ev) {
  let s = formatDate_(ev['日付']);
  if (ev['開始'] && ev['開始'] !== '終日') {
    s += ' ' + ev['開始'].replace(/^0/, '');
    if (ev['終了']) s += '〜' + ev['終了'].replace(/^0/, '');
  }
  return s;
}

/** 全角英数字・記号・スペースを半角にする */
function toHalfWidth_(s) {
  return String(s)
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ');
}

/** 「太郎 花子」「太郎、花子」などを名前の配列にする */
function splitNames_(s) {
  return String(s || '')
    .split(/[\s,、，・]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 'a=att&e=xxx&s=yes' → { a: 'att', e: 'xxx', s: 'yes' } */
function parseQuery_(data) {
  const out = {};
  String(data || '').split('&').forEach((pair) => {
    if (!pair) return;
    const i = pair.indexOf('=');
    const k = i < 0 ? pair : pair.slice(0, i);
    const v = i < 0 ? '' : pair.slice(i + 1);
    out[decodeURIComponent(k)] = decodeURIComponent(v);
  });
  return out;
}

function buildQuery_(obj) {
  return Object.keys(obj)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]))
    .join('&');
}

function md5Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8)
    .map((b) => ('0' + (b & 0xff).toString(16)).slice(-2))
    .join('');
}

/** ポータルの個人リンク用のキー（英数字32文字） */
function randomKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 32);
}

/**
 * 「たろう 3年 はなこ 1年」「たろう3年、はなこ」などを子どもの一覧にする。学年は省略できる。
 * @return {{name: string, grade: number}[]}
 */
function parseChildrenArgs_(s) {
  const out = [];
  splitNames_(toHalfWidth_(s)).forEach((token) => {
    const onlyGrade = token.match(/^([1-6])年?生?$/);
    if (onlyGrade) {
      if (out.length && !out[out.length - 1].grade) out[out.length - 1].grade = Number(onlyGrade[1]);
      return;
    }
    const withGrade = token.match(/^(.+?)[(（]?([1-6])年生?[)）]?$/);
    if (withGrade) out.push({ name: withGrade[1], grade: Number(withGrade[2]) });
    else out.push({ name: token, grade: 0 });
  });
  return out;
}

// ===== Videos.gs =====
/**
 * 参考動画：トレーニングの参考になる動画のリンク（YouTube など）を、クラブのみんなで集める。
 * だれでも足せる。消せるのは足した人と役員。目標の「やること」に動画を付けると、今日やることから開ける。
 */

const VIDEO_KINDS = ['走り方', 'スタート', 'ダッシュ', '跳躍', '投てき', '筋トレ・体幹', 'ストレッチ', 'なわとび', 'その他'];

/** YouTube の動画ID（watch?v= / youtu.be / shorts / live / embed）。なければ空 */
function youtubeId_(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

function videosFor_(ctx) {
  return readRows_(SHEETS.VIDEOS).filter((v) => v.id && v.URL).reverse().map((v) => ({ id: v.id, url: v.URL, yt: youtubeId_(v.URL), title: v['タイトル'], kind: v['種類'], memo: v['メモ'], by: v['追加者'], mine: v.userId === ctx.userId, at: String(v['日時']).slice(0, 10) }));
}

function addVideoAction_(ctx, p) {
  const url = String(p.url || '').trim().replace(/\s.*$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error('動画のリンク（https:// から始まるURL）を貼ってください。');
  if (readRows_(SHEETS.VIDEOS).some((v) => v.id && (v.URL === url || (youtubeId_(url) && youtubeId_(v.URL) === youtubeId_(url))))) throw new Error('この動画はもう入っています。');
  let title = String(p.title || '').trim().slice(0, 80);
  if (!title && youtubeId_(url)) {
    // YouTube の題名を取ってくる（取れなければ「YouTube の動画」）
    try {
      const res = UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url), { muteHttpExceptions: true });
      if (res.getResponseCode() === 200) title = String(JSON.parse(res.getContentText()).title || '').slice(0, 80);
    } catch (err) { console.warn(err); }
  }
  withLock_(() => appendRow_(SHEETS.VIDEOS, {
    id: randomKey_().slice(0, 10), URL: url.slice(0, 300), 'タイトル': title || (youtubeId_(url) ? 'YouTube の動画' : '参考動画'),
    '種類': VIDEO_KINDS.indexOf(p.kind) >= 0 ? p.kind : 'その他', 'メモ': String(p.memo || '').slice(0, 200), '追加者': ctx.name, userId: ctx.userId, '日時': now_(),
  }));
  return '参考動画を足しました' + (title ? '：' + title : '');
}

function deleteVideoAction_(ctx, p) {
  withLock_(() => {
    const v = readRows_(SHEETS.VIDEOS).find((x) => x.id && x.id === p.id);
    if (!v) throw new Error('動画が見つかりません。');
    if (v.userId !== ctx.userId && !ctx.admin) throw new Error('消せるのは、足した人と役員です。');
    clearRow_(SHEETS.VIDEOS, v);
  });
  return '参考動画を消しました';
}
