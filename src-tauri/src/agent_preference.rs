//! Explicit user opt-in to restoring the local agent listener on Task startup.
//! This stores only a versioned preference, never credentials or permissions.
use std::{fs, io::{self, Write}, path::{Path, PathBuf}, sync::Mutex};

const ENABLED: &[u8] = b"task-agent-enabled-v1\n";

pub struct AgentPreference {
    path: PathBuf,
    pub transition: Mutex<()>,
}

impl AgentPreference {
    pub fn new(data_dir: &Path) -> Self {
        Self { path: data_dir.join("agent-access-enabled.v1"), transition: Mutex::new(()) }
    }

    pub fn enabled(&self) -> bool {
        use std::io::Read;
        let Ok(file) = fs::File::open(&self.path) else { return false };
        let mut bytes = Vec::with_capacity(ENABLED.len() + 1);
        file.take(ENABLED.len() as u64 + 1).read_to_end(&mut bytes).is_ok()
            && bytes == ENABLED
    }

    pub fn set(&self, enabled: bool) -> io::Result<()> {
        if !enabled {
            return match fs::remove_file(&self.path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            };
        }
        if self.enabled() { return Ok(()) }
        if let Some(parent) = self.path.parent() { fs::create_dir_all(parent)?; }
        // A partial or malformed marker is never interpreted as opt-in.
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).open(&self.path)?;
        file.write_all(ENABLED)?;
        file.sync_all()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_enable_survives_reconstruction_and_disable_revokes() {
        let dir = std::env::temp_dir().join(format!("task-agent-pref-{}-{:?}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let pref = AgentPreference::new(&dir);
        assert!(!pref.enabled());
        pref.set(true).unwrap();
        assert!(AgentPreference::new(&dir).enabled());
        pref.set(true).unwrap();
        fs::write(&pref.path, b"partial").unwrap();
        assert!(!pref.enabled());
        fs::write(&pref.path, [b'x'; 256]).unwrap();
        assert!(!pref.enabled());
        pref.set(true).unwrap();
        assert!(pref.enabled());
        pref.set(false).unwrap();
        pref.set(false).unwrap();
        assert!(!AgentPreference::new(&dir).enabled());
        fs::remove_dir_all(dir).unwrap();
    }
}