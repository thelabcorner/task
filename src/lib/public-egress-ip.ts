import { invoke } from "@tauri-apps/api/core";

export type PublicEgress={
  ipv4:string|null;
  ipv6:string|null;
};
/** No automatic third-party requests. Only invoked after user clicks Look up.
 * Results are PC-wide Internet egress, potentially routed via VPN/NAT/proxy.
 */
let cached:{addresses:PublicEgress;expires:number}|null=null;
let pending:Promise<PublicEgress>|null=null;
export function peekPublicEgress():PublicEgress|null {
  return cached&&cached.expires>Date.now()?cached.addresses:null;
}
export async function lookupPublicEgress(force=false):Promise<PublicEgress>{
  if(pending)return pending;
  const existing=peekPublicEgress();
  if(existing&&!force)return existing;
  pending=invoke<PublicEgress>("lookup_public_egress_ip").then(addresses=>{
    // Never permit an unvalidated/injected response into the presentation.
    const valid=(ip:string|null,version:4|6)=>{
      if(typeof ip!=="string"||ip.length>45)return null;
      if(version===4 && /^((\d{1,3}\.){3}\d{1,3})$/.test(ip)
        && ip.split(".").every(octet=>Number(octet)<=255))return ip;
      if(version===6 && ip.includes(":") && /^[\da-fA-F:]+$/.test(ip))return ip;
      return null;
    };
    const result:PublicEgress={
      ipv4:valid(addresses?.ipv4??null,4),
      ipv6:valid(addresses?.ipv6??null,6),
    };
    if(!result.ipv4&&!result.ipv6)throw Error("Public address provider returned no usable IP.");
    cached={addresses:result,expires:Date.now()+5*60*1000};
    return result;
  }).finally(()=>{pending=null;});
  return pending;
}
