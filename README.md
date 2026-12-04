# Punjab Live TV

A responsive React/Vite channel-discovery web app for Punjabi, Hindi and English audiences.

## Features
- Famelack public TV metadata directory sync
- Search, language and category filters
- 4K/UHD-labelled filter (metadata label only; it does not verify a stream's actual resolution)
- Channel details and responsive mobile/desktop layout
- Manual refresh and 24-hour refresh while the app remains open

## Run locally
```bash
npm install
npm run dev
```

Create a production build with `npm run build`.

## Data source and rights
Channel metadata is requested from the Famelack public dataset:
https://github.com/famelack/famelack-data

This app is a directory/browser prototype. A dataset entry does not guarantee a working stream or grant rights to rebroadcast it. Use streams, logos and trademarks only where you have permission. No paid or restricted channel access is provided.

## Current limitations
- The current prototype is a web app, not an Android APK.
- The 4K filter uses dataset metadata text only; actual 4K playback needs an authorized 2160p source and a compatible player.
- Admin tools are a placeholder; shared channel management needs a secure backend and authentication.
