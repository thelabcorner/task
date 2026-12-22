//! Local, read-only network configuration from Windows IP Helper.
//! No shell, network requests, registry writes or per-frame adapter enumeration.
//! GetAdaptersAddresses is sampled by the existing background device collector.
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};

static REFRESH_REQUESTED: AtomicBool = AtomicBool::new(false);
/// Request a one-shot local Windows inventory scan from the existing worker.
pub fn request_refresh() {
    REFRESH_REQUESTED.store(true, Ordering::Release);
}
pub fn take_refresh_request() -> bool {
    REFRESH_REQUESTED.swap(false, Ordering::AcqRel)
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterDetails {
    pub configuration_captured_at: u64,
    pub adapter_id: String,
    pub physical_address: Option<String>,
    pub friendly_name: String,
    pub description: String,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    pub gateway: Vec<String>,
    pub dns_servers: Vec<String>,
    pub dns_suffix: Option<String>,
    pub dhcp_server: Option<String>,
    pub mtu: Option<u32>,
    pub receive_link_bps: Option<u64>,
    pub transmit_link_bps: Option<u64>,
    pub if_index: Option<u32>,
    pub interface_type: Option<String>,
    pub operational_status: Option<String>,
    pub ipv4_metric: Option<u32>,
    pub ipv6_metric: Option<u32>,
}

/// Cumulative Windows NDIS packet/error counters. String-encoded UInt64
/// fields avoid silent JavaScript precision loss above 2^53.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceCounters {
    pub captured_at: u64,
    pub received_unicast_packets: String,
    pub sent_unicast_packets: String,
    pub received_non_unicast_packets: String,
    pub sent_non_unicast_packets: String,
    pub receive_discards: String,
    pub transmit_discards: String,
    pub receive_errors: String,
    pub transmit_errors: String,
    pub unknown_protocol_packets: String,
    pub transmit_queue_length: String,
}

/// One cheap, read-only GetIfEntry2 call. Never guess a different interface
/// index when the native row cannot be retrieved.
pub fn interface_counters(
    index: u32,
    expected_adapter_id: Option<&str>,
) -> Option<InterfaceCounters> {
    if index == 0 {
        return None;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::NetworkManagement::IpHelper::{GetIfEntry2, MIB_IF_ROW2};
        let mut row = MIB_IF_ROW2 {
            InterfaceIndex: index,
            ..Default::default()
        };
        if unsafe { GetIfEntry2(&mut row) } != 0 {
            return None;
        }
        if let Some(expected) = expected_adapter_id {
            let guid = row.InterfaceGuid;
            let actual = format!(
                "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                guid.data1,
                guid.data2,
                guid.data3,
                guid.data4[0],
                guid.data4[1],
                guid.data4[2],
                guid.data4[3],
                guid.data4[4],
                guid.data4[5],
                guid.data4[6],
                guid.data4[7]
            );
            if !actual.eq_ignore_ascii_case(expected.trim_matches(['{', '}'])) {
                return None;
            }
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Some(InterfaceCounters {
            captured_at: now,
            received_unicast_packets: row.InUcastPkts.to_string(),
            sent_unicast_packets: row.OutUcastPkts.to_string(),
            received_non_unicast_packets: row.InNUcastPkts.to_string(),
            sent_non_unicast_packets: row.OutNUcastPkts.to_string(),
            receive_discards: row.InDiscards.to_string(),
            transmit_discards: row.OutDiscards.to_string(),
            receive_errors: row.InErrors.to_string(),
            transmit_errors: row.OutErrors.to_string(),
            unknown_protocol_packets: row.InUnknownProtos.to_string(),
            transmit_queue_length: row.OutQLen.to_string(),
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
mod windows {
    use super::AdapterDetails;
    use std::{
        ffi::CStr,
        net::{IpAddr, Ipv4Addr, Ipv6Addr},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR},
        NetworkManagement::IpHelper::{
            GAA_FLAG_INCLUDE_ALL_INTERFACES, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST,
            GAA_FLAG_SKIP_MULTICAST, GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
        },
        Networking::WinSock::{
            AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6, SOCKET_ADDRESS,
        },
    };

    const MAX_BYTES: usize = 256 * 1024;
    const MAX_ADAPTERS: usize = 128;
    const MAX_ADDRESS: usize = 32;
    unsafe fn wide(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while len < 512 && unsafe { *ptr.add(len) } != 0 {
            len += 1;
        }
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(ptr, len) })
    }
    /// Exact address family, aligned native sockaddr and bounds checked length.
    unsafe fn ip(addr: SOCKET_ADDRESS) -> Option<IpAddr> {
        if addr.lpSockaddr.is_null() || addr.iSockaddrLength < 2 {
            return None;
        }
        let family = unsafe { (*addr.lpSockaddr).sa_family };
        if family == AF_INET && (addr.iSockaddrLength as usize) >= size_of::<SOCKADDR_IN>() {
            let x = unsafe { &*(addr.lpSockaddr as *const SOCKADDR_IN) };
            return Some(IpAddr::V4(Ipv4Addr::from(
                unsafe { x.sin_addr.S_un.S_addr }.to_ne_bytes(),
            )));
        }
        if family == AF_INET6 && (addr.iSockaddrLength as usize) >= size_of::<SOCKADDR_IN6>() {
            let x = unsafe { &*(addr.lpSockaddr as *const SOCKADDR_IN6) };
            return Some(IpAddr::V6(Ipv6Addr::from(unsafe { x.sin6_addr.u.Byte })));
        }
        None
    }
    unsafe fn list_unicast(
        mut first:*mut windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_UNICAST_ADDRESS_LH,
    ) -> (Vec<String>, Vec<String>) {
        let mut v4 = Vec::new();
        let mut v6 = Vec::new();
        for _ in 0..MAX_ADDRESS {
            if first.is_null() {
                break;
            }
            let item = unsafe { &*first };
            if let Some(address) = unsafe { ip(item.Address) } {
                let prefix = item.OnLinkPrefixLength;
                match address {
                    IpAddr::V4(ip) if prefix <= 32 => {
                        v4.push(format!("{ip}/{prefix}"));
                    }
                    IpAddr::V6(ip) if prefix <= 128 => {
                        let scope = unsafe {
                            if item.Address.iSockaddrLength as usize >= size_of::<SOCKADDR_IN6>() {
                                (*(item.Address.lpSockaddr as *const SOCKADDR_IN6))
                                    .Anonymous
                                    .sin6_scope_id
                            } else {
                                0
                            }
                        };
                        v6.push(if scope != 0 && ip.is_unicast_link_local() {
                            format!("{ip}%{scope}/{prefix}")
                        } else {
                            format!("{ip}/{prefix}")
                        });
                    }
                    _ => {}
                }
            }
            first = item.Next;
        }
        (v4, v6)
    }
    unsafe fn list_dns(
        mut first:*mut windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_DNS_SERVER_ADDRESS_XP,
    ) -> Vec<String> {
        let mut result = Vec::new();
        for _ in 0..MAX_ADDRESS {
            if first.is_null() {
                break;
            }
            let item = unsafe { &*first };
            if let Some(ip) = unsafe { ip(item.Address) } {
                result.push(ip.to_string());
            }
            first = item.Next;
        }
        result
    }
    unsafe fn list_gateway(
        mut first:*mut windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_GATEWAY_ADDRESS_LH,
    ) -> Vec<String> {
        let mut result = Vec::new();
        for _ in 0..MAX_ADDRESS {
            if first.is_null() {
                break;
            }
            let item = unsafe { &*first };
            if let Some(ip) = unsafe { ip(item.Address) } {
                result.push(ip.to_string());
            }
            first = item.Next;
        }
        result
    }
    fn interface_type(kind: u32) -> String {
        match kind {
            6 => "Ethernet",
            71 => "Wi-Fi",
            24 => "Loopback",
            131 => "Tunnel",
            53 => "PPP",
            243 => "WWAN",
            _ => "Other",
        }
        .to_string()
    }
    pub(super) fn enumerate() -> Vec<AdapterDetails> {
        // Vec<usize> ensures correct alignment for native linked structures.
        let mut buffer = vec![0usize; (15usize * 1024).div_ceil(size_of::<usize>())];
        // Include disconnected, unbound and virtual NDIS adapters as well.
        // Their addresses correctly remain unavailable when not configured.
        let flags = GAA_FLAG_INCLUDE_ALL_INTERFACES
            | GAA_FLAG_INCLUDE_GATEWAYS
            | GAA_FLAG_SKIP_ANYCAST
            | GAA_FLAG_SKIP_MULTICAST;
        let mut status;
        for _ in 0..3 {
            let mut size = (buffer.len() * size_of::<usize>()) as u32;
            status = unsafe {
                GetAdaptersAddresses(
                    AF_UNSPEC as u32,
                    flags,
                    std::ptr::null(),
                    buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>(),
                    &mut size,
                )
            };
            if status == NO_ERROR {
                let mut result = Vec::new();
                let mut ptr = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
                for _ in 0..MAX_ADAPTERS {
                    if ptr.is_null() {
                        break;
                    }
                    let adapter = unsafe { &*ptr };
                    let adapter_id = if adapter.AdapterName.is_null() {
                        String::new()
                    } else {
                        unsafe {
                            CStr::from_ptr(adapter.AdapterName.cast())
                                .to_string_lossy()
                                .into_owned()
                        }
                    };
                    let (ipv4, ipv6) = unsafe { list_unicast(adapter.FirstUnicastAddress) };
                    let dns_servers = unsafe { list_dns(adapter.FirstDnsServerAddress) };
                    let gateway = unsafe { list_gateway(adapter.FirstGatewayAddress) };
                    let physical_address = ((adapter.PhysicalAddressLength as usize) >= 6
                        && (adapter.PhysicalAddressLength as usize)
                            <= adapter.PhysicalAddress.len())
                    .then(|| {
                        adapter.PhysicalAddress[..adapter.PhysicalAddressLength as usize]
                            .iter()
                            .map(|byte| format!("{byte:02x}"))
                            .collect::<Vec<_>>()
                            .join(":")
                    });
                    result.push(AdapterDetails {
                        configuration_captured_at: 0,
                        adapter_id,
                        physical_address,
                        friendly_name: unsafe { wide(adapter.FriendlyName) },
                        description: unsafe { wide(adapter.Description) },
                        ipv4,
                        ipv6,
                        gateway,
                        dns_servers,
                        dns_suffix: Some(unsafe { wide(adapter.DnsSuffix) })
                            .filter(|v| !v.is_empty()),
                        dhcp_server: unsafe { ip(adapter.Dhcpv4Server) }.map(|x| x.to_string()),
                        mtu: (adapter.Mtu > 0).then_some(adapter.Mtu),
                        receive_link_bps: (adapter.ReceiveLinkSpeed > 0)
                            .then_some(adapter.ReceiveLinkSpeed),
                        transmit_link_bps: (adapter.TransmitLinkSpeed > 0)
                            .then_some(adapter.TransmitLinkSpeed),
                        if_index: (unsafe { adapter.Anonymous1.Anonymous.IfIndex } > 0)
                            .then_some(unsafe { adapter.Anonymous1.Anonymous.IfIndex }),
                        interface_type: Some(interface_type(adapter.IfType)),
                        operational_status: Some(
                            match adapter.OperStatus {
                                1 => "Up",
                                2 => "Down",
                                3 => "Testing",
                                4 => "Unknown",
                                5 => "Dormant",
                                6 => "Not present",
                                7 => "Lower-layer down",
                                _ => "Unavailable",
                            }
                            .to_string(),
                        ),
                        ipv4_metric: (adapter.Ipv4Metric > 0).then_some(adapter.Ipv4Metric),
                        ipv6_metric: (adapter.Ipv6Metric > 0).then_some(adapter.Ipv6Metric),
                    });
                    ptr = adapter.Next;
                }
                return result;
            }
            if status != ERROR_BUFFER_OVERFLOW || size as usize > MAX_BYTES {
                break;
            }
            buffer.resize((size as usize).div_ceil(size_of::<usize>()), 0);
        }
        Vec::new()
    }
}

pub fn enumerate() -> Vec<AdapterDetails> {
    #[cfg(windows)]
    {
        let mut details = windows::enumerate();
        let captured_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        for adapter in &mut details {
            adapter.configuration_captured_at = captured_at;
        }
        details
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Prefer exact Windows friendly/interface aliases. A nonzero MAC is a
/// fallback only when there is exactly ONE matching interface; duplicates
/// (bridges, spoofed/virtual MACs) cannot silently attach the wrong IPs.
pub fn match_adapter<'a>(
    name: &str,
    mac: Option<&str>,
    source: &'a [AdapterDetails],
) -> Option<&'a AdapterDetails> {
    if let Some(found) = source.iter().find(|d| {
        d.friendly_name.eq_ignore_ascii_case(name) || d.adapter_id.eq_ignore_ascii_case(name)
    }) {
        return Some(found);
    }
    let mac = mac.filter(|m| !m.is_empty() && *m != "00:00:00:00:00:00")?;
    let mut matches = source.iter().filter(|d| {
        d.physical_address
            .as_deref()
            .is_some_and(|value| value.eq_ignore_ascii_case(mac))
    });
    let first = matches.next()?;
    if matches.next().is_some() {
        None
    } else {
        Some(first)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_adapter_identity() {
        let adapter = AdapterDetails {
            friendly_name: "Ethernet".into(),
            adapter_id: "{ABCD-1234}".into(),
            ..Default::default()
        };
        assert!(match_adapter("ethernet", None, std::slice::from_ref(&adapter)).is_some());
        assert!(match_adapter("{abcd-1234}", None, std::slice::from_ref(&adapter)).is_some());
        assert!(match_adapter("Ethernet 2", None, &[adapter]).is_none());
    }
    #[test]
    fn unique_mac_fallback_rejects_ambiguous_interfaces() {
        let one = AdapterDetails {
            adapter_id: "{1}".into(),
            friendly_name: "Windows Ethernet".into(),
            physical_address: Some("aa:bb:cc:dd:ee:ff".into()),
            ..Default::default()
        };
        assert!(
            match_adapter(
                "renamed",
                Some("AA:BB:CC:DD:EE:FF"),
                std::slice::from_ref(&one)
            )
            .is_some()
        );
        let duplicate = AdapterDetails {
            adapter_id: "{2}".into(),
            ..one.clone()
        };
        assert!(match_adapter("renamed", Some("aa:bb:cc:dd:ee:ff"), &[one, duplicate]).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn windows_ip_helper_inventory_is_bounded_and_has_valid_prefixes() {
        // Purely local Windows read, no probing, internet lookup, or mutation.
        let adapters = enumerate();
        assert!(adapters.len() <= 128);
        for adapter in adapters {
            for cidr in &adapter.ipv4 {
                let (ip, prefix) = cidr.split_once('/').expect("CIDR prefix");
                assert!(ip.parse::<std::net::Ipv4Addr>().is_ok());
                assert!(prefix.parse::<u8>().is_ok_and(|length| length <= 32));
            }
            assert!(adapter.mtu.is_none_or(|size| size > 0));
        }
    }

    #[cfg(windows)]
    #[test]
    fn live_local_ip_helper_to_sysinfo_adapter_associations_are_unambiguous() {
        // Integration audit of the real Windows APIs; never prints addresses
        // or hostnames, makes network requests, or changes configurations.
        let metadata = enumerate();
        let counters = sysinfo::Networks::new_with_refreshed_list();
        let mut matched = 0usize;
        let mut ndis_available = 0usize;
        let began = std::time::Instant::now();
        for (name, data) in &counters {
            let mac = data.mac_address().to_string();
            if let Some(adapter) = match_adapter(name, Some(&mac), &metadata) {
                matched += 1;
                if !adapter.ipv4.is_empty() || !adapter.ipv6.is_empty() {
                    assert!(adapter.configuration_captured_at > 0);
                }
                if let Some(index) = adapter.if_index
                    && let Some(stats) = interface_counters(index, Some(&adapter.adapter_id))
                {
                    ndis_available += 1;
                    assert!(stats.received_unicast_packets.parse::<u64>().is_ok());
                    assert!(stats.receive_errors.parse::<u64>().is_ok());
                    // The GUID must be checked after querying the OS row; an
                    // index reused for a different adapter must fail closed.
                    assert!(
                        interface_counters(index, Some("{00000000-0000-0000-0000-000000000000}"))
                            .is_none()
                    );
                }
            }
        }
        eprintln!(
            "Adapter mapping audit: native={} counter_interfaces={} matched={} ndis_counters={} elapsed_ms={}",
            metadata.len(),
            counters.len(),
            matched,
            ndis_available,
            began.elapsed().as_millis(),
        );
        assert!(matched <= counters.len());
    }
}
