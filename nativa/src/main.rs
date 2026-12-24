//! EN MANO nativa: tus datos en la laptop, con o sin internet.
//!
//! `plata` hace las cuentas, `base` guarda la copia local cifrada, `nube` la
//! trae de Supabase, `boveda` cuida las claves con el PIN y `planes` le pide a
//! Claude Code ideas para las acciones.

mod base;
mod bloqueo;
mod boveda;
mod nube;
mod planes;
mod plata;
mod ui;

use adw::prelude::*;

fn main() -> gtk::glib::ExitCode {
    // Otro nombre al desarrollar: si no, abriría la ventana de la instalada.
    let id = if cfg!(debug_assertions) { "ar.enmano.Nativa.Prueba" } else { "ar.enmano.Nativa" };
    let aplicacion = adw::Application::builder().application_id(id).build();
    aplicacion.connect_activate(ui::App::abrir);
    aplicacion.run()
}
