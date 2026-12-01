use std::fs::{DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub struct WgKeyFiles {
    pub directory: PathBuf,
    pub private_key: PathBuf,
    pub preshared_key: PathBuf,
    created_files: Vec<PathBuf>,
    directory_removed: bool,
}

// Exact stderr matches only. Never forward arbitrary command text, paths or key bytes.
fn comparison_error_class(code: Option<i32>, stderr: &[u8]) -> &'static str {
    if code == Some(0) { return "success"; }
    match stderr {
        b"fopen: Permission denied\n" | b"fopen: Operation not permitted\n" => "file-access-denied",
        b"Unable to modify interface: Operation not permitted\n"
        | b"Unable to modify interface: Permission denied\n" => "interface-configuration-denied",
        _ => "other",
    }
}

impl WgKeyFiles {
    /// Report cleanup failures on the normal success path.
    pub fn finish(mut self) -> io::Result<()> {
        self.cleanup_with(|path| std::fs::remove_file(path), |path| std::fs::remove_dir(path))
    }

    fn cleanup_with(
        &mut self,
        mut remove_file: impl FnMut(&Path) -> io::Result<()>,
        mut remove_dir: impl FnMut(&Path) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut first_error = None;
        self.created_files.retain(|path| match remove_file(path) {
            Ok(()) => false,
            Err(error) => {
                if first_error.is_none() { first_error = Some(error); }
                true
            }
        });
        if !self.directory_removed {
            match remove_dir(&self.directory) {
                Ok(()) => {
                    self.directory_removed = true;
                    self.created_files.clear();
                }
                Err(error) => if first_error.is_none() { first_error = Some(error); },
            }
        }
        match first_error { Some(error) => Err(error), None => Ok(()) }
    }

    #[cfg(test)]
    fn finish_with(
        mut self,
        remove_file: impl FnMut(&Path) -> io::Result<()>,
        remove_dir: impl FnMut(&Path) -> io::Result<()>,
    ) -> io::Result<()> {
        self.cleanup_with(remove_file, remove_dir)
    }

    /// Diagnostic only: neither outcome replaces the caller's original failed status.
    /// The caller must verify that tmpfs_root is the existing private tmpfs mount.
    pub fn compare_failed_access(
        &self,
        tmpfs_root: &Path,
        name: &str,
        private_key: &str,
        preshared_key: &str,
        mut apply: impl FnMut(&Path) -> io::Result<(Option<i32>, Vec<u8>)>,
    ) -> String {
        fn status(result: io::Result<(Option<i32>, Vec<u8>)>) -> String {
            match result {
                Ok((code, stderr)) => format!("exit={code:?}, class={}", comparison_error_class(code, &stderr)),
                Err(error) => format!("spawn_errno={:?}", error.raw_os_error()),
            }
        }
        let original = status(apply(&self.private_key));
        match create(tmpfs_root, name, private_key, preshared_key) {
            Ok(keys) => {
                let tmpfs = status(apply(&keys.private_key));
                let cleanup = match keys.finish() {
                    Ok(()) => "ok".to_owned(),
                    Err(error) => format!("errno={:?}", error.raw_os_error()),
                };
                format!("original_repeat: {original}; tmpfs: {tmpfs}; tmpfs_cleanup: {cleanup}")
            }
            Err(error) => format!("original_repeat: {original}; tmpfs_create_errno={:?}", error.raw_os_error()),
        }
    }

    /// Failure-only evidence: no key contents, paths, addresses, or raw command output.
    pub fn diagnostics(&self) -> String {
        let mut evidence = Vec::new();
        #[cfg(target_os = "linux")]
        {
            if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
                evidence.extend(safe_status("parent", &status));
            }
            match std::fs::read_to_string("/proc/thread-self/status") {
                Ok(status) => evidence.extend(safe_status("calling_thread", &status)),
                Err(error) => evidence.push(format!("calling_thread: status_errno={:?}", error.raw_os_error())),
            }
            executable_metadata(&mut evidence);
            // Keep filesystem identity bounded; never print mount sources/options.
            let fs_type = std::process::Command::new("/usr/bin/stat")
                .args(["-f", "-c", "%T", "--"])
                .arg(&self.directory)
                .stderr(std::process::Stdio::null())
                .output()
                .ok()
                .filter(|output| output.status.success())
                .map(|output| match String::from_utf8_lossy(&output.stdout).trim() {
                    "overlayfs" => "overlayfs",
                    "tmpfs" => "tmpfs",
                    "ext2/ext3" => "ext",
                    "xfs" => "xfs",
                    "btrfs" => "btrfs",
                    _ => "other",
                })
                .unwrap_or("unavailable");
            evidence.push(format!("directory: filesystem={fs_type}"));
            // Observe a fresh child's credentials and read-open without reading key bytes.
            // Never forward stderr: shell errors can contain the supplied path.
            let script = r#"while IFS=: read -r field value; do
case "$field" in Uid|Gid|CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs|Seccomp) printf '%s:%s
' "$field" "$value";; esac
done < /proc/self/status
if (exec 3< "$1") 2>/dev/null; then printf 'key_open:1
'; else printf 'key_open:0
'; fi"#;
            match std::process::Command::new("/bin/sh")
                .args(["-c", script, "wg-access-diagnostic"])
                .arg(&self.private_key)
                .stderr(std::process::Stdio::null())
                .output()
            {
                Ok(output) => {
                    evidence.push(format!("child: exit={:?}", output.status.code()));
                    evidence.extend(safe_status("child", &String::from_utf8_lossy(&output.stdout)));
                }
                Err(error) => evidence.push(format!("child: spawn_errno={:?}", error.raw_os_error())),
            }
        }
        for (label, path) in [("directory", &self.directory), ("private", &self.private_key), ("preshared", &self.preshared_key)] {
            append_metadata(&mut evidence, label, path);
        }
        for (index, path) in self.directory.ancestors().skip(1).enumerate() {
            append_metadata(&mut evidence, &format!("ancestor[{index}]"), path);
        }
        match std::fs::File::open(&self.private_key) {
            Ok(_) => evidence.push("parent: key_open=1".to_owned()),
            Err(error) => evidence.push(format!("parent: key_open=0 errno={:?}", error.raw_os_error())),
        }
        evidence.join("; ")
    }
}

#[cfg(target_os = "linux")]
fn executable_metadata(evidence: &mut Vec<String>) {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
    unsafe extern "C" {
        fn access(path: *const c_char, mode: c_int) -> c_int;
        fn fgetxattr(fd: c_int, name: *const c_char, value: *mut c_void, size: usize) -> isize;
    }
    // Resolve the executable without logging PATH or executing a resolver shell.
    let wg = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths).map(|dir| dir.join("wg")).find(|path| {
            path.is_file() && CString::new(path.as_os_str().as_bytes()).ok()
                .is_some_and(|path| unsafe { access(path.as_ptr(), 1) } == 0)
        })
    });
    for (label, path) in [("wg_executable", wg), ("shell_executable", Some(PathBuf::from("/bin/sh")))] {
        let Some(path) = path else { evidence.push(format!("{label}: unresolved")); continue; };
        // Canonicalization follows the selected executable's symlink, not a fixture.
        let file = std::fs::canonicalize(path).and_then(std::fs::File::open);
        let mut file = match file {
            Ok(file) => file,
            Err(error) => { evidence.push(format!("{label}: open_errno={:?}", error.raw_os_error())); continue; }
        };
        match file.metadata() {
            Ok(m) => evidence.push(format!("{label}: uid={} gid={} mode={:o}", m.uid(), m.gid(), m.mode() & 0o7777)),
            Err(error) => evidence.push(format!("{label}: metadata_errno={:?}", error.raw_os_error())),
        }
        // Query only presence/length of the capability xattr, never its contents.
        let caps = unsafe { fgetxattr(file.as_raw_fd(), c"security.capability".as_ptr(), std::ptr::null_mut(), 0) };
        if caps >= 0 {
            evidence.push(format!("{label}: file_capability_present={}", u8::from(caps > 0)));
        } else {
            let errno = io::Error::last_os_error().raw_os_error();
            if errno == Some(61) { // Linux ENODATA: attribute absent, not an inspection failure.
                evidence.push(format!("{label}: file_capability_present=0"));
            } else {
                evidence.push(format!("{label}: file_capability_errno={errno:?}"));
            }
        }
        let mut bytes = Vec::new();
        match (&mut file).take(16 * 1024 * 1024 + 1).read_to_end(&mut bytes) {
            Ok(_) if bytes.len() <= 16 * 1024 * 1024 => {
                let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
                let hash: String = digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
                evidence.push(format!("{label}: sha256={hash}"));
            }
            Ok(_) => evidence.push(format!("{label}: hash_size_limit")),
            Err(error) => evidence.push(format!("{label}: hash_errno={:?}", error.raw_os_error())),
        }
    }
}

fn append_metadata(evidence: &mut Vec<String>, label: &str, path: &Path) {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                evidence.push(format!("{label}: uid={} gid={} mode={:o} dev={} symlink={}",
                    metadata.uid(), metadata.gid(), metadata.mode() & 0o777,
                    metadata.dev(), metadata.file_type().is_symlink()));
            }
            #[cfg(not(unix))]
            evidence.push(format!("{label}: readonly={}", metadata.permissions().readonly()));
        }
        Err(error) => evidence.push(format!("{label}: metadata_errno={:?}", error.raw_os_error())),
    }
}

#[cfg(target_os = "linux")]
fn safe_status(scope: &str, status: &str) -> Vec<String> {
    status.lines().filter_map(|line| {
        let (field, value) = line.split_once(':')?;
        let hex = matches!(field, "CapInh" | "CapPrm" | "CapEff" | "CapBnd" | "CapAmb");
        if !hex && !matches!(field, "Uid" | "Gid" | "NoNewPrivs" | "Seccomp" | "key_open") {
            return None;
        }
        let values: Vec<_> = value.split_whitespace().collect();
        if values.is_empty() || values.len() > 4 || !values.iter().all(|v| {
            v.len() <= 16 && v.bytes().all(|b| if hex { b.is_ascii_hexdigit() } else { b.is_ascii_digit() })
        }) {
            return None;
        }
        Some(format!("{scope}: {field}={}", values.join(",")))
    }).collect()
}

impl Drop for WgKeyFiles {
    fn drop(&mut self) {
        // Only unlink files successfully created by this guard. Never recurse:
        // an unexpected entry must survive rather than broadening cleanup.
        let _ = self.cleanup_with(|path| std::fs::remove_file(path), |path| std::fs::remove_dir(path));
    }
}

pub fn create(
    root: &Path,
    name: &str,
    private_key: &str,
    preshared_key: &str,
) -> io::Result<WgKeyFiles> {
    create_with_hook(root, name, private_key, preshared_key, |_| Ok(()))
}

fn create_with_hook(
    root: &Path,
    name: &str,
    private_key: &str,
    preshared_key: &str,
    after_private: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<WgKeyFiles> {
    if Path::new(name).components().count() != 1
        || !matches!(Path::new(name).components().next(), Some(std::path::Component::Normal(_)))
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "key directory name must be one normal component"));
    }
    let directory = root.join(name);
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&directory)?;

    fn write_new(guard: &mut WgKeyFiles, path: PathBuf, value: &str) -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path)?;
        // Register ownership before writing so errors and unwinding clean up
        // even a partially written file.
        guard.created_files.push(path);
        file.write_all(value.as_bytes())
    }

    let private_path = directory.join("private-key");
    let preshared_path = directory.join("preshared-key");
    let mut guard = WgKeyFiles {
        directory,
        private_key: private_path,
        preshared_key: preshared_path,
        created_files: Vec::with_capacity(2),
        directory_removed: false,
    };
    write_new(&mut guard, root.join(name).join("private-key"), private_key)?;
    after_private(&guard.directory)?;
    write_new(&mut guard, root.join(name).join("preshared-key"), preshared_key)?;
    Ok(guard)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn virtual_keys() -> WgKeyFiles {
        let directory = std::env::temp_dir().join(format!(
            "axiom-virtual-wg-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        assert!(!directory.exists());
        let private_key = directory.join("private-key");
        let preshared_key = directory.join("preshared-key");
        WgKeyFiles { directory, private_key: private_key.clone(), preshared_key: preshared_key.clone(),
            created_files: vec![private_key, preshared_key], directory_removed: false }
    }

    #[test]
    fn finish_success_removes_owned_files_and_directory() {
        let keys = virtual_keys();
        let expected = vec![keys.private_key.clone(), keys.preshared_key.clone()];
        let mut removed = Vec::new();
        let mut dirs = Vec::new();
        keys.finish_with(|p| { removed.push(p.to_owned()); Ok(()) }, |p| { dirs.push(p.to_owned()); Ok(()) }).unwrap();
        assert_eq!(removed, expected);
        assert_eq!(dirs.len(), 1);
    }

    #[test]
    fn finish_real_io_reports_missing_owned_path() {
        let error = virtual_keys().finish().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn finish_reports_removal_failure_and_attempts_remaining_files() {
        let keys = virtual_keys();
        let private = keys.private_key.clone();
        let mut removed = Vec::new();
        let err = keys.finish_with(|p| { removed.push(p.to_owned()); if p == private { Err(io::Error::new(io::ErrorKind::PermissionDenied, "synthetic failure")) } else { Ok(()) } }, |_| Err(io::Error::new(io::ErrorKind::DirectoryNotEmpty, "synthetic failure"))).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(removed.len(), 2);
    }

    #[test]
    fn finish_unwind_does_not_double_panic_on_cleanup_errors() {
        let result = std::panic::catch_unwind(|| {
            let _keys = virtual_keys();
            panic!("synthetic original failure");
        });
        assert!(result.is_err());
    }

    #[test]
    fn finish_preserves_unexpected_entries_and_reports_nonempty_directory() {
        let keys = virtual_keys();
        let expected = vec![keys.private_key.clone(), keys.preshared_key.clone()];
        let mut removed = Vec::new();
        let error = keys.finish_with(|p| { removed.push(p.to_owned()); Ok(()) }, |_| Err(io::Error::new(io::ErrorKind::DirectoryNotEmpty, "unexpected entry preserved"))).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::DirectoryNotEmpty);
        assert_eq!(removed, expected);
    }
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "axiom-wg-guard-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    #[test]
    fn finish_real_filesystem_success_removes_owned_entries() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "synthetic-private", "synthetic-psk").unwrap();
        let directory = keys.directory.clone();
        let private_key = keys.private_key.clone();
        let preshared_key = keys.preshared_key.clone();
        keys.finish().unwrap();
        assert!(!private_key.exists());
        assert!(!preshared_key.exists());
        assert!(!directory.exists());
    }

    #[test]
    fn finish_real_filesystem_preserves_unexpected_entry() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "synthetic-private", "synthetic-psk").unwrap();
        let directory = keys.directory.clone();
        let private_key = keys.private_key.clone();
        let preshared_key = keys.preshared_key.clone();
        let unexpected = directory.join("unexpected");
        fs::write(&unexpected, "synthetic-unowned-entry").unwrap();
        let error = keys.finish().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::DirectoryNotEmpty);
        assert!(!private_key.exists());
        assert!(!preshared_key.exists());
        assert_eq!(fs::read_to_string(&unexpected).unwrap(), "synthetic-unowned-entry");
    }

    #[test]
    fn private_modes_contents_and_normal_drop() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "synthetic-private", "synthetic-psk").unwrap();
        assert_eq!(fs::read_to_string(&keys.private_key).unwrap(), "synthetic-private");
        assert_eq!(fs::read_to_string(&keys.preshared_key).unwrap(), "synthetic-psk");
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            for (path, mode) in [(&keys.directory, 0o700), (&keys.private_key, 0o600), (&keys.preshared_key, 0o600)] {
                assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o777, mode);
            }
        }
        drop(keys);
        assert!(!f.0.join("keys").exists());
    }
    #[test]
    fn diagnostics_never_include_key_contents() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "PRIVATE-CONTENT-MUST-NOT-APPEAR", "PSK-CONTENT-MUST-NOT-APPEAR").unwrap();
        let evidence = keys.diagnostics();
        assert!(!evidence.contains("PRIVATE-CONTENT-MUST-NOT-APPEAR"));
        assert!(!evidence.contains("PSK-CONTENT-MUST-NOT-APPEAR"));
        #[cfg(unix)]
        assert!(evidence.contains("mode=600") && evidence.contains("mode=700"));
    }
    #[test]
    fn diagnostics_hide_address_like_paths_and_contents() {
        let f = Fixture::new();
        let keys = create(&f.0, "192.0.2.123", "PRIVATE-SECRET", "2001:db8::123").unwrap();
        let evidence = keys.diagnostics();
        for forbidden in ["192.0.2.123", "2001:db8::123", "PRIVATE-SECRET"] {
            assert!(!evidence.contains(forbidden));
        }
        assert!(evidence.contains("parent: key_open=1"));
        #[cfg(target_os = "linux")]
        assert!(evidence.contains("child: key_open=1"));
    }

    #[test]
    fn diagnostics_report_missing_key_without_path_disclosure() {
        let f = Fixture::new();
        let keys = create(&f.0, "192.0.2.124", "synthetic", "synthetic").unwrap();
        fs::remove_file(&keys.private_key).unwrap();
        let evidence = keys.diagnostics();
        assert!(evidence.contains("parent: key_open=0"));
        assert!(!evidence.contains("192.0.2.124"));
        #[cfg(target_os = "linux")]
        assert!(evidence.contains("child: key_open=0"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn diagnostics_status_allowlist_rejects_addresses_and_arbitrary_text() {
        let evidence = safe_status("child",
            "Uid:	0 0 0 0
CapEff:	00000000002011e0
key_open:1
Name:PRIVATE-SECRET
Uid:192.0.2.1
CapEff:2001:db8::1
Seccomp:2").join(";");
        assert!(evidence.contains("child: key_open=1"));
        assert!(evidence.contains("child: Seccomp=2"));
        assert!(!evidence.contains("PRIVATE") && !evidence.contains("192.") && !evidence.contains("2001:"));
    }

    #[test]
    fn comparison_error_classes_are_exact_and_do_not_forward_stderr() {
        assert_eq!(comparison_error_class(Some(1), b"fopen: Permission denied\n"), "file-access-denied");
        assert_eq!(comparison_error_class(Some(1), b"fopen: Operation not permitted\n"), "file-access-denied");
        assert_eq!(comparison_error_class(Some(1), b"Unable to modify interface: Operation not permitted\n"), "interface-configuration-denied");
        assert_eq!(comparison_error_class(Some(1), b"Unable to modify interface: Permission denied\n"), "interface-configuration-denied");
        for stderr in [b"PRIVATE-SECRET 192.0.2.123 2001:db8::1 /private/path".as_slice(), b"fopen: Permission denied\nPRIVATE-SECRET", b"\xff\x00"] {
            assert_eq!(comparison_error_class(Some(1), stderr), "other");
            assert_eq!(comparison_error_class(None, stderr), "other");
            assert_eq!(comparison_error_class(Some(0), stderr), "success");
        }
        let f = Fixture::new();
        let keys = create(&f.0, "original", "synthetic", "synthetic").unwrap();
        let result = keys.compare_failed_access(&f.0, "comparison", "synthetic", "synthetic", |_| {
            Ok((Some(1), b"PRIVATE-SECRET 192.0.2.123 2001:db8::1 /private/path".to_vec()))
        });
        assert_eq!(result, "original_repeat: exit=Some(1), class=other; tmpfs: exit=Some(1), class=other; tmpfs_cleanup: ok");
    }

    #[test]
    fn comparison_keeps_original_fixture_and_cleans_only_new_fixture() {
        let f = Fixture::new();
        let keys = create(&f.0, "original", "PRIVATE-SECRET", "PSK-SECRET").unwrap();
        let mut paths = Vec::new();
        let result = keys.compare_failed_access(&f.0, "comparison", "PRIVATE-SECRET", "PSK-SECRET", |path| {
            paths.push(path.to_owned());
            Ok((Some(if paths.len() == 1 { 1 } else { 0 }), Vec::new()))
        });
        assert_eq!(paths, vec![keys.private_key.clone(), f.0.join("comparison/private-key")]);
        assert!(result.contains("original_repeat: exit=Some(1), class=other; tmpfs: exit=Some(0), class=success"));
        assert!(!result.contains("SECRET") && !result.contains(&f.0.to_string_lossy().to_string()));
        assert_eq!(fs::read_to_string(&keys.private_key).unwrap(), "PRIVATE-SECRET");
        assert!(!f.0.join("comparison").exists());
    }

    #[test]
    fn comparison_preserves_unowned_directory_and_hides_command_errors() {
        let f = Fixture::new();
        let keys = create(&f.0, "original", "synthetic", "synthetic").unwrap();
        fs::create_dir(f.0.join("existing")).unwrap();
        fs::write(f.0.join("existing/keep"), "keep").unwrap();
        let mut calls = 0;
        let result = keys.compare_failed_access(&f.0, "existing", "synthetic", "synthetic", |_| {
            calls += 1;
            Err(io::Error::other("PRIVATE-SECRET 192.0.2.123"))
        });
        assert_eq!(calls, 1);
        assert!(result.contains("spawn_errno=None") && result.contains("tmpfs_create_errno="));
        for forbidden in ["PRIVATE-SECRET", "192.0.2.123"] { assert!(!result.contains(forbidden)); }
        assert_eq!(fs::read_to_string(f.0.join("existing/keep")).unwrap(), "keep");
    }

    #[test]
    fn panic_unwinds_and_removes_keys() {
        let f = Fixture::new();
        assert!(std::panic::catch_unwind(|| {
            let _keys = create(&f.0, "keys", "synthetic", "synthetic").unwrap();
            panic!("synthetic assertion failure");
        }).is_err());
        assert!(!f.0.join("keys").exists());
    }
    #[test]
    fn error_after_first_write_removes_partial_files() {
        let f = Fixture::new();
        assert!(create_with_hook(&f.0, "keys", "synthetic", "synthetic", |_| {
            Err(io::Error::other("synthetic creation failure"))
        }).is_err());
        assert!(!f.0.join("keys").exists());
    }
    #[test]
    fn panic_during_creation_removes_partial_files() {
        let f = Fixture::new();
        assert!(std::panic::catch_unwind(|| {
            let _ = create_with_hook(&f.0, "keys", "synthetic", "synthetic", |_| {
                panic!("synthetic creation panic")
            });
        }).is_err());
        assert!(!f.0.join("keys").exists());
    }
    #[test]
    fn failed_second_create_preserves_unowned_entry() {
        let f = Fixture::new();
        assert!(create_with_hook(&f.0, "keys", "synthetic", "synthetic", |dir| {
            fs::write(dir.join("preshared-key"), "unowned-entry")
        }).is_err());
        assert!(!f.0.join("keys/private-key").exists());
        assert_eq!(fs::read_to_string(f.0.join("keys/preshared-key")).unwrap(), "unowned-entry");
    }
    #[test]
    fn existing_directory_is_never_adopted() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "original", "original").unwrap();
        assert!(create(&f.0, "keys", "replacement", "replacement").is_err());
        assert_eq!(fs::read_to_string(&keys.private_key).unwrap(), "original");
    }
    #[cfg(unix)]
    #[test]
    fn existing_symlink_is_never_followed() {
        let f = Fixture::new();
        fs::create_dir(f.0.join("target")).unwrap();
        std::os::unix::fs::symlink(f.0.join("target"), f.0.join("keys")).unwrap();
        assert!(create(&f.0, "keys", "synthetic", "synthetic").is_err());
        assert!(fs::symlink_metadata(f.0.join("keys")).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_dir(f.0.join("target")).unwrap().count(), 0);
    }
    #[test]
    fn drop_does_not_recurse_into_unexpected_entries() {
        let f = Fixture::new();
        let keys = create(&f.0, "keys", "synthetic", "synthetic").unwrap();
        fs::write(keys.directory.join("unexpected"), "preserved").unwrap();
        drop(keys);
        assert!(!f.0.join("keys/private-key").exists());
        assert!(!f.0.join("keys/preshared-key").exists());
        assert_eq!(fs::read_to_string(f.0.join("keys/unexpected")).unwrap(), "preserved");
    }
    #[test]
    fn directory_name_cannot_escape_owned_root() {
        let f = Fixture::new();
        for name in ["", ".", "..", "/tmp/escape", "../escape", "nested/keys"] {
            assert!(create(&f.0, name, "synthetic", "synthetic").is_err(), "{name}");
        }
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 0);
    }
}
