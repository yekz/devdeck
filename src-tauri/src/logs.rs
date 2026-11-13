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

/// 单个日志文件的上限：超过就轮转成 `<name>.1`（覆盖上一份），不静默停写。
/// 之前是「到了 4MB 直接 return」——面板从此不再更新，且看不出为什么。
const FILE_CAP: u64 = 4 * 1024 * 1024;

fn rotated_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(".1");
    std::path::PathBuf::from(s)
}

/// 字节 → 字符串。子进程在中文 Windows 上吐 GBK 是常态（Python 的 stdout 尤其），
/// 直接 `from_utf8` 会让整段日志消失，所以：
/// UTF-8 能用就用 → UTF-16（有 BOM 或大量 NUL）→ 系统代码页（ACP，中文是 936/GBK）→ 最后才 lossy。
pub fn decode_bytes(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    if bytes.len() >= 2 {
        if bytes[0] == 0xFF && bytes[1] == 0xFE {
            return utf16_to_string(&bytes[2..], true);
        }
        if bytes[0] == 0xFE && bytes[1] == 0xFF {
            return utf16_to_string(&bytes[2..], false);
        }
        if looks_utf16_le(bytes) {
            return utf16_to_string(bytes, true);
        }
    }
    ansi_to_string(bytes).unwrap_or_else(|| String::from_utf8_lossy(bytes).to_string())
}

fn utf16_to_string(bytes: &[u8], little: bool) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| {
            if little {
                u16::from_le_bytes([c[0], c[1]])
            } else {
                u16::from_be_bytes([c[0], c[1]])
            }
        })
        .collect();
    String::from_utf16_lossy(&units)
}

fn looks_utf16_le(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(200)];
    if sample.len() < 4 {
        return false;
    }
    let pairs = sample.len() / 2;
    let odd_zeros = sample.iter().skip(1).step_by(2).filter(|b| **b == 0).count();
    pairs > 0 && odd_zeros * 10 >= pairs * 8
}

#[cfg(windows)]
fn ansi_to_string(bytes: &[u8]) -> Option<String> {
    use windows_sys::Win32::Globalization::MultiByteToWideChar;
    if bytes.is_empty() {
        return Some(String::new());
    }
    const CP_ACP: u32 = 0;
    let need = unsafe {
        MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), bytes.len() as i32, std::ptr::null_mut(), 0)
    };
    if need <= 0 {
        return None;
    }
    let mut buf = vec![0u16; need as usize];
    let written = unsafe {
        MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), bytes.len() as i32, buf.as_mut_ptr(), need)
    };
    if written <= 0 {
        return None;
    }
    buf.truncate(written as usize);
    Some(String::from_utf16_lossy(&buf))
}

#[cfg(not(windows))]
fn ansi_to_string(_bytes: &[u8]) -> Option<String> {
    None
}

pub fn append_to_file(path: &std::path::Path, text: &str) {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > FILE_CAP {
            let old = rotated_path(path);
            let _ = std::fs::remove_file(&old);
            if std::fs::rename(path, &old).is_ok() {
                if let Ok(mut fresh) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                    use std::io::Write;
                    let _ = fresh.write_all(
                        "（日志超过 4MB，已轮转到同名 .1 文件；这里是新文件的开始）\n".as_bytes(),
                    );
                }
            }
            // 注意：这里**不能** return 丢掉 text。
            // 旧实现在轮转后直接返回，触发轮转的那一行日志凭空消失；
            // 而这行往往正是「服务刚打出错误」的那一句，排查时会让人以为日志断了。
            // 轮转已经把新文件建好，往下走正常追加即可。
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = f.write_all(text.as_bytes());
    }
}

/// 只读文件尾部（最多回看 512KB），大文件不整篇读；编码走 decode_bytes。
pub fn read_tail(path: &std::path::Path, n: usize) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(meta) = std::fs::metadata(path) else {
        return Vec::new();
    };
    let Ok(mut file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let window: u64 = 512 * 1024;
    let start = meta.len().saturating_sub(window);
    if start > 0 {
        let _ = file.seek(SeekFrom::Start(start));
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    let text = decode_bytes(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    if start > 0 && lines.len() > 1 {
        // 第一行多半是从字符中间切开的：
        // 512KB 窗口的起点几乎总落在某一行中间，因此这里丢第一行是对的。
        // 但 decode_bytes 若按 UTF-16/GBK 解码，切点还可能落在「一个多字节字符的中间」，
        // 那样首行会带一个替换字符（U+FFFD）。把开头的 U+FFFD 一并去掉，
        // 别让用户看到「�昨天 10:23 的日志」这种半截乱码。
        lines.remove(0);
        if let Some(first) = lines.first_mut() {
            *first = first.trim_start_matches('\u{FFFD}');
            if first.is_empty() {
                lines.remove(0);
            }
        }
    }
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

    #[test]
    fn rotation_keeps_the_line_that_triggered_it() {
        let dir = std::env::temp_dir().join(format!("devdeck-rot-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("svc.log");
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(rotated_path(&p));
        // 直接把文件写成超过 4MB：append_to_file 只在「追加前」检查大小，
        // 所以必须先用别的方式把文件撑大，才能走到轮转分支。
        let filler = "x".repeat(1024);
        let mut body = String::new();
        for _ in 0..(FILE_CAP / 1024 + 8) {
            body.push_str(&filler);
            body.push('\n');
        }
        std::fs::write(&p, body.as_bytes()).unwrap();
        assert!(std::fs::metadata(&p).unwrap().len() > FILE_CAP);
        // 这一行会触发轮转：它绝不能在轮转时被丢掉
        append_to_file(&p, "TRIGGER-LINE-KEEP-ME\n");
        let tail = read_tail(&p, 20);
        assert!(
            tail.iter().any(|l| l.contains("TRIGGER-LINE-KEEP-ME")),
            "轮转后触发轮转的那一行被丢了：{tail:?}"
        );
        // 旧文件被搬到了 .1
        assert!(rotated_path(&p).exists(), "轮转后应有 .1 文件");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_tail_drops_half_a_multibyte_char() {
        let dir = std::env::temp_dir().join(format!("devdeck-mb-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("mb.log");
        let _ = std::fs::remove_file(&p);
        // 造一个超过 512KB 窗口的文件，让窗口起点一定落在中文字符中间
        let mut body = String::new();
        for i in 0..40000 {
            body.push_str(&format!("第{i}行 中文日志内容\n"));
        }
        std::fs::write(&p, body.as_bytes()).unwrap();
        let tail = read_tail(&p, 5);
        assert!(!tail.is_empty());
        for line in &tail {
            assert!(
                !line.starts_with('\u{FFFD}'),
                "首行不该带替换字符：{line:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}