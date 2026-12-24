//! Movimientos: por día como en la web, o en una tabla que se ordena. Con filtros al costado.

use super::piezas::*;
use super::{App, Eleccion};
use crate::plata::{Centavos, Filtro, Mes, Moneda, Movimiento, Tipo, dia, llano};
use chrono::{Datelike, Days, Local, NaiveDate};
use gtk::glib::BoxedAnyObject;
use gtk::prelude::*;
use gtk::{gio, glib};
use std::cell::{Cell, RefCell};
use std::cmp::Ordering;
use std::rc::Rc;

/// Una fila lista para la tabla.
struct Linea {
    movimiento: Movimiento,
    cuenta: String,
}

/// Una fila de la lista por día.
enum Renglon {
    Dia { dia: NaiveDate, gastado: Centavos },
    Uno { movimiento: Movimiento, primero: bool, ultimo: bool },
}

const TIPOS: [(&str, Option<Tipo>); 4] = [
    ("Todos", None),
    ("Ingresos", Some(Tipo::Income)),
    ("Gastos", Some(Tipo::Expense)),
    ("Transf.", Some(Tipo::Transfer)),
];
const PERIODOS: [&str; 4] = ["Siempre", "Últimos 7 días", "Últimos 90 días", "Este año"];

pub struct Pantalla {
    pub raiz: gtk::Box,
    pub busqueda: gtk::SearchEntry,
    tipo: adw::ToggleGroup,
    cuenta: gtk::DropDown,
    categoria: gtk::DropDown,
    periodo: gtk::DropDown,
    filas: gio::ListStore,
    por_dia: gio::ListStore,
    totales: gtk::Box,
    /// Lo que hay detrás de cada opción de los desplegables; el 0 es "todas".
    cuentas: RefCell<Vec<String>>,
    categorias: RefCell<Vec<String>>,
    meses: RefCell<Vec<Mes>>,
    /// Mientras se arman los desplegables, sus avisos no cuentan.
    quieta: Cell<bool>,
}

fn poner(desplegable: &gtk::DropDown, opciones: &[&str]) {
    desplegable.set_model(Some(&gtk::StringList::new(opciones)));
}

impl Pantalla {
    pub fn nueva(app: &Rc<App>) -> Rc<Self> {
        let raiz = fila(24);
        raiz.set_margin_start(24);
        raiz.set_margin_end(24);
        raiz.set_margin_bottom(20);
        let busqueda = gtk::SearchEntry::builder().placeholder_text("Buscar por nota, categoría o cuenta").build();
        let tipo = adw::ToggleGroup::builder().homogeneous(true).build();
        for (nombre, _) in TIPOS {
            tipo.add(adw::Toggle::builder().label(nombre).build());
        }
        let desplegable = |ayuda: &str| gtk::DropDown::builder().tooltip_text(ayuda).build();
        let pantalla = Rc::new(Self {
            raiz,
            busqueda,
            tipo,
            cuenta: desplegable("Cuenta"),
            categoria: desplegable("Categoría"),
            periodo: desplegable("Período"),
            filas: gio::ListStore::new::<BoxedAnyObject>(),
            por_dia: gio::ListStore::new::<BoxedAnyObject>(),
            totales: tarjeta(&["principal"]),
            cuentas: Default::default(),
            categorias: Default::default(),
            meses: Default::default(),
            quieta: Cell::new(false),
        });

        let vistas = gtk::Stack::builder().hexpand(true).build();
        vistas.add_named(&pantalla.lista(app), Some("dia"));
        vistas.add_named(&pantalla.tabla(app), Some("tabla"));

        let costado = columna(12);
        costado.set_width_request(310);
        // Que no contagie el de sus partes: el lugar es para la lista.
        costado.set_hexpand(false);
        costado.append(&pantalla.busqueda);
        costado.append(&pantalla.tipo);
        let filtrar = {
            let (app, debil) = (Rc::downgrade(app), Rc::downgrade(&pantalla));
            move || {
                if let (Some(app), Some(pantalla)) = (app.upgrade(), debil.upgrade()) {
                    pantalla.filtrar(&app);
                }
            }
        };
        let de_tipo = filtrar.clone();
        pantalla.tipo.connect_active_notify(move |_| de_tipo());
        for d in [&pantalla.periodo, &pantalla.cuenta, &pantalla.categoria] {
            costado.append(d);
            let filtrar = filtrar.clone();
            d.connect_selected_notify(move |_| filtrar());
        }
        pantalla.busqueda.connect_search_changed(move |_| filtrar());
        costado.append(&pantalla.totales);

        let abajo = fila(8);
        let de_vistas = vistas.clone();
        let vista = opciones(&[("dia", "Por día"), ("tabla", "Tabla")], "dia", move |nombre| {
            de_vistas.set_visible_child_name(nombre)
        });
        vista.set_hexpand(true);
        vista.set_halign(gtk::Align::Start);
        abajo.append(&vista);
        let limpiar = gtk::Button::builder().label("Limpiar filtros").css_classes(["flat", "enlace"]).build();
        let (de_app, debil) = (Rc::downgrade(app), Rc::downgrade(&pantalla));
        limpiar.connect_clicked(move |_| {
            if let (Some(app), Some(pantalla)) = (de_app.upgrade(), debil.upgrade()) {
                pantalla.elegir(&app, &Eleccion::default());
            }
        });
        abajo.append(&limpiar);
        costado.append(&abajo);

        pantalla.raiz.append(&vistas);
        pantalla.raiz.append(&costado);
        pantalla
    }

    fn lista(&self, app: &Rc<App>) -> gtk::Widget {
        let fabrica = gtk::SignalListItemFactory::new();
        let app = Rc::downgrade(app);
        fabrica.connect_bind(move |_, item| {
            let item = item.downcast_ref::<gtk::ListItem>().expect("es una fila");
            let (Some(app), Some(objeto)) = (app.upgrade(), item.item().and_downcast::<BoxedAnyObject>()) else { return };
            item.set_activatable(false);
            let caja = match &*objeto.borrow::<Renglon>() {
                Renglon::Dia { dia, gastado } => {
                    let caja = fila(8);
                    caja.add_css_class("dia");
                    let nombre = texto(&dia_largo(*dia).to_uppercase(), &["chico", "suave"]);
                    nombre.set_hexpand(true);
                    caja.append(&nombre);
                    if *gastado > 0 {
                        caja.append(&texto(&format!("−{}", app.plata(*gastado, Moneda::Pesos)), &["numero", "suave"]));
                    }
                    caja
                }
                Renglon::Uno { movimiento, primero, ultimo } => {
                    // Cada fila dibuja su pedazo de tarjeta: la lista sólo crea las que se ven.
                    let caja = columna(0);
                    caja.add_css_class("pedazo");
                    for (es, clase) in [(primero, "arriba"), (ultimo, "abajo")] {
                        if *es {
                            caja.add_css_class(clase);
                        }
                    }
                    caja.append(&renglon_movimiento(&app, &app.datos(), movimiento, false, *primero));
                    caja
                }
            };
            item.set_child(Some(&caja));
        });
        fabrica.connect_unbind(|_, item| {
            item.downcast_ref::<gtk::ListItem>().expect("es una fila").set_child(None::<&gtk::Widget>);
        });
        let vista = gtk::ListView::new(Some(gtk::NoSelection::new(Some(self.por_dia.clone()))), Some(fabrica));
        vista.add_css_class("por-dia");
        gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).vexpand(true).child(&vista).build().upcast()
    }

    fn tabla(&self, app: &Rc<App>) -> gtk::Widget {
        let vista = gtk::ColumnView::builder().show_row_separators(false).build();
        type Celda = fn(&App, &Linea) -> (String, &'static str);
        type Orden = fn(&Linea, &Linea) -> Ordering;
        let columnas: [(&str, bool, i32, Celda, Orden); 5] = [
            (
                "Fecha",
                false,
                100,
                |_, l| (dia_corto(dia(l.movimiento.occurred_at)), ""),
                |a, b| a.movimiento.occurred_at.cmp(&b.movimiento.occurred_at),
            ),
            (
                "Detalle",
                true,
                -1,
                |_, l| (l.movimiento.note.clone().unwrap_or_default(), "fuerte"),
                |a, b| llano(a.movimiento.note.as_deref().unwrap_or("")).cmp(&llano(b.movimiento.note.as_deref().unwrap_or(""))),
            ),
            (
                "Categoría",
                false,
                160,
                |_, l| (l.movimiento.category.trim().into(), ""),
                |a, b| llano(&a.movimiento.category).cmp(&llano(&b.movimiento.category)),
            ),
            ("Cuenta", false, 210, |_, l| (l.cuenta.clone(), ""), |a, b| llano(&a.cuenta).cmp(&llano(&b.cuenta))),
            (
                "Monto",
                false,
                150,
                |app, l| {
                    let m = &l.movimiento;
                    let monto = app.plata(m.amount, m.currency);
                    match m.tipo {
                        Tipo::Income => (format!("+{monto}"), "verde"),
                        Tipo::Expense => (format!("−{monto}"), ""),
                        Tipo::Transfer => (monto, "suave"),
                    }
                },
                // Pesos y dólares no se comparan: cada moneda por su lado.
                |a, b| {
                    let clave = |l: &Linea| (l.movimiento.currency == Moneda::Dolares, l.movimiento.amount);
                    clave(a).cmp(&clave(b))
                },
            ),
        ];
        for (titulo, crece, ancho, celda, orden) in columnas {
            let numero = titulo == "Monto";
            let fabrica = gtk::SignalListItemFactory::new();
            fabrica.connect_setup(move |_, item| {
                let etiqueta = texto("", &[]);
                etiqueta.set_margin_top(7);
                etiqueta.set_margin_bottom(7);
                if numero {
                    etiqueta.set_xalign(1.0);
                }
                item.downcast_ref::<gtk::ListItem>().expect("es una celda").set_child(Some(&etiqueta));
            });
            let app = Rc::downgrade(app);
            fabrica.connect_bind(move |_, item| {
                let item = item.downcast_ref::<gtk::ListItem>().expect("es una celda");
                let (Some(app), Some(objeto), Some(etiqueta)) = (
                    app.upgrade(),
                    item.item().and_downcast::<BoxedAnyObject>(),
                    item.child().and_downcast::<gtk::Label>(),
                ) else {
                    return;
                };
                let (contenido, clase) = celda(&app, &objeto.borrow::<Linea>());
                etiqueta.set_label(&contenido);
                let mut clases = vec![];
                if numero {
                    clases.push("numero");
                }
                if !clase.is_empty() {
                    clases.push(clase);
                }
                etiqueta.set_css_classes(&clases);
                etiqueta.set_tooltip_text((titulo == "Detalle" && !contenido.is_empty()).then_some(contenido.as_str()));
            });
            let columna = gtk::ColumnViewColumn::new(Some(titulo), Some(fabrica));
            columna.set_expand(crece);
            columna.set_fixed_width(ancho);
            columna.set_sorter(Some(&gtk::CustomSorter::new(move |a, b| {
                let linea = |o: &glib::Object| o.clone().downcast::<BoxedAnyObject>().expect("es una fila");
                orden(&linea(a).borrow::<Linea>(), &linea(b).borrow::<Linea>()).into()
            })));
            vista.append_column(&columna);
        }
        let ordenadas = gtk::SortListModel::new(Some(self.filas.clone()), vista.sorter());
        vista.set_model(Some(&gtk::SingleSelection::builder().model(&ordenadas).autoselect(false).can_unselect(true).build()));

        let marco = gtk::ScrolledWindow::builder().vexpand(true).child(&vista).build();
        let caja = tarjeta(&[]);
        caja.set_overflow(gtk::Overflow::Hidden);
        caja.append(&marco);
        caja.upcast()
    }

    /// Los datos cambiaron: rehace los desplegables sin perder lo elegido.
    pub fn refrescar(&self, app: &App) {
        let datos = app.datos();
        let (cuenta, categoria, mes) = (self.cuenta_elegida(), self.categoria_elegida(), self.mes_elegido());
        self.quieta.set(true);

        let mut cuentas: Vec<_> = datos.cuentas.iter().collect();
        cuentas.sort_by_key(|c| llano(&c.name));
        let nombres: Vec<&str> = std::iter::once("Todas las cuentas").chain(cuentas.iter().map(|c| c.name.as_str())).collect();
        poner(&self.cuenta, &nombres);
        self.cuentas.replace(cuentas.iter().map(|c| c.id.clone()).collect());

        // De los movimientos y no de la lista de categorías: una borrada también tiene los suyos.
        let mut categorias: Vec<String> = datos.movimientos.iter().map(|m| m.category.trim().to_string()).collect();
        categorias.sort_by_key(|c| llano(c));
        categorias.dedup();
        let nombres: Vec<&str> =
            std::iter::once("Todas las categorías").chain(categorias.iter().map(String::as_str)).collect();
        poner(&self.categoria, &nombres);
        self.categorias.replace(categorias);

        let actual = Mes::de(Local::now().date_naive());
        let primero = datos.movimientos.last().map_or(actual, |m| Mes::de(dia(m.occurred_at)));
        let meses: Vec<Mes> = (0..).map(|n| actual.mover(-n)).take_while(|m| *m >= primero).collect();
        let titulos: Vec<String> = meses.iter().map(|m| m.titulo()).collect();
        let opciones: Vec<&str> = PERIODOS.into_iter().chain(titulos.iter().map(String::as_str)).collect();
        let suelto = self.periodo.selected();
        poner(&self.periodo, &opciones);
        self.meses.replace(meses);
        if (suelto as usize) < PERIODOS.len() {
            self.periodo.set_selected(suelto);
        }
        self.marcar(cuenta.as_deref(), categoria.as_deref(), mes);
        self.quieta.set(false);
        self.filtrar(app);
    }

    pub fn elegir(&self, app: &App, eleccion: &Eleccion) {
        self.quieta.set(true);
        self.busqueda.set_text("");
        self.tipo.set_active(0);
        self.periodo.set_selected(0);
        self.marcar(eleccion.cuenta.as_deref(), eleccion.categoria.as_deref(), eleccion.mes);
        self.quieta.set(false);
        self.filtrar(app);
    }

    fn marcar(&self, cuenta: Option<&str>, categoria: Option<&str>, mes: Option<Mes>) {
        let lugar = |lista: &[String], buscado: Option<&str>| {
            buscado.and_then(|b| lista.iter().position(|x| x == b)).map_or(0, |i| i as u32 + 1)
        };
        self.cuenta.set_selected(lugar(&self.cuentas.borrow(), cuenta));
        self.categoria.set_selected(lugar(&self.categorias.borrow(), categoria));
        if let Some(i) = mes.and_then(|m| self.meses.borrow().iter().position(|x| *x == m)) {
            self.periodo.set_selected((PERIODOS.len() + i) as u32);
        }
    }

    fn cuenta_elegida(&self) -> Option<String> {
        self.cuentas.borrow().get((self.cuenta.selected() as usize).checked_sub(1)?).cloned()
    }

    fn categoria_elegida(&self) -> Option<String> {
        self.categorias.borrow().get((self.categoria.selected() as usize).checked_sub(1)?).cloned()
    }

    fn mes_elegido(&self) -> Option<Mes> {
        self.meses.borrow().get((self.periodo.selected() as usize).checked_sub(PERIODOS.len())?).copied()
    }

    fn fechas(&self) -> (Option<NaiveDate>, Option<NaiveDate>) {
        if let Some(mes) = self.mes_elegido() {
            return (Some(mes.desde()), Some(mes.hasta()));
        }
        let hoy = Local::now().date_naive();
        let desde = match self.periodo.selected() {
            1 => Some(hoy - Days::new(6)),
            2 => Some(hoy - Days::new(89)),
            3 => NaiveDate::from_ymd_opt(hoy.year(), 1, 1),
            _ => None,
        };
        (desde, None)
    }

    fn filtrar(&self, app: &App) {
        if self.quieta.get() {
            return;
        }
        let datos = app.datos();
        let (desde, hasta) = self.fechas();
        let elegidos = datos.filtrar(&Filtro {
            texto: self.busqueda.text().into(),
            tipo: TIPOS.get(self.tipo.active() as usize).and_then(|(_, t)| *t),
            cuenta: self.cuenta_elegida(),
            categoria: self.categoria_elegida(),
            desde,
            hasta,
        });
        let filas: Vec<BoxedAnyObject> = elegidos
            .iter()
            .map(|m| {
                let origen = datos.nombre_cuenta(m.account_id.as_deref());
                let cuenta = match m.tipo {
                    Tipo::Transfer => format!("{origen} → {}", datos.nombre_cuenta(m.to_account_id.as_deref())),
                    _ => origen.to_string(),
                };
                BoxedAnyObject::new(Linea { movimiento: (*m).clone(), cuenta })
            })
            .collect();
        self.filas.splice(0, self.filas.n_items(), &filas);

        let mut renglones: Vec<BoxedAnyObject> = Vec::with_capacity(elegidos.len() + 32);
        for grupo in elegidos.chunk_by(|a, b| dia(a.occurred_at) == dia(b.occurred_at)) {
            let gastado = grupo.iter().filter(|m| m.es_gasto()).map(|m| datos.a_pesos(m.amount, m.currency)).sum();
            renglones.push(BoxedAnyObject::new(Renglon::Dia { dia: dia(grupo[0].occurred_at), gastado }));
            for (i, m) in grupo.iter().enumerate() {
                renglones.push(BoxedAnyObject::new(Renglon::Uno {
                    movimiento: (*m).clone(),
                    primero: i == 0,
                    ultimo: i + 1 == grupo.len(),
                }));
            }
        }
        self.por_dia.splice(0, self.por_dia.n_items(), &renglones);
        self.sumar(app, &elegidos);
    }

    /// Cuántos son, y cuánto entró y salió en cada moneda. Las transferencias no son ni una cosa ni la otra.
    fn sumar(&self, app: &App, elegidos: &[&Movimiento]) {
        while let Some(hijo) = self.totales.first_child() {
            self.totales.remove(&hijo);
        }
        let cuantos = match elegidos.len() {
            0 => "Nada con esos filtros".into(),
            1 => "1 movimiento".into(),
            n => format!("{n} movimientos"),
        };
        self.totales.append(&texto(&cuantos, &["fuerte"]));
        let ver_inversiones = self.categoria_elegida().as_deref() == Some("Inversiones");
        for moneda in [Moneda::Pesos, Moneda::Dolares] {
            let suma = |tipo: Tipo| -> Centavos {
                elegidos
                    .iter()
                    .filter(|m| m.currency == moneda && m.tipo == tipo && (ver_inversiones || !m.es_inversion()))
                    .map(|m| m.amount)
                    .sum()
            };
            let (entro, salio) = (suma(Tipo::Income), suma(Tipo::Expense));
            if entro == 0 && salio == 0 {
                continue;
            }
            self.totales.append(&gtk::Separator::new(gtk::Orientation::Horizontal));
            for (nombre, monto) in [("Entró", entro), ("Salió", salio), ("Neto", entro - salio)] {
                let linea = fila(8);
                let etiqueta = texto(nombre, &["chico", "suave"]);
                etiqueta.set_hexpand(true);
                linea.append(&etiqueta);
                linea.append(&texto(&app.plata(monto, moneda), &["numero"]));
                self.totales.append(&linea);
            }
        }
    }
}
