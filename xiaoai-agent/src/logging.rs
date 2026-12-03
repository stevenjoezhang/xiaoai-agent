use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::thread;

use anyhow::{bail, Context};

use crate::config::LoggingConfig;

struct BoundedLog {
    file: File,
    len: u64,
    limit: u64,
}

impl BoundedLog {
    fn open(path: &Path, limit: u64) -> io::Result<Self> {
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        let mut len = file.metadata()?.len();
        if len >= limit {
            file.set_len(0)?;
            len = 0;
        }
        file.flush()?;
        Ok(Self { file, len, limit })
    }

    fn write(&mut self, mut data: &[u8]) -> io::Result<()> {
        while !data.is_empty() {
            if self.len == self.limit {
                self.file.set_len(0)?;
                self.len = 0;
            }
            let size = data.len().min((self.limit - self.len) as usize);
            self.file.write_all(&data[..size])?;
            self.len += size as u64;
            data = &data[size..];
        }
        Ok(())
    }
}

pub fn init(config: &LoggingConfig) -> anyhow::Result<()> {
    if config.max_size_bytes == 0 {
        bail!("logging.max_size_bytes must be greater than zero");
    }
    let path = std::env::var_os("XIAOAI_AGENT_LOG")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| config.path.clone());
    let mut log = BoundedLog::open(&path, config.max_size_bytes)
        .with_context(|| format!("cannot open log {}", path.display()))?;
    let (mut reader, writer) = UnixStream::pair()?;
    for fd in [libc::STDOUT_FILENO, libc::STDERR_FILENO] {
        if unsafe { libc::dup2(writer.as_raw_fd(), fd) } < 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    drop(writer);
    thread::Builder::new()
        .name("log-writer".into())
        .spawn(move || {
            let mut buf = [0; 8192];
            let mut writable = true;
            while let Ok(size) = reader.read(&mut buf) {
                if size == 0 {
                    break;
                }
                if writable && log.write(&buf[..size]).is_err() {
                    writable = false;
                }
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_existing_and_oversized_writes() {
        let path = std::env::temp_dir().join(format!("xiaoai-log-test-{}", std::process::id()));
        std::fs::write(&path, b"old contents").unwrap();
        let mut log = BoundedLog::open(&path, 5).unwrap();
        log.write(b"123456789").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"6789");
        log.write(b"ab").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"b");
        std::fs::remove_file(path).unwrap();
    }
}
