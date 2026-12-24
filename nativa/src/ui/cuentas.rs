//! Cuentas: cuánto hay en cada moneda y en cada lugar.

use super::piezas::*;
use super::{App, Destino, Eleccion, iconos};
use crate::plata::{Centavos, Cuenta, Datos, Moneda};
use gtk::prelude::*;
use std::rc::Rc;

pub fn armar(app: &Rc<App>, datos: &Datos) -> gtk::Widget {
    let cuerpo = columna(24);
    let (arriba, abajo) = (fila(16), fila(16));
    arriba.set_homogeneous(true);
    abajo.set_homogeneous(true);
    for (moneda, titulo) in [(Moneda::Pesos, "En pesos"), (Moneda::Dolares, "En dólares")] {
        let mut cuentas: Vec<(&Cuenta, Centavos)> =
            datos.cuentas.iter().filter(|c| c.currency == moneda).map(|c| (c, datos.saldo(c))).collect();
        cuentas.sort_by_key(|(_, saldo)| -saldo);
        let total: Centavos = cuentas.iter().map(|(_, saldo)| saldo).sum();
        let cuantas = if cuentas.len() == 1 { "1 cuenta".into() } else { format!("{} cuentas", cuentas.len()) };
        arriba.append(&cifra(titulo, &app.plata(total, moneda), &cuantas, &["principal"], true));

        let bloque = columna(8);
        bloque.append(&encabezado(titulo, None));
        let (vacias, con_plata): (Vec<_>, Vec<_>) = cuentas.into_iter().partition(|(_, saldo)| *saldo == 0);
        if !con_plata.is_empty() {
            let lista = tarjeta(&["lista"]);
            for (i, (cuenta, saldo)) in con_plata.iter().enumerate() {
                lista.append(&una(app, cuenta, *saldo, total, i == 0));
            }
            bloque.append(&lista);
        }
        if !vacias.is_empty() {
            let nombres: Vec<&str> = vacias.iter().map(|(c, _)| c.name.as_str()).collect();
            let titulo = texto(&format!("Sin saldo: {}", nombres.join(", ")), &["suave"]);
            let lista = columna(0);
            for (i, (cuenta, _)) in vacias.iter().enumerate() {
                lista.append(&una(app, cuenta, 0, 0, i == 0));
            }
            let caja = tarjeta(&[]);
            caja.append(&gtk::Expander::builder().label_widget(&titulo).child(&lista).build());
            bloque.append(&caja);
        }
        abajo.append(&bloque);
    }
    cuerpo.append(&arriba);
    cuerpo.append(&abajo);
    pagina(&cuerpo).upcast()
}

fn una(app: &Rc<App>, cuenta: &Cuenta, saldo: Centavos, total: Centavos, primera: bool) -> gtk::Widget {
    let (icono, tipo) = match cuenta.kind.as_str() {
        "bank" => ("landmark", "Banco"),
        "cash" => ("banknote", "Efectivo"),
        "crypto" => ("bitcoin", "Cripto"),
        "savings" => ("piggy-bank", "Ahorro"),
        _ => ("wallet", "Billetera"),
    };
    let caja = fila(12);
    caja.add_css_class("renglon");
    if primera {
        caja.add_css_class("primero");
    }
    caja.append(&iconos::mosaico(icono, "uva"));
    let medio = columna(4);
    medio.set_hexpand(true);
    let linea = fila(8);
    let nombre = texto(&cuenta.name, &["fuerte"]);
    nombre.set_hexpand(true);
    linea.append(&nombre);
    linea.append(&texto(&app.plata(saldo, cuenta.currency), if saldo < 0 { &["numero", "error"] } else { &["numero"] }));
    medio.append(&linea);
    let parte = if total > 0 { saldo.max(0) as f64 / total as f64 } else { 0.0 };
    let linea = fila(8);
    let tipo = texto(tipo, &["chico", "suave"]);
    tipo.set_hexpand(true);
    linea.append(&tipo);
    if saldo != 0 {
        linea.append(&texto(&format!("{:.0}%", parte * 100.0), &["chico", "suave"]));
    }
    medio.append(&linea);
    if saldo != 0 {
        medio.append(&barra(vec![(parte, None)], 5));
    }
    caja.append(&medio);
    let (app, id) = (app.clone(), cuenta.id.clone());
    boton_fila(&caja, "Ver sus movimientos", move || {
        app.ir(Destino::Movimientos(Eleccion { cuenta: Some(id.clone()), ..Default::default() }))
    })
    .upcast()
}
