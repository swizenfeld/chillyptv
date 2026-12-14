# ❄ ChillyPTV

A modern IPTV player for **Xtream Codes** accounts and **M3U/XMLTV** playlists. It covers what you expect from players like IPTV Smarters Pro (live TV, movies, series, EPG, catch-up, multi-screen, parental control) and adds a lot on top.

It runs as an installable web app (PWA) backed by a small Node server, so it works on desktops, laptops, tablets, phones and TV browsers from a single deployment.

<p align="center"><img src="docs/screenshots/home.png" width="49%"> <img src="docs/screenshots/live.png" width="49%"></p>
<p align="center"><img src="docs/screenshots/guide.png" width="49%"> <img src="docs/screenshots/multiview.png" width="49%"></p>
<p align="center"><img src="docs/screenshots/player.png" width="74%"> <img src="docs/screenshots/mobile.png" width="22%"></p>

## Features

**The essentials**
- Log in with Xtream Codes (server / user / password), an M3U URL, or an uploaded M3U file. Pasting a `get.php` link fills in the Xtream fields automatically.
- Multiple users: several Xtream logins or M3U playlists on one device, each with its own channels, favourites and history. The Users screen (sidebar → Users) shows each account's status (active or expired, days left, connections), switches, edits and deletes users, and can be shown whenever the app opens.
- Live TV with categories, channel numbers, logos, now-playing info and progress bars.
- Movies and series with posters, ratings, plot, cast, trailers, seasons and episodes.
- EPG from the provider's XMLTV (gzip supported) or the Xtream API, plus a custom XMLTV override per playlist.
- TV catch-up and timeshift (Xtream `timeshift`, plus M3U `catchup="default|append|shift|flussonic|xc"` with `catchup-source` templates).
- Favourites, recently watched, account info (expiry, connections), parental PIN.

**What ChillyPTV adds**
| | |
|---|---|
| **Smart playback engine** | hls.js, mpegts.js, native and server remux behind one player. Falls back automatically (HLS → TS → remux), reconnects live streams with back-off, and has a stall watchdog. |
| **Plays "unplayable" files** | MKV/AVI and AC3/EAC3/DTS audio are remuxed on the fly by ffmpeg (audio → AAC, optional H.264 transcode). Silent playback (unsupported audio) is detected and fixed automatically. |
| **Server-side recordings** | Record now, or schedule from the guide. Recordings run on the server (they continue when the browser is closed) and are converted to seekable MP4 for playback or download. |
| **Sports today** | A Live TV category listing today's football across 46 competitions (England, Spain, Italy and the rest of Europe; Champions, Europa and Conference League; World Cup, Club World Cup, Euro, Nations League, Copa América and qualifiers; Argentina's leagues and cups, Libertadores, Sudamericana; MLS and Liga MX) with kick-off times, live scores and the channels in *your* guide that show each match. Fixtures come from ESPN's public scoreboards via your server; without it, matches are detected from guide titles. Competitions are chosen by region and group in Settings → Sports. |
| **Best feed & automatic backup** | Feeds of the same match are ranked by your commentary language and quality (4K/FHD/HD, raw/backup feeds) read from channel names. If the stream you're watching dies, the player switches to the next feed by itself; "Feeds" in the player lists them all. |
| **Follow your teams** | Star a team on any match card: its matches are pinned in Sports today and on Home, with a kick-off alert and a one-click Watch. |
| **Guide fixes** | Channels are matched to the guide by cleaned names ("LAT\| ESPN 2 FHD" → "ESPN 2"); a per-channel *Fix guide* picker links any channel by hand or borrows another channel's guide; extra XMLTV sources fill gaps, with coverage shown in Settings. |
| **Multi-View** | Up to 9 channels at once (1, 2, 3, 2×2, 1+3, 3×3) with one-click audio focus. |
| **Full TV guide grid** | Virtualised EPG grid across days, with a now-line and actions: watch, *start from the beginning*, catch-up, reminders, recordings. |
| **Search everything** | Fuzzy, typo-tolerant search across channels, movies, series **and the TV guide**, so you can find where a show or match is on. |
| **Reminders** | In-app and desktop notifications with a one-click "Watch" button. |
| **Continue watching** | Resumes movies and episodes, autoplays the next episode with a countdown, tracks per-episode progress. |
| **Live rewind** | Pause and rewind live HLS within the provider's DVR window, then jump back to live. |
| **TV-remote friendly** | Channel up/down, number zapping, previous channel, channel list overlay, and full keyboard control. |
| **Power-user player** | Audio, subtitle and quality tracks; aspect modes (fit/zoom/stretch/16:9/4:3); speed; sleep timer; PiP; live stream statistics; copy URL, open in VLC, or export as `.m3u`. |
| **Category manager** | Hide categories you never watch, and PIN-lock any category (adult categories are locked automatically). |
| **Sync & backup** | Optional sync of playlists, favourites, history and settings between devices through your own server, plus JSON export and import. |
| **Provider quirks handled** | Per-playlist User-Agent, `#EXTVLCOPT`, Kodi `|User-Agent=` headers, redirecting panels, EPG time shift, provider timezones for timeshift. |
| **Themes** | Neutral dark, OLED black and light themes set in Geist, with cinema-red as the signature accent (gold, signal green, ice, violet and platinum available). Responsive down to phone size. |

## Quick start

```bash
npm install
npm run build
npm start               # → http://localhost:8787
```

Or with Docker (ffmpeg included):

```bash
docker compose up -d    # → http://localhost:8787
```

### Development

```bash
npm run dev             # backend on :8787 + Vite on :5173 (with /api proxy)
npm run mock            # optional fake provider on :8788 (user demo / pass demo)
```

The mock provider generates real test streams with ffmpeg: about 230 live channels (HLS and TS), movies (MP4 and an MKV with AC3 audio), series, XMLTV, catch-up and an M3U export. You can develop and test without a real subscription.

`MOCK_SCALE=1 npm run mock` grows it to a big provider's size (15,000 channels in 250 categories, 20,000 films, 4,000 series) for checking how the app copes, e.g. in Chromium with the CPU throttled to a Fire TV stick's speed.

## Fire TV / Android app

The same app runs on Fire TV sticks (Fire OS) and Android TV boxes **without the ChillyPTV server**.
The Android app talks to the provider directly. A native player (ExoPlayer) handles HLS, MPEG-TS, MP4 and MKV, Dolby audio, and every subtitle type. Audio the device can't decode itself (MP2, common on Latin American sports feeds; DTS; TrueHD; Dolby on boxes without it) is decoded in software with FFmpeg.
The remote controls everything.

### Install on a Fire TV Stick

1. Turn on installing from unknown sources: **Settings → My Fire TV → Developer options → Install unknown apps → Downloader → On**.
   If Developer options is missing, open **Settings → My Fire TV → About** and click the device name seven times.
2. Install the **Downloader** app from the Amazon Appstore.
3. In Downloader, open `https://github.com/swizenfeld/chillyptv/releases/download/firestick-latest/ChillyPTV.apk` and install it.
4. ChillyPTV appears under **Apps**. Newer builds install over the old one through the same link.

### Remote

| Where | Key | Does |
|---|---|---|
| Anywhere | Arrows / OK | move and open |
| Anywhere | Back | closes a dialog or menu, else goes back; leaves the app from Home |
| Live TV player | Up / Down (or Channel +/−) | changes channel |
| Live TV player | OK | shows the controls |
| Movies and episodes | Left / Right | skip 10 s back / 30 s ahead |
| Movies and episodes | OK | shows the controls, with audio and subtitle choices |

These need the server, so they aren't in the app: recordings, Multi-View, and the preview video in the channel list.
Only one stream plays at a time, which suits one-connection plans.

### Building it

The [Fire TV APK workflow](.github/workflows/firetv-apk.yml) builds the APK on every push and publishes it to the `firestick-latest` release.

To build it yourself you need JDK 21 and the Android SDK (platform 36). Then:

```bash
npm run build && npx cap sync android && (cd android && ./gradlew assembleDebug)
# → android/app/build/outputs/apk/debug/app-debug.apk
```

The launch screen's logo is drawn in `design/` (`chillyptv-mark.svg`, `splash.html`); after changing it, `node design/render-splash.cjs` renders the Android images for every screen density.

## Why there is a server

Browsers cannot talk to most IPTV providers directly: providers serve plain `http://` without CORS headers, and some require a specific User-Agent. The bundled server (zero runtime dependencies, Node ≥ 20) provides:

| Endpoint | Purpose |
|---|---|
| `GET /api/proxy?url=` | Streaming proxy with HLS manifest rewriting, Range support, redirects and custom User-Agent/Referer. |
| `GET /api/remux?url=&start=` | ffmpeg remux/transcode to MPEG-TS (H.264/AAC) for MKV, AVI, HEVC and AC3. |
| `GET /api/epg?url=` | Streams and parses huge XMLTV files server-side, with caching and gzip. The browser receives compact JSON. |
| `/api/recordings` | Recording scheduler (ffmpeg). |
| `/api/state/:key` | Small key/value store for cross-device sync. |
| `GET /api/sports/fixtures?leagues=` | Today's football fixtures, scores and broadcasters (ESPN public scoreboards, cached). |

Without the server (for example as a static site) the app still works for providers that send CORS headers.

### Configuration (environment variables)

| Variable | Default | |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `CHILLY_PASSWORD` | – | Protects UI and API with HTTP Basic auth |
| `CHILLY_DATA_DIR` | `./data` | Recordings, sync state |
| `CHILLY_USER_AGENT` | desktop Chrome | Default upstream User-Agent |
| `CHILLY_BLOCK_PRIVATE` | – | `1` blocks proxying to private/LAN addresses |
| `CHILLY_EPG_TTL_MIN` | `180` | Server EPG cache lifetime |
| `CHILLY_FFMPEG` | `ffmpeg` | Path to ffmpeg |
| `CHILLY_FIXTURES_BASE` | ESPN soccer API | Alternative fixtures source (ESPN-compatible), e.g. the mock in tests |

> **Security note:** the proxy will fetch any URL it is given. Don't expose the server to the internet without `CHILLY_PASSWORD` (or a reverse proxy with auth).

## Keyboard shortcuts

| Key | Action |
|---|---|
| Space / K | Play / pause |
| ↑ ↓, PgUp PgDn | Channel up / down |
| 0–9 | Jump to channel number |
| Backspace / B | Previous channel |
| C / Enter | Channel list overlay |
| ← → / J L | Seek 10 s / 30 s (rewind live) |
| F, M, P | Fullscreen, mute, picture-in-picture |
| I, S | Programme info, stream statistics |
| N | Next episode |
| Esc | Close player |

## Testing

```bash
npm test                         # unit tests (parsers, catch-up, search, proxy, engine planning)
npm run build && npm run test:e2e   # end-to-end: mock provider + server + Chromium (Playwright)
```

The e2e suite runs 33 scenarios, including Xtream login, HLS and MPEG-TS live playback, zapping, number zap, guide, reminders, catch-up, movies with resume, MKV auto-remux, a live channel with Dolby (AC-3) sound, series autoplay, search, multi-view, parental lock, server recording, M3U file playlists, several users, remote-control navigation, the mobile layout, Sports today, backup-feed failover and guide fixes. Screenshots are saved to `test-results/`.

### Provider diagnostic

To check how ChillyPTV handles a real provider, run:

```bash
npm run diagnose -- --server http://host:port --user NAME --pass SECRET
npm run diagnose -- --m3u "https://host/get.php?..."   # M3U playlists
npm run diagnose                                        # asks for the details
```

The command logs in with the same parsing and matching code the app uses. It reports:

- account status and playlist size
- how channel names encode region, quality and language
- duplicate feeds
- guide download size and coverage, plus the categories with no guide
- today's football matches and the channels found for each
- audio and subtitle tracks in a sample of movies and episodes (24 movies and 8 episodes by default, read with ffprobe if it's installed)
- a one-channel stream check
- timings for each step

The report is printed and also saved to `chillyptv-diagnose.md`. The username, password, server address and stream links are removed from it.

Options:

- `--epg URL` adds a guide source
- `--leagues eng.1,esp.1` limits which competitions are checked
- `--no-stream` skips the stream check
- `--movies N` / `--episodes N` set how many files are checked for tracks, and `--no-media` skips that check
- `--ua` sets the User-Agent

## Project layout

```
server/   Node backend (proxy, remux, EPG, recordings, sync, static hosting)
shared/   M3U + XMLTV parsers (used by server and browser)
src/      React app
  lib/      Xtream client, M3U → catalog, catch-up URLs, search, API client
  store/    zustand stores (profiles, catalog, EPG, library, settings)
  player/   PlaybackEngine + VideoPlayer UI
  pages/    Home, Live TV, Movies, Series, Guide, Catch-up, Multi-View, Search, …
mock/     Mock Xtream provider for dev/e2e
tests/    unit (vitest) and e2e (Playwright)
```

## Legal

ChillyPTV is a player. It does not provide any channels or content. Use it only with playlists and subscriptions you are legally entitled to use.
