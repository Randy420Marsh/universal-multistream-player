# Universal HLS Multi-Stream Player

A Chrome extension for playing multiple HLS (.m3u8) streams simultaneously in a customizable grid layout.

## Features

- Capture HLS playlists from any website
- Play multiple streams side-by-side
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
```

### Project Structure

- `background.js` – Service worker handling playlist capture and messaging
- `content.js` – Content script injected into pages
- `player.js` – Multi-stream HLS player logic
- `options.html/js` – Extension settings page
- `__tests__/` – Jest test suite

## Credits

This project uses [hls.js](https://github.com/video-dev/hls.js) for HLS playback.

