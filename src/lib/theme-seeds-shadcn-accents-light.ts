/**
 * shadcn/ui colour themes on the Zinc base, light mode.
 * Data only: theme-system.ts maps each seed onto Task's tokens (shadcnColors).
 */
import type { NeutralScale, ResourceInk, ShadcnSeed } from "./theme-system.ts";

/** Tailwind zinc 50 through 950. */
const ZINC: NeutralScale = ["#fafafa","#f4f4f5","#e4e4e7","#d4d4d8","#a1a1aa","#71717a","#52525b","#3f3f46","#27272a","#18181b","#09090b"];

/** Tailwind 600-shade chart inks. */
const blue = "#2563eb";
const violet = "#7c3aed";
const teal = "#0d9488";
const pink = "#db2777";
const orange = "#ea580c";
const sky = "#0284c7";

/** Default chart order: CPU, Memory, Disk, Network, GPU. */
const BASE_CHARTS: ResourceInk = [blue,violet,teal,pink,orange];

export const SHADCN_ACCENT_LIGHT_SEEDS: readonly ShadcnSeed[] = [
  // Base chart order: CPU takes the blue accent, no swap needed.
  {id:"shadcn-zinc-blue-light",name:"Zinc Blue Light",mode:"light",scale:ZINC,accent:"#2563eb",charts:BASE_CHARTS},
  // CPU takes the violet accent; Memory moves to blue so violet is not used twice.
  {id:"shadcn-zinc-violet-light",name:"Zinc Violet Light",mode:"light",scale:ZINC,accent:"#7c3aed",charts:[violet,blue,teal,pink,orange]},
  // CPU takes the green accent; Disk moves to sky so it doesn't read as a teal twin of the green CPU.
  {id:"shadcn-zinc-green-light",name:"Zinc Green Light",mode:"light",scale:ZINC,accent:"#16a34a",charts:["#16a34a",violet,sky,pink,orange]},
  // Network moves to sky so it doesn't collide with the rose accent.
  {id:"shadcn-zinc-rose-light",name:"Zinc Rose Light",mode:"light",scale:ZINC,accent:"#e11d48",charts:["#e11d48",violet,teal,sky,orange]},
  // GPU moves to sky so orange is not used for both CPU and GPU.
  {id:"shadcn-zinc-orange-light",name:"Zinc Orange Light",mode:"light",scale:ZINC,accent:"#ea580c",charts:[orange,violet,teal,pink,sky]},
];
