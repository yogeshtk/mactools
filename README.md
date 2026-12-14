# MenuCal

A small macOS menubar app, written in Rust with [Tauri 2](https://tauri.app). One minimalist popover shows a month calendar on top and your favourite cities' clocks below it, so there are no tabs to switch.

- **Calendar**: a month grid. Swipe left or right with two fingers on the trackpad (or drag with the mouse) to move by one month. ISO week numbers and today are highlighted.
- **Cities**: your local time plus your favourite cities. Pick a time and every city updates to match:
  - click a date in the calendar to see every city on that day
  - drag the thin time slider (±24 hours, in 15-minute steps), or drag sideways across the city list
  - click a city's time and type one, e.g. `14:30`, `2:30 pm` or `9`

  Moving the time past midnight also moves the calendar's selected day. Click the label next to the slider to go back to now.

The ⚙︎ button opens **Settings**:

| Setting | Default |
| --- | --- |
| Keyboard shortcut to open MenuCal (works from any app) | `⌃L` (Ctrl+L) |
| 24-hour time | on |
| Show week numbers | on |
| Week starts on Monday | off (Sunday) |
| Launch at login | on |

## Using it

- **Left-click** the menubar icon, or press your shortcut, to open or close the popover. It also closes when you click elsewhere.
- **Right-click** the menubar icon for Open/Quit.
- **Cities:** click **+ Add city** to search about 140 built-in cities or any IANA time zone. Hover a city and click × to remove it, or right-click it to move it up or down or remove it. The local time row is always shown first.
- **Keyboard:**
  - `←` / `→`: previous/next month
  - `T` (or click the month title): today
  - `N`: clocks back to now
  - `⌘,`: settings
  - `Esc`: close
  - `⌘Q`: quit

Settings are saved to `~/Library/Application Support/com.mactools.menucal/settings.json`.

## Build on your Mac

Prerequisites (one time):

```sh
xcode-select --install                                        # Command Line Tools
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # Rust
cargo install tauri-cli --version "^2" --locked               # `cargo tauri`
```

Run in development:

```sh
cd src-tauri
cargo tauri dev
```

Build the app and disk image:

```sh
cd src-tauri
cargo tauri build
```

This produces `src-tauri/target/release/bundle/macos/MenuCal.app` and a `.dmg` in `bundle/dmg/`. Drag `MenuCal.app` into `/Applications` and open it. The app is unsigned, so the first time you open it you'll need to right-click it and choose **Open**.

For a universal build (Apple Silicon + Intel):

```sh
rustup target add x86_64-apple-darwin aarch64-apple-darwin
cargo tauri build --target universal-apple-darwin
```

## Notes

- `⌃L` is a global shortcut: while MenuCal is running, other apps won't receive Ctrl+L (for example "clear screen" in Terminal). Change it in Settings if that gets in the way.
- MenuCal shows no Dock icon (`LSUIElement`); it lives only in the menubar.
- No calendar events are read, so the app needs no permissions.

## Project layout

```
src-tauri/          Rust: tray icon, popover window, global shortcut, launch at login, settings file
  src/lib.rs
  tauri.conf.json
  icons/            app icon + tray.png (template icon, tinted by macOS)
ui/                 Front end (plain HTML/CSS/JS, no build step)
  index.html
  style.css
  app.js            calendar, swipe handling, world clock, settings
  cities.js         built-in city list
```

You can also open `ui/index.html` in a browser to work on the UI. Settings then go to localStorage instead of the Rust backend.
