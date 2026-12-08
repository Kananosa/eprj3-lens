// Windows 发布版不要弹控制台窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    eprj3_lens_gui_lib::run()
}
