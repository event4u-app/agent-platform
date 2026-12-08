//! Just enough JSON for the ear's lines: a strict parser and a writer.

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

impl Value {
    pub fn get(&self, k: &str) -> Option<&Value> {
        match self {
            Value::Obj(m) => m.iter().find(|(key, _)| key == k).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Value::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn as_arr(&self) -> Option<&Vec<Value>> {
        match self {
            Value::Arr(a) => Some(a),
            _ => None,
        }
    }
    pub fn as_obj(&self) -> Option<&Vec<(String, Value)>> {
        match self {
            Value::Obj(m) => Some(m),
            _ => None,
        }
    }
}

const MAX_DEPTH: usize = 32;

pub fn parse(s: &str) -> Result<Value, String> {
    let mut p = Parser { b: s.as_bytes(), i: 0 };
    p.ws();
    let v = p.value(0)?;
    p.ws();
    if p.i != p.b.len() {
        return Err(format!("trailing data at {}", p.i));
    }
    Ok(v)
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn lit(&mut self, word: &str, v: Value) -> Result<Value, String> {
        if self.b[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(v)
        } else {
            Err(format!("bad literal at {}", self.i))
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, String> {
        if depth > MAX_DEPTH {
            return Err("too deep".into());
        }
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => self.string().map(Value::Str),
            Some(b't') => self.lit("true", Value::Bool(true)),
            Some(b'f') => self.lit("false", Value::Bool(false)),
            Some(b'n') => self.lit("null", Value::Null),
            Some(c) if c == b'-' || c.is_ascii_digit() => self.number(),
            _ => Err(format!("unexpected input at {}", self.i)),
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, String> {
        self.i += 1;
        let mut m: Vec<(String, Value)> = Vec::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Value::Obj(m));
        }
        loop {
            self.ws();
            if self.peek() != Some(b'"') {
                return Err(format!("expected key at {}", self.i));
            }
            let k = self.string()?;
            self.ws();
            if self.peek() != Some(b':') {
                return Err(format!("expected : at {}", self.i));
            }
            self.i += 1;
            self.ws();
            let v = self.value(depth + 1)?;
            if m.iter().any(|(key, _)| *key == k) {
                return Err(format!("duplicate key {k}"));
            }
            m.push((k, v));
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b'}') => {
                    self.i += 1;
                    return Ok(Value::Obj(m));
                }
                _ => return Err(format!("expected , or }} at {}", self.i)),
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, String> {
        self.i += 1;
        let mut a = Vec::new();
        self.ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Value::Arr(a));
        }
        loop {
            self.ws();
            a.push(self.value(depth + 1)?);
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b']') => {
                    self.i += 1;
                    return Ok(Value::Arr(a));
                }
                _ => return Err(format!("expected , or ] at {}", self.i)),
            }
        }
    }

    fn hex4(&mut self) -> Result<u32, String> {
        let h = self.b.get(self.i..self.i + 4).ok_or("short \\u escape")?;
        let s = std::str::from_utf8(h).map_err(|_| "bad \\u escape")?;
        let n = u32::from_str_radix(s, 16).map_err(|_| "bad \\u escape")?;
        self.i += 4;
        Ok(n)
    }

    fn string(&mut self) -> Result<String, String> {
        self.i += 1;
        let mut out = String::new();
        loop {
            let start = self.i;
            while self.i < self.b.len() && self.b[self.i] != b'"' && self.b[self.i] != b'\\' {
                if self.b[self.i] < 0x20 {
                    return Err("control character in string".into());
                }
                self.i += 1;
            }
            out.push_str(std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "bad utf-8")?);
            match self.peek() {
                Some(b'"') => {
                    self.i += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.i += 1;
                    let c = self.peek().ok_or("short escape")?;
                    self.i += 1;
                    match c {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hi = self.hex4()?;
                            let code = if (0xD800..0xDC00).contains(&hi) {
                                if self.b.get(self.i..self.i + 2) != Some(b"\\u") {
                                    return Err("lone surrogate".into());
                                }
                                self.i += 2;
                                let lo = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&lo) {
                                    return Err("bad surrogate pair".into());
                                }
                                0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00)
                            } else {
                                hi
                            };
                            out.push(char::from_u32(code).ok_or("bad code point")?);
                        }
                        _ => return Err("bad escape".into()),
                    }
                }
                _ => return Err("unterminated string".into()),
            }
        }
    }

    fn number(&mut self) -> Result<Value, String> {
        let start = self.i;
        while self.i < self.b.len()
            && matches!(self.b[self.i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
        {
            self.i += 1;
        }
        let s = std::str::from_utf8(&self.b[start..self.i]).unwrap();
        s.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .map(Value::Num)
            .ok_or_else(|| format!("bad number {s}"))
    }
}

/// Longest line the ear emits, in bytes of UTF-8, newline not counted.
pub const LINE_MAX: usize = 8 * 1024;
/// Longest string field, in characters (the contract's limit).
pub const FIELD_CHARS: usize = 4096;

fn escaped(c: char) -> Option<String> {
    match c {
        '"' => Some("\\\"".into()),
        '\\' => Some("\\\\".into()),
        '\n' => Some("\\n".into()),
        '\r' => Some("\\r".into()),
        '\t' => Some("\\t".into()),
        c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => Some(format!("\\u{:04x}", c as u32)),
        _ => None,
    }
}

/// Bytes `s` takes inside a JSON string literal, quotes not counted.
pub fn escaped_len(s: &str) -> usize {
    s.chars().map(|c| escaped(c).map_or(c.len_utf8(), |e| e.len())).sum()
}

/// `s` cut at a character boundary so it has at most `FIELD_CHARS` characters
/// and takes at most `max_bytes` bytes once escaped.
pub fn fit(s: &str, max_bytes: usize) -> String {
    let mut used = 0;
    let mut end = 0;
    for (n, (i, c)) in s.char_indices().enumerate() {
        let w = escaped(c).map_or(c.len_utf8(), |e| e.len());
        if n >= FIELD_CHARS || used + w > max_bytes {
            return s[..i].to_string();
        }
        used += w;
        end = i + c.len_utf8();
    }
    s[..end].to_string()
}

/// Appends `s` as a JSON string literal.
pub fn push_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match escaped(c) {
            Some(e) => out.push_str(&e),
            None => out.push(c),
        }
    }
    out.push('"');
}

/// Builds one flat JSON object, field by field, in order.
pub struct Obj {
    s: String,
}

impl Default for Obj {
    fn default() -> Self {
        Self::new()
    }
}

impl Obj {
    pub fn new() -> Obj {
        Obj { s: String::from("{") }
    }
    fn key(&mut self, k: &str) {
        if self.s.len() > 1 {
            self.s.push(',');
        }
        push_str(&mut self.s, k);
        self.s.push(':');
    }
    pub fn str(mut self, k: &str, v: &str) -> Obj {
        self.key(k);
        push_str(&mut self.s, v);
        self
    }
    pub fn int(mut self, k: &str, v: u64) -> Obj {
        self.key(k);
        self.s.push_str(&v.to_string());
        self
    }
    /// A number with at most two decimals (the level meter needs no more).
    pub fn num2(mut self, k: &str, v: f64) -> Obj {
        self.key(k);
        let r = (v * 100.0).round() / 100.0;
        if r.fract() == 0.0 {
            self.s.push_str(&format!("{}", r as i64));
        } else {
            self.s.push_str(&format!("{r}"));
        }
        self
    }
    pub fn raw(mut self, k: &str, json: &str) -> Obj {
        self.key(k);
        self.s.push_str(json);
        self
    }
    pub fn end(mut self) -> String {
        self.s.push('}');
        self.s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_cuts_by_escaped_bytes_at_a_char_boundary() {
        assert_eq!(fit("abc", 2), "ab");
        assert_eq!(fit("€€€", 7), "€€");
        assert_eq!(fit("a\u{1}b", 6), "a");
        assert_eq!(fit("a\u{1}b", 7), "a\u{1}");
        assert_eq!(fit(&"x".repeat(5000), usize::MAX).chars().count(), FIELD_CHARS);
        let mut out = String::new();
        let f = fit(&"€\"\u{1}".repeat(3000), 1000);
        push_str(&mut out, &f);
        assert!(out.len() <= 1002 && out.len() > 990, "{}", out.len());
        assert_eq!(escaped_len(&f) + 2, out.len());
    }

    #[test]
    fn parses_commands() {
        let v = parse(r#" {"cmd":"say","id":"a","text":"hi \"x\" \u00e4\ud83d\ude00","n":[1,-2.5e1,true,null]} "#)
            .unwrap();
        assert_eq!(v.get("cmd").unwrap().as_str(), Some("say"));
        assert_eq!(v.get("text").unwrap().as_str(), Some("hi \"x\" ä😀"));
        let n = v.get("n").unwrap().as_arr().unwrap();
        assert_eq!(n[1].as_f64(), Some(-25.0));
        assert_eq!(n[2].as_bool(), Some(true));
        assert_eq!(n[3], Value::Null);
    }

    #[test]
    fn refuses_bad_input() {
        for bad in [
            "", "{", "{\"a\":}", "{\"a\":1,}", "[1,]", "{\"a\":1}x", "\"\u{1}\"", "{\"a\":1,\"a\":2}",
            "tru", "\"\\ud800\"", "1e999",
        ] {
            assert!(parse(bad).is_err(), "{bad:?}");
        }
        let deep = "[".repeat(100) + &"]".repeat(100);
        assert!(parse(&deep).is_err());
    }

    #[test]
    fn writes_round_trip() {
        let line = Obj::new()
            .int("v", 1)
            .str("t", "voice.partial")
            .str("text", "a\"b\\c\nd\u{1}")
            .num2("level", 0.3333)
            .end();
        assert_eq!(line, r#"{"v":1,"t":"voice.partial","text":"a\"b\\c\nd\u0001","level":0.33}"#);
        let v = parse(&line).unwrap();
        assert_eq!(v.get("text").unwrap().as_str(), Some("a\"b\\c\nd\u{1}"));
        assert_eq!(Obj::new().num2("level", 1.0).end(), r#"{"level":1}"#);
    }
}
