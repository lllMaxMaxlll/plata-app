//! Los secretos de la app, cifrados con el PIN: la clave de la base local y la
//! sesión de la nube.
//!
//! La clave sale del PIN **y** de un secreto al azar que vive en el llavero de
//! GNOME. Un PIN de seis cifras solo se prueba entero en horas; sin el llavero,
//! una copia del archivo no sirve para nada.

use anyhow::{Context, Result, anyhow, bail};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::PathBuf;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

pub const INTENTOS: u32 = 5;
const LARGO: std::ops::RangeInclusive<usize> = 6..=12;

type Clave = Zeroizing<[u8; 32]>;

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Secretos {
    /// Con la que está cifrada la base. Es al azar: cambiar el PIN no obliga a recifrarla.
    pub clave_base: [u8; 32],
    /// La sesión de Supabase. Cada uso la reemplaza por otra.
    pub refresco: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Archivo {
    sal: [u8; 16],
    nonce: [u8; 24],
    datos: Vec<u8>,
    fallidos: u32,
}

pub struct Boveda {
    ruta: PathBuf,
}

/// La bóveda abierta: con esto se vuelve a guardar sin pedir el PIN.
pub struct Abierta {
    clave: Clave,
    sal: [u8; 16],
    pub secretos: Secretos,
}

pub enum Intento {
    Bien(Abierta),
    /// Cuántos intentos quedan. Con cero, la bóveda ya se borró.
    Mal(u32),
}

pub fn validar(pin: &str) -> Result<()> {
    if !LARGO.contains(&pin.len()) || !pin.bytes().all(|b| b.is_ascii_digit()) {
        bail!("El PIN tiene que tener entre 6 y 12 números.");
    }
    // 111111, 123456 y 987654 son lo primero que prueba cualquiera.
    let pasos: Vec<i16> = pin.as_bytes().windows(2).map(|p| p[1] as i16 - p[0] as i16).collect();
    if [0, 1, -1].iter().any(|paso| pasos.iter().all(|p| p == paso)) {
        bail!("Ese PIN es muy fácil de adivinar.");
    }
    Ok(())
}

fn derivar(pin: &str, llavero: &[u8], sal: &[u8; 16]) -> Result<Clave> {
    let parametros = Params::new(64 * 1024, 3, 1, Some(32)).map_err(|e| anyhow!("{e}"))?;
    let argon = Argon2::new_with_secret(llavero, Algorithm::Argon2id, Version::V0x13, parametros)
        .map_err(|e| anyhow!("{e}"))?;
    let mut clave = Zeroizing::new([0; 32]);
    argon.hash_password_into(pin.as_bytes(), sal, &mut *clave).map_err(|e| anyhow!("{e}"))?;
    Ok(clave)
}

impl Boveda {
    pub fn en(carpeta: PathBuf) -> Self {
        Self { ruta: carpeta.join("secretos.json") }
    }

    pub fn existe(&self) -> bool {
        self.ruta.exists()
    }

    pub fn crear(&self, pin: &str, llavero: &[u8]) -> Result<Abierta> {
        validar(pin)?;
        let sal: [u8; 16] = rand::random();
        let abierta = Abierta { clave: derivar(pin, llavero, &sal)?, sal, secretos: Secretos { clave_base: rand::random(), refresco: None } };
        self.cifrar(&abierta)?;
        Ok(abierta)
    }

    pub fn abrir(&self, pin: &str, llavero: &[u8]) -> Result<Intento> {
        let crudo = std::fs::read(&self.ruta).context("no pude leer la sesión guardada")?;
        let mut archivo: Archivo = serde_json::from_slice(&crudo).context("la sesión guardada está rota")?;

        // Se anota antes de probar: cerrar la app a mitad de camino no regala intentos.
        archivo.fallidos += 1;
        if archivo.fallidos > INTENTOS {
            self.borrar()?;
            return Ok(Intento::Mal(0));
        }
        self.escribir(&archivo)?;

        let clave = derivar(pin, llavero, &archivo.sal)?;
        let cifrador = XChaCha20Poly1305::new((&*clave).into());
        match cifrador.decrypt(&XNonce::from(archivo.nonce), archivo.datos.as_slice()) {
            Ok(claro) => {
                archivo.fallidos = 0;
                self.escribir(&archivo)?;
                let claro = Zeroizing::new(claro);
                Ok(Intento::Bien(Abierta { clave, sal: archivo.sal, secretos: serde_json::from_slice(&claro)? }))
            }
            Err(_) => {
                let quedan = INTENTOS - archivo.fallidos;
                if quedan == 0 {
                    self.borrar()?;
                }
                Ok(Intento::Mal(quedan))
            }
        }
    }

    /// No la vuelve a crear: una sincronización que termina después de borrarla no la revive.
    pub fn guardar(&self, abierta: &Abierta) -> Result<()> {
        if !self.existe() {
            bail!("la sesión ya se borró");
        }
        self.cifrar(abierta)
    }

    fn cifrar(&self, abierta: &Abierta) -> Result<()> {
        let nonce: [u8; 24] = rand::random();
        let claro = Zeroizing::new(serde_json::to_vec(&abierta.secretos)?);
        let datos = XChaCha20Poly1305::new((&*abierta.clave).into())
            .encrypt(&XNonce::from(nonce), claro.as_slice())
            .map_err(|_| anyhow!("no pude cifrar la sesión"))?;
        self.escribir(&Archivo { sal: abierta.sal, nonce, datos, fallidos: 0 })
    }

    pub fn borrar(&self) -> Result<()> {
        match std::fs::remove_file(&self.ruta) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).context("no pude borrar la sesión"),
            _ => Ok(()),
        }
    }

    /// Escribir y renombrar: un corte no deja el archivo por la mitad. `tempfile` lo crea en 0600.
    fn escribir(&self, archivo: &Archivo) -> Result<()> {
        let carpeta = self.ruta.parent().context("ruta sin carpeta")?;
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(carpeta)?;
        let mut nuevo = tempfile::NamedTempFile::new_in(carpeta)?;
        nuevo.write_all(&serde_json::to_vec(archivo)?)?;
        nuevo.persist(&self.ruta)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LLAVERO: &[u8] = &[7; 32];

    fn nueva() -> (tempfile::TempDir, Boveda) {
        let carpeta = tempfile::tempdir().unwrap();
        let boveda = Boveda::en(carpeta.path().join("en-mano"));
        (carpeta, boveda)
    }

    #[test]
    fn guarda_cifrado_y_vuelve_a_abrir() {
        use std::os::unix::fs::PermissionsExt;
        let (_c, b) = nueva();
        let mut abierta = b.crear("280491", LLAVERO).unwrap();
        abierta.secretos.refresco = Some("secreto".into());
        let clave = abierta.secretos.clave_base;
        b.guardar(&abierta).unwrap();

        let crudo = std::fs::read(&b.ruta).unwrap();
        let archivo: Archivo = serde_json::from_slice(&crudo).unwrap();
        assert!(!archivo.datos.windows(7).any(|v| v == b"secreto"));
        assert_eq!(std::fs::metadata(&b.ruta).unwrap().permissions().mode() & 0o777, 0o600);
        let Intento::Bien(otra) = b.abrir("280491", LLAVERO).unwrap() else { panic!("no abrió") };
        assert_eq!(otra.secretos.refresco.as_deref(), Some("secreto"));
        assert_eq!(otra.secretos.clave_base, clave);
    }

    #[test]
    fn sin_el_llavero_no_abre() {
        let (_c, b) = nueva();
        b.crear("280491", LLAVERO).unwrap();
        assert!(matches!(b.abrir("280491", &[8; 32]).unwrap(), Intento::Mal(4)));
    }

    #[test]
    fn acertar_reinicia_la_cuenta_y_cinco_fallos_borran() {
        let (_c, b) = nueva();
        b.crear("280491", LLAVERO).unwrap();
        assert!(matches!(b.abrir("999111", LLAVERO).unwrap(), Intento::Mal(4)));
        assert!(matches!(b.abrir("280491", LLAVERO).unwrap(), Intento::Bien(_)));
        for quedan in (0..INTENTOS).rev() {
            assert!(matches!(b.abrir("999111", LLAVERO).unwrap(), Intento::Mal(q) if q == quedan));
        }
        assert!(!b.existe());
    }

    #[test]
    fn rechaza_pines_malos() {
        for malo in ["12345", "111111", "123456", "987654", "12a456", "1234567890123", ""] {
            assert!(validar(malo).is_err(), "{malo}");
        }
        validar("280491").unwrap();
    }
}
