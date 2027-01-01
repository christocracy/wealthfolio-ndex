import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

/** Wealthfolio supplies these inside the add-on sandbox. */
const external = [
  "@wealthfolio/addon-sdk", "@wealthfolio/ui", "react", "react-dom", "react-dom/client",
  "react/jsx-dev-runtime", "react/jsx-runtime",
];

/** Every library in the add-on must be in the license file that goes with it. */
const licenses: Plugin = {
  name: "licenses",
  generateBundle(_, bundle) {
    const listed = readFileSync("THIRD-PARTY-LICENSES.txt", "utf8");
    const modules = Object.values(bundle).flatMap((o) => (o.type === "chunk" ? Object.keys(o.modules) : []));
    const used = new Set(modules.flatMap((id) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id)?.[1] ?? []));
    const missing = [...used].filter((name) => !listed.includes(`\n${name}: `));
    if (missing.length) this.error(`THIRD-PARTY-LICENSES.txt lacks ${missing.join(", ")}`);
  },
};

export default defineConfig({
  plugins: [react(), licenses],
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
