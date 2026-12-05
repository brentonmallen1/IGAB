import type { Decorator, Preview } from '@storybook/react-vite'
import { useEffect, type ReactNode } from 'react'
import '../src/themes/tailwind.css'
import '../src/index.css'
import { THEMES } from '../src/stores/appStore'

/** Sets the theme the way the app does: one attribute on <html>. */
function ThemeFrame({ theme, children }: { theme: string; children: ReactNode }) {
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])
  return (
    <div
      style={{
        padding: 'var(--spacing-lg)',
        minHeight: '100vh',
        background: 'var(--surface-canvas)',
      }}
    >
      {children}
    </div>
  )
}

const withTheme: Decorator = (Story, context) => (
  <ThemeFrame theme={String(context.globals.theme ?? 'dark')}>
    <Story />
  </ThemeFrame>
)

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Theme — every primitive must read in all of them',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: THEMES.map((t) => ({ value: t.value, title: t.label })),
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'dark' },
  decorators: [withTheme],
  parameters: {
    layout: 'fullscreen',
    controls: { expanded: true },
    viewport: {
      options: {
        phone: { name: 'Phone (390)', styles: { width: '390px', height: '844px' } },
        half: { name: 'Half-width window (720)', styles: { width: '720px', height: '900px' } },
        desktop: { name: 'Desktop (1280)', styles: { width: '1280px', height: '900px' } },
      },
    },
  },
}

export default preview
