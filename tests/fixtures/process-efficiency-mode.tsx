/**
 * Lane-A browser fixture for the composite Efficiency Mode component.
 * It mounts only the lane-owned component with a mocked Tauri invoke bridge;
 * it is not a second app route, process roster or sampler.
 */
import {useEffect,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import type {ProcessRow} from "../../src/lib/processes";
import {
  ProcessEfficiencyModeFields,
  type EfficiencyModeSnapshot,
} from "../../src/components/process-efficiency-mode-fields";

const CREATION_1="134379700000000181";
const CREATION_2="134379700000000182";
const CREATION_3="134379700000000183";

type FixtureRow=ProcessRow&{
  fixtureMutable:boolean;
  fixtureBlockReason:string|null;
  fixturePriorityClass:string;
  fixtureControlMask:number;
  fixtureEcoStateMask:number;
};

const rows:FixtureRow[]=[
  {pid:6101,parentPid:null,startedAt:1760000000,creationTicks:CREATION_1,
    name:"eff-test.exe",executable:"C:\\Tests\\eff-test.exe",cpu:1,cpuReady:true,
    cpuTimeMs:2500,cycleCpu:null,memory:8192,workingSet:16384,virtualMemory:1048576,
    readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0,
    fixtureMutable:true,fixtureBlockReason:null,fixturePriorityClass:"belowNormal",
    fixtureControlMask:4,fixtureEcoStateMask:4},
  {pid:6102,parentPid:null,startedAt:1760000001,creationTicks:CREATION_2,
    name:"protected-test.exe",executable:"C:\\Tests\\protected-test.exe",cpu:0,
    cpuReady:true,cpuTimeMs:900,cycleCpu:null,memory:4096,workingSet:8192,
    virtualMemory:1048576,readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,
    writtenBytesTotal:0,fixtureMutable:false,
    fixtureBlockReason:"Windows protected/PPL processes cannot be modified by Task",
    fixturePriorityClass:"normal",fixtureControlMask:4,fixtureEcoStateMask:4},
  {pid:6103,parentPid:null,startedAt:1760000002,creationTicks:CREATION_3,
    name:"already-efficient.exe",executable:"C:\\Tests\\already-efficient.exe",
    cpu:0,cpuReady:true,cpuTimeMs:500,cycleCpu:null,memory:4096,workingSet:8192,
    virtualMemory:1048576,readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,
    writtenBytesTotal:0,fixtureMutable:true,fixtureBlockReason:null,
    fixturePriorityClass:"idle",fixtureControlMask:5,fixtureEcoStateMask:5},
];

const PRIORITY_CODES:Record<string,number>={
  idle:0x40,belowNormal:0x4000,normal:0x20,aboveNormal:0x8000,high:0x80,realtime:0x100,
};
const PRIORITY_LABELS:Record<string,string>={
  idle:"Low",belowNormal:"Below normal",normal:"Normal",aboveNormal:"Above normal",
  high:"High",realtime:"Realtime",
};
function snapshot(
  row:FixtureRow,
  priorityClass=row.fixturePriorityClass,
  controlMask=row.fixtureControlMask,
  ecoStateMask=row.fixtureEcoStateMask,
):EfficiencyModeSnapshot{
  const ecoMode=(controlMask&1)===0?"automatic":((ecoStateMask&1)!==0?"eco":"high");
  const low=priorityClass==="idle";
  const eco=ecoMode==="eco";
  return {
    creationTicks:row.creationTicks!,
    priorityClass,
    priorityClassCode:PRIORITY_CODES[priorityClass]??0x20,
    taskManagerPriorityLabel:PRIORITY_LABELS[priorityClass]??"Unavailable",
    controlMask,
    ecoStateMask,
    ecoMode,
    efficiencyMode:!(priorityClass in PRIORITY_CODES)?"unknown":
      low&&eco?"efficiency":!low&&!eco?"baseline":"partial",
    mutable:row.fixtureMutable,
    mutationBlockReason:row.fixtureBlockReason,
    source:"lane-A browser fixture",
  };
}

function App(){
  const [index,setIndex]=useState(0);
  const [failure,setFailure]=useState<string|null>(null);
  const [snapshots,setSnapshots]=useState<EfficiencyModeSnapshot[]>(()=>rows.map(row=>snapshot(row)));
  const latest=useRef({failure,snapshots});
  latest.current={failure,snapshots};
  useEffect(()=>{
    (window as unknown as {__efficiencyInvoke:(command:string,args:Record<string,unknown>)=>Promise<unknown>})
      .__efficiencyInvoke=async(command,args)=>{
        const calls=(window as unknown as {__efficiencyCalls:{
          reads:unknown[];sets:unknown[];
        }}).__efficiencyCalls;
        if(command==="get_process_efficiency_mode"){
          calls.reads.push(args);
          const found=rows.findIndex(row=>row.pid===args.pid);
          if(found<0||rows[found].creationTicks!==args.creationTicks)
            throw new Error("Wrong process identity rejected");
          return {...latest.current.snapshots[found]};
        }
        if(command==="set_process_efficiency_mode_exact"){
          calls.sets.push({...args});
          const found=rows.findIndex(row=>row.pid===args.pid);
          if(found<0||rows[found].creationTicks!==args.creationTicks)
            throw new Error("Wrong process identity rejected");
          const current=latest.current.snapshots[found];
          if(args.expectedPriorityClass!==current.priorityClass||
            args.expectedControlMask!==current.controlMask||
            args.expectedStateMask!==current.ecoStateMask)
            throw new Error("Process EcoQoS policy changed since inspection; refresh and retry.");
          if(latest.current.failure)throw new Error(latest.current.failure);
          const next=snapshot(rows[found],
            String(args.targetPriorityClass),
            Number(args.targetControlMask),
            Number(args.targetStateMask));
          setSnapshots(old=>old.map((value,at)=>at===found?next:value));
          return {...next};
        }
        return null;
      };
  },[]);
  const row=rows[index];
  return <div style={{padding:24,maxWidth:520}}>
    <nav style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>
      <button type="button" onClick={()=>setIndex((index+1)%rows.length)}>
        Next process
      </button>
      <button type="button" onClick={()=>setFailure(
        "Process EcoQoS policy changed since inspection; refresh and retry.")}>
        Inject composite failure
      </button>
      <button type="button" onClick={()=>setFailure(null)}>Clear failure</button>
      <span>A fixture only; no operating-system mutation.</span>
    </nav>
    <div data-testid="active-process">{row.name}</div>
    <ProcessEfficiencyModeFields key={row.pid} row={row}/>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App/>);
