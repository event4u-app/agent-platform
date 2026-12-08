//! Lines in: one JSON command per stdin line, checked strictly.

use crate::json::{self, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum Cmd {
    Arm,
    Listen { lang: String },
    Stop,
    Cancel,
    Mute(bool),
    Say { id: String, text: String },
    Hush,
    Vocab(Vec<String>),
    Quit,
}

const MAX_TEXT: usize = 4096;
const MAX_NAMES: usize = 256;
const MAX_NAME: usize = 128;

fn only(m: &[(String, Value)], keys: &[&str]) -> Result<(), String> {
    match m.iter().find(|(k, _)| !keys.contains(&k.as_str())) {
        Some((k, _)) => Err(format!("unknown field {k}")),
        None => Ok(()),
    }
}

fn short_str<'a>(v: &'a Value, what: &str) -> Result<&'a str, String> {
    let s = v.as_str().ok_or_else(|| format!("{what} must be a string"))?;
    if s.chars().count() > MAX_TEXT {
        return Err(format!("{what} longer than {MAX_TEXT}"));
    }
    Ok(s)
}

pub fn parse(line: &str) -> Result<Cmd, String> {
    let v = json::parse(line)?;
    let m = v.as_obj().ok_or("a command is a JSON object")?;
    let cmd = v.get("cmd").and_then(Value::as_str).ok_or("missing cmd")?;
    match cmd {
        "arm" | "stop" | "cancel" | "hush" | "quit" => {
            only(m, &["cmd"])?;
            Ok(match cmd {
                "arm" => Cmd::Arm,
                "stop" => Cmd::Stop,
                "cancel" => Cmd::Cancel,
                "hush" => Cmd::Hush,
                _ => Cmd::Quit,
            })
        }
        "listen" => {
            only(m, &["cmd", "lang"])?;
            let lang = match v.get("lang").and_then(Value::as_str) {
                Some("de") => "de",
                Some("en") => "en",
                _ => return Err("listen needs lang: de|en".into()),
            };
            Ok(Cmd::Listen { lang: lang.to_string() })
        }
        "mute" => {
            only(m, &["cmd", "on"])?;
            let on = v.get("on").and_then(Value::as_bool).ok_or("mute needs on: true|false")?;
            Ok(Cmd::Mute(on))
        }
        "say" => {
            only(m, &["cmd", "id", "text"])?;
            let id = short_str(v.get("id").ok_or("say needs id")?, "id")?;
            if id.is_empty() {
                return Err("say needs a non-empty id".into());
            }
            let text = short_str(v.get("text").ok_or("say needs text")?, "text")?;
            Ok(Cmd::Say { id: id.to_string(), text: text.to_string() })
        }
        "vocab" => {
            only(m, &["cmd", "names"])?;
            let arr = v.get("names").and_then(Value::as_arr).ok_or("vocab needs names: [...]")?;
            if arr.len() > MAX_NAMES {
                return Err(format!("more than {MAX_NAMES} names"));
            }
            let names = arr
                .iter()
                .map(|n| {
                    let n = short_str(n, "name")?;
                    if n.chars().count() > MAX_NAME {
                        return Err(format!("a name longer than {MAX_NAME} characters"));
                    }
                    Ok(n.to_string())
                })
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Cmd::Vocab(names))
        }
        other => Err(format!("unknown cmd {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_contract_command_parses() {
        assert_eq!(parse(r#"{"cmd":"arm"}"#), Ok(Cmd::Arm));
        assert_eq!(parse(r#"{"cmd":"listen","lang":"de"}"#), Ok(Cmd::Listen { lang: "de".into() }));
        assert_eq!(parse(r#"{"cmd":"stop"}"#), Ok(Cmd::Stop));
        assert_eq!(parse(r#"{"cmd":"cancel"}"#), Ok(Cmd::Cancel));
        assert_eq!(parse(r#"{"cmd":"mute","on":true}"#), Ok(Cmd::Mute(true)));
        assert_eq!(parse(r#"{"cmd":"mute","on":false}"#), Ok(Cmd::Mute(false)));
        assert_eq!(
            parse(r#"{"cmd":"say","id":"1","text":"Hallo."}"#),
            Ok(Cmd::Say { id: "1".into(), text: "Hallo.".into() })
        );
        assert_eq!(parse(r#"{"cmd":"hush"}"#), Ok(Cmd::Hush));
        assert_eq!(parse(r#"{"cmd":"vocab","names":["a","b"]}"#), Ok(Cmd::Vocab(vec!["a".into(), "b".into()])));
        assert_eq!(parse(r#"{"cmd":"quit"}"#), Ok(Cmd::Quit));
    }

    #[test]
    fn a_vocab_name_over_128_characters_is_refused() {
        let ok = format!(r#"{{"cmd":"vocab","names":["{}"]}}"#, "n".repeat(128));
        assert!(parse(&ok).is_ok());
        let bad = format!(r#"{{"cmd":"vocab","names":["{}"]}}"#, "n".repeat(129));
        assert!(parse(&bad).is_err());
    }

    #[test]
    fn everything_else_is_refused() {
        let long = "x".repeat(4097);
        for bad in [
            "".to_string(),
            "quit".to_string(),
            "{}".to_string(),
            r#"{"cmd":1}"#.to_string(),
            r#"{"cmd":"wake"}"#.to_string(),
            r#"{"cmd":"listen","lang":"fr"}"#.to_string(),
            r#"{"cmd":"listen"}"#.to_string(),
            r#"{"cmd":"say","id":"","text":"x"}"#.to_string(),
            format!(r#"{{"cmd":"vocab","names":[{}]}}"#, vec!["\"a\""; 257].join(",")),
            r#"{"cmd":"mute","on":"yes"}"#.to_string(),
            r#"{"cmd":"say","text":"x"}"#.to_string(),
            r#"{"cmd":"hush","now":true}"#.to_string(),
            r#"{"cmd":"vocab","names":"a"}"#.to_string(),
            format!(r#"{{"cmd":"say","id":"1","text":"{long}"}}"#),
        ] {
            assert!(parse(&bad).is_err(), "{bad}");
        }
    }
}
