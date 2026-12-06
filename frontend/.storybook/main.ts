import type { StorybookConfig } from '@storybook/react-vite'

/**
 * The living style guide: every primitive in `src/components/ui`, in every
 * theme, at phone and desktop widths. docs/design-system.md says what to use
 * when; this shows it.
 */
const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  framework: { name: '@storybook/react-vite', options: {} },
  // Nothing about this project leaves the machine.
  core: { disableTelemetry: true },
  // The app's own vite.config.ts (React, Tailwind, the build id), minus the
  // service worker, which has no business inside the style guide.
  viteFinal: async (config) => ({
    ...config,
    plugins: (config.plugins ?? []).flat().filter((p) => {
      const name = p && typeof p === 'object' && 'name' in p ? String(p.name) : ''
      return !name.startsWith('vite-plugin-pwa')
    }),
  }),
}

export default config
