//! La copia local, en SQLite cifrado (SQLCipher).
//!
//! Cada fila se guarda como llegó, en JSON: una columna nueva en la nube no
//! obliga a migrar acá. Son cientos de filas, y las cuentas se hacen en memoria.

use crate::planes::Plan;
use crate::plata::Datos;
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const TABLAS: [&str; 6] =
    ["accounts", "transactions", "categories", "due_items", "stock_trades", "user_settings"];

pub struct Base {
    conexion: Connection,
}

/// Lo que baja en una sincronización.
#[derive(Default)]
pub struct Bajada {
    pub tablas: HashMap<&'static str, Vec<Value>>,
    /// `None` si no se pudieron traer: quedan los últimos.
    pub precios: Option<HashMap<String, f64>>,
}

pub fn ruta(carpeta: &Path) -> PathBuf {
    carpeta.join("datos.db")
}

pub fn borrar(carpeta: &Path) -> Result<()> {
    for nombre in ["datos.db", "datos.db-journal", "datos.db-wal", "datos.db-shm"] {
        match std::fs::remove_file(carpeta.join(nombre)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e).context("no pude borrar los datos locales"),
            _ => {}
        }
    }
    Ok(())
}

impl Base {
    pub fn abrir(carpeta: &Path, clave: &[u8; 32]) -> Result<Self> {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(carpeta)?;
        let ruta = ruta(carpeta);
        // Crearlo antes: SQLite lo haría legible para los demás usuarios.
        std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(&ruta)?;

        let conexion = Connection::open(&ruta)?;
        let hexa: String = clave.iter().map(|b| format!("{b:02x}")).collect();
        conexion.pragma_update(None, "key", format!("x'{hexa}'"))?;
        conexion.busy_timeout(std::time::Duration::from_secs(5))?;
        conexion
            .execute_batch(
                "create table if not exists filas(
                   tabla text not null, orden integer not null, json text not null, primary key (tabla, orden)
                 ) without rowid;
                 create table if not exists planes(creado text primary key, json text not null) without rowid;
                 create table if not exists sueltos(clave text primary key, valor text not null) without rowid;",
            )
            .context("no pude abrir los datos locales")?;
        Ok(Self { conexion })
    }

    /// Reemplaza todo de una vez: si se corta, queda la copia anterior entera.
    pub fn guardar(&mut self, bajada: &Bajada, ahora: DateTime<Utc>) -> Result<()> {
        let cambio = self.conexion.transaction()?;
        for (tabla, filas) in &bajada.tablas {
            cambio.execute("delete from filas where tabla = ?1", [tabla])?;
            let mut insertar = cambio.prepare_cached("insert into filas values (?1, ?2, ?3)")?;
            for (orden, fila) in filas.iter().enumerate() {
                insertar.execute(params![tabla, orden as i64, fila.to_string()])?;
            }
        }
        let anotar = |clave: &str, valor: String| {
            cambio.execute("insert or replace into sueltos values (?1, ?2)", params![clave, valor])
        };
        anotar("sincronizado", ahora.to_rfc3339())?;
        if let Some(precios) = &bajada.precios {
            anotar("precios", serde_json::to_string(precios)?)?;
            anotar("precios_al", ahora.to_rfc3339())?;
        }
        cambio.commit()?;
        Ok(())
    }

    pub fn guardar_plan(&self, plan: &Plan) -> Result<()> {
        self.conexion.execute(
            "insert or replace into planes values (?1, ?2)",
            params![plan.creado.to_rfc3339(), serde_json::to_string(plan)?],
        )?;
        Ok(())
    }

    /// Del más nuevo al más viejo.
    pub fn planes(&self) -> Result<Vec<Plan>> {
        let mut consulta = self.conexion.prepare_cached("select json from planes order by creado desc")?;
        let textos = consulta.query_map([], |f| f.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        textos.iter().map(|t| serde_json::from_str(t).context("no entiendo un plan guardado")).collect()
    }

    pub fn leer(&self) -> Result<Datos> {
        let mut movimientos: Vec<crate::plata::Movimiento> = self.filas("transactions")?;
        movimientos.sort_by(|a, b| b.occurred_at.cmp(&a.occurred_at).then_with(|| a.id.cmp(&b.id)));
        Ok(Datos {
            cuentas: self.filas("accounts")?,
            movimientos,
            categorias: self.filas("categories")?,
            vencimientos: self.filas("due_items")?,
            operaciones: self.filas("stock_trades")?,
            ajustes: self.filas("user_settings")?.pop(),
            precios: match self.suelto("precios")? {
                Some(texto) => serde_json::from_str(&texto)?,
                None => HashMap::new(),
            },
            precios_al: self.fecha("precios_al")?,
            sincronizado: self.fecha("sincronizado")?,
        })
    }

    fn filas<T: DeserializeOwned>(&self, tabla: &str) -> Result<Vec<T>> {
        let mut consulta = self.conexion.prepare_cached("select json from filas where tabla = ?1 order by orden")?;
        let textos = consulta.query_map([tabla], |f| f.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        textos
            .iter()
            .map(|t| serde_json::from_str(t).with_context(|| format!("no entiendo una fila de {tabla}")))
            .collect()
    }

    fn suelto(&self, clave: &str) -> Result<Option<String>> {
        Ok(self
            .conexion
            .query_row("select valor from sueltos where clave = ?1", [clave], |f| f.get(0))
            .optional()?)
    }

    fn fecha(&self, clave: &str) -> Result<Option<DateTime<Utc>>> {
        Ok(self.suelto(clave)?.map(|t| t.parse()).transpose()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bajada(nota: &str) -> Bajada {
        let fila = |id: &str, dia: u32| {
            json!({"id": id, "type": "expense", "amount": 10.5, "currency": "ARS", "account_id": "a",
                   "to_account_id": null, "to_amount": null, "category": "Comida", "note": nota,
                   "occurred_at": format!("2026-12-{dia:02}T12:00:00+00:00")})
        };
        Bajada {
            tablas: [("transactions", vec![fila("1", 1), fila("2", 2)])].into(),
            precios: Some([("INTC".into(), 57.9)].into()),
        }
    }

    #[test]
    fn guarda_cifrado_ordena_y_reemplaza() {
        use std::os::unix::fs::PermissionsExt;
        let carpeta = tempfile::tempdir().unwrap();
        let carpeta = carpeta.path().join("en-mano");
        let mut base = Base::abrir(&carpeta, &[1; 32]).unwrap();
        base.guardar(&bajada("panaderia"), Utc::now()).unwrap();
        base.guardar(&Bajada { precios: None, ..bajada("verduleria") }, Utc::now()).unwrap();

        let datos = base.leer().unwrap();
        assert_eq!(datos.movimientos.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["2", "1"]);
        assert_eq!(datos.movimientos[0].note.as_deref(), Some("verduleria"));
        assert_eq!(datos.precios["INTC"], 57.9, "sin precios nuevos quedan los últimos");
        drop(base);

        let crudo = std::fs::read(ruta(&carpeta)).unwrap();
        assert!(!crudo.starts_with(b"SQLite format 3") && !crudo.windows(10).any(|v| v == b"verduleria"));
        assert_eq!(std::fs::metadata(ruta(&carpeta)).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(Base::abrir(&carpeta, &[2; 32]).is_err(), "con otra clave no abre");
        borrar(&carpeta).unwrap();
        assert!(!ruta(&carpeta).exists());
    }
}
