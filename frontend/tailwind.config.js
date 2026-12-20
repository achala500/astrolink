/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        oled: '#000000',
        surface: 'rgb(var(--token-surface-rgb) / <alpha-value>)',
        line: 'rgb(var(--token-border-rgb) / <alpha-value>)',
        ink: {
          DEFAULT: 'rgb(var(--token-ink-rgb) / <alpha-value>)',
          strong: 'rgb(var(--token-ink-strong-rgb) / <alpha-value>)',
          secondary: 'rgb(var(--token-ink-secondary-rgb) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--token-accent-rgb) / <alpha-value>)',
          hover: 'rgb(var(--token-accent-hover-rgb) / <alpha-value>)',
        },
        secondary: 'rgb(var(--token-secondary-rgb) / <alpha-value>)',
        danger: {
          DEFAULT: 'rgb(var(--token-danger-rgb) / <alpha-value>)',
          hover: 'rgb(var(--token-danger-hover-rgb) / <alpha-value>)',
          soft: 'rgb(var(--token-danger-soft-rgb) / <alpha-value>)',
          ink: 'rgb(var(--token-on-danger-rgb) / <alpha-value>)',
        },
        info: 'rgb(var(--token-info-rgb) / <alpha-value>)',
        'qr-card': 'rgb(var(--token-qr-bg-rgb) / <alpha-value>)',
        astro: {
          dark: '#030712',
          surface: '#0B0F19',
          border: 'rgba(255, 255, 255, 0.08)',
          card: 'rgba(15, 23, 42, 0.75)',
        },
        crimson: {
          50: '#fef2f2',
          100: '#fee2e2',
          200: '#fecaca',
          300: '#fca5a5',
          400: '#f87171',
          500: '#ef4444',
          600: '#dc2626',
          700: '#b91c1c',
          800: '#991b1b',
          900: '#7f1d1d',
          950: '#450a0a',
          glow: 'rgba(239, 68, 68, 0.25)',
        },
        mint: {
          400: '#34d399',
          500: '#10b981',
          600: '#059669',
        }
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Display"',
          '"SF Pro Text"',
          '"Segoe UI"',
          'Roboto',
          'Helvetica',
          'Arial',
          'sans-serif'
        ],
        mono: [
          '"SF Mono"',
          'ui-monospace',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace'
        ]
      },
      transitionTimingFunction: {
        'apple-spring': 'cubic-bezier(0.16, 1, 0.3, 1)',
        'fluid': 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-in': 'fadeIn 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        'scale-in': 'scaleIn 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        scaleIn: {
          '0%': { opacity: '0', transform: 'scale(0.95)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        }
      }
    },
  },
  plugins: [],
}
