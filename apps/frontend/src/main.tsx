import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'

import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './index.css'
import { tokenFromPath } from './lib/share-api.ts'
import { applyStoredTheme, watchSystemTheme } from './lib/theme.ts'

// The inline script in `index.html` already painted the stored palette; this keeps it right when the system flips.
applyStoredTheme()
watchSystemTheme()

const root = document.getElementById('root')
if (root === null) throw new Error('index.html has no #root element to render into')

/**
 * `/s/:token` is the one page a signed-out visitor opens, so it is drawn without `AuthGate`: no session is looked for, and
 * the app with its conversation list, workspaces and panels is never mounted.
 *
 * Both branches are loaded on demand, so a share page fetches the share page — not the shell it deliberately does not
 * show. The single Vite entry still means one bundle is built; what a visitor's browser *loads* is the decision made
 * here, and only one branch of it is ever requested.
 */
const shareToken = tokenFromPath(window.location.pathname)

const AppShell = lazy(async () => {
  const [{ AuthGate }, { default: App }] = await Promise.all([
    import('./components/auth/auth-gate.tsx'),
    import('./App.tsx'),
  ])

  return { default: () => <AuthGate>{(signOut) => <App onSignOut={signOut} />}</AuthGate> }
})

const SharePage = lazy(async () => {
  const { SharePage: Page } = await import('./components/share/share-page.tsx')

  return { default: () => <Page token={shareToken ?? ''} /> }
})

createRoot(root).render(
  <StrictMode>
    <Suspense fallback={null}>{shareToken === null ? <AppShell /> : <SharePage />}</Suspense>
  </StrictMode>,
)
