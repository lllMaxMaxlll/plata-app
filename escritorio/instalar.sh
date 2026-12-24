#!/usr/bin/env bash
# Compila EN MANO y la instala para este usuario, con su ícono en el menú.
set -euo pipefail
cd "$(dirname "$0")"

pkg-config --exists webkit2gtk-4.1 gtk+-3.0 || {
  echo "faltan librerías: sudo dnf install webkit2gtk4.1-devel gtk3-devel" >&2
  exit 1
}
cargo build --release --features custom-protocol

datos="${XDG_DATA_HOME:-$HOME/.local/share}"
install -Dm755 target/release/en-mano ~/.local/bin/en-mano
install -Dm644 icons/icon.png "$datos/icons/hicolor/512x512/apps/en-mano.png"
install -Dm644 icons/icon.svg "$datos/icons/hicolor/scalable/apps/en-mano.svg"
# Si ya hay un índice de íconos, GNOME sólo mira ahí: sin renovarlo, el nuevo no aparece.
gtk-update-icon-cache -qtf "$datos/icons/hicolor" || true
# Ruta completa: el menú de GNOME no siempre tiene ~/.local/bin en el PATH.
mkdir -p "$datos/applications"
cat > "$datos/applications/en-mano.desktop" <<FIN
[Desktop Entry]
Type=Application
Name=EN MANO
Comment=Tu plata, en claro
Exec=$HOME/.local/bin/en-mano
Icon=en-mano
Categories=Office;Finance;
StartupWMClass=en-mano
FIN
update-desktop-database "$datos/applications" 2>/dev/null || true

echo "Listo: buscá EN MANO en el menú."
