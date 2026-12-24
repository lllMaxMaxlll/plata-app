//! Planes: pedirle a Claude qué hacer con las acciones y seguir cómo salió.

use super::acciones::con_signo;
use super::piezas::*;
use super::{App, EnCurso};
use crate::plata::{Datos, Moneda, comision};
use crate::planes::{Accion, Plan, Propuesta};
use adw::prelude::*;
use std::rc::Rc;
use std::sync::atomic::Ordering;

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let cuerpo = columna(20);
    match &*app.plan_en_curso.borrow() {
        Some(en_curso) => cuerpo.append(&trabajando(en_curso)),
        None => cuerpo.append(&pedir(app)),
    }
    let planes = app.planes.borrow();
    if let Some(ultimo) = planes.first() {
        cuerpo.append(&detalle(app, ultimo, datos));
    }
    if planes.len() > 1 {
        cuerpo.append(&encabezado("Anteriores", None));
        for plan in planes.iter().skip(1) {
            let titulo = format!("{} · {}", hace_cuanto(plan.creado), como_salio(plan, datos).unwrap_or_default());
            let caja = tarjeta(&[]);
            let etiqueta = texto(titulo.trim_end_matches(" · "), &["fuerte"]);
            caja.append(&gtk::Expander::builder().label_widget(&etiqueta).child(&detalle(app, plan, datos)).build());
            cuerpo.append(&caja);
        }
    }
    pagina(&cuerpo).upcast()
}

fn pedir(app: &Rc<App>) -> gtk::Widget {
    let caja = tarjeta(&["principal"]);
    caja.append(&texto("Armar un plan", &["subtitulo"]));
    caja.append(&parrafo(
        "Claude mira precios, tendencia, noticias y balances con Vibe-Trading, y te propone qué hacer con cada acción. \
         Vos decidís y operás en ARQ: la app no pone órdenes.",
        &[],
    ));
    caja.append(&parrafo(
        "Tarda unos minutos y usa tu plan de Claude. Le manda tus tenencias y los dólares que tenés para invertir, \
         nada más. Un plan puede equivocarse.",
        &["chico", "suave"],
    ));
    if let Some(error) = &*app.plan_error.borrow() {
        caja.append(&parrafo(error, &["error"]));
    }
    let boton =
        gtk::Button::builder().label("Armar un plan").css_classes(["accion"]).halign(gtk::Align::Start).build();
    let app = app.clone();
    boton.connect_clicked(move |_| app.pedir_plan());
    caja.append(&boton);
    caja.upcast()
}

fn trabajando(en_curso: &EnCurso) -> gtk::Widget {
    let caja = tarjeta(&["principal"]);
    caja.append(&texto("Armando el plan", &["subtitulo"]));
    let linea = fila(10);
    let latido = gtk::Box::builder().css_classes(["latido"]).valign(gtk::Align::Center).build();
    latido.set_size_request(12, 12);
    linea.append(&latido);
    let paso = texto("", &[]);
    paso.set_hexpand(true);
    en_curso.paso.bind_property("label", &paso, "label").sync_create().build();
    linea.append(&paso);
    let cancelar = gtk::Button::builder().label("Cancelar").css_classes(["contorno"]).build();
    let corte = en_curso.cancelar.clone();
    cancelar.connect_clicked(move |boton| {
        corte.store(true, Ordering::Relaxed);
        boton.set_sensitive(false);
    });
    linea.append(&cancelar);
    caja.append(&linea);
    caja.append(&parrafo("Podés seguir usando la app: te aviso cuando esté.", &["chico", "suave"]));
    caja.upcast()
}

fn detalle(app: &Rc<App>, plan: &Plan, datos: &Datos) -> gtk::Widget {
    let caja = columna(12);
    caja.append(&encabezado(&format!("Plan de {}", hace_cuanto(plan.creado)), None));
    caja.append(&parrafo(&plan.resumen, &[]));
    if let Some(resultado) = como_salio(plan, datos) {
        caja.append(&parrafo(&resultado, &["chico", "suave"]));
    }
    // Primero lo que pide hacer algo.
    let mut orden: Vec<&Propuesta> = plan.planes.iter().collect();
    orden.sort_by_key(|p| !p.opera());
    for p in orden {
        caja.append(&propuesta(app, plan, p, datos));
    }
    caja.upcast()
}

fn propuesta(app: &Rc<App>, plan: &Plan, p: &Propuesta, datos: &Datos) -> gtk::Widget {
    let caja = tarjeta(if p.opera() { &["principal"] } else { &[] });
    let arriba = fila(8);
    arriba.append(&texto(&p.simbolo, &["subtitulo"]));
    let accion = match p.accion {
        Accion::Comprar => "Comprar",
        Accion::Vender => "Vender",
        Accion::Mantener => "Mantener",
        Accion::Esperar => "Esperar",
    };
    arriba.append(&texto(accion, if p.opera() { &["pastilla", "elegida"] } else { &["pastilla"] }));
    let confianza = texto(&format!("confianza {}", p.confianza), &["chico", "suave"]);
    confianza.set_hexpand(true);
    arriba.append(&confianza);
    caja.append(&arriba);

    let en_dolares = |valor: f64| app.plata((valor * 100.0).round() as i64, Moneda::Dolares);
    let precio = |valor: f64| crate::plata::escribir((valor * 100.0).round() as i64, Moneda::Dolares);
    let numeros = fila(24);
    let numero = |nombre: &str, valor: String| {
        let parte = columna(0);
        parte.append(&texto(nombre, &["chico", "suave"]));
        parte.append(&texto(&valor, &["numero"]));
        numeros.append(&parte);
    };
    if p.opera() {
        numero(if p.accion == Accion::Comprar { "Comprar por" } else { "Vender por" }, en_dolares(p.monto_usd));
    }
    numero("Precio entonces", precio(p.precio));
    if let Some(ahora) = datos.precios.get(&p.simbolo) {
        numero("Ahora", precio(*ahora));
    }
    if let Some(maximo) = p.entrada_max {
        numero("Comprar hasta", precio(maximo));
    }
    numero("Stop", precio(p.stop));
    numero("Objetivo", precio(p.objetivo));
    caja.append(&numeros);

    if p.accion == Accion::Comprar && p.opera() {
        let (gana, pierde) = p.resultados();
        caja.append(&parrafo(
            &format!(
                "Con las dos comisiones: {} si llega al objetivo, {} si toca el stop.",
                app.plata(gana, Moneda::Dolares),
                app.plata(pierde, Moneda::Dolares)
            ),
            &["fuerte"],
        ));
    } else if p.opera() {
        caja.append(&texto(&format!("Comisión: {}", app.plata(comision(p.monto()), Moneda::Dolares)), &["chico", "suave"]));
    }
    caja.append(&parrafo(&p.tesis, &[]));
    for (titulo, contenido) in [("Lo descarto si", &p.invalida), ("Riesgos", &p.riesgos)] {
        let linea = parrafo("", &["chico"]);
        linea.set_markup(&format!("<b>{titulo}:</b> {}", gtk::glib::markup_escape_text(contenido)));
        caja.append(&linea);
    }

    if let Some(problema) = plan.problema(p) {
        caja.append(&parrafo(&format!("No lo uses así. {problema}"), &["error"]));
        return caja.upcast();
    }
    let boton = gtk::Button::builder()
        .label("Avisarme en estos niveles")
        .tooltip_text("Los suma al radar de la web: avisa por push o Telegram aunque la laptop esté apagada")
        .css_classes(["contorno"])
        .halign(gtk::Align::Start)
        .build();
    let (app, p) = (app.clone(), p.clone());
    boton.connect_clicked(move |boton| {
        let dialogo = adw::AlertDialog::new(
            Some(&format!("¿Vigilar {}?", p.simbolo)),
            Some(&format!(
                "El radar te avisa si baja a {} o sube a {}. Reemplaza los niveles que ya tenga esa acción.",
                precio_corto(p.stop),
                precio_corto(p.objetivo)
            )),
        );
        dialogo.add_responses(&[("no", "Cancelar"), ("si", "Avisarme")]);
        dialogo.set_response_appearance("si", adw::ResponseAppearance::Suggested);
        dialogo.set_default_response(Some("si"));
        dialogo.set_close_response("no");
        let (de_app, p, boton) = (app.clone(), p.clone(), boton.clone());
        dialogo.connect_response(Some("si"), move |_, _| de_app.vigilar(&p, &boton));
        dialogo.present(Some(&app.ventana));
    });
    caja.append(&boton);
    caja.upcast()
}

fn precio_corto(valor: f64) -> String {
    crate::plata::escribir((valor * 100.0).round() as i64, Moneda::Dolares)
}

/// Cómo se movió desde entonces lo que proponía comprar o vender, contra el S&P 500.
fn como_salio(plan: &Plan, datos: &Datos) -> Option<String> {
    let cambio = |antes: f64, ahora: f64| con_signo((ahora / antes - 1.0) * 100.0);
    let mut partes: Vec<String> = plan
        .planes
        .iter()
        .filter(|p| p.opera())
        .filter_map(|p| Some(format!("{} {}", p.simbolo, cambio(p.precio, *datos.precios.get(&p.simbolo)?))))
        .collect();
    if let (Some(antes), Some(ahora)) = (plan.spy, datos.precios.get("SPY")) {
        partes.push(format!("S&P 500 {}", cambio(antes, *ahora)));
    }
    (!partes.is_empty()).then(|| format!("Desde entonces: {}", partes.join("   ")))
}
