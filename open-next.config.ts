import { defineCloudflareConfig } from "@opennextjs/cloudflare"
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache"

// Todas las páginas se generan en el build: se sirven esos archivos en vez de
// volver a dibujarlas en cada visita. Este cache no admite `revalidate`.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
})
