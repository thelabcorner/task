import { useEffect, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { NetworkAdapter } from "../hooks/use-device-monitor";
import { nativeRuntime } from "../hooks/use-monitor";
import { lookupPublicEgress, peekPublicEgress } from "../lib/public-egress-ip";
import { formatSubnetMasks } from "../lib/network-subnets";
import { useNetworkInterfaceCounters } from "../hooks/use-network-interface-counters";
import { GroupHeader, IconButton, Spinner, WbButton } from "./ui/workbench";

export function formatLinkBits(bps:number|null|undefined):string {
  if(bps==null||!Number.isFinite(bps)||bps<=0)return "Unavailable";
  if(bps>=1e9)return (bps/1e9).toLocaleString("en-US",{maximumFractionDigits:2})+" Gbps";
  if(bps>=1e6)return (bps/1e6).toLocaleString("en-US",{maximumFractionDigits:1})+" Mbps";
  if(bps>=1e3)return (bps/1e3).toLocaleString("en-US",{maximumFractionDigits:0})+" Kbps";
  return bps+" bps";
}
function formattedCounter(value:string|undefined|null):string|null{
  if(typeof value!=="string"||!/^\d{1,20}$/.test(value))return null;
  try{return BigInt(value).toLocaleString("en-US");}catch{return null;}
}
function Detail({label,value,copy=true}:{
  label:string;value:string|null|undefined;copy?:boolean;
}){
  return <div className="perf-network-detail-row">
    <span>{label}</span><strong title={value||undefined}>{value||"Unavailable"}</strong>
    {copy&&!!value&&<IconButton size="sm" label={"Copy "+label}
      onClick={()=>{void navigator.clipboard?.writeText(value);}}>
      <Copy aria-hidden="true"/></IconButton>}
  </div>;
}
export function NetworkDetails({adapter,sampleCapturedAt=0}:{
  adapter:NetworkAdapter;sampleCapturedAt?:number;
}){
  const details=adapter.details;
  const packetData=useNetworkInterfaceCounters(adapter);
  const counters=packetData.snapshot??adapter.counters;
  const [publicIp,setPublicIp]=useState(peekPublicEgress);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [configRequestAt,setConfigRequestAt]=useState(0);
  const [configError,setConfigError]=useState<string|null>(null);
  const configPending=configRequestAt>0
    && (details?.configurationCapturedAt??0)<configRequestAt
    && sampleCapturedAt < configRequestAt+10_000;
  useEffect(()=>{
    if(!configPending && configRequestAt>0)setConfigRequestAt(0);
  },[configPending,configRequestAt]);
  const refreshLocal=async()=>{
    if(configPending)return;
    setConfigError(null);
    const started=Date.now();
    setConfigRequestAt(started);
    try{await invoke("refresh_network_configuration");}
    catch(cause){setConfigError(String(cause));setConfigRequestAt(0);}
  };
  const lookup=async()=>{
    if(loading)return;
    setLoading(true);setError(null);
    try{setPublicIp(await lookupPublicEgress(publicIp!==null));}
    catch(e){setError(String(e));}
    finally{setLoading(false);}
  };
  const ips=details?.ipv4??[];
  const ipv6=details?.ipv6??[];
  const dns=details?.dnsServers??[];
  const gateway=details?.gateway??[];
  return <section className="perf-network-details" aria-label="Network interface properties">
    <GroupHeader label="Interface configuration"
      count={details?.configurationCapturedAt
        ? "Windows IP Helper · "+new Date(details.configurationCapturedAt).toLocaleTimeString()
        : "Windows IP Helper · interface mapping unavailable"}
      actions={nativeRuntime&&<WbButton variant="outline" size="sm" onClick={()=>{void refreshLocal();}}
        disabled={configPending} aria-label="Refresh local network configuration">
        <RefreshCw aria-hidden="true"/> {configPending?"Queued":"Refresh local"}
      </WbButton>}/>
    {configError&&<small role="alert">{configError}</small>}
    <div className="perf-network-detail-table">
      <div id="perf-network-addresses" className="perf-network-detail-section">Addresses and routing</div>
      <Detail label="IPv4 (CIDR)" value={ips.length?ips.join(" · "):null}/>
      <Detail label="IPv4 subnet mask" value={formatSubnetMasks(ips)}/>
      <Detail label="IPv6 (CIDR)" value={ipv6.length?ipv6.join(" · "):null}/>
      <Detail label="Default gateway" value={gateway.length?gateway.join(" · "):null}/>
      <Detail label="DNS servers" value={dns.length?dns.join(" · "):null}/>
      <Detail label="DNS suffix" value={details?.dnsSuffix}/>
      <Detail label="DHCPv4 server" value={details?.dhcpServer}/>
      <div id="perf-network-adapter" className="perf-network-detail-section">Adapter properties</div>
      <Detail label="Display name" value={details?.friendlyName||adapter.name}/>
      <Detail label="Description" value={details?.description}/>
      <Detail label="MAC address" value={adapter.macAddress}/>
      <Detail label="Type" value={details?.interfaceType}/>
      <Detail label="Status" value={details?.operationalStatus}/>
      <Detail label="MTU" value={details?.mtu?.toLocaleString()}/>
      <Detail label="Receive link" value={formatLinkBits(details?.receiveLinkBps)} copy={false}/>
      <Detail label="Transmit link" value={formatLinkBits(details?.transmitLinkBps)} copy={false}/>
      <Detail label="Interface index" value={details?.ifIndex?.toString()}/>
      <Detail label="IPv4 route metric" value={details?.ipv4Metric?.toString()}/>
      <Detail label="IPv6 route metric" value={details?.ipv6Metric?.toString()}/>
      <Detail label="Windows adapter ID" value={details?.adapterId}/>
      <div id="perf-network-packets" className="perf-network-detail-section">
        Packet counters · Windows NDIS
      </div>
      <div className="perf-net-counter-freshness">
        {counters?.capturedAt
          ?"Read-only GetIfEntry2 · "+new Date(counters.capturedAt).toLocaleTimeString()
          :"NDIS counters not yet available for this interface"}
        {packetData.error&&<span role="alert">{packetData.error}</span>}
      </div>
      <Detail label="Received unicast" value={formattedCounter(counters?.receivedUnicastPackets)}/>
      <Detail label="Sent unicast" value={formattedCounter(counters?.sentUnicastPackets)}/>
      <Detail label="Received non-unicast" value={formattedCounter(counters?.receivedNonUnicastPackets)}/>
      <Detail label="Sent non-unicast" value={formattedCounter(counters?.sentNonUnicastPackets)}/>
      <Detail label="Receive errors" value={formattedCounter(counters?.receiveErrors)}/>
      <Detail label="Transmit errors" value={formattedCounter(counters?.transmitErrors)}/>
      <Detail label="Receive discards" value={formattedCounter(counters?.receiveDiscards)}/>
      <Detail label="Transmit discards" value={formattedCounter(counters?.transmitDiscards)}/>
      <Detail label="Unknown protocol packets" value={formattedCounter(counters?.unknownProtocolPackets)}/>
      <Detail label="Transmit queue length" value={formattedCounter(counters?.transmitQueueLength)}/>
    </div>
    <div id="perf-network-egress" className="perf-public-egress">
      <GroupHeader label="Public internet address" flush actions={nativeRuntime?
        <WbButton variant="outline" size="sm" className="perf-lookup-btn" disabled={loading} aria-busy={loading} onClick={()=>{void lookup();}}>
          {loading?<Spinner size={12}/>:<RefreshCw aria-hidden="true"/>}
          {loading?"Looking up…":publicIp?"Refresh":"Look up"}
        </WbButton>:
        <span className="wb-count">Available in desktop mode</span>}/>
      <p className="perf-public-egress-note">PC-wide outbound IP (may be router/NAT, VPN, or proxy). Not adapter-specific.</p>
      {publicIp&&<div className="perf-public-addresses">
        <div><span>IPv4</span><strong>{publicIp.ipv4??"Unavailable"}</strong>
          {publicIp.ipv4&&<IconButton size="sm" label="Copy public IPv4"
            onClick={()=>{void navigator.clipboard?.writeText(publicIp.ipv4!);}}>
            <Copy aria-hidden="true"/></IconButton>}</div>
        <div><span>IPv6</span><strong>{publicIp.ipv6??"Unavailable"}</strong>
          {publicIp.ipv6&&<IconButton size="sm" label="Copy public IPv6"
            onClick={()=>{void navigator.clipboard?.writeText(publicIp.ipv6!);}}>
            <Copy aria-hidden="true"/></IconButton>}</div>
      </div>}
      {error&&<small role="alert">{error}</small>}
      {!publicIp&&<small>Optional: Look up contacts api.ipify.org (IPv4) and api6.ipify.org (IPv6) concurrently over HTTPS. No lookup occurs automatically.</small>}
    </div>
  </section>;
}
