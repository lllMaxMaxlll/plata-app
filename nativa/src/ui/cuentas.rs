//! Cuentas: el saldo de cada una y la cartera.

use super::piezas::*;
use super::{App, Destino, Eleccion};
use crate::plata::{Datos, Moneda};
use gtk::prelude::*;
use std::rc::Rc;

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let cuerpo = columna(20);
    for (moneda, titulo) in [(Moneda::Pesos, "En pesos"), (Moneda::Dolares, "En dólares")] {
        let mut cuentas: Vec<_> =
            datos.cuentas.iter().filter(|c| c.currency == moneda).map(|c| (c, datos.saldo(c))).collect();
        cuentas.sort_by_key(|(_, saldo)| -saldo);
        let acciones = if moneda == Moneda::Dolares { datos.acciones() } else { 0 };
        if cuentas.is_empty() && acciones == 0 {
            continue;
        }
        let total: i64 = cuentas.iter().map(|(_, saldo)| saldo).sum::<i64>() + acciones;

        let bloque = columna(8);
        let arriba = fila(8);
        let nombre = texto(titulo, &["subtitulo"]);
        nombre.set_hexpand(true);
        arriba.append(&nombre);
        arriba.append(&texto(&app.plata(total, moneda), &["cifra-media"]));
        bloque.append(&arriba);

        let lista = tarjeta(&[]);
        lista.set_spacing(0);
        for (i, (cuenta, saldo)) in cuentas.iter().enumerate() {
            let cuantos = datos
                .movimientos
                .iter()
                .filter(|m| [&m.account_id, &m.to_account_id].iter().any(|id| id.as_deref() == Some(&cuenta.id)))
                .count();
            let monto = texto(&app.plata(*saldo, moneda), if *saldo < 0 { &["numero", "error"] } else { &["numero"] });
            let detalle = if cuantos == 1 { "1 movimiento".into() } else { format!("{cuantos} movimientos") };
            let (app, id) = (app.clone(), cuenta.id.clone());
            lista.append(&boton_fila(
                &renglon(&cuenta.name, &detalle, &monto, i == 0),
                "Ver sus movimientos",
                move || app.ir(Destino::Movimientos(Eleccion { cuenta: Some(id.clone()), ..Default::default() })),
            ));
        }
        if acciones > 0 {
            let cuando = datos.precios_al.map_or("al precio de compra".into(), |m| format!("precios: {}", hace_cuanto(m)));
            let monto = texto(&app.plata(acciones, Moneda::Dolares), &["numero"]);
            lista.append(&renglon("Acciones", &cuando, &monto, cuentas.is_empty()));
        }
        bloque.append(&lista);
        cuerpo.append(&bloque);
    }
    pagina(&cuerpo).upcast()
}
