use anyhow::{Context, Result};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

/// Recorre un mbox de a un correo, sin cargarlo entero (INBOX pesa 200 MB).
///
/// `interesa` ve sólo los encabezados y decide si vale la pena juntar el cuerpo.
/// Se lee en vez de mapear a memoria porque Thunderbird puede achicar el archivo
/// mientras tanto, y con un mmap eso mata el proceso.
pub fn recorrer(ruta: &Path, interesa: fn(&[u8]) -> bool, mut cada: impl FnMut(&[u8])) -> Result<()> {
    let archivo = File::open(ruta).with_context(|| format!("no pude abrir {}", ruta.display()))?;
    let mut lector = BufReader::with_capacity(1 << 20, archivo);
    let mut correo: Vec<u8> = Vec::new();
    let mut linea: Vec<u8> = Vec::new();
    let mut en_encabezados = false;
    let mut juntando = false;
    let mut previa_vacia = true;

    loop {
        linea.clear();
        let fin = lector.read_until(b'\n', &mut linea)? == 0;
        if fin || (previa_vacia && linea.starts_with(b"From ")) {
            if juntando && !correo.is_empty() {
                cada(&correo);
            }
            if fin {
                return Ok(());
            }
            correo.clear();
            en_encabezados = true;
            juntando = true;
            previa_vacia = false;
            continue;
        }
        previa_vacia = matches!(linea.as_slice(), b"\n" | b"\r\n");
        if juntando {
            correo.extend_from_slice(&linea);
        }
        if en_encabezados && previa_vacia {
            en_encabezados = false;
            juntando = juntando && interesa(&correo);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn separa_correos_y_descarta_los_que_no_interesan() {
        let mut f = tempfile::NamedTempFile::new().unwrap();
        f.write_all(b"From - Mon\nA: si\n\nuno\nFrom aca no corta\n\nFrom - Tue\nA: no\n\ndos\n\nFrom - Wed\r\nA: si\r\n\r\ntres\r\n")
            .unwrap();
        let mut vistos = vec![];
        recorrer(f.path(), |h| h.starts_with(b"A: si"), |c| vistos.push(String::from_utf8_lossy(c).into_owned())).unwrap();
        assert_eq!(vistos.len(), 2);
        assert!(vistos[0].contains("From aca no corta"));
        assert!(vistos[1].contains("tres"));
    }
}
