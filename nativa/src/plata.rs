//! Los datos y las cuentas. Nada de acá toca la red, el disco ni la pantalla.
//!
//! Las reglas son las de la web (`lib/cash-flow.ts`, `lib/weekly-pace.ts`,
//! `use-lucas-data.ts`): las dos tienen que decir el mismo número.

use chrono::{DateTime, Datelike, Days, Local, Months, NaiveDate, Utc};
use serde::{Deserialize, Deserializer};
use std::collections::{BTreeMap, HashMap};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// Los importes van en centavos: sumar 600 decimales en coma flotante deja restos.
pub type Centavos = i64;

fn centavos<'de, D: Deserializer<'de>>(d: D) -> Result<Centavos, D::Error> {
    f64::deserialize(d).map(a_centavos)
}

fn centavos_opcional<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Centavos>, D::Error> {
    Ok(Option::<f64>::deserialize(d)?.map(a_centavos))
}

fn a_centavos(monto: f64) -> Centavos {
    (monto * 100.0).round() as Centavos
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
pub enum Moneda {
    #[serde(rename = "ARS")]
    Pesos,
    #[serde(rename = "USD")]
    Dolares,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tipo {
    Income,
    Expense,
    Transfer,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Cuenta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: String,
    pub currency: Moneda,
    #[serde(deserialize_with = "centavos")]
    pub initial_balance: Centavos,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Movimiento {
    pub id: String,
    #[serde(rename = "type")]
    pub tipo: Tipo,
    #[serde(deserialize_with = "centavos")]
    pub amount: Centavos,
    pub currency: Moneda,
    pub account_id: Option<String>,
    pub to_account_id: Option<String>,
    #[serde(default, deserialize_with = "centavos_opcional")]
    pub to_amount: Option<Centavos>,
    pub category: String,
    pub note: Option<String>,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Categoria {
    pub name: String,
    #[serde(rename = "type")]
    pub tipo: Tipo,
    pub color: String,
    #[serde(default)]
    pub is_fixed: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Vencimiento {
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(deserialize_with = "centavos")]
    pub amount: Centavos,
    pub currency: Moneda,
    pub due_date: NaiveDate,
    pub status: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Operacion {
    pub symbol: String,
    pub account_id: Option<String>,
    pub side: String,
    pub shares: f64,
    pub price: f64,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Ajustes {
    pub exchange_rate: f64,
    /// Las cotizaciones por tipo de dólar.
    #[serde(default)]
    pub rates: Option<HashMap<String, serde_json::Value>>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, PartialEq)]
pub struct Tenencia {
    pub simbolo: String,
    pub cantidad: f64,
    pub costo: Centavos,
    pub vale: Centavos,
}

#[derive(Debug, PartialEq)]
pub struct Cartera {
    /// De la que más vale a la que menos.
    pub tenencias: Vec<Tenencia>,
    /// Por acción, lo que dejaron las ventas.
    pub ventas: Vec<(String, Centavos)>,
    pub dividendos: Centavos,
    /// Lo que habría cobrado ARQ. Es una estimación: la app no las registra.
    pub comisiones: Centavos,
}

/// Desde este día ARQ cobra en el plan Standard (correo del 19/6/2026).
const COMISION_DESDE: NaiveDate = NaiveDate::from_ymd_opt(2026, 7, 20).expect("fecha válida");

/// 0,2% con un mínimo de US$1, al comprar y al vender.
pub fn comision(monto: Centavos) -> Centavos {
    if monto <= 0 { 0 } else { (monto / 500).max(100) }
}

#[derive(Clone, Debug, Default)]
pub struct Datos {
    pub cuentas: Vec<Cuenta>,
    /// Del más nuevo al más viejo.
    pub movimientos: Vec<Movimiento>,
    pub categorias: Vec<Categoria>,
    pub vencimientos: Vec<Vencimiento>,
    pub operaciones: Vec<Operacion>,
    pub ajustes: Option<Ajustes>,
    pub precios: HashMap<String, f64>,
    pub precios_al: Option<DateTime<Utc>>,
    pub sincronizado: Option<DateTime<Utc>>,
}

pub fn dia(momento: DateTime<Utc>) -> NaiveDate {
    momento.with_timezone(&Local).date_naive()
}

/// Sin mayúsculas ni acentos, para comparar y buscar.
pub fn llano(texto: &str) -> String {
    texto.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().trim().to_lowercase()
}

impl Movimiento {
    /// Comprar acciones es plata que cambió de forma; venderlas también. Lo que rinden, no.
    pub fn es_inversion(&self) -> bool {
        if self.tipo == Tipo::Transfer || self.category != "Inversiones" {
            return false;
        }
        let nota = llano(self.note.as_deref().unwrap_or(""));
        self.tipo == Tipo::Expense
            || !["dividendo", "interes", "rendimiento", "cupon"].iter().any(|r| nota.contains(r))
    }

    pub fn es_gasto(&self) -> bool {
        self.tipo == Tipo::Expense && !self.es_inversion()
    }

    pub fn es_ingreso(&self) -> bool {
        self.tipo == Tipo::Income && !self.es_inversion()
    }
}

/// Un mes calendario, guardado como su día 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Mes(NaiveDate);

const MESES: [&str; 12] = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre",
    "noviembre", "diciembre",
];

impl Mes {
    pub fn de(dia: NaiveDate) -> Self {
        Self(dia.with_day(1).expect("todo mes tiene día 1"))
    }

    pub fn mover(self, cuantos: i32) -> Self {
        let meses = Months::new(cuantos.unsigned_abs());
        Self(if cuantos < 0 { self.0 - meses } else { self.0 + meses })
    }

    pub fn desde(self) -> NaiveDate {
        self.0
    }

    pub fn hasta(self) -> NaiveDate {
        self.mover(1).0 - Days::new(1)
    }

    pub fn nombre(self) -> &'static str {
        MESES[self.0.month0() as usize]
    }

    pub fn titulo(self) -> String {
        let nombre = self.nombre();
        format!("{}{} {}", nombre[..1].to_uppercase(), &nombre[1..], self.0.year())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rubro {
    pub nombre: String,
    /// En centavos de peso, como todo lo que mezcla monedas.
    pub monto: Centavos,
    pub anterior: Centavos,
    pub fijo: bool,
}

pub struct Semana {
    pub gastado: Centavos,
    /// Promedio de las semanas completas anteriores; `None` sin historial.
    pub promedio: Option<Centavos>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filtro {
    pub texto: String,
    pub tipo: Option<Tipo>,
    pub cuenta: Option<String>,
    pub categoria: Option<String>,
    pub desde: Option<NaiveDate>,
    pub hasta: Option<NaiveDate>,
}

impl Datos {
    pub fn cotizacion(&self) -> f64 {
        self.ajustes.as_ref().map(|a| a.exchange_rate).filter(|c| *c > 0.0).unwrap_or(1250.0)
    }

    pub fn a_pesos(&self, monto: Centavos, moneda: Moneda) -> Centavos {
        match moneda {
            Moneda::Pesos => monto,
            Moneda::Dolares => (monto as f64 * self.cotizacion()).round() as Centavos,
        }
    }

    fn en_pesos(&self, m: &Movimiento) -> Centavos {
        self.a_pesos(m.amount, m.currency)
    }

    pub fn nombre_cuenta(&self, id: Option<&str>) -> &str {
        self.cuentas.iter().find(|c| Some(c.id.as_str()) == id).map_or("Cuenta eliminada", |c| &c.name)
    }

    /// Igual que la vista `account_balances`.
    pub fn saldo(&self, cuenta: &Cuenta) -> Centavos {
        let esta = Some(cuenta.id.as_str());
        self.movimientos.iter().fold(cuenta.initial_balance, |saldo, m| {
            let sale = match m.tipo {
                _ if m.account_id.as_deref() != esta => 0,
                Tipo::Income => m.amount,
                _ => -m.amount,
            };
            let entra = if m.tipo == Tipo::Transfer && m.to_account_id.as_deref() == esta {
                m.to_amount.unwrap_or(m.amount)
            } else {
                0
            };
            saldo + sale + entra
        })
    }

    /// Lo que queda de cada acción y lo que dejaron las ventas, a costo promedio como la web.
    pub fn cartera(&self) -> Cartera {
        let mut operaciones: Vec<_> = self.operaciones.iter().collect();
        operaciones.sort_by_key(|o| o.occurred_at);
        let mut posiciones: BTreeMap<&str, (f64, f64)> = BTreeMap::new();
        let mut resultados: BTreeMap<&str, f64> = BTreeMap::new();
        let mut comisiones = 0;
        for o in operaciones {
            if dia(o.occurred_at) >= COMISION_DESDE {
                comisiones += comision(a_centavos(o.shares * o.price));
            }
            let (cantidad, costo) = posiciones.entry(&o.symbol).or_default();
            if o.side == "buy" {
                *cantidad += o.shares;
                *costo += o.shares * o.price;
            } else if *cantidad > 0.0 {
                let vendidas = o.shares.min(*cantidad);
                let costaron = *costo * (vendidas / *cantidad);
                *resultados.entry(&o.symbol).or_default() += vendidas * o.price - costaron;
                *cantidad -= vendidas;
                *costo -= costaron;
            }
        }
        let mut tenencias: Vec<Tenencia> = posiciones
            .into_iter()
            // La base guarda 8 decimales; menos que eso es resto de la resta.
            .filter(|(_, (cantidad, _))| *cantidad >= 5e-9)
            .map(|(simbolo, (cantidad, costo))| {
                let precio = self.precios.get(simbolo).copied();
                Tenencia {
                    simbolo: simbolo.to_string(),
                    cantidad,
                    costo: a_centavos(costo),
                    // Sin precio, lo que costó.
                    vale: a_centavos(precio.map_or(costo, |p| cantidad * p)),
                }
            })
            .collect();
        tenencias.sort_by_key(|t| -t.vale);
        let dividendos = self
            .movimientos
            .iter()
            .filter(|m| m.category == "Inversiones" && m.currency == Moneda::Dolares && m.es_ingreso())
            .map(|m| m.amount)
            .sum();
        let ventas = resultados.into_iter().map(|(s, r)| (s.to_string(), a_centavos(r))).collect();
        Cartera { tenencias, ventas, dividendos, comisiones }
    }

    /// Lo que valen las acciones, en centavos de dólar.
    pub fn acciones(&self) -> Centavos {
        self.cartera().tenencias.iter().map(|t| t.vale).sum()
    }

    /// Los dólares disponibles en las cuentas con las que se opera.
    pub fn para_invertir(&self) -> Centavos {
        self.cuentas
            .iter()
            .filter(|c| self.operaciones.iter().any(|o| o.account_id.as_ref() == Some(&c.id)))
            .map(|c| self.saldo(c))
            .sum()
    }

    /// Todo lo que hay, en centavos de peso y de dólar.
    pub fn patrimonio(&self) -> (Centavos, Centavos) {
        let (mut pesos, mut dolares) = (0, self.acciones());
        for c in &self.cuentas {
            match c.currency {
                Moneda::Pesos => pesos += self.saldo(c),
                Moneda::Dolares => dolares += self.saldo(c),
            }
        }
        let en_dolares = dolares + (pesos as f64 / self.cotizacion()).round() as Centavos;
        (pesos + self.a_pesos(dolares, Moneda::Dolares), en_dolares)
    }

    pub fn semana(&self, hoy: NaiveDate) -> Semana {
        const SEMANAS: u64 = 8;
        let lunes = |d: NaiveDate| d - Days::new(d.weekday().num_days_from_monday().into());
        let esta = lunes(hoy);
        let ventana = esta - Days::new(7 * SEMANAS);
        let (mut gastado, mut antes, mut primero) = (0, 0, None::<NaiveDate>);
        for m in self.movimientos.iter().filter(|m| m.es_gasto()) {
            let d = dia(m.occurred_at);
            primero = Some(primero.map_or(d, |p| p.min(d)));
            if d >= esta && d <= hoy {
                gastado += self.en_pesos(m);
            } else if d >= ventana && d < esta {
                antes += self.en_pesos(m);
            }
        }
        // Sólo las semanas con historial: las de antes de empezar a anotar bajarían el promedio.
        let desde = primero.map_or(esta, |p| lunes(p).max(ventana));
        let completas = (esta - desde).num_days() / 7;
        Semana { gastado, promedio: (completas > 0).then(|| antes / completas) }
    }

    /// Lo que entró y lo que se gastó en un mes, en pesos.
    pub fn entro_y_salio(&self, mes: Mes) -> (Centavos, Centavos) {
        self.del_mes(mes).fold((0, 0), |(entro, salio), m| {
            if m.es_ingreso() {
                (entro + self.en_pesos(m), salio)
            } else if m.es_gasto() {
                (entro, salio + self.en_pesos(m))
            } else {
                (entro, salio)
            }
        })
    }

    fn del_mes(&self, mes: Mes) -> impl Iterator<Item = &Movimiento> {
        self.movimientos.iter().filter(move |m| Mes::de(dia(m.occurred_at)) == mes)
    }

    pub fn por_categoria(&self, mes: Mes) -> HashMap<&str, Centavos> {
        let mut suma = HashMap::new();
        for m in self.del_mes(mes).filter(|m| m.es_gasto()) {
            *suma.entry(m.category.trim()).or_default() += self.en_pesos(m);
        }
        suma
    }

    /// En qué se fue un mes, de mayor a menor, contra el anterior.
    pub fn rubros(&self, mes: Mes) -> Vec<Rubro> {
        let antes = self.por_categoria(mes.mover(-1));
        let fijas: Vec<String> = self.categorias.iter().filter(|c| c.is_fixed).map(|c| llano(&c.name)).collect();
        let mut rubros: Vec<Rubro> = self
            .por_categoria(mes)
            .into_iter()
            .map(|(nombre, monto)| Rubro {
                nombre: nombre.to_string(),
                monto,
                anterior: antes.get(nombre).copied().unwrap_or(0),
                fijo: fijas.contains(&llano(nombre)),
            })
            .collect();
        rubros.sort_by(|a, b| b.monto.cmp(&a.monto).then_with(|| a.nombre.cmp(&b.nombre)));
        rubros
    }

    pub fn primer_mes(&self) -> Option<Mes> {
        self.movimientos.iter().filter(|m| m.es_gasto()).map(|m| Mes::de(dia(m.occurred_at))).min()
    }

    /// Lo pendiente hasta `dias` después de hoy, lo vencido primero.
    pub fn se_viene(&self, hoy: NaiveDate, dias: u64) -> Vec<&Vencimiento> {
        let limite = hoy + Days::new(dias);
        let mut lista: Vec<_> =
            self.vencimientos.iter().filter(|v| v.status == "pending" && v.due_date <= limite).collect();
        lista.sort_by_key(|v| v.due_date);
        lista
    }

    pub fn filtrar(&self, f: &Filtro) -> Vec<&Movimiento> {
        let palabras: Vec<String> = llano(&f.texto).split_whitespace().map(str::to_string).collect();
        self.movimientos
            .iter()
            .filter(|m| {
                let d = dia(m.occurred_at);
                f.tipo.is_none_or(|t| m.tipo == t)
                    && f.desde.is_none_or(|desde| d >= desde)
                    && f.hasta.is_none_or(|hasta| d <= hasta)
                    && f.categoria.as_ref().is_none_or(|c| m.category.trim() == c)
                    && f.cuenta
                        .as_ref()
                        .is_none_or(|c| [&m.account_id, &m.to_account_id].iter().any(|id| id.as_ref() == Some(c)))
                    && (palabras.is_empty() || {
                        let todo = llano(&format!(
                            "{} {} {} {}",
                            m.note.as_deref().unwrap_or(""),
                            m.category,
                            self.nombre_cuenta(m.account_id.as_deref()),
                            m.to_account_id.as_deref().map_or("", |id| self.nombre_cuenta(Some(id))),
                        ));
                        palabras.iter().all(|p| todo.contains(p.as_str()))
                    })
            })
            .collect()
    }

    /// Un color por categoría, repartido como en `lib/category-style.ts`.
    pub fn colores(&self) -> HashMap<String, &'static str> {
        let mut orden: Vec<_> = self.categorias.iter().collect();
        orden.sort_by_key(|c| (c.tipo == Tipo::Income, llano(&c.name)));
        let mut puestos: HashMap<String, &'static str> = HashMap::new();
        let mut usos = [0u32; PALETA.len()];
        for c in &orden {
            if let Some(i) = PALETA.iter().position(|p| *p == c.color)
                && !puestos.contains_key(&llano(&c.name))
            {
                puestos.insert(llano(&c.name), PALETA[i]);
                usos[i] += 1;
            }
        }
        for c in &orden {
            puestos.entry(llano(&c.name)).or_insert_with(|| {
                let i = (0..PALETA.len()).min_by_key(|i| usos[*i]).expect("la paleta no está vacía");
                usos[i] += 1;
                PALETA[i]
            });
        }
        puestos
    }
}

pub const PALETA: [&str; 16] = [
    "#8cc4e6", "#b9a3e3", "#ffc08a", "#8fd3b6", "#f2a3c0", "#e8c547", "#5fb3b5", "#cf9070", "#8f9fe8", "#aeb95f",
    "#cc8ac6", "#cfc2a4", "#9db0bd", "#4f9d84", "#83bd80", "#b39c8c",
];
pub const COLOR_NEUTRO: &str = "#b8c0b2";

/// `$1.234` y `US$1.234,50`, como `formatShort`.
pub fn escribir(monto: Centavos, moneda: Moneda) -> String {
    let signo = if monto < 0 { "-" } else { "" };
    let monto = monto.unsigned_abs();
    match moneda {
        Moneda::Pesos => match (monto + 50) / 100 {
            0 => "$0".into(),
            enteros => format!("{signo}${}", miles(enteros)),
        },
        Moneda::Dolares => format!("{signo}US${},{:02}", miles(monto / 100), monto % 100),
    }
}

fn miles(n: u64) -> String {
    let cifras = n.to_string();
    let mut salida = String::new();
    for (i, c) in cifras.chars().enumerate() {
        if i > 0 && (cifras.len() - i).is_multiple_of(3) {
            salida.push('.');
        }
        salida.push(c);
    }
    salida
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;

    /// Mediodía local, para que el resultado no dependa del huso de quien prueba.
    fn mov(tipo: &str, categoria: &str, monto: f64, dia: (i32, u32, u32), nota: &str) -> Movimiento {
        let momento = Local.with_ymd_and_hms(dia.0, dia.1, dia.2, 12, 0, 0).unwrap();
        serde_json::from_value(json!({
            "id": format!("{categoria}{monto}{dia:?}"), "type": tipo, "amount": monto, "currency": "ARS",
            "account_id": "a", "to_account_id": null, "to_amount": null, "category": categoria, "note": nota,
            "occurred_at": momento.to_rfc3339(), "user_id": "campos de más no molestan"
        }))
        .unwrap()
    }

    fn cuenta(id: &str, moneda: &str, inicial: f64) -> Cuenta {
        serde_json::from_value(json!({"id": id, "name": id, "currency": moneda, "initial_balance": inicial})).unwrap()
    }

    fn fecha(a: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(a, m, d).unwrap()
    }

    #[test]
    fn saldos_exactos_y_transferencias_entre_monedas() {
        let mut cambio = mov("transfer", "Transferencia", 1500.10, (2026, 12, 1), "");
        cambio.to_account_id = Some("u".into());
        cambio.to_amount = Some(100);
        let datos = Datos {
            cuentas: vec![cuenta("a", "ARS", 0.1), cuenta("u", "USD", 0.0)],
            movimientos: vec![
                mov("income", "Salario", 2000.2, (2026, 12, 1), ""),
                mov("expense", "Comida", 0.3, (2026, 12, 2), ""),
                cambio,
            ],
            ..Default::default()
        };
        assert_eq!(datos.saldo(&datos.cuentas[0]), 49990);
        assert_eq!(datos.saldo(&datos.cuentas[1]), 100);
        assert_eq!(datos.patrimonio(), (49990 + 125_000, 100 + 40));
    }

    #[test]
    fn inversiones_no_son_gasto_y_dividendos_si_son_ingreso() {
        assert!(!mov("expense", "Inversiones", 1.0, (2026, 12, 1), "Compra").es_gasto());
        assert!(!mov("income", "Inversiones", 1.0, (2026, 12, 1), "Venta").es_ingreso());
        assert!(mov("income", "Inversiones", 1.0, (2026, 12, 1), "Interés mensual").es_ingreso());
    }

    #[test]
    fn la_semana_se_compara_con_las_que_tienen_historial() {
        let datos = Datos {
            movimientos: vec![
                mov("expense", "Comida", 30.0, (2026, 12, 22), ""),
                mov("expense", "Comida", 10.0, (2026, 12, 20), ""),
                mov("expense", "Comida", 30.0, (2026, 12, 8), ""),
            ],
            ..Default::default()
        };
        let semana = datos.semana(fecha(2026, 12, 23));
        assert_eq!((semana.gastado, semana.promedio), (3000, Some(2000)));
        assert!(Datos::default().semana(fecha(2026, 12, 23)).promedio.is_none());
    }

    #[test]
    fn rubros_contra_el_mes_anterior_cruzando_el_anio() {
        let datos = Datos {
            categorias: vec![
                serde_json::from_value(json!({"name":"Alquiler ","type":"expense","color":"#fff","is_fixed":true}))
                    .unwrap(),
            ],
            movimientos: vec![
                mov("expense", "Alquiler", 100.0, (2027, 1, 5), ""),
                mov("expense", "Comida", 150.0, (2027, 1, 6), ""),
                mov("expense", "Alquiler", 80.0, (2026, 12, 5), ""),
                mov("expense", "Inversiones", 999.0, (2027, 1, 6), "Compra"),
            ],
            ..Default::default()
        };
        let enero = Mes::de(fecha(2027, 1, 31));
        let rubros = datos.rubros(enero);
        assert_eq!(rubros.iter().map(|r| (r.nombre.as_str(), r.monto, r.anterior, r.fijo)).collect::<Vec<_>>(), [
            ("Comida", 15000, 0, false),
            ("Alquiler", 10000, 8000, true)
        ]);
        assert_eq!(enero.mover(-1).titulo(), "Diciembre 2026");
        assert_eq!(enero.mover(1).hasta(), fecha(2027, 2, 28));
    }

    #[test]
    fn busca_sin_acentos_y_por_varias_palabras() {
        let datos = Datos {
            cuentas: vec![cuenta("a", "ARS", 0.0)],
            movimientos: vec![
                mov("expense", "Comida", 1.0, (2026, 12, 1), "La Anónima"),
                mov("expense", "Transporte", 1.0, (2026, 11, 1), "Uber"),
            ],
            ..Default::default()
        };
        let buscar = |texto: &str| datos.filtrar(&Filtro { texto: texto.into(), ..Default::default() }).len();
        assert_eq!((buscar("anonima comida"), buscar("ANÓNIMA uber"), buscar(" ")), (1, 0, 2));
        let diciembre = Filtro { desde: Some(fecha(2026, 12, 1)), hasta: Some(fecha(2026, 12, 1)), ..Default::default() };
        assert_eq!(datos.filtrar(&diciembre).len(), 1);
    }

    #[test]
    fn acciones_al_precio_o_al_costo() {
        let op = |s: &str, lado: &str, n: f64, p: f64, d: u32| Operacion {
            symbol: s.into(),
            account_id: None,
            side: lado.into(),
            shares: n,
            price: p,
            occurred_at: Utc.with_ymd_and_hms(2026, 1, d, 0, 0, 0).unwrap(),
        };
        let datos = Datos {
            operaciones: vec![
                op("A", "sell", 1.0, 30.0, 3),
                op("A", "buy", 2.0, 10.0, 1),
                op("B", "buy", 1.0, 5.0, 1),
                op("C", "buy", 0.3, 5.0, 1),
                op("C", "sell", 0.1, 5.0, 2),
                op("C", "sell", 0.2, 5.0, 3),
            ],
            precios: [("A".to_string(), 12.0)].into(),
            ..Default::default()
        };
        assert_eq!(datos.acciones(), 1200 + 500);
        let cartera = datos.cartera();
        assert_eq!(cartera.ventas, [("A".to_string(), 2000), ("C".to_string(), 0)]);
        assert_eq!(cartera.comisiones, 0, "en enero ARQ todavía no cobraba");
        assert_eq!([comision(0), comision(10_000), comision(100_000)], [0, 100, 200]);
    }

    #[test]
    fn escribe_como_la_web() {
        let casos = [
            (572_359_549, Moneda::Pesos, "$5.723.595"),
            (-20, Moneda::Pesos, "$0"),
            (-123_456, Moneda::Dolares, "-US$1.234,56"),
            (99_950, Moneda::Pesos, "$1.000"),
        ];
        for (monto, moneda, texto) in casos {
            assert_eq!(escribir(monto, moneda), texto);
        }
    }
}
