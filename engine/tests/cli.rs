#![forbid(unsafe_code)]
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

const EXE: &str = env!("CARGO_BIN_EXE_trace-please-engine");

#[test]
fn append_and_preserve_existing_data() {
    let dir = std::env::temp_dir().join(format!("trace-please-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("trace.ndjson");
    let line = b"\"test\"\t\"id\"\t\"now\"\tok\t1\t0\t{}\t[]\tnull\n";
    for count in 1..=2 {
        let mut child = Command::new(EXE)
            .arg(&path)
            .arg("none")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        input.write_all(&(line.len() as u32).to_le_bytes()).unwrap();
        input.write_all(&1u32.to_le_bytes()).unwrap();
        input.write_all(line).unwrap();
        drop(input);
        let result = child.wait_with_output().unwrap();
        assert!(result.status.success());
        assert_eq!(result.stdout, b"READY 1\nOK 1\n");
        assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), count);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
    }
    fs::remove_file(path).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
fn no_readiness_on_invalid_destination() {
    let result = Command::new(EXE).arg(".").arg("none").output().unwrap();
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
    assert!(!result.stderr.is_empty());
}
