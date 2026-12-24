//! Antes de ver nada: crear el PIN, ponerlo y entrar con la cuenta.

use super::App;
use super::piezas::{columna, parrafo, tarjeta, texto};
use adw::prelude::*;
use std::rc::Rc;

fn portada(formulario: &gtk::Box, pie: Option<&gtk::Widget>) -> gtk::Widget {
    let caja = columna(6);
    caja.set_valign(gtk::Align::Center);
    caja.set_margin_bottom(32);
    let svg: &'static [u8] = if super::estilo::oscuro() {
        include_bytes!("../../recursos/moneda-oscura.svg")
    } else {
        include_bytes!("../../recursos/moneda.svg")
    };
    let moneda = gtk::Image::builder().pixel_size(88).build();
    if let Ok(figura) = gtk::gdk::Texture::from_bytes(&gtk::glib::Bytes::from_static(svg)) {
        moneda.set_paintable(Some(&figura));
    }
    caja.append(&moneda);
    for (contenido, clase) in [("EN MANO", "marca"), ("Tu plata, en claro.", "fuerte")] {
        let etiqueta = texto(contenido, &[clase]);
        etiqueta.set_xalign(0.5);
        caja.append(&etiqueta);
    }
    formulario.set_margin_top(18);
    caja.append(formulario);
    if let Some(pie) = pie {
        caja.append(pie);
    }

    let ancho = adw::Clamp::builder().maximum_size(420).vexpand(true).child(&caja).build();
    let marco = adw::ToolbarView::new();
    marco.add_css_class("fondo");
    let barra = adw::HeaderBar::builder().show_title(false).build();
    marco.add_top_bar(&barra);
    marco.set_content(Some(&ancho));
    marco.upcast()
}

struct Formulario {
    caja: gtk::Box,
    error: gtk::Label,
    boton: gtk::Button,
}

fn formulario(titulo: &str, ayuda: &str, accion: &str) -> Formulario {
    let caja = tarjeta(&["principal"]);
    caja.append(&texto(titulo, &["subtitulo"]));
    if !ayuda.is_empty() {
        caja.append(&parrafo(ayuda, &["suave"]));
    }
    let error = parrafo("", &["error"]);
    error.set_visible(false);
    let boton = gtk::Button::builder().label(accion).css_classes(["accion"]).build();
    Formulario { caja, error, boton }
}

impl Formulario {
    fn campo(&self, nombre: &str, entrada: &impl IsA<gtk::Widget>) {
        let etiqueta = texto(nombre, &["fuerte"]);
        etiqueta.set_mnemonic_widget(Some(entrada));
        self.caja.append(&etiqueta);
        self.caja.append(entrada);
    }

    fn cerrar(&self) {
        self.caja.append(&self.error);
        self.caja.append(&self.boton);
    }

    fn fallar(&self, mensaje: &str) {
        self.error.set_label(mensaje);
        self.error.set_visible(!mensaje.is_empty());
    }
}

fn entrada_pin() -> gtk::PasswordEntry {
    let entrada = gtk::PasswordEntry::builder().css_classes(["pin"]).activates_default(true).xalign(0.5).build();
    // El campo de contraseña no deja elegir el teclado ni el largo; el texto de adentro, sí.
    if let Some(texto) = entrada.first_child().and_downcast::<gtk::Text>() {
        texto.set_input_purpose(gtk::InputPurpose::Pin);
        texto.set_max_length(12);
    }
    entrada
}

pub fn crear_pin(app: &Rc<App>, aviso: &str) -> gtk::Widget {
    let f = Rc::new(formulario(
        "Creá un PIN",
        "Entre 6 y 12 números. Lo vas a usar cada vez que abras la app en esta laptop.",
        "Crear PIN",
    ));
    let (pin, otra) = (entrada_pin(), entrada_pin());
    f.campo("PIN", &pin);
    f.campo("Repetilo", &otra);
    f.cerrar();
    f.fallar(aviso);

    let (app, forma) = (app.clone(), f.clone());
    let foco = pin.clone();
    f.boton.connect_clicked(move |boton| {
        if pin.text() != otra.text() {
            forma.fallar("Los dos PIN no coinciden.");
            return;
        }
        boton.set_sensitive(false);
        let (app, forma, pin) = (app.clone(), forma.clone(), pin.text().to_string());
        gtk::glib::spawn_future_local(async move {
            if let Err(e) = app.crear(pin).await {
                forma.fallar(&format!("{e:#}"));
                forma.boton.set_sensitive(true);
            }
        });
    });
    terminar(&f, None, &foco)
}

pub fn pedir_pin(app: &Rc<App>) -> gtk::Widget {
    let f = Rc::new(formulario("Entrá con tu PIN", "", "Entrar"));
    let pin = entrada_pin();
    f.campo("PIN", &pin);
    f.cerrar();

    let (de_app, forma, foco) = (app.clone(), f.clone(), pin.clone());
    f.boton.connect_clicked(move |boton| {
        boton.set_sensitive(false);
        let (app, forma, pin) = (de_app.clone(), forma.clone(), pin.clone());
        gtk::glib::spawn_future_local(async move {
            match app.desbloquear(pin.text().to_string()).await {
                Ok(None) => return,
                Ok(Some(0)) => {
                    app.empezar_de_nuevo("Demasiados intentos: borré los datos de esta laptop. Creá otro PIN.");
                    return;
                }
                Ok(Some(1)) => forma.fallar("Ese no es. Queda 1 intento."),
                Ok(Some(quedan)) => forma.fallar(&format!("Ese no es. Quedan {quedan} intentos.")),
                Err(e) => forma.fallar(&format!("{e:#}")),
            }
            forma.boton.set_sensitive(true);
            pin.set_text("");
            pin.grab_focus();
        });
    });

    let olvide = gtk::Button::builder().label("Olvidé el PIN").css_classes(["flat"]).halign(gtk::Align::Center).build();
    let app = app.clone();
    olvide.connect_clicked(move |_| {
        let dialogo = adw::AlertDialog::new(
            Some("¿Borrar los datos de esta laptop?"),
            Some("Creás otro PIN y entrás de nuevo con tu cuenta. En la nube no se borra nada."),
        );
        dialogo.add_responses(&[("no", "Cancelar"), ("si", "Borrar")]);
        dialogo.set_response_appearance("si", adw::ResponseAppearance::Destructive);
        let de_app = app.clone();
        dialogo.connect_response(Some("si"), move |_, _| de_app.empezar_de_nuevo(""));
        dialogo.present(Some(&app.ventana));
    });
    terminar(&f, Some(olvide.upcast()), &foco)
}

/// `volver` cuando ya hay datos para mirar sin entrar.
pub fn entrar(app: &Rc<App>, volver: bool) -> gtk::Widget {
    let ayuda = if volver {
        "Tu sesión en la nube venció. Entrá de nuevo para volver a sincronizar."
    } else {
        "Con la misma cuenta que usás en la web. Se baja una copia de tus datos a esta laptop."
    };
    let f = Rc::new(formulario("Entrá con tu cuenta", ayuda, "Entrar"));
    let correo = gtk::Entry::builder().input_purpose(gtk::InputPurpose::Email).activates_default(true).build();
    let clave = gtk::PasswordEntry::builder().show_peek_icon(true).activates_default(true).build();
    f.campo("Correo", &correo);
    f.campo("Contraseña", &clave);
    f.cerrar();

    let (de_app, forma, foco) = (app.clone(), f.clone(), correo.clone());
    f.boton.connect_clicked(move |boton| {
        boton.set_sensitive(false);
        forma.fallar("");
        let (app, forma) = (de_app.clone(), forma.clone());
        let (correo, clave) = (correo.text().trim().to_string(), clave.text().to_string());
        gtk::glib::spawn_future_local(async move {
            if let Err(mensaje) = app.entrar(correo, clave).await {
                forma.fallar(&mensaje);
                forma.boton.set_sensitive(true);
            }
        });
    });

    let pie = volver.then(|| {
        let boton =
            gtk::Button::builder().label("Seguir sin sincronizar").css_classes(["flat"]).halign(gtk::Align::Center).build();
        let app = app.clone();
        boton.connect_clicked(move |_| app.mostrar_principal());
        boton.upcast()
    });
    terminar(&f, pie, &foco)
}

fn terminar(f: &Rc<Formulario>, pie: Option<gtk::Widget>, foco: &impl IsA<gtk::Widget>) -> gtk::Widget {
    let pantalla = portada(&f.caja, pie.as_ref());
    // Recién cuando está en la ventana se puede enfocar y elegir el botón de Enter.
    let (boton, foco) = (f.boton.clone(), foco.clone().upcast::<gtk::Widget>());
    pantalla.connect_map(move |pantalla| {
        if let Some(ventana) = pantalla.root().and_downcast::<gtk::Window>() {
            ventana.set_default_widget(Some(&boton));
        }
        foco.grab_focus();
    });
    pantalla
}
