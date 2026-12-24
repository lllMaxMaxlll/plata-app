//! Planes de compra y venta: Claude Code los arma con los datos de mercado de
//! Vibe-Trading. Nada de acá pone órdenes.
//!
//! Claude corre sin sus herramientas propias (archivos, terminal, web) y sólo puede
//! usar las de `PERMITIDAS`, todas de lectura. Vibe-Trading corre en un sandbox que
//! no ve la carpeta personal: es mucho código ajeno.

use crate::plata::{Centavos, Datos, comision};
use anyhow::{Context, Result, anyhow, bail};
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const PERMITIDAS: [(&str, &str); 9] = [
    ("get_market_data", "Mirando precios"),
    ("technical_indicators", "Mirando la tendencia"),
    ("get_stock_profile", "Leyendo el perfil"),
    ("get_stock_news", "Leyendo noticias"),
    ("get_financial_statements", "Leyendo balances"),
    ("get_sec_filings", "Leyendo informes de la SEC"),
    ("get_macro_series", "Mirando la economía"),
    ("sentiment", "Midiendo el ánimo del mercado"),
    ("search_symbol", "Buscando símbolos"),
];
const TOPE: Duration = Duration::from_secs(20 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Accion {
    Comprar,
    Vender,
    Mantener,
    Esperar,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Propuesta {
    pub simbolo: String,
    pub accion: Accion,
    pub precio: f64,
    pub entrada_max: Option<f64>,
    pub stop: f64,
    pub objetivo: f64,
    pub monto_usd: f64,
    pub tesis: String,
    pub invalida: String,
    pub riesgos: String,
    pub confianza: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    pub creado: DateTime<Utc>,
    pub resumen: String,
    pub planes: Vec<Propuesta>,
    /// El S&P 500 ese día, para comparar después.
    pub spy: Option<f64>,
    /// Los dólares que había para comprar y lo que valía cada tenencia.
    pub efectivo: Centavos,
    pub tenencias: Vec<(String, Centavos)>,
}

impl Propuesta {
    pub fn opera(&self) -> bool {
        matches!(self.accion, Accion::Comprar | Accion::Vender) && self.monto_usd > 0.0
    }

    pub fn monto(&self) -> Centavos {
        (self.monto_usd * 100.0).round() as Centavos
    }

    /// Lo que quedaría si una compra llega al objetivo, y lo que se perdería en el stop.
    /// Ya sin la comisión de comprar y la de vender.
    pub fn resultados(&self) -> (Centavos, Centavos) {
        let queda = |precio: f64| {
            let vale = (self.monto_usd * precio / self.precio * 100.0).round() as Centavos;
            vale - self.monto() - comision(self.monto()) - comision(vale)
        };
        (queda(self.objetivo), queda(self.stop))
    }
}

impl Plan {
    /// Lo que un modelo puede escribir mal: se controla acá y no se confía en que obedezca.
    pub fn problema(&self, p: &Propuesta) -> Option<String> {
        if !(p.precio > 0.0 && p.stop > 0.0 && p.stop < p.precio && p.precio < p.objetivo) {
            return Some("Los niveles no cierran: el stop tiene que estar abajo del precio y el objetivo arriba.".into());
        }
        if !p.opera() {
            return None;
        }
        if p.accion == Accion::Vender {
            let tiene = self.tenencias.iter().find(|(s, _)| *s == p.simbolo).map_or(0, |(_, vale)| *vale);
            // El precio pudo moverse un poco desde la última sincronización.
            return (p.monto() > tiene + tiene / 10).then(|| "Propone vender más de lo que tenés.".into());
        }
        let compras: Centavos =
            self.planes.iter().filter(|o| o.accion == Accion::Comprar).map(|o| o.monto() + comision(o.monto())).sum();
        if compras > self.efectivo {
            return Some("Las compras de este plan suman más que tus dólares disponibles.".into());
        }
        (p.resultados().0 <= 0).then(|| "Ni llegando al objetivo cubre las dos comisiones.".into())
    }
}

/// Lo único que sale de la laptop: tenencias, efectivo para invertir y comisión.
pub fn cartera(datos: &Datos) -> Value {
    let tenencias: Vec<Value> = datos
        .cartera()
        .tenencias
        .iter()
        .map(|t| {
            json!({"simbolo": t.simbolo, "acciones": t.cantidad,
                   "precio_promedio": (t.costo as f64 / t.cantidad).round() / 100.0, "vale_usd": t.vale as f64 / 100.0})
        })
        .collect();
    json!({
        "fecha": Local::now().date_naive().to_string(),
        "efectivo_usd": datos.para_invertir() as f64 / 100.0,
        "comision": "ARQ cobra 0,2% del monto, con un mínimo de 1 USD, en cada compra y en cada venta",
        "tenencias": tenencias,
    })
}

fn programa(nombre: &str) -> Result<PathBuf> {
    // Desde el menú de GNOME, ~/.local/bin puede no estar en el PATH.
    let propio = gtk::glib::home_dir().join(".local/bin").join(nombre);
    if propio.exists() { Ok(propio) } else { gtk::glib::find_program_in_path(nombre).context(format!("no encuentro {nombre}")) }
}

/// Cómo arrancar Vibe-Trading encerrado: el sistema en sólo lectura, una carpeta
/// propia y la red. Nada de la carpeta personal salvo donde está instalado.
fn servidor(casa: &Path) -> Result<Value> {
    // Sin enlaces: los programas de adentro usan la ruta real.
    let uv = gtk::glib::user_data_dir().join("uv");
    let uv = uv.canonicalize().unwrap_or(uv);
    let mercado = uv.join("tools/vibe-trading-ai/bin/vibe-trading-mcp");
    if !mercado.exists() {
        bail!("Falta Vibe-Trading. Corré nativa/instalar.sh de nuevo.");
    }
    let (uv, mercado, casa) = (uv.display().to_string(), mercado.display().to_string(), casa.display().to_string());
    let mut args: Vec<String> = vec![];
    let mut sumar = |partes: &[&str]| args.extend(partes.iter().map(|p| p.to_string()));
    sumar(&["--ro-bind", "/usr", "/usr", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/lib", "/lib"]);
    sumar(&["--symlink", "usr/bin", "/bin", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]);
    for ruta in ["resolv.conf", "ssl", "pki", "crypto-policies", "hosts", "nsswitch.conf", "fonts"] {
        let ruta = format!("/etc/{ruta}");
        sumar(&["--ro-bind-try", &ruta, &ruta]);
    }
    sumar(&["--ro-bind", &uv, &uv, "--bind", &casa, "/casa", "--chdir", "/casa"]);
    sumar(&["--unshare-all", "--share-net", "--die-with-parent", "--new-session", "--clearenv"]);
    sumar(&["--setenv", "HOME", "/casa", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8", &mercado]);
    Ok(json!({"mcpServers": {"mercado": {"command": programa("bwrap")?, "args": args}}}))
}

#[derive(Deserialize)]
struct Respuesta {
    resumen: String,
    planes: Vec<Propuesta>,
}

/// Tarda varios minutos. `avisar` recibe qué está haciendo.
pub fn pedir(casa: &Path, datos: &Datos, cancelar: Arc<AtomicBool>, avisar: impl Fn(String)) -> Result<Plan> {
    use std::os::unix::fs::DirBuilderExt;
    let vacia = casa.join("vacia");
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&vacia)?;
    let permitidas: Vec<String> = PERMITIDAS.iter().map(|(t, _)| format!("mcp__mercado__{t}")).collect();
    let mut hijo = Command::new(programa("claude").context("Hace falta Claude Code")?)
        .args(["-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"])
        .args(["--permission-prompts", "none", "--output-format", "stream-json", "--verbose"])
        .args(["--mcp-config", &servidor(casa)?.to_string()])
        .args(["--allowedTools", &permitidas.join(",")])
        .args(["--system-prompt", include_str!("../recursos/plan/instrucciones.md")])
        .args(["--json-schema", include_str!("../recursos/plan/esquema.json")])
        // Vacía: que no lea instrucciones de ningún proyecto.
        .current_dir(&vacia)
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("no pude abrir Claude Code")?;
    hijo.stdin.take().expect("la pedimos").write_all(cartera(datos).to_string().as_bytes())?;
    let mut errores = hijo.stderr.take().expect("la pedimos");
    let salida = hijo.stdout.take().expect("la pedimos");

    // Leer se queda esperando: otro hilo corta si cancelan o si tarda demasiado.
    let terminado = Arc::new(AtomicBool::new(false));
    let (fin, corte, grupo) = (terminado.clone(), cancelar.clone(), hijo.id());
    let vigia = std::thread::spawn(move || {
        let empezo = Instant::now();
        while !fin.load(Ordering::Relaxed) {
            if corte.load(Ordering::Relaxed) || empezo.elapsed() > TOPE {
                let _ = Command::new("/usr/bin/kill").args(["-TERM", "--", &format!("-{grupo}")]).status();
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });
    let de_errores = std::thread::spawn(move || {
        let mut texto = String::new();
        let _ = errores.read_to_string(&mut texto);
        texto
    });

    let (mut final_, mut consultas) = (None, 0);
    for linea in BufReader::new(salida).lines() {
        let Ok(evento) = serde_json::from_str::<Value>(&linea?) else { continue };
        if let Some(paso) = que_hace(&evento) {
            avisar(paso);
        }
        consultas += consultas_buenas(&evento);
        if evento["type"] == "result" {
            final_ = Some(evento);
        }
    }
    hijo.wait()?;
    terminado.store(true, Ordering::Relaxed);
    let _ = vigia.join();
    let errores = de_errores.join().unwrap_or_default();
    if cancelar.load(Ordering::Relaxed) {
        bail!("Cancelado.");
    }
    let final_ = final_.ok_or_else(|| anyhow!("Claude no terminó el plan. {}", errores.trim()))?;
    let respuesta = interpretar(&final_)?;
    // Sin mercado Claude contesta igual, con niveles inventados a partir del precio que ya tenía.
    if consultas == 0 {
        bail!("Vibe-Trading no trajo datos del mercado, así que descarté el plan. Probá de nuevo en un rato.");
    }
    Ok(Plan {
        creado: Utc::now(),
        resumen: respuesta.resumen,
        planes: respuesta.planes,
        spy: datos.precios.get("SPY").copied(),
        efectivo: datos.para_invertir(),
        tenencias: datos.cartera().tenencias.into_iter().map(|t| (t.simbolo, t.vale)).collect(),
    })
}

fn interpretar(evento: &Value) -> Result<Respuesta> {
    match evento.get("structured_output") {
        Some(plan) if !plan.is_null() => {
            serde_json::from_value(plan.clone()).context("Claude contestó algo que no entiendo")
        }
        _ => bail!("Claude no armó el plan: {}", evento["result"].as_str().unwrap_or("no dijo por qué")),
    }
}

/// Cuántas respuestas del mercado trae este evento, sin contar las que fallaron.
fn consultas_buenas(evento: &Value) -> usize {
    let Some(partes) = evento["message"]["content"].as_array() else { return 0 };
    partes
        .iter()
        .filter(|c| c["type"] == "tool_result" && c["is_error"] != true)
        // Viene como texto dentro de texto, con las comillas escapadas.
        .filter(|c| c["content"].to_string().replace('\\', "").contains("\"ok\": true"))
        .count()
}

fn que_hace(evento: &Value) -> Option<String> {
    let usos = evento["message"]["content"].as_array()?;
    let uso = usos.iter().rfind(|c| c["type"] == "tool_use")?;
    let nombre = uso["name"].as_str()?;
    if nombre == "StructuredOutput" {
        return Some("Escribiendo el plan".into());
    }
    let (_, texto) = PERMITIDAS.iter().find(|(t, _)| nombre.strip_prefix("mcp__mercado__") == Some(t))?;
    let entrada = &uso["input"];
    let de = ["symbol", "code", "ticker"].iter().find_map(|c| entrada[*c].as_str());
    Some(match de {
        Some(simbolo) => format!("{texto} de {}", simbolo.trim_end_matches(".US")),
        None => texto.to_string(),
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    fn propuesta(accion: Accion, monto: f64, stop: f64, objetivo: f64) -> Propuesta {
        Propuesta {
            simbolo: "INTC".into(),
            accion,
            precio: 50.0,
            entrada_max: None,
            stop,
            objetivo,
            monto_usd: monto,
            tesis: String::new(),
            invalida: String::new(),
            riesgos: String::new(),
            confianza: "baja".into(),
        }
    }

    #[test]
    fn no_confia_en_los_numeros_del_modelo() {
        let revisar = |lista: Vec<Propuesta>| {
            let plan = Plan {
                creado: Utc::now(),
                resumen: String::new(),
                planes: lista,
                spy: None,
                efectivo: 20_000,
                tenencias: vec![("INTC".into(), 10_000)],
            };
            plan.planes.iter().map(|p| plan.problema(p).is_some()).collect::<Vec<_>>()
        };
        use Accion::*;
        assert_eq!(revisar(vec![propuesta(Comprar, 100.0, 45.0, 60.0)]), [false]);
        assert_eq!(revisar(vec![propuesta(Comprar, 100.0, 55.0, 60.0)]), [true], "stop arriba del precio");
        assert_eq!(revisar(vec![propuesta(Comprar, 100.0, 45.0, 50.5)]), [true], "no cubre las comisiones");
        assert_eq!(revisar(vec![propuesta(Comprar, 100.0, 45.0, 60.0); 2]), [true, true], "falta para las comisiones");
        assert_eq!(revisar(vec![propuesta(Vender, 105.0, 45.0, 60.0)]), [false]);
        assert_eq!(revisar(vec![propuesta(Vender, 150.0, 45.0, 60.0)]), [true], "más de lo que hay");
        assert_eq!(revisar(vec![propuesta(Esperar, 0.0, 45.0, 60.0)]), [false]);
        assert_eq!(propuesta(Comprar, 100.0, 45.0, 60.0).resultados(), (1_800, -1_200));
    }

    #[test]
    fn cuenta_que_esta_haciendo_y_lee_el_final() {
        let uso = |nombre: &str, entrada: Value| {
            que_hace(&json!({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "name": nombre, "input": entrada}]}}))
        };
        assert_eq!(uso("mcp__mercado__get_stock_news", json!({"code": "NVDA.US"})).unwrap(), "Leyendo noticias de NVDA");
        assert_eq!(uso("mcp__mercado__read_file", json!({})), None);
        assert!(que_hace(&json!({"type": "system"})).is_none());

        let trajo = |contenido: Value, error: bool| {
            consultas_buenas(&json!({"type": "user", "message": {"content": [
                {"type": "tool_result", "is_error": error, "content": contenido}]}}))
        };
        assert_eq!(trajo(json!(r#"{"result":"{\"ok\": true, \"symbol\": \"NVDA\"}"}"#), false), 1);
        assert_eq!(trajo(json!([{"type": "text", "text": "{\"ok\": true}"}]), false), 1);
        assert_eq!(trajo(json!("{\"ok\": false}"), false), 0);
        assert_eq!(trajo(json!("Permission denied"), true), 0);
        assert_eq!(trajo(json!("Structured output provided successfully"), false), 0);

        let bien = json!({"structured_output": {"resumen": "ok", "planes": [{"simbolo": "INTC", "accion": "esperar",
            "precio": 50, "entrada_max": null, "stop": 45, "objetivo": 60, "monto_usd": 0, "tesis": "", "invalida": "",
            "riesgos": "", "confianza": "baja"}]}});
        assert_eq!(interpretar(&bien).unwrap().planes[0].accion, Accion::Esperar);
        assert!(interpretar(&json!({"result": "sin crédito"})).err().unwrap().to_string().contains("sin crédito"));
    }

    #[test]
    fn manda_solo_lo_necesario() {
        let texto = cartera(&Datos::default()).to_string();
        assert_eq!(serde_json::from_str::<Value>(&texto).unwrap().as_object().unwrap().len(), 4);
    }
}
