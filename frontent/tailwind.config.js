export default {
  content: [
    "./index.html",
    "./src/**/*.{js,jsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: "#10b981", // Primary brand emerald
          primary: "#10b981",
          forest: "#15803d",  // Deep agricultural forest green
          dark: "#059669",
          light: "#34d399",
        },
        surface: {
          DEFAULT: "#1e293b",
          primary: "#0f172a",   // Primary dark canvas
          secondary: "#1e293b", // Secondary card surface
          card: "#1e293b",
          border: "rgba(255, 255, 255, 0.1)",
          hover: "rgba(255, 255, 255, 0.05)",
        },
        neutral: {
          canvas: "#0f172a",
          card: "#1e293b",
          border: "rgba(255, 255, 255, 0.1)",
          muted: "#94a3b8",
        },
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.5rem',
      },
      boxShadow: {
        brand: "0 10px 25px -5px rgba(16, 185, 129, 0.25)",
        elevated: "0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.5)",
      },
    },
  },
  plugins: [],
};
