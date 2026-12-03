/** Tailwind v3 config (moved from the former inline `tailwind.config` in index.html).
 *  Build with: npm run build:css  →  assets/tailwind.css (committed; GitHub Pages needs no build step). */
module.exports = {
  content: ['./index.html', './js/**/*.js'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Noto Sans TC', 'sans-serif'],
      },
      colors: {
        studio: {
          bg: '#09090B',
          card: '#121215',
          elevated: '#18181C',
          border: '#27272A',
          gold: '#F59E0B',
          goldHover: '#D97706',
          crimson: '#991B1B',
          crimsonLight: '#FCA5A5',
        }
      }
    }
  },
  plugins: []
};
