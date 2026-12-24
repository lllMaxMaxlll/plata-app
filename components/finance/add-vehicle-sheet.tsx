"use client"

import { useState, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
} from "@/components/ui/responsive-dialog"
import type { Vehicle, VehicleType } from "@/lib/finance-data"
import { useFinance } from "./finance-provider"
import { useConfirm } from "./confirm-dialog"
import { toast } from "sonner"
import { Bike, Car, Truck, Milestone, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"

const TYPES: { value: VehicleType; label: string; Icon: any }[] = [
  { value: "motorcycle", label: "Moto", Icon: Bike },
  { value: "car", label: "Auto", Icon: Car },
  { value: "truck", label: "Camioneta", Icon: Truck },
  { value: "other", label: "Otro", Icon: Milestone },
]

export function AddVehicleSheet({
  open,
  onClose,
  vehicle,
}: {
  open: boolean
  onClose: () => void
  vehicle?: Vehicle | null
}) {
  const { addVehicle, updateVehicle, deleteVehicle } = useFinance()
  const confirm = useConfirm()
  const [name, setName] = useState("")
  const [type, setType] = useState<VehicleType>("car")
  const [brand, setBrand] = useState("")
  const [model, setModel] = useState("")
  const [year, setYear] = useState("")
  const [plate, setPlate] = useState("")
  const [odometer, setOdometer] = useState("")
  const [fuelCapacity, setFuelCapacity] = useState("")
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (open) {
      if (vehicle) {
        setName(vehicle.name)
        setType(vehicle.type)
        setBrand(vehicle.brand ?? "")
        setModel(vehicle.model ?? "")
        setYear(vehicle.year ? String(vehicle.year) : "")
        setPlate(vehicle.plate ?? "")
        setOdometer(String(vehicle.odometer ?? 0))
        setFuelCapacity(vehicle.fuelCapacity ? String(vehicle.fuelCapacity) : "")
      } else {
        setName("")
        setType("car")
        setBrand("")
        setModel("")
        setYear("")
        setPlate("")
        setOdometer("0")
        setFuelCapacity("")
      }
    }
  }, [open, vehicle])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      toast.error("El nombre del vehículo es requerido.")
      return
    }

    setSubmitting(true)
    try {
      const parsedOdo = parseInt(odometer) || 0
      const parsedYear = year ? parseInt(year) || undefined : undefined
      const parsedCap = fuelCapacity ? parseFloat(fuelCapacity) || undefined : undefined

      const data = {
        name: name.trim(),
        type,
        brand: brand.trim() || undefined,
        model: model.trim() || undefined,
        year: parsedYear,
        plate: plate.trim().toUpperCase() || undefined,
        odometer: parsedOdo,
        fuelCapacity: parsedCap,
      }

      if (vehicle) {
        await updateVehicle(vehicle.id, data)
        toast.success(`Vehículo "${name.trim()}" modificado con éxito.`)
      } else {
        await addVehicle(data)
        toast.success(`Vehículo "${name.trim()}" agregado con éxito.`)
      }
      await new Promise((resolve) => setTimeout(resolve, 350))
      onClose()
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || "Error al guardar el vehículo.")
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDelete() {
    if (!vehicle) return
    const confirmed = await confirm({
      title: `¿Eliminar "${vehicle.name}"?`,
      description: "Se eliminarán todos sus registros y gastos asociados de forma permanente.",
    })
    if (!confirmed) return

    setSubmitting(true)
    try {
      await deleteVehicle(vehicle.id)
      toast.success(`Vehículo "${vehicle.name}" eliminado correctamente.`)
      await new Promise((resolve) => setTimeout(resolve, 350))
      onClose()
    } catch (err: any) {
      console.error(err)
      toast.error("Error al eliminar el vehículo.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(isOpen) => !isOpen && !submitting && onClose()}>
      <ResponsiveDialogContent className="w-full sm:max-w-xl max-w-[calc(100%-2rem)] h-auto rounded-xl bg-card border-2 border-line p-6 shadow-md overflow-y-auto max-h-[90vh] transition-all duration-200">
        <ResponsiveDialogHeader className="text-left pb-1">
          <ResponsiveDialogTitle className="text-lg font-semibold tracking-tight text-foreground">
            {vehicle ? "Editar vehículo" : "Nuevo vehículo"}
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="text-xs text-muted-foreground">
            {vehicle ? "Modificá la ficha del vehículo" : "Registrá un nuevo vehículo en tu garaje"}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className={cn("transition-all duration-200", submitting && "pointer-events-none opacity-50 cursor-not-allowed select-none")}>
          <form onSubmit={handleSubmit} className="mt-2 flex flex-col gap-4">
            {/* Nombre */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-name" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Nombre / Apodo
              </Label>
              <Input
                id="veh-name"
                type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Mi Honda GLH, El auto familiar"
              className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
            />
          </div>

          {/* Tipo */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
              Tipo de Vehículo
            </Label>
            <div className="grid grid-cols-4 gap-2">
              {TYPES.map((t) => {
                const SelectedIcon = t.Icon
                const active = type === t.value
                return (
                  <Button
                    key={t.value}
                    type="button"
                    variant={active ? "default" : "outline"}
                    onClick={() => setType(t.value)}
                    className="flex h-14 flex-col items-center justify-center gap-1 p-1 rounded-xl cursor-pointer"
                  >
                    <SelectedIcon className="size-4" />
                    <span className="text-xs">{t.label}</span>
                  </Button>
                )
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Marca */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-brand" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Marca
              </Label>
              <Input
                id="veh-brand"
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Ej. Honda, Fiat"
                className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
              />
            </div>

            {/* Modelo */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-model" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Modelo
              </Label>
              <Input
                id="veh-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Ej. GLH 150, Cronos"
                className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Año */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-year" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Año
              </Label>
              <Input
                id="veh-year"
                type="number"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="Ej. 2023"
                className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
              />
            </div>

            {/* Patente */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-plate" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Patente / Dominio
              </Label>
              <Input
                id="veh-plate"
                type="text"
                value={plate}
                onChange={(e) => setPlate(e.target.value)}
                placeholder="Ej. A123BCD"
                className="h-11 md:h-10 text-sm uppercase rounded-xl border-border bg-card/60"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Kilometraje inicial */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-odo" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Kilometraje (Km)
              </Label>
              <Input
                id="veh-odo"
                type="number"
                required
                value={odometer}
                onChange={(e) => setOdometer(e.target.value)}
                placeholder="Ej. 1200"
                className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
              />
            </div>

            {/* Capacidad del tanque */}
            <div className="space-y-1.5">
              <Label htmlFor="veh-tank" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Tanque (Litros)
              </Label>
              <Input
                id="veh-tank"
                type="number"
                step="any"
                value={fuelCapacity}
                onChange={(e) => setFuelCapacity(e.target.value)}
                placeholder="Ej. 12"
                className="h-11 md:h-10 text-sm rounded-xl border-border bg-card/60"
              />
            </div>
          </div>

          {/* Botones de acción */}
          <div className="mt-4 flex flex-col gap-2">
            <Button
              type="submit"
              size="lg"
              className="w-full h-11 font-semibold"
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  {vehicle ? "Guardando..." : "Guardando..."}
                </>
              ) : vehicle ? (
                "Guardar cambios"
              ) : (
                "Agregar vehículo"
              )}
            </Button>

            {vehicle && (
              <Button
                type="button"
                variant="destructive"
                size="lg"
                className="w-full h-11"
                onClick={handleDelete}
                disabled={submitting}
              >
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Eliminando...
                  </>
                ) : (
                  "Eliminar vehículo"
                )}
              </Button>
            )}
          </div>
        </form>
      </div>
    </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
