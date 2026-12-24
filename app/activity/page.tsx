"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { ActivityView } from "@/components/finance/activity-view"
import { useUI } from "@/components/finance/ui-context"

function ActivityWithQuery() {
  const ui = useUI()
  const question = useSearchParams().get("q") ?? ""

  // La clave reinicia la pantalla si se pregunta otra cosa desde Anotar estando acá.
  return <ActivityView key={question} onEditTransaction={ui.handleEditTransaction} initialQuestion={question} />
}

export default function ActivityPage() {
  // useSearchParams obliga a un borde de Suspense para no bajar toda la ruta a render dinámico.
  return (
    <Suspense>
      <ActivityWithQuery />
    </Suspense>
  )
}
