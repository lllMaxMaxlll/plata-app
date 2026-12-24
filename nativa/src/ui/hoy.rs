//! Hoy: cuánto tenés, cómo vienen la semana y el mes, y qué se viene.

use super::piezas::*;
use super::{ACCIONES, App, Destino, GASTOS, MOVIMIENTOS, iconos};
use crate::plata::{Centavos, Datos, Mes, Moneda, escribir, llano};
use chrono::{Local, Timelike, Utc};
use gtk::prelude::*;
use std::rc::Rc;

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let todo = columna(16);
    let saludo = match Local::now().hour() {
        6..13 => "Buen día",
        13..20 => "Buenas tardes",
        _ => "Buenas noches",
    };
    todo.append(&texto(saludo, &["titulo"]));

    let columnas = fila(24);
    columnas.set_homogeneous(true);
    let (izquierda, derecha) = (columna(20), columna(20));
    izquierda.append(&tenes(app, datos));
    izquierda.append(&semana(app, datos));
    izquierda.append(&mes(app, datos));
    derecha.append(&se_viene(app, datos));
    derecha.append(&ultimos(app, datos));
    columnas.append(&izquierda);
    columnas.append(&derecha);
    todo.append(&columnas);
    pagina(&todo).upcast()
}

fn ir_a(app: &Rc<App>, seccion: usize) -> Box<dyn Fn()> {
    let app = app.clone();
    Box::new(move || app.seccion(seccion))
}

fn tenes(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let caja = tarjeta(&["principal"]);
    let (pesos, dolares) = datos.patrimonio();
    let (en_pesos, en_dolares) = (app.plata(pesos, Moneda::Pesos), app.plata(dolares, Moneda::Dolares));

    let arriba = fila(8);
    let titulo = texto("Tenés", &["fuerte"]);
    titulo.set_hexpand(true);
    arriba.append(&titulo);
    let cifra = texto(if app.en_dolares.get() { &en_dolares } else { &en_pesos }, &["cifra"]);
    let (de_app, numero) = (app.clone(), cifra.clone());
    let elegida = if app.en_dolares.get() { "usd" } else { "ars" };
    arriba.append(&opciones(&[("ars", "ARS"), ("usd", "USD")], elegida, move |moneda| {
        de_app.en_dolares.set(moneda == "usd");
        numero.set_label(if moneda == "usd" { &en_dolares } else { &en_pesos });
    }));
    caja.append(&arriba);
    caja.append(&cifra);

    let mut fuentes = vec![];
    if let Some(a) = &datos.ajustes {
        let cotizacion = |clave: &str| a.rates.as_ref()?.get(clave)?.as_f64().filter(|v| *v > 0.0);
        for (clave, nombre) in [("mep", "MEP"), ("blue", "Blue")] {
            if let Some(valor) = cotizacion(clave) {
                fuentes.push(format!("{nombre} {}", escribir((valor * 100.0) as Centavos, Moneda::Pesos)));
            }
        }
        if fuentes.is_empty() {
            fuentes.push(format!("Dólar a {}", escribir((a.exchange_rate * 100.0) as Centavos, Moneda::Pesos)));
        }
        if let Some(cuando) = a.updated_at {
            fuentes.push(format!("act. {}", hace_cuanto(cuando)));
        }
    }
    caja.append(&parrafo(&fuentes.join("   "), &["chico"]));

    let acciones = datos.acciones();
    if acciones > 0 {
        let detalle = format!("Incluye {} en acciones", app.plata(acciones, Moneda::Dolares));
        let ir = gtk::Button::builder().label(detalle).css_classes(["flat", "enlace"]).halign(gtk::Align::Start).build();
        let app = app.clone();
        ir.connect_clicked(move |_| app.seccion(ACCIONES));
        caja.append(&ir);
    }
    caja.upcast()
}

fn semana(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let semana = datos.semana(Local::now().date_naive());
    let caja = columna(8);
    caja.append(&encabezado("Esta semana", Some(("En qué se va", ir_a(app, GASTOS)))));
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    let promedio = semana.promedio.filter(|p| *p > 0);
    let parte = promedio.map_or(0.0, |p| semana.gastado as f64 / p as f64);
    // Pasarse del promedio es lo único urgente de este bloque.
    let marco = columna(0);
    marco.add_css_class("medidor");
    marco.set_overflow(gtk::Overflow::Hidden);
    marco.append(&barra(vec![(parte.clamp(0.0, 1.0), (parte > 1.0).then(|| color("#ff9479")))], 12));
    caja.append(&marco);

    let abajo = fila(8);
    let gastado = texto(&format!("gastaste {}", ver(semana.gastado)), &["chico"]);
    gastado.set_hexpand(true);
    abajo.append(&gastado);
    let comparado = match promedio {
        None => "sin semanas para comparar".into(),
        Some(_) if parte > 1.0 => format!("{:.0}% más que tu promedio", (parte - 1.0) * 100.0),
        Some(p) => format!("tu promedio {}", ver(p)),
    };
    abajo.append(&texto(&comparado, &["chico", "suave"]));
    caja.append(&abajo);
    caja.upcast()
}

fn mes(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let mes = Mes::de(Local::now().date_naive());
    let (entro, salio) = datos.entro_y_salio(mes);
    let caja = columna(8);
    let de_app = app.clone();
    let ir: Box<dyn Fn()> = Box::new(move || de_app.ir(Destino::Gastos(mes)));
    caja.append(&encabezado(&mes.titulo(), Some(("Por categoría", ir))));
    let datos = tarjeta(&[]);
    let partes = fila(12);
    partes.set_homogeneous(true);
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    for (nombre, monto, clase) in
        [("Entró", ver(entro), "verde"), ("Gastaste", ver(salio), "x"), ("Te quedó", ver(entro - salio), "x")]
    {
        let parte = columna(0);
        parte.append(&texto(nombre, &["chico", "suave"]));
        parte.append(&texto(&monto, &["cifra-media", clase]));
        partes.append(&parte);
    }
    datos.append(&partes);
    caja.append(&datos);
    caja.upcast()
}

fn se_viene(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let hoy = Local::now().date_naive();
    let caja = columna(8);
    caja.append(&encabezado("Se viene", None));
    let lista = tarjeta(&["lista"]);
    let vencimientos = datos.se_viene(hoy, 15);
    if vencimientos.is_empty() {
        lista.append(&parrafo("Nada en los próximos 15 días. Estás al día.", &["suave", "vacio"]));
    }
    for (i, v) in vencimientos.iter().enumerate() {
        let dias = (v.due_date - hoy).num_days();
        let cuando = match dias {
            ..0 => format!("venció el {}", dia_corto(v.due_date)),
            0 => "vence hoy".into(),
            1 => "vence mañana".into(),
            _ => format!("en {dias} días"),
        };
        // Por el nombre si la categoría no dice nada: "Gym" en "Servicios" es una pesa.
        let icono = match (iconos::de_categoria(&v.title), iconos::de_categoria(&v.category)) {
            ("tag", "tag") => "receipt",
            ("tag", otro) => otro,
            (propio, _) => propio,
        };
        let mosaico = iconos::mosaico(icono, if dias <= 1 { "coral" } else { "apagado" });
        let monto = texto(&app.plata(v.amount, v.currency), &["numero"]);
        lista.append(&renglon(&mosaico, &v.title, &cuando, &monto, i == 0));
    }
    caja.append(&lista);
    caja.upcast()
}

fn ultimos(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let caja = columna(8);
    caja.append(&encabezado("Últimos", Some(("Todos", ir_a(app, MOVIMIENTOS)))));
    let lista = tarjeta(&["lista"]);
    if datos.movimientos.is_empty() {
        lista.append(&parrafo("Todavía no anotaste nada.", &["suave", "vacio"]));
    }
    // Las transferencias entre cuentas propias tapan lo que importa, y están en Movimientos.
    let recientes = datos.movimientos.iter().filter(|m| m.occurred_at <= Utc::now() && llano(&m.category) != "transferencia");
    for (i, m) in recientes.take(6).enumerate() {
        lista.append(&renglon_movimiento(app, datos, m, true, i == 0));
    }
    caja.append(&lista);
    caja.upcast()
}
