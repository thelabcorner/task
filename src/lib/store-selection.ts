/** Stable shallow projection for useSyncExternalStore. The backing store is
 * immutable; unrelated commits preserve the selected snapshot identity. */
export function createStoreSelection<S extends object,K extends keyof S>(read:()=>S,keys:readonly K[]):()=>Pick<S,K> {
  let source:S|undefined,selected:Pick<S,K>|undefined;
  return ()=>{
    const next=read();
    if(source===next&&selected) return selected;
    source=next;
    if(selected&&keys.every(key=>Object.is(selected![key],next[key]))) return selected;
    const result={} as Pick<S,K>;
    for(const key of keys) result[key]=next[key];
    selected=result;return result;
  };
}