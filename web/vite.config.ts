import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { visualizer } from 'rollup-plugin-visualizer'
import { readFileSync } from 'node:fs'

const pkgVersion = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8'),
).version as string

// The Capacitor shell has no response headers, so the native build carries
// its CSP as a <meta> tag. Web keeps the header CSP from api.py and gets no
// meta tag. Pages load from capacitor://localhost ('self'); everything remote
// is data: the API and PostHog proxy on campable.co, Supabase auth, map tiles
// and campground photos. Stripe opens in the system browser (@capacitor/browser),
// outside this policy. MAINT-15.
function nativeCsp(supabaseUrl: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://*.tile.openstreetmap.org https://api.mapbox.com https://cdn.recreation.gov https://www.reserveamerica.com",
    `connect-src 'self' https://campable.co https://*.tile.openstreetmap.org ${supabaseUrl}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

function nativeCspPlugin(supabaseUrl: string): Plugin {
  return {
      name: 'campable-native-csp',
      transformIndexHtml: {
        order: 'pre',
        handler: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: nativeCsp(supabaseUrl) },
            injectTo: 'head-prepend',
          },
        ],
      },
    }
  }

  // https://vite.dev/config/
  export default defineConfig(({ mode }) => {
    // `npm run build:native` → `vite build --mode native`, output in dist-native/
    // (capacitor.config.ts webDir), so a plain web build can't be synced into
    // the app by mistake.
    const native = mode === 'native'
    const supabaseUrl = native ? loadEnv(mode, '..', 'VITE_').VITE_PUBLIC_SUPABASE_URL : ''
    if (native && !supabaseUrl?.startsWith('https://')) {
      throw new Error('build:native needs VITE_PUBLIC_SUPABASE_URL (https://…) for the CSP')
    }
    return {
    envDir: '..',
    define: {
      // Stamped onto every analytics event as a super property so a regression
      // can be tied to the release that introduced it.
      __APP_VERSION__: JSON.stringify(pkgVersion),
      __NATIVE_BUILD__: JSON.stringify(native),
    },
    plugins: [
      react(),
      visualizer({ filename: 'stats.html' }),
      ...(native ? [nativeCspPlugin(supabaseUrl)] : []),
    ],
    server: {
      // PostHog snippet uses '/ingest' as api_host. In production both
      // frontend and backend share an origin so the FastAPI /ingest/{path}
      // proxy works directly. In local dev the Vite server (:5173) and
      // FastAPI (:8000) are different ports, so forward /ingest to the
      // backend so the SDK script and event ingest both work.
      proxy: {
        '/ingest': {
          target: 'http://localhost:8000',
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: native ? 'dist-native' : 'dist',
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/leaflet/')) return 'leaflet'
            // Pin the 189KB api.ts module to its own chunk. It's eagerly loaded
            // either way, but adding a @capacitor import (v1.45) perturbed rolldown
            // into hoisting it into the main entry chunk, blowing the 350KB budget.
            // An explicit chunk keeps the entry lean and api.ts independently cached.
            if (id.includes('/src/api.ts')) return 'api'
            // No rule for react-markdown/remark: naming a chunk by module-id
            // substring pulls those modules OUT of the async chunk Rollup would
            // otherwise build for them, and the entry then imports the named
            // chunk statically. That put a 123KB markdown parser on the
            // modulepreloaded critical path for every visitor, while TripPlanner
            // — its only consumer, behind React.lazy — contained none of it.
            // Letting Rollup decide keeps it inside the lazy route.
          },
        },
      },
    },
}
})
