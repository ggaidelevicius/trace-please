use super::*;
use flate2::bufread::GzDecoder;
use std::io::{BufReader, Read};

const ROW: &str = "\"a\\t📷\"\t\"t1\"\t\"now\"\tok\t2.05\t0\t{\"id\":42}\t[]\tnull\n";
const ERROR: &str = "\"b\"\t\"t2\"\t\"now\"\terror\t3\t1\t{}\t[{\"name\":\"child\"}]\t{\"name\":\"Error\",\"message\":\"bad\\ninput\"}\n";
const EXPECTED: &str = r#"{"kind":"step","name":"a\t📷","status":"ok","startMs":0,"durationMs":2.05,"children":[],"context":{"id":42},"dropped":0,"startedAt":"now","traceId":"t1"}
"#;
const EXPECTED_ERROR: &str = r#"{"kind":"step","name":"b","status":"error","startMs":0,"durationMs":3,"children":[{"name":"child"}],"context":{},"dropped":1,"startedAt":"now","traceId":"t2","error":{"name":"Error","message":"bad\ninput"}}
"#;

fn frame(payload: &[u8], count: u32) -> Vec<u8> {
    let mut bytes = Vec::from((payload.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&count.to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes
}

fn reject(bytes: &[u8]) {
    let (mut dst, mut out) = (Vec::new(), Vec::new());
    assert!(serve(bytes, &mut dst, &mut out, false).is_err());
    assert!(dst.is_empty());
    assert_eq!(out, b"READY 1\n");
}

#[test]
fn round_trips_two_fragmented_frames() {
    let first = frame(format!("{ROW}{ERROR}").as_bytes(), 2);
    let second = frame(ROW.as_bytes(), 1);
    let stream = [first, second].concat();
    let (mut dst, mut out) = (Vec::new(), Vec::new());
    let input = BufReader::with_capacity(2, stream.as_slice());
    serve(input, &mut dst, &mut out, false).unwrap();
    assert_eq!(out, b"READY 1\nOK 2\nOK 1\n");
    assert_eq!(
        dst,
        format!("{EXPECTED}{EXPECTED_ERROR}{EXPECTED}").as_bytes()
    );
}

#[test]
fn each_ack_covers_a_complete_gzip_member() {
    let stream = [frame(ROW.as_bytes(), 1), frame(ERROR.as_bytes(), 1)].concat();
    let (mut dst, mut out) = (Vec::new(), Vec::new());
    serve(stream.as_slice(), &mut dst, &mut out, true).unwrap();
    assert_eq!(out, b"READY 1\nOK 1\nOK 1\n");
    let mut rest = dst.as_slice();
    for expected in [EXPECTED, EXPECTED_ERROR] {
        let mut decoder = GzDecoder::new(rest);
        let mut text = String::new();
        decoder.read_to_string(&mut text).unwrap();
        assert_eq!(text, expected);
        rest = decoder.into_inner();
    }
    assert!(rest.is_empty());
}

#[test]
fn rejects_invalid_sizes_before_reading_payload() {
    for (size, count) in [(0u32, 1u32), (4_194_305, 1), (200, 0), (200, 4097)] {
        let bytes = [size.to_le_bytes(), count.to_le_bytes()].concat();
        let failure = serve(bytes.as_slice(), Vec::new(), Vec::new(), false).unwrap_err();
        assert_eq!(failure.kind(), ErrorKind::InvalidData);
    }
    let payload = ROW.repeat(MAX_COUNT);
    let mut replies = Vec::new();
    serve(
        frame(payload.as_bytes(), MAX_COUNT as u32).as_slice(),
        Vec::new(),
        &mut replies,
        false,
    )
    .unwrap();
    assert_eq!(replies, b"READY 1\nOK 4096\n");
}

#[test]
fn malformed_batches_do_not_write_partial_output() {
    reject(&frame(b"\xff\n", 1));
    reject(&frame(ROW.trim_end().as_bytes(), 1));
    reject(&frame(ROW.as_bytes(), 2));
    reject(&frame(ROW.repeat(2).as_bytes(), 1));
    for invalid in [
        "oops\n".to_string(),
        ROW.replace("ok", "pending"),
        ROW.replace("2.05", "NaN"),
        ROW.replace("2.05", "1."),
        ROW.replace("2.05", "01"),
        ROW.replace("[]", "{}"),
        ROW.replace("null", "42"),
        ROW.replace("null", "null\textra"),
        ROW.replace('📷', "\r"),
        ROW.replace("\t0\t", "\t-1\t"),
    ] {
        reject(&frame(format!("{ROW}{invalid}").as_bytes(), 2));
    }
}

#[test]
fn eof_is_allowed_only_between_frames() {
    let stream = frame(ROW.as_bytes(), 1);
    for end in 1..stream.len() {
        reject(&stream[..end]);
    }
    let mut out = Vec::new();
    serve(&[][..], Vec::new(), &mut out, false).unwrap();
    assert_eq!(out, b"READY 1\n");
}

#[test]
fn no_ack_after_output_fails() {
    struct Broken;
    impl Write for Broken {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            Ok(data.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(Error::other("destination failed"))
        }
    }
    for gzip in [true, false] {
        let mut out = Vec::new();
        let frame = frame(ROW.as_bytes(), 1);
        assert!(serve(frame.as_slice(), Broken, &mut out, gzip).is_err());
        assert_eq!(out, b"READY 1\n");
    }
}
