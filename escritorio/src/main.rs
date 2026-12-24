//! EN MANO para la laptop.
//!
//! Dos ventanas: `panel` es local (PIN y correo) y `web` muestra la app de
//! siempre. La web corre en modo privado, así que no deja nada en el disco; lo
//! único que se guarda es su sesión, cifrada con el PIN (ver `boveda`).

mod bloqueo;
mod boveda;
mod correo;

use anyhow::{Context, Result};
use boveda::{Abierta, Boveda, Intento};
use gtk::prelude::*;
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::{Cookie, NewWindowResponse};
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

const PANEL: &str = "panel";
const WEB: &str = "web";
/// Supabase cambia la sesión cada hora; perder la última obligaría a entrar de nuevo.
const GUARDAR_CADA: Duration = Duration::from_secs(15);

struct App {
    boveda: Boveda,
    abierta: Mutex<Option<Abierta>>,
}

type Respuesta<T> = Result<T, String>;

fn decir(error: anyhow::Error) -> String {
    format!("{error:#}")
}

fn url_app() -> Url {
    // Sólo para probar contra un servidor local; la versión instalada no lo mira.
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("EN_MANO_URL") {
        return url.parse().expect("EN_MANO_URL no es una dirección");
    }
    "https://plata-app.max-herr-88.workers.dev/".parse().expect("dirección fija")
}

// --- Llavero -----------------------------------------------------------------

fn llavero() -> Result<keyring::Entry> {
    let servicio = if cfg!(debug_assertions) { "en-mano-prueba" } else { "en-mano" };
    keyring::Entry::new(servicio, "sesion").context("no pude abrir el llavero")
}

// --- Comandos del panel ------------------------------------------------------

#[derive(serde::Serialize)]
struct Estado {
    tiene_pin: bool,
    abierta: bool,
}

#[tauri::command]
fn estado(app: AppHandle, datos: State<App>) -> Estado {
    Estado { tiene_pin: datos.boveda.existe(), abierta: abierta(&app) }
}

#[tauri::command(async)]
fn crear(app: AppHandle, datos: State<App>, pin: String) -> Respuesta<()> {
    let hacer = || {
        anyhow::ensure!(!datos.boveda.existe(), "Ya hay un PIN creado.");
        let secreto: [u8; 32] = rand::random();
        llavero()?.set_secret(&secreto).context("no pude guardar la clave en el llavero")?;
        entrar(&app, datos.boveda.crear(&pin, &secreto)?)
    };
    hacer().map_err(decir)
}

/// `null` si entró; si no, cuántos intentos quedan.
#[tauri::command(async)]
fn desbloquear(app: AppHandle, datos: State<App>, pin: String) -> Respuesta<Option<u32>> {
    let hacer = || {
        let secreto = llavero()?
            .get_secret()
            .context("El llavero no tiene la clave de esta sesión. Tocá “Olvidé el PIN” para empezar de nuevo")?;
        match datos.boveda.abrir(&pin, &secreto)? {
            Intento::Bien(sesion) => entrar(&app, sesion).map(|()| None),
            Intento::Mal(quedan) => Ok(Some(quedan)),
        }
    };
    hacer().map_err(decir)
}

/// Borra la sesión guardada. No pide nada: quien la borra pierde el acceso, no lo gana.
#[tauri::command(async)]
fn olvidar(datos: State<App>) -> Respuesta<()> {
    datos.boveda.borrar().map_err(decir)
}

#[tauri::command(async)]
fn ver_web(app: AppHandle) {
    if let Some(web) = app.get_webview_window(WEB) {
        let _ = web.show().and_then(|()| web.set_focus());
    }
}

/// El panel no muestra el correo con la app bloqueada, y acá tampoco se contesta.
fn con_pin<T>(app: &AppHandle, hacer: impl FnOnce() -> Result<T>) -> Respuesta<T> {
    if !abierta(app) {
        return Err("La app está bloqueada.".into());
    }
    hacer().map_err(decir)
}

#[tauri::command(async)]
fn correo_estado(app: AppHandle) -> Respuesta<correo::Estado> {
    con_pin(&app, correo::estado)
}

#[tauri::command(async)]
fn correo_pendientes(app: AppHandle) -> Respuesta<serde_json::Value> {
    con_pin(&app, correo::pendientes)
}

#[tauri::command(async)]
fn correo_sync(app: AppHandle) -> Respuesta<()> {
    con_pin(&app, correo::sync)
}

#[tauri::command(async)]
fn correo_pausar(app: AppHandle, pausa: bool) -> Respuesta<()> {
    con_pin(&app, || correo::pausar(pausa))
}

// --- Entrar y salir ----------------------------------------------------------

pub fn abierta(app: &AppHandle) -> bool {
    app.state::<App>().abierta.lock().unwrap().is_some()
}

fn entrar(app: &AppHandle, sesion: Abierta) -> Result<()> {
    let web = crear_web(app)?;
    for cookie in &sesion.cookies {
        web.set_cookie(Cookie::parse(cookie.clone())?.into_owned())?;
    }
    web.navigate(url_app())?;
    *app.state::<App>().abierta.lock().unwrap() = Some(sesion);
    web.show()?;
    web.set_focus()?;
    if let Some(panel) = app.get_webview_window(PANEL) {
        panel.hide()?;
    }
    Ok(())
}

/// Guarda la sesión si cambió desde la última vez.
fn guardar_sesion(app: &AppHandle) -> Result<()> {
    let Some(web) = app.get_webview_window(WEB) else { return Ok(()) };
    // Antes del candado: leer cookies espera al hilo de la interfaz.
    let mut cookies: Vec<String> = web.cookies_for_url(url_app())?.iter().map(|c| c.to_string()).collect();
    cookies.sort();
    let datos = app.state::<App>();
    let mut abierta = datos.abierta.lock().unwrap();
    if let Some(sesion) = abierta.as_mut()
        && sesion.cookies != cookies
    {
        sesion.cookies = cookies;
        datos.boveda.guardar(sesion)?;
    }
    Ok(())
}

/// Cierra la web, que se lleva todo lo que tenía en memoria, y vuelve al PIN.
/// No llamar desde el hilo de la interfaz.
pub fn bloquear(app: &AppHandle) {
    if !abierta(app) {
        return;
    }
    let web = app.get_webview_window(WEB);
    // Primero que no se vea: guardar puede tardar un instante.
    if let Some(web) = &web {
        let _ = web.hide();
    }
    if let Err(e) = guardar_sesion(app) {
        eprintln!("no pude guardar la sesión al bloquear: {e:#}");
    }
    app.state::<App>().abierta.lock().unwrap().take();
    if let Some(web) = web {
        let _ = web.destroy();
    }
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.eval("location.reload()");
        let _ = panel.show();
    }
}

fn salir(app: &AppHandle) {
    if let Err(e) = guardar_sesion(app) {
        eprintln!("no pude guardar la sesión al salir: {e:#}");
    }
    app.exit(0);
}

fn aparte(app: &AppHandle, hacer: fn(&AppHandle)) {
    let app = app.clone();
    std::thread::spawn(move || hacer(&app));
}

// --- Ventanas ----------------------------------------------------------------

fn crear_panel(app: &AppHandle) -> Result<()> {
    let panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::App("index.html".into()))
        .title("EN MANO")
        .inner_size(460.0, 700.0)
        .min_inner_size(380.0, 560.0)
        .incognito(true)
        .build()?;
    let de_eventos = app.clone();
    panel.on_window_event(move |evento| {
        // Con la app abierta, cerrar el panel sólo lo guarda.
        if let WindowEvent::CloseRequested { api, .. } = evento
            && abierta(&de_eventos)
        {
            api.prevent_close();
            if let Some(panel) = de_eventos.get_webview_window(PANEL) {
                let _ = panel.hide();
            }
        }
    });
    Ok(())
}

fn ver_correo(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.eval("location.reload()");
        let _ = panel.show().and_then(|()| panel.set_focus());
    }
}

fn abrir_afuera(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto")
        && let Err(e) = std::process::Command::new("xdg-open").arg(url.as_str()).spawn()
    {
        eprintln!("no pude abrir el navegador: {e}");
    }
}

fn crear_web(app: &AppHandle) -> Result<WebviewWindow> {
    let web = WebviewWindowBuilder::new(app, WEB, WebviewUrl::External("about:blank".parse()?))
        .title("EN MANO")
        .inner_size(1180.0, 820.0)
        .min_inner_size(400.0, 560.0)
        .incognito(true)
        .visible(false)
        .on_navigation(|url| {
            let propia = url.as_str() == "about:blank" || url.origin() == url_app().origin();
            if !propia {
                abrir_afuera(url);
            }
            propia
        })
        .on_new_window(|url, _| {
            abrir_afuera(&url);
            NewWindowResponse::Deny
        })
        .build()?;

    let de_eventos = app.clone();
    web.on_window_event(move |evento| {
        if let WindowEvent::CloseRequested { api, .. } = evento {
            api.prevent_close();
            aparte(&de_eventos, salir);
        }
    });

    let de_barra = app.clone();
    let ventana = web.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = poner_barra(&de_barra, &ventana) {
            eprintln!("no pude armar la barra: {e:#}");
        }
    })?;
    Ok(web)
}

/// Los colores de docs/en-mano-perla.md: Perla en claro, Tinta suave en oscuro.
fn css_barra(oscuro: bool) -> String {
    let [fondo, tarjeta, texto, borde, control] = if oscuro {
        ["#181a18", "#232622", "#f2f0e8", "#51594d", "#7d8877"]
    } else {
        ["#f1f3ef", "#fcfdfb", "#20271e", "#c4cebe", "#85917e"]
    };
    format!(
        "headerbar {{ background: {fondo}; color: {texto}; border-color: {borde}; box-shadow: none; }}
         button {{ background: {tarjeta}; color: {texto}; border: 2px solid {control}; border-radius: 12px;
                   box-shadow: none; text-shadow: none; font-weight: bold; padding: 2px 12px; }}
         button:hover {{ background: {borde}; }}"
    )
}

fn vestir(widget: &impl IsA<gtk::Widget>, estilo: &gtk::CssProvider) {
    widget.style_context().add_provider(estilo, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
}

/// Los botones van en la barra de la ventana y no dentro de la web, que no sabe que existe esta app.
fn poner_barra(app: &AppHandle, web: &WebviewWindow) -> Result<()> {
    let ventana = web.gtk_window()?;
    let barra = gtk::HeaderBar::new();
    barra.set_show_close_button(true);
    barra.set_title(Some("EN MANO"));
    let estilo = gtk::CssProvider::new();
    let oscuro = gtk::Settings::default().is_some_and(|s| s.is_gtk_application_prefer_dark_theme());
    estilo.load_from_data(css_barra(oscuro).as_bytes())?;
    vestir(&barra, &estilo);

    for (texto, ayuda, hacer) in [
        ("Correo", "Ver la revisión del correo (Ctrl+M)", ver_correo as fn(&AppHandle)),
        ("Bloquear", "Bloquear con el PIN (Ctrl+L)", bloquear),
    ] {
        let boton = gtk::Button::with_label(texto);
        boton.set_tooltip_text(Some(ayuda));
        vestir(&boton, &estilo);
        let app = app.clone();
        boton.connect_clicked(move |_| aparte(&app, hacer));
        barra.pack_start(&boton);
    }
    barra.show_all();
    ventana.set_titlebar(Some(&barra));

    let app = app.clone();
    let web = web.clone();
    ventana.connect_key_press_event(move |_, tecla| {
        let control = tecla.state().contains(gtk::gdk::ModifierType::CONTROL_MASK);
        match tecla.keyval().name().as_deref() {
            Some("l" | "L") if control => aparte(&app, bloquear),
            Some("m" | "M") if control => aparte(&app, ver_correo),
            Some("r" | "R") if control => drop(web.eval("location.reload()")),
            Some("F5") => drop(web.eval("location.reload()")),
            _ => return gtk::glib::Propagation::Proceed,
        }
        gtk::glib::Propagation::Stop
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // Una sola: dos copias se pisarían la sesión guardada.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let ventana = if abierta(app) { WEB } else { PANEL };
            if let Some(ventana) = app.get_webview_window(ventana) {
                let _ = ventana.show().and_then(|()| ventana.set_focus());
            }
        }))
        .invoke_handler(tauri::generate_handler![
            estado, crear, desbloquear, olvidar, ver_web,
            correo_estado, correo_pendientes, correo_sync, correo_pausar
        ])
        .setup(|app| {
            let carpeta = app.path().data_dir()?.join("en-mano");
            app.manage(App { boveda: Boveda::en(carpeta), abierta: Mutex::new(None) });
            crear_panel(app.handle())?;
            bloqueo::vigilar(app.handle());
            let app = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(GUARDAR_CADA);
                    if let Err(e) = guardar_sesion(&app) {
                        eprintln!("no pude guardar la sesión: {e:#}");
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("no se pudo abrir EN MANO");
}
