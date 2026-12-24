use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Local, NaiveDate, TimeZone, Utc};
use serde::Deserialize;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// La URL completa de `/api/mail`.
    pub url: String,
    /// El mismo valor que `MAIL_INGEST_SECRET` en el Worker.
    pub secreto: String,
    pub perfil: PathBuf,
    /// Los correos anteriores a este día se ignoran.
    pub desde: NaiveDate,
    /// Tu nombre completo: distingue un envío a otra cuenta tuya de uno a otra persona.
    pub titular: String,
    /// Los nombres de tus cuentas en la app.
    pub cuentas: Cuentas,
    /// CVU de ARQ: una transferencia de BBVA hacia acá es plata que entra a ARQ.
    pub cvu_arq: String,
    /// Cargo de servicio de BusPlus, que no figura en el pasaje.
    pub cargo_busplus: f64,
    #[serde(rename = "buzon")]
    pub buzones: Vec<Buzon>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cuentas {
    pub arq_ars: String,
    pub arq_usd: String,
    pub bbva: String,
    pub busplus: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Buzon {
    /// Relativa al perfil.
    pub ruta: String,
    pub autenticador: Autenticador,
}

/// Quién recibió el correo, y por lo tanto en qué encabezado se puede confiar.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Autenticador {
    Gmail,
    Icloud,
}

impl Config {
    pub fn leer(ruta: Option<PathBuf>) -> Result<Self> {
        let ruta = match ruta {
            Some(r) => r,
            None => casa()?.join(".config/plata-correo/config.toml"),
        };
        let texto = std::fs::read_to_string(&ruta).with_context(|| format!("no pude leer {}", ruta.display()))?;
        let modo = std::fs::metadata(&ruta)?.permissions().mode();
        ensure!(modo & 0o077 == 0, "{} tiene un secreto: hacele chmod 600", ruta.display());
        let config: Config = toml::from_str(&texto).with_context(|| format!("en {}", ruta.display()))?;
        ensure!(
            config.url.starts_with("https://") || config.url.starts_with("http://127.0.0.1"),
            "la url tiene que ser https: lleva el secreto"
        );
        Ok(config)
    }

    pub fn inicio(&self) -> DateTime<Utc> {
        let medianoche = self.desde.and_hms_opt(0, 0, 0).expect("la medianoche existe");
        Local.from_local_datetime(&medianoche).earliest().map_or_else(|| medianoche.and_utc(), |d| d.to_utc())
    }
}

pub fn casa() -> Result<PathBuf> {
    std::env::home_dir().context("no sé cuál es tu carpeta personal")
}
