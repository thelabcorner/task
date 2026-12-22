/** Processes table density is independent of sampling, columns and selection.
 * The old boolean 'dense' preference maps to Medium (30px) and Wide (36px). */
export const PROCESS_DENSITIES = ["compact","medium","wide"] as const;
export type ProcessDensity = typeof PROCESS_DENSITIES[number];
export const PROCESS_DENSITY_OPTIONS = [
  {value:"compact",label:"Compact",description:"18 px · maximum visible rows"},
  {value:"medium",label:"Medium",description:"30 px · previous dense layout"},
  {value:"wide",label:"Wide",description:"36 px · previous comfortable layout"},
] as const;
export function processRowHeight(density:ProcessDensity):18|30|36{
  return density==="compact"?18:density==="medium"?30:36;
}
export function nextProcessDensity(density:ProcessDensity):ProcessDensity{
  return density==="compact"?"medium":density==="medium"?"wide":"compact";
}
export function legacyProcessDensity(dense:boolean):ProcessDensity{
  return dense?"medium":"wide";
}
