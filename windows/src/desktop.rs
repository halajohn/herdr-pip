use crate::launch::is_chrome;
use serde::Deserialize;
use std::{thread, time::Duration};
use tauri::{Monitor, PhysicalPosition, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM},
    Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_ERROR, RGN_OR},
    System::{
        Diagnostics::Debug::MessageBeep,
        Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        Shell::{SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP},
        WindowsAndMessaging::*,
    },
};

// Only return visible Chrome windows. A browser tab can put arbitrary text in its title.
unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut title = [0u16; 2048];
    let len = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
    if len <= 0 {
        return 1;
    }
    let title = String::from_utf16_lossy(&title[..len as usize]);
    if !title.to_ascii_lowercase().contains("code-server") {
        return 1;
    }
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if process.is_null() {
        return 1;
    }
    let mut path = [0u16; 1024];
    let mut size = path.len() as u32;
    let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut size);
    CloseHandle(process);
    if ok != 0 && is_chrome(&String::from_utf16_lossy(&path[..size as usize])) {
        // EnumWindows is synchronous and data points at the caller's live vector.
        (*(data as *mut Vec<(HWND, String)>)).push((hwnd, title));
    }
    1
}

fn chrome_windows() -> Vec<(HWND, String)> {
    let mut windows = Vec::new();
    unsafe { EnumWindows(Some(collect), &mut windows as *mut _ as LPARAM) };
    windows
}

#[tauri::command]
pub fn chrome_titles() -> Vec<String> {
    chrome_windows()
        .into_iter()
        .map(|(_, title)| title)
        .collect()
}

#[tauri::command]
pub fn raise_chrome(title: String) -> bool {
    // Recheck the exact title immediately before activation. Never accept a handle from JS.
    let mut matches = chrome_windows().into_iter().filter(|(_, t)| t == &title);
    let Some((hwnd, _)) = matches.next() else {
        return false;
    };
    if matches.next().is_some() {
        return false;
    }
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        if SetForegroundWindow(hwnd) == 0 {
            FlashWindow(hwnd, 1);
            return false;
        }
    }
    true
}

#[tauri::command]
pub fn monitor(window: WebviewWindow, name: String) -> Result<Monitor, String> {
    let selected = window
        .available_monitors()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|m| m.name() == Some(&name));
    selected
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "No display".into())
}

#[tauri::command]
pub async fn drag(window: WebviewWindow) -> Result<(Monitor, PhysicalPosition<i32>), String> {
    window.start_dragging().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        // Tauri queues the drag on the window thread. Sample placement only after release.
        while unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } < 0 {
            thread::sleep(Duration::from_millis(15));
        }
        let display = window
            .current_monitor()
            .map_err(|e| e.to_string())?
            .ok_or("No display")?;
        Ok((display, window.outer_position().map_err(|e| e.to_string())?))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
pub struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[tauri::command]
pub fn present(window: WebviewWindow, boxes: Vec<Rect>, activate: bool) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    position_overlay(hwnd, &boxes, activate)
}

fn position_overlay(hwnd: HWND, boxes: &[Rect], activate: bool) -> Result<(), String> {
    // Show, hide and activate via the same API. Tao caches visibility separately.
    if boxes.is_empty() {
        unsafe { ShowWindow(hwnd, SW_HIDE) };
        return Ok(());
    }
    let left = boxes.iter().map(|r| r.x).min().unwrap();
    let top = boxes.iter().map(|r| r.y).min().unwrap();
    let right = boxes.iter().map(|r| r.x + r.width).max().unwrap();
    let bottom = boxes.iter().map(|r| r.y + r.height).max().unwrap();
    // Clip the webview to the badge and popup. The space between them stays clickable underneath.
    unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        if region.is_null() {
            return Err("Cannot create window region".into());
        }
        for r in boxes {
            let x = r.x - left;
            let y = r.y - top;
            let part = CreateRectRgn(x, y, x + r.width, y + r.height);
            let ok = !part.is_null() && CombineRgn(region, region, part, RGN_OR) != RGN_ERROR;
            DeleteObject(part);
            if !ok {
                DeleteObject(region);
                return Err("Invalid popup region".into());
            }
        }
        if SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            left,
            top,
            right - left,
            bottom - top,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        ) == 0
            || SetWindowRgn(hwnd, region, 1) == 0
        {
            DeleteObject(region);
            return Err("Cannot position overlay".into());
        }
        // Windows owns the region after a successful SetWindowRgn.
        if activate {
            SetForegroundWindow(hwnd);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn notify(quiet: bool, sound: Option<String>) -> bool {
    unsafe {
        let mut state = 0;
        if quiet
            && SHQueryUserNotificationState(&mut state) == 0
            && !matches!(state, QUNS_ACCEPTS_NOTIFICATIONS | QUNS_APP)
        {
            return false;
        }
        if let Some(status) = sound {
            MessageBeep(if status == "blocked" {
                MB_ICONWARNING
            } else {
                MB_ICONINFORMATION
            });
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::Gdi::{GetWindowRgn, PtInRegion};

    #[test]
    fn overlay_excludes_the_gap_and_hides_with_no_visible_boxes() {
        unsafe {
            let class = windows_sys::w!("STATIC");
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class,
                class,
                WS_POPUP,
                0,
                0,
                1,
                1,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            );
            assert!(!hwnd.is_null());
            let badge = Rect {
                x: 110,
                y: 80,
                width: 40,
                height: 40,
            };
            let popup = Rect {
                x: 50,
                y: 128,
                width: 160,
                height: 100,
            };
            position_overlay(hwnd, &[badge, popup], false).unwrap();
            assert_ne!(IsWindowVisible(hwnd), 0);
            let region = CreateRectRgn(0, 0, 0, 0);
            assert_ne!(GetWindowRgn(hwnd, region), RGN_ERROR);
            assert_ne!(PtInRegion(region, 62, 1), 0);
            assert_ne!(PtInRegion(region, 1, 52), 0);
            assert_eq!(PtInRegion(region, 70, 43), 0);
            assert_eq!(PtInRegion(region, 10, 10), 0);
            DeleteObject(region);
            position_overlay(hwnd, &[], false).unwrap();
            assert_eq!(IsWindowVisible(hwnd), 0);
            DestroyWindow(hwnd);
        }
    }
}
