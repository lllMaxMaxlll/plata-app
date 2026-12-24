//! Lee de Thunderbird los avisos de pago (ARQ, Uber, BusPlus, BBVA) y los manda
//! a PLATA. No toca los correos ni la base: el que registra o pregunta es
//! `/api/mail`, que además descarta lo repetido.

mod config;
mod correo;
mod envio;
mod mbox;

use anyhow::{Context, Result, bail};
use chrono::Local;
use config::Config;
use correo::{Evento, Lectura};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

const AYUDA: &str = "plata-correo revisar   muestra lo que falta mandar, sin mandar nada
plata-correo sync      manda lo que falta

Opciones: --config RUTA (default: ~/.config/plata-correo/config.toml)
          --json        con revisar, la lista para otro programa";

/// Un buzón tocado hace menos que esto puede tener un correo a medio escribir.
const REPOSO: Duration = Duration::from_secs(15);

fn main() -> Result<()> {
    let mut comando = None;
    let mut ruta: Option<PathBuf> = None;
    let mut json = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--config" => ruta = Some(args.next().context("falta la ruta de --config")?.into()),
            "--json" => json = true,
            "revisar" | "sync" if comando.is_none() => comando = Some(arg),
            _ => bail!("no entiendo “{arg}”\n\n{AYUDA}"),
        }
    }
    let Some(comando) = comando else {
        println!("{AYUDA}");
        return Ok(());
    };

    let config = Config::leer(ruta)?;
    let mut estado = envio::Estado::leer()?;
    // `revisar` no se saltea buzones: tiene que mostrar siempre todo lo que falta.
    let saltear = comando == "sync";
    let (nuevos, firmas) = juntar(&config, &estado, saltear)?;

    if comando == "revisar" {
        if json {
            println!("{}", serde_json::to_string(&nuevos)?);
        } else {
            mostrar(&nuevos);
        }
        return Ok(());
    }
    envio::mandar(&config, &mut estado, &nuevos)?;
    // Recién ahora: si algo falló, la próxima corrida relee los buzones.
    estado.firmas.extend(firmas);
    estado.guardar()
}

type Firmas = HashMap<String, String>;

fn juntar(config: &Config, estado: &envio::Estado, saltear: bool) -> Result<(Vec<Evento>, Firmas)> {
    let mut eventos: BTreeMap<String, Evento> = BTreeMap::new();
    let mut firmas = Firmas::new();

    for buzon in &config.buzones {
        let ruta = config.perfil.join(&buzon.ruta);
        let datos = std::fs::metadata(&ruta).with_context(|| format!("no encuentro {}", ruta.display()))?;
        let modificado = datos.modified()?;
        let quieto = SystemTime::now().duration_since(modificado).unwrap_or_default() >= REPOSO;
        let firma = format!("{}-{:?}", datos.len(), modificado);
        if saltear && (!quieto || estado.firmas.get(&buzon.ruta) == Some(&firma)) {
            continue;
        }

        let mut dudas = false;
        mbox::recorrer(&ruta, correo::interesa, |crudo| {
            match correo::leer(crudo, buzon.autenticador, config) {
                Lectura::Evento(e) => {
                    // El mismo correo suele estar en INBOX y en su carpeta. Si
                    // un recibo se corrigió, vale el último.
                    let viejo = eventos.get(&e.external_id);
                    if !estado.enviados.contains(&e.external_id)
                        && viejo.is_none_or(|v| v.occurred_at < e.occurred_at)
                    {
                        eventos.insert(e.external_id.clone(), e);
                    }
                }
                Lectura::Nada => {}
                Lectura::Duda(motivo) => {
                    dudas = true;
                    eprintln!("⚠ {}: {motivo}", buzon.ruta);
                }
            }
        })?;
        // Con dudas no se firma: así el aviso se repite en el journal.
        if quieto && !dudas {
            firmas.insert(buzon.ruta.clone(), firma);
        }
    }

    let mut lista: Vec<_> = eventos.into_values().collect();
    lista.sort_by_key(|e| e.occurred_at);
    Ok((lista, firmas))
}

fn mostrar(eventos: &[Evento]) {
    for e in eventos {
        println!(
            "{}  {:<8} {:>14.2} {}  {:<12} {}",
            e.occurred_at.with_timezone(&Local).format("%d/%m %H:%M"),
            e.source,
            e.amount,
            e.currency,
            match (e.kind, e.account.is_empty()) {
                ("expense", false) => "se registra",
                _ => "pregunta",
            },
            if e.note.is_empty() { &e.account } else { &e.note },
        );
    }
    println!("\n{} movimientos sin mandar", eventos.len());
}
