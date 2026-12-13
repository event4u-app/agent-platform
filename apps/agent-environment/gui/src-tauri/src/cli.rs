//! The agent-environment calls a window may make. A call runs only when the
//! calling window and its argument list match a shape in cli-allowlist.json;
//! it runs the program with that argument array (no shell), stdin closed, and
//! is killed when it outlives the timeout.

use std::collections::HashMap;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::{Deserialize, Serialize};

const ALLOWLIST: &str = include_str!("../cli-allowlist.json");

#[derive(Deserialize)]
struct RawFile {
    program: String,
    timeout_secs: u64,
    classes: HashMap<String, String>,
    commands: Vec<RawShape>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawShape {
    id: String,
    windows: Vec<String>,
    args: Vec<RawToken>,
    /// A call that takes minutes (installing on a machine) names its own limit; else the file's.
    #[serde(default)]
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawToken {
    Word(String),
    Value { v: String },
}

enum Token {
    Word(String),
    Value(Regex),
}

pub struct Shape {
    pub id: String,
    windows: Vec<String>,
    tokens: Vec<Token>,
    pub timeout: Option<Duration>,
}

pub struct Allowlist {
    pub program: String,
    pub timeout: Duration,
    pub shapes: Vec<Shape>,
}

impl Allowlist {
    pub fn parse(json: &str) -> Result<Self, String> {
        let raw: RawFile = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let class = |name: &str| -> Result<Regex, String> {
            let src = raw.classes.get(name).ok_or_else(|| format!("unknown class {name}"))?;
            Regex::new(&format!("^(?:{src})$")).map_err(|e| format!("class {name}: {e}"))
        };
        let mut shapes = Vec::new();
        for s in raw.commands {
            if shapes.iter().any(|o: &Shape| o.id == s.id) {
                return Err(format!("{} is listed twice", s.id));
            }
            let tokens = s
                .args
                .into_iter()
                .map(|t| match t {
                    RawToken::Word(w) => Ok(Token::Word(w)),
                    RawToken::Value { v } => class(&v).map(Token::Value),
                })
                .collect::<Result<Vec<_>, String>>()?;
            shapes.push(Shape { id: s.id, windows: s.windows, tokens, timeout: s.timeout_secs.map(Duration::from_secs) });
        }
        Ok(Self { program: raw.program, timeout: Duration::from_secs(raw.timeout_secs), shapes })
    }

    /// The shape `window` may run `args` under, if any.
    pub fn find(&self, window: &str, args: &[String]) -> Option<&Shape> {
        self.shapes.iter().find(|s| {
            s.windows.iter().any(|w| w == window)
                && s.tokens.len() == args.len()
                && s.tokens.iter().zip(args).all(|(t, a)| match t {
                    Token::Word(w) => w == a,
                    Token::Value(re) => re.is_match(a),
                })
        })
    }
}

fn allowlist() -> &'static Allowlist {
    static LIST: OnceLock<Allowlist> = OnceLock::new();
    LIST.get_or_init(|| Allowlist::parse(ALLOWLIST).expect("cli-allowlist.json is checked by the tests"))
}

#[derive(Serialize, Debug)]
pub struct CliOut {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// On Windows an npm-installed command is a `.cmd` shim; Rust quotes its
/// arguments for cmd.exe and refuses one it cannot pass safely.
fn program_name(program: &str) -> String {
    if cfg!(windows) {
        format!("{program}.cmd")
    } else {
        program.to_string()
    }
}

fn drain<R: Read + Send + 'static>(r: Option<R>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut r) = r {
            let _ = r.read_to_string(&mut s);
        }
        s
    })
}

/// Runs `program args` with no shell, stdin closed, killed after `timeout`.
pub fn run(program: &str, args: &[String], timeout: Duration) -> Result<CliOut, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start {program}: {e}"))?;
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} {} did not answer within {} s", args.first().map(String::as_str).unwrap_or(""), timeout.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(25)),
        }
    };
    Ok(CliOut {
        code: status.code().unwrap_or(-1),
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}

/// The one way a window reaches the product.
#[tauri::command]
pub async fn environment_cli(window: tauri::Window, args: Vec<String>) -> Result<CliOut, String> {
    let list = allowlist();
    let Some(shape) = list.find(window.label(), &args) else {
        return Err(format!("refused: {} {}", list.program, args.first().map(String::as_str).unwrap_or("")));
    };
    let program = program_name(&list.program);
    let timeout = shape.timeout.unwrap_or(list.timeout);
    tauri::async_runtime::spawn_blocking(move || run(&program, &args, timeout)).await.map_err(|e| e.to_string())?
}

/// Opens an environment's address in the browser: loopback http with a port
/// and a path, nothing else, handed to the system opener as one argument.
#[tauri::command]
pub fn open_address(url: String) -> Result<(), String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^http://127\.0\.0\.1:[0-9]{2,5}/[A-Za-z0-9._~/-]*$").expect("valid"));
    if !re.is_match(&url) {
        return Err("refused: not an environment address".into());
    }
    let (program, mut args): (&str, Vec<&str>) = if cfg!(target_os = "macos") {
        ("open", vec![])
    } else if cfg!(windows) {
        ("explorer.exe", vec![])
    } else {
        ("xdg-open", vec![])
    };
    args.push(&url);
    Command::new(program).args(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        window: String,
        args: Vec<String>,
        allowed: bool,
    }

    #[derive(Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }

    #[test]
    fn the_allowlist_parses() {
        let list = Allowlist::parse(ALLOWLIST).unwrap();
        assert_eq!(list.program, "agent-environment");
        assert!(list.timeout.as_secs() > 0);
    }

    #[test]
    fn a_long_call_carries_its_own_timeout_and_the_rest_the_file_s() {
        let list = Allowlist::parse(ALLOWLIST).unwrap();
        let install = list.shapes.iter().find(|s| s.id == "machine-install").expect("machine-install is listed");
        assert!(install.timeout.expect("machine-install names its own limit") > list.timeout);
        let status = list.shapes.iter().find(|s| s.id == "status").expect("status is listed");
        assert!(status.timeout.is_none());
    }

    #[test]
    fn answers_every_conformance_case() {
        let list = Allowlist::parse(ALLOWLIST).unwrap();
        let cases: Cases = serde_json::from_str(include_str!("../cli-allowlist.cases.json")).unwrap();
        let wrong: Vec<_> = cases
            .cases
            .iter()
            .filter(|c| list.find(&c.window, &c.args).is_some() != c.allowed)
            .map(|c| format!("{} {:?}", c.window, c.args))
            .collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    #[cfg(unix)]
    fn runs_with_an_argument_array_and_kills_on_timeout() {
        let args = vec!["-c".to_string(), "printf '%s' \"$0\"".to_string(), "a b; echo no".to_string()];
        let out = run("sh", &args, Duration::from_secs(5)).unwrap();
        assert_eq!(out.code, 0);
        assert_eq!(out.stdout, "a b; echo no");
        let slow = run("sleep", &["5".to_string()], Duration::from_millis(200));
        assert!(slow.unwrap_err().contains("did not answer"));
    }

    #[test]
    fn opens_only_loopback_addresses() {
        assert!(open_address("https://example.com/".into()).is_err());
        assert!(open_address("http://127.0.0.1:47100/\"; rm".into()).is_err());
        assert!(open_address("file:///etc/passwd".into()).is_err());
    }
}
