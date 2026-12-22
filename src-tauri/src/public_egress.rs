//! Explicit, user-initiated public egress lookup.
//! This is NEVER called by the device sampler, startup or tab navigation.
//! Each family is queried independently: a dual-stack resolver's preferred
//! address cannot substitute for a missing public IPv4/IPv6 interface.
use serde::Serialize;
use std::{net::IpAddr, time::Duration};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicEgress {
    pub ipv4: Option<String>,
    pub ipv6: Option<String>,
}

fn parse_public_ip(body: &str, expected_v6: bool) -> Option<String> {
    let parsed = body.trim().parse::<IpAddr>().ok()?;
    if parsed.is_ipv6() != expected_v6 {
        return None;
    }
    Some(parsed.to_string())
}

fn lookup_one(
    client: &reqwest::blocking::Client,
    url: &'static str,
    is_v6: bool,
) -> Option<String> {
    client
        .get(url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .and_then(|r| r.text())
        .ok()
        .and_then(|body| parse_public_ip(&body, is_v6))
}

/// Called inside a Tauri spawn_blocking worker. Max 5 seconds per family,
/// overlapping requests to avoid serial 10-second timeouts.
pub fn lookup() -> Result<PublicEgress, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| "Public IP client initialization failed".to_string())?;
    std::thread::scope(|scope| {
        let v4 = scope.spawn(|| lookup_one(&client, "https://api.ipify.org", false));
        let v6 = scope.spawn(|| lookup_one(&client, "https://api6.ipify.org", true));
        let result = PublicEgress {
            ipv4: v4.join().unwrap_or(None),
            ipv6: v6.join().unwrap_or(None),
        };
        if result.ipv4.is_none() && result.ipv6.is_none() {
            Err("Could not determine an external IPv4 or IPv6 address. Network or privacy settings may block the lookup.".to_string())
        } else {
            Ok(result)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_response_must_be_valid_ip_of_correct_family() {
        assert_eq!(
            parse_public_ip(" 198.51.100.10\n", false),
            Some("198.51.100.10".into())
        );
        assert_eq!(
            parse_public_ip("2001:db8::1", true),
            Some("2001:db8::1".into())
        );
        assert_eq!(parse_public_ip("2001:db8::1", false), None);
        assert_eq!(parse_public_ip("198.51.100.10", true), None);
        assert_eq!(parse_public_ip("<html>invalid</html>", false), None);
    }
}
