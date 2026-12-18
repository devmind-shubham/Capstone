/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the API runs on port 4000; the proxy keeps requests same-origin,
// so the session cookie works without extra CORS setup.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: false,
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:4000" },
  },
});
