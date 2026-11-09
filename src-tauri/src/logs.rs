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
