// お試しポータル（ダミーデータ）を作る: node tools/build-demo.js → docs/demo/index.html
// 本物のサーバーにはつながらない。テスト用の偽サーバー（tests/gas-mock.js）と src/*.gs を、ブラウザの中で動かす。
// --check を付けると、最新かどうかだけ確かめる（テスト用）
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
// みんなで共有するダミーデータの置き場（cloudflare/demo-worker.js）。空にすると、端末ごとのダミーデータになる
const DEMO_API = 'https://kahoku-demo.kahokuss-rikujyo.workers.dev';
const src = path.join(root, 'src');

function build() {
  const files = {};
  fs.readdirSync(src).filter((f) => f.endsWith('.gs') || f === 'Portal.html').sort().forEach((f) => { files[f] = fs.readFileSync(path.join(src, f), 'utf8'); });
  const js = (v) => JSON.stringify(v).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\!--');
  return '<!doctype html>\n<!-- このファイルは tools/build-demo.js が作ります。直接直さないでください -->\n<html lang="ja"><head><meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="robots" content="noindex">\n<title>お試しポータル（ダミーデータ）</title>\n<style>\n' +
    'html,body{margin:0;height:100%;background:#e9eef0;font-family:"Hiragino Sans","Noto Sans CJK JP",system-ui,sans-serif}\nbody{display:flex;flex-direction:column}\n' +
    // 見る人の切りかえは、左下の小さなボタンから（画面の上はふさがない）
    '#fab{position:fixed;left:10px;bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:20;border:0;border-radius:999px;padding:7px 12px;background:rgba(106,79,176,.92);color:#fff;font:inherit;font-size:12.5px;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.25)}\n' +
    '#menu{position:fixed;left:10px;bottom:calc(126px + env(safe-area-inset-bottom,0px));z-index:21;background:#fff;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.25);padding:8px;display:grid;gap:4px;min-width:220px;font-size:14px}\n' +
    '#menu[hidden]{display:none}#menu b{font-size:12px;color:#6a4fb0;padding:4px 8px}#menu button{border:0;background:#f3f0fa;border-radius:10px;padding:9px 10px;text-align:left;font:inherit;font-size:14px;color:#222}\n' +
    '#menu button.on{background:#6a4fb0;color:#fff;font-weight:700}#menu .sub{font-size:11.5px;color:#666;padding:2px 8px}#menu .reset{background:#fff;color:#6a4fb0;text-align:center;font-size:13px}\n' +
    '#app{display:block;border:0;width:100%;flex:1;min-height:0;background:#e9eef0}\n#loading{padding:24px;text-align:center;color:#5f7079}\n</style></head><body>\n' +
    '<button id="fab" type="button" aria-haspopup="true">👤 <span id="whoName"></span> ▾</button>\n' +
    '<div id="menu" hidden role="menu"><b>🧪 お試し（ダミーデータ）・だれで見る</b><div id="whoList" style="display:grid;gap:4px"></div><div class="sub" id="shareNote">本物のデータには入りません</div><button class="reset" id="reset" type="button">最初の状態にもどす</button></div>\n' +
    '<div id="loading">ダミーデータを準備しています…</div>\n' +
    '<iframe id="app" title="お試しポータル" allow="web-share; clipboard-write" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"></iframe>\n' +
    '<script>var DEMO_API = ' + js(DEMO_API) + ';\nvar FILES = ' + js(files) + ';\nvar GAS_MOCK_SRC = ' + js(fs.readFileSync(path.join(root, 'tests/gas-mock.js'), 'utf8')) + ';<\/script>\n' +
    '<script>\n' + fs.readFileSync(path.join(__dirname, 'demo-browser.js'), 'utf8') + '<\/script>\n</body></html>\n';
}

const target = path.join(root, 'docs/demo/index.html');
const out = build();
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (cur !== out) { console.error('docs/demo/index.html が古いです。node tools/build-demo.js を実行してください'); process.exit(1); }
} else {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, out);
  console.log('docs/demo/index.html を作りました（' + Math.round(out.length / 1024) + 'KB）');
}
