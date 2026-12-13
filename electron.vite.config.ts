import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()],
    // Emit every asset as a file, never a data: URI, so the CSP can stay 'self' only.
    build: { assetsInlineLimit: 0 },
  },
});
