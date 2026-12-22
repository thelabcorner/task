/** Pure viewport collision math; only measured once per menu opening. */
export type Rect = { left:number; top:number; width:number; height:number };
export type Position = { left:number; top:number; side:"left"|"right" };

/** Keyboard-originated Menu/Shift+F10 context events commonly carry (0,0). */
export function menuOrigin(x:number,y:number,anchor:Rect|null):{x:number;y:number}{
  if(x!==0||y!==0||!anchor)return {x,y};
  return {x:anchor.left+Math.min(24,Math.max(0,anchor.width/2)),
    y:anchor.top+Math.min(24,Math.max(0,anchor.height/2))};
}

export function positionMenu(
  x:number, y:number, width:number, height:number,
  viewportWidth:number, viewportHeight:number, margin=8,
):Position {
  const vw=Math.max(2*margin, viewportWidth);
  const vh=Math.max(2*margin, viewportHeight);
  const w=Math.min(Math.max(0,width),vw-2*margin);
  const h=Math.min(Math.max(0,height),vh-2*margin);
  const left=Math.max(margin, Math.min(Number.isFinite(x)?x:margin,vw-margin-w));
  const top=Math.max(margin, Math.min(Number.isFinite(y)?y:margin,vh-margin-h));
  return {left,top,side:"right"};
}
export function positionSubmenu(
  trigger:Rect, width:number,height:number,viewportWidth:number,viewportHeight:number,margin=8,
):Position {
  const vw=Math.max(2*margin,viewportWidth);
  const vh=Math.max(2*margin,viewportHeight);
  const w=Math.min(Math.max(0,width),vw-2*margin);
  const h=Math.min(Math.max(0,height),vh-2*margin);
  const rightSpace=vw-margin-(trigger.left+trigger.width);
  const leftSpace=trigger.left-margin;
  const side=rightSpace>=w+2||rightSpace>=leftSpace?"right":"left";
  const desired=side==="right"?trigger.left+trigger.width+2:trigger.left-w-2;
  return {
    left:Math.max(margin,Math.min(desired,vw-margin-w)),
    top:Math.max(margin,Math.min(trigger.top-4,vh-margin-h)),
    side,
  };
}
/** Right-align a selector popup; prefer below, flip above when it fits. */
export function positionDropdown(
  anchor:Rect,width:number,height:number,viewportWidth:number,viewportHeight:number,margin=8,gap=4,
):Position {
  const below=anchor.top+anchor.height+gap;
  const above=anchor.top-gap;
  const h=Math.min(Math.max(0,height),Math.max(0,viewportHeight-2*margin));
  const belowSpace=viewportHeight-margin-below;
  const aboveSpace=above-margin;
  const top=belowSpace>=h||belowSpace>=aboveSpace?below:above-h;
  return positionMenu(anchor.left+anchor.width-width,top,width,height,viewportWidth,viewportHeight,margin);
}
export function nextMenuIndex(current:number, enabled:readonly boolean[], direction:1|-1):number {
  if (!enabled.length||!enabled.some(Boolean))return -1;
  const count=enabled.length;
  let at=current;
  for(let i=0;i<count;i++){
    at=(at+direction+count)%count;
    if(enabled[at])return at;
  }
  return -1;
}
export function matchMenuTypeahead(labels:readonly string[],enabled:readonly boolean[],query:string,start=-1):number {
  if(!query)return -1;
  const needle=query.trim().toLocaleLowerCase();
  if(!needle)return -1;
  for(let i=0;i<labels.length;i++){
    const pos=(start+i+1+labels.length)%labels.length;
    if(enabled[pos]&&labels[pos]?.toLocaleLowerCase().startsWith(needle))return pos;
  }
  return -1;
}
