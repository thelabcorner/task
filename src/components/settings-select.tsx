import {cn} from "../lib/utils";
import {CompactSelect,type CompactSelectProps} from "./compact-select";

/** Settings only specializes trigger geometry, never popup rendering. */
export function SettingsSelect<T extends string | number>({className,...props}:CompactSelectProps<T>){
  return <CompactSelect {...props} className={cn("task-settings-select",className)}/>;
}
