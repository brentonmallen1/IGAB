import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// First: it declares the cascade layers index.css's resets go in.
import './themes/tailwind.css'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/common/ErrorBoundary/ErrorBoundary'
import { staleChunkListener } from './components/pwa/staleChunkReload'

// A lazy route chunk from the build before a deploy is gone from the server.
window.addEventListener(
  'vite:preloadError',
  staleChunkListener(
    () => sessionStorage,
    () => window.location.reload()
  )
)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
