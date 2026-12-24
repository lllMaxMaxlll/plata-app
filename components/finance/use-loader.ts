import { useMemo } from "react"
import { createLoader, type Loader } from "@/lib/table-sync"

/** Un `createLoader` que dura lo que dure `read`: pasarlo con useCallback. */
export function useLoader<T>(read: () => Promise<T>): Loader<T> {
  return useMemo(() => createLoader(read), [read])
}
