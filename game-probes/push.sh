#!/bin/sh
# Phénix game-probe (shell + curl). Aucun root requis.
#   PHX_URL=https://status.exemple.fr PHX_TOKEN=phx_pr_… PORT=25565 ./push.sh
# Lancement en arrière-plan sur un hébergement mutualisé :  nohup ./push.sh >/dev/null 2>&1 &
# Ou via cron (toutes les minutes) :  * * * * * PHX_URL=… PHX_TOKEN=… ONCE=1 /chemin/push.sh
DIR=$(cd "$(dirname "$0")" && pwd)
[ -f "$DIR/push.env" ] && . "$DIR/push.env"
: "${PHX_URL:?PHX_URL requis}"; : "${PHX_TOKEN:?PHX_TOKEN requis}"
INTERVAL=${INTERVAL:-30}; HOST=${HOST:-127.0.0.1}; PORT=${PORT:-}
[ "$INTERVAL" -lt 10 ] && INTERVAL=10

beat() {
  STATUS=up; MSG="en vie"; PING=""
  if [ -n "$PORT" ]; then
    T0=$(date +%s%N 2>/dev/null || echo 0)
    if (command -v nc >/dev/null && nc -z -w 5 "$HOST" "$PORT") 2>/dev/null || (exec 3<>"/dev/tcp/$HOST/$PORT") 2>/dev/null; then
      MSG="port $PORT ouvert"; T1=$(date +%s%N 2>/dev/null || echo 0); [ "$T0" != 0 ] && PING=$(( (T1 - T0) / 1000000 ))
    else STATUS=down; MSG="port $PORT fermé"; fi
  fi
  curl -fsS -m 10 -G "${PHX_URL%/}/api/probe/push" \
    --data-urlencode "token=$PHX_TOKEN" --data-urlencode "status=$STATUS" --data-urlencode "msg=$MSG" \
    ${PING:+--data-urlencode "ping=$PING"} ${INFO:+--data-urlencode "info=$INFO"} >/dev/null \
    || echo "$(date) envoi impossible" >&2
}

if [ -n "$ONCE" ]; then beat; exit 0; fi
echo "Phénix game-probe → $PHX_URL toutes les ${INTERVAL}s"
while true; do beat; sleep "$INTERVAL"; done
