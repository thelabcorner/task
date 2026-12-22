/**
 * A single lightweight lifecycle signal for every frontend poller.
 * Native window state is authoritative where available; Page Visibility is
 * the browser-preview fallback. Minimize must not be confused with blur.
 * Subscribers are callbacks, not React state: minimized WebViews do no work.
 */
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

let nativeMinimized=false;
let initialized=false;
let lastSuspended=false;
const subscribers=new Set<()=>void>();
const nativeRuntime=typeof window!=="undefined" && "__TAURI_INTERNALS__" in window;
export const isTaskSuspended=()=>nativeMinimized || (typeof document!=="undefined" && document.hidden);

function notifyIfChanged(){
  const suspended=isTaskSuspended();
  if(suspended===lastSuspended)return;
  lastSuspended=suspended;
  for(const subscriber of subscribers)subscriber();
}
function updateNative(minimized:boolean){
  nativeMinimized=minimized;
  notifyIfChanged();
}
function initialize(){
  if(initialized || typeof document==="undefined")return;
  initialized=true;
  lastSuspended=isTaskSuspended();
  document.addEventListener("visibilitychange",notifyIfChanged);
  if(!nativeRuntime)return;
  // Listen first, then query current HWND state to close the startup race.
  void (async()=>{
    try{
      await listen<boolean>("task-window-activity",event=>updateNative(event.payload));
      const main=getCurrentWindow();
      updateNative(await main.isMinimized());
      // Native event can arrive before the WebView processes IPC; this
      // independent fallback also works if an event is missed.
      await main.onResized(event=>{
        // A user can drag/resize or maximize at display refresh rate.
        // Avoid an expensive native isMinimized() IPC on *every* frame.
        const {width,height}=event.payload;
        if(width===0||height===0){
          updateNative(true);
        }else if(nativeMinimized){
          void main.isMinimized().then(updateNative).catch(()=>{});
        }
      });
    }catch{
      // Page Visibility remains a safe fallback if native IPC fails.
    }
  })();
}
export function subscribeTaskActivity(listener:()=>void):()=>void{
  subscribers.add(listener);
  initialize();
  return ()=>{subscribers.delete(listener);};
}
