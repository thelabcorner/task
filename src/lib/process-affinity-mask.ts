/** Process-affinity masks use full-width hexadecimal strings: JS Number and
 * bitwise operators cannot represent 64-bit processor masks exactly. */
export function parseAffinityMask(source:string):bigint {
  if(!/^0x[0-9a-f]{1,16}$/i.test(source))
    throw new Error("Invalid full-width Windows CPU affinity mask");
  return BigInt(source);
}
export function formatAffinityMask(mask:bigint):string {
  if(mask<0n||mask>0xFFFFFFFFFFFFFFFFn)
    throw new Error("Affinity mask is outside a 64-bit processor group");
  return "0x"+mask.toString(16).toUpperCase();
}
export function availableAffinityCpus(systemMask:string):number[]{
  const system=parseAffinityMask(systemMask);
  return Array.from({length:64},(_,i)=>i).filter(i=>(system&(1n<<BigInt(i)))!==0n);
}
export function toggleAffinityCpu(processMask:string,systemMask:string,index:number):string {
  if(!Number.isSafeInteger(index)||index<0||index>=64)
    throw new Error("Invalid group-relative logical CPU");
  const process=parseAffinityMask(processMask);
  const system=parseAffinityMask(systemMask);
  const bit=1n<<BigInt(index);
  if((system&bit)===0n)
    throw new Error("Processor is not available in this Windows group");
  const updated=process^bit;
  if(updated===0n)
    throw new Error("At least one logical processor must stay enabled");
  if((updated&~system)!==0n)
    throw new Error("Affinity cannot include processors outside the system mask");
  return formatAffinityMask(updated);
}
