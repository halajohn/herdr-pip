use crate::launch::selectors;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
};
use tauri::{AppHandle, Emitter, State};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[derive(Default)]
pub struct Bridge(Mutex<Option<(u32, mpsc::Sender<String>)>>);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    session: String,
    #[serde(default)]
    herdr_path: String,
    include_machines: bool,
    interval: u16,
}

#[tauri::command]
pub fn connect(
    app: AppHandle,
    bridge: State<'_, Bridge>,
    generation: u32,
    distro: String,
    user: String,
    options: Options,
) -> Result<(), String> {
    let mut slot = bridge.0.lock().unwrap();
    // Dropping the old writer closes stdin in WSL. Replies in transit keep their old generation.
    slot.take();
    if !(1..=300).contains(&options.interval) {
        return Err("Invalid polling interval.".into());
    }
    if !options.herdr_path.is_empty() && !options.herdr_path.starts_with('/') {
        return Err("請輸入 WSL 內的 Herdr 絕對路徑，或留白自動尋找。".into());
    }
    let args = selectors(&distro, &user)?;
    let system = std::env::var_os("SystemRoot").ok_or("Windows directory not found")?;
    let mut child = Command::new(std::path::PathBuf::from(system).join("System32/wsl.exe"))
        .args(args)
        .args(["--cd", "~", "--exec", "/bin/sh", "-c"])
        .arg(include_str!("../launch.sh").replace("\r\n", "\n"))
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Cannot start WSL: {e}"))?;
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            // Some WSL errors are written to stdout before the helper starts.
            if let Ok(data) = serde_json::from_str::<serde_json::Value>(&line) {
                let _ = app.emit("bridge", json!({"generation": generation, "data": data}));
            }
        }
        let status = child.wait().ok().and_then(|s| s.code());
        let _ = app.emit(
            "disconnect",
            json!({"generation": generation, "status": status}),
        );
    });
    // Do not block WebView2 while the distro starts. Only the built-in JavaScript is executable.
    let (sender, requests) = mpsc::channel::<String>();
    thread::spawn(move || {
        if writeln!(
            input,
            "{}\n{}",
            include_str!("../../build/bridge.cjs"),
            json!(options)
        )
        .is_ok()
        {
            for request in requests {
                if writeln!(input, "{request}").is_err() {
                    break;
                }
            }
        }
    });
    *slot = Some((generation, sender));
    Ok(())
}

#[tauri::command]
pub fn focus_agent(
    bridge: State<'_, Bridge>,
    generation: u32,
    pane: String,
    machine: String,
) -> Result<(), String> {
    let slot = bridge.0.lock().unwrap();
    let (_, input) = slot
        .as_ref()
        .filter(|(current, _)| *current == generation)
        .ok_or("WSL disconnected")?;
    input
        .send(json!({"pane": pane, "machine": machine}).to_string())
        .map_err(|e| e.to_string())
}
