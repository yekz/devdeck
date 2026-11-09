//! 全局快捷键的文本规范化。
//!
//! 界面上「点一下、按一下」录到的是浏览器给的东西，形状不统一（`Control`/`ctrl`、
//! `Esc`/`Escape`、小写字母、修饰键顺序随机）。这里统一成 Tauri 认的写法，
//! 顺便替用户挡掉「只按了 Ctrl」这种半截输入。

/// 修饰键别名 → 规范名（顺序即输出顺序）
const MODS: [(&str, &str); 9] = [
    ("ctrl", "Ctrl"),
    ("control", "Ctrl"),
    ("alt", "Alt"),
    ("option", "Alt"),
    ("shift", "Shift"),
    ("super", "Super"),
    ("meta", "Super"),
    ("cmd", "Super"),
    ("win", "Super"),
];

/// 主键别名 → 规范名
const KEYS: [(&str, &str); 12] = [
    ("esc", "Escape"),
    ("escape", "Escape"),
    ("space", "Space"),
    ("spacebar", "Space"),
    ("return", "Enter"),
    ("enter", "Enter"),
    ("del", "Delete"),
    ("delete", "Delete"),
    ("up", "ArrowUp"),
    ("down", "ArrowDown"),
    ("left", "ArrowLeft"),
    ("right", "ArrowRight"),
];

fn is_modifier(token: &str) -> Option<&'static str> {
    let low = token.to_ascii_lowercase();
    MODS.iter().find(|(k, _)| *k == low).map(|(_, v)| *v)
}

/// 把 `alt+shift+d` / `Control+D` / `Ctrl + F5` 统一成 `Alt+Shift+D`。
/// 只按修饰键、或多个主键、空串都返回人话错误。
pub fn normalize(spec: &str) -> Result<String, String> {
    let raw: Vec<&str> = spec
        .split('+')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if raw.is_empty() {
        return Err("没录到按键".into());
    }
    let mut mods: Vec<&'static str> = Vec::new();
    let mut key: Option<String> = None;
    for token in raw {
        if let Some(m) = is_modifier(token) {
            if !mods.contains(&m) {
                mods.push(m);
            }
            continue;
        }
        if key.is_some() {
            return Err("一次只能设一个主键".into());
        }
        key = Some(normalize_key(token));
    }
    let Some(key) = key else {
        return Err("只有修饰键，再按一个字母或功能键".into());
    };
    // 没有修饰键时只允许功能键（F1-F24），否则日常打字会天天弹面板
    if mods.is_empty() && !(key.starts_with('F') && key[1..].parse::<u8>().map(|n| (1..=24).contains(&n)).unwrap_or(false)) {
        return Err("至少带一个修饰键，比如 Ctrl 或 Alt".into());
    }
    // 修饰键按固定顺序输出，避免同一个组合存成两种写法
    mods.sort_by_key(|m| match *m {
        "Ctrl" => 0,
        "Alt" => 1,
        "Shift" => 2,
        _ => 3,
    });
    let mut out = mods;
    out.push(&key);
    Ok(out.join("+"))
}

fn normalize_key(token: &str) -> String {
    let low = token.to_ascii_lowercase();
    if let Some((_, v)) = KEYS.iter().find(|(k, _)| *k == low) {
        return (*v).to_string();
    }
    // F1-F24：统一成大写 F + 数字
    if let Some(rest) = low.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u8>() {
            return format!("F{n}");
        }
    }
    // 单字母一律大写（`d` 和 `D` 是同一个键）
    if token.chars().count() == 1 {
        return token.to_ascii_uppercase();
    }
    token.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lowercases_become_canonical() {
        assert_eq!(normalize("alt+shift+d").unwrap(), "Alt+Shift+D");
        assert_eq!(normalize("Control+D").unwrap(), "Ctrl+D");
        assert_eq!(normalize(" ctrl + alt + f5 ").unwrap(), "Ctrl+Alt+F5");
    }

    #[test]
    fn modifier_order_is_stable() {
        assert_eq!(normalize("Shift+Alt+Ctrl+K").unwrap(), "Ctrl+Alt+Shift+K");
        assert_eq!(normalize("Ctrl+Alt+Shift+K").unwrap(), "Ctrl+Alt+Shift+K");
    }

    #[test]
    fn aliases_are_mapped() {
        assert_eq!(normalize("Ctrl+Esc").unwrap(), "Ctrl+Escape");
        assert_eq!(normalize("Ctrl+Space").unwrap(), "Ctrl+Space");
        assert_eq!(normalize("Win+Up").unwrap(), "Super+ArrowUp");
    }

    #[test]
    fn rejects_partial_input() {
        assert!(normalize("").is_err());
        assert!(normalize("Ctrl").is_err());
        assert!(normalize("Ctrl+Alt").is_err());
        assert!(normalize("Ctrl+A+B").is_err());
    }

    #[test]
    fn function_keys_work_without_modifier() {
        assert_eq!(normalize("F9").unwrap(), "F9");
        assert_eq!(normalize("f24").unwrap(), "F24");
        // 单字母裸键不收：会跟正常打字打架
        assert!(normalize("D").is_err());
    }
}
