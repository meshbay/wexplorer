<div align="center">

# WExplorer

**A file manager with a Windows 11 look, made for Linux and GNOME.**

Important note: this project has been entirely developed by Claude Opus.

Tabs, a details pane and a built-in viewer for text, logs, images, video and PDF,
on top of what GNOME already provides: thumbnails, bookmarks, trash, clipboard and network shares.

![Platform](https://img.shields.io/badge/platform-Linux%20(GNOME)-blue)
![Electron](https://img.shields.io/badge/Electron-45-47848f)
![Languages](https://img.shields.io/badge/languages-English%20%7C%20Fran%C3%A7ais-lightgrey)
![License](https://img.shields.io/badge/license-MIT-green)

<img src="docs/screenshots/wexplorer-light.png" alt="WExplorer in light mode, large icons with the details pane" width="820">

</div>

## Contents

- [Features](#features)
- [Install](#install)
- [Build from source](#build-from-source)
- [Usage](#usage)
- [GNOME integration](#gnome-integration)
- [Configuration](#configuration)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Architecture](#architecture)
- [License](#license)

## Features

- **Windows 11 look**: tabbed title bar, breadcrumb address bar, command bar, navigation pane
  (Home, Quick access, This PC, Network, Recycle Bin), details pane, status bar. Light, dark,
  Mica (blurred wallpaper) and user themes.
- **7 views**: extra large, large, medium and small icons, list, details, tiles. All views
  are virtualized, so a folder of 100,000 files opens in about a second.
- **Context menu**: open, open with, cut / copy / paste, rename in place (F2), move to trash
  or delete permanently, copy path, compress / extract, pin to Quick access, open in
  terminal, properties.
- **Background operations** with progress, pause, cancel, conflict handling (replace / skip /
  keep both) and undo (Ctrl+Z).
- **Recursive search**, streamed as results come in (case- and accent-insensitive, `*` and
  `?` wildcards).
- **Built-in viewer**, in its own window or in the details pane:
  - text and logs of any size (sparse line index, `tail -f` follow mode, search, syntax
    highlighting);
  - images (zoom, pan, rotation);
  - audio and video, with an ffmpeg fallback for HEVC, AVI, WMV and other formats Chromium
    can't play. In fullscreen the controls hide after 3 seconds;
  - PDF, through Chromium's viewer.
- **Archives**: ZIP, TAR.GZ and TAR.XZ out; zip, tar.* and 7z in.
- **Network** (SMB, SFTP, FTP, WebDAV, AFP, NFS, MTP phones) through GVfs, like Nautilus.
  Optionally remembers passwords, encrypted with the GNOME keyring.
- **Removable drives**: eject, unmount and mount, updated live.
- **Drag and drop**: with Nautilus, the desktop and other apps, and between WExplorer windows.
- **English and French**, following the system language or forced in the preferences.
- **Adjustable text size**, from small to extra large; the whole interface follows.

<img src="docs/screenshots/wexplorer-dark.png" alt="WExplorer in dark mode, details view" width="820">

## Install

Download the `.deb` or `.rpm` from the [Releases](https://github.com/meshbay/wexplorer/releases) page,
or build it yourself with `npm run dist` (see [Build from source](#build-from-source)).

### Ubuntu / Debian

```sh
sudo apt install ./wexplorer_0.1.0_amd64.deb
```

### Fedora

```sh
sudo dnf install ./wexplorer_0.1.0_x86_64.rpm
```

Both packages install the application in `/opt/WExplorer`, the `wexplorer` command in the `PATH`,
the menu entry and icons, and on Ubuntu 24.04+ the AppArmor profile Electron needs.

### Optional tools

They are not required, but enable some features. The `.deb` recommends them, so `apt` installs
them by default.

| Tool | Used for | Ubuntu | Fedora |
|---|---|---|---|
| ffmpeg / ffprobe | Playing video and audio Chromium can't decode; media details | `ffmpeg` | `ffmpeg-free` |
| ffmpegthumbnailer | Video thumbnails | `ffmpegthumbnailer` | `ffmpegthumbnailer` |
| zip, unzip | ZIP archives | `zip unzip` | `zip unzip` |
| 7z | Extracting 7z archives | `p7zip-full` | `p7zip p7zip-plugins` |

### Make it the default file manager

```sh
xdg-mime default wexplorer.desktop inode/directory
```

To go back to GNOME Files: `xdg-mime default org.gnome.Nautilus.desktop inode/directory`.

### Uninstall

```sh
sudo apt remove wexplorer     # Ubuntu
sudo dnf remove wexplorer     # Fedora
```

Your settings stay in `~/.config/wexplorer`; delete that folder to remove them too.

## Build from source

### Requirements

- Linux (developed on Ubuntu with GNOME; Fedora is supported)
- Node.js **22 or newer** (Electron 45 doesn't install with older versions)
- For `.rpm` packages: `rpmbuild` (`sudo apt install rpm` on Ubuntu, `sudo dnf install rpm-build` on Fedora)
- For end-to-end tests: `xvfb-run` (`sudo apt install xvfb`)

### Run from the sources

```sh
git clone https://github.com/meshbay/wexplorer.git
cd wexplorer
npm install        # downloads Electron, then builds ui/vendor (icons, highlight.js)
npm start          # or: npm start -- ~/Documents
```

There is no build step for the interface: it is plain JavaScript (native ES modules), served
as is.

If npm 11+ blocked Electron's install script, approve it and run it once:

```sh
npm approve-scripts electron && node node_modules/electron/install.js
```

`npm start` warns if Chromium's sandbox helper is not set up, and starts without it. To
enable it:

```sh
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

Developer tools: F12 or Ctrl+Shift+I.

### Tests

```sh
npm test           # unit tests of the main-process services (node:test)
npm run test:e2e   # end-to-end: the real app driven by Playwright under Xvfb
```

The end-to-end tests run with their own `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME`:
they never touch your settings, trash, recent files or thumbnail cache.

### Packages

```sh
npm run dist:deb   # dist/wexplorer_<version>_amd64.deb
npm run dist:rpm   # dist/wexplorer_<version>_x86_64.rpm (needs rpmbuild)
npm run dist       # both
```

The `.deb` is about 100 MB, most of it being Electron itself.

## Usage

```sh
wexplorer                      # open a window (or restore the last tabs)
wexplorer ~/Downloads /tmp     # open these folders
wexplorer ~/Pictures/cat.jpg   # open the folder and select the file
```

WExplorer runs as a single instance: launching it again opens a new window in the running
process.

**Double-click** opens a file in the built-in viewer when it can show it, otherwise in the
system default application. The gear icon at the right of the command bar can make it always
use the system application.

### Network locations

- Type an address in the address bar: `smb://nas/photos`, `sftp://user@server/path`, `ftp://…`,
  `davs://…`.
- Or right-click **Network** in the navigation pane, or use **This PC → Connect to a server**.
  Recent servers are listed there.
- Network locations can be pinned to Quick access. The GTK bookmark stores the `smb://…`
  address, so Nautilus sees it too, and clicking it mounts the share again if needed.
- Disconnect with the ⏏ button or the context menu. Thumbnails are not generated for remote
  files, to avoid downloading everything, and remote folders don't refresh by themselves (F5).

## GNOME integration

| Area | How |
|---|---|
| Thumbnails | Reads and writes `~/.cache/thumbnails` following the freedesktop specification (same keys as Nautilus); generates missing ones with the system thumbnailers |
| File types | shared-mime-info (`/usr/share/mime`), with localized descriptions |
| Open with | `gio mime` (default and recommended applications), launched through `gio launch` |
| Trash | freedesktop trash (home and volumes), restorable from Nautilus |
| Clipboard | `x-special/gnome-copied-files`: copy in WExplorer, paste in Nautilus, and the other way round |
| Drag and drop | Native, to and from Nautilus, the desktop, a browser… |
| Quick access | Localized XDG folders and GTK bookmarks (`~/.config/gtk-3.0/bookmarks`), shared with Nautilus |
| Theme | Follows GNOME's light/dark setting; optional GNOME or Yaru accent colour; Mica effect from the wallpaper |
| Hidden files | Dotfiles and the `.hidden` file (Nautilus convention), Ctrl+H |
| Recent files | `recently-used.xbel` |
| Network | Mounted by GVfs (`gio mount`) as in Nautilus, browsed through the FUSE bridge (`/run/user/UID/gvfs`). Passwords Nautilus saved in the keyring are reused |
| Removable drives | Eject like GNOME (eject the media if possible, otherwise unmount and power off the drive), unmount, mount plugged-in volumes, live updates (`gio mount -o`) |
| Desktop | `.desktop` file with `MimeType=inode/directory`, so it can be the default file manager |

## Configuration

The **gear icon** at the right of the command bar gives one-click access to the theme
(system, light or dark), text size, language (system or forced) and how files open.
**All options…** (Ctrl+,) opens the full Options dialog.

### Privacy

Options → Privacy clears:

- the **recent files** list. This is GNOME's list (`recently-used.xbel`), shared with other
  applications, as GNOME Settings → Privacy does. A single entry can be removed from Home with
  right-click → *Remove from Recent*;
- the **recent network locations** (sftp://, smb://…);
- the **passwords** saved by WExplorer.

The files themselves are never deleted, moved or modified. Pinned items stay pinned.

### Themes

Options → Personalization: System / Light / Dark theme, accent colour (Windows blue, the GNOME
one, or a custom colour), Mica, compact layout, Fluent icons or the system icon theme.

A custom theme is a JSON file in `~/.config/wexplorer/themes/` that overrides variables from
[`ui/css/tokens.css`](ui/css/tokens.css). Only `--name: value` variables are accepted, no
arbitrary CSS. Example: [`docs/themes/nord.json`](docs/themes/nord.json).

```json
{
  "name": "Nord",
  "base": "dark",
  "vars": { "--accent": "#88c0d0", "--bg-content": "#2e3440", "--text-1": "#eceff4" }
}
```

### Files

| Path | Contents |
|---|---|
| `~/.config/wexplorer/settings.json` | Settings |
| `~/.config/wexplorer/themes/` | User themes |
| `~/.config/wexplorer/credentials.json` | Saved network passwords, encrypted with the keyring |

A `~/.config/explorer` folder left by an earlier version (when the project was called *Explorer*) is moved there automatically at first start.


## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+T / Ctrl+W / Ctrl+Tab / Ctrl+1…9 | Tabs |
| Ctrl+N | New window |
| Alt+← / Alt+→ / Alt+↑ / Backspace | Back / forward / parent folder / back |
| Ctrl+L, Alt+D, F4 | Edit the address |
| Ctrl+F, Ctrl+E, F3 | Search |
| F5, Ctrl+R | Refresh |
| Enter / Space | Open / preview in the viewer |
| F2 | Rename (Tab moves to the next item) |
| Delete / Shift+Delete | Move to trash / delete permanently |
| Ctrl+C / Ctrl+X / Ctrl+V / Ctrl+Z | Copy / cut / paste / undo |
| Ctrl+Shift+C | Copy path |
| Ctrl+Shift+N | New folder |
| Ctrl+A | Select all |
| Alt+Enter | Properties |
| Alt+P | Details pane |
| Ctrl+H | Hidden items |
| Ctrl+Shift+1…7, Ctrl+wheel | Views |
| Ctrl+, | Options |

**In the viewer**: ←/→ previous/next file, F11 fullscreen, Delete moves to trash, Esc closes.
Text: Ctrl+F, F3, Ctrl+G. Video: Space, ←/→ ±5 s, ↑/↓ volume, M mute, F fullscreen.

## Architecture

```
src/main/       main process: files, operations, thumbnails, MIME, applications,
                trash, search, text, media, network mounts, protocols
src/preload/    the bridge: the complete list of allowed IPC channels
ui/             interface (native ES modules, no build step)
  js/lib/       DOM, i18n, icons, menus, dialogs, theme
  js/explorer/  file manager window (tabs, views, actions…)
  js/viewer/    viewers and viewer window
  locales/      en.json, fr.json
scripts/        vendor.js (Fluent icons, highlight.js), start.js
test/           unit and end-to-end tests
```

Security follows Electron's recommendations: `sandbox`, `contextIsolation`, a strict CSP, an
`app://` protocol limited to `ui/`, and an origin check on every IPC channel. File contents are
never interpreted as HTML, and `media://` responses (except PDF) carry
`Content-Security-Policy: sandbox`.

The development plan and its history are in [PLAN.md](PLAN.md).

## License

[MIT](LICENSE).

Third-party components:

- [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons): Microsoft, MIT
- [highlight.js](https://highlightjs.org/): BSD-3-Clause
- [Electron](https://www.electronjs.org/): MIT

WExplorer is an independent project. It is not affiliated with or endorsed by Microsoft.
