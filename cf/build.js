// Cloudflare 版のサーバーを作る: node cf/build.js → cf/dist/worker.js
// 今のサーバー（src/*.gs）をそのまま、Apps Script のまね（tests/gas-mock.js）の上で動かす。
// Workers では eval が使えないので、.gs は「1つの関数の中身」として、作るときに埋め込む。
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const src = path.join(root, 'src');

const gsNames = fs.readdirSync(src).filter((f) => f.endsWith('.gs')).sort();
const code = gsNames.map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n;\n');
const GLOBALS = ['console', 'Date', 'PropertiesService', 'SpreadsheetApp', 'LockService', 'CacheService', 'Utilities', 'CalendarApp', 'UrlFetchApp', 'ContentService', 'ScriptApp', 'Session', 'HtmlService', 'DriveApp'];
const program = 'function GAS_PROGRAM(ctx) {\n  const { ' + GLOBALS.join(', ') + ' } = ctx;\n' + code +
  '\n;\n  return { doGet: doGet, doPost: doPost, api: api, portalKeyFor_: portalKeyFor_, renameKid_: renameKid_, readRows_: readRows_, SHEETS: SHEETS, initSheets: function () { Object.keys(SHEETS).forEach(function (k) { sheet_(SHEETS[k]); }); } };\n}\n';

let mock = fs.readFileSync(path.join(root, 'tests/gas-mock.js'), 'utf8');
const swap = (a, b) => { if (mock.indexOf(a) < 0) throw new Error('gas-mock.js が変わりました: ' + a); mock = mock.replace(a, b); };
swap("const fs = require('fs');\nconst path = require('path');\nconst vm = require('vm');\nconst crypto = require('crypto');",
  "const FILES = " + JSON.stringify({ 'Portal.html': fs.readFileSync(path.join(src, 'Portal.html'), 'utf8') }) + ";\n" +
  "const fs = { readFileSync: (p) => FILES[String(p).split('/').pop()] };\nconst path = { join: (...a) => a.join('/') };\n");
swap("  vm.createContext(ctx);\n", '');
swap(/  const code = fs\.readdirSync\(SRC\)[^\n]*\n  vm\.runInContext\([^\n]*\n/.exec(mock)[0], '  Object.assign(ctx, GAS_PROGRAM(ctx));\n');
swap("      ctx.__run('Object.keys(SHEETS).forEach((k) => sheet_(SHEETS[k]))');", '      ctx.initSheets();');
swap("const SRC = path.join(__dirname, '..', 'src');", "const SRC = 'src';");
swap('module.exports = { createGas };', '');

const out = "// このファイルは cf/build.js が作ります。直接直さないでください\n" +
  "import { createHash, randomUUID } from 'node:crypto';\nimport { Buffer } from 'node:buffer';\nconst crypto = { createHash, randomUUID };\n" +
  program + mock + '\nexport { createGas };\n';
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist/gas.js'), out);
// 画面：GitHub Pages 用に作ったもの（docs/）の、サーバーの住所だけ Cloudflare に。LINE ログインのかわりに「わが家をえらぶ」
function page(file) {
  let h = fs.readFileSync(path.join(root, 'docs', file), 'utf8');
  h = h.replace(/var EXPECT_SERVER = "[^"]*";/, 'var EXPECT_SERVER = "";').replace(/var API_URL = "[^"]*";/, 'var API_URL = "/api"; var NO_LINE = true;').replace(/var HOME_URL = "[^"]*";/, 'var HOME_URL = "__ORIGIN__/";');
  if (h.indexOf('var NO_LINE = true') < 0) throw new Error('API_URL が見つかりません: ' + file);
  return h.replace('<head>', '<head>\n<meta name="robots" content="noindex">');
}
fs.writeFileSync(path.join(__dirname, 'dist/pages.js'), 'export const PAGES = ' + JSON.stringify({ lite: page('index.html'), staff: page('staff/index.html') }) + ';\n');
['worker.js', 'notify.mjs', 'jaaf.mjs'].forEach((f) => fs.copyFileSync(path.join(__dirname, f), path.join(__dirname, 'dist', f)));
console.log('cf/dist/gas.js を作りました（' + Math.round(out.length / 1024) + 'KB）');
