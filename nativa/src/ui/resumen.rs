//! Resumen: cuánto hay, cómo viene el mes y la semana, y qué se viene.

use super::piezas::*;
use super::{App, Destino};
use crate::plata::{COLOR_NEUTRO, Datos, Mes, Moneda, Tipo, dia, llano};
use chrono::{Local, Utc};
use gtk::prelude::*;
use std::rc::Rc;

/// Colores de la barra de cuentas: los acentos que no significan nada.
const TONOS: [&str; 5] = ["#b3d6e8", "#d0c2e7", "#efd36c", "#a9dcc6", "#ffcfa3"];

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let columnas = fila(24);
    columnas.set_homogeneous(true);
    let (izquierda, derecha) = (columna(20), columna(20));
    izquierda.append(&tenes(app, datos));
    izquierda.append(&mes(app, datos));
    izquierda.append(&semana(app, datos));
    derecha.append(&se_viene(app, datos));
    derecha.append(&ultimos(app, datos));
    columnas.append(&izquierda);
    columnas.append(&derecha);
    pagina(&columnas).upcast()
}

fn tenes(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let caja = tarjeta(&["principal"]);
    let (pesos, dolares) = datos.patrimonio();
    let (en_pesos, en_dolares) = (app.plata(pesos, Moneda::Pesos), app.plata(dolares, Moneda::Dolares));

    let arriba = fila(6);
    let titulo = texto("Tenés", &["fuerte"]);
    titulo.set_hexpand(true);
    arriba.append(&titulo);
    let cifra = texto("", &["cifra"]);
    let ars = gtk::ToggleButton::builder().label("ARS").css_classes(["elegible"]).build();
    let usd = gtk::ToggleButton::builder().label("USD").css_classes(["elegible"]).group(&ars).build();
    let (de_app, numero) = (app.clone(), cifra.clone());
    usd.connect_toggled(move |usd| {
        de_app.en_dolares.set(usd.is_active());
        numero.set_label(if usd.is_active() { &en_dolares } else { &en_pesos });
    });
    if app.en_dolares.get() { usd.set_active(true) } else { ars.set_active(true) }
    usd.emit_by_name::<()>("toggled", &[]);
    arriba.append(&ars);
    arriba.append(&usd);
    caja.append(&arriba);
    caja.append(&cifra);

    // Cada parte en pesos; lo que está en rojo no ocupa barra.
    let mut partes: Vec<(String, i64)> =
        datos.cuentas.iter().map(|c| (c.name.clone(), datos.a_pesos(datos.saldo(c), c.currency))).collect();
    partes.push(("Acciones".into(), datos.a_pesos(datos.acciones(), Moneda::Dolares)));
    partes.retain(|(_, monto)| *monto > 0);
    partes.sort_by_key(|(_, monto)| -monto);
    let total: i64 = partes.iter().map(|(_, monto)| monto).sum();
    if total > 0 {
        if partes.len() > TONOS.len() {
            let resto = partes.drain(TONOS.len() - 1..).map(|(_, monto)| monto).sum();
            partes.push(("Otras".into(), resto));
        }
        let parte = |monto: i64| monto as f64 / total as f64;
        caja.append(&barra(partes.iter().zip(TONOS).map(|((_, m), t)| (parte(*m), Some(color(t)))).collect(), 22));
        // En la barra casi no se ven, y "0%" no dice nada.
        partes.retain(|(_, monto)| parte(*monto) >= 0.005);
        let leyenda = gtk::FlowBox::builder()
            .selection_mode(gtk::SelectionMode::None)
            .max_children_per_line(3)
            .column_spacing(10)
            .build();
        for ((nombre, monto), tono) in partes.iter().zip(TONOS) {
            let item = fila(6);
            item.append(&punto(tono));
            item.append(&texto(&format!("{nombre} {:.0}%", parte(*monto) * 100.0), &["suave"]));
            leyenda.append(&item);
        }
        leyenda.set_can_target(false);
        caja.append(&leyenda);
    }

    let mut fuentes = vec![];
    if let Some(a) = &datos.ajustes {
        let cuando = a.updated_at.map(|m| format!(" ({})", hace_cuanto(m))).unwrap_or_default();
        fuentes.push(format!("Dólar a {}{cuando}", crate::plata::escribir((a.exchange_rate * 100.0) as i64, Moneda::Pesos)));
    }
    if let Some(m) = datos.precios_al {
        fuentes.push(format!("acciones {}", hace_cuanto(m)));
    }
    caja.append(&parrafo(&fuentes.join(" · "), &["suave"]));
    caja.upcast()
}

fn dato(nombre: &str, valor: &str, clases: &[&str]) -> gtk::Box {
    let caja = columna(0);
    caja.append(&texto(nombre, &["suave"]));
    let mut todas = vec!["cifra-media"];
    todas.extend(clases);
    caja.append(&texto(valor, &todas));
    caja
}

fn mes(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let mes = Mes::de(Local::now().date_naive());
    let (entro, salio) = datos.entro_y_salio(mes);
    let caja = tarjeta(&[]);
    caja.append(&texto(&mes.titulo(), &["subtitulo"]));
    let datos = fila(12);
    datos.set_homogeneous(true);
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    datos.append(&dato("Entró", &ver(entro), &["verde"]));
    datos.append(&dato("Gastaste", &ver(salio), &[]));
    datos.append(&dato("Te quedó", &ver(entro - salio), &[]));
    caja.append(&datos);
    let app = app.clone();
    boton_fila(&caja, "Ver en qué se fue", move || app.ir(Destino::Gastos(mes))).upcast()
}

fn semana(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let semana = datos.semana(Local::now().date_naive());
    let caja = tarjeta(&[]);
    caja.append(&texto("Esta semana", &["subtitulo"]));
    let ver = |monto| app.plata(monto, Moneda::Pesos);
    let promedio = semana.promedio.filter(|p| *p > 0);
    if let Some(promedio) = promedio {
        let parte = semana.gastado as f64 / promedio as f64;
        // Pasarse del promedio es lo único urgente de esta pantalla.
        let tono = (parte > 1.0).then(|| color("#ff9479"));
        caja.append(&barra(vec![(parte.clamp(0.0, 1.0), tono)], 14));
    }
    let detalle = match promedio {
        Some(p) => format!("Gastaste {}. Tu promedio es {}.", ver(semana.gastado), ver(p)),
        None => format!("Gastaste {}.", ver(semana.gastado)),
    };
    caja.append(&parrafo(&detalle, &["suave"]));
    caja.upcast()
}

fn se_viene(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let hoy = Local::now().date_naive();
    let caja = columna(8);
    caja.append(&texto("Se viene", &["subtitulo"]));
    let lista = tarjeta(&[]);
    lista.set_spacing(0);
    let vencimientos = datos.se_viene(hoy, 15);
    if vencimientos.is_empty() {
        lista.append(&parrafo("Nada en los próximos 15 días.", &["suave"]));
    }
    for (i, v) in vencimientos.iter().enumerate() {
        let dias = (v.due_date - hoy).num_days();
        let cuando = match dias {
            ..0 => format!("venció el {}", dia_corto(v.due_date)),
            0 => "vence hoy".into(),
            1 => "vence mañana".into(),
            _ => format!("en {dias} días"),
        };
        let derecha = fila(8);
        if dias <= 1 {
            derecha.append(&texto(if dias < 0 { "vencido" } else { "ya" }, &["pastilla", "urgente"]));
        }
        derecha.append(&texto(&app.plata(v.amount, v.currency), &["numero"]));
        lista.append(&renglon(&v.title, &cuando, &derecha, i == 0));
    }
    caja.append(&lista);
    caja.upcast()
}

fn ultimos(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let caja = columna(8);
    let arriba = fila(8);
    let titulo = texto("Últimos", &["subtitulo"]);
    titulo.set_hexpand(true);
    arriba.append(&titulo);
    let todos = gtk::Button::builder().label("Ver todos").css_classes(["flat"]).build();
    let de_app = app.clone();
    todos.connect_clicked(move |_| de_app.ir(Destino::Movimientos(Default::default())));
    arriba.append(&todos);
    caja.append(&arriba);

    let lista = tarjeta(&[]);
    lista.set_spacing(0);
    if datos.movimientos.is_empty() {
        lista.append(&parrafo("Todavía no hay movimientos.", &["suave"]));
    }
    let colores = datos.colores();
    for (i, m) in datos.movimientos.iter().filter(|m| m.occurred_at <= Utc::now()).take(8).enumerate() {
        let (signo, clase) = match m.tipo {
            Tipo::Income => ("+", "verde"),
            Tipo::Expense => ("-", "numero"),
            Tipo::Transfer => ("", "numero"),
        };
        let derecha = fila(10);
        derecha.append(&texto(&format!("{signo}{}", app.plata(m.amount, m.currency)), &["numero", clase]));
        derecha.append(&punto(colores.get(&llano(&m.category)).copied().unwrap_or(COLOR_NEUTRO)));
        let nota = m.note.as_deref().filter(|n| !n.trim().is_empty()).unwrap_or(&m.category);
        let detalle = format!(
            "{} · {} · {}",
            dia_corto(dia(m.occurred_at)),
            m.category.trim(),
            datos.nombre_cuenta(m.account_id.as_deref())
        );
        lista.append(&renglon(nota, &detalle, &derecha, i == 0));
    }
    caja.append(&lista);
    caja.upcast()
}
