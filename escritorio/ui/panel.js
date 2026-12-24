const { invoke } = window.__TAURI__.core
const $ = (id) => document.getElementById(id)

// --- PIN ---------------------------------------------------------------------

function mostrarAcceso(tienePin) {
  $("acceso").hidden = false
  $("titulo-pin").textContent = tienePin ? "Entrá con tu PIN" : "Creá un PIN"
  $("ayuda-pin").textContent = tienePin
    ? ""
    : "Entre 6 y 12 números. Lo vas a usar cada vez que abras la app en esta laptop."
  $("repetir").hidden = tienePin
  $("pin2").required = !tienePin
  $("olvide").hidden = !tienePin
  const boton = $("form-pin").querySelector("button")
  boton.textContent = tienePin ? "Entrar" : "Crear PIN"

  $("form-pin").onsubmit = async (evento) => {
    evento.preventDefault()
    const pin = $("pin").value
    $("error-pin").textContent = ""
    if (!tienePin && pin !== $("pin2").value) {
      $("error-pin").textContent = "Los dos PIN no coinciden."
      return
    }
    boton.disabled = true
    try {
      if (tienePin) {
        const quedan = await invoke("desbloquear", { pin })
        if (quedan === 0) {
          mostrarAcceso(false)
          $("error-pin").textContent = "Demasiados intentos: borré la sesión. Creá otro PIN y entrá con tu cuenta."
        } else if (quedan !== null) {
          $("error-pin").textContent = `Ese no es. ${quedan === 1 ? "Queda 1 intento" : `Quedan ${quedan} intentos`}.`
        }
      } else {
        await invoke("crear", { pin })
      }
    } catch (error) {
      $("error-pin").textContent = error
    } finally {
      boton.disabled = false
      $("pin").value = $("pin2").value = ""
      $("pin").focus()
    }
  }
  $("pin").focus()
}

$("olvide").onclick = () => ($("confirmar").hidden = false)
$("olvide-no").onclick = () => ($("confirmar").hidden = true)
$("olvide-si").onclick = async () => {
  try {
    await invoke("olvidar")
    location.reload()
  } catch (error) {
    $("error-pin").textContent = error
  }
}

// --- Correo ------------------------------------------------------------------

const ORIGEN = { arq: "ARQ", uber: "Uber", busplus: "BusPlus", bbva: "BBVA" }
const plata = (monto, moneda) =>
  `${moneda === "USD" ? "US$" : "$"}${monto.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function haceCuanto(segundos) {
  const minutos = Math.floor((Date.now() / 1000 - segundos) / 60)
  if (minutos < 1) return "recién"
  if (minutos < 60) return `hace ${minutos} min`
  return new Date(segundos * 1000).toLocaleString("es-AR", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })
}

function fila(titulo, detalle, monto) {
  const li = document.createElement("li")
  const texto = document.createElement("div")
  for (const [clase, contenido] of [["titulo", titulo], ["detalle", detalle]]) {
    if (!contenido) continue
    const p = document.createElement("p")
    p.className = clase
    p.textContent = contenido
    texto.append(p)
  }
  li.append(texto)
  if (monto) {
    const cifra = document.createElement("span")
    cifra.className = "cifra"
    cifra.textContent = monto
    li.append(cifra)
  }
  return li
}

async function cargarEstado() {
  const e = await invoke("correo_estado")
  $("correo-estado").textContent = !e.activo ? "En pausa" : e.ultima_ok ? "Al día" : "La última revisión falló"
  const cuando = e.ultima ? `Última revisión: ${haceCuanto(e.ultima)}.` : "Todavía no revisó desde que prendiste la laptop."
  $("correo-ultima").textContent = `${cuando} ${e.activo ? "Revisa cada 5 minutos." : "No revisa solo."} Mandó ${e.mandados} en total.`
  $("pausar").hidden = false
  $("pausar").textContent = e.activo ? "Pausar" : "Reanudar"
  $("pausar").onclick = () => hacer($("pausar"), () => invoke("correo_pausar", { pausa: e.activo }))
  $("bloque-avisos").hidden = e.avisos.length === 0
  $("avisos").replaceChildren(...e.avisos.map((a) => fila(a)))
}

async function cargarPendientes() {
  const lista = await invoke("correo_pendientes")
  $("pendientes").replaceChildren(
    ...(lista.length
      ? lista.map((m) => {
          const dia = new Date(m.occurred_at).toLocaleDateString("es-AR", { day: "numeric", month: "numeric" })
          const que = m.kind === "expense" && m.account ? "se registra solo" : "te pregunta por Telegram"
          return fila(m.note || ORIGEN[m.source] || m.source, `${dia} · ${ORIGEN[m.source] ?? m.source} · ${que}`, plata(m.amount, m.currency))
        })
      : [fila("Nada pendiente", "Todo lo que llegó ya está en la app.")])
  )
}

/** Uno que falla no tapa al otro, pero se dice. */
async function cargar() {
  const [estado, pendientes] = await Promise.allSettled([cargarEstado(), cargarPendientes()])
  const errores = [estado, pendientes].filter((r) => r.status === "rejected")
  if (estado.status === "rejected") $("correo-estado").textContent = "No pude mirar"
  $("error-correo").textContent = errores.map((r) => r.reason).join(" ")
}

async function hacer(boton, accion) {
  boton.disabled = true
  let fallo = ""
  try {
    await accion()
  } catch (error) {
    fallo = String(error)
  }
  await cargar()
  if (fallo) $("error-correo").textContent = fallo
  boton.disabled = false
}

$("sync").onclick = () => {
  $("correo-estado").textContent = "Revisando…"
  void hacer($("sync"), () => invoke("correo_sync"))
}
$("volver").onclick = () => invoke("ver_web")

// --- Arranque ----------------------------------------------------------------

invoke("estado").then(({ tiene_pin, abierta }) => {
  if (!abierta) return mostrarAcceso(tiene_pin)
  $("correo").hidden = false
  void cargar()
})
