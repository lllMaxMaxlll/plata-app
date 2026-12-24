//! Acciones: lo que tenés, cómo viene y lo que ya te dejaron las ventas.

use super::piezas::*;
use super::{App, PLANES};
use crate::plata::{COLOR_NEUTRO, Centavos, Datos, Moneda, Tenencia};
use gtk::prelude::*;
use std::rc::Rc;

/// Los acentos que no significan nada, en el orden de la web.
const TONOS: [&str; 4] = ["#b3d6e8", "#d0c2e7", "#efd36c", "#a9dcc6"];

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let cartera = datos.cartera();
    let cuerpo = columna(20);
    if cartera.tenencias.is_empty() && cartera.ventas.is_empty() {
        let vacio = tarjeta(&[]);
        vacio.append(&parrafo("Todavía no hay operaciones. Se cargan desde la web.", &["suave"]));
        cuerpo.append(&vacio);
        return pagina(&cuerpo).upcast();
    }
    let ver = |monto| app.plata(monto, Moneda::Dolares);
    let vale: Centavos = cartera.tenencias.iter().map(|t| t.vale).sum();
    let costo: Centavos = cartera.tenencias.iter().map(|t| t.costo).sum();

    let principal = tarjeta(&["principal"]);
    principal.append(&texto("Tu cartera vale", &["fuerte"]));
    let linea = fila(12);
    let cifra = texto(&ver(vale), &["cifra"]);
    cifra.set_hexpand(true);
    linea.append(&cifra);
    linea.append(&resultado(app, vale - costo, costo));
    principal.append(&linea);
    let parte = |monto: Centavos| monto as f64 / vale.max(1) as f64;
    let mut partes: Vec<(String, f64, &str)> =
        cartera.tenencias.iter().zip(TONOS).map(|(t, tono)| (t.simbolo.clone(), parte(t.vale), tono)).collect();
    let otras: Centavos = cartera.tenencias.iter().skip(TONOS.len()).map(|t| t.vale).sum();
    if otras > 0 {
        partes.push(("Otras".into(), parte(otras), COLOR_NEUTRO));
    }
    principal.append(&barra(partes.iter().map(|(_, p, tono)| (*p, Some(color(tono)))).collect(), 18));
    principal.append(&leyenda(partes.iter().map(|(s, p, tono)| (format!("{s} {:.0}%", p * 100.0), tono.to_string()))));
    let precios = datos.precios_al.map_or("al precio de compra".into(), |m| format!("precios {}", hace_cuanto(m)));
    principal.append(&texto(&format!("Para invertir: {}   ·   {precios}", ver(datos.para_invertir())), &["chico", "suave"]));
    cuerpo.append(&principal);

    let dejaron = tarjeta(&[]);
    dejaron.set_spacing(4);
    dejaron.append(&texto("Lo que ya te dejaron", &["subtitulo"]));
    dejaron.append(&texto("Ventas menos lo que habías pagado, más dividendos y menos comisiones.", &["chico", "suave"]));
    let ventas: Centavos = cartera.ventas.iter().map(|(_, r)| r).sum();
    let neto = ventas + cartera.dividendos - cartera.comisiones;
    dejaron.append(&texto(&ver(neto), &["cifra-media", if neto < 0 { "error" } else { "verde" }]));
    let mut detalle: Vec<String> =
        cartera.ventas.iter().filter(|(_, r)| *r != 0).map(|(s, r)| format!("{s} {}", ver(*r))).collect();
    detalle.push(format!("dividendos {}", ver(cartera.dividendos)));
    detalle.push(format!("comisiones {} (estimadas)", ver(-cartera.comisiones)));
    dejaron.append(&parrafo(&detalle.join("   "), &["numero", "suave"]));
    dejaron.append(&parrafo(
        "Desde el 20/7 ARQ cobra 0,2% con un mínimo de US$1, al comprar y al vender. Como no se anotan, las calculo.",
        &["chico", "suave"],
    ));
    cuerpo.append(&dejaron);

    let de_app = app.clone();
    cuerpo.append(&encabezado("Tenencias", Some(("Armar un plan", Box::new(move || de_app.seccion(PLANES))))));
    let grilla = gtk::Grid::builder().row_spacing(12).column_spacing(12).column_homogeneous(true).build();
    for (i, t) in cartera.tenencias.iter().enumerate() {
        grilla.attach(&tenencia(app, t, parte(t.vale)), i as i32 % 3, i as i32 / 3, 1, 1);
    }
    cuerpo.append(&grilla);
    pagina(&cuerpo).upcast()
}

fn resultado(app: &App, gano: Centavos, costo: Centavos) -> gtk::Label {
    let porcentaje = gano as f64 / costo.max(1) as f64 * 100.0;
    let contenido = format!("{} · {}", app.plata(gano, Moneda::Dolares), con_signo(porcentaje));
    let etiqueta = texto(&contenido, &["pastilla", "numero", if gano < 0 { "error" } else { "verde" }]);
    etiqueta.set_valign(gtk::Align::Center);
    etiqueta
}

pub fn con_signo(porcentaje: f64) -> String {
    let flecha = if porcentaje < 0.0 { "▼" } else { "▲" };
    format!("{flecha} {:.1}%", porcentaje.abs()).replace('.', ",")
}

fn tenencia(app: &App, t: &Tenencia, parte: f64) -> gtk::Box {
    let ver = |monto| app.plata(monto, Moneda::Dolares);
    let gano = t.vale - t.costo;
    let clase = if gano < 0 { "error" } else { "verde" };
    let caja = tarjeta(&[]);
    caja.set_spacing(4);
    let arriba = fila(8);
    let simbolo = texto(&t.simbolo, &["subtitulo"]);
    simbolo.set_hexpand(true);
    arriba.append(&simbolo);
    arriba.append(&texto(&con_signo(gano as f64 / t.costo.max(1) as f64 * 100.0), &["pastilla", "numero", clase]));
    caja.append(&arriba);
    caja.append(&texto(&ver(t.vale), &["cifra-media"]));
    caja.append(&texto(&ver(gano), &["numero", clase]));
    caja.append(&barra(vec![(parte, None)], 5));
    let promedio = (t.costo as f64 / t.cantidad).round() as Centavos;
    let cantidad = format!("{:.4}", t.cantidad);
    let cantidad = cantidad.trim_end_matches('0').trim_end_matches('.').replace('.', ",");
    caja.append(&texto(&format!("{cantidad} acciones a {} prom.", ver(promedio)), &["chico", "suave"]));
    caja
}
