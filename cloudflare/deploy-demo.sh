#!/bin/sh
# お試しポータルの Worker を Cloudflare に置く（API トークンは環境で自動で付く前提）
# 使い方: CF_ACCOUNT_ID=... sh cloudflare/deploy-demo.sh
set -e
A="${CF_ACCOUNT_ID:?CF_ACCOUNT_ID を入れてください}"
API=https://api.cloudflare.com/client/v4/accounts/$A
DIR=$(cd "$(dirname "$0")" && pwd)
DB=$(curl -s "$API/d1/database?name=kahoku-demo" | python3 -c "import sys,json;r=json.load(sys.stdin)['result'];print(r[0]['uuid'] if r else '')")
if [ -z "$DB" ]; then
  DB=$(curl -s -X POST "$API/d1/database" -H 'Content-Type: application/json' -d '{"name":"kahoku-demo"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['result']['uuid'])")
fi
echo "D1: $DB"
META="{\"main_module\":\"demo-worker.js\",\"compatibility_date\":\"2024-11-01\",\"bindings\":[{\"type\":\"d1\",\"name\":\"DB\",\"id\":\"$DB\"}]}"
curl -s -X PUT "$API/workers/scripts/kahoku-demo" -F "metadata=$META;type=application/json" -F "demo-worker.js=@$DIR/demo-worker.js;type=application/javascript+module" | python3 -c "import sys,json;d=json.load(sys.stdin);print('upload',d['success'],d['errors'])"
curl -s -X POST "$API/workers/scripts/kahoku-demo/subdomain" -H 'Content-Type: application/json' -d '{"enabled":true,"previews_enabled":false}' | python3 -c "import sys,json;d=json.load(sys.stdin);print('workers.dev',d['success'],d['errors'])"
