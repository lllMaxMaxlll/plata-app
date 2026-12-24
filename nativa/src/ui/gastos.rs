//! En qué se va: un mes por categoría, contra el anterior y contra el año.

use super::piezas::*;
use super::{App, Destino, Eleccion};
use crate::plata::{COLOR_NEUTRO, Centavos, Datos, Mes, Moneda, llano};
use chrono::Local;
use gtk::prelude::*;
use std::rc::Rc;

pub fn armar(app: &Rc<App>, datos: &Datos, mes: Mes) -> gtk::Widget {
    let actual = Mes::de(Local::now().date_naive());
    let primero = datos.primer_mes().unwrap_or(actual);
    let rubros = datos.rubros(mes);
    let total: Centavos = rubros.iter().map(|r| r.monto).sum();
    let fijos: Centavos = rubros.iter().filter(|r| r.fijo).map(|r| r.monto).sum();
    let (_, antes) = datos.entro_y_salio(mes.mover(-1));
    let ver = |monto| app.plata(monto, Moneda::Pesos);

    let cuerpo = columna(20);
    let arriba = fila(20);
    arriba.set_homogeneous(true);

    let resumen = tarjeta(&["principal"]);
    let selector = fila(8);
    for (icono, ayuda, destino, puede) in [
        ("go-previous-symbolic", "Mes anterior", mes.mover(-1), mes > primero),
        ("go-next-symbolic", "Mes siguiente", mes.mover(1), mes < actual),
    ] {
        let boton = gtk::Button::builder().icon_name(icono).tooltip_text(ayuda).css_classes(["contorno"]).build();
        boton.set_sensitive(puede);
        let app = app.clone();
        boton.connect_clicked(move |_| app.ir(Destino::Gastos(destino)));
        selector.append(&boton);
    }
    selector.append(&texto(&mes.titulo(), &["subtitulo"]));
    resumen.append(&selector);
    resumen.append(&texto(&ver(total), &["cifra"]));
    let nombre_antes = mes.mover(-1).nombre();
    let comparado = match (mes == actual, antes) {
        (_, 0) => format!("En {nombre_antes} no hay gastos anotados."),
        // Un mes a medias siempre da "menos": se dice cuánto fue el otro y nada más.
        (true, _) => format!("El mes no terminó. En {nombre_antes} fueron {}.", ver(antes)),
        (false, _) => {
            let cambio = (total as f64 / antes as f64 - 1.0) * 100.0;
            format!("{:.0}% {} que en {nombre_antes} ({}).", cambio.abs(), if cambio > 0.0 { "más" } else { "menos" }, ver(antes))
        }
    };
    resumen.append(&parrafo(&comparado, &["suave"]));
    let partes = fila(20);
    for (nombre, monto) in [("Fijos", fijos), ("El resto", total - fijos)] {
        let caja = columna(0);
        caja.append(&texto(nombre, &["suave"]));
        caja.append(&texto(&ver(monto), &["cifra-media"]));
        partes.append(&caja);
    }
    resumen.append(&partes);
    arriba.append(&resumen);

    let historia = tarjeta(&[]);
    historia.append(&texto("Mes a mes", &["subtitulo"]));
    let meses: Vec<_> =
        (0..12).rev().map(|n| actual.mover(-n)).filter(|m| *m >= primero).map(|m| (m, datos.entro_y_salio(m).1)).collect();
    let (de_app, ocultos) = (app.clone(), app.ocultos.get());
    historia.append(&barras_por_mes(meses, mes, move |m| if ocultos { String::new() } else { compacto(m) }, move |m| {
        de_app.ir(Destino::Gastos(m))
    }));
    arriba.append(&historia);
    cuerpo.append(&arriba);

    cuerpo.append(&texto("Por categoría", &["subtitulo"]));
    let lista = tarjeta(&[]);
    lista.set_spacing(0);
    if rubros.is_empty() {
        lista.append(&parrafo("No hay gastos anotados en este mes.", &["suave"]));
    }
    let colores = datos.colores();
    let mayor = rubros.first().map_or(1, |r| r.monto.max(1)) as f64;
    for (i, r) in rubros.iter().enumerate() {
        let tono = color(colores.get(&llano(&r.nombre)).copied().unwrap_or(COLOR_NEUTRO));
        let caja = columna(6);
        caja.add_css_class("renglon");
        if i == 0 {
            caja.add_css_class("primero");
        }
        let linea = fila(8);
        let nombre = texto(&r.nombre, &["fuerte"]);
        linea.append(&nombre);
        if r.fijo {
            linea.append(&texto("fijo", &["pastilla", "fijo"]));
        }
        let diferencia = if r.anterior == 0 {
            "nuevo este mes".to_string()
        } else {
            format!("{nombre_antes}: {}", ver(r.anterior))
        };
        let detalle = texto(&diferencia, &["suave"]);
        detalle.set_hexpand(true);
        detalle.set_xalign(1.0);
        linea.append(&detalle);
        let monto = texto(&ver(r.monto), &["numero"]);
        monto.set_width_chars(13);
        monto.set_xalign(1.0);
        linea.append(&monto);
        caja.append(&linea);
        caja.append(&barra(vec![(r.monto as f64 / mayor, Some(tono))], 8));
        let (app, categoria) = (app.clone(), r.nombre.clone());
        lista.append(&boton_fila(&caja, "Ver los movimientos", move || {
            app.ir(Destino::Movimientos(Eleccion { mes: Some(mes), categoria: Some(categoria.clone()), cuenta: None }))
        }));
    }
    cuerpo.append(&lista);
    pagina(&cuerpo).upcast()
}

/// $3,9 M o $850 k: entra arriba de una barra.
fn compacto(monto: Centavos) -> String {
    let pesos = monto as f64 / 100.0;
    if pesos >= 1e6 {
        format!("${:.1} M", pesos / 1e6).replace('.', ",")
    } else {
        format!("${:.0} k", pesos / 1e3)
    }
}
