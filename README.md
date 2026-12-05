# Humble New Tab Page: Modern

A modern and stylish fork of the classic [Humble New Tab Page](https://github.com/ibillingsley/HumbleNewTabPage) extension for Firefox ([original on AMO](https://addons.mozilla.org/firefox/addon/humble-new-tab/)). The project is fully restyled to match the visual language of modern Firefox and firefox.com, moved to vector graphics, and extended with useful new settings — while keeping the original's speed, lightweight footprint and flexible column layout.

![Dark theme](media/preview-main.png)

![Firefox Light theme](media/preview-light.png)

## ✨ What's different from the original (v1.26.1)

### Design (Firefox-inspired)

* **Gradient background** — dark purple (`#1e1035` / `#2b0b54`) with soft radial glows.
* **Fresh color palette** — lavender text with the signature yellow accent (`#ffc53d`) and purple highlights (`#7b33e6`).
* **Bookmark pills** — rounded hover rows with a translucent purple tint, a soft glow and a clean focus ring.
* **Vector (SVG) icons** — every legacy PNG icon (folders, clock, star, globe, etc.) is replaced with crisp SVG masks that automatically adapt to the current text color.
* **Restyled menus and settings** — context menus and the options panel are rebuilt as dark glass cards with `backdrop-filter` blur and highlighted active elements.
* **Light theme** — a full alternative "Firefox Light" theme is included (Appearance → Colors).

### Functionality

* **Favicon provider choice** — DuckDuckGo (the default), Yandex, Google, Favicon Kit, Qwant, direct `favicon.ico` loading, or no network at all. Broken icons automatically fall back to a vector globe.
* **Multilingual UI** with a language selector: Auto (browser language) / English / Русский / Українська / Polski.
* **"Recently closed" context menu** — quick access to History (`about:history`) and Clear browsing data (`about:preferences#privacy`).
* **Fixed-size options panel** — the panel no longer resizes when switching between sections; long sections scroll internally.
* **Standalone Gecko ID** (`humble-new-tab-modern@janlosk`) — can be installed alongside the original AMO version without conflicts.
* **Compatibility** — Firefox 142 and later.

Everything else works like the original: drag and drop folders into columns, customize fonts, colors, spacing and animation, import/export settings, custom CSS. Like the original, the extension also sets the new tab page as the browser homepage (`chrome_settings_overrides.homepage`).

## 🆚 Side-by-side with the original

| | Original (v1.26.1) | This fork (Modern) |
|---|---|---|
| Design | Light 2012-era UI | firefox.com-style dark theme + "Firefox Light" theme |
| Icons | Bitmap PNGs (Chromium assets) | Vector SVG tinted with the text color |
| Favicons | Direct `favicon.ico` from every site (default) | DuckDuckGo by default, 6 providers, direct fetch for local/private hosts, vector globe fallback |
| Settings storage | `localStorage` (isolated per container tab) | `browser.storage.local` (shared, survives site-data cleanup) |
| Startup | Sequential API calls | Parallel loading + cached layout snapshot (≈3x faster) |
| Languages | English | English, Russian, Ukrainian, Polish with a selector |
| Options panel | Resizes when switching sections | Fixed size, sections scroll internally |
| Recently closed menu | — | History and Clear browsing data shortcuts |
| Min Firefox | 108 | 142 |
| Permissions | bookmarks, topSites, tabs, sessions | bookmarks, topSites, tabs, sessions, storage |

## 📦 Download and install

The current **signed** version is always available on [addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/humble-new-tab-page-modern/) — install it from there and it updates automatically.

The packages in [Releases](../../releases) are **unsigned** builds for manual testing.

### Temporary install (until Firefox restarts)

1. Clone this repository or download the sources.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Click **Load Temporary Add-on…** and pick any file from the source folder (e.g. `manifest.json`).

### Permanent install

Install the signed build from [addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/humble-new-tab-page-modern/). Firefox only accepts Mozilla-signed add-ons for permanent installation, so the unsigned XPIs from Releases cannot be installed permanently — the Mozilla page always hosts the latest signed version.

## 🛠️ Building from source

The extension sources are at the repository root (`manifest.json`, `newtab.html`, `newtab.css`, `newtab.js`, `icons/`). To package manually:

```sh
zip -r HumbleNewTabPageModern.xpi manifest.json newtab.html newtab.css newtab.js README.md privacy.md LICENSE_MIT.txt icons
```

The original upstream (including its Chrome-only variant) is available at [ibillingsley/HumbleNewTabPage](https://github.com/ibillingsley/HumbleNewTabPage) and in this repository's git history.

## 📄 License

Distributed under the same **MIT License** as the original project — see [LICENSE_MIT.txt](LICENSE_MIT.txt).
