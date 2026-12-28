import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Wealthfolio supplies these inside the add-on sandbox. */
const external = [
  "@wealthfolio/addon-sdk", "@wealthfolio/ui", "react", "react-dom", "react-dom/client",
  "react/jsx-dev-runtime", "react/jsx-runtime",
];

export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: ["chrome107", "edge107", "firefox104", "safari16"],
    lib: { entry: "src/addon.tsx", fileName: () => "addon.js", formats: ["es"] },
    outDir: "dist",
    minify: true,
    sourcemap: false,
    // pdf.js is loaded on demand in development; one file is simpler to audit and install.
    rollupOptions: { external, output: { inlineDynamicImports: true } },
  },
});
