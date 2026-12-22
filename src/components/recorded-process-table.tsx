import { SearchField } from "./ui/workbench";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {GitBranch,History,Info,ListFilter,RefreshCw,HelpCircle} from "lucide-react";
import {ProcessTable} from "./process-table";
import {ProcessContextMenu} from "./process-context-menu";
import {ProcessColumnPicker} from "./process-column-picker";
import {CompactSelect,type SelectOption} from "./compact-select";
import {Button} from "./ui/button";
import type {RecorderFrame,RecordedProcess} from "../lib/flight-recorder-model";
import {findCurrentIdentity} from "../lib/flight-recorder-model";
import {recordedProcessRows,recordedProcessIdentity,compareRecordedRows} from "../lib/flight-recorder-presenters";
import type {Snapshot,ProcessRow,SortKey} from "../lib/processes";
import {processKey,systemCpuValue} from "../lib/processes";
import {ProcessViewIndex,type ReorderMode} from "../lib/process-view";
import {compileProcessQuery} from "../lib/process-query";
import {includeAncestors} from "../lib/process-tree";
import {resolveProcessSubtree,subtreeParentKeys} from "../lib/process-tree-context";
import {applyProcessSelection,EMPTY_PROCESS_SELECTION,reconcileProcessSelection,
  selectAllDisplayedProcesses,singleProcessSelection,type ProcessSelectionState}
  from "../lib/process-selection";
import {PROCESS_COLUMN_PRESETS}
  from "../lib/process-columns";
import {useWorkspacePreference} from "../lib/workspace-preferences";
import {recorderHeaderHistory} from "../lib/recorder-header-history";
import {runningRecordedIdentities} from "../lib/recorder-process-status";

const ORDER_OPTIONS:readonly SelectOption<ReorderMode>[]=[
  {value:"stable",label:"Stable",description:"Hold row ordering across captured frames"},
  {value:"interval",label:"Every 5 seconds",description:"Periodically re-rank recorded leaders"},
  {value:"live",label:"Live sort",description:"Re-rank at each selected frame"},
];
const STORAGE_TREE="task.recorder.tree.v1";
type Menu={x:number;y:number;key:string;visibleBranch:readonly string[]} | null;
const writable=(key:string,value:string)=>{try{localStorage.setItem(key,value);}catch{/* Session-only settings. */}};
function recordedCopy(rows:readonly ProcessRow[],kind:"pid"|"name"|"path"|"summary"):string{
  if(kind==="pid")return rows.map(row=>String(row.pid)).join("\n");
  if(kind==="name")return rows.map(row=>row.name).join("\n");
  if(kind==="path")return rows.map(row=>row.executable??"").join("\n");
  return ["Name\tPID\tImage path\tCPU time (%)\tMemory (B)\tI/O total (B/s)",
    ...rows.map(row=>[row.name,row.pid,row.executable??"",row.cpu,row.memory,
      row.recordedIoBytesPerSec??""].join("\t"))].join("\n");
}

/** Same virtual grid, selection model, query grammar, tree resolver and context
 * menu as Processes. A bounded historical leader roster is never substituted
 * with live rows, even when the PID has been reused. */
export function RecordedProcessTable({frame,frames,following,live,selectedKey,onSelect,onInspectLive,onTrace,onOpenLiveContext}:{
  frame:RecorderFrame|null;
  frames:readonly RecorderFrame[];
  following:boolean;
  live:Snapshot|null;
  selectedKey:string|null;
  onSelect:(key:string|null)=>void;
  onInspectLive:(row:RecordedProcess)=>void;
  onTrace:(row:RecordedProcess)=>void;
  onOpenLiveContext?:(row:RecordedProcess,x:number,y:number,
    selected:readonly RecordedProcess[])=>void;
}){
  // Same source of truth as the live Processes workspace. Visibility and
  // ordering changes propagate in both directions without another subscriber,
  // storage key, polling loop, or layout migration. Widths remain independent.
  const [columns,setColumns]=useWorkspacePreference("visibleColumns");
  const [columnOrder]=useWorkspacePreference("processColumnOrder");
  const [sortKey,setSortKey]=useState<SortKey>("cpu");
  const [descending,setDescending]=useState(true);
  const [query,setQuery]=useState("");
  const [queryHelp,setQueryHelp]=useState(false);
  const [statusFilter,setStatusFilter]=useState<"all"|"running"|"ended">("all");
  const [treeMode,setTreeMode]=useState(()=>{
    try{return localStorage.getItem(STORAGE_TREE)!=="false";}catch{return true;}
  });
  const [collapsed,setCollapsed]=useState<ReadonlySet<string>>(()=>new Set());
  const [selection,setSelection]=useState<ProcessSelectionState>(EMPTY_PROCESS_SELECTION);
  const [menu,setMenu]=useState<Menu>(null);
  const [reorderMode,setReorderMode]=useState<ReorderMode>("stable");
  const [interacting,setInteracting]=useState(false);
  const [epoch,setEpoch]=useState(0);
  const [dense,setDense]=useWorkspacePreference("dense");
  const viewIndex=useRef(new ProcessViewIndex());
  const observed=useMemo(()=>recordedProcessRows(frame),[frame]);
  const history=useMemo(()=>recorderHeaderHistory(frames,frame),[frames,frame]);
  const recordedByKey=useMemo(()=>{
    const found=new Map<string,RecordedProcess>();
    if(frame)for(const source of [frame.topCpu,frame.topMemory??[],frame.topIo]){
      for(const row of source)found.set(recordedProcessIdentity(row),row);
    }
    return found;
  },[frame]);
  const runningKeys=useMemo(()=>runningRecordedIdentities(
    [...recordedByKey.values()],live?.rows??null),[recordedByKey,live?.rows]);
  const runningCount=useMemo(()=>runningKeys?observed.reduce(
    (n,row)=>n+(runningKeys.has(processKey(row))?1:0),0):0,
  [observed,runningKeys]);
  const allKeys=useMemo(()=>new Set(observed.map(processKey)),[observed]);
  useEffect(()=>{
    setSelection(current=>reconcileProcessSelection(current,allKeys));
  },[allKeys]);
  const queryResult=useMemo(()=>compileProcessQuery(query),[query]);
  // ProcessViewIndex handles identity-stable ordering and query compilation;
  // the injected comparator preserves missing historical values below readings.
  const viewResult=useMemo(()=>viewIndex.current.update(observed,{
    query,sortKey,descending,reorder:reorderMode,intervalMs:5000,
    now:frame?.capturedAt??0,hold:interacting,epoch,compare:compareRecordedRows,
  }),[observed,query,sortKey,descending,reorderMode,frame?.capturedAt,interacting,epoch]);
  const rows=useMemo(()=>{
    const matching=statusFilter==="all"||runningKeys===null?viewResult.rows
      :viewResult.rows.filter(row=>runningKeys.has(processKey(row))===(statusFilter==="running"));
    return treeMode&&(query.trim()||statusFilter!=="all")&&!queryResult.error
    ?includeAncestors(observed,matching)
      .sort((a,b)=>compareRecordedRows(a,b,sortKey,descending))
    :matching;
  },[treeMode,query,queryResult,observed,viewResult.rows,sortKey,descending,statusFilter,runningKeys]);
  const selectedRows=useMemo(()=>observed.filter(row=>selection.keys.has(processKey(row))),
    [observed,selection.keys]);
  const onSelection=useCallback((gesture:Parameters<typeof applyProcessSelection>[1])=>{
    const next=applyProcessSelection(selection,gesture);
    setSelection(next);onSelect(next.active);
  },[selection,onSelect]);
  const onAll=useCallback((keys:readonly string[])=>{
    const next=selectAllDisplayedProcesses(keys);
    setSelection(next);onSelect(next.active);
  },[onSelect]);
  const onKeepSelection=useCallback((visible:ReadonlySet<string>)=>{
    setSelection(current=>{
      const next=reconcileProcessSelection(current,visible);
      if(next!==current&&next.active!==current.active)onSelect(next.active);
      return next;
    });
  },[onSelect]);
  const clearSelection=useCallback(()=>{
    setSelection(EMPTY_PROCESS_SELECTION);onSelect(null);
  },[onSelect]);
  const onSort=useCallback((key:SortKey)=>{
    if(key===sortKey)setDescending(value=>!value);
    else{setSortKey(key);setDescending(key!=="name"&&key!=="pid"&&key!=="executable");}
  },[sortKey]);
  const onChangeColumns=setColumns;
  useEffect(()=>{
    // Column visibility is global but this table's sort choice is local:
    // don't continue sorting by a hidden historical column.
    if(!columns.includes(sortKey)){
      setSortKey(columns.includes("cpu")?"cpu":"name");
      setDescending(columns.includes("cpu"));
    }
  },[columns,sortKey]);
  const toggleTree=useCallback((key:string)=>{
    setCollapsed(previous=>{
      const next=new Set(previous);
      if(next.has(key))next.delete(key);else next.add(key);
      return next;
    });
  },[]);
  const changeTree=useCallback(()=>{
    setTreeMode(previous=>{writable(STORAGE_TREE,String(!previous));return !previous;});
  },[]);
  const inspect=useCallback((key:string)=>{
    const row=recordedByKey.get(key);
    if(!row)return;
    onSelect(key);
    if(findCurrentIdentity(row,live?.rows??[]))onInspectLive(row);
    else onTrace(row);
  },[recordedByKey,live,onSelect,onInspectLive,onTrace]);
  const openMenu=useCallback((x:number,y:number,key:string,visibleBranch:readonly string[]=[])=>{
    const source=recordedByKey.get(key);
    if(source&&runningKeys?.has(key)&&onOpenLiveContext){
      // Keep the historical inspector in sync even when the action menu is
      // hosted by App for identity-verified live capabilities.
      onSelect(key);
      setMenu(null);
      const selected=selection.keys.has(key)?[...selection.keys]
        .map(item=>recordedByKey.get(item)).filter((item):item is RecordedProcess=>!!item):[source];
      onOpenLiveContext(source,x,y,selected);
      return;
    }
    if(!selection.keys.has(key)){
      setSelection(singleProcessSelection(key));
      onSelect(key);
    }
    setMenu({x,y,key,visibleBranch});
  },[selection.keys,onSelect,recordedByKey,runningKeys,onOpenLiveContext]);
  const target=menu?observed.find(row=>processKey(row)===menu.key):null;
  const targetSource=menu?recordedByKey.get(menu.key):null;
  const liveTarget=targetSource?findCurrentIdentity(targetSource,live?.rows??[]):null;
  const contextSelected=target?selectedRows.some(row=>processKey(row)===menu?.key)
    ?selectedRows:[target]:[];
  const treeMembers=menu&&treeMode?resolveProcessSubtree(observed,menu.key):[];
  const tree=treeMembers.length>1&&menu?{
    members:treeMembers,visibleBranch:menu.visibleBranch,expanded:!collapsed.has(menu.key),
  }:undefined;
  const foldTree=(mode:"toggle"|"expand-all"|"collapse-all")=>{
    if(!menu)return;
    if(mode==="toggle"){toggleTree(menu.key);return;}
    const keys=subtreeParentKeys(treeMembers);
    setCollapsed(previous=>{
      const next=new Set(previous);
      for(const key of keys){if(mode==="expand-all")next.delete(key);else next.add(key);}
      return next;
    });
  };
  const copy=(value:string)=>{void navigator.clipboard.writeText(value).catch(()=>{});};
  const bulkCopy=(kind:"pid"|"name"|"path"|"summary")=>copy(recordedCopy(contextSelected,kind));
  const copyTree=()=>copy(recordedCopy(treeMembers.map(item=>item.row),"summary"));

  return <section className="fr-recorded-process-workspace"
    aria-label="Historical process observations in the standard Processes grid">
    <div className="fr-recorded-table-toolbar">
      <div className="fr-recorded-table-title">
        <strong>Recorded processes</strong>
        <span title="Only captured leader identities, not the full roster">
          {observed.length} observed · {frame?.processCount??0} recorded at capture
        </span>
        {frame?.legacyIdleExcluded&&<span role="status"
          title="The original legacy recording is unchanged. PID 0 consumed a leaderboard slot; a missing busy contributor cannot be reconstructed.">
          Legacy idle row excluded · incomplete leaders
        </span>}
        {runningKeys&&<span className="fr-recorded-status-summary"
          title="Exact native process identities compared with the current live roster">
          {runningCount} still running · {observed.length-runningCount} ended
        </span>}
      </div>
      <div className="fr-recorded-table-controls">
        {runningKeys&&<CompactSelect ariaLabel="Filter recorded processes by current status"
          value={statusFilter} onChange={setStatusFilter} options={[
            {value:"all",label:"All statuses"},
            {value:"running",label:"Running"+(runningKeys?" ("+runningCount+")":"")},
            {value:"ended",label:"Ended"+(runningKeys?" ("+(observed.length-runningCount)+")":"")},
          ]}/>}
        <ProcessColumnPicker columns={columns} order={columnOrder}
          onChange={onChangeColumns}/>
        <SearchField className="search-field fr-recorded-search" label="Search recorded processes" processes={observed}
          placeholder="Search recorded processes" clearLabel="Clear recorded search"
          invalid={!!queryResult.error} describedBy={queryResult.error ? "recorded-query-error" : undefined}
          count={viewResult.rows.length}
          onKeyDown={event => {
            if (event.key === "F1" || (event.key === "Escape" && queryHelp)) {
              event.preventDefault();
              event.stopPropagation();
              setQueryHelp(open => !open);
            }
          }}
          value={query} onChange={setQuery}/>
        <Button variant={queryHelp?"secondary":"ghost"} size="icon"
          title="Process query syntax (F1)" aria-label="Process query syntax"
          aria-expanded={queryHelp} onClick={()=>setQueryHelp(value=>!value)}>
          <HelpCircle size={14}/>
        </Button>
        <CompactSelect ariaLabel="Historical row ordering" value={reorderMode}
          options={ORDER_OPTIONS} onChange={setReorderMode}/>
        <Button variant="ghost" size="icon" title="Re-rank recorded processes"
          aria-label="Re-rank recorded processes" onClick={()=>setEpoch(value=>value+1)}>
          <RefreshCw size={14}/>
        </Button>
        <Button variant={treeMode?"secondary":"ghost"} size="icon"
          aria-pressed={treeMode} aria-label="Recorded process tree"
          title="Group observed historical leaders by captured parent PID; unobserved ancestors are omitted"
          onClick={changeTree}><GitBranch size={14}/></Button>
        <Button variant="ghost" size="icon" title={dense?"Comfortable rows":"Compact rows"}
          aria-label="Toggle recorded process row density" onClick={()=>setDense(!dense)}>
          <ListFilter size={14}/>
        </Button>
      </div>
    </div>
    {queryHelp&&<div className="query-assist fr-recorded-query-assist">
      <strong>Process filters</strong>
      <span>AND, OR, -exclude · name:, pid:, path: · cpu&gt;10% · memory&gt;2GiB</span>
    </div>}
    {queryResult.error&&<div id="recorded-query-error" className="query-error" role="alert">{queryResult.error}</div>}
    <div className="fr-recorded-process-grid">
      <ProcessTable historical columnStorageKey="task.recorder.column-widths.v1"
        observedAt={frame?.capturedAt} rows={rows} history={history}
        animateHeaderTrend={following} runningHistoricalKeys={runningKeys}
        dense={dense} visibleColumns={columns} columnOrder={columnOrder}
        onChangeColumns={onChangeColumns} treeMode={treeMode} collapsed={collapsed}
        cpuSampleSource={frame?.memoryKind==="resident"?"sysinfo":"nt-kernel"}
        physicalMemoryBytes={frame?.totalMemory}
        cpuTotal={Number.isFinite(systemCpuValue(frame))?systemCpuValue(frame):undefined} memoryTotal={frame?.totalMemory?frame.usedMemory/frame.totalMemory*100:undefined}
        selectedKey={selection.active&&allKeys.has(selection.active)?selection.active:selectedKey}
        selectedKeys={selection.keys} selectionAnchor={selection.anchor}
        sortKey={sortKey} descending={descending} onSort={onSort}
        onSelect={onSelection} onSelectAll={onAll}
        onKeepVisibleSelection={onKeepSelection} onInspect={inspect}
        onToggleTree={toggleTree} onInteractionChange={setInteracting}
        onContextMenu={openMenu}
        emptyTitle={queryResult.error?"Invalid process filter":"No recorded process leaders"}
        emptyDescription={query||statusFilter!=="all"?"Change the filters to find observed leaders.":"No top-process observations were captured for this frame."}/>
    </div>
    <footer className="fr-recorded-table-footer">
      <Info size={12}/>
      <span>Historical leader subset, not full roster. Muted rows have ended; tree links may be incomplete.</span>
      {selection.keys.size>1&&<span className="fr-recorded-selection">
        {selection.keys.size} selected <button type="button" className="process-selection-clear"
          onClick={clearSelection}>Clear</button>
      </span>}
      <span><History size={12}/> Double-click: inspect verified live identity or trace</span>
    </footer>
    {menu&&target&&<ProcessContextMenu key={menu.key}
      x={menu.x} y={menu.y} row={target} nativeRuntime={false} historical
      historicalStatus={runningKeys===null?"unknown":"ended"}
      selectedRows={contextSelected} tree={tree}
      onClose={()=>setMenu(null)} onInspect={()=>{onSelect(menu.key);setMenu(null);}}
      onTrace={targetSource?()=>{onTrace(targetSource);setMenu(null);}:undefined}
      onInspectLive={targetSource&&liveTarget?()=>{onInspectLive(targetSource);setMenu(null);}:undefined}
      onShowDiagnostics={()=>onChangeColumns([...PROCESS_COLUMN_PRESETS.diagnostics])}
      onCopy={copy} onBulkCopy={bulkCopy}
      onTreeFold={foldTree}
      onTreeSelectVisible={()=>onAll(menu.visibleBranch)}
      onTreeCopy={copyTree}
      onTerminate={()=>{}} onReveal={()=>{}} onSetPriority={()=>{}}/>}
  </section>;
}
