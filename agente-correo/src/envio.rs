use crate::config::{Config, casa};
use crate::correo::Evento;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

/// Igual que `MAX_MAIL_EVENTS` en la app.
const TANDA: usize = 5;
/// La app admite 30 pedidos por minuto, y Telegram un mensaje por segundo.
const PAUSA: Duration = Duration::from_secs(5);

/// Lo que ya se mandó. Perderlo no duplica nada: la app también lo sabe.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Estado {
    pub enviados: HashSet<String>,
    /// Tamaño y fecha de cada buzón ya leído, para no releer 200 MB por nada.
    pub firmas: HashMap<String, String>,
    /// Quedó algo que la app no pudo preguntar: hay que volver a llamarla.
    pub sin_preguntar: bool,
}

#[derive(Deserialize)]
struct Respuesta {
    results: Vec<Resultado>,
}

#[derive(Deserialize)]
struct Resultado {
    external_id: String,
    status: String,
}

fn ruta() -> Result<PathBuf> {
    Ok(casa()?.join(".local/state/plata-correo/estado.json"))
}

impl Estado {
    pub fn leer() -> Result<Self> {
        let ruta = ruta()?;
        match std::fs::read(&ruta) {
            Ok(datos) => serde_json::from_slice(&datos).with_context(|| format!("{} está roto", ruta.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e).with_context(|| format!("no pude leer {}", ruta.display())),
        }
    }

    pub fn guardar(&self) -> Result<()> {
        let ruta = ruta()?;
        let carpeta = ruta.parent().context("ruta sin carpeta")?;
        std::fs::create_dir_all(carpeta)?;
        // Escribir y renombrar: un corte no deja el archivo por la mitad.
        let mut nuevo = tempfile::NamedTempFile::new_in(carpeta)?;
        nuevo.write_all(&serde_json::to_vec(self)?)?;
        nuevo.persist(&ruta)?;
        Ok(())
    }
}

pub fn mandar(config: &Config, estado: &mut Estado, eventos: &[Evento]) -> Result<()> {
    let agente: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(90)))
        .http_status_as_error(false)
        // Un redirect llevaría el secreto a otro lado.
        .max_redirects(0)
        .build()
        .into();

    let mut tandas: Vec<&[Evento]> = eventos.chunks(TANDA).collect();
    if tandas.is_empty() && estado.sin_preguntar {
        tandas.push(&[]);
    }
    for (i, tanda) in tandas.iter().enumerate() {
        if i > 0 {
            std::thread::sleep(PAUSA);
        }
        let mut r = agente
            .post(&config.url)
            .header("Authorization", format!("Bearer {}", config.secreto))
            .send_json(serde_json::json!({ "events": tanda }))
            .context("no pude llegar a la app")?;
        if r.status() != 200 {
            bail!("la app respondió {}: {}", r.status(), r.body_mut().read_to_string().unwrap_or_default());
        }
        let respuesta: Respuesta = r.body_mut().read_json().context("la app contestó algo raro")?;
        estado.sin_preguntar = respuesta.results.iter().any(|x| x.status == "pending");
        for x in respuesta.results {
            println!("{:<10} {}", x.status, x.external_id);
            estado.enviados.insert(x.external_id);
        }
        estado.guardar()?;
    }
    Ok(())
}
