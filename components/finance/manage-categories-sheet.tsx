"use client"

import { useState, useEffect } from "react"
import { Plus, Pencil, Trash2, Tag } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
} from "@/components/ui/responsive-dialog"
import { useFinance } from "./finance-provider"
import { useConfirm } from "./confirm-dialog"
import { DEFAULT_COLORS, type Category } from "@/lib/finance-data"
import { toast } from "sonner"
import { cn } from "@/lib/utils"

export function ManageCategoriesSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { categories, addCategory, updateCategory, deleteCategory, setCategoryFixed } = useFinance()
  const confirm = useConfirm()
  const [tab, setTab] = useState<"expense" | "income">("expense")

  // Form states
  const [name, setName] = useState("")
  const [selectedColor, setSelectedColor] = useState(DEFAULT_COLORS[0])
  const [editingCategory, setEditingCategory] = useState<Category | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Sync color with selection if editing
  useEffect(() => {
    if (editingCategory) {
      setName(editingCategory.name)
      setSelectedColor(editingCategory.color)
    } else {
      setName("")
      setSelectedColor(DEFAULT_COLORS[0])
    }
  }, [editingCategory])

  // Filter categories by type
  const list = categories.filter((c) => c.type === tab)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return

    setSubmitting(true)
    try {
      if (editingCategory) {
        await updateCategory(editingCategory.id, name.trim(), selectedColor)
        toast.success(`Categoría "${name.trim()}" modificada con éxito.`)
        setEditingCategory(null)
      } else {
        await addCategory(name.trim(), tab, selectedColor)
        toast.success(`Categoría "${name.trim()}" creada con éxito.`)
      }
      setName("")
      setSelectedColor(DEFAULT_COLORS[0])
      await new Promise((resolve) => setTimeout(resolve, 350))
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || "Error al guardar la categoría.")
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDelete(cat: Category) {
    const confirmed = await confirm({
      title: `¿Eliminar la categoría "${cat.name}"?`,
      description: "Los movimientos registrados van a seguir mostrando este nombre de categoría.",
    })
    if (!confirmed) return

    setSubmitting(true)
    try {
      await deleteCategory(cat.id)
      toast.success(`Categoría "${cat.name}" eliminada.`)
      if (editingCategory?.id === cat.id) {
        setEditingCategory(null)
      }
      await new Promise((resolve) => setTimeout(resolve, 350))
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || "Error al eliminar la categoría.")
    } finally {
      setSubmitting(false)
    }
  }

  async function toggleFixed(cat: Category) {
    try {
      await setCategoryFixed(cat.id, !cat.isFixed)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al actualizar la categoría.")
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(isOpen) => !isOpen && !submitting && onClose()}>
      <ResponsiveDialogContent className="w-full sm:max-w-xl max-w-[calc(100vw-2rem)] h-auto max-h-[90vh] rounded-xl bg-card border border-border p-6 shadow-2xl overflow-y-auto overflow-x-hidden transition-all duration-200">
        <ResponsiveDialogHeader className="text-left pb-1">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Tag className="size-5" />
            </span>
            <div>
              <ResponsiveDialogTitle className="text-lg font-semibold tracking-tight text-foreground">
                Categorías de Movimientos
              </ResponsiveDialogTitle>
              <ResponsiveDialogDescription className="text-xs text-muted-foreground">
                Gestioná y personalizá tus categorías de ingresos y gastos.
              </ResponsiveDialogDescription>
            </div>
          </div>
        </ResponsiveDialogHeader>

        <div className={cn("mt-2 flex min-w-0 flex-col gap-4 transition-all duration-200", submitting && "pointer-events-none opacity-50 cursor-not-allowed select-none")}>
          {/* Type Tabs */}
          <Tabs
            value={tab}
            onValueChange={(val) => {
              setTab(val as "expense" | "income")
              setEditingCategory(null)
            }}
            className="w-full min-w-0"
          >
            <TabsList className="grid w-full grid-cols-2 rounded-xl p-1 bg-muted/40 border border-border/50">
              <TabsTrigger
                value="expense"
                disabled={submitting}
                className="rounded-lg text-xs font-semibold py-1.5 cursor-pointer"
              >
                Gastos
              </TabsTrigger>
              <TabsTrigger
                value="income"
                disabled={submitting}
                className="rounded-lg text-xs font-semibold py-1.5 cursor-pointer"
              >
                Ingresos
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {/* Categories List */}
          <div className="flex min-w-0 flex-col gap-2 max-h-56 overflow-y-auto no-scrollbar">
            <Label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-1">
              Categorías registradas ({list.length})
            </Label>
            {list.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No hay categorías de {tab === "expense" ? "gastos" : "ingresos"} creadas.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5 min-w-0">
                {list.map((cat) => (
                  <li
                    key={cat.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/60 p-3 hover:bg-accent/40 transition-all min-w-0"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="size-3.5 rounded-full shrink-0 shadow-sm"
                        style={{ background: cat.color }}
                      />
                      <p className="truncate text-sm font-semibold text-foreground">{cat.name}</p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {cat.type === "expense" && (
                        <button
                          type="button"
                          aria-pressed={Boolean(cat.isFixed)}
                          onClick={() => void toggleFixed(cat)}
                          title="Los fijos se separan del resto en En qué se va y en el plan del día de cobro"
                          className={cn(
                            "cursor-pointer rounded-full border-[1.5px] border-border px-2 py-0.5 text-[11px] font-semibold",
                            cat.isFixed ? "bg-lime text-ink" : "text-muted-foreground"
                          )}
                        >
                          fijo
                        </button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={submitting}
                        onClick={() => setEditingCategory(cat)}
                        title="Editar"
                        className="rounded-lg cursor-pointer hover:bg-primary/10 hover:text-primary"
                      >
                        <Pencil className="size-3.5 text-muted-foreground" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={submitting}
                        onClick={() => handleDelete(cat)}
                        title="Eliminar"
                        className="rounded-lg cursor-pointer hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5 text-destructive" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Creator / Editor Form */}
          <div className="border-t border-border/50 pt-3 flex min-w-0 flex-col gap-3">
            <div className="flex items-center justify-between min-w-0">
              <Label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                {editingCategory ? "Editar categoría" : "Nueva categoría"}
              </Label>
              {editingCategory && (
                <button
                  type="button"
                  onClick={() => setEditingCategory(null)}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                >
                  Cancelar edición
                </button>
              )}
            </div>

            <form onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-3.5">
              <div className="min-w-0 space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Nombre</Label>
                <Input
                  value={name}
                  disabled={submitting}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ej. Gimnasio, Freelance, Mascotas"
                  maxLength={25}
                  className="h-10 text-sm rounded-xl border-border bg-card/60"
                />
              </div>

              <div className="min-w-0 space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Color de categoría</Label>
                <div className="flex flex-wrap gap-2.5 py-1">
                  {DEFAULT_COLORS.map((c) => {
                    const active = selectedColor === c
                    return (
                      <button
                        key={c}
                        type="button"
                        disabled={submitting}
                        onClick={() => setSelectedColor(c)}
                        aria-label={`Usar el color ${c}`}
                        aria-pressed={active}
                        className={`size-8 rounded-full border border-black/20 relative transition-all active:scale-90 cursor-pointer ${active
                            ? "ring-2 ring-primary ring-offset-2 ring-offset-background scale-110 shadow-md"
                            : "hover:scale-105 opacity-80 hover:opacity-100"
                          }`}
                        style={{ background: c }}
                      />
                    )
                  })}
                </div>
              </div>

              <Button
                type="submit"
                size="lg"
                disabled={submitting || !name.trim()}
                className="h-11 w-full text-sm font-semibold mt-1"
              >
                {submitting ? (
                  <span className="size-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                ) : editingCategory ? (
                  "Guardar cambios"
                ) : (
                  <>
                    <Plus className="size-4 mr-1.5" />
                    Agregar categoría
                  </>
                )}
              </Button>
            </form>
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
