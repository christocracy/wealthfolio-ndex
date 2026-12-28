import { defineConfig } from "vite";

/** One self-contained file, so that running it needs Node and nothing else. */
export default defineConfig({
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: "src/mcp/server.ts", target: "node22", outDir: "dist", emptyOutDir: false, minify: false,
    rollupOptions: { output: { entryFileNames: "ndex-mcp.mjs", format: "es", inlineDynamicImports: true } },
  },
});
