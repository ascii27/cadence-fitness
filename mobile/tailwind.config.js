/** Cadence design tokens ("athletic instrument"), carried over from the web app. */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        ink: "#0b0b0d",
        "ink-2": "#101013",
        surface: "#151519",
        "surface-2": "#1c1c22",
        line: "#2a2a31",
        "line-bright": "#3a3a44",
        text: "#f3f1ec",
        muted: "#9b9aa3",
        faint: "#6a6a73",
        ember: "#ff5c38",
        "ember-soft": "#ff8a6a",
        go: "#36d399",
        amber: "#fbbf24",
        rose: "#fb5c74",
        sky: "#5cc7ff",
      },
      borderRadius: { card: "20px" },
      fontFamily: { mono: ["Menlo"] },
    },
  },
  plugins: [],
};
