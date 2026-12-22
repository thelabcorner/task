/** Pure display calculations. No DNS queries, no runtime interface scans. */
export function cidrSubnetMask(address:string):string|null {
  const [,prefixText] = address.split("/");
  if(prefixText===undefined||!/^\d{1,2}$/.test(prefixText))return null;
  const bits=Number(prefixText);
  if(bits<0||bits>32)return null;
  const mask=bits===0?0:(0xffffffff << (32-bits))>>>0;
  return [24,16,8,0].map(shift=>(mask>>>shift)&255).join(".");
}
export function formatSubnetMasks(addresses:readonly string[]):string|null {
  const pairs=addresses.map(ip=>{
    const mask=cidrSubnetMask(ip);
    return mask ? [ip.split("/")[0],mask] as const : null;
  }).filter(pair=>pair!==null);
  if(!pairs.length)return null;
  return pairs.length===1?pairs[0][1]:pairs.map(([ip,mask])=>ip+" → "+mask).join(" · ");
}
