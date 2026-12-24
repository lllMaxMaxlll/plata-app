/// Declararlos hace que Tauri exija un permiso: sólo la ventana del panel lo
/// tiene (`capabilities/panel.json`), y la que muestra la web no puede usarlos.
const COMANDOS: &[&str] = &[
    "estado", "crear", "desbloquear", "olvidar", "ver_web",
    "correo_estado", "correo_pendientes", "correo_sync", "correo_pausar",
];

fn main() {
    let manifiesto = tauri_build::AppManifest::new().commands(COMANDOS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifiesto)).expect("no se pudo preparar Tauri");
}
