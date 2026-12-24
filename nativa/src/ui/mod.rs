//! La ventana y lo que comparten las pantallas.

mod acceso;
mod acciones;
mod carga;
mod cuentas;
mod estilo;
mod gastos;
mod hoy;
mod iconos;
mod movimientos;
mod piezas;
mod planes;

use crate::base::{self, Base};
use crate::bloqueo::Uso;
use crate::boveda::{Abierta, Boveda, Intento, validar};
use crate::nube::{Falla, Nivel, Nube};
use crate::planes::{Plan, Propuesta};
use crate::plata::{Centavos, Datos, Mes, Moneda, escribir};
use adw::prelude::*;
use anyhow::{Context, Result};
use chrono::{Local, Utc};
use gtk::{gio, glib};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const CADA: Duration = Duration::from_secs(5 * 60);
/// Volver a la ventana sincroniza, pero no cada vez que se cambia de una a otra.
const AL_VOLVER: i64 = 60;

/// Con qué filtros abrir Movimientos.
#[derive(Default)]
pub struct Eleccion {
    pub mes: Option<Mes>,
    pub categoria: Option<String>,
    pub cuenta: Option<String>,
}

pub enum Destino {
    Movimientos(Eleccion),
    Gastos(Mes),
}

/// En el orden de la barra lateral.
const SECCIONES: [(&str, &str); 6] = [
    ("Hoy", "go-home-symbolic"),
    ("Movimientos", "view-list-symbolic"),
    ("Cuentas", "auth-smartcard-symbolic"),
    ("En qué se va", "power-profile-balanced-symbolic"),
    ("Acciones", "network-cellular-signal-excellent-symbolic"),
    ("Planes", "starred-symbolic"),
];
const HOY: usize = 0;
const MOVIMIENTOS: usize = 1;
const CUENTAS: usize = 2;
const GASTOS: usize = 3;
const ACCIONES: usize = 4;
const PLANES: usize = 5;

/// Un plan que Claude está armando.
pub struct EnCurso {
    /// Qué está haciendo. No se muestra: cada pantalla que se arma copia su texto.
    pub paso: gtk::Label,
    pub cancelar: Arc<AtomicBool>,
}

struct Principal {
    raiz: gtk::Widget,
    navegacion: gtk::ListBox,
    /// Una por sección; las que no son Movimientos se rehacen con cada cambio.
    marcos: [adw::Bin; SECCIONES.len()],
    movimientos: Rc<movimientos::Pantalla>,
    pesos: gtk::Label,
    dolares: gtk::Label,
    avisos: adw::ToastOverlay,
    estado: gtk::Label,
    girador: gtk::Spinner,
    entrar: gtk::Button,
}

pub struct App {
    pub ventana: adw::ApplicationWindow,
    pub ocultos: Cell<bool>,
    pub en_dolares: Cell<bool>,
    nube: Arc<Nube>,
    boveda: Arc<Boveda>,
    carpeta: PathBuf,
    uso: Arc<Uso>,
    abierta: RefCell<Option<Arc<Mutex<Abierta>>>>,
    datos: RefCell<Rc<Datos>>,
    mes: Cell<Mes>,
    /// Cuántos meses muestra el gráfico.
    pub meses: Cell<i32>,
    pub planes: RefCell<Vec<Plan>>,
    pub plan_en_curso: RefCell<Option<EnCurso>>,
    pub plan_error: RefCell<Option<String>>,
    sincronizando: Cell<bool>,
    falla: RefCell<Option<Falla>>,
    principal: RefCell<Option<Principal>>,
}

fn llavero() -> Result<keyring::Entry> {
    let servicio = if cfg!(debug_assertions) { "en-mano-nativa-prueba" } else { "en-mano-nativa" };
    keyring::Entry::new(servicio, "sesion").context("no pude abrir el llavero")
}

/// Corre algo lento sin congelar la ventana.
async fn aparte<T: Send + 'static>(hacer: impl FnOnce() -> T + Send + 'static) -> T {
    match gio::spawn_blocking(hacer).await {
        Ok(resultado) => resultado,
        Err(panico) => std::panic::resume_unwind(panico),
    }
}

impl App {
    pub fn abrir(aplicacion: &adw::Application) {
        if let Some(ventana) = aplicacion.active_window() {
            ventana.present();
            return;
        }
        estilo::aplicar();
        let ventana = adw::ApplicationWindow::builder()
            .application(aplicacion)
            .title("EN MANO")
            .default_width(1180)
            .default_height(800)
            .width_request(880)
            .height_request(600)
            .build();
        let carpeta = glib::user_data_dir().join("en-mano-nativa");
        let uso = Arc::new(Uso::default());
        let app = Rc::new(Self {
            ventana,
            ocultos: Cell::new(false),
            en_dolares: Cell::new(false),
            nube: Arc::new(Nube::nueva()),
            boveda: Arc::new(Boveda::en(carpeta.clone())),
            carpeta,
            uso: uso.clone(),
            abierta: RefCell::new(None),
            datos: Default::default(),
            mes: Cell::new(Mes::de(Local::now().date_naive())),
            meses: Cell::new(6),
            planes: Default::default(),
            plan_en_curso: Default::default(),
            plan_error: Default::default(),
            sincronizando: Cell::new(false),
            falla: RefCell::new(None),
            principal: RefCell::new(None),
        });

        let (avisar, avisos) = async_channel::unbounded();
        crate::bloqueo::vigilar(uso, avisar);
        let de_app = app.clone();
        glib::spawn_future_local(async move {
            while avisos.recv().await.is_ok() {
                de_app.bloquear();
            }
        });

        let de_app = app.clone();
        app.ventana.connect_is_active_notify(move |ventana| {
            de_app.uso.enfocada.store(ventana.is_active(), Ordering::Relaxed);
            let hace = de_app.datos().sincronizado.map_or(i64::MAX, |s| (Utc::now() - s).num_seconds());
            if ventana.is_active() && hace > AL_VOLVER {
                de_app.sincronizar();
            }
        });
        let de_app = app.clone();
        glib::timeout_add_local(CADA, move || {
            de_app.sincronizar();
            glib::ControlFlow::Continue
        });

        // Los íconos y gráficos llevan los colores del tema dibujados.
        let de_app = Rc::downgrade(&app);
        adw::StyleManager::default().connect_dark_notify(move |_| {
            if let Some(app) = de_app.upgrade() {
                app.pintar();
            }
        });
        app.atajos();
        app.pedir_acceso();
        app.ventana.present();
    }

    fn atajos(self: &Rc<Self>) {
        let teclas = gtk::ShortcutController::new();
        teclas.set_scope(gtk::ShortcutScope::Global);
        type Accion = Box<dyn Fn(&Rc<App>)>;
        let poner = |tecla: &str, hacer: Accion| {
            let app = self.clone();
            let accion = gtk::CallbackAction::new(move |_, _| {
                if !app.esta_abierta() {
                    return glib::Propagation::Proceed;
                }
                hacer(&app);
                glib::Propagation::Stop
            });
            teclas.add_shortcut(gtk::Shortcut::new(gtk::ShortcutTrigger::parse_string(tecla), Some(accion)));
        };
        for i in 0..SECCIONES.len() {
            poner(&format!("<Control>{}", i + 1), Box::new(move |app| app.seccion(i)));
        }
        poner("<Control>l", Box::new(|app| app.bloquear()));
        poner("<Control>r", Box::new(|app| app.sincronizar()));
        poner("<Control>h", Box::new(|app| app.ocultar()));
        poner(
            "<Control>f",
            Box::new(|app| {
                app.seccion(MOVIMIENTOS);
                if let Some(p) = &*app.principal.borrow() {
                    p.movimientos.busqueda.grab_focus();
                }
            }),
        );
        self.ventana.add_controller(teclas);
    }

    pub fn datos(&self) -> Rc<Datos> {
        self.datos.borrow().clone()
    }

    fn esta_abierta(&self) -> bool {
        self.abierta.borrow().is_some()
    }

    /// Un importe para mostrar, o puntos si están ocultos.
    pub fn plata(&self, monto: Centavos, moneda: Moneda) -> String {
        if self.ocultos.get() { "••••".into() } else { escribir(monto, moneda) }
    }

    fn ocultar(self: &Rc<Self>) {
        self.ocultos.set(!self.ocultos.get());
        self.pintar();
    }

    // --- Entrar y salir --------------------------------------------------------

    fn pedir_acceso(self: &Rc<Self>) {
        let pantalla = if self.boveda.existe() { acceso::pedir_pin(self) } else { acceso::crear_pin(self, "") };
        self.ventana.set_content(Some(&pantalla));
    }

    async fn crear(self: &Rc<Self>, pin: String) -> Result<()> {
        validar(&pin)?;
        let (boveda, carpeta) = (self.boveda.clone(), self.carpeta.clone());
        let abierta = aparte(move || {
            anyhow::ensure!(!boveda.existe(), "Ya hay un PIN creado.");
            // Una base sin bóveda no se puede abrir: es un resto.
            base::borrar(&carpeta)?;
            let secreto: [u8; 32] = rand::random();
            llavero()?.set_secret(&secreto).context("no pude guardar la clave en el llavero")?;
            boveda.crear(&pin, &secreto)
        })
        .await?;
        self.abierta_con(abierta)
    }

    /// `None` si entró; si no, cuántos intentos quedan.
    async fn desbloquear(self: &Rc<Self>, pin: String) -> Result<Option<u32>> {
        // Una sincronización anterior puede estar cambiando la sesión guardada.
        while self.sincronizando.get() {
            glib::timeout_future(Duration::from_millis(100)).await;
        }
        let boveda = self.boveda.clone();
        let intento = aparte(move || {
            let secreto = llavero()?
                .get_secret()
                .context("El llavero no tiene la clave de esta app. Tocá “Olvidé el PIN” para empezar de nuevo")?;
            boveda.abrir(&pin, &secreto)
        })
        .await?;
        match intento {
            Intento::Bien(abierta) => self.abierta_con(abierta).map(|()| None),
            Intento::Mal(quedan) => Ok(Some(quedan)),
        }
    }

    fn abierta_con(self: &Rc<Self>, abierta: Abierta) -> Result<()> {
        let base = Base::abrir(&self.carpeta, &abierta.secretos.clave_base)?;
        let datos = base.leer()?;
        self.planes.replace(base.planes()?);
        let con_sesion = abierta.secretos.refresco.is_some();
        let hay_datos = datos.sincronizado.is_some();
        self.datos.replace(Rc::new(datos));
        self.abierta.replace(Some(Arc::new(Mutex::new(abierta))));
        self.uso.abierta.store(true, Ordering::Relaxed);
        self.falla.replace(None);
        if con_sesion || hay_datos {
            self.mostrar_principal();
            self.sincronizar();
        } else {
            self.ventana.set_content(Some(&acceso::entrar(self, false)));
        }
        Ok(())
    }

    async fn entrar(self: &Rc<Self>, correo: String, clave: String) -> Result<(), String> {
        let Some(abierta) = self.abierta.borrow().clone() else { return Err("La app está bloqueada.".into()) };
        let (nube, boveda) = (self.nube.clone(), self.boveda.clone());
        aparte(move || nube.entrar(&correo, &clave, &boveda, &abierta)).await.map_err(|f| match f {
            Falla::Sesion => "El correo o la contraseña no son correctos.".to_string(),
            Falla::SinConexion => "No hay conexión. La primera vez hace falta internet.".into(),
            Falla::Otra(e) => format!("{e:#}"),
        })?;
        // Pudo bloquearse mientras esperaba.
        if self.esta_abierta() {
            self.falla.replace(None);
            self.mostrar_principal();
            self.sincronizar();
        }
        Ok(())
    }

    fn bloquear(self: &Rc<Self>) {
        if self.abierta.take().is_none() {
            return;
        }
        self.uso.abierta.store(false, Ordering::Relaxed);
        self.nube.olvidar();
        self.principal.replace(None);
        self.datos.replace(Default::default());
        self.planes.take();
        self.plan_error.take();
        for dialogo in self.ventana.dialogs().iter::<adw::Dialog>().flatten() {
            dialogo.force_close();
        }
        self.pedir_acceso();
    }

    fn empezar_de_nuevo(self: &Rc<Self>, aviso: &str) {
        let resultado = self.boveda.borrar().and_then(|()| base::borrar(&self.carpeta));
        let aviso = resultado.err().map_or(aviso.to_string(), |e| format!("{e:#}"));
        self.ventana.set_content(Some(&acceso::crear_pin(self, &aviso)));
    }

    // --- Sincronizar -------------------------------------------------------------

    fn sincronizar(self: &Rc<Self>) {
        let Some(abierta) = self.abierta.borrow().clone() else { return };
        if abierta.lock().unwrap().secretos.refresco.is_none() || self.sincronizando.replace(true) {
            return;
        }
        self.pintar_estado();
        let seguidos = self.seguidos();
        let (nube, boveda, carpeta) = (self.nube.clone(), self.boveda.clone(), self.carpeta.clone());
        let app = self.clone();
        glib::spawn_future_local(async move {
            let esta = abierta.clone();
            let resultado = aparte(move || -> Result<Datos, Falla> {
                let bajada = nube.bajar(&seguidos, &boveda, &abierta)?;
                // Si mientras tanto se borró todo, no volver a crearlo.
                if !boveda.existe() {
                    return Err(anyhow::anyhow!("se borraron los datos de esta laptop").into());
                }
                let clave = abierta.lock().unwrap().secretos.clave_base;
                let mut base = Base::abrir(&carpeta, &clave)?;
                base.guardar(&bajada, Utc::now())?;
                Ok(base.leer()?)
            })
            .await;
            app.sincronizando.set(false);
            // Bloqueada, o abierta de nuevo con otra sesión: esto ya no es de nadie.
            if !app.abierta.borrow().as_ref().is_some_and(|a| Arc::ptr_eq(a, &esta)) {
                return;
            }
            match resultado {
                Ok(datos) => {
                    app.falla.replace(None);
                    app.datos.replace(Rc::new(datos));
                    app.pintar();
                }
                Err(falla) => {
                    if let Falla::Otra(e) = &falla {
                        eprintln!("no pude sincronizar: {e:#}");
                    }
                    app.falla.replace(Some(falla));
                    app.pintar_estado();
                }
            }
        });
    }

    // --- Planes ------------------------------------------------------------------

    /// Los símbolos que hacen falta para ver cómo salieron los planes.
    fn seguidos(&self) -> Vec<String> {
        let planes = self.planes.borrow();
        let mut lista: Vec<String> = planes.iter().flat_map(|p| &p.planes).map(|p| p.simbolo.clone()).collect();
        lista.push("SPY".into());
        lista
    }

    pub fn pedir_plan(self: &Rc<Self>) {
        let Some(abierta) = self.abierta.borrow().clone() else { return };
        if self.plan_en_curso.borrow().is_some() {
            return;
        }
        let cancelar = Arc::new(AtomicBool::new(false));
        let paso = piezas::texto("Abriendo Claude Code", &[]);
        self.plan_en_curso.replace(Some(EnCurso { paso: paso.clone(), cancelar: cancelar.clone() }));
        self.plan_error.take();
        self.pintar();

        let (avisar, pasos) = async_channel::unbounded::<String>();
        glib::spawn_future_local(async move {
            while let Ok(hace) = pasos.recv().await {
                paso.set_label(&hace);
            }
        });
        let (datos, boveda, carpeta) = ((*self.datos()).clone(), self.boveda.clone(), self.carpeta.clone());
        let casa = glib::user_cache_dir().join("en-mano-nativa/mercado");
        let app = self.clone();
        glib::spawn_future_local(async move {
            let resultado = aparte(move || -> Result<Vec<Plan>> {
                let plan = crate::planes::pedir(&casa, &datos, cancelar, |hace| {
                    let _ = avisar.send_blocking(hace);
                })?;
                anyhow::ensure!(boveda.existe(), "Se borraron los datos de esta laptop.");
                let clave = abierta.lock().unwrap().secretos.clave_base;
                let base = Base::abrir(&carpeta, &clave)?;
                base.guardar_plan(&plan)?;
                base.planes()
            })
            .await;
            app.plan_en_curso.take();
            // Si está bloqueada no se muestra nada: quedó guardado y aparece al entrar.
            let sigue = app.abierta.borrow().is_some();
            match resultado {
                Ok(planes) => {
                    if sigue {
                        app.planes.replace(planes);
                    }
                    let aviso = gio::Notification::new("Tu plan está listo");
                    aviso.set_body(Some("Abrí EN MANO para verlo."));
                    if let Some(aplicacion) = app.ventana.application() {
                        aplicacion.send_notification(Some("plan"), &aviso);
                    }
                }
                Err(e) if sigue => {
                    app.plan_error.replace(Some(format!("{e:#}")));
                }
                Err(_) => {}
            }
            app.pintar();
        });
    }

    pub fn vigilar(self: &Rc<Self>, p: &Propuesta, boton: &gtk::Button) {
        let Some(abierta) = self.abierta.borrow().clone() else { return };
        let nivel = Nivel { simbolo: p.simbolo.clone(), stop: p.stop, objetivo: p.objetivo };
        let (nube, boveda) = (self.nube.clone(), self.boveda.clone());
        boton.set_sensitive(false);
        boton.set_label("Guardando…");
        let (app, boton, simbolo) = (self.clone(), boton.clone(), p.simbolo.clone());
        glib::spawn_future_local(async move {
            let resultado = aparte(move || nube.vigilar(&nivel, &boveda, &abierta)).await;
            let (etiqueta, aviso) = match resultado {
                Ok(()) => ("Te aviso", format!("El radar vigila {simbolo}")),
                Err(Falla::SinConexion) => ("Avisarme en estos niveles", "No hay conexión.".into()),
                Err(Falla::Sesion) => ("Avisarme en estos niveles", "Tu sesión venció.".into()),
                Err(Falla::Otra(e)) => ("Avisarme en estos niveles", format!("{e:#}")),
            };
            boton.set_label(etiqueta);
            boton.set_sensitive(etiqueta != "Te aviso");
            if let Some(p) = &*app.principal.borrow() {
                p.avisos.add_toast(adw::Toast::new(&aviso));
            }
        });
    }

    // --- Pantallas ---------------------------------------------------------------

    fn mostrar_principal(self: &Rc<Self>) {
        let principal = self.armar_principal();
        self.ventana.set_content(Some(&principal.raiz));
        let primera = principal.navegacion.row_at_index(0);
        let lista = principal.navegacion.clone();
        self.principal.replace(Some(principal));
        lista.select_row(primera.as_ref());
        self.pintar();
    }

    fn armar_principal(self: &Rc<Self>) -> Principal {
        let navegacion = gtk::ListBox::builder().css_classes(["navegacion"]).vexpand(true).build();
        let paginas = gtk::Stack::builder().transition_type(gtk::StackTransitionType::None).build();
        let marcos: [adw::Bin; SECCIONES.len()] = std::array::from_fn(|_| adw::Bin::new());
        for ((titulo, icono), marco) in SECCIONES.iter().zip(&marcos) {
            let fila = piezas::fila(10);
            fila.append(&gtk::Image::from_icon_name(icono));
            fila.append(&gtk::Label::new(Some(titulo)));
            navegacion.append(&fila);
            paginas.add_named(marco, Some(titulo));
        }
        let movimientos = movimientos::Pantalla::nueva(self);
        marcos[MOVIMIENTOS].set_child(Some(&movimientos.raiz));

        let titulo = piezas::texto("", &["titulo"]);
        titulo.set_margin_start(12);
        let (de_titulo, de_paginas) = (titulo.clone(), paginas.clone());
        navegacion.connect_row_selected(move |_, fila| {
            let Some((titulo, _)) = fila.and_then(|f| SECCIONES.get(f.index() as usize)) else { return };
            de_paginas.set_visible_child_name(titulo);
            de_titulo.set_label(titulo);
        });

        // Barra lateral
        let estado = piezas::parrafo("", &["suave"]);
        estado.set_hexpand(true);
        let girador = gtk::Spinner::new();
        let abajo = piezas::fila(8);
        abajo.append(&girador);
        abajo.append(&estado);
        let entrar = gtk::Button::builder().label("Entrar de nuevo").css_classes(["contorno"]).visible(false).build();
        let app = self.clone();
        entrar.connect_clicked(move |_| app.ventana.set_content(Some(&acceso::entrar(&app, true))));
        let pie = piezas::columna(8);
        pie.set_margin_start(16);
        pie.set_margin_end(16);
        pie.set_margin_bottom(16);
        pie.append(&abajo);
        pie.append(&entrar);
        let costado = piezas::columna(0);
        costado.append(&navegacion);
        costado.append(&pie);
        let lateral = adw::ToolbarView::new();
        let cabeza = adw::HeaderBar::new();
        let logo = piezas::fila(8);
        logo.append(&piezas::moneda(26));
        logo.append(&piezas::texto("EN MANO", &["logo"]));
        cabeza.set_title_widget(Some(&logo));
        lateral.add_top_bar(&cabeza);
        lateral.set_content(Some(&costado));

        // Contenido
        let barra = adw::HeaderBar::builder().show_title(false).build();
        barra.pack_start(&titulo);
        for (icono, ayuda, hacer) in [
            ("system-lock-screen-symbolic", "Bloquear (Ctrl+L)", Self::bloquear as fn(&Rc<Self>)),
            ("view-refresh-symbolic", "Sincronizar (Ctrl+R)", Self::sincronizar),
        ] {
            let boton = gtk::Button::builder().icon_name(icono).tooltip_text(ayuda).build();
            let app = self.clone();
            boton.connect_clicked(move |_| hacer(&app));
            barra.pack_end(&boton);
        }
        let saldos = piezas::fila(12);
        saldos.add_css_class("pildora");
        let [pesos, dolares] = ["PESOS", "DÓLARES"].map(|nombre| {
            let parte = piezas::columna(0);
            parte.set_valign(gtk::Align::Center);
            parte.append(&piezas::texto(nombre, &["rotulo"]));
            let cifra = piezas::texto("", &["numero"]);
            parte.append(&cifra);
            saldos.append(&parte);
            cifra
        });
        let ojo = gtk::Button::builder()
            .icon_name("view-reveal-symbolic")
            .tooltip_text("Ocultar o mostrar importes (Ctrl+H)")
            .css_classes(["flat", "circular"])
            .valign(gtk::Align::Center)
            .build();
        let app = self.clone();
        ojo.connect_clicked(move |_| app.ocultar());
        saldos.append(&ojo);
        barra.pack_end(&saldos);
        let contenido = adw::ToolbarView::new();
        contenido.add_top_bar(&barra);
        let avisos = adw::ToastOverlay::new();
        avisos.set_child(Some(&paginas));
        contenido.set_content(Some(&avisos));

        let partida = adw::NavigationSplitView::builder()
            .min_sidebar_width(210.0)
            .max_sidebar_width(230.0)
            .sidebar(&adw::NavigationPage::new(&lateral, "EN MANO"))
            .content(&adw::NavigationPage::new(&contenido, "EN MANO"))
            .build();
        Principal { raiz: partida.upcast(), navegacion, marcos, movimientos, pesos, dolares, avisos, estado, girador, entrar }
    }

    pub fn seccion(&self, cual: usize) {
        if let Some(p) = &*self.principal.borrow() {
            let fila = p.navegacion.row_at_index(cual as i32);
            p.navegacion.select_row(fila.as_ref());
            // Que el foco no quede marcando la sección anterior.
            if p.navegacion.focus_child().is_some()
                && let Some(fila) = fila
            {
                fila.grab_focus();
            }
        }
    }

    pub fn ir(self: &Rc<Self>, destino: Destino) {
        match destino {
            Destino::Movimientos(eleccion) => {
                if let Some(p) = &*self.principal.borrow() {
                    p.movimientos.elegir(self, &eleccion);
                }
                self.seccion(MOVIMIENTOS);
            }
            Destino::Gastos(mes) => {
                self.mes.set(mes);
                if let Some(p) = &*self.principal.borrow() {
                    p.marcos[GASTOS].set_child(Some(&gastos::armar(self, &self.datos(), mes)));
                }
                self.seccion(GASTOS);
            }
        }
    }

    fn pintar(self: &Rc<Self>) {
        let datos = self.datos();
        if let Some(p) = &*self.principal.borrow() {
            let poner = |cual: usize, pantalla: gtk::Widget| p.marcos[cual].set_child(Some(&pantalla));
            if datos.sincronizado.is_none() {
                for cual in [HOY, CUENTAS, GASTOS, ACCIONES, PLANES] {
                    poner(cual, carga::esqueleto());
                }
            } else {
                poner(HOY, hoy::armar(self, &datos));
                poner(CUENTAS, cuentas::armar(self, &datos));
                poner(GASTOS, gastos::armar(self, &datos, self.mes.get()));
                poner(ACCIONES, acciones::armar(self, &datos));
                poner(PLANES, planes::armar(self, &datos));
            }
            p.movimientos.refrescar(self);
            for (etiqueta, moneda) in [(&p.pesos, Moneda::Pesos), (&p.dolares, Moneda::Dolares)] {
                let total = datos.cuentas.iter().filter(|c| c.currency == moneda).map(|c| datos.saldo(c)).sum();
                etiqueta.set_label(&if datos.sincronizado.is_some() { self.plata(total, moneda) } else { "—".into() });
            }
        }
        self.pintar_estado();
    }

    fn pintar_estado(&self) {
        let Some(p) = &*self.principal.borrow() else { return };
        let ultima = self.datos().sincronizado.map(piezas::hace_cuanto);
        let desde = |motivo: &str| match &ultima {
            Some(cuando) => format!("{motivo} Última copia: {cuando}."),
            None => motivo.to_string(),
        };
        let falla = self.falla.borrow();
        let texto = if self.sincronizando.get() {
            "Sincronizando…".to_string()
        } else {
            match &*falla {
                None => ultima.as_ref().map_or(String::new(), |cuando| format!("Al día: {cuando}")),
                Some(Falla::SinConexion) => desde("Sin conexión."),
                Some(Falla::Sesion) => desde("Tu sesión venció."),
                Some(Falla::Otra(_)) => desde("No pude sincronizar."),
            }
        };
        p.estado.set_label(&texto);
        // Los importes laten mientras llegan los nuevos.
        if self.sincronizando.get() {
            p.raiz.add_css_class("cargando");
        } else {
            p.raiz.remove_css_class("cargando");
        }
        p.girador.set_visible(self.sincronizando.get());
        p.girador.set_spinning(self.sincronizando.get());
        p.entrar.set_visible(matches!(&*falla, Some(Falla::Sesion)));
    }
}
