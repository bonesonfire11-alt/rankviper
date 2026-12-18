/** RankViper static Tailwind build — replaces cdn.tailwindcss.com (dev runtime).
 *  Rebuild: npx tailwindcss -i ./src/tw-input.css -o ./web/assets/app.css --minify
 */
module.exports = {
  content: ['./web/**/*.html', './web/**/*.js', './scripts/lib/shell.mjs'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        display: ['Fraunces', 'Georgia', 'serif'],
      },
      colors: {
        paper: '#faf8f3',
        card: '#fffefb',
        line: '#e8e2d5',
        venom: '#c8f169',
        pine: {
          50: '#edf5f0', 100: '#d8ebe0', 200: '#a8d4bd', 300: '#6fb894',
          400: '#3d9870', 500: '#1d7a55', 600: '#136545', 700: '#0e4f38',
          800: '#0a3d2b', 900: '#072c1f',
        },
        ink: { 900: '#161d19', 800: '#232a26', 700: '#3a463f', 600: '#545f58', 500: '#67726a', 400: '#98a29a', 300: '#b8beb6' },
        // legacy aliases used by dashboard pages — identical values
        brand: {
          50: '#edf5f0', 100: '#d8ebe0', 200: '#a8d4bd', 300: '#6fb894',
          400: '#3d9870', 500: '#1d7a55', 600: '#136545', 700: '#0e4f38', 800: '#0a3d2b',
        },
        cream: { 50: '#faf8f3', 100: '#f2efe6' },
      },
    },
  },
  plugins: [],
};
