//! The `.runtime.lock` shared with the command line runtime. Only the standard library is used, so
//! `rustc --edition 2021 --test src-tauri/src/runtime_lock.rs` runs the tests without Tauri.
use std::fs::{File, OpenOptions};
use std::io::{Error, ErrorKind, Result, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

const LOCK_OWNER_SCRIPT: &str = include_str!("../../scripts/runtime-lock-owner.mjs");
const CLEAR_STALE_LOCK: &str = "\nawait clearStaleLock(process.argv[1]).catch((error) => { console.error(error.message); process.exit(1); });\n";

/// Takes the lock. A lock left behind by a crash or a reboot is replaced; a running owner is not.
pub fn acquire(lock_path: &Path, node_path: &Path, backend: SocketAddr) -> Result<File> {
    match create(lock_path) {
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        result => return result,
    }
    // The backend can outlive a crashed app window and still use the database.
    if TcpStream::connect_timeout(&backend, Duration::from_millis(300)).is_ok() {
        return Err(Error::other(format!(
            "another Kalio runtime still answers on http://{backend}"
        )));
    }
    clear_stale(lock_path, node_path)?;
    create(lock_path)
}

fn create(lock_path: &Path) -> Result<File> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(lock_path)?;
    writeln!(
        file,
        "{{\"pid\":{},\"profile\":\"desktop\"}}",
        std::process::id()
    )?;
    Ok(file)
}

fn clear_stale(lock_path: &Path, node_path: &Path) -> Result<()> {
    let mut command = Command::new(node_path);
    command
        .args(["--input-type=module", "--eval"])
        .arg(format!("{LOCK_OWNER_SCRIPT}{CLEAR_STALE_LOCK}"))
        .arg("--")
        .arg(lock_path)
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output()?;
    if output.status.success() {
        return Ok(());
    }
    Err(Error::other(format!(
        "runtime lock {} is in use: {}",
        lock_path.display(),
        String::from_utf8_lossy(&output.stderr).trim()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{create_dir_all, read_to_string, remove_dir_all, write};
    use std::net::TcpListener;
    use std::path::PathBuf;

    fn lock_in(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kalio-lock-{}-{name}", std::process::id()));
        let _ = remove_dir_all(&dir);
        create_dir_all(&dir).unwrap();
        dir.join(".runtime.lock")
    }

    fn free_address() -> SocketAddr {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
    }

    #[test]
    fn replaces_the_lock_of_an_exited_process() {
        let lock = lock_in("exited");
        let mut child = Command::new("node").args(["-e", ""]).spawn().unwrap();
        child.wait().unwrap();
        write(&lock, format!("{{\"pid\":{}}}", child.id())).unwrap();
        acquire(&lock, Path::new("node"), free_address()).unwrap();
        assert!(read_to_string(&lock)
            .unwrap()
            .contains(&std::process::id().to_string()));
    }

    #[test]
    fn keeps_the_lock_of_a_running_process() {
        let lock = lock_in("running");
        let content = format!("{{\"pid\":{}}}", std::process::id());
        write(&lock, &content).unwrap();
        let error = acquire(&lock, Path::new("node"), free_address()).unwrap_err();
        assert!(
            error.to_string().contains("Another Kalio runtime"),
            "{error}"
        );
        assert_eq!(read_to_string(&lock).unwrap(), content);
    }

    #[test]
    fn keeps_the_lock_while_the_old_backend_still_answers() {
        let lock = lock_in("backend");
        write(&lock, "{\"pid\":999999999}").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let error = acquire(&lock, Path::new("node"), listener.local_addr().unwrap()).unwrap_err();
        assert!(error.to_string().contains("still answers"), "{error}");
        assert!(lock.exists());
    }
}
