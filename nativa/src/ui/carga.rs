//! Mientras baja la primera copia: la forma de la pantalla, latiendo como en la web.

use super::piezas::{columna, fila, pagina, tarjeta};
use gtk::prelude::*;

fn hueso(ancho: i32, alto: i32) -> gtk::Box {
    let caja = gtk::Box::builder().css_classes(["hueso"]).height_request(alto).build();
    if ancho == 0 {
        caja.set_hexpand(true);
    } else {
        caja.set_width_request(ancho);
        caja.set_halign(gtk::Align::Start);
    }
    caja
}

pub fn esqueleto() -> gtk::Widget {
    let todo = columna(16);
    todo.append(&hueso(180, 26));
    let columnas = fila(24);
    columnas.set_homogeneous(true);

    let izquierda = columna(20);
    let principal = tarjeta(&[]);
    principal.set_spacing(12);
    for (ancho, alto) in [(60, 14), (240, 36), (180, 12)] {
        principal.append(&hueso(ancho, alto));
    }
    izquierda.append(&principal);
    izquierda.append(&hueso(0, 14));
    izquierda.append(&hueso(0, 96));

    let derecha = columna(8);
    derecha.append(&hueso(90, 16));
    let lista = tarjeta(&[]);
    lista.set_spacing(16);
    for _ in 0..6 {
        let renglon = fila(12);
        renglon.append(&hueso(36, 36));
        let textos = columna(8);
        textos.set_hexpand(true);
        textos.append(&hueso(130, 12));
        textos.append(&hueso(80, 10));
        renglon.append(&textos);
        let monto = hueso(70, 12);
        monto.set_valign(gtk::Align::Center);
        renglon.append(&monto);
        lista.append(&renglon);
    }
    derecha.append(&lista);
    columnas.append(&izquierda);
    columnas.append(&derecha);
    todo.append(&columnas);
    let pagina = pagina(&todo);
    pagina.update_property(&[gtk::accessible::Property::Label("Cargando tus datos")]);
    pagina.upcast()
}
