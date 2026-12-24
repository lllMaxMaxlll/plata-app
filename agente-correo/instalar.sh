#!/usr/bin/env bash
# Compila e instala el agente para este usuario. No lo enciende: eso se hace a
# mano, después de mirar `plata-correo revisar`.
set -euo pipefail
cd "$(dirname "$0")"

command -v pdftotext >/dev/null || { echo "falta pdftotext: sudo dnf install poppler-utils" >&2; exit 1; }
cargo build --release
install -Dm755 target/release/plata-correo ~/.local/bin/plata-correo
install -Dm644 -t ~/.config/systemd/user systemd/plata-correo.service systemd/plata-correo.timer
systemctl --user daemon-reload

echo "Listo. Para ver qué mandaría:  ~/.local/bin/plata-correo revisar"
echo "Para encenderlo:               systemctl --user enable --now plata-correo.timer"
