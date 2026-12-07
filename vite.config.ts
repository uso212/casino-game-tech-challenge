import legacy from "@vitejs/plugin-legacy";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  // Relative URLs so the build works from any folder, e.g. GitHub Pages
  base: "./",
  plugins: [
    legacy({
      targets: ["defaults", "not IE 11", "Android >= 8", "Chrome >= 69"],
      modernTargets: ["defaults", "not IE 11", "Android >= 8", "Chrome >= 69"],
      modernPolyfills: true,
    }),
  ],
  server: {
    port: 8080,
    open: true,
  },
});
