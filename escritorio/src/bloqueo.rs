//! Cuándo bloquear sin que nadie lo pida: diez minutos sin usar la app, la
//! pantalla bloqueada o la laptop suspendida.

use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};
use zbus::blocking::{Connection, MessageIterator};

const CADA: Duration = Duration::from_secs(5);

fn sin_uso() -> Duration {
    // Para probarlo sin esperar; la versión instalada no lo mira.
    #[cfg(debug_assertions)]
    if let Some(segundos) = std::env::var("EN_MANO_SIN_USO").ok().and_then(|s| s.parse().ok()) {
        return Duration::from_secs(segundos);
    }
    Duration::from_secs(10 * 60)
}

pub fn vigilar(app: &AppHandle) {
    let de_uso = app.clone();
    std::thread::spawn(move || vigilar_uso(&de_uso));

    for (sistema, regla) in [
        (false, "type='signal',interface='org.gnome.ScreenSaver',member='ActiveChanged'"),
        (true, "type='signal',interface='org.freedesktop.login1.Manager',member='PrepareForSleep'"),
    ] {
        let app = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = escuchar(&app, sistema, regla) {
                // Sin la señal queda el límite por falta de uso, que también cuenta lo suspendido.
                eprintln!("sin aviso de bloqueo ({regla}): {e}");
            }
        });
    }
}

/// Las dos señales traen un booleano: verdadero al bloquear o suspender.
fn escuchar(app: &AppHandle, sistema: bool, regla: &str) -> zbus::Result<()> {
    let bus = if sistema { Connection::system()? } else { Connection::session()? };
    for mensaje in MessageIterator::for_match_rule(regla, &bus, None)? {
        if mensaje?.body().deserialize::<bool>().unwrap_or(false) {
            crate::bloquear(app);
        }
    }
    Ok(())
}

fn vigilar_uso(app: &AppHandle) {
    let bus = Connection::session().ok();
    let limite = sin_uso();
    // Reloj de pared a propósito: el monótono no avanza con la laptop suspendida.
    let mut ultimo_uso = SystemTime::now();
    loop {
        std::thread::sleep(CADA);
        if !crate::abierta(app) {
            ultimo_uso = SystemTime::now();
            continue;
        }
        let enfocada = app.webview_windows().values().any(|v| v.is_focused().unwrap_or(false));
        if enfocada {
            let quieto = bus.as_ref().and_then(sin_tocar).unwrap_or_default();
            // Al volver de suspendida la ventana sigue enfocada: si ya se pasó, no cuenta como uso.
            if quieto < CADA * 2 && ultimo_uso.elapsed().unwrap_or_default() < limite {
                ultimo_uso = SystemTime::now();
            }
        }
        if ultimo_uso.elapsed().unwrap_or_default() >= limite {
            crate::bloquear(app);
        }
    }
}

/// Hace cuánto que nadie toca el teclado ni el mouse, según GNOME.
fn sin_tocar(bus: &Connection) -> Option<Duration> {
    let respuesta = bus
        .call_method(
            Some("org.gnome.Mutter.IdleMonitor"),
            "/org/gnome/Mutter/IdleMonitor/Core",
            Some("org.gnome.Mutter.IdleMonitor"),
            "GetIdletime",
            &(),
        )
        .ok()?;
    respuesta.body().deserialize::<u64>().ok().map(Duration::from_millis)
}
