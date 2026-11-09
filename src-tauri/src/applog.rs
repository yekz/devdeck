//! DevDeck 自身的运行日志：面板里「DevDeck 日志」页签读它。
//!
//! 只记录「DevDeck 做了什么、为什么」：扫描、启停、就绪、异常退出、自动重启、
//! 端口冲突、podman 命令、控制 API 请求。服务自身的 stdout/stderr 走各服务
//! 自己的 LogBuffer，不混进来。

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

const CAP: usize = 1000;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppLogLine {
    /// 毫秒时间戳，本地时区由前端格式化
    pub at: u64,
    pub text: String,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Default)]
pub struct AppLog {
    lines: Mutex<VecDeque<AppLogLine>>,
}

impl AppLog {
    pub fn new() -> Self {
        Self {
            lines: Mutex::new(VecDeque::with_capacity(CAP)),
        }
    }

    pub fn push(&self, text: &str) {
        let flat = text.replace('\r', "").replace('\n', " ⏎ ");
        let line = AppLogLine {
            at: now_ms(),
            text: flat,
        };
        let mut g = match self.lines.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if g.len() == CAP {
            g.pop_front();
        }
        g.push_back(line);
    }

    pub fn snapshot(&self, n: usize) -> Vec<AppLogLine> {
        let g = match self.lines.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let start = g.len().saturating_sub(n.max(1));
        g.iter().skip(start).cloned().collect()
    }

    pub fn len(&self) -> usize {
        let g = match self.lines.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.len()
    }

    pub fn clear(&self) {
        let mut g = match self.lines.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.clear();
    }
}

fn global() -> &'static AppLog {
    static INSTANCE: OnceLock<AppLog> = OnceLock::new();
    INSTANCE.get_or_init(AppLog::new)
}

/// 记一条 DevDeck 日志。任何线程都可以调。
pub fn log(msg: impl AsRef<str>) {
    global().push(msg.as_ref());
}

/// 取末尾 n 行。
pub fn tail(n: usize) -> Vec<AppLogLine> {
    global().snapshot(n)
}

pub fn clear() {
    global().clear()
}

pub fn count() -> usize {
    global().len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_order_and_tail() {
        let l = AppLog::new();
        for i in 0..5 {
            l.push(&format!("line {i}"));
        }
        let got: Vec<String> = l.snapshot(2).into_iter().map(|x| x.text).collect();
        assert_eq!(got, vec!["line 3".to_string(), "line 4".to_string()]);
    }

    #[test]
    fn caps_at_capacity_keeping_newest() {
        let l = AppLog::new();
        for i in 0..(CAP + 7) {
            l.push(&format!("n{i}"));
        }
        assert_eq!(l.len(), CAP);
        let last = l.snapshot(1);
        assert_eq!(last[0].text, format!("n{}", CAP + 6));
    }

    #[test]
    fn flattens_newlines() {
        let l = AppLog::new();
        l.push("a\nb\r\nc");
        let one = l.snapshot(1);
        assert_eq!(one[0].text, "a ⏎ b ⏎ c");
    }

    #[test]
    fn stamps_wall_clock_ms() {
        let l = AppLog::new();
        l.push("t");
        let at = l.snapshot(1)[0].at;
        // 2020-01-01 之后、2100 之前
        assert!(at > 1_577_836_800_000 && at < 4_102_444_800_000, "at={at}");
    }

    #[test]
    fn snapshot_never_empty_for_positive_n() {
        let l = AppLog::new();
        assert!(l.snapshot(10).is_empty());
        assert_eq!(l.snapshot(0).len(), 0);
    }
}
