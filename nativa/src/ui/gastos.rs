//! En qué se va: un mes por categoría, contra el anterior y contra el promedio.

use super::piezas::*;
use super::{App, Destino, Eleccion, iconos};
use crate::plata::{COLOR_NEUTRO, Centavos, Datos, Mes, Moneda, llano};
use chrono::Local;
use gtk::prelude::*;
use std::collections::HashMap;
use std::rc::Rc;

/// Las categorías con color propio en el gráfico; el resto va en "Otras".
const PRIMERAS: usize = 5;

pub fn armar(app: &Rc<App>, datos: &Datos, mes: Mes) -> gtk::Widget {
    let actual = Mes::de(Local::now().date_naive());
    let primero = datos.primer_mes().unwrap_or(actual);
    let cuerpo = columna(20);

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
    cuerpo.append(&selector);

    let cuantos = app.meses.get();
    let meses: Vec<Mes> = (0..cuantos).rev().map(|n| actual.mover(-n)).filter(|m| *m >= primero).collect();
    let totales: Vec<Centavos> = meses.iter().map(|m| datos.entro_y_salio(*m).1).collect();
    // El primer mes empezó a mitad de camino y bajaría el promedio.
    let enteros: Vec<Centavos> =
        meses.iter().zip(&totales).filter(|(m, _)| **m != primero || meses.len() == 1).map(|(_, t)| *t).collect();
    let promedio = enteros.iter().sum::<Centavos>() / enteros.len().max(1) as Centavos;

    cuerpo.append(&resumen(app, datos, mes, actual, promedio, enteros.len()));
    cuerpo.append(&historia(app, datos, mes, &meses, promedio));
    cuerpo.append(&categorias(app, datos, mes));
    pagina(&cuerpo).upcast()
}

fn resumen(app: &Rc<App>, datos: &Datos, mes: Mes, actual: Mes, promedio: Centavos, meses: usize) -> gtk::Widget {
    let rubros = datos.rubros(mes);
    let total: Centavos = rubros.iter().map(|r| r.monto).sum();
    let fijos: Centavos = rubros.iter().filter(|r| r.fijo).map(|r| r.monto).sum();
    let (_, antes) = datos.entro_y_salio(mes.mover(-1));
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    let anterior = mes.mover(-1).nombre();
    let comparado = match (mes == actual, antes) {
        (_, 0) => format!("En {anterior} no hay gastos anotados."),
        // Un mes a medias siempre da "menos": se dice cuánto fue el otro y nada más.
        (true, _) => format!("El mes no terminó. En {anterior} fueron {}.", ver(antes)),
        (false, _) => {
            let cambio = (total as f64 / antes as f64 - 1.0) * 100.0;
            format!("{:.0}% {} que en {anterior} ({}).", cambio.abs(), if cambio > 0.0 { "más" } else { "menos" }, ver(antes))
        }
    };

    let caja = fila(16);
    let gastaste = cifra(&format!("Gastaste en {}", mes.titulo().to_lowercase()), &ver(total), &comparado, &["principal"], true);
    gastaste.set_hexpand(true);
    gastaste.append(&texto(&format!("Fijos {}   ·   El resto {}", ver(fijos), ver(total - fijos)), &["chico"]));
    caja.append(&gastaste);
    let diferencia = if promedio == 0 || total == 0 {
        String::new()
    } else {
        let cambio = (total as f64 / promedio as f64 - 1.0) * 100.0;
        let nombre = mes.titulo();
        let nombre = nombre.split(' ').next().unwrap_or("");
        format!("{nombre} está {:.0}% {}", cambio.abs(), if cambio >= 0.0 { "arriba" } else { "abajo" })
    };
    let titulo = if meses == 1 { "Promedio de 1 mes".into() } else { format!("Promedio de {meses} meses") };
    let lado = cifra(&titulo, &ver(promedio), &diferencia, &[], false);
    lado.set_width_request(280);
    caja.append(&lado);
    caja.upcast()
}

fn historia(app: &Rc<App>, datos: &Datos, mes: Mes, meses: &[Mes], promedio: Centavos) -> gtk::Widget {
    let caja = tarjeta(&[]);
    let arriba = fila(8);
    let titulos = columna(0);
    titulos.set_hexpand(true);
    titulos.append(&texto("Mes a mes", &["subtitulo"]));
    titulos.append(&texto("Tocá una barra para ver ese mes. La línea es tu promedio.", &["chico", "suave"]));
    arriba.append(&titulos);
    let de_app = app.clone();
    let elegidos = app.meses.get().to_string();
    arriba.append(&opciones(&[("3", "3M"), ("6", "6M"), ("12", "12M")], &elegidos, move |n| {
        de_app.meses.set(n.parse().unwrap_or(6));
        de_app.ir(Destino::Gastos(mes));
    }));
    caja.append(&arriba);

    let gastos: Vec<HashMap<&str, Centavos>> = meses.iter().map(|m| datos.por_categoria(*m)).collect();
    let mut sumas: HashMap<&str, Centavos> = HashMap::new();
    for (nombre, monto) in gastos.iter().flatten() {
        *sumas.entry(nombre).or_default() += monto;
    }
    let mut orden: Vec<(&str, Centavos)> = sumas.into_iter().collect();
    orden.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    // Con una sola de más, "Otras" ocuparía el mismo lugar y diría menos.
    let quedan = if orden.len() <= PRIMERAS + 1 { orden.len() } else { PRIMERAS };
    let primeras: Vec<&str> = orden.iter().take(quedan).map(|(n, _)| *n).collect();

    let colores = datos.colores();
    let tono = |nombre: &str| colores.get(&llano(nombre)).copied().unwrap_or(COLOR_NEUTRO);
    let barras = meses
        .iter()
        .zip(&gastos)
        .map(|(mes, gasto)| {
            let mut partes: Vec<_> =
                primeras.iter().map(|n| (gasto.get(n).copied().unwrap_or(0), color(tono(n)))).collect();
            let otras = gasto.iter().filter(|(n, _)| !primeras.contains(n)).map(|(_, m)| m).sum();
            partes.push((otras, color(COLOR_NEUTRO)));
            Barra { mes: *mes, partes }
        })
        .collect();
    let (de_app, ocultos) = (app.clone(), app.ocultos.get());
    caja.append(&barras_por_mes(
        barras,
        promedio,
        mes,
        move |m| if ocultos { String::new() } else { compacto(m) },
        move |m| de_app.ir(Destino::Gastos(m)),
    ));
    let otras = (orden.len() > quedan).then(|| ("Otras".to_string(), COLOR_NEUTRO.to_string()));
    caja.append(&leyenda(primeras.iter().map(|n| (n.to_string(), tono(n).to_string())).chain(otras)));
    caja.upcast()
}

fn categorias(app: &Rc<App>, datos: &Datos, mes: Mes) -> gtk::Widget {
    let rubros = datos.rubros(mes);
    let total = rubros.iter().map(|r| r.monto).sum::<Centavos>().max(1) as f64;
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    let anterior = mes.mover(-1).nombre();
    let caja = tarjeta(&["lista"]);
    let arriba = columna(0);
    arriba.set_margin_top(12);
    arriba.append(&texto("Por categoría", &["subtitulo"]));
    arriba.append(&texto("Tocá una categoría para ver sus movimientos.", &["chico", "suave"]));
    caja.append(&arriba);
    if rubros.is_empty() {
        caja.append(&parrafo("No hay gastos anotados en este mes.", &["suave", "vacio"]));
    }
    let colores = datos.colores();
    let tono = |nombre: &str| color(colores.get(&llano(nombre)).copied().unwrap_or(COLOR_NEUTRO));
    let marco = columna(0);
    marco.set_margin_top(12);
    marco.append(&barra(rubros.iter().map(|r| (r.monto as f64 / total, Some(tono(&r.nombre)))).collect(), 20));
    marco.set_visible(!rubros.is_empty());
    caja.append(&marco);

    let mayor = rubros.first().map_or(1, |r| r.monto.max(1)) as f64;
    for (i, r) in rubros.iter().enumerate() {
        let renglon = fila(12);
        renglon.add_css_class("renglon");
        if i == 0 {
            renglon.add_css_class("primero");
        }
        renglon.append(&iconos::de_gasto(&r.nombre, &colores));
        let medio = columna(6);
        medio.set_hexpand(true);
        let linea = fila(8);
        linea.append(&texto(&r.nombre, &["fuerte"]));
        linea.append(&texto(&format!("{:.0}%", r.monto as f64 / total * 100.0), &["chico", "suave"]));
        if r.fijo {
            linea.append(&texto("fijo", &["pastilla"]));
        }
        let antes = if r.anterior == 0 { "nuevo este mes".into() } else { format!("{anterior}: {}", ver(r.anterior)) };
        let antes = texto(&antes, &["chico", "suave"]);
        antes.set_hexpand(true);
        antes.set_xalign(1.0);
        linea.append(&antes);
        let monto = texto(&ver(r.monto), &["numero"]);
        monto.set_width_chars(12);
        monto.set_xalign(1.0);
        linea.append(&monto);
        medio.append(&linea);
        medio.append(&barra(vec![(r.monto as f64 / mayor, None)], 5));
        renglon.append(&medio);
        let (app, categoria) = (app.clone(), r.nombre.clone());
        caja.append(&boton_fila(&renglon, "Ver los movimientos", move || {
            app.ir(Destino::Movimientos(Eleccion { mes: Some(mes), categoria: Some(categoria.clone()), cuenta: None }))
        }));
    }
    caja.upcast()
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
