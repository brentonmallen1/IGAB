import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { RefreshCw } from 'lucide-react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Button } from '../ui'
import './UpdateToast.css'

const UPDATE_CHECK_MS = 60 * 60 * 1000 // hourly

/**
 * Registers the service worker and, when a new build has taken over, shows a
 * persistent toast: the new version is already loaded, and Update reloads the
 * page onto it. The page itself is never reloaded without that tap, since
 * `onNeedReload` replaces autoUpdate's own reload (see vite.config.ts).
 */
export function UpdateToast() {
  const intervalRef = useRef<number | null>(null)
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null)
  const [updated, setUpdated] = useState(false)
  useRegisterSW({
    onNeedReload: () => setUpdated(true),
    onRegisteredSW(_url, registration) {
      registrationRef.current = registration ?? null
      if (registration && intervalRef.current === null) {
        intervalRef.current = window.setInterval(() => registration.update(), UPDATE_CHECK_MS)
      }
    },
  })

  // An installed PWA is suspended between uses, so the hourly timer almost
  // never fires: the app can run a build several releases old for weeks with
  // the server saying it is current. Every return to the foreground asks.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') registrationRef.current?.update()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  useEffect(() => {
    return () => {
      if (intervalRef.current !== null) window.clearInterval(intervalRef.current)
    }
  }, [])

  useEffect(() => {
    if (!updated) return
    toast(
      () => (
        <div className="update-toast">
          <span className="update-toast__text">A new version of IGAB is loaded.</span>
          <Button variant="primary" size="sm" onClick={() => window.location.reload()}>
            <RefreshCw aria-hidden />
            Update
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="update-toast__dismiss"
            onClick={() => {
              setUpdated(false)
              toast.dismiss('sw-update')
            }}
          >
            Later
          </Button>
        </div>
      ),
      { id: 'sw-update', duration: Infinity }
    )
  }, [updated])

  return null
}
