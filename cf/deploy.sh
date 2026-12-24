#!/bin/sh
# Cloudflare 版を置く（API トークンは環境で自動で付く前提）
# 使い方: CF_ACCOUNT_ID=... sh cf/deploy.sh   （はじめての時だけ OFFICER_PIN=... も付けると、役員の合言葉を入れる）
set -e
A="${CF_ACCOUNT_ID:?CF_ACCOUNT_ID を入れてください}"
API=https://api.cloudflare.com/client/v4/accounts/$A
NAME=kahoku-portal
DIR=$(cd "$(dirname "$0")" && pwd)
node "$DIR/build.js"
DB=$(curl -s "$API/d1/database?name=$NAME" | python3 -c "import sys,json;r=json.load(sys.stdin)['result'];print(r[0]['uuid'] if r else '')")
[ -n "$DB" ] || DB=$(curl -s -X POST "$API/d1/database" -H 'Content-Type: application/json' -d "{\"name\":\"$NAME\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['result']['uuid'])")
echo "D1: $DB"
META="{\"main_module\":\"worker.js\",\"compatibility_date\":\"2024-11-01\",\"compatibility_flags\":[\"nodejs_compat\"],\"keep_bindings\":[\"secret_text\"],\"bindings\":[{\"type\":\"d1\",\"name\":\"DB\",\"id\":\"$DB\"}]}"
cd "$DIR/dist"
curl -s -X PUT "$API/workers/scripts/$NAME" -F "metadata=$META;type=application/json" \
  -F "worker.js=@worker.js;type=application/javascript+module" -F "gas.js=@gas.js;type=application/javascript+module" -F "pages.js=@pages.js;type=application/javascript+module" -F "notify.mjs=@notify.mjs;type=application/javascript+module" -F "jaaf.mjs=@jaaf.mjs;type=application/javascript+module" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print('upload',d['success'],d['errors'])"
curl -s -X POST "$API/workers/scripts/$NAME/subdomain" -H 'Content-Type: application/json' -d '{"enabled":true,"previews_enabled":false}' | python3 -c "import sys,json;d=json.load(sys.stdin);print('workers.dev',d['success'],d['errors'])"
if [ -n "$OFFICER_PIN" ]; then
  curl -s -X PUT "$API/workers/scripts/$NAME/secrets" -H 'Content-Type: application/json' -d "{\"name\":\"OFFICER_PIN\",\"text\":\"$OFFICER_PIN\",\"type\":\"secret_text\"}" | python3 -c "import sys,json;d=json.load(sys.stdin);print('pin',d['success'],d['errors'])"
fi
# 毎朝 7:13（日本時間）に陸協HPを確認
curl -s -X PUT "$API/workers/scripts/$NAME/schedules" -H 'Content-Type: application/json' -d '[{"cron":"13 22 * * *"}]' | python3 -c "import sys,json;d=json.load(sys.stdin);print('cron',d['success'],d['errors'])"
