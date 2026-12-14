#![forbid(unsafe_code)]

use flate2::{write::GzEncoder, Compression};
use std::{
    env,
    fs::OpenOptions,
    io::{self, BufRead, Error, ErrorKind, Write},
    process::ExitCode,
    str,
};

const MAX_PAYLOAD: usize = 4 * 1024 * 1024;
const MAX_COUNT: usize = 4096;

fn invalid(message: &'static str) -> Error {
    Error::new(ErrorKind::InvalidData, message)
}

fn integer(text: &str) -> bool {
    text == "0"
        || (!text.starts_with('0') && !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
}

fn duration(text: &str) -> bool {
    match text.split_once('.') {
        None => integer(text),
        Some((whole, fraction)) => {
            integer(whole) && !fraction.is_empty() && fraction.bytes().all(|b| b.is_ascii_digit())
        }
    }
}

fn wrapped(text: &str, left: char, right: char) -> bool {
    text.len() >= 2 && text.starts_with(left) && text.ends_with(right)
}

// Protocol v1 is private to the JS parent. JSON.stringify already escaped strings
// and encoded the nested values. Validate the envelope, then copy those fragments
// directly, preserving JS number formatting and escaped lone surrogates.
fn record(line: &str, output: &mut String) -> io::Result<()> {
    let mut fields = line.split('\t');
    let [Some(name), Some(id), Some(started), Some(status), Some(elapsed), Some(dropped), Some(context), Some(children), Some(error), None] =
        std::array::from_fn(|_| fields.next())
    else {
        return Err(invalid("expected nine fields"));
    };
    if ![name, id, started].iter().all(|s| wrapped(s, '"', '"'))
        || !matches!(status, "ok" | "error")
        || !duration(elapsed)
        || !integer(dropped)
        || !wrapped(context, '{', '}')
        || !wrapped(children, '[', ']')
        || !(error == "null" || wrapped(error, '{', '}'))
        || line.contains('\r')
    {
        return Err(invalid("invalid record envelope"));
    }

    output.push_str(r#"{"kind":"step","name":"#);
    output.push_str(name);
    output.push_str(r#","status":""#);
    output.push_str(status);
    output.push_str(r#"","startMs":0,"durationMs":"#);
    output.push_str(elapsed);
    output.push_str(r#","children":"#);
    output.push_str(children);
    output.push_str(r#","context":"#);
    output.push_str(context);
    output.push_str(r#","dropped":"#);
    output.push_str(dropped);
    output.push_str(r#","startedAt":"#);
    output.push_str(started);
    output.push_str(r#","traceId":"#);
    output.push_str(id);
    if error != "null" {
        output.push_str(r#","error":"#);
        output.push_str(error);
    }
    output.push_str("}\n");
    Ok(())
}

fn serve(
    mut input: impl BufRead,
    mut file: impl Write,
    mut replies: impl Write,
    gzip: bool,
) -> io::Result<()> {
    let mut payload = Vec::new();
    let mut output = String::new();
    let mut compressed = Vec::new();
    replies.write_all(b"READY 1\n")?;
    replies.flush()?;

    // Read one bounded batch at a time. A slow destination naturally blocks
    // this process's input instead of accumulating work in a second queue.
    while !input.fill_buf()?.is_empty() {
        let mut header = [0; 8];
        input.read_exact(&mut header)?;
        let [a, b, c, d, e, f, g, h] = header;
        let size = u32::from_le_bytes([a, b, c, d]) as usize;
        let count = u32::from_le_bytes([e, f, g, h]) as usize;
        if !(1..=MAX_PAYLOAD).contains(&size) || !(1..=MAX_COUNT).contains(&count) {
            return Err(invalid("frame limit exceeded or empty batch"));
        }

        payload.resize(size, 0);
        input.read_exact(&mut payload)?;
        let text = str::from_utf8(&payload).map_err(|_| invalid("invalid UTF-8"))?;
        let text = text
            .strip_suffix('\n')
            .ok_or_else(|| invalid("unterminated record"))?;
        output.clear();
        output.reserve(size + count * 140);
        let mut lines = text.split('\n');
        for _ in 0..count {
            record(
                lines.next().ok_or_else(|| invalid("short batch"))?,
                &mut output,
            )?;
        }
        if lines.next().is_some() {
            return Err(invalid("extra records"));
        }

        if gzip {
            // Each acknowledgement covers a complete independently readable
            // gzip member, even if the parent terminates before the next one.
            compressed.clear();
            let mut encoder = GzEncoder::new(&mut compressed, Compression::fast());
            encoder.write_all(output.as_bytes())?;
            encoder.finish()?;
            file.write_all(&compressed)?;
        } else {
            file.write_all(output.as_bytes())?;
        }
        file.flush()?;
        writeln!(replies, "OK {count}")?;
        replies.flush()?;
    }
    Ok(())
}

fn run() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let usage = || {
        Error::new(
            ErrorKind::InvalidInput,
            "usage: trace-please-engine FILE none|gzip",
        )
    };
    let path = args.next().ok_or_else(usage)?;
    if path == "--version" && args.len() == 0 {
        return writeln!(
            io::stdout(),
            "trace-please-engine {}",
            env!("CARGO_PKG_VERSION")
        );
    }
    let gzip = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("gzip") => true,
        Some("none") => false,
        _ => return Err(usage()),
    };
    if args.len() != 0 {
        return Err(usage());
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    serve(io::stdin().lock(), file, io::stdout().lock(), gzip)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let _ = writeln!(io::stderr(), "trace-please-engine: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;
