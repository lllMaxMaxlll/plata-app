//! Los íconos de la web (Lucide) en su cuadradito de color. Los de la ventana y la
//! barra lateral son los de GNOME.

use crate::plata::{COLOR_NEUTRO, Movimiento, PALETA, Tipo, llano};
use gtk::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;

macro_rules! iconos {
    ($($nombre:literal),* $(,)?) => {
        fn svg(nombre: &str) -> &'static str {
            match nombre {
                $($nombre => include_str!(concat!("../../recursos/iconos/", $nombre, ".svg")),)*
                _ => include_str!("../../recursos/iconos/tag.svg"),
            }
        }
    };
}
iconos!(
    "banknote", "briefcase", "bus", "car", "clapperboard", "credit-card", "fuel", "gift", "graduation-cap",
    "hand-coins", "heart-pulse", "house", "landmark", "paw-print", "plane", "repeat", "shield", "shirt",
    "shopping-cart", "trending-up", "utensils-crossed", "wifi", "wine", "zap", "bike", "dumbbell",
    "arrow-down-left", "arrow-left-right", "wallet", "bitcoin", "piggy-bank", "receipt",
);

/// Las reglas de `use-category-style.ts`: el primero que coincide gana. Un `$` al
/// final pide que la palabra termine ahí.
const REGLAS: [(&str, &str); 26] = [
    ("combustible nafta gasoil", "fuel"),
    ("internet telefon celular wifi", "wifi"),
    ("suscrip subscrip streaming", "repeat"),
    ("super almacen mercado kiosco", "shopping-cart"),
    ("comida vianda pedidos delivery restaurant almuerzo cena", "utensils-crossed"),
    ("salida juntada bar$ boliche fiesta", "wine"),
    ("cine ocio entreten juego", "clapperboard"),
    ("alquiler expensa hogar casa", "house"),
    ("moto$ bici", "bike"),
    ("auto$ vehicul cochera peaje", "car"),
    ("transporte uber taxi colectivo sube", "bus"),
    ("vacacion viaje hotel vuelo", "plane"),
    ("ropa indument calzado", "shirt"),
    ("gym gimnasio deporte", "dumbbell"),
    ("salud medic farmacia prepaga", "heart-pulse"),
    ("educa curso facultad colegio", "graduation-cap"),
    ("mascota veterinari", "paw-print"),
    ("regalo", "gift"),
    ("seguro", "shield"),
    ("impuesto monotributo afip arca", "landmark"),
    ("tarjeta", "credit-card"),
    ("servicio luz gas$ agua", "zap"),
    ("inversion dividendo accion", "trending-up"),
    ("extra freelance changa", "hand-coins"),
    ("salario sueldo trabajo", "briefcase"),
    ("efectivo", "banknote"),
];

pub fn de_categoria(nombre: &str) -> &'static str {
    let clave = llano(nombre);
    let coincide = |regla: &str| match regla.strip_suffix('$') {
        None => clave.contains(regla),
        Some(palabra) => clave
            .match_indices(palabra)
            .any(|(i, p)| !clave[i + p.len()..].starts_with(|c: char| c.is_alphanumeric())),
    };
    REGLAS.iter().find(|(reglas, _)| reglas.split(' ').any(coincide)).map_or("tag", |(_, icono)| icono)
}

fn dibujo(nombre: &str, trazo: &'static str) -> Option<gtk::gdk::Texture> {
    thread_local!(static HECHOS: RefCell<HashMap<(String, &'static str), gtk::gdk::Texture>> = Default::default());
    HECHOS.with_borrow_mut(|hechos| {
        if let Some(listo) = hechos.get(&(nombre.to_string(), trazo)) {
            return Some(listo.clone());
        }
        let svg = svg(nombre).replace("#141414", trazo);
        let nuevo = gtk::gdk::Texture::from_bytes(&gtk::glib::Bytes::from_owned(svg.into_bytes())).ok()?;
        hechos.insert((nombre.to_string(), trazo), nuevo.clone());
        Some(nuevo)
    })
}

/// `fondo` es una clase: `tono-N`, `apagado`, `verde`, `coral` o `uva`.
pub fn mosaico(icono: &str, fondo: &str) -> gtk::Widget {
    // En tinta sobre los colores; sobre los fondos del tema, en el color del texto.
    let trazo = match (fondo, super::estilo::oscuro()) {
        ("apagado", true) => "#f2f0e8",
        ("apagado", false) => "#20271e",
        ("verde", true) => "#a5d4ae",
        ("verde", false) => "#21643b",
        _ => "#141414",
    };
    let imagen = gtk::Image::builder().pixel_size(18).halign(gtk::Align::Center).hexpand(true).build();
    imagen.set_paintable(dibujo(icono, trazo).as_ref());
    let caja = gtk::Box::builder()
        .css_classes(["mosaico", fondo])
        .width_request(36)
        .height_request(36)
        // Que no contagie el del ícono: se estiraría con la fila.
        .hexpand(false)
        .valign(gtk::Align::Center)
        .build();
    caja.append(&imagen);
    caja.upcast()
}

pub fn clase(color: &str) -> String {
    PALETA.iter().position(|p| *p == color).map_or("tono-otras".into(), |i| format!("tono-{i}"))
}

pub fn hoja() -> String {
    let mut css = format!(".tono-otras {{ background: {COLOR_NEUTRO}; }}\n");
    for (i, color) in PALETA.iter().enumerate() {
        css += &format!(".tono-{i} {{ background: {color}; }}\n");
    }
    css
}

pub fn de_movimiento(m: &Movimiento, colores: &HashMap<String, &'static str>) -> gtk::Widget {
    match m.tipo {
        Tipo::Income => mosaico("arrow-down-left", "verde"),
        Tipo::Transfer => mosaico("arrow-left-right", "apagado"),
        Tipo::Expense => de_gasto(&m.category, colores),
    }
}

pub fn de_gasto(categoria: &str, colores: &HashMap<String, &'static str>) -> gtk::Widget {
    let color = colores.get(&llano(categoria)).copied().unwrap_or(COLOR_NEUTRO);
    mosaico(de_categoria(categoria), &clase(color))
}

#[cfg(test)]
mod tests {
    use super::de_categoria;

    #[test]
    fn elige_el_mismo_icono_que_la_web() {
        let casos = [
            ("Combustible", "fuel"),
            ("Vianda Fischer", "utensils-crossed"),
            ("Moto", "bike"),
            ("Motor", "tag"),
            ("Alquiler ", "house"),
            ("Internet / Teléfono", "wifi"),
            ("Marlene", "tag"),
        ];
        for (nombre, icono) in casos {
            assert_eq!(de_categoria(nombre), icono, "{nombre}");
        }
    }
}
