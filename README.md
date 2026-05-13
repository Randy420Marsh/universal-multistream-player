# Universal HLS Multi-Stream Player

A Chrome extension (Manifest V3) for capturing HLS (.m3u8) streams from any website
and playing many of them simultaneously in a single multi-stream grid player.

## Features

- **Universal capture** — detects HLS playlists on any site via the `webRequest` API
- **First-class support** for Kick.com, Twitch, and Chaturbate:
  - Master playlist URLs are preferred over single-quality renditions (so quality
    switching and language selection work properly)
  - Twitch `audio_only` rendition is hidden from the quality selector
  - Token expiry (Kick JWT, Twitch JSON token) is detected up-front and the URL
    is refreshed from the source tab before playback is attempted
  - On these known platforms the extension refuses to open with only a rendition,
    asking the user to refresh the page so the master playlist can be captured
- **Generic support** for any other site — whatever .m3u8 is captured will be played
- **Multi-stream grid** — watch many streams side-by-side in one tab (default)
- **Flexible auto-fit grid layout** — pin either a **max columns** OR a **max rows**
  value (or leave both on Auto for aspect-aware smart tiling). The grid always
  sizes every cell to fit the visible viewport — **no scrolling**, no fixed
  per-cell minimum dimensions — and each video preserves its source aspect ratio
  via `object-fit: contain`. Layout updates live when you save the options page.
  - `Max columns = 1` → single column stack, all streams share the height
    (great for portrait monitors)
  - `Max rows = 1` → single horizontal strip, all streams share the width
    (great for a thumbnail row at the top of a wide monitor)
  - Both Auto → picks the cols×rows combo whose cell aspect is closest to 16:9
- **Hardware-accelerated video** — each cell is composited as its own GPU layer
  (`transform: translateZ(0)`, `contain: layout paint size`, `disableRemotePlayback`)
  so a dense grid of HLS streams stays smooth even at 4K viewport sizes.
- **Share to local network** (optional) — enable in Options to surface a button
  in the player header with step-by-step instructions for casting / mirroring
  the player tab to another LAN device (Chromecast, AirPlay, Miracast, KDE
  Connect). Chrome extensions are sandboxed and cannot bind a server directly,
  so the player guides you to Chrome’s built-in Cast feature instead.
- **Drag-and-drop** stream reordering
- **Per-stream quality and audio-track selectors**
- **Inactivity detection** with configurable auto-retry; reload always re-fetches
  the freshest URL (and a fresh auth token) from the original source tab
- **Layout import/export** with clipboard support
- **Session persistence** — layout survives page reload

## Development

### Setup

```bash
npm install
```

### Available Scripts

```bash
npm test          # Run Jest tests
npm run lint      # Check code style with ESLint
npm run lint:fix  # Auto-fix lint issues
npm run build     # Run tests + build production extension
```

### Project Structure

- `background.js` – Service worker handling playlist capture and messaging
- `content.js` – Content script injected into pages
- `player.js` – Multi-stream HLS player logic
- `options.html/js` – Extension settings page
- `__tests__/` – Jest test suite

## Building the Extension

To create a production-ready build:

```bash
npm run build
```

This command will:

1. Run all tests (`npm test`)
2. Only proceed if tests pass
3. Create a clean `dist/` folder with only the files needed by Chrome
4. Generate `universal-hls-multi-stream-player.zip` ready for upload

### Manual Build Steps

If you prefer to build manually:

```bash
# 1. Run tests
npm test

# 2. Create dist folder and copy required files
mkdir -p dist
cp manifest.json background.js content.js player.html player.js options.html options.js hls.min.js dist/

# 3. Create zip for Chrome Web Store
cd dist && zip -r ../universal-hls-multi-stream-player.zip . && cd ..
```

### Loading the Extension

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **"Load unpacked"** and select the `dist/` folder

## Credits

This project uses [hls.js](https://github.com/video-dev/hls.js) for HLS playback.

