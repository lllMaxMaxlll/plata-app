//! Los colores de Perla (claro) y Tinta suave (oscuro), y su cambio en vivo.

const CLARO: &str = "--fondo:#f1f3ef;--tarjeta:#fcfdfb;--superficie:#e4e9df;--texto:#20271e;--suave:#5c6657;\
    --borde:#c4cebe;--control:#85917e;--linea:#141414;--sombra:#141414;--lima:#d4ff3a;--coral:#ff9479;\
    --verde:#21643b;--error:#b03221;--foco:#537520;";
const OSCURO: &str = "--fondo:#181a18;--tarjeta:#232622;--superficie:#30352e;--texto:#f2f0e8;--suave:#b6bbae;\
    --borde:#51594d;--control:#7d8877;--linea:#b6bbae;--sombra:#5d6658;--lima:#c6e76b;--coral:#f0aa95;\
    --verde:#a5d4ae;--error:#ffb29d;--foco:#c6e76b;";
/// Lo que Adwaita dibuja solo: menús, diálogos y foco.
const ADWAITA: &str = "--window-bg-color:var(--fondo);--window-fg-color:var(--texto);--view-bg-color:var(--tarjeta);\
    --view-fg-color:var(--texto);--sidebar-bg-color:var(--fondo);--popover-bg-color:var(--tarjeta);\
    --popover-fg-color:var(--texto);--accent-bg-color:var(--texto);--accent-fg-color:var(--fondo);\
    --accent-color:var(--texto);";

pub fn aplicar() {
    let hoja = gtk::CssProvider::new();
    let pantalla = gtk::gdk::Display::default().expect("no hay pantalla");
    gtk::style_context_add_provider_for_display(&pantalla, &hoja, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    let pintar = move |tema: &adw::StyleManager| {
        let colores = if tema.is_dark() { OSCURO } else { CLARO };
        hoja.load_from_string(&format!(
            ":root {{{colores}{ADWAITA}}}\n{}{}",
            super::iconos::hoja(),
            include_str!("../estilo.css")
        ));
    };
    let tema = adw::StyleManager::default();
    pintar(&tema);
    tema.connect_dark_notify(pintar);
}

pub fn oscuro() -> bool {
    adw::StyleManager::default().is_dark()
}
