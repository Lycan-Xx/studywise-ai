import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import path from "path";
import { fileURLToPath } from "url";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envDir = path.resolve(__dirname, "..");

/**
 * Every VITE_* variable can end up in the public JavaScript bundle, so a
 * secret must never have that prefix. Fail the build instead of shipping one.
 * The Supabase anon key is designed to be public (it is protected by RLS).
 */
const PUBLIC_VITE_VARS = new Set(["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY", "VITE_API_URL", "VITE_SITE_URL", "VITE_APP_NAME"]);
function noSecretsInBundle(): Plugin {
  return {
    name: "no-secrets-in-bundle",
    apply: "build",
    config(_config, { mode }) {
      const env = loadEnv(mode, envDir, "VITE_");
      const leaking = Object.entries(env)
        .filter(([name, value]) => value && !PUBLIC_VITE_VARS.has(name))
        .filter(([name]) => /KEY|SECRET|TOKEN|PASSWORD|SERVICE_ROLE/i.test(name))
        .map(([name]) => name);
      if (leaking.length) {
        throw new Error(
          `Refusing to build: ${leaking.join(", ")} would be published in the client bundle. ` +
            "Remove these VITE_ variables (from .env and the Netlify environment) — the server " +
            "reads the un-prefixed names — and rotate any key that was deployed before."
        );
      }
    },
  };
}

export default defineConfig(async () => ({
  plugins: [
    noSecretsInBundle(),
    react(),
    runtimeErrorOverlay(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: [
        "favicon.ico",
        "favicon.svg",
        "apple-touch-icon-180x180.png",
        "pwa-64x64.png",
        "pwa-192x192.png",
        "pwa-512x512.png",
        "maskable-icon-512x512.png",
      ],
      manifest: {
        name: "StudyWise AI",
        short_name: "StudyWise",
        description: "Generate personalized tests and study materials from any text with AI.",
        theme_color: "#8e44ad",
        background_color: "#ffffff",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "/pwa-64x64.png", sizes: "64x64", type: "image/png" },
          { src: "/pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "/pwa-512x512.png", sizes: "512x512", type: "image/png" },
          { src: "/maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // The main app chunk is ~2.2 MB; keep it in the offline precache.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        globPatterns: ["**/*.{js,mjs,css,html,ico,png,svg,webmanifest,woff,woff2,ttf,eot}"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [(await import("@replit/vite-plugin-cartographer")).cartographer()]
      : []),
  ],
  envDir, // Look for .env files in the project root
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "../client/src"),
      "@shared": path.resolve(__dirname, "../shared"),
      "@assets": path.resolve(__dirname, "../attached_assets"),
    },
  },
  root: path.resolve(__dirname, "../client"),
  build: {
    outDir: path.resolve(__dirname, "../dist/public"),
    emptyOutDir: true,
  },
  server: {
    port: 8080,
    host: true, // Allow all hosts
    proxy: {
      "/api": {
        target: process.env.VITE_API_URL || "http://localhost:5000",
        changeOrigin: true,
        secure: false,
      },
    },
    allowedHosts: [
      "*", // Allow all hosts
      "6844a182-fd51-4b7c-9740-8690830e1d7d-00-1e0r0uvp0d3y9.worf.replit.dev", // Specific Replit host", // Specific Replit host
    ],
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
}));
