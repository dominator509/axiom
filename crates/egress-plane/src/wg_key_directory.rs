//! WireGuard's executable-specific policy permits keys below /etc/wireguard.
//! Never fall back to TMPDIR or repair permissions on an existing directory.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const WIREGUARD_KEY_ROOT: &str = "/etc/wireguard";

#[cfg(unix)]
fn effective_uid() -> u32 {
    unsafe extern "C" {
        fn geteuid() -> u32;
    }
    unsafe { geteuid() }
}

/// Check the actual directory, not a symlink target. No path or key is in errors.
pub(super) fn validate_directory(path: &Path, private: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = fs::symlink_metadata(path)?;
        if !path.is_absolute()
            || !metadata.is_dir()
            || metadata.file_type().is_symlink()
            || fs::canonicalize(path)? != path
            || metadata.uid() != effective_uid()
            || metadata.mode() & 0o022 != 0
            || (private && metadata.mode() & 0o7777 != 0o700)
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "unsafe WireGuard key directory",
            ));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (path, private);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "private WireGuard key storage requires Unix permissions",
        ))
    }
}

fn ensure_root(parent: &Path) -> io::Result<PathBuf> {
    validate_directory(parent, false)?;
    let root = parent.join("wireguard");
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(&root) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    validate_directory(&root, true)?;
    Ok(root)
}

/// Shared policy-compatible parent, never removed by per-operation cleanup.
/// The privileged tunnel provisioner owns this directory; unprivileged callers
/// fail closed. Existing configurations and their permissions remain untouched.
pub fn wireguard_key_root() -> io::Result<PathBuf> {
    validate_directory(Path::new("/"), false)?;
    ensure_root(Path::new("/etc"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, DirBuilderExt, MetadataExt, PermissionsExt};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("axiom-wg-root-{}", uuid::Uuid::new_v4()));
            fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn root_is_fixed_policy_path_not_environment_selected() {
        assert_eq!(
            Path::new(WIREGUARD_KEY_ROOT),
            Path::new("/etc").join("wireguard")
        );
    }

    #[test]
    fn creates_private_root_and_preserves_existing_contents() {
        let f = Fixture::new();
        let root = ensure_root(&f.0).unwrap();
        let meta = fs::metadata(&root).unwrap();
        assert_eq!(meta.uid(), effective_uid());
        assert_eq!(meta.mode() & 0o7777, 0o700);
        fs::write(root.join("existing"), "synthetic existing configuration").unwrap();
        assert_eq!(ensure_root(&f.0).unwrap(), root);
        assert_eq!(
            fs::read_to_string(root.join("existing")).unwrap(),
            "synthetic existing configuration"
        );
    }

    #[test]
    fn rejects_unsafe_root_without_chmod_or_cleanup() {
        let f = Fixture::new();
        let root = ensure_root(&f.0).unwrap();
        fs::write(root.join("keep"), "keep").unwrap();
        for mode in [0o755, 0o770, 0o777, 0o1700] {
            fs::set_permissions(&root, fs::Permissions::from_mode(mode)).unwrap();
            assert_eq!(
                ensure_root(&f.0).unwrap_err().kind(),
                io::ErrorKind::PermissionDenied
            );
            assert_eq!(fs::metadata(&root).unwrap().mode() & 0o7777, mode);
            assert_eq!(fs::read_to_string(root.join("keep")).unwrap(), "keep");
        }
    }

    #[test]
    fn rejects_symlink_parent_root_and_intermediate_component() {
        let f = Fixture::new();
        let target = f.0.join("target");
        fs::DirBuilder::new().mode(0o700).create(&target).unwrap();
        symlink(&target, f.0.join("wireguard")).unwrap();
        assert!(ensure_root(&f.0).is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        let alias = f.0.join("alias");
        symlink(&target, &alias).unwrap();
        assert!(ensure_root(&alias).is_err());
        fs::DirBuilder::new()
            .mode(0o700)
            .create(target.join("nested"))
            .unwrap();
        assert!(ensure_root(&alias.join("nested")).is_err());
    }

    #[test]
    fn rejects_writable_parent_before_creating_root() {
        let f = Fixture::new();
        fs::set_permissions(&f.0, fs::Permissions::from_mode(0o777)).unwrap();
        assert!(ensure_root(&f.0).is_err());
        assert!(!f.0.join("wireguard").exists());
    }

    #[test]
    fn rejects_nondirectory_root_without_replacing_it() {
        let f = Fixture::new();
        fs::write(f.0.join("wireguard"), "keep").unwrap();
        assert!(ensure_root(&f.0).is_err());
        assert_eq!(fs::read_to_string(f.0.join("wireguard")).unwrap(), "keep");
    }
}
