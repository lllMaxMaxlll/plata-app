#!/usr/bin/env bash
# Conecta el bot de Telegram con la app. Pide el token sin mostrarlo y no
# guarda nada en disco. Uso: ./scripts/registrar-webhook.sh https://<tu-dominio>
set -euo pipefail
app="${1:?Uso: $0 https://<tu-dominio>}"
url="${app%/}/api/telegram"

# Los secretos van por stdin (-K -) para que no aparezcan en la lista de procesos.
telegram() { # método, json
  printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$token" "$1" |
    curl -sS -m 20 -K - -H 'Content-Type: application/json' --data "$2"
}
probar() {
  printf 'header = "X-Telegram-Bot-Api-Secret-Token: %s"\n' "$secreto" |
    curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - -H 'Content-Type: application/json' --data '{}' "$url"
}

read -rsp 'Token del bot (de @BotFather, no se muestra): ' token; echo
[[ $token =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || { echo 'Eso no parece un token de bot.' >&2; exit 1; }
quien=$(telegram getMe '{}')
[[ $quien == *'"ok":true'* ]] || { echo 'Telegram no reconoce ese token.' >&2; exit 1; }
echo "Bot: @$(sed -E 's/.*"username":"([^"]+)".*/\1/' <<<"$quien")"

read -rsp 'TELEGRAM_WEBHOOK_SECRET, si lo tenés anotado (si no, Enter y genero uno): ' secreto; echo
if [[ -z $secreto ]]; then
  secreto=$(openssl rand -hex 32)
  printf '\nCargá este valor en Cloudflare (Workers & Pages → plata-app → Settings →\nVariables and Secrets) como secret TELEGRAM_WEBHOOK_SECRET y desplegá:\n\n  %s\n\n' "$secreto"
  read -rp 'Cuando esté guardado, Enter para seguir. '
fi
[[ $secreto =~ ^[A-Za-z0-9_-]{1,256}$ ]] || { echo 'El secreto sólo puede tener letras, números, _ y -.' >&2; exit 1; }

echo 'Probando que la app lo acepte...'
for _ in {1..12}; do
  codigo=$(probar || true)
  [[ $codigo == 200 ]] && break
  sleep 5
done
[[ $codigo == 200 ]] || { echo "La app responde $codigo: el secreto de Cloudflare no es ese o falta desplegar." >&2; exit 1; }

# Se descartan los mensajes viejos: si no, los gastos que mandaste mientras el
# bot no contestaba se registrarían todos juntos ahora.
r=$(telegram setWebhook "{\"url\":\"$url\",\"secret_token\":\"$secreto\",\"allowed_updates\":[\"message\",\"callback_query\"],\"drop_pending_updates\":true}")
[[ $r == *'"ok":true'* ]] || { echo "Telegram lo rechazó: $r" >&2; exit 1; }
echo 'Listo. Mandale «3500 prueba» al bot: tiene que preguntar con qué cuenta.'
