import { NextResponse } from "next/server"
import { readDolarApi, type FxRates } from "@/lib/fx-rates"
import { authorizeApiRequest } from "@/lib/server-api"

export interface MacroApiResponse {
  rates: FxRates
  recommendedExchangeRate: number
  annualInflation: number
  annualDevaluation: number
  annualReturn: number
  lastUpdated: string
  assumptionsSource: "environment" | "configured-defaults"
}

function readConfiguredRate(name: string, fallback: number) {
  const value = Number(process.env[name])
  return Number.isFinite(value) ? value : fallback
}

export async function GET(request: Request) {
  const authResult = await authorizeApiRequest(request, "macro", 20)
  if (authResult.error) return authResult.error

  try {
    const res = await fetch("https://dolarapi.com/v1/dolares", {
      next: { revalidate: 300 }, // Cache for 5 minutes
      signal: AbortSignal.timeout(10_000),
    })
    const rates = res.ok ? readDolarApi(await res.json()) : null
    // Sin cotización real se contesta un error y el cliente conserva la última.
    if (!rates) throw new Error(`DolarApi respondió ${res.status} sin las cuatro cotizaciones`)

    const recommendedExchangeRate = rates.blue

    // These are planning assumptions, not live market observations.
    const annualInflation = readConfiguredRate("ANNUAL_INFLATION_RATE", 45)
    const annualDevaluation = readConfiguredRate("ANNUAL_DEVALUATION_RATE", 40)
    const annualReturn = readConfiguredRate("ANNUAL_INVESTMENT_RETURN_RATE", 12)
    const assumptionsSource = process.env.ANNUAL_INFLATION_RATE || process.env.ANNUAL_DEVALUATION_RATE || process.env.ANNUAL_INVESTMENT_RETURN_RATE
      ? "environment" as const
      : "configured-defaults" as const

    const responseData: MacroApiResponse = {
      rates,
      recommendedExchangeRate,
      annualInflation,
      annualDevaluation,
      annualReturn,
      lastUpdated: new Date().toISOString(),
      assumptionsSource,
    }

    return NextResponse.json(responseData)
  } catch (error) {
    console.error("Error fetching macro data:", error)
    return NextResponse.json({ error: "No se pudo traer la cotización." }, { status: 502 })
  }
}
