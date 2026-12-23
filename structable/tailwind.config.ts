import type { Config } from 'tailwindcss';

const config: Config = {
  content: {
    files: [
      './app/**/*.{js,ts,jsx,tsx,mdx}',
      './components/**/*.{js,ts,jsx,tsx,mdx}',
      './hooks/**/*.{js,ts,jsx,tsx,mdx}',
      './utils/**/*.{js,ts,jsx,tsx,mdx}',
    ],
    // "!selected" in the code is a "not". Tailwind would read it as its mark for important, which nothing here uses,
    // and add a copy with !important of every rule that names the class .selected.
    transform: (code) => code.replace(/!(?=[a-z])/g, ' '),
  },
  theme: {
    extend: {
      borderRadius: {
        app: '5px',
      },
      colors: {
        app: {
          bg: 'var(--app-bg)',
          fg: 'var(--app-fg)',
          muted: 'var(--text-muted)',
          subtle: 'var(--text-subtle)',
          surface: 'var(--surface)',
          raised: 'var(--surface-raised)',
          soft: 'var(--surface-soft)',
          border: 'var(--border)',
          'border-strong': 'var(--border-strong)',
          primary: 'var(--color-primary)',
          secondary: 'var(--color-secondary)',
          danger: 'var(--danger)',
        },
      },
      // As text (links, active names) the accents need more contrast than as buttons and marks.
      textColor: {
        app: { primary: 'var(--color-primary-text)', secondary: 'var(--color-secondary-text)' },
      },
      boxShadow: {
        panel: 'var(--shadow-panel)',
        popover: 'var(--shadow-popover)',
        sticky: 'var(--shadow-sticky)',
      },
    },
  },
  plugins: [],
};

export default config;
