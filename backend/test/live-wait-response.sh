#!/bin/zsh
# Live verification of GeminiBrowserController._waitForResponseComplete changes
# (settled-turn fast path + deadline salvage) through the OpenAI-compatible router.
# Usage: ./test/live-wait-response.sh [port] [model]
set -eu
PORT="${1:-3000}"
MODEL="${2:-neon}"
PROMPT='Return ONLY valid JSON, no Markdown fences, no commentary. Shape: {"reviews":[{"id":1,"approved":true,"correctedKhmer":"<one short Khmer sentence>","reason":"<one short English sentence>","category":"meaning","severity":"warning","confidence":0.9}]} . Produce exactly 45 review entries with ids 1..45. Every correctedKhmer must be a distinct natural Khmer sentence about everyday life. Do not truncate.'

BODY=$(python3 - "$PROMPT" <<'PY'
import json, sys
print(json.dumps({"model": "PLACEHOLDER_MODEL", "new_chat": True, "stream": False,
  "messages": [{"role": "user", "content": sys.argv[1]}]}))
PY
)
BODY=${BODY/PLACEHOLDER_MODEL/$MODEL}

START=$(python3 -c 'import time; print(time.time())')
HTTP_CODE=$(curl -s -o /tmp/live_reply.json -w '%{http_code}' -m 600 \
  -H 'Content-Type: application/json' \
  --data-binary "$BODY" \
  "http://127.0.0.1:${PORT}/v1/chat/completions")
END=$(python3 -c 'import time; print(time.time())')

echo "model=$MODEL http=$HTTP_CODE"
python3 - "$START" "$END" <<'PY'
import json, sys
dur = float(sys.argv[2]) - float(sys.argv[1])
print(f"wall_seconds={dur:.1f}")
try:
    d = json.load(open('/tmp/live_reply.json'))
except Exception:
    print(open('/tmp/live_reply.json').read()[:400]); raise SystemExit
if 'error' in d:
    print('error:', d['error'].get('message', d['error'])[:300]); raise SystemExit
c = d['choices'][0]['message']['content']
print('content_chars=', len(c))
print('usage=', d.get('usage'))
print('head=', c[:200].replace('\n', ' '))
try:
    reviews = json.loads(c)['reviews']
    ids = [r.get('id') for r in reviews]
    print('json_reviews=', len(reviews), 'ids_unique=', len(set(ids)), 'ids_1_to_45=', ids == list(range(1, 46)))
except Exception as e:
    print('json_parse=FAILED', e)
PY
