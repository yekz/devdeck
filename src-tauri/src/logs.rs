//! 日志缓冲：去掉 ANSI 颜色，按行保存环形缓冲，保留未闭合的半行（实时输出用）。

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // ESC [ ... 终止字母
            if let Some('[') = chars.peek() {
                chars.next();
                for n in chars.by_ref() {
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

fn truncate(line: String) -> String {
    if line.chars().count() > MAX_LINE {
        let cut: String = line.chars().take(MAX_LINE).collect();
        format!("{cut}…")
    } else {
        line
    }
}

const CAP: usize = 500;
const MAX_LINE: usize = 2000;

#[derive(Debug, Default)]
pub struct LogBuffer {
    pub lines: Vec<String>,
    partial: String,
}

impl LogBuffer {
    pub fn write(&mut self, chunk: &str) {
        let text = strip_ansi(chunk).replace("\r\n", "\n").replace('\r', "\n");
        let mut rest: &str = &text;
        while let Some(idx) = rest.find('\n') {
            let (head, tail) = rest.split_at(idx);
            let mut line = std::mem::take(&mut self.partial);
            line.push_str(head);
            self.push_line(truncate(line));
            rest = &tail[1..];
        }
        if !rest.is_empty() {
            self.partial.push_str(rest);
            if self.partial.chars().count() > MAX_LINE {
                self.partial = truncate(std::mem::take(&mut self.partial));
            }
        }
    }

    pub fn push_line(&mut self, line: String) {
        self.lines.push(line);
        if self.lines.len() > CAP {
            let drop = self.lines.len() - CAP;
            self.lines.drain(0..drop);
        }
    }

    pub fn push_full_line(&mut self, line: &str) {
        self.push_line(line.to_string());
    }

    pub fn snapshot(&self, n: usize) -> Vec<String> {
        let mut out: Vec<String> = self.lines.iter().rev().take(n).rev().cloned().collect();
        if !self.partial.is_empty() {
            out.push(self.partial.clone());
        }
        out
    }

    pub fn clear(&mut self) {
        self.lines.clear();
        self.partial.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_ansi_removes_colour_codes() {
        assert_eq!(strip_ansi("\u{1b}[0;32mready\u{1b}[0m"), "ready");
        assert_eq!(strip_ansi("plain text"), "plain text");
        assert_eq!(strip_ansi("\u{1b}[1m\u{1b}[31mERR\u{1b}[39m"), "ERR");
    }

    #[test]
    fn write_splits_complete_lines_and_keeps_partial() {
        let mut b = LogBuffer::default();
        b.write("line one\nline tw");
        assert_eq!(b.lines, vec!["line one".to_string()]);
        assert_eq!(b.snapshot(10), vec!["line one".to_string(), "line tw".to_string()]);
        b.write("o\n");
        assert_eq!(b.lines, vec!["line one".to_string(), "line two".to_string()]);
        assert_eq!(b.snapshot(10), vec!["line one".to_string(), "line two".to_string()]);
    }

    #[test]
    fn write_handles_crlf() {
        let mut b = LogBuffer::default();
        b.write("a\r\nb\r\n");
        assert_eq!(b.lines, vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn snapshot_returns_tail_only() {
        let mut b = LogBuffer::default();
        for i in 0..10 {
            b.write(&format!("{i}\n"));
        }
        assert_eq!(b.snapshot(3), vec!["7".to_string(), "8".to_string(), "9".to_string()]);
    }

    #[test]
    fn buffer_caps_at_500_lines() {
        let mut b = LogBuffer::default();
        for i in 0..600 {
            b.write(&format!("{i}\n"));
        }
        assert_eq!(b.lines.len(), CAP);
        assert_eq!(b.lines[0], "100".to_string());
        assert_eq!(b.lines[CAP - 1], "599".to_string());
    }

    #[test]
    fn long_lines_are_truncated() {
        let mut b = LogBuffer::default();
        b.write(&format!("{}\n", "x".repeat(MAX_LINE + 50)));
        assert_eq!(b.lines[0].chars().count(), MAX_LINE + 1);
        assert!(b.lines[0].ends_with('…'));
    }
}

/// 单个日志文件的上限：超过就不再往后写（避免跑一周变成几个 G），
/// 读的时候只取尾部，旧内容丢不丢都不影响面板。
const FILE_CAP: u64 = 4 * 1024 * 1024;

pub fn append_to_file(path: &std::path::Path, text: &str) {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > FILE_CAP {
            return;
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = f.write_all(text.as_bytes());
    }
}

pub fn read_tail(path: &std::path::Path, n: usize) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(path) else { return Vec::new() };
    let mut lines: Vec<&str> = text.lines().collect();
    if lines.len() > n {
        lines = lines.split_off(lines.len() - n);
    }
    lines.into_iter().map(|l| l.to_string()).collect()
}

#[cfg(test)]
mod file_tests {
    use super::*;

    #[test]
    fn file_tail_roundtrip() {
        let dir = std::env::temp_dir().join(format!("devdeck-log-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("svc.log");
        let _ = std::fs::remove_file(&p);
        append_to_file(&p, "one\n");
        append_to_file(&p, "two\nthree");
        assert_eq!(read_tail(&p, 2), vec!["two".to_string(), "three".to_string()]);
        assert_eq!(read_tail(&p, 9).len(), 3);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn missing_log_file_reads_empty() {
        let p = std::env::temp_dir().join("devdeck-nope-xyz.log");
        let _ = std::fs::remove_file(&p);
        assert!(read_tail(&p, 5).is_empty());
    }
}