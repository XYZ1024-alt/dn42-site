import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules[\\/](react|react-dom|scheduler|wouter|regexparam|use-sync-external-store)[\\/]/,
            },
            {
              name: "ui-vendor",
              test: /node_modules[\\/](radix-ui|@radix-ui|lucide-react|@sankyu|class-variance-authority|clsx|tailwind-merge)[\\/]/,
            },
            {
              name: "data-vendor",
              test: /node_modules[\\/](zod|swr)[\\/]/,
            },
            {
              name: "map-vendor",
              test: /node_modules[\\/](d3-geo|d3-array|topojson-client|world-atlas)[\\/]/,
            },
            {
              name: "shiki-vendor",
              test: /node_modules[\\/](@shikijs|oniguruma-to-es|hast-util-to-html|property-information|comma-separated-tokens|space-separated-tokens|stringify-entities|character-entities)[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
      },
      "/healthz": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
});
