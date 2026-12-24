"use client"

import { useCallback, useMemo } from "react"
import {
  Banknote, Briefcase, Bus, Car, Clapperboard, CreditCard, Fuel, Gift, GraduationCap, HandCoins, HeartPulse, Home,
  Landmark, PawPrint, Plane, Repeat, Shield, Shirt, ShoppingCart, Tag, TrendingUp, UtensilsCrossed, Wifi, Wine, Zap,
  Bike, Dumbbell, type LucideIcon,
} from "lucide-react"
import { assignCategoryColors, categoryKey, NEUTRAL_CATEGORY_COLOR } from "@/lib/category-style"
import { useFinance } from "./finance-provider"

/** El primero que coincide gana: lo específico va antes que lo general. */
const ICON_RULES: [RegExp, LucideIcon][] = [
  [/combustible|nafta|gasoil/, Fuel],
  [/internet|telefon|celular|wifi/, Wifi],
  [/suscrip|subscrip|streaming/, Repeat],
  [/super|almacen|mercado|kiosco/, ShoppingCart],
  [/comida|vianda|pedidos|delivery|restaurant|almuerzo|cena/, UtensilsCrossed],
  [/salida|juntada|bar\b|boliche|fiesta/, Wine],
  [/cine|ocio|entreten|juego/, Clapperboard],
  [/alquiler|expensa|hogar|casa/, Home],
  [/moto\b|bici/, Bike],
  [/auto\b|vehicul|cochera|peaje/, Car],
  [/transporte|uber|taxi|colectivo|sube/, Bus],
  [/vacacion|viaje|hotel|vuelo/, Plane],
  [/ropa|indument|calzado/, Shirt],
  [/gym|gimnasio|deporte/, Dumbbell],
  [/salud|medic|farmacia|prepaga/, HeartPulse],
  [/educa|curso|facultad|colegio/, GraduationCap],
  [/mascota|veterinari/, PawPrint],
  [/regalo/, Gift],
  [/seguro/, Shield],
  [/impuesto|monotributo|afip|arca/, Landmark],
  [/tarjeta/, CreditCard],
  [/servicio|luz|gas\b|agua/, Zap],
  [/inversion|dividendo|accion/, TrendingUp],
  [/extra|freelance|changa/, HandCoins],
  [/salario|sueldo|trabajo/, Briefcase],
  [/efectivo/, Banknote],
]

export function categoryIcon(name: string): LucideIcon {
  const key = categoryKey(name)
  return ICON_RULES.find(([pattern]) => pattern.test(key))?.[1] ?? Tag
}

/** Color de una categoría por nombre, igual en listas, gráficos y formularios. */
export function useCategoryColor(): (name: string) => string {
  const { categories } = useFinance()
  const colors = useMemo(() => assignCategoryColors(categories), [categories])
  return useCallback((name: string) => colors.get(categoryKey(name)) ?? NEUTRAL_CATEGORY_COLOR, [colors])
}
