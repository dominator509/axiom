//! Tunnel bring-up for `wireguard` and `vpn` egress modes (L2.6).
//!
//! The tunnel interface is created INSIDE the model's network namespace, so
//! the namespace's only route to the outside world is the tunnel. There is no
//! default route on the host side of the namespace boundary; a down tunnel
//! means no egress at all — fail-closed by construction (LBI-02).
//!
//! `vpn` mode uses the same WireGuard-protocol tunnel machinery with a full
//! tunnel config (self-hosted WG-based VPN provider configs). Both modes are
//! enforced identically by the namespace routing.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use tracing::{info, instrument, warn};
use uuid::Uuid;

use crate::config::NetworkConfig;

#[path = "wg_key_directory.rs"]
mod key_directory;
pub use key_directory::{wireguard_key_root, WIREGUARD_KEY_ROOT};

/// Interface name used for the tunnel inside the netns.
pub const TUNNEL_IFACE: &str = "egr0";

/// A parsed tunnel config: interface address(es), peer public key, endpoint,
/// allowed IPs and keepalive. Sanitized before any shell/ip invocation.
#[derive(Debug, Clone)]
pub struct TunnelSpec {
    pub iface_addr: String,
    pub peer_pubkey: String,
    pub endpoint: String,
    pub allowed_ips: String,
    pub keepalive: Option<i32>,
}

/// A short-lived WireGuard secret file. `wg set` accepts a file path instead
/// of exposing the key in argv, but the file must be private and must remain
/// present until the command has consumed it.
struct SecretFile {
    directory: PathBuf,
    path: PathBuf,
    file_created: bool,
    directory_removed: bool,
}

impl SecretFile {
    fn create(label: &str, contents: &str) -> io::Result<Self> {
        Self::create_in(&wireguard_key_root()?, label, contents)
    }

    fn create_in(root: &Path, label: &str, contents: &str) -> io::Result<Self> {
        key_directory::validate_directory(root, true)?;
        if !matches!(label, "private" | "preshared") {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid WireGuard key label",
            ));
        }
        let directory = root.join(format!("axiom-wg-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&directory)?;
        let path = directory.join(label);
        let mut guard = Self {
            directory,
            path,
            file_created: false,
            directory_removed: false,
        };
        key_directory::validate_directory(&guard.directory, true)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);

        let mut file = options.open(&guard.path)?;
        guard.file_created = true;
        file.write_all(contents.as_bytes())?;
        Ok(guard)
    }

    fn finish(mut self) -> io::Result<()> {
        self.cleanup()
    }

    fn cleanup(&mut self) -> io::Result<()> {
        let mut first_error = None;
        if self.file_created {
            match fs::remove_file(&self.path) {
                Ok(()) => self.file_created = false,
                Err(error) => first_error = Some(error),
            }
        }
        if !self.directory_removed {
            match fs::remove_dir(&self.directory) {
                Ok(()) => self.directory_removed = true,
                Err(error) if first_error.is_none() => first_error = Some(error),
                Err(_) => {}
            }
        }
        first_error.map_or(Ok(()), Err)
    }
}

impl Drop for SecretFile {
    fn drop(&mut self) {
        // Error/unwind fallback only; no recursion or panic during unwinding.
        let _ = self.cleanup();
    }
}

fn finish_secret_files(private: SecretFile, preshared: Option<SecretFile>) -> io::Result<()> {
    let private_result = private.finish();
    let preshared_result = preshared.map(SecretFile::finish).unwrap_or(Ok(()));
    private_result.and(preshared_result)
}

impl TunnelSpec {
    /// Parse from a raw NetworkConfig + decrypted private key.
    /// `iface_addr` is derived from the allowed-ips' first /32 for simplicity
    /// — production configs may pin it explicitly in the creds envelope.
    pub fn from_config(
        cfg: &NetworkConfig,
        private_key: &str,
        iface_addr: &str,
    ) -> Result<Self, String> {
        let peer_pubkey = cfg
            .wg_public_key
            .as_deref()
            .ok_or("wireguard mode requires wg_public_key")?;
        let endpoint = cfg
            .wg_endpoint
            .as_deref()
            .ok_or("wireguard mode requires wg_endpoint")?;
        let allowed_ips = cfg.wg_allowed_ips.as_deref().unwrap_or("0.0.0.0/0");

        // Validate the private key the same way as any WG key (44 base64 chars).
        NetworkConfig::sanitize_key(private_key)?;
        NetworkConfig::sanitize_key(peer_pubkey)?;
        let endpoint = NetworkConfig::sanitize_hostport(endpoint)?;
        let allowed_ips = NetworkConfig::sanitize_cidrs(allowed_ips)?;
        if !iface_addr.contains('/') || iface_addr.starts_with('-') {
            return Err("invalid tunnel interface address".to_string());
        }

        Ok(TunnelSpec {
            iface_addr: iface_addr.to_string(),
            peer_pubkey: peer_pubkey.to_string(),
            endpoint,
            allowed_ips,
            keepalive: cfg.wg_persistent_keepalive,
        })
    }
}

/// Bring up the WireGuard tunnel inside the model's netns.
/// Steps (all executed inside the namespace via `ip netns exec`):
///   1. create the wireguard interface
///   2. set the private key + peer (pubkey, endpoint, allowed-ips, keepalive)
///   3. assign the tunnel address
///   4. bring the interface up (route via allowed-ips is automatic)
#[instrument(skip_all)]
pub fn bring_up_tunnel(
    ns: &str,
    spec: &TunnelSpec,
    private_key: &str,
    preshared_key: Option<&str>,
) -> io::Result<()> {
    let exec = |args: &[&str]| -> io::Result<String> { crate::netns::execute_in_netns(ns, args) };

    // Create the interface.
    exec(&["ip", "link", "add", TUNNEL_IFACE, "type", "wireguard"])?;

    // Keep keys out of argv and in wg's policy-compatible private directory.
    let key_file = SecretFile::create("private", private_key)?;
    let psk_file = preshared_key
        .map(|key| SecretFile::create("preshared", key))
        .transpose()?;
    let mut args: Vec<String> = vec![
        "wg".into(),
        "set".into(),
        TUNNEL_IFACE.into(),
        "private-key".into(),
        key_file.path.to_string_lossy().into_owned(),
    ];
    args.extend(["peer".into(), spec.peer_pubkey.clone()]);
    if let Some(psk_file) = &psk_file {
        args.extend([
            "preshared-key".into(),
            psk_file.path.to_string_lossy().into_owned(),
        ]);
    }
    args.extend([
        "endpoint".into(),
        spec.endpoint.clone(),
        "allowed-ips".into(),
        spec.allowed_ips.clone(),
    ]);
    if let Some(k) = spec.keepalive {
        let ks = k.to_string();
        args.extend(["persistent-keepalive".into(), ks]);
    }
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let configured = exec(&arg_refs);
    // Try both cleanups even on configuration failure. Never report success if
    // cleanup failed, and preserve the primary wg error when it failed too.
    let cleaned = finish_secret_files(key_file, psk_file);
    configured?;
    cleaned?;

    // Assign the tunnel address and bring it up.
    exec(&[
        "ip",
        "address",
        "add",
        &spec.iface_addr,
        "dev",
        TUNNEL_IFACE,
    ])?;
    exec(&["ip", "link", "set", TUNNEL_IFACE, "up"])?;

    // wg-quick semantics: the kernel does NOT add allowed-ips routes until
    // the peer is (re)applied while the interface is up, so add them
    // explicitly. Each comma/space-separated CIDR gets a route via the tunnel.
    for cidr in spec.allowed_ips.split([',', ' ']).filter(|c| !c.is_empty()) {
        let family = if cidr.contains(':') { "-6" } else { "-4" };
        match exec(&[
            "ip",
            family,
            "route",
            "add",
            cidr,
            "dev",
            TUNNEL_IFACE,
            "metric",
            "10",
        ]) {
            Ok(_) => {}
            Err(error) if error.to_string().contains("File exists") => {
                warn!(netns = %ns, cidr, "Tunnel route already exists");
            }
            Err(error) => return Err(error),
        }
    }

    info!(netns = %ns, iface = %TUNNEL_IFACE, endpoint = %spec.endpoint, "WireGuard tunnel up");
    Ok(())
}

/// Remove the tunnel interface from the namespace (idempotent).
#[instrument]
pub fn teardown_tunnel(ns: &str) -> io::Result<()> {
    let _ = crate::netns::execute_in_netns(ns, &["ip", "link", "del", TUNNEL_IFACE]);
    info!(netns = %ns, "Tunnel interface removed");
    Ok(())
}

/// Query the tunnel interface for a handshake (WireGuard only) — used by
/// health checks to prove the tunnel is actually up, not just configured.
pub fn tunnel_has_handshake(ns: &str) -> bool {
    match crate::netns::execute_in_netns(ns, &["wg", "show", TUNNEL_IFACE, "latest-handshakes"]) {
        Ok(out) => {
            // Format: <peer-pubkey>\t<unix-seconds>; non-zero time = handshake.
            out.split_whitespace()
                .nth(1)
                .map(|t| t != "0")
                .unwrap_or(false)
        }
        Err(e) => {
            warn!(netns = %ns, error = %e, "wg show failed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{EgressMode, NetworkConfig};
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn base_cfg() -> NetworkConfig {
        NetworkConfig {
            model_id: "m1".to_string(),
            org_id: "o1".to_string(),
            mode: EgressMode::WireGuard,
            proxy_addr: None,
            wg_public_key: Some("S9r2v8sTqFm9W1zVZ6t0j5gZqQyHnYjQeWtXnWmVsUc=".to_string()),
            wg_endpoint: Some("vpn.example.com:51820".to_string()),
            wg_allowed_ips: Some("0.0.0.0/0".to_string()),
            wg_persistent_keepalive: Some(25),
            expected_egress_ip: None,
            failover_proxy_addrs: vec![],
            enc_creds: None,
            enc_nonce: None,
            dek_id: None,
        }
    }

    #[test]
    fn tunnel_spec_parses() {
        let cfg = base_cfg();
        let spec = TunnelSpec::from_config(
            &cfg,
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "10.7.0.2/32",
        )
        .unwrap();
        assert_eq!(spec.peer_pubkey, cfg.wg_public_key.unwrap());
        assert_eq!(spec.endpoint, "vpn.example.com:51820");
        assert_eq!(spec.allowed_ips, "0.0.0.0/0");
        assert_eq!(spec.keepalive, Some(25));
    }

    #[test]
    fn tunnel_spec_rejects_unsafe_input() {
        let mut cfg = base_cfg();
        cfg.wg_endpoint = Some("$(evil)".to_string());
        assert!(TunnelSpec::from_config(
            &cfg,
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "10.7.0.2/32"
        )
        .is_err());

        let mut cfg2 = base_cfg();
        cfg2.wg_public_key = None;
        assert!(TunnelSpec::from_config(
            &cfg2,
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "10.7.0.2/32"
        )
        .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn secret_files_are_private_and_removed_after_use() {
        let root = secret_fixture();
        let path;
        let directory;
        {
            let secret = SecretFile::create_in(&root.0, "private", "not-for-logs").unwrap();
            path = secret.path.clone();
            directory = secret.directory.clone();
            assert_eq!(fs::read_to_string(&path).unwrap(), "not-for-logs");
            #[cfg(unix)]
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
            secret.finish().unwrap();
        }
        assert!(!path.exists());
        assert!(!directory.exists());
    }

    #[cfg(unix)]
    struct SecretFixture(PathBuf);
    #[cfg(unix)]
    impl Drop for SecretFixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[cfg(unix)]
    fn secret_fixture() -> SecretFixture {
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!("axiom-secret-test-{}", Uuid::new_v4()));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        SecretFixture(root)
    }

    #[cfg(unix)]
    #[test]
    fn secret_finish_preserves_unexpected_entries_and_reports_failure() {
        let root = secret_fixture();
        let secret = SecretFile::create_in(&root.0, "private", "synthetic").unwrap();
        let directory = secret.directory.clone();
        let path = secret.path.clone();
        fs::write(directory.join("unexpected"), "keep").unwrap();
        assert_eq!(
            secret.finish().unwrap_err().kind(),
            io::ErrorKind::DirectoryNotEmpty
        );
        assert!(!path.exists());
        assert_eq!(
            fs::read_to_string(directory.join("unexpected")).unwrap(),
            "keep"
        );
    }

    #[cfg(unix)]
    #[test]
    fn secret_finish_reports_missing_file_and_still_removes_directory() {
        let root = secret_fixture();
        let secret = SecretFile::create_in(&root.0, "private", "synthetic").unwrap();
        let directory = secret.directory.clone();
        fs::remove_file(&secret.path).unwrap();
        assert_eq!(secret.finish().unwrap_err().kind(), io::ErrorKind::NotFound);
        assert!(!directory.exists());
    }

    #[cfg(unix)]
    #[test]
    fn secret_cleanup_attempts_both_keys_after_first_failure() {
        let root = secret_fixture();
        let private = SecretFile::create_in(&root.0, "private", "synthetic").unwrap();
        let psk = SecretFile::create_in(&root.0, "preshared", "synthetic").unwrap();
        let psk_directory = psk.directory.clone();
        fs::write(private.directory.join("unexpected"), "keep").unwrap();
        assert!(finish_secret_files(private, Some(psk)).is_err());
        assert!(!psk_directory.exists());
    }

    #[cfg(unix)]
    #[test]
    fn secret_unwind_cleans_keys_without_double_panic() {
        let root = secret_fixture();
        assert!(std::panic::catch_unwind(|| {
            let _secret = SecretFile::create_in(&root.0, "private", "synthetic").unwrap();
            panic!("synthetic failure");
        })
        .is_err());
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn secret_rejects_unsafe_root_and_label_without_writes() {
        let root = secret_fixture();
        for label in ["../escape", "private/nested", "", "unexpected"] {
            assert!(SecretFile::create_in(&root.0, label, "synthetic").is_err());
        }
        fs::set_permissions(&root.0, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(SecretFile::create_in(&root.0, "private", "synthetic").is_err());
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 0);
    }
}
