/**
 * shadcn/ui base colours (Zinc, Slate, Stone, Gray, Neutral), dark and light. Monochrome: no accent.
 * Data only: theme-system.ts maps each seed onto Task's tokens (shadcnColors).
 */
import type { NeutralScale, ResourceInk, ShadcnSeed } from "./theme-system.ts";

/** Chart ink for dark seeds: CPU, Memory, Disk, Network, GPU. */
const DARK_CHARTS: ResourceInk = ["#60a5fa", "#a78bfa", "#2dd4bf", "#f472b6", "#fb923c"];
/** Chart ink for light seeds: CPU, Memory, Disk, Network, GPU. */
const LIGHT_CHARTS: ResourceInk = ["#2563eb", "#7c3aed", "#0d9488", "#db2777", "#ea580c"];

// Tailwind CSS v3 neutral ramps: 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950.
const ZINC: NeutralScale = ["#fafafa", "#f4f4f5", "#e4e4e7", "#d4d4d8", "#a1a1aa", "#71717a", "#52525b", "#3f3f46", "#27272a", "#18181b", "#09090b"];
const SLATE: NeutralScale = ["#f8fafc", "#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8", "#64748b", "#475569", "#334155", "#1e293b", "#0f172a", "#020617"];
const STONE: NeutralScale = ["#fafaf9", "#f5f5f4", "#e7e5e4", "#d6d3d1", "#a8a29e", "#78716c", "#57534e", "#44403c", "#292524", "#1c1917", "#0c0a09"];
const GRAY: NeutralScale = ["#f9fafb", "#f3f4f6", "#e5e7eb", "#d1d5db", "#9ca3af", "#6b7280", "#4b5563", "#374151", "#1f2937", "#111827", "#030712"];
const NEUTRAL: NeutralScale = ["#fafafa", "#f5f5f5", "#e5e5e5", "#d4d4d4", "#a3a3a3", "#737373", "#525252", "#404040", "#262626", "#171717", "#0a0a0a"];

export const SHADCN_NEUTRAL_SEEDS: readonly ShadcnSeed[] = [
  // Zinc: shadcn/ui default
  { id: "shadcn-zinc", name: "Zinc", mode: "dark", scale: ZINC, charts: DARK_CHARTS },
  { id: "shadcn-zinc-light", name: "Zinc Light", mode: "light", scale: ZINC, charts: LIGHT_CHARTS },

  // Slate
  { id: "shadcn-slate", name: "Slate", mode: "dark", scale: SLATE, charts: DARK_CHARTS },
  { id: "shadcn-slate-light", name: "Slate Light", mode: "light", scale: SLATE, charts: LIGHT_CHARTS },

  // Stone
  { id: "shadcn-stone", name: "Stone", mode: "dark", scale: STONE, charts: DARK_CHARTS },
  { id: "shadcn-stone-light", name: "Stone Light", mode: "light", scale: STONE, charts: LIGHT_CHARTS },

  // Gray
  { id: "shadcn-gray", name: "Gray", mode: "dark", scale: GRAY, charts: DARK_CHARTS },
  { id: "shadcn-gray-light", name: "Gray Light", mode: "light", scale: GRAY, charts: LIGHT_CHARTS },

  // Neutral
  { id: "shadcn-neutral", name: "Neutral", mode: "dark", scale: NEUTRAL, charts: DARK_CHARTS },
  { id: "shadcn-neutral-light", name: "Neutral Light", mode: "light", scale: NEUTRAL, charts: LIGHT_CHARTS },
];
