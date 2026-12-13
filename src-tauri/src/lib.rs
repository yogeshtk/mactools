//! MenuCal: a menubar calendar and world clock.
//!
//! The Rust side owns the tray icon, the popover window (position, show/hide),
//! the global shortcut, launch-at-login and the settings file. The UI in `ui/`
//! does all calendar and time zone rendering.

use std::fs;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Rect, WebviewWindow, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const DEFAULT_SHORTCUT: &str = "Control+L";
const WINDOW_LABEL: &str = "main";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct City {
    pub name: String,
    pub tz: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub shortcut: String,
    pub use_24h: bool,
    pub show_week_numbers: bool,
    pub week_starts_monday: bool,
    pub launch_at_login: bool,
    pub calendar_view: String,
    pub cities: Vec<City>,
}

impl Default for Settings {
    fn default() -> Self {
        let city = |name: &str, tz: &str| City { name: name.into(), tz: tz.into() };
        Self {
            shortcut: DEFAULT_SHORTCUT.into(),
            use_24h: true,
            show_week_numbers: true,
            week_starts_monday: false,
            launch_at_login: true,
            calendar_view: "month".into(),
            cities: vec![
                city("London", "Europe/London"),
                city("New York", "America/New_York"),
                city("Tokyo", "Asia/Tokyo"),
            ],
        }
    }
}

#[derive(Default)]
struct AppState {
    settings: Mutex<Settings>,
    /// Where the tray icon was last clicked, used to place the popover under it.
    tray_rect: Mutex<Option<Rect>>,
    /// When the popover was last hidden because it lost focus.
    last_blur_hide: Mutex<Option<Instant>>,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    settings_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app).ok_or("No config directory")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- window ---

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

/// Place the popover centred under the tray icon, or at the top-right of the
/// screen when the tray position is not known yet (e.g. opened by shortcut).
fn position_window(app: &AppHandle, win: &WebviewWindow) {
    let state = app.state::<AppState>();
    let Ok(scale) = win.scale_factor() else { return };
    let Ok(size) = win.outer_size() else { return };
    let (w, h) = (size.width as f64, size.height as f64);
    let gap = 6.0 * scale;

    let tray = *state.tray_rect.lock().unwrap();
    let monitor = tray
        .and_then(|r| {
            let p = r.position.to_physical::<f64>(scale);
            win.monitor_from_point(p.x, p.y).ok().flatten()
        })
        .or_else(|| win.current_monitor().ok().flatten())
        .or_else(|| win.primary_monitor().ok().flatten());

    let (mut x, mut y) = match tray {
        Some(r) => {
            let p = r.position.to_physical::<f64>(scale);
            let s = r.size.to_physical::<f64>(scale);
            (p.x + s.width / 2.0 - w / 2.0, p.y + s.height + gap)
        }
        None => match &monitor {
            Some(m) => {
                let mp = m.position();
                let ms = m.size();
                (
                    mp.x as f64 + ms.width as f64 - w - 10.0 * scale,
                    mp.y as f64 + 30.0 * scale,
                )
            }
            None => (100.0, 40.0),
        },
    };

    // Keep the popover fully on screen.
    if let Some(m) = &monitor {
        let (mx, my) = (m.position().x as f64, m.position().y as f64);
        let (mw, mh) = (m.size().width as f64, m.size().height as f64);
        x = x.clamp(mx + gap, (mx + mw - w - gap).max(mx));
        y = y.clamp(my, (my + mh - h).max(my));
    }
    let _ = win.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

fn show_window(app: &AppHandle) {
    if let Some(win) = main_window(app) {
        position_window(app, &win);
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("popover-shown", ());
    }
}

fn hide_window(app: &AppHandle) {
    if let Some(win) = main_window(app) {
        let _ = win.hide();
    }
}

fn toggle_window(app: &AppHandle, from_tray: bool) {
    let Some(win) = main_window(app) else { return };
    if win.is_visible().unwrap_or(false) {
        hide_window(app);
        return;
    }
    // Clicking the tray icon while the popover is open first blurs (and hides)
    // it; don't immediately reopen it in that case.
    if from_tray {
        let state = app.state::<AppState>();
        let recently_hidden = state
            .last_blur_hide
            .lock()
            .unwrap()
            .is_some_and(|t| t.elapsed() < Duration::from_millis(300));
        if recently_hidden {
            return;
        }
    }
    show_window(app);
}

// -------------------------------------------------------------- shortcut ---

fn parse_shortcut(s: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(s).map_err(|e| format!("Invalid shortcut \"{s}\": {e}"))
}

fn register_shortcut(app: &AppHandle, s: &str) -> Result<(), String> {
    let shortcut = parse_shortcut(s)?;
    app.global_shortcut()
        .register(shortcut)
        .map_err(|e| format!("Could not register {s}: {e}"))
}

// -------------------------------------------------------------- commands ---

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, String> {
    let old = state.settings.lock().unwrap().clone();

    if settings.shortcut != old.shortcut {
        parse_shortcut(&settings.shortcut)?;
        let gs = app.global_shortcut();
        let _ = gs.unregister_all();
        if let Err(e) = register_shortcut(&app, &settings.shortcut) {
            let _ = register_shortcut(&app, &old.shortcut);
            return Err(e);
        }
    }

    if settings.launch_at_login != old.launch_at_login {
        let autolaunch = app.autolaunch();
        let res = if settings.launch_at_login {
            autolaunch.enable()
        } else {
            autolaunch.disable()
        };
        res.map_err(|e| format!("Could not change launch at login: {e}"))?;
    }

    write_settings(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// Temporarily release the global shortcut while the user records a new one,
/// so pressing the current combination doesn't close the popover.
#[tauri::command]
fn pause_shortcut(app: AppHandle) {
    let _ = app.global_shortcut().unregister_all();
}

#[tauri::command]
fn resume_shortcut(app: AppHandle, state: tauri::State<'_, AppState>) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let s = state.settings.lock().unwrap().shortcut.clone();
    let _ = register_shortcut(&app, &s);
}

#[tauri::command]
fn validate_shortcut(shortcut: String) -> Result<(), String> {
    parse_shortcut(&shortcut).map(|_| ())
}

#[tauri::command]
fn close_popover(app: AppHandle) {
    hide_window(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// ------------------------------------------------------------------- run ---

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_window(app, false);
                    }
                })
                .build(),
        )
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            pause_shortcut,
            resume_shortcut,
            validate_shortcut,
            close_popover,
            quit_app
        ])
        .setup(|app| {
            // Menubar-only app: no Dock icon, no app switcher entry.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let mut settings = load_settings(&handle);

            // Global shortcut, falling back to the default if the saved one fails.
            if register_shortcut(&handle, &settings.shortcut).is_err() {
                settings.shortcut = DEFAULT_SHORTCUT.into();
                let _ = register_shortcut(&handle, DEFAULT_SHORTCUT);
            }

            // Keep launch-at-login in step with the setting.
            let autolaunch = handle.autolaunch();
            let enabled = autolaunch.is_enabled().unwrap_or(false);
            if settings.launch_at_login && !enabled {
                let _ = autolaunch.enable();
            } else if !settings.launch_at_login && enabled {
                let _ = autolaunch.disable();
            }

            let _ = write_settings(&handle, &settings);
            *app.state::<AppState>().settings.lock().unwrap() = settings;

            // Tray icon: left click toggles the popover, right click shows a menu.
            let open = MenuItem::with_id(app, "open", "Open MenuCal", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit MenuCal", true, Some("Cmd+Q"))?;
            let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;

            TrayIconBuilder::with_id("main")
                // Template icon: macOS tints it to match light/dark menubars.
                .icon_templated(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .tooltip("MenuCal")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        *app.state::<AppState>().tray_rect.lock().unwrap() = Some(rect);
                        toggle_window(app, true);
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != WINDOW_LABEL {
                return;
            }
            match event {
                // Behave like a popover: close when clicking elsewhere.
                WindowEvent::Focused(false) => {
                    let app = window.app_handle();
                    *app.state::<AppState>().last_blur_hide.lock().unwrap() = Some(Instant::now());
                    let _ = window.hide();
                }
                // Never destroy the window; just hide it.
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running MenuCal");
}
