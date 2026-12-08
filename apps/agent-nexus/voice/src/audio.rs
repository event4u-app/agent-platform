//! The audio side of the engine port: where frames come from, and how loud they are.
//! Frames live in memory only; nothing here keeps or writes them.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub enum SourceError {
    /// Nothing to listen to (no microphone engine, a missing file).
    NoDevice(String),
    /// The source exists but cannot be read as 16-bit PCM mono.
    Io(String),
}

/// A frame of mono 16-bit samples and the source clock at its end.
pub struct Frame {
    pub samples: Vec<i16>,
    pub end_ms: u64,
}

/// Where audio comes from. Closed means the device is released (mute).
pub trait Source {
    fn open(&mut self) -> Result<(), SourceError>;
    fn close(&mut self);
    fn is_open(&self) -> bool;
    /// The next frame, or `None` when nothing more is available right now.
    fn next_frame(&mut self) -> Result<Option<Frame>, SourceError>;
    fn clock_ms(&self) -> u64;
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WavFormat {
    pub rate: u32,
    pub data_offset: u64,
    pub data_len: u64,
}

fn u16le(b: &[u8]) -> u16 {
    u16::from_le_bytes([b[0], b[1]])
}

fn u32le(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

/// Reads a RIFF/WAVE header; only PCM, 16-bit, one channel is accepted.
pub fn read_wav_header<R: Read + Seek>(r: &mut R) -> Result<WavFormat, SourceError> {
    let bad = |m: &str| SourceError::Io(format!("not a 16-bit PCM mono WAV: {m}"));
    let mut head = [0u8; 12];
    r.read_exact(&mut head).map_err(|_| bad("short file"))?;
    if &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return Err(bad("no RIFF/WAVE header"));
    }
    let mut pos: u64 = 12;
    let mut rate = None;
    loop {
        let mut ch = [0u8; 8];
        r.read_exact(&mut ch).map_err(|_| bad("no data chunk"))?;
        pos += 8;
        let len = u32le(&ch[4..8]) as u64;
        match &ch[0..4] {
            b"fmt " => {
                if len < 16 || len > 1024 {
                    return Err(bad("fmt chunk size"));
                }
                let mut f = vec![0u8; len as usize];
                r.read_exact(&mut f).map_err(|_| bad("short fmt chunk"))?;
                if u16le(&f[0..2]) != 1 {
                    return Err(bad("not PCM"));
                }
                if u16le(&f[2..4]) != 1 {
                    return Err(bad("not mono"));
                }
                let sr = u32le(&f[4..8]);
                if !(4000..=192_000).contains(&sr) {
                    return Err(bad("sample rate"));
                }
                if u16le(&f[14..16]) != 16 {
                    return Err(bad("not 16-bit"));
                }
                rate = Some(sr);
                pos += len;
                if len % 2 == 1 {
                    r.seek(SeekFrom::Current(1)).map_err(|e| SourceError::Io(e.to_string()))?;
                    pos += 1;
                }
            }
            b"data" => {
                let rate = rate.ok_or_else(|| bad("data before fmt"))?;
                return Ok(WavFormat { rate, data_offset: pos, data_len: len });
            }
            _ => {
                let skip = len + (len % 2);
                r.seek(SeekFrom::Current(skip as i64)).map_err(|e| SourceError::Io(e.to_string()))?;
                pos += skip;
            }
        }
    }
}

const FRAME_MS: u64 = 20;
/// Silence owed after end of file is capped: a gap longer than this is time
/// nobody was listening, which a microphone would not deliver either.
const MAX_OWED: Duration = Duration::from_millis(500);

/// A WAV file read as if it were a microphone: frames of 20 ms, no waiting on
/// the audio clock, so tests run faster than real time with the same events.
/// After its end it hears silence in real time, as a microphone in a quiet room
/// would, so silence and the hard stops still end an utterance.
pub struct FileSource {
    path: PathBuf,
    reader: Option<BufReader<File>>,
    format: Option<WavFormat>,
    /// Bytes of sample data consumed; kept across close so a reopen resumes.
    consumed: u64,
    /// Samples of silence delivered after the end of the file.
    padded: u64,
    /// Real time owed as silence, and when it was last counted.
    owed: Duration,
    last_poll: Option<Instant>,
}

impl FileSource {
    pub fn new(path: PathBuf) -> FileSource {
        FileSource { path, reader: None, format: None, consumed: 0, padded: 0, owed: Duration::ZERO, last_poll: None }
    }

    fn silence(&mut self, n: usize) -> Option<Frame> {
        let now = Instant::now();
        if let Some(prev) = self.last_poll {
            self.owed = (self.owed + now.duration_since(prev)).min(MAX_OWED);
        }
        self.last_poll = Some(now);
        let frame = Duration::from_millis(FRAME_MS);
        if self.owed < frame {
            return None;
        }
        self.owed -= frame;
        self.padded += n as u64;
        Some(Frame { samples: vec![0; n], end_ms: self.clock_ms() })
    }

    fn frame_samples(&self) -> usize {
        self.format.map(|f| (f.rate / 50) as usize).unwrap_or(320).max(1)
    }
}

impl Source for FileSource {
    fn open(&mut self) -> Result<(), SourceError> {
        if self.reader.is_some() {
            return Ok(());
        }
        let f = File::open(&self.path).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => SourceError::NoDevice(format!("no audio file: {e}")),
            _ => SourceError::Io(e.to_string()),
        })?;
        let mut r = BufReader::new(f);
        let fmt = read_wav_header(&mut r)?;
        r.seek(SeekFrom::Start(fmt.data_offset + self.consumed))
            .map_err(|e| SourceError::Io(e.to_string()))?;
        self.format = Some(fmt);
        self.reader = Some(r);
        Ok(())
    }

    fn close(&mut self) {
        self.reader = None;
        self.owed = Duration::ZERO;
        self.last_poll = None;
    }

    fn is_open(&self) -> bool {
        self.reader.is_some()
    }

    fn next_frame(&mut self) -> Result<Option<Frame>, SourceError> {
        let n = self.frame_samples();
        let fmt = match self.format {
            Some(f) => f,
            None => return Ok(None),
        };
        let r = match self.reader.as_mut() {
            Some(r) => r,
            None => return Ok(None),
        };
        let left = fmt.data_len.saturating_sub(self.consumed);
        let want = ((n * 2) as u64).min(left & !1) as usize;
        if want == 0 {
            return Ok(self.silence(n));
        }
        let mut buf = vec![0u8; want];
        let mut got = 0;
        while got < want {
            match r.read(&mut buf[got..]) {
                Ok(0) => break,
                Ok(k) => got += k,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(SourceError::Io(e.to_string())),
            }
        }
        got &= !1;
        if got == 0 {
            return Ok(self.silence(n));
        }
        self.consumed += got as u64;
        let samples = buf[..got].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
        Ok(Some(Frame { samples, end_ms: self.clock_ms() }))
    }

    fn clock_ms(&self) -> u64 {
        match self.format {
            Some(f) => (self.consumed / 2 + self.padded) * 1000 / f.rate as u64,
            None => 0,
        }
    }
}

/// The source of a build without a microphone engine: every open fails.
pub struct NoSource;

pub const NO_ENGINE: &str =
    "no microphone engine in this build; the engine is chosen by benchmark 0.5 (use --from-file)";

impl Source for NoSource {
    fn open(&mut self) -> Result<(), SourceError> {
        Err(SourceError::NoDevice(NO_ENGINE.into()))
    }
    fn close(&mut self) {}
    fn is_open(&self) -> bool {
        false
    }
    fn next_frame(&mut self) -> Result<Option<Frame>, SourceError> {
        Ok(None)
    }
    fn clock_ms(&self) -> u64 {
        0
    }
}

/// Root mean square of a frame, 0..1 of full scale.
pub fn rms(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
    ((sum / samples.len() as f64).sqrt() / 32768.0).min(1.0)
}

/// Energy threshold for speech: about -36 dBFS.
pub const SPEECH_RMS: f64 = 0.015;

pub fn is_speech(samples: &[i16]) -> bool {
    rms(samples) >= SPEECH_RMS
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    pub fn wav(rate: u32, channels: u16, bits: u16, format: u16, samples: &[i16], extra_chunk: bool) -> Vec<u8> {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(b"WAVE");
        if extra_chunk {
            b.extend_from_slice(b"LIST");
            b.extend_from_slice(&3u32.to_le_bytes());
            b.extend_from_slice(b"abc\0");
        }
        b.extend_from_slice(b"fmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&format.to_le_bytes());
        b.extend_from_slice(&channels.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&(rate * 2).to_le_bytes());
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&bits.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&(data.len() as u32).to_le_bytes());
        b.extend_from_slice(&data);
        b
    }

    #[test]
    fn accepts_pcm16_mono_and_skips_other_chunks() {
        let w = wav(16000, 1, 16, 1, &[1, 2, 3], true);
        let f = read_wav_header(&mut Cursor::new(&w)).unwrap();
        assert_eq!(f.rate, 16000);
        assert_eq!(f.data_len, 6);
        assert_eq!(&w[f.data_offset as usize..f.data_offset as usize + 2], &1i16.to_le_bytes());
    }

    #[test]
    fn refuses_everything_else() {
        for w in [
            wav(16000, 2, 16, 1, &[0; 4], false),
            wav(16000, 1, 8, 1, &[0; 4], false),
            wav(16000, 1, 16, 3, &[0; 4], false),
            wav(1000, 1, 16, 1, &[0; 4], false),
            b"RIFX....WAVE".to_vec(),
            b"RIFF".to_vec(),
            Vec::new(),
        ] {
            assert!(matches!(read_wav_header(&mut Cursor::new(&w)), Err(SourceError::Io(_))));
        }
    }

    #[test]
    fn loudness() {
        assert_eq!(rms(&[]), 0.0);
        assert_eq!(rms(&[0; 320]), 0.0);
        assert!(!is_speech(&[100; 320]));
        assert!(is_speech(&[8000; 320]));
        assert!(rms(&[i16::MIN; 10]) <= 1.0);
    }

    #[test]
    fn after_its_end_a_file_hears_silence_in_real_time() {
        let dir = crate::store::scratch("eof");
        let store = crate::store::Store::new(&dir);
        store.ensure_dir().unwrap();
        store.create_new("x.wav", &wav(16000, 1, 16, 1, &[100; 320], false)).unwrap();
        let mut f = FileSource::new(dir.join("x.wav"));
        f.open().unwrap();
        assert_eq!(f.next_frame().unwrap().unwrap().end_ms, 20);
        assert!(f.next_frame().unwrap().is_none(), "no silence before real time passed");
        std::thread::sleep(Duration::from_millis(70));
        let mut quiet = Vec::new();
        while let Some(fr) = f.next_frame().unwrap() {
            assert!(fr.samples.iter().all(|&s| s == 0));
            quiet.push(fr.end_ms);
        }
        assert!((3..=4).contains(&quiet.len()), "{quiet:?}");
        assert_eq!(quiet[0], 40);
        std::thread::sleep(Duration::from_millis(1500));
        let mut n = 0;
        while f.next_frame().unwrap().is_some() {
            n += 1;
        }
        assert!(n <= 25, "a long gap is capped: {n}");
        crate::store::wipe(&dir);
    }

    #[test]
    fn no_source_names_the_benchmark() {
        match NoSource.open() {
            Err(SourceError::NoDevice(m)) => assert!(m.contains("0.5")),
            _ => panic!(),
        }
    }
}
