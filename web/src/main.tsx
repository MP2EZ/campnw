import React, { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import App from './App.tsx'
import { AuthProvider } from './hooks/useAuth'
import { BillingProvider } from './hooks/useBilling'
import { Capacitor } from '@capacitor/core'
import { initAnalytics } from './api'
import { initPushTapListener } from './lib/pushAlerts'
import { applyInitialTheme } from './lib/theme'

// The native build bundles posthog-js instead of loading PostHog's remote
// script (MAINT-15). The web build drops this block entirely.
if (__NATIVE_BUILD__) {
  const { initNativePosthog } = await import('./lib/nativePosthog')
  initNativePosthog()
}

// Before the first paint (item 21): the theme, so a dark-mode phone doesn't
// flash the light page, and the native class, whose Larger Text sizing
// (App.css) would otherwise jump after render.
applyInitialTheme()
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('native-app')

// Register platform/version super properties on the initialized PostHog
// instance before the first event fires.
initAnalytics()

// The keyboard plugin hides iOS's Prev/Next/Done bar by default, which leaves
// the numeric keypads (watch party size, rig length) with no way to close
// them (item 20). Keep the system bar.
if (Capacitor.isNativePlatform()) {
  import('@capacitor/keyboard')
    .then(({ Keyboard }) => Keyboard.setAccessoryBarVisible({ isVisible: true }))
    .catch(() => {})
}

// Before React mounts, so a tap on an alert that cold-starts the app isn't lost.
initPushTapListener()

// axe-core accessibility checks in development only
if (import.meta.env.DEV) {
  import('@axe-core/react').then((axe) => {
    import('react-dom').then((ReactDOM) => {
      axe.default(React, ReactDOM, 1000)
    })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HelmetProvider>
      <BrowserRouter>
        <AuthProvider>
          <BillingProvider>
            <App />
          </BillingProvider>
        </AuthProvider>
      </BrowserRouter>
    </HelmetProvider>
  </StrictMode>,
)

// Register service worker for push notifications (web only). SWs are flaky in
// WKWebView and redundant once native push lands; native uses APNs instead.
if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
