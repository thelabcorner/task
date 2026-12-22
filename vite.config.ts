import { defineConfig } from "vite";
import process from "node:process";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { BUILTIN_THEMES, THEME_TOKENS } from "./src/lib/theme-system.ts";
const host = process.env.TAURI_DEV_HOST;

// Compile only the four boot colors, not the theme registry, into the HTML.
// Legacy palettes deliberately use their actual desktop CSS values.
const bootPalettes = Object.fromEntries(BUILTIN_THEMES.map(({id,colors}) => [id,
  [colors.background, colors["header-surface"], colors.foreground, colors["task-accent"]]]));
bootPalettes.dark = ["#18181b", "#222226", "#fafafa", "#80b5ee"];
bootPalettes.light = ["#ffffff", "#fafafa", "#09090b", "#3578bd"];

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss(), {
    name: "task-boot-palette",
    transformIndexHtml() {
      return [{ tag: "meta", attrs: { name: "task-boot-palettes", content: JSON.stringify({ palettes: bootPalettes, tokens: THEME_TOKENS }) }, injectTo: "head-prepend" }];
    },
  }],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 17320,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 17321,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
