# M3U8 Downloader

A small hosted web app that accepts separate audio and video `m3u8` URLs, downloads the playlist assets in the browser, and merges them into a downloadable `.mp4` with `ffmpeg.wasm`.

## What It Does

- Accepts one audio playlist URL and one video playlist URL
- Downloads HLS playlists and segment files in the browser
- Muxes them into an `.mp4` file locally on the client
- Triggers a normal browser download when the output is ready

## Requirements

- A modern Chromium, Firefox, or Safari browser with enough memory for the selected media
- Source playlists and all referenced segments must be reachable from the browser
- The remote host must allow browser access with CORS

If terminal `ffmpeg` works but this app fails immediately in the browser, CORS is the most likely reason.

## Local Development

Install dependencies:

```bash
pnpm install
```

Start the dev server:

```bash
pnpm dev
```

Create a production build:

```bash
pnpm build
```

Preview the production build locally:

```bash
pnpm preview
```

## Deploy

This project is a static Vite app, so it can be deployed to:

- Vercel
- Netlify
- GitHub Pages
- Cloudflare Pages
- Any static hosting service that can serve the `dist/` directory

Typical deployment flow:

1. Build the app with `pnpm build`
2. Upload the generated `dist/` directory, or connect the repo directly to your hosting provider
3. Use `pnpm build` as the build command and `dist` as the output directory

### GitHub Pages

This repository now includes a GitHub Actions workflow at [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml).

To publish it:

1. Push the repository to GitHub.
2. In the GitHub repository, open `Settings` -> `Pages`.
3. Under `Build and deployment`, choose `GitHub Actions`.
4. Push to the `master` branch, or run the workflow manually from the `Actions` tab.

The Vite config detects the GitHub repository name during Actions builds and automatically uses the correct base path for Pages project URLs such as `https://username.github.io/downloader-m3u8/`.

If you later rename the repository, the workflow will still work because the base path is derived from the active GitHub repository name at build time.

## Known Limitations

- Very large playlists may consume significant browser memory and CPU
- Some `m3u8` sources use nested master playlists that may not resolve the way you expect
- DRM-protected or otherwise encrypted media is not supported by this simple client-only app
- Some HLS combinations cannot be stream-copied cleanly into MP4 and may fail in `ffmpeg`

## Troubleshooting

### Browser says it cannot fetch a playlist or segment

The source likely blocks browser access with CORS, requires cookies, or requires request headers that the app does not provide.

### The app downloads data but MP4 creation fails

Possible causes:

- the provided playlists do not contain compatible audio/video streams
- the playlists point to encrypted assets
- the stream format requires transcoding instead of direct muxing

### The browser becomes slow

The merge is happening on the client side, so large videos can use a lot of CPU, RAM, and disk-backed browser storage.
