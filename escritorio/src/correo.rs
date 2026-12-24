//! El panel del correo. No lee correos: maneja el agente que ya existe
//! (`plata-correo` y su timer de systemd) y muestra lo que él dice.

use anyhow::{Context, Result, bail};
use serde::Serialize;
use std::process::Command;

const SERVICIO: &str = "plata-correo.service";
const TIMER: &str = "plata-correo.timer";

#[derive(Serialize)]
pub struct Estado {
    activo: bool,
    /// Segundos desde 1970 de la última revisión; null si no hubo desde que prendiste la laptop.
    ultima: Option<i64>,
    ultima_ok: bool,
    mandados: usize,
    avisos: Vec<String>,
}

fn casa() -> Result<std::path::PathBuf> {
    std::env::home_dir().context("no encuentro tu carpeta personal")
}

fn correr(comando: &mut Command) -> Result<String> {
    let salida = comando.output().with_context(|| format!("no pude ejecutar {:?}", comando.get_program()))?;
    if !salida.status.success() {
        let error = String::from_utf8_lossy(&salida.stderr);
        bail!("{}", error.lines().find(|l| !l.trim().is_empty()).unwrap_or("El comando falló sin decir por qué."));
    }
    Ok(String::from_utf8_lossy(&salida.stdout).into_owned())
}

fn systemctl(args: &[&str]) -> Result<String> {
    correr(Command::new("systemctl").arg("--user").args(args))
}

fn valor<'a>(propiedades: &'a str, nombre: &str) -> &'a str {
    propiedades.lines().find_map(|l| l.strip_prefix(nombre)?.strip_prefix('=')).unwrap_or("")
}

pub fn estado() -> Result<Estado> {
    let timer = systemctl(&["show", TIMER, "-p", "ActiveState,LoadState"])?;
    if valor(&timer, "LoadState") != "loaded" {
        bail!("El agente del correo no está instalado en esta laptop.");
    }
    let servicio = systemctl(&["show", SERVICIO, "--timestamp=unix", "-p", "Result,ExecMainExitTimestamp"])?;

    let enviados = std::fs::read(casa()?.join(".local/state/plata-correo/estado.json"))
        .ok()
        .and_then(|datos| serde_json::from_slice::<serde_json::Value>(&datos).ok())
        .and_then(|estado| Some(estado.get("enviados")?.as_array()?.len()));

    // journalctl sale con 1 cuando no hay nada que coincida: no es un error.
    let registro = Command::new("journalctl")
        .args(["--user", "-u", SERVICIO, "--since", "-1day", "-o", "cat", "-n", "500", "--no-pager"])
        .output()
        .context("no pude leer el registro del agente")?;
    Ok(Estado {
        activo: valor(&timer, "ActiveState") == "active",
        ultima: valor(&servicio, "ExecMainExitTimestamp").strip_prefix('@').and_then(|s| s.parse().ok()),
        ultima_ok: valor(&servicio, "Result") == "success",
        mandados: enviados.unwrap_or(0),
        avisos: avisos(&String::from_utf8_lossy(&registro.stdout)),
    })
}

/// Los problemas distintos, del más nuevo al más viejo: el agente repite cada uno cada 5 minutos.
fn avisos(registro: &str) -> Vec<String> {
    let mut vistos: Vec<String> = vec![];
    for linea in registro.lines().rev() {
        let Some(texto) = linea.strip_prefix("⚠ ").or_else(|| linea.strip_prefix("Error: ")) else { continue };
        if !vistos.iter().any(|v| v == texto) {
            vistos.push(texto.to_string());
        }
    }
    vistos.truncate(5);
    vistos
}

pub fn pendientes() -> Result<serde_json::Value> {
    let salida = correr(Command::new(casa()?.join(".local/bin/plata-correo")).args(["revisar", "--json"]))?;
    serde_json::from_str(&salida).context("el agente contestó algo que no entiendo")
}

/// Usa el servicio y no el binario: systemd no deja correr dos a la vez.
pub fn sync() -> Result<()> {
    systemctl(&["start", SERVICIO]).map(drop).context("La revisión falló")
}

pub fn pausar(pausa: bool) -> Result<()> {
    systemctl(&[if pausa { "disable" } else { "enable" }, "--now", TIMER]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avisos_sin_repetir_y_sin_ruido() {
        let registro = "Starting plata-correo\n⚠ INBOX: monto raro\nFinished\nError: sin red\n⚠ INBOX: monto raro\n";
        assert_eq!(avisos(registro), ["INBOX: monto raro", "sin red"]);
    }

    #[test]
    fn lee_propiedades() {
        assert_eq!(valor("Result=success\nExecMainExitTimestamp=@17\n", "ExecMainExitTimestamp"), "@17");
        assert_eq!(valor("", "Result"), "");
    }
}
