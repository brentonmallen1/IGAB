import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// First: it declares the cascade layers index.css's resets go in.
import './themes/tailwind.css'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/common/ErrorBoundary/ErrorBoundary'
import { reloadForStaleChunk } from './components/pwa/staleChunkReload'

// A lazy route chunk from the build before a deploy is gone from the server.
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (reloadForStaleChunk(sessionStorage, () => window.location.reload())) event.preventDefault()
  } catch {
    // No sessionStorage (private mode): let the error surface rather than risk a loop.
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
