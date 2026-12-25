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
  editRecord: { admin: true, run: editRecordAction_ },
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
