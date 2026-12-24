#!/usr/bin/env bash
# Compila EN MANO y la instala para este usuario, con su ícono en el menú.
set -euo pipefail
cd "$(dirname "$0")"

pkg-config --exists gtk4 libadwaita-1 || {
  echo "faltan librerías: sudo dnf install gtk4-devel libadwaita-devel" >&2
  exit 1
}
cargo build --release --locked

id=ar.enmano.Nativa
datos="${XDG_DATA_HOME:-$HOME/.local/share}"
install -Dm755 "${CARGO_TARGET_DIR:-target}/release/en-mano-nativa" ~/.local/bin/en-mano-nativa
install -Dm644 "recursos/$id.svg" "$datos/icons/hicolor/scalable/apps/$id.svg"
install -Dm644 -t "$datos/fonts/en-mano" recursos/fuentes/*/*.ttf
fc-cache "$datos/fonts/en-mano"
# Si ya hay un índice de íconos, GNOME sólo mira ahí: sin renovarlo, el nuevo no aparece.
gtk-update-icon-cache -qtf "$datos/icons/hicolor" || true
# Ruta completa: el menú de GNOME no siempre tiene ~/.local/bin en el PATH.
mkdir -p "$datos/applications"
cat > "$datos/applications/$id.desktop" <<FIN
[Desktop Entry]
Type=Application
Name=EN MANO
Comment=Tu plata, en claro, con o sin internet
Exec=$HOME/.local/bin/en-mano-nativa
Icon=$id
Categories=Office;Finance;
StartupWMClass=$id
FIN
update-desktop-database "$datos/applications" 2>/dev/null || true

# Para los planes de acciones. Versión fija: lee la web y corre código de terceros.
if command -v uv >/dev/null; then
  uv tool install --quiet 'vibe-trading-ai==0.1.21' --python 3.13
else
  echo "sin uv no se instala Vibe-Trading: todo anda menos armar planes" >&2
fi
for programa in claude bwrap; do
  command -v "$programa" >/dev/null || echo "falta $programa: hace falta para armar planes" >&2
done

echo "Listo: buscá EN MANO en el menú."
