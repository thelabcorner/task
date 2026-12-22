import {findCurrentIdentity,type RecordedProcess} from "./flight-recorder-model.ts";
import type {ProcessRow} from "./processes";

/** Missing current roster means unknown, never "ended". Once available, only
 * a native-identity match confirms survival; recycled PIDs are not matches. */
export function runningRecordedIdentities(
  recorded:readonly RecordedProcess[],
  live:readonly ProcessRow[]|null,
):ReadonlySet<string>|null{
  if(!live)return null;
  const liveByPid=new Map<number,ProcessRow>();
  for(const row of live)liveByPid.set(row.pid,row);
  const running=new Set<string>();
  for(const row of recorded){
    const candidate=liveByPid.get(row.pid);
    if(candidate&&findCurrentIdentity(row,[candidate]))
      running.add(row.pid+":"+(row.creationTicks??row.startedAt));
  }
  return running;
}