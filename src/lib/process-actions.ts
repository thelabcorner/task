/** Explicitly supported priority classes. Realtime intentionally excluded. */
export const PROCESS_PRIORITY_CHOICES = [
  {value:"high",label:"High",description:"May impact system responsiveness"},
  {value:"aboveNormal",label:"Above normal"},
  {value:"normal",label:"Normal"},
  {value:"belowNormal",label:"Below normal"},
  {value:"idle",label:"Low"},
] as const;
export type ProcessPriorityClass = typeof PROCESS_PRIORITY_CHOICES[number]["value"];
export type ProcessPrioritySnapshot = {creationTicks:string;priorityClass:string};
export function priorityLabel(className:string):string {
  if(className==="realtime")return "Realtime (read-only)";
  return PROCESS_PRIORITY_CHOICES.find(x=>x.value===className)?.label??"Unavailable";
}
