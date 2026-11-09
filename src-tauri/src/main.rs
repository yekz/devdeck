// 隐藏控制台窗口：release 版用 windows 子系统
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    devdeck_lib::run()
}
