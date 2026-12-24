//! EN MANO nativa: tus datos en la laptop, con o sin internet.
//!
//! `plata` hace las cuentas, `base` guarda la copia local cifrada, `nube` la
//! trae de Supabase y `boveda` cuida las claves con el PIN.

mod base;
mod bloqueo;
mod boveda;
mod nube;
mod plata;
mod ui;

use adw::prelude::*;

fn main() -> gtk::glib::ExitCode {
    let aplicacion = adw::Application::builder().application_id("ar.enmano.Nativa").build();
    aplicacion.connect_activate(ui::App::abrir);
    aplicacion.run()
}
