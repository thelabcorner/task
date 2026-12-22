// A menu action can synchronously replace its portal with a confirmation
// dialog. Transfer the opening control across that commit without a global
// focus history, polling, or a stale return ticket for a later operation.
let pending:HTMLElement|null=null;
let generation=0;
export function offerFocusReturn(origin:HTMLElement|null){
  if(!origin?.isConnected)return;
  pending=origin;
  const token=++generation;
  requestAnimationFrame(()=>{if(generation===token)pending=null;});
}
export function takeFocusReturn(){
  const origin=pending;pending=null;++generation;
  return origin?.isConnected?origin:null;
}
