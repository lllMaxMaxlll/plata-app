//! Lo que se repite entre pantallas.

use super::App;
use crate::plata::{Datos, Mes, Movimiento, Tipo, dia};
use chrono::{DateTime, Datelike, Local, NaiveDate, Utc};
use gtk::prelude::*;

pub fn texto(contenido: &str, clases: &[&str]) -> gtk::Label {
    let etiqueta = gtk::Label::builder().label(contenido).xalign(0.0).css_classes(clases).build();
    etiqueta.set_ellipsize(gtk::pango::EllipsizeMode::End);
    etiqueta
}

/// El sello de la marca. En oscuro cambia de colores.
pub fn moneda(lado: i32) -> gtk::Image {
    let svg: &'static [u8] = if super::estilo::oscuro() {
        include_bytes!("../../recursos/moneda-oscura.svg")
    } else {
        include_bytes!("../../recursos/moneda.svg")
    };
    let imagen = gtk::Image::builder().pixel_size(lado).build();
    imagen.set_paintable(gtk::gdk::Texture::from_bytes(&gtk::glib::Bytes::from_static(svg)).ok().as_ref());
    imagen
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
    // Las listas separan sus filas solas.
    let caja = columna(if clases.contains(&"lista") { 0 } else { 8 });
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

/// Un mosaico, título y detalle, y algo a la derecha: la fila de todas las listas.
pub fn renglon(
    mosaico: &gtk::Widget,
    titulo: &str,
    detalle: &str,
    derecha: &impl IsA<gtk::Widget>,
    primero: bool,
) -> gtk::Box {
    let caja = fila(12);
    caja.add_css_class("renglon");
    if primero {
        caja.add_css_class("primero");
    }
    caja.append(mosaico);
    let textos = columna(0);
    textos.set_hexpand(true);
    textos.set_valign(gtk::Align::Center);
    textos.append(&texto(titulo, &["fuerte"]));
    if !detalle.is_empty() {
        textos.append(&texto(detalle, &["chico", "suave"]));
    }
    caja.append(&textos);
    derecha.set_valign(gtk::Align::Center);
    caja.append(derecha);
    caja
}

pub fn renglon_movimiento(app: &App, datos: &Datos, m: &Movimiento, con_dia: bool, primero: bool) -> gtk::Box {
    let monto = app.plata(m.amount, m.currency);
    let (monto, clase) = match m.tipo {
        Tipo::Income => (format!("+{monto}"), "verde"),
        Tipo::Expense => (format!("−{monto}"), "numero"),
        Tipo::Transfer => (monto, "suave"),
    };
    let derecha = columna(0);
    let cifra = texto(&monto, &["numero", clase]);
    cifra.set_xalign(1.0);
    derecha.append(&cifra);
    if con_dia {
        let dia = texto(&dia_corto(dia(m.occurred_at)), &["chico", "suave"]);
        dia.set_xalign(1.0);
        derecha.append(&dia);
    }
    let cuenta = datos.nombre_cuenta(m.account_id.as_deref());
    let detalle = match m.tipo {
        Tipo::Transfer => format!("{cuenta} → {}", datos.nombre_cuenta(m.to_account_id.as_deref())),
        _ => format!("{} · {cuenta}", m.category.trim()),
    };
    let nota = m.note.as_deref().filter(|n| !n.trim().is_empty()).unwrap_or(m.category.trim());
    renglon(&super::iconos::de_movimiento(m, &datos.colores()), nota, &detalle, &derecha, primero)
}

/// A dónde lleva un encabezado: el nombre y qué hacer al tocarlo.
type Enlace<'a> = (&'a str, Box<dyn Fn()>);

/// Título de un bloque, con un enlace a la derecha si lleva a otra pantalla.
pub fn encabezado(titulo: &str, enlace: Option<Enlace>) -> gtk::Box {
    let caja = fila(8);
    let etiqueta = texto(titulo, &["subtitulo"]);
    etiqueta.set_hexpand(true);
    caja.append(&etiqueta);
    if let Some((nombre, ir)) = enlace {
        let boton = gtk::Button::builder().label(format!("{nombre} →")).css_classes(["flat", "enlace"]).build();
        boton.connect_clicked(move |_| ir());
        caja.append(&boton);
    }
    caja
}

/// Elegir uno entre pocos: el control partido de la web, con el widget de GNOME.
pub fn opciones(lista: &[(&str, &str)], elegida: &str, cambio: impl Fn(&str) + 'static) -> adw::ToggleGroup {
    let grupo = adw::ToggleGroup::builder().valign(gtk::Align::Center).build();
    for (nombre, titulo) in lista {
        grupo.add(adw::Toggle::builder().name(*nombre).label(*titulo).build());
    }
    grupo.set_active_name(Some(elegida));
    grupo.connect_active_name_notify(move |g| {
        if let Some(nombre) = g.active_name() {
            cambio(&nombre);
        }
    });
    grupo
}

/// Una tarjeta con un nombre, una cifra grande y una aclaración.
pub fn cifra(nombre: &str, monto: &str, detalle: &str, clases: &[&str], grande: bool) -> gtk::Box {
    let caja = tarjeta(clases);
    caja.set_spacing(4);
    caja.append(&texto(nombre, &["fuerte"]));
    caja.append(&texto(monto, &[if grande { "cifra" } else { "cifra-media" }]));
    caja.append(&parrafo(detalle, &["chico", "suave"]));
    caja
}

/// Una leyenda que pasa de renglón si no entra.
pub fn leyenda(partes: impl Iterator<Item = (String, String)>) -> gtk::FlowBox {
    let caja = gtk::FlowBox::builder()
        .selection_mode(gtk::SelectionMode::None)
        .max_children_per_line(8)
        .column_spacing(10)
        .can_target(false)
        .build();
    for (nombre, tono) in partes {
        let item = fila(6);
        item.append(&punto(&tono));
        item.append(&texto(&nombre, &["chico"]));
        caja.append(&item);
    }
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
    let area = gtk::DrawingArea::builder().content_width(10).content_height(10).valign(gtk::Align::Center).build();
    area.set_draw_func(move |_, c, ancho, alto| {
        c.set_source_color(&color);
        redondeado(c, 0.0, 0.0, ancho as f64, alto as f64, 3.0);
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
        redondeado(c, 0.0, 0.0, ancho, alto, (alto / 2.0).min(8.0));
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

pub struct Barra {
    pub mes: Mes,
    /// De abajo para arriba.
    pub partes: Vec<(i64, gtk::gdk::RGBA)>,
}

impl Barra {
    fn total(&self) -> i64 {
        self.partes.iter().map(|(monto, _)| monto).sum()
    }
}

/// Barras apiladas por mes, con la línea del promedio. Tocar una avisa cuál.
pub fn barras_por_mes(
    barras: Vec<Barra>,
    promedio: i64,
    elegido: Mes,
    ver: impl Fn(i64) -> String + 'static,
    elegir: impl Fn(Mes) + 'static,
) -> gtk::DrawingArea {
    const PIE: f64 = 28.0;
    const CABEZA: f64 = 22.0;
    let area = gtk::DrawingArea::builder().content_height(210).hexpand(true).build();
    let tope = barras.iter().map(Barra::total).max().unwrap_or(0).max(1) as f64;
    let meses: Vec<Mes> = barras.iter().map(|b| b.mes).collect();
    area.set_tooltip_text(Some("Tocá un mes para verlo"));

    area.set_draw_func(move |area, c, ancho, alto| {
        let tinta = area.color();
        let papel = if super::estilo::oscuro() { color("#232622") } else { color("#fcfdfb") };
        let paso = ancho as f64 / barras.len().max(1) as f64;
        let util = alto as f64 - PIE - CABEZA;
        let piso = CABEZA + util;
        let escribir = |texto: &str, familia: &str, tono: &gtk::gdk::RGBA, x: f64, y: f64| {
            let trazo = area.create_pango_layout(Some(texto));
            let mut letra = area.pango_context().font_description().unwrap_or_default();
            letra.set_absolute_size(12.0 * gtk::pango::SCALE as f64);
            if !familia.is_empty() {
                letra.set_family(familia);
            }
            trazo.set_font_description(Some(&letra));
            let (largo, _) = trazo.pixel_size();
            c.set_source_color(tono);
            c.move_to(x - largo as f64 / 2.0, y);
            pangocairo::functions::show_layout(c, &trazo);
        };
        for (i, barra) in barras.iter().enumerate() {
            let centro = (i as f64 + 0.5) * paso;
            let grueso = (paso * 0.5).min(56.0);
            let total = barra.total();
            let grande = total as f64 / tope * util;
            let es_elegido = barra.mes == elegido;
            if total > 0 {
                let _ = c.save();
                redondeado(c, centro - grueso / 2.0, piso - grande, grueso, grande + 8.0, 7.0);
                c.clip();
                c.rectangle(0.0, 0.0, ancho as f64, piso);
                c.clip();
                let mut y = piso;
                for (monto, tono) in &barra.partes {
                    let trozo = *monto as f64 / tope * util;
                    y -= trozo;
                    c.set_source_color(&tono.with_alpha(if es_elegido { 1.0 } else { 0.55 }));
                    c.rectangle(centro - grueso / 2.0, y, grueso, trozo);
                    let _ = c.fill();
                }
                let _ = c.restore();
            }
            let nombre = &barra.mes.nombre()[..3];
            let nombre = format!("{}{}", nombre[..1].to_uppercase(), &nombre[1..]);
            if es_elegido {
                c.set_source_color(&tinta);
                redondeado(c, centro - (paso * 0.8).min(96.0) / 2.0, piso + 7.0, (paso * 0.8).min(96.0), 20.0, 6.0);
                let _ = c.fill();
                escribir(&nombre, "", &papel, centro, piso + 9.0);
            } else {
                escribir(&nombre, "", &tinta.with_alpha(0.75), centro, piso + 9.0);
            }
        }
        c.set_line_width(1.5);
        c.set_source_color(&tinta.with_alpha(0.3));
        c.move_to(0.0, piso);
        c.line_to(ancho as f64, piso);
        let _ = c.stroke();
        if promedio > 0 {
            c.set_dash(&[5.0, 4.0], 0.0);
            let y = piso - promedio as f64 / tope * util;
            c.move_to(0.0, y);
            c.line_to(ancho as f64, y);
            let _ = c.stroke();
            c.set_dash(&[], 0.0);
        }
        // Al final y con fondo, para que la línea no tache los importes.
        for (i, barra) in barras.iter().enumerate().filter(|(_, b)| b.total() > 0) {
            let (centro, total) = ((i as f64 + 0.5) * paso, ver(barra.total()));
            let arriba = piso - barra.total() as f64 / tope * util - 18.0;
            if !total.is_empty() {
                let largo = total.chars().count() as f64 * 7.2 + 6.0;
                c.set_source_color(&papel);
                c.rectangle(centro - largo / 2.0, arriba, largo, 16.0);
                let _ = c.fill();
                escribir(&total, "JetBrains Mono", &tinta, centro, arriba);
            }
        }
    });

    let toque = gtk::GestureClick::new();
    toque.connect_released(move |gesto, _, x, _| {
        let Some(ancho) = gesto.widget().map(|w| w.width()).filter(|a| *a > 0) else { return };
        if let Some(mes) = meses.get((x / ancho as f64 * meses.len() as f64) as usize) {
            elegir(*mes);
        }
    });
    area.add_controller(toque);
    area
}

/// "Lunes 21 de diciembre", para separar los días.
pub fn dia_largo(dia: NaiveDate) -> String {
    const DIAS: [&str; 7] = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
    let hoy = Local::now().date_naive();
    match (hoy - dia).num_days() {
        -1..=1 => dia_corto(dia),
        _ => {
            let nombre = DIAS[dia.weekday().num_days_from_monday() as usize];
            let anio = if dia.year() == hoy.year() { String::new() } else { format!(" de {}", dia.year()) };
            format!("{nombre} {} de {}{anio}", dia.day(), Mes::de(dia).nombre())
        }
    }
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
