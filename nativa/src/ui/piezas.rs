//! Lo que se repite entre pantallas.

use crate::plata::Mes;
use chrono::{DateTime, Datelike, Local, NaiveDate, Utc};
use gtk::prelude::*;

pub fn texto(contenido: &str, clases: &[&str]) -> gtk::Label {
    let etiqueta = gtk::Label::builder().label(contenido).xalign(0.0).css_classes(clases).build();
    etiqueta.set_ellipsize(gtk::pango::EllipsizeMode::End);
    etiqueta
}

/// Un texto que puede ocupar varios renglones.
pub fn parrafo(contenido: &str, clases: &[&str]) -> gtk::Label {
    gtk::Label::builder().label(contenido).xalign(0.0).wrap(true).css_classes(clases).build()
}

pub fn columna(espacio: i32) -> gtk::Box {
    gtk::Box::new(gtk::Orientation::Vertical, espacio)
}

pub fn fila(espacio: i32) -> gtk::Box {
    gtk::Box::new(gtk::Orientation::Horizontal, espacio)
}

pub fn tarjeta(clases: &[&str]) -> gtk::Box {
    let caja = columna(8);
    caja.add_css_class("tarjeta");
    for clase in clases {
        caja.add_css_class(clase);
    }
    caja
}

/// El contenido de una pantalla: con aire, sin estirarse de más y con desplazamiento.
pub fn pagina(contenido: &impl IsA<gtk::Widget>) -> gtk::ScrolledWindow {
    let ancho = adw::Clamp::builder()
        .maximum_size(1120)
        .tightening_threshold(1120)
        .margin_start(24)
        .margin_end(24)
        .margin_top(4)
        .margin_bottom(24)
        .child(contenido)
        .build();
    gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).vexpand(true).child(&ancho).build()
}

/// Título y detalle a la izquierda, algo a la derecha.
pub fn renglon(titulo: &str, detalle: &str, derecha: &impl IsA<gtk::Widget>, primero: bool) -> gtk::Box {
    let caja = fila(12);
    caja.add_css_class("renglon");
    if primero {
        caja.add_css_class("primero");
    }
    let textos = columna(0);
    textos.set_hexpand(true);
    textos.append(&texto(titulo, &["fuerte"]));
    if !detalle.is_empty() {
        textos.append(&texto(detalle, &["suave"]));
    }
    caja.append(&textos);
    derecha.set_valign(gtk::Align::Center);
    caja.append(derecha);
    caja
}

/// Hace de una caja algo que se toca y que también anda con el teclado.
pub fn boton_fila(contenido: &impl IsA<gtk::Widget>, ayuda: &str, tocar: impl Fn() + 'static) -> gtk::Button {
    let boton = gtk::Button::builder().child(contenido).css_classes(["flat", "fila"]).tooltip_text(ayuda).build();
    boton.connect_clicked(move |_| tocar());
    boton
}

pub fn color(hexa: &str) -> gtk::gdk::RGBA {
    gtk::gdk::RGBA::parse(hexa).unwrap_or(gtk::gdk::RGBA::BLACK)
}

pub fn punto(hexa: &str) -> gtk::DrawingArea {
    let color = color(hexa);
    let area = gtk::DrawingArea::builder().content_width(12).content_height(12).valign(gtk::Align::Center).build();
    area.set_draw_func(move |_, c, ancho, alto| {
        c.set_source_color(&color);
        c.arc(ancho as f64 / 2.0, alto as f64 / 2.0, 6.0, 0.0, std::f64::consts::TAU);
        let _ = c.fill();
    });
    area
}

fn redondeado(c: &gtk::cairo::Context, x: f64, y: f64, ancho: f64, alto: f64, radio: f64) {
    use std::f64::consts::{FRAC_PI_2, PI};
    let radio = radio.min(ancho / 2.0).min(alto / 2.0);
    c.new_sub_path();
    c.arc(x + ancho - radio, y + radio, radio, -FRAC_PI_2, 0.0);
    c.arc(x + ancho - radio, y + alto - radio, radio, 0.0, FRAC_PI_2);
    c.arc(x + radio, y + alto - radio, radio, FRAC_PI_2, PI);
    c.arc(x + radio, y + radio, radio, PI, PI + FRAC_PI_2);
    c.close_path();
}

/// Partes de un todo, una al lado de la otra. Las fracciones que no llegan a 1 dejan fondo,
/// y sin color van en tinta.
pub fn barra(partes: Vec<(f64, Option<gtk::gdk::RGBA>)>, alto: i32) -> gtk::DrawingArea {
    let area = gtk::DrawingArea::builder().content_height(alto).hexpand(true).build();
    area.set_draw_func(move |area, c, ancho, alto| {
        let (ancho, alto) = (ancho as f64, alto as f64);
        redondeado(c, 0.0, 0.0, ancho, alto, alto / 2.0);
        c.clip();
        c.set_source_color(&area.color().with_alpha(0.12));
        let _ = c.paint();
        let mut x = 0.0;
        for (fraccion, color) in &partes {
            c.set_source_color(&color.unwrap_or_else(|| area.color()));
            c.rectangle(x, 0.0, fraccion * ancho, alto);
            let _ = c.fill();
            x += fraccion * ancho;
        }
    });
    area
}

/// Un gráfico de barras por mes. Tocar una avisa cuál.
pub fn barras_por_mes(
    meses: Vec<(Mes, i64)>,
    elegido: Mes,
    ver: impl Fn(i64) -> String + 'static,
    elegir: impl Fn(Mes) + 'static,
) -> gtk::DrawingArea {
    const PIE: f64 = 22.0;
    const CABEZA: f64 = 20.0;
    let area = gtk::DrawingArea::builder().content_height(190).hexpand(true).build();
    let tope = meses.iter().map(|(_, monto)| *monto).max().unwrap_or(0).max(1) as f64;
    let lista: Vec<Mes> = meses.iter().map(|(mes, _)| *mes).collect();
    area.set_tooltip_text(Some("Tocá un mes para verlo"));

    area.set_draw_func(move |area, c, ancho, alto| {
        let tinta = area.color();
        let paso = ancho as f64 / meses.len().max(1) as f64;
        let util = alto as f64 - PIE - CABEZA;
        for (i, (mes, monto)) in meses.iter().enumerate() {
            let x = i as f64 * paso;
            let grande = (*monto).max(0) as f64 / tope * util;
            c.set_source_color(&tinta.with_alpha(if *mes == elegido { 1.0 } else { 0.22 }));
            redondeado(c, x + paso * 0.18, CABEZA + util - grande, paso * 0.64, grande.max(2.0), 6.0);
            let _ = c.fill();

            c.set_source_color(&tinta);
            let escribir = |texto: &str, y: f64| {
                let trazo = area.create_pango_layout(Some(texto));
                let mut letra = area.pango_context().font_description().unwrap_or_default();
                letra.set_absolute_size(12.0 * gtk::pango::SCALE as f64);
                trazo.set_font_description(Some(&letra));
                let (largo, _) = trazo.pixel_size();
                c.move_to(x + (paso - largo as f64) / 2.0, y);
                pangocairo::functions::show_layout(c, &trazo);
            };
            escribir(&mes.nombre()[..3], alto as f64 - PIE + 4.0);
            if *monto > 0 {
                escribir(&ver(*monto), CABEZA + util - grande - 18.0);
            }
        }
    });

    let toque = gtk::GestureClick::new();
    toque.connect_released(move |gesto, _, x, _| {
        let Some(ancho) = gesto.widget().map(|w| w.width()).filter(|a| *a > 0) else { return };
        let i = (x / ancho as f64 * lista.len() as f64) as usize;
        if let Some(mes) = lista.get(i) {
            elegir(*mes);
        }
    });
    area.add_controller(toque);
    area
}

pub fn dia_corto(dia: NaiveDate) -> String {
    let hoy = Local::now().date_naive();
    match (hoy - dia).num_days() {
        0 => "Hoy".into(),
        1 => "Ayer".into(),
        -1 => "Mañana".into(),
        _ if dia.year() == hoy.year() => format!("{}/{}", dia.day(), dia.month()),
        _ => format!("{}/{}/{}", dia.day(), dia.month(), dia.year()),
    }
}

pub fn hace_cuanto(momento: DateTime<Utc>) -> String {
    match (Utc::now() - momento).num_minutes() {
        ..1 => "recién".into(),
        minutos @ 1..60 => format!("hace {minutos} min"),
        _ => {
            let local = momento.with_timezone(&Local);
            format!("{} {}", dia_corto(local.date_naive()), local.format("%H:%M"))
        }
    }
}
