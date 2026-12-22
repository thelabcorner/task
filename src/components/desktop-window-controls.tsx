import {useEffect, useRef, useState} from "react";
import {Minus, Square, X} from "lucide-react";
import {nativeRuntime} from "../hooks/use-monitor";

// Keep Tauri's window IPC API out of Task's initial process-grid bundle.
// The main app already demand-loads this same module for onCloseRequested.
const loadWindow=async()=>{
  const {getCurrentWindow}=await import("@tauri-apps/api/window");
  return getCurrentWindow();
};
/**
 * Windows window chrome belongs to Tauri; the React command bar supplies only
 * its controls. No fake fullscreen, CSS resize handles, or window-position state.
 * The existing native window-state plugin owns geometry persistence.
 */
export function DesktopWindowControls() {
  const [maximized,setMaximized]=useState(false);
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null);

  useEffect(()=>{
    if(!nativeRuntime)return;
    let disposed=false;
    const sync=()=>void loadWindow().then(current=>current.isMaximized())
      .then(value=>{if(!disposed)setMaximized(value);})
      .catch(error=>console.warn("Cannot read Task window state",error));
    const schedule=()=>{
      if(timer.current!==null)clearTimeout(timer.current);
      timer.current=setTimeout(()=>{timer.current=null;sync();},100);
    };
    sync();
    let unlisten:(()=>void)|undefined;
    void loadWindow().then(current=>current.onResized(schedule))
      .then(stop=>{if(disposed)stop();else unlisten=stop;})
      .catch(error=>console.warn("Cannot watch Task window resizing",error));
    return ()=>{
      disposed=true;
      unlisten?.();
      if(timer.current!==null)clearTimeout(timer.current);
      timer.current=null;
    };
  },[]);

  if(!nativeRuntime)return null;
  const act=(operation:()=>Promise<void>)=>{
    void operation().catch(error=>console.error("Task window command failed",error));
  };
  const toggle=()=>{
    act(async()=>{
      const current=await loadWindow();
      await current.toggleMaximize();
      setMaximized(await current.isMaximized());
    });
  };
  return <div className="window-caption-controls" role="group" aria-label="Window controls">
    <button type="button" className="window-caption-button" aria-label="Minimize window"
      title="Minimize" onClick={()=>act(async()=>(await loadWindow()).minimize())}>
      <Minus size={15} strokeWidth={1.5} aria-hidden="true"/>
    </button>
    <button type="button" className="window-caption-button window-caption-maximize"
      aria-label={maximized?"Restore window":"Maximize window"}
      title={maximized?"Restore":"Maximize"} onClick={toggle}>
      {maximized ?
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
          <path d="M5 4V2.5h8.5V11H12"/>
          <rect x="2.5" y="5" width="8.5" height="8.5" rx=".35"/>
        </svg> :
        <Square size={12} strokeWidth={1.45} aria-hidden="true"/>}
    </button>
    <button type="button" className="window-caption-button window-caption-close"
      aria-label="Close window" title="Close" onClick={()=>act(async()=>(await loadWindow()).close())}>
      <X size={16} strokeWidth={1.45} aria-hidden="true"/>
    </button>
  </div>;
}
