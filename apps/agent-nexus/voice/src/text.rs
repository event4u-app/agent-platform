//! Cleaning of final text: known ghost phrases and project-name correction.

const GHOSTS_DE: &str = include_str!("../data/ghosts.de.txt");
const GHOSTS_EN: &str = include_str!("../data/ghosts.en.txt");

/// Lower-case words, everything that is not a letter or digit splits words.
fn words(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for c in s.chars() {
        if c.is_alphanumeric() {
            cur.extend(c.to_lowercase());
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn ghost_list(lang: &str) -> Vec<Vec<String>> {
    let src = if lang == "de" { GHOSTS_DE } else { GHOSTS_EN };
    src.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(words)
        .filter(|w| !w.is_empty())
        .collect()
}

/// True when the words, numbers aside, are one or more ghost phrases back to back.
fn only_ghosts(text: &str, ghosts: &[Vec<String>]) -> bool {
    let w: Vec<String> = words(text)
        .into_iter()
        .filter(|t| !t.chars().all(|c| c.is_ascii_digit()))
        .collect();
    if w.is_empty() {
        return false;
    }
    // reach[i]: the first i words are covered by ghost phrases.
    let mut reach = vec![false; w.len() + 1];
    reach[0] = true;
    for i in 0..w.len() {
        if !reach[i] {
            continue;
        }
        for g in ghosts {
            if i + g.len() <= w.len() && w[i..i + g.len()] == g[..] {
                reach[i + g.len()] = true;
            }
        }
    }
    reach[w.len()]
}

/// Byte ranges of sentences, each ending after its `.`, `!`, `?` or `…` run.
fn sentences(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        if matches!(c, '.' | '!' | '?' | '…') {
            let mut end = i + c.len_utf8();
            while let Some(&(j, d)) = chars.peek() {
                if matches!(d, '.' | '!' | '?' | '…') {
                    end = j + d.len_utf8();
                    chars.next();
                } else {
                    break;
                }
            }
            // "amara.org": a dot inside a word does not end a sentence.
            let next_is_word = chars.peek().map(|&(_, d)| d.is_alphanumeric()).unwrap_or(false);
            if !next_is_word {
                out.push((start, end));
                start = end;
            }
        }
    }
    if start < text.len() {
        out.push((start, text.len()));
    }
    out
}

/// Drops ghost phrases: the whole utterance, or whole trailing sentences.
/// A ghost phrase in the middle of real speech is left alone.
pub fn drop_ghosts(text: &str, lang: &str) -> String {
    let ghosts = ghost_list(lang);
    if only_ghosts(text, &ghosts) {
        return String::new();
    }
    let parts = sentences(text);
    let mut keep = parts.len();
    while keep > 0 {
        let (a, b) = parts[keep - 1];
        let s = &text[a..b];
        if words(s).is_empty() || only_ghosts(s, &ghosts) {
            keep -= 1;
        } else {
            break;
        }
    }
    if keep == parts.len() {
        return text.to_string();
    }
    if keep == 0 {
        return String::new();
    }
    text[..parts[keep - 1].1].trim_end().to_string()
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let sub = prev[j] + usize::from(ca != cb);
            cur[j + 1] = sub.min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// Letters and digits only, lower case: the form names are compared in.
fn squash(s: &str) -> Vec<char> {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The tolerated distance for a name of `len` squashed characters.
fn tolerance(len: usize) -> usize {
    if len < 5 {
        0
    } else {
        len / 5
    }
}

struct Token {
    core: (usize, usize),
}

fn tokens(text: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut pos = 0;
    for raw in text.split_whitespace() {
        let start = pos + text[pos..].find(raw).unwrap();
        pos = start + raw.len();
        let lead = raw.len() - raw.trim_start_matches(|c: char| !c.is_alphanumeric()).len();
        let core = raw.trim_matches(|c: char| !c.is_alphanumeric());
        if core.is_empty() {
            continue;
        }
        out.push(Token { core: (start + lead, start + lead + core.len()) });
    }
    out
}

/// Replaces a near-miss of one of `names` with that name. Only these names are
/// ever written; text without a near-miss is returned byte for byte.
pub fn correct_names(text: &str, names: &[String]) -> String {
    let targets: Vec<(&String, Vec<char>, usize)> = names
        .iter()
        .map(|n| (n, squash(n), n.split_whitespace().count().max(1)))
        .filter(|(_, sq, _)| sq.len() >= 3)
        .collect();
    if targets.is_empty() {
        return text.to_string();
    }
    let toks = tokens(text);
    let mut out = String::new();
    let mut copied = 0;
    let mut i = 0;
    let mut changed = false;
    while i < toks.len() {
        // (distance, window, name) of the best candidate starting at token i.
        let mut best: Option<(usize, usize, &String)> = None;
        let mut already_right = None;
        'names: for (name, sq, n_words) in &targets {
            let lo = n_words.saturating_sub(1).max(1);
            for win in lo..=n_words + 1 {
                if i + win > toks.len() {
                    break;
                }
                let span = &text[toks[i].core.0..toks[i + win - 1].core.1];
                if span == name.as_str() {
                    already_right = Some(win);
                    break 'names;
                }
                let d = levenshtein(&squash(span), sq);
                if d > tolerance(sq.len()) {
                    continue;
                }
                // A wider window must be strictly closer, or it would swallow a real word.
                let better = match best {
                    None => true,
                    Some((bd, bw, _)) => d < bd || (d == bd && win < bw),
                };
                if better {
                    best = Some((d, win, name));
                }
                if d == 0 {
                    break;
                }
            }
        }
        if let Some(win) = already_right {
            i += win;
            continue;
        }
        match best {
            Some((_, win, name)) => {
                out.push_str(&text[copied..toks[i].core.0]);
                out.push_str(name);
                copied = toks[i + win - 1].core.1;
                changed = true;
                i += win;
            }
            None => i += 1,
        }
    }
    if !changed {
        return text.to_string();
    }
    out.push_str(&text[copied..]);
    out
}

/// What every final goes through before it is emitted.
pub fn clean_final(text: &str, lang: &str, names: &[String]) -> String {
    let t = drop_ghosts(text, lang);
    if t.is_empty() {
        return t;
    }
    correct_names(&t, names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn data_files_carry_the_honest_label() {
        for f in [GHOSTS_DE, GHOSTS_EN] {
            assert!(f
                .lines()
                .next()
                .unwrap()
                .contains("own list (common subtitle/outro hallucinations), not measured"));
        }
    }

    #[test]
    fn a_ghost_only_utterance_becomes_empty() {
        assert_eq!(drop_ghosts("Thanks for watching!", "en"), "");
        assert_eq!(drop_ghosts("thank you for watching. Please subscribe.", "en"), "");
        assert_eq!(drop_ghosts("thanks for watching thanks for watching", "en"), "");
        assert_eq!(drop_ghosts("Untertitel im Auftrag des ZDF, 2017", "de"), "");
        assert_eq!(drop_ghosts("Untertitel der Amara.org-Community", "de"), "");
        assert_eq!(drop_ghosts("Vielen Dank fürs Zuschauen!", "de"), "");
    }

    #[test]
    fn a_trailing_ghost_sentence_is_dropped() {
        assert_eq!(
            drop_ghosts("Open the project. Thanks for watching!", "en"),
            "Open the project."
        );
        assert_eq!(
            drop_ghosts("Öffne das Projekt. Untertitel im Auftrag des ZDF, 2020.", "de"),
            "Öffne das Projekt."
        );
    }

    #[test]
    fn a_ghost_phrase_inside_real_speech_stays() {
        let s = "Write thanks for watching at the end of the video";
        assert_eq!(drop_ghosts(s, "en"), s);
        let s = "Thanks for watching. Now open the project";
        assert_eq!(drop_ghosts(s, "en"), s);
        let s = "Please subscribe me to the newsletter";
        assert_eq!(drop_ghosts(s, "en"), s);
    }

    #[test]
    fn the_language_picks_the_list() {
        assert_eq!(drop_ghosts("Thanks for watching", "de"), "Thanks for watching");
        assert_eq!(drop_ghosts("Danke fürs Zuschauen", "en"), "Danke fürs Zuschauen");
    }

    #[test]
    fn plain_text_is_unchanged() {
        for s in ["", "hello", "  spaced   out  ", "Ende...", "a. b. c"] {
            assert_eq!(drop_ghosts(s, "en"), s);
        }
    }

    #[test]
    fn near_misses_become_the_name() {
        let n = names(&["Wurzelwerk", "agent-nexus", "Gala Work"]);
        assert_eq!(correct_names("open wurzelwerg now", &n), "open Wurzelwerk now");
        assert_eq!(correct_names("open wurzelwerk.", &n), "open Wurzelwerk.");
        assert_eq!(correct_names("start agent nexus please", &n), "start agent-nexus please");
        assert_eq!(correct_names("start agentnexus", &n), "start agent-nexus");
        assert_eq!(correct_names("in gala werk bitte", &n), "in Gala Work bitte");
        assert_eq!(correct_names("(wurzlwerk)", &n), "(Wurzelwerk)");
    }

    #[test]
    fn sentences_without_a_near_miss_are_byte_unchanged() {
        let n = names(&["Wurzelwerk", "agent-nexus", "Gala Work"]);
        for s in [
            "Bitte öffne die Datei   und speichere sie.",
            "open the network settings",
            "the agent is next",
            "  leading and trailing  ",
            "Wurzelwerk is already right",
            "a work gala",
            "",
        ] {
            assert_eq!(correct_names(s, &n), s, "{s:?}");
        }
    }

    #[test]
    fn a_wider_window_never_swallows_a_real_word() {
        let n = names(&["Wurzelwerk"]);
        assert_eq!(correct_names("wurzelwerk is fine", &n), "Wurzelwerk is fine");
        assert_eq!(correct_names("Wurzelwerk is fine", &n), "Wurzelwerk is fine");
        assert_eq!(correct_names("wurzelwerg ist da", &n), "Wurzelwerk ist da");
    }

    #[test]
    fn short_names_need_an_exact_hit() {
        let n = names(&["abc", "nx"]);
        assert_eq!(correct_names("abd and nz", &n), "abd and nz");
        assert_eq!(correct_names("ABC", &n), "abc");
    }

    #[test]
    fn only_listed_names_are_written() {
        assert_eq!(correct_names("open wurzelwerg now", &[]), "open wurzelwerg now");
    }

    #[test]
    fn clean_final_runs_both() {
        let n = names(&["Wurzelwerk"]);
        assert_eq!(clean_final("öffne wurzelwerg. Danke fürs Zuschauen.", "de", &n), "öffne Wurzelwerk.");
        assert_eq!(clean_final("Thanks for watching", "en", &n), "");
    }
}
