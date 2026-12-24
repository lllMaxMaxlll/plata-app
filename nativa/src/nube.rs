//! Hablar con Supabase y con la web. Por ahora sólo se lee.

use crate::base::{Bajada, TABLAS};
use crate::boveda::{Abierta, Boveda};
use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use ureq::Agent;

/// Son las mismas que viajan en el JavaScript de la web: no abren nada sin tu
/// usuario, porque cada tabla sólo deja leer las filas propias.
const SUPABASE: &str = "https://lvcwentjjwebipdlsaew.supabase.co";
const CLAVE_PUBLICA: &str = "sb_publishable_aNtafXTmP20sOoVZDIHp8g_Jcmc2jR1";
const WEB: &str = "https://plata-app.max-herr-88.workers.dev";
const PAGINA: usize = 500;

#[derive(Debug)]
pub enum Falla {
    /// La sesión venció o se cerró: hay que entrar de nuevo.
    Sesion,
    /// No hay internet, o la nube no contesta.
    SinConexion,
    Otra(anyhow::Error),
}

impl From<anyhow::Error> for Falla {
    fn from(e: anyhow::Error) -> Self {
        Self::Otra(e)
    }
}

impl From<ureq::Error> for Falla {
    fn from(e: ureq::Error) -> Self {
        match e {
            ureq::Error::Io(_)
            | ureq::Error::Timeout(_)
            | ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed => Self::SinConexion,
            otra => Self::Otra(otra.into()),
        }
    }
}

#[derive(Deserialize)]
struct Sesion {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}

struct Pase {
    token: String,
    vence: Instant,
}

pub struct Nube {
    agente: Agent,
    supabase: String,
    web: String,
    pase: Mutex<Option<Pase>>,
    /// La sesión guardada sirve una sola vez: dos pedidos juntos no pueden usarla a la par.
    turno: Mutex<()>,
}

impl Nube {
    pub fn nueva() -> Self {
        // Sólo para probar contra un servidor local; la versión instalada no lo mira.
        #[cfg(debug_assertions)]
        if let Ok(url) = std::env::var("EN_MANO_NUBE") {
            return Self::en(url.clone(), url);
        }
        Self::en(SUPABASE.into(), WEB.into())
    }

    fn en(supabase: String, web: String) -> Self {
        let agente = Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .http_status_as_error(false)
            .build()
            .into();
        Self { agente, supabase, web, pase: Mutex::new(None), turno: Mutex::new(()) }
    }

    /// Al bloquear: el pase abre la nube por una hora.
    pub fn olvidar(&self) {
        *self.pase.lock().unwrap() = None;
    }

    pub fn entrar(&self, correo: &str, clave: &str, boveda: &Boveda, abierta: &Mutex<Abierta>) -> Result<(), Falla> {
        self.autenticar("password", json!({"email": correo, "password": clave}), boveda, abierta)
    }

    fn autenticar(&self, modo: &str, cuerpo: Value, boveda: &Boveda, abierta: &Mutex<Abierta>) -> Result<(), Falla> {
        let mut respuesta = self
            .agente
            .post(format!("{}/auth/v1/token?grant_type={modo}", self.supabase))
            .header("apikey", CLAVE_PUBLICA)
            .send_json(cuerpo)?;
        match respuesta.status().as_u16() {
            200 => {}
            400 | 401 | 403 => return Err(Falla::Sesion),
            500.. => return Err(Falla::SinConexion),
            codigo => return Err(anyhow!("la nube contestó {codigo} al entrar").into()),
        }
        let sesion: Sesion = respuesta.body_mut().read_json()?;
        // Se guarda antes que nada: la anterior ya no sirve, y perder ésta obliga a entrar de nuevo.
        {
            let mut abierta = abierta.lock().unwrap();
            abierta.secretos.refresco = Some(sesion.refresh_token);
            boveda.guardar(&abierta)?;
        }
        let dura = Duration::from_secs(sesion.expires_in.saturating_sub(60));
        *self.pase.lock().unwrap() = Some(Pase { token: sesion.access_token, vence: Instant::now() + dura });
        Ok(())
    }

    fn token(&self, boveda: &Boveda, abierta: &Mutex<Abierta>) -> Result<String, Falla> {
        let _turno = self.turno.lock().unwrap();
        if let Some(pase) = &*self.pase.lock().unwrap()
            && Instant::now() < pase.vence
        {
            return Ok(pase.token.clone());
        }
        let refresco = abierta.lock().unwrap().secretos.refresco.clone().ok_or(Falla::Sesion)?;
        self.autenticar("refresh_token", json!({"refresh_token": refresco}), boveda, abierta)?;
        Ok(self.pase.lock().unwrap().as_ref().expect("recién guardado").token.clone())
    }

    /// Baja todo, y los precios de lo operado más los de `seguidos`.
    pub fn bajar(&self, seguidos: &[String], boveda: &Boveda, abierta: &Mutex<Abierta>) -> Result<Bajada, Falla> {
        let token = self.token(boveda, abierta)?;
        let mut tablas = HashMap::new();
        for tabla in TABLAS {
            match self.tabla(tabla, &token) {
                // El reloj de la laptop puede haber quedado atrás: la próxima pide otro pase.
                Err(Falla::Sesion) => {
                    *self.pase.lock().unwrap() = None;
                    return Err(Falla::SinConexion);
                }
                filas => tablas.insert(tabla, filas?),
            };
        }
        let operados = tablas["stock_trades"].iter().filter_map(|f| f["symbol"].as_str());
        let simbolos: BTreeSet<&str> = operados.chain(seguidos.iter().map(String::as_str)).collect();
        // Un precio viejo es mejor que quedarse sin los movimientos.
        let precios = self.precios(&simbolos, &token).ok();
        Ok(Bajada { tablas, precios })
    }

    fn tabla(&self, tabla: &str, token: &str) -> Result<Vec<Value>, Falla> {
        let orden = if tabla == "user_settings" { "user_id" } else { "id" };
        let mut filas = vec![];
        loop {
            let url = format!(
                "{}/rest/v1/{tabla}?select=*&order={orden}&limit={PAGINA}&offset={}",
                self.supabase,
                filas.len()
            );
            let mut respuesta = self
                .agente
                .get(url)
                .header("apikey", CLAVE_PUBLICA)
                .header("Authorization", format!("Bearer {token}"))
                .call()?;
            match respuesta.status().as_u16() {
                200 => {}
                401 => return Err(Falla::Sesion),
                500.. => return Err(Falla::SinConexion),
                codigo => return Err(anyhow!("la nube contestó {codigo} al leer {tabla}").into()),
            }
            let pagina: Vec<Value> = respuesta.body_mut().with_config().limit(50 << 20).read_json()?;
            let cuantas = pagina.len();
            filas.extend(pagina);
            if cuantas < PAGINA {
                return Ok(filas);
            }
        }
    }

    /// Suma los niveles al radar de la web, que revisa cada 5 minutos con la laptop apagada.
    pub fn vigilar(&self, nivel: &Nivel, boveda: &Boveda, abierta: &Mutex<Abierta>) -> Result<(), Falla> {
        let token = self.token(boveda, abierta)?;
        let url = format!("{}/api/market", self.web);
        let permiso = format!("Bearer {token}");
        let mut respuesta = self.agente.get(&url).header("Authorization", &permiso).call()?;
        if respuesta.status() != 200 {
            return Err(anyhow!("el radar contestó {}", respuesta.status()).into());
        }
        let actual: Value = respuesta.body_mut().read_json()?;
        let ajustes = sumar_nivel(&actual, nivel)?;
        let mut respuesta = self
            .agente
            .post(&url)
            .header("Authorization", &permiso)
            .send_json(json!({"action": "save", "settings": ajustes}))?;
        if respuesta.status() != 200 {
            let motivo: Value = respuesta.body_mut().read_json().unwrap_or_default();
            return Err(anyhow!("{}", motivo["error"].as_str().unwrap_or("El radar no guardó los niveles.")).into());
        }
        Ok(())
    }

    fn precios(&self, simbolos: &BTreeSet<&str>, token: &str) -> Result<HashMap<String, f64>> {
        #[derive(Deserialize)]
        struct Cotizacion {
            price: f64,
        }
        let mut precios = HashMap::new();
        let simbolos: Vec<&str> = simbolos.iter().copied().collect();
        // La web admite 25 por pedido.
        for tanda in simbolos.chunks(25) {
            let mut respuesta = self
                .agente
                .get(format!("{}/api/stocks?symbols={}", self.web, tanda.join(",")))
                .header("Authorization", format!("Bearer {token}"))
                .call()?;
            if respuesta.status() != 200 {
                bail!("la web contestó {} al pedir precios", respuesta.status());
            }
            let leidos: HashMap<String, Cotizacion> = respuesta.body_mut().read_json().context("precios ilegibles")?;
            precios.extend(leidos.into_iter().filter(|(_, c)| c.price > 0.0).map(|(s, c)| (s, c.price)));
        }
        Ok(precios)
    }
}

pub struct Nivel {
    pub simbolo: String,
    pub stop: f64,
    pub objetivo: f64,
}

/// La configuración del radar con este nivel puesto, sin tocar los demás.
fn sumar_nivel(actual: &Value, nivel: &Nivel) -> Result<Value> {
    let ajustes = &actual["settings"];
    let mut reglas = ajustes["rules"].as_array().cloned().unwrap_or_default();
    let lleno = reglas.len() >= 10;
    match reglas.iter_mut().find(|r| r["symbol"] == nivel.simbolo.as_str()) {
        Some(regla) => {
            regla["stop"] = json!(nivel.stop);
            regla["target"] = json!(nivel.objetivo);
        }
        None if lleno => bail!("El radar ya vigila 10 acciones. Sacá una desde la web."),
        // El 5% de caída diaria es lo que propone la web.
        None => reglas.push(
            json!({"symbol": nivel.simbolo, "stop": nivel.stop, "target": nivel.objetivo, "dropPercent": 5}),
        ),
    }
    // Si ya estaba encendido se respeta el canal elegido; si no, va con Telegram de respaldo.
    let telegram = if ajustes["enabled"] == true { &ajustes["telegram"] } else { &actual["telegramAvailable"] };
    Ok(json!({"enabled": true, "telegram": telegram == true, "rules": reglas}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::boveda::Intento;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    /// Contesta cada pedido con lo que diga `hacer(método y ruta, cuerpo)`.
    fn servidor(hacer: impl Fn(&str, &str) -> (u16, String) + Send + 'static) -> String {
        let oido = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", oido.local_addr().unwrap());
        std::thread::spawn(move || {
            for conexion in oido.incoming() {
                let mut lector = BufReader::new(conexion.unwrap());
                let (mut primera, mut largo) = (String::new(), 0);
                lector.read_line(&mut primera).unwrap();
                loop {
                    let mut linea = String::new();
                    lector.read_line(&mut linea).unwrap();
                    if let Some(n) = linea.to_lowercase().strip_prefix("content-length:") {
                        largo = n.trim().parse().unwrap();
                    }
                    if linea.trim().is_empty() {
                        break;
                    }
                }
                let mut cuerpo = vec![0; largo];
                lector.read_exact(&mut cuerpo).unwrap();
                let (codigo, texto) = hacer(primera.trim(), &String::from_utf8(cuerpo).unwrap());
                let largo = texto.len();
                write!(
                    lector.get_mut(),
                    "HTTP/1.1 {codigo} X\r\ncontent-type: application/json\r\ncontent-length: {largo}\r\nconnection: close\r\n\r\n{texto}"
                )
                .unwrap();
            }
        });
        url
    }

    fn preparar() -> (tempfile::TempDir, Boveda, Mutex<Abierta>) {
        let carpeta = tempfile::tempdir().unwrap();
        let boveda = Boveda::en(carpeta.path().into());
        let abierta = Mutex::new(boveda.crear("280491", &[7; 32]).unwrap());
        (carpeta, boveda, abierta)
    }

    fn pase(refresco: &str) -> (u16, String) {
        (200, json!({"access_token": "pase", "refresh_token": refresco, "expires_in": 3600}).to_string())
    }

    #[test]
    fn baja_por_paginas_y_guarda_la_sesion_nueva() {
        let url = servidor(|pedido, cuerpo| match pedido {
            p if p.contains("grant_type=password") => pase("uno"),
            p if p.contains("grant_type=refresh_token") => {
                assert!(cuerpo.contains("uno"));
                pase("dos")
            }
            p if p.contains("/transactions") => {
                let desde: usize = p.split("offset=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
                let filas: Vec<_> = (desde..700.min(desde + PAGINA)).map(|i| json!({"id": i})).collect();
                (200, json!(filas).to_string())
            }
            p if p.contains("/stock_trades") => (200, json!([{"symbol": "INTC"}]).to_string()),
            p if p.contains("/api/stocks?symbols=INTC") => (200, json!({"INTC": {"price": 57.9, "change": 1}}).to_string()),
            _ => (200, "[]".into()),
        });
        let (_c, boveda, abierta) = preparar();
        let nube = Nube::en(url.clone(), url.clone());
        nube.entrar("a@b", "clave", &boveda, &abierta).unwrap();
        let bajada = nube.bajar(&[], &boveda, &abierta).unwrap();
        assert_eq!(bajada.tablas["transactions"].len(), 700);
        assert_eq!(bajada.precios.unwrap()["INTC"], 57.9);

        // Al abrir otra vez sólo queda la sesión guardada.
        Nube::en(url.clone(), url).bajar(&[], &boveda, &abierta).unwrap();
        let Intento::Bien(otra) = boveda.abrir("280491", &[7; 32]).unwrap() else { panic!() };
        assert_eq!(otra.secretos.refresco.as_deref(), Some("dos"));
    }

    #[test]
    fn distingue_sin_internet_de_sesion_vencida() {
        let (_c, boveda, abierta) = preparar();
        let bajar = |url: String| Nube::en(url.clone(), url).bajar(&[], &boveda, &abierta).err().unwrap();
        assert!(matches!(bajar("http://127.0.0.1:1".into()), Falla::Sesion), "nunca entró");
        abierta.lock().unwrap().secretos.refresco = Some("viejo".into());
        assert!(matches!(bajar("http://127.0.0.1:1".into()), Falla::SinConexion));
        assert!(matches!(bajar(servidor(|_, _| (400, "{}".into()))), Falla::Sesion));
        assert!(matches!(bajar(servidor(|_, _| (503, "".into()))), Falla::SinConexion));
        assert_eq!(abierta.lock().unwrap().secretos.refresco.as_deref(), Some("viejo"), "no la pierde");
    }

    #[test]
    fn el_radar_conserva_lo_que_ya_vigilaba() {
        let nivel = Nivel { simbolo: "INTC".into(), stop: 50.0, objetivo: 70.0 };
        let apagado = json!({"telegramAvailable": true, "settings": {"enabled": false, "telegram": false, "rules": []}});
        let nuevo = sumar_nivel(&apagado, &nivel).unwrap();
        assert_eq!(nuevo["telegram"], true);
        assert_eq!(nuevo["rules"][0], json!({"symbol": "INTC", "stop": 50.0, "target": 70.0, "dropPercent": 5}));

        let regla = |s: &str| json!({"symbol": s, "stop": 1, "target": null, "dropPercent": 9});
        let prendido = json!({"telegramAvailable": true,
            "settings": {"enabled": true, "telegram": false, "rules": [regla("NVDA"), regla("INTC")]}});
        let nuevo = sumar_nivel(&prendido, &nivel).unwrap();
        assert_eq!(nuevo["telegram"], false);
        assert_eq!(nuevo["rules"][0], regla("NVDA"));
        assert_eq!(nuevo["rules"][1], json!({"symbol": "INTC", "stop": 50.0, "target": 70.0, "dropPercent": 9}));

        let lleno: Vec<_> = (0..10).map(|i| regla(&format!("A{i}"))).collect();
        assert!(sumar_nivel(&json!({"settings": {"enabled": true, "rules": lleno}}), &nivel).is_err());
    }
}
