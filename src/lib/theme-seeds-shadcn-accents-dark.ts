/**
 * shadcn/ui colour themes on the Zinc base, dark mode.
 * Data only: theme-system.ts maps each seed onto Task's tokens (shadcnColors).
 */
import type { NeutralScale, ResourceInk, ShadcnSeed } from "./theme-system.ts";

/** Tailwind zinc 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950. */
const ZINC: NeutralScale = ["#fafafa","#f4f4f5","#e4e4e7","#d4d4d8","#a1a1aa","#71717a","#52525b","#3f3f46","#27272a","#18181b","#09090b"];

/** Tailwind 400-shade chart ink. */
const blue = "#60a5fa";
const violet = "#a78bfa";
const teal = "#2dd4bf";
const pink = "#f472b6";
const orange = "#fb923c";
const sky = "#38bdf8";
const green = "#4ade80";
const rose = "#fb7185";

/** Chart ink per theme, in Task order: CPU, Memory, Disk, Network, GPU. */
const CHARTS_BLUE: ResourceInk = [blue,violet,teal,pink,orange];
const CHARTS_VIOLET: ResourceInk = [violet,blue,teal,pink,orange];
const CHARTS_GREEN: ResourceInk = [green,violet,sky,pink,orange];
const CHARTS_ROSE: ResourceInk = [rose,violet,teal,sky,orange];
const CHARTS_ORANGE: ResourceInk = [orange,violet,teal,pink,sky];

export const SHADCN_ACCENT_DARK_SEEDS: readonly ShadcnSeed[] = [
  // Default chart order; CPU carries the blue accent family.
  {id:"shadcn-zinc-blue",name:"Zinc Blue",mode:"dark",scale:ZINC,accent:"#3b82f6",charts:CHARTS_BLUE},
  // CPU takes the violet accent; Memory moves to blue so the two stay distinct.
  {id:"shadcn-zinc-violet",name:"Zinc Violet",mode:"dark",scale:ZINC,accent:"#8b5cf6",charts:CHARTS_VIOLET},
  // Teal dropped for sky: teal sits too close to the green CPU accent.
  {id:"shadcn-zinc-green",name:"Zinc Green",mode:"dark",scale:ZINC,accent:"#22c55e",charts:CHARTS_GREEN},
  // Network moves to sky so it doesn't collide with the rose accent; pink is dropped for the same reason.
  {id:"shadcn-zinc-rose",name:"Zinc Rose",mode:"dark",scale:ZINC,accent:"#f43f5e",charts:CHARTS_ROSE},
  // Orange takes CPU; blue is dropped and GPU moves to sky to avoid a second warm hue.
  {id:"shadcn-zinc-orange",name:"Zinc Orange",mode:"dark",scale:ZINC,accent:"#f97316",charts:CHARTS_ORANGE},
];
