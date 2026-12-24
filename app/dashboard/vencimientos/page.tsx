import { redirect } from "next/navigation"

// Los vencimientos se cargan, editan y pagan desde Agenda.
export default function DashboardVencimientosPage() {
  redirect("/agenda")
}
