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
const SERVER_VERSION = 'dev';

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
  TARGETS: ['全員', '3年生以上', '4年生以上', '希望者'],
  ABSENCE_REASONS: ['体調不良', '家の都合', '学校行事', 'その他'],
  // 大会の手続き（チェックリスト）の種類
  TASKS: ['エントリー控え', '参加費支払い', 'プログラム', '受付', '招集', '進出', 'リレー予選', 'リレー決勝', 'レーン', 'ナンバー', 'リザルト', '陣地', '集金催促', 'エントリー催促', '参加費の受け渡し', '結果入力催促', '当番表メモ'],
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
