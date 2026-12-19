/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          950: '#070E1F',
          900: '#0B1630',
          800: '#122147',
          700: '#1A2E5E',
          600: '#243E7A',
        },
        ivory: {
          50: '#FFFDF9',
          100: '#FAF6EE',
          200: '#F2EADA',
          300: '#E6DAC2',
        },
        champagne: {
          200: '#F3E3B3',
          300: '#EAD088',
          400: '#D4AF37',
          500: '#B89124',
          600: '#947218',
        },
      },
      fontFamily: {
        display: ['"Cormorant Garamond"', 'Georgia', 'serif'],
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      boxShadow: {
        gold: '0 0 0 1px rgba(212, 175, 55, 0.25), 0 12px 30px -10px rgba(7, 14, 31, 0.65)',
        ivory: '0 10px 30px -12px rgba(7, 14, 31, 0.35)',
      },
    },
  },
  plugins: [],
};
