#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod desktop;
mod launch;
#[cfg(windows)]
mod wsl;

#[cfg(all(not(windows), not(test)))]
compile_error!("Build Herdr PiP on Windows or select a Windows Rust target.");

#[cfg(windows)]
#[tauri::command]
fn hotkey(key: tauri::State<'_, String>) -> String {
    key.inner().clone()
}

#[cfg(windows)]
fn main() {
    use tauri::{
        menu::MenuBuilder,
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        Emitter, Manager,
    };
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = app.emit("action", "open");
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(wsl::Bridge::default())
        .setup(|app| {
            let menu = MenuBuilder::new(app)
                .text("open", "開啟 Agent 選單")
                .text("settings", "設定")
                .text("reset", "重設位置")
                .separator()
                .text("quit", "結束 Herdr PiP")
                .build()?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Herdr PiP")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let id = event.id().as_ref();
                    if id == "quit" {
                        app.exit(0);
                    } else {
                        let _ = app.emit("action", id);
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        let _ = tray.app_handle().emit("action", "open");
                    }
                })
                .build(app)?;
            let mut shortcut = String::new();
            for key in ["Super+Shift+H", "Ctrl+Alt+H"] {
                if app
                    .global_shortcut()
                    .on_shortcut(key, |app, _, event| {
                        if event.state == ShortcutState::Pressed {
                            let _ = app.emit("action", "open");
                        }
                    })
                    .is_ok()
                {
                    shortcut = key.replace("Super", "Win");
                    break;
                }
            }
            app.manage(shortcut);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hotkey,
            wsl::connect,
            wsl::focus_agent,
            desktop::chrome_titles,
            desktop::raise_chrome,
            desktop::monitor,
            desktop::drag,
            desktop::present,
            desktop::notify,
        ])
        .run(tauri::generate_context!())
        .expect("Cannot start Herdr PiP");
}
