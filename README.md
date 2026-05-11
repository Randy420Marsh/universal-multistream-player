# Universal HLS Multi-Stream Player

A Chrome extension for playing multiple HLS (.m3u8) streams simultaneously in a customizable grid layout.

## Features

- Capture HLS playlists from any website
- Play multiple streams side-by-side in **one tab** (default)
- Configurable grid layout and retry behavior
- Title scrolling on hover
- Import/export stream layouts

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

