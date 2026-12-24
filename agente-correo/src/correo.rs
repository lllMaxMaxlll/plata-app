//! De un correo crudo a un movimiento.

use crate::config::{Autenticador, Config};
use chrono::{DateTime, Utc};
use mail_parser::{Message, MessageParser, MimeHeaders};
use regex::Regex;
use serde::Serialize;
use std::io::Write;
use std::process::Command;
use std::sync::LazyLock;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Evento {
    pub external_id: String,
    pub source: &'static str,
    /// `transfer`, `expense` o `income`, como los espera `/api/mail`.
    pub kind: &'static str,
    pub amount: f64,
    pub currency: &'static str,
    pub occurred_at: DateTime<Utc>,
    pub note: String,
    pub account: String,
    pub category: &'static str,
}

#[derive(Debug)]
pub enum Lectura {
    Evento(Evento),
    /// No es un movimiento: publicidad, un viaje de $0, algo viejo.
    Nada,
    /// Debería serlo y no se pudo leer: hay que mirarlo.
    Duda(String),
}

/// Remitente exacto y dominio que tiene que haber pasado DMARC.
const REMITENTES: &[(&str, &str)] = &[
    ("no-reply@arqfinance.com", "arqfinance.com"),
    ("noreply@uber.com", "uber.com"),
    ("uberone@uber.com", "uber.com"),
    ("info@busplus.com.ar", "busplus.com.ar"),
    ("e-ticket@busplus.com.ar", "busplus.com.ar"),
    ("avisos@bbva.com.ar", "bbva.com.ar"),
];

macro_rules! re {
    ($nombre:ident, $patron:expr) => {
        static $nombre: LazyLock<Regex> = LazyLock::new(|| Regex::new($patron).expect("regex fija"));
    };
}
re!(ARQ, r"^You sent ([\d.,]+) (\S+) to (.+)$");
re!(UBER_ASUNTO, r"(?i)\b(trip with uber|viaje .*con uber|viaje .*de uber)\b");
re!(UBER_TOTAL, r"\bTotal\s+(ARS|US\$|\$)\s*([\d.,]+)");
re!(UBER_PAGO, r"\b(?:Payments|Pagos)\s+(.+?)\s+(?:ARS|US\$|\$)");
re!(UBER_VIAJE, r"\b(\d{1,2} \p{L}+,? \d{4})\s*,?\s*(\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)");
re!(UBER_ONE, r"Total cobrado\s+([\d.,]+)\s+ARS\s+Forma de pago\s+(.+?)\s+V[áa]lido");
re!(BUS_TOTAL, r"IMPORTE TOTAL\s+([\d.,]+)");
re!(BUS_PUNTA, r"(?m)^\s*(?:Origen|DESTINO)\s*\n\s*(.+?)(?:\s+-\s+.*)?$");
re!(BBVA_DESTINO, r"C[BV]U destino\s+(\d+)");
re!(BBVA_EXTRACCION, r"Monto\s+\$\s*([\d.,]+)");
re!(BBVA_IMPORTE, r"Importe\s+(ARS|USD)\s+([\d.,]+)");

/// Filtro barato sobre los encabezados crudos, antes de interpretar nada.
pub fn interesa(encabezados: &[u8]) -> bool {
    let texto = String::from_utf8_lossy(encabezados).to_lowercase();
    REMITENTES.iter().any(|(r, _)| texto.contains(r))
}

pub fn leer(crudo: &[u8], autenticador: Autenticador, config: &Config) -> Lectura {
    let Some(m) = MessageParser::default().parse(crudo) else {
        return Lectura::Duda("un correo que no se puede interpretar".into());
    };
    let de = m.from().and_then(|f| f.first()).and_then(|a| a.address()).unwrap_or_default().to_lowercase();
    let Some((_, dominio)) = REMITENTES.iter().find(|(r, _)| *r == de) else {
        return Lectura::Nada;
    };
    // BBVA fecha algunos avisos en un formato propio: ahí vale cuándo llegó.
    let recibido = || m.received().and_then(|r| r.date());
    let Some(fecha) = m.date().copied().or_else(recibido).and_then(|d| DateTime::from_timestamp(d.to_timestamp(), 0)) else {
        return Lectura::Duda(format!("un correo de {de} sin fecha"));
    };
    if fecha < config.inicio() {
        return Lectura::Nada;
    }

    let asunto = limpio(m.subject().unwrap_or_default());
    let correo = Correo { m: &m, asunto: &asunto, fecha, config };
    let lectura = match de.as_str() {
        "no-reply@arqfinance.com" => correo.arq(),
        "noreply@uber.com" => correo.uber(),
        "uberone@uber.com" => correo.uber_one(),
        "avisos@bbva.com.ar" => correo.bbva(),
        _ => correo.busplus(),
    };
    // El remitente se puede inventar: sólo vale si DMARC lo confirma.
    if !matches!(lectura, Lectura::Nada) && !autentico(&m, autenticador, dominio) {
        return Lectura::Duda(format!("“{asunto}” dice ser de {de} pero no pasó DMARC: no lo uso"));
    }
    lectura
}

/// ¿El servidor que recibió el correo verificó el dominio?
///
/// Sólo cuenta el primer encabezado del servidor propio: los servidores agregan
/// arriba, así que uno falsificado por el remitente queda siempre más abajo.
fn autentico(m: &Message, autenticador: Autenticador, dominio: &str) -> bool {
    let servidor = match autenticador {
        Autenticador::Gmail => "mx.google.com",
        Autenticador::Icloud => "dmarc.icloud.com",
    };
    m.headers_raw()
        .filter(|(nombre, _)| nombre.eq_ignore_ascii_case("Authentication-Results"))
        .map(|(_, valor)| limpio(valor).to_lowercase())
        .find(|v| v.split(';').next().is_some_and(|s| s.trim() == servidor))
        .is_some_and(|v| {
            v.split(';').any(|parte| {
                let palabras: Vec<_> = parte.split_whitespace().collect();
                palabras.first() == Some(&"dmarc=pass")
                    && palabras.iter().any(|p| p.strip_prefix("header.from=") == Some(dominio))
            })
        })
}

struct Correo<'a> {
    m: &'a Message<'a>,
    asunto: &'a str,
    fecha: DateTime<Utc>,
    config: &'a Config,
}

impl Correo<'_> {
    fn duda(&self, que: &str) -> Lectura {
        Lectura::Duda(format!("“{}” ({}): {que}", self.asunto, self.fecha.format("%d/%m/%Y")))
    }

    fn id(&self) -> Option<String> {
        self.m.message_id().map(str::to_owned)
    }

    fn texto(&self) -> String {
        // Un espacio antes de cada etiqueta: si no, las celdas contiguas de una
        // tabla quedan pegadas ("TotalARS").
        let html = self.m.body_html(0).unwrap_or_default().replace('<', " <");
        limpio(&mail_parser::decoders::html::html_to_text(&html))
    }

    fn arq(&self) -> Lectura {
        let Some(c) = ARQ.captures(self.asunto) else { return Lectura::Nada };
        let (Some(amount), Some(id)) = (importe(&c[1]), self.id()) else {
            return self.duda("no entiendo el importe");
        };
        let (currency, account) = match &c[2] {
            "ARS" => ("ARS", &self.config.cuentas.arq_ars),
            "USD" | "USDc" | "USDs" => ("USD", &self.config.cuentas.arq_usd),
            otra => return self.duda(&format!("moneda {otra}")),
        };
        let propio = es_titular(&c[3], &self.config.titular);
        Lectura::Evento(Evento {
            external_id: id,
            source: "arq",
            kind: "transfer",
            amount,
            currency,
            occurred_at: self.fecha,
            note: if propio { String::new() } else { format!("A {}", titulo(&c[3])) },
            account: account.clone(),
            category: "",
        })
    }

    fn uber(&self) -> Lectura {
        if !UBER_ASUNTO.is_match(self.asunto) {
            return Lectura::Nada;
        }
        let texto = self.texto();
        let Some(total) = UBER_TOTAL.captures(&texto) else { return self.duda("no encuentro el total") };
        let Some(amount) = importe(&total[2]) else { return self.duda("no entiendo el total") };
        if amount == 0.0 {
            return Lectura::Nada; // cancelado sin cargo
        }
        // Uber manda otro recibo si el viaje se corrige: la clave es el viaje.
        let Some(id) = UBER_VIAJE.captures(&texto).map(|v| format!("uber:{} {}", &v[1], &v[2])).or_else(|| self.id())
        else {
            return self.duda("no tiene identificador");
        };
        Lectura::Evento(Evento {
            external_id: id,
            source: "uber",
            kind: "expense",
            amount,
            currency: if &total[1] == "US$" { "USD" } else { "ARS" },
            occurred_at: self.fecha,
            note: "Uber".into(),
            account: UBER_PAGO.captures(&texto).map(|p| p[1].to_owned()).unwrap_or_default(),
            category: "Transporte",
        })
    }

    fn uber_one(&self) -> Lectura {
        if !self.asunto.to_lowercase().contains("pago de uber one") {
            return Lectura::Nada;
        }
        let texto = self.texto();
        let Some(c) = UBER_ONE.captures(&texto) else { return self.duda("no encuentro el total") };
        let (Some(amount), Some(id)) = (importe(&c[1]), self.id()) else {
            return self.duda("no entiendo el total");
        };
        if amount == 0.0 {
            return Lectura::Nada; // el mes de prueba
        }
        Lectura::Evento(Evento {
            external_id: id,
            source: "uber",
            kind: "expense",
            amount,
            currency: "ARS",
            occurred_at: self.fecha,
            note: "Uber One".into(),
            account: c[2].to_owned(),
            category: "Suscripciones",
        })
    }

    fn busplus(&self) -> Lectura {
        if self.asunto != "E-Ticket" {
            return Lectura::Nada;
        }
        let pasaje = self.m.attachments().find_map(|a| {
            let nombre = a.attachment_name()?;
            let numero = nombre.strip_prefix("E-ticket ")?.strip_suffix(".pdf")?;
            Some((numero.to_owned(), a.contents()))
        });
        let Some((numero, pdf)) = pasaje else { return self.duda("no trae el pasaje en PDF") };
        let texto = match pdf_a_texto(pdf) {
            Ok(t) => t,
            Err(e) => return self.duda(&format!("no pude leer el PDF: {e}")),
        };
        let totales: Option<Vec<f64>> = BUS_TOTAL.captures_iter(&texto).map(|c| importe(&c[1])).collect();
        let pasajes: f64 = totales.unwrap_or_default().iter().sum();
        if pasajes == 0.0 {
            return self.duda("no encuentro el importe en el PDF");
        }
        let puntas: Vec<_> = BUS_PUNTA.captures_iter(&texto).map(|c| titulo(&c[1])).collect();
        Lectura::Evento(Evento {
            external_id: format!("busplus:{numero}"),
            source: "busplus",
            kind: "expense",
            amount: (pasajes * (1.0 + self.config.cargo_busplus) * 100.0).round() / 100.0,
            currency: "ARS",
            occurred_at: self.fecha,
            note: match puntas.as_slice() {
                [origen, destino, ..] => format!("BusPlus {origen} → {destino}"),
                _ => "BusPlus".into(),
            },
            account: self.config.cuentas.busplus.clone(),
            category: "Transporte",
        })
    }

    fn bbva(&self) -> Lectura {
        if self.asunto.starts_with("AVISO DE EXTRACCION") {
            return self.extraccion();
        }
        // La acreditada se ignora: si viene de ARQ, ya la avisó ARQ. Y
        // “Realizaste una transferencia” es el mismo débito contado dos veces.
        if !self.asunto.contains("TRANSFERENCIA INMEDIATA DEBITADA") {
            return Lectura::Nada;
        }
        let texto = self.texto();
        let (Some(c), Some(d)) = (BBVA_IMPORTE.captures(&texto), BBVA_DESTINO.captures(&texto)) else {
            return self.duda("no encuentro el importe o el destino");
        };
        let (Some(amount), Some(id)) = (importe(&c[2]), self.id()) else {
            return self.duda("no entiendo el importe");
        };
        let a_arq = d[1] == self.config.cvu_arq;
        let cuentas = &self.config.cuentas;
        Lectura::Evento(Evento {
            external_id: id,
            source: "bbva",
            kind: if a_arq { "income" } else { "transfer" },
            amount,
            currency: if &c[1] == "USD" { "USD" } else { "ARS" },
            occurred_at: self.fecha,
            note: String::new(),
            account: if a_arq { cuentas.arq_ars.clone() } else { cuentas.bbva.clone() },
            category: "",
        })
    }
}

impl Correo<'_> {
    /// Efectivo del cajero: sale de BBVA y casi siempre va a la cuenta de efectivo.
    fn extraccion(&self) -> Lectura {
        let texto = self.texto();
        let monto = BBVA_EXTRACCION.captures(&texto).and_then(|c| importe(&c[1]));
        let (Some(amount), Some(id)) = (monto, self.id()) else { return self.duda("no encuentro el monto") };
        Lectura::Evento(Evento {
            external_id: id,
            source: "bbva",
            kind: "transfer",
            amount,
            currency: "ARS",
            occurred_at: self.fecha,
            note: "Extracción".into(),
            account: self.config.cuentas.bbva.clone(),
            category: "",
        })
    }
}

fn pdf_a_texto(pdf: &[u8]) -> anyhow::Result<String> {
    let mut archivo = tempfile::NamedTempFile::new()?;
    archivo.write_all(pdf)?;
    let salida = Command::new("pdftotext").arg("-layout").arg(archivo.path()).arg("-").output()?;
    anyhow::ensure!(salida.status.success(), "pdftotext falló");
    Ok(String::from_utf8_lossy(&salida.stdout).into_owned())
}

/// Un solo espacio entre palabras, sin los invisibles que rellenan los correos.
fn limpio(texto: &str) -> String {
    texto
        .chars()
        .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{034f}' | '\u{00ad}' | '\u{feff}'))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// "20,000", "5,112.00", "1.743.400,00" y "11500.00". Con los dos separadores,
/// el último es el decimal; con uno solo, tres cifras detrás son miles.
fn importe(texto: &str) -> Option<f64> {
    let texto = texto.trim_end_matches(['.', ',']);
    let ultimo = texto.rfind(['.', ',']);
    let (entero, decimal) = match ultimo {
        Some(i) => {
            let sep = &texto[i..=i];
            let cola = &texto[i + 1..];
            if cola.len() == 3 || texto.matches(sep).count() > 1 { (texto, "") } else { (&texto[..i], cola) }
        }
        None => (texto, ""),
    };
    if decimal.len() > 2 {
        return None;
    }
    let entero: String = entero.chars().filter(char::is_ascii_digit).collect();
    format!("{entero}.{decimal}0").parse().ok()
}

/// ¿El destinatario sos vos? Los bancos cortan y reordenan el nombre ("HERR
/// MAXIMILIAN"), así que cada palabra tiene que ser el comienzo de una tuya.
fn es_titular(nombre: &str, titular: &str) -> bool {
    let titular = titular.to_lowercase();
    let palabras: Vec<_> = nombre.split_whitespace().map(str::to_lowercase).collect();
    palabras.len() >= 2 && palabras.iter().all(|p| p.len() >= 3 && titular.split_whitespace().any(|t| t.starts_with(p.as_str())))
}

fn titulo(texto: &str) -> String {
    texto
        .split_whitespace()
        .map(|p| {
            let mut letras = p.chars();
            letras.next().map_or_else(String::new, |l| l.to_uppercase().chain(letras.flat_map(char::to_lowercase)).collect())
        })
        .collect::<Vec<String>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        toml::from_str(
            r#"
            url = "https://x/api/mail"
            secreto = "s"
            perfil = "/x"
            desde = "2026-12-09"
            titular = "Juana Ines Perez"
            cvu_arq = "0000000000000000000001"
            cargo_busplus = 0.05
            buzon = []
            cuentas = { arq_ars = "ARQ", arq_usd = "ARQ USD", bbva = "BBVA", busplus = "MP" }
            "#,
        )
        .unwrap()
    }

    fn correo(de: &str, auth: &str, asunto: &str, cuerpo: &str) -> Lectura {
        let crudo = format!(
            "Authentication-Results: {auth}\r\nFrom: X <{de}>\r\nSubject: {asunto}\r\nMessage-ID: <1@x>\r\n\
             Date: Tue, 22 Dec 2026 12:35:22 +0000\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{cuerpo}"
        );
        assert!(interesa(crudo.as_bytes()));
        leer(crudo.as_bytes(), Autenticador::Gmail, &config())
    }
    fn pasa(dominio: &str) -> String {
        format!("mx.google.com; spf=pass; dmarc=pass (p=REJECT) header.from={dominio}")
    }
    fn evento(l: Lectura) -> Evento {
        match l {
            Lectura::Evento(e) => e,
            otra => panic!("esperaba un evento: {otra:?}"),
        }
    }

    #[test]
    fn importes() {
        for (t, v) in [("20,000", 20000.0), ("5,112.00", 5112.0), ("1.743.400,00", 1743400.0), ("11500.00", 11500.0),
            ("5.254.905,09", 5254905.09), ("740,00", 740.0), ("1,250,000", 1250000.0), ("0.00", 0.0), ("12.5", 12.5)]
        {
            assert_eq!(importe(t), Some(v), "{t}");
        }
        assert_eq!(importe("1.23456"), None);
    }

    #[test]
    fn titular() {
        for n in ["Juana Ines Perez", "PEREZ JUAN", "PEREZ JUANA INES"] {
            assert!(es_titular(n, "Juana Ines Perez"), "{n}");
        }
        for n in ["Juana Gomez", "Juana", "Pedro Perez"] {
            assert!(!es_titular(n, "Juana Ines Perez"), "{n}");
        }
    }

    #[test]
    fn arq_propio_y_ajeno() {
        let e = evento(correo("no-reply@arqfinance.com", &pasa("arqfinance.com"), "You sent 20,000 ARS to Juana Ines Perez", ""));
        assert_eq!((e.kind, e.amount, e.note.as_str(), e.account.as_str()), ("transfer", 20000.0, "", "ARQ"));
        let e = evento(correo("no-reply@arqfinance.com", &pasa("arqfinance.com"), "You sent 600 ARS to PEDRO GOMEZ", ""));
        assert_eq!(e.note, "A Pedro Gomez");
    }

    #[test]
    fn un_remitente_falso_no_pasa() {
        let asunto = "You sent 20,000 ARS to Juana Ines Perez";
        for auth in [
            "mx.google.com; dmarc=fail header.from=arqfinance.com".to_owned(),
            pasa("malo.com"),
            pasa("arqfinance.com.malo.com"),
            "otro.com; dmarc=pass header.from=arqfinance.com".to_owned(),
            // El verdadero arriba, el falsificado abajo.
            format!("mx.google.com; dmarc=fail header.from=arqfinance.com\r\nAuthentication-Results: {}", pasa("arqfinance.com")),
        ] {
            assert!(matches!(correo("no-reply@arqfinance.com", &auth, asunto, ""), Lectura::Duda(_)), "{auth}");
        }
    }

    #[test]
    fn uber() {
        let cuerpo = |t: &str| format!("<p>12 Dec, 2026</p><p>5:37 pm</p><b>Total</b> <b>ARS {t}</b> Trip fare ARS 1.00 <i>Payments</i> <i>Mercado Pago</i> ARS {t}");
        let e = evento(correo("noreply@uber.com", &pasa("uber.com"), "Your Saturday evening trip with Uber", &cuerpo("12,050.00")));
        assert_eq!((e.amount, e.account.as_str(), e.external_id.as_str()), (12050.0, "Mercado Pago", "uber:12 Dec, 2026 5:37 pm"));
        assert!(matches!(correo("noreply@uber.com", &pasa("uber.com"), "Your Saturday evening trip with Uber", &cuerpo("0.00")), Lectura::Nada));
        assert!(matches!(correo("noreply@uber.com", &pasa("uber.com"), "Your Saturday evening trip with Uber", "hola"), Lectura::Duda(_)));
    }

    #[test]
    fn extraccion_con_fecha_propia() {
        let crudo = format!(
            "Received: by x with SMTP id a;\r\n Sat, 26 Dec 2026 13:45:16 -0800 (PST)\r\nAuthentication-Results: {}\r\n\
             From: avisos@bbva.com.ar\r\nSubject: AVISO DE EXTRACCION - 2026/12/26 18:45:13\r\nMessage-ID: <2@x>\r\n\
             Date: 26 Dec 26 18:45:13\r\nContent-Type: text/html\r\n\r\n<td>Monto</td><td>$    50.000,00</td>",
            pasa("bbva.com.ar")
        );
        let e = evento(leer(crudo.as_bytes(), Autenticador::Gmail, &config()));
        assert_eq!((e.kind, e.amount, e.account.as_str()), ("transfer", 50000.0, "BBVA"));
        assert_eq!(e.occurred_at.to_rfc3339(), "2026-12-26T21:45:16+00:00");
    }

    #[test]
    fn bbva_a_arq_es_un_ingreso() {
        let asunto = "Mensajes y Avisos por e-mail - AVISO TRANSFERENCIA INMEDIATA DEBITADA";
        let cuerpo = |cvu: &str| format!("<td>CVU destino</td><td>{cvu}</td><td>Importe</td><td>ARS 1.743.400,00</td>");
        let e = evento(correo("avisos@bbva.com.ar", &pasa("bbva.com.ar"), asunto, &cuerpo("0000000000000000000001")));
        assert_eq!((e.kind, e.account.as_str(), e.amount), ("income", "ARQ", 1743400.0));
        let e = evento(correo("avisos@bbva.com.ar", &pasa("bbva.com.ar"), asunto, &cuerpo("0000000000000000000002")));
        assert_eq!((e.kind, e.account.as_str()), ("transfer", "BBVA"));
    }
}
