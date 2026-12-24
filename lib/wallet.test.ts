import { test, describe } from "node:test"
import assert from "node:assert/strict"
import {
  readWalletPayload,
  parseWalletAmount,
  parseCardMapping,
  resolveWalletAccount,
  cardKey,
  walletEventRow,
} from "./wallet.ts"
import { formatExpenseLine, readExpenseLine, parseExpenseMessage } from "./expense-message.ts"
import type { Account } from "./finance-data.ts"

const account = (id: string, name: string, currency: Account["currency"] = "ARS"): Account => ({
  id,
  name,
  currency,
  kind: "wallet",
  balance: 0,
})

const accounts: Account[] = [
  account("arq", "ARQ"),
  account("arq-usd", "ARQ Dólares", "USD"),
  account("mp", "Mercado Pago"),
  account("bru", "Brubank"),
]

const ok = (raw: string | number) => {
  const r = parseWalletAmount(raw)
  assert.equal(r.status, "ok", `esperaba ok para ${JSON.stringify(raw)} y vino ${JSON.stringify(r)}`)
  assert.ok(r.status === "ok")
  return r
}

describe("readWalletPayload", () => {
  test("los nombres en inglés", () => {
    assert.deepEqual(readWalletPayload({ amount: "$ 1.500,00", merchant: " Carrefour ", card: "ARQ" }), {
      amount: "$ 1.500,00",
      merchant: "Carrefour",
      card: "ARQ",
      account: "",
    })
  })

  test("los nombres en castellano", () => {
    const r = readWalletPayload({ importe: 1500, comercio: "YPF", tarjeta: "ARQ Visa", cuenta: "arq" })
    assert.deepEqual(r, { amount: 1500, merchant: "YPF", card: "ARQ Visa", account: "arq" })
  })

  test("sin importe no hay pago", () => {
    assert.equal(readWalletPayload({ merchant: "YPF" }), null)
    assert.equal(readWalletPayload({ amount: "  " }), null)
    assert.equal(readWalletPayload(null), null)
    assert.equal(readWalletPayload("1500"), null)
  })
})

describe("parseWalletAmount", () => {
  test("formato argentino", () => {
    assert.deepEqual(ok("$ 12.345,67"), { status: "ok", amount: 12345.67, currency: null })
    assert.equal(ok("$1.500").amount, 1500)
    assert.equal(ok("$ 1.234.567,8").amount, 1234567.8)
  })

  test("formato de EE.UU., si el teléfono está en inglés", () => {
    assert.equal(ok("$12,345.67").amount, 12345.67)
    assert.equal(ok("$1,500").amount, 1500)
    assert.equal(ok("$1,234,567.80").amount, 1234567.8)
  })

  test("los espacios duros del formato regional de iOS", () => {
    assert.equal(ok("$ 1.234,56").amount, 1234.56)
    assert.equal(ok("1 234,56 $").amount, 1234.56)
  })

  test("un número ya convertido por el atajo", () => {
    assert.equal(ok(1234.5).amount, 1234.5)
    assert.equal(ok("3500").amount, 3500)
  })

  test("detecta la moneda cuando la dice", () => {
    assert.equal(ok("US$ 12,50").currency, "USD")
    assert.equal(ok("U$S 12.50").currency, "USD")
    assert.equal(ok("USD 12.50").currency, "USD")
    assert.equal(ok("ARS 1.500,00").currency, "ARS")
  })

  test("otras monedas no se registran", () => {
    assert.equal(parseWalletAmount("€ 20,00").status, "foreign")
    assert.equal(parseWalletAmount("R$ 50,00").status, "foreign")
    assert.equal(parseWalletAmount("BRL 50,00").status, "foreign")
  })

  test("un reintegro no es un gasto", () => {
    assert.equal(parseWalletAmount("-$ 1.500,00").status, "negative")
    assert.equal(parseWalletAmount(-10).status, "negative")
  })

  test("lo que no es un importe", () => {
    for (const raw of ["", "$", "gratis", "1,2,3.4.5", "1.23.4", "0", "$ 0,00", "1e999"]) {
      assert.equal(parseWalletAmount(raw).status, "invalid", raw)
    }
    assert.equal(parseWalletAmount(Number.NaN).status, "invalid")
  })
})

describe("resolveWalletAccount", () => {
  const none = new Map<string, string>()

  test("la tarjeta se llama igual que la cuenta", () => {
    const r = resolveWalletAccount({ card: "arq", account: "" }, accounts, none)
    assert.equal(r.status === "ok" && r.account.id, "arq")
  })

  test("el nombre de la cuenta dentro del de la tarjeta", () => {
    const r = resolveWalletAccount({ card: "Brubank Visa Débito", account: "" }, accounts, none)
    assert.equal(r.status === "ok" && r.account.id, "bru")
  })

  // "ARQ Visa" contiene "ARQ" y no "ARQ Dólares": no es ambiguo.
  test("no confunde una cuenta con otra que la contiene", () => {
    const r = resolveWalletAccount({ card: "ARQ Visa", account: "" }, accounts, none)
    assert.equal(r.status === "ok" && r.account.id, "arq")
  })

  test("si encajan varias, pregunta", () => {
    const r = resolveWalletAccount({ card: "ARQ Dólares ARQ", account: "" }, [
      account("a", "ARQ Dólares"),
      account("b", "Dólares ARQ"),
    ], none)
    assert.equal(r.status, "ambiguous")
  })

  test("la cuenta explícita del atajo gana sobre la tarjeta", () => {
    const r = resolveWalletAccount({ card: "ARQ", account: "Mercado Pago" }, accounts, none)
    assert.equal(r.status === "ok" && r.account.id, "mp")
  })

  test("el mapeo de la variable de entorno", () => {
    const mapping = parseCardMapping('{"Visa Platinum": "Brubank"}')
    const r = resolveWalletAccount({ card: "visa platinum", account: "" }, accounts, mapping)
    assert.equal(r.status === "ok" && r.account.id, "bru")
  })

  test("también acepta el id de la cuenta", () => {
    const r = resolveWalletAccount({ card: "", account: "mp" }, accounts, none)
    assert.equal(r.status === "ok" && r.account.id, "mp")
  })

  test("una tarjeta desconocida no se adivina", () => {
    assert.deepEqual(resolveWalletAccount({ card: "Amex Gold", account: "" }, accounts, none), {
      status: "none",
      target: "Amex Gold",
    })
    assert.equal(resolveWalletAccount({ card: "", account: "" }, accounts, none).status, "none")
  })
})

describe("parseCardMapping", () => {
  test("un JSON roto se ignora", () => {
    const original = console.error
    console.error = () => {}
    try {
      assert.equal(parseCardMapping("{nope").size, 0)
      assert.equal(parseCardMapping('["ARQ"]').size, 0)
    } finally {
      console.error = original
    }
    assert.equal(parseCardMapping(undefined).size, 0)
  })
})

describe("formatExpenseLine / readExpenseLine", () => {
  // Es lo que permite preguntar la cuenta por Telegram sin guardar estado: el
  // botón relee esta línea y tiene que salir el mismo gasto.
  const roundTrip = (amount: number, note: string) => readExpenseLine(formatExpenseLine(amount, note))

  test("el monto y la nota vuelven iguales", () => {
    assert.equal(formatExpenseLine(12345.67, "CARREFOUR EXPRESS"), "💳 12345,67 · CARREFOUR EXPRESS")
    assert.deepEqual(roundTrip(12345.67, "CARREFOUR EXPRESS"), { amount: 12345.67, note: "CARREFOUR EXPRESS" })
    assert.deepEqual(roundTrip(1500, "YPF"), { amount: 1500, note: "YPF" })
    assert.deepEqual(roundTrip(0.5, ""), { amount: 0.5, note: "" })
  })

  // Con las cuentas reales, parseExpenseMessage le sacaría estas palabras a
  // la nota, o multiplicaría el monto.
  test("el comercio no se mezcla con cuentas ni multiplicadores", () => {
    assert.deepEqual(roundTrip(2500, "Mil Sabores"), { amount: 2500, note: "Mil Sabores" })
    assert.deepEqual(roundTrip(800, "Mercado Pago Kiosco 24"), { amount: 800, note: "Mercado Pago Kiosco 24" })
    assert.deepEqual(roundTrip(99, "ARQ · Efectivo"), { amount: 99, note: "ARQ · Efectivo" })
  })

  test("un mensaje del usuario no es una línea", () => {
    assert.equal(readExpenseLine("3500 nafta galicia"), null)
    assert.equal(readExpenseLine("💳 gratis · YPF"), null)
    assert.equal(readExpenseLine("💳 0 · YPF"), null)
  })

  test("parseExpenseMessage igual entiende el monto, por si acaso", () => {
    const r = parseExpenseMessage(formatExpenseLine(2500, "YPF"), [])
    assert.equal(r.status === "no-account" && r.amount, 2500)
  })
})

describe("cardKey", () => {
  test("ignora mayúsculas, acentos y espacios de más", () => {
    assert.equal(cardKey("  ARQ   Débito "), "arq debito")
    assert.equal(cardKey("ARQ Débito"), cardKey("arq debito"))
  })

  // El vínculo guardado tiene que encajar con la búsqueda de la ruta.
  test("encaja con el mapeo de resolveWalletAccount", () => {
    const mapping = new Map([[cardKey("Visa Débito"), "bru"]])
    const r = resolveWalletAccount({ card: "VISA DEBITO", account: "" }, accounts, mapping)
    assert.equal(r.status === "ok" && r.account.id, "bru")
  })
})

describe("walletEventRow", () => {
  const outcome = { status: "registered" as const, message: "✅ listo", http: 200, amount: 1500, accountId: "arq" }

  test("toma lo que llegó, en inglés o en castellano", () => {
    assert.deepEqual(walletEventRow({ importe: "$ 1.500,00", comercio: "YPF", tarjeta: "ARQ" }, outcome), {
      status: "registered",
      card: "ARQ",
      merchant: "YPF",
      amount_raw: "$ 1.500,00",
      amount: 1500,
      account_id: "arq",
      transaction_id: null,
      message: "✅ listo",
    })
  })

  test("un cuerpo que no es un objeto deja los campos vacíos", () => {
    const row = walletEventRow("hola", { status: "invalid", message: "❌", http: 400 })
    assert.equal(row.card, null)
    assert.equal(row.amount_raw, null)
    assert.equal(row.amount, null)
  })

  test("recorta a los topes de la tabla", () => {
    const row = walletEventRow({ card: "x".repeat(500), amount: 1 }, { ...outcome, message: "y".repeat(5000) })
    assert.equal(row.card?.length, 200)
    assert.equal(row.message.length, 1000)
    assert.equal(row.amount_raw, "1")
  })
})
