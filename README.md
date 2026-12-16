# YouAudio — Free YouTube Audio Downloader (MP3 & MP4 Audio)

[![License: MIT](https://img.shields.io/badge/License-MIT-red.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![yt-dlp](https://img.shields.io/badge/Powered%20by-yt--dlp-FF0000)](https://github.com/yt-dlp/yt-dlp)

**YouAudio** is a fast, clean, and **free YouTube audio downloader** built with Node.js, Express, `yt-dlp`, and `ffmpeg`. Paste any YouTube video URL, click **Convert**, and download audio in **2 simple formats**: **MP3** or **MP4 Audio (M4A)**.

No clutter, no pop-ups, no confusing quality matrices — just a straightforward **YouTube audio download** experience in a clean YouTube-inspired light/dark interface.

---

## Features

- **Simple 2-Step Workflow**: Paste YouTube URL -> Click **Convert** -> Download **MP3** or **MP4 Audio**.
- **Strictly 2 Clean Formats**:
  - **MP3 Audio** (`320 kbps` high-quality universal audio)
  - **MP4 Audio** (`M4A / AAC` crisp audio with smaller file size)
- **YouTube-Inspired UI**: Clean, distraction-free interface with automatic + manual Light/Dark mode toggle.
- **Supports All YouTube Links**: `youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/shorts/...`, and `music.youtube.com`.
- **SEO & Accessibility Ready**: Semantic HTML5, Open Graph & Twitter meta tags, JSON-LD (`WebApplication` + `FAQPage`), `robots.txt`, and `sitemap.xml`.
- **Safe Temporary File Handling**: Extracts into isolated per-request temp folders and cleans up automatically after streaming.

---

## Prerequisites

Make sure the following are installed and available on your system `PATH`:

- [Node.js](https://nodejs.org/) (v18+ or v20+ recommended)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp)
- [FFmpeg](https://ffmpeg.org/)

---

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/Aryan1274/youaudio.git
cd youaudio

# 2. Install dependencies
npm install

# 3. Start the server
npm start
```

Open `http://localhost:3000` in your browser.

For development with auto-reload:

```bash
npm run dev
```

---

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check (`{ "status": "ok", "service": "YouAudio" }`) |
| `POST` | `/api/info` | Accepts `{ "url": "..." }` and returns video title, channel, duration, thumbnail, and MP3/MP4 audio options |
| `GET` | `/api/download` | Streams the converted audio (`?url=...&format=mp3\|mp4&title=...`) as an attachment |

---

## Project Structure

```text
youaudio/
├── public/
│   ├── index.html       # SEO-optimized semantic HTML + JSON-LD structured data
│   ├── styles.css       # YouTube-themed light/dark responsive styles
│   ├── app.js           # Client-side validation, Convert flow & download feedback
│   ├── favicon.svg      # YouAudio SVG icon
│   ├── robots.txt       # Search engine crawl rules
│   └── sitemap.xml      # XML sitemap
├── server.js            # Express server + yt-dlp/ffmpeg extraction & streaming
├── package.json
├── LICENSE              # MIT License
└── README.md
```

---

## GitHub Search Optimization (Recommended Repo Settings)

To help **YouAudio** rank higher in GitHub search results for `youtube audio downloader`, `youtube audio download`, and `youtube audio downloader free`, set these in your GitHub repository **About** settings:

- **Description**: `Free YouTube Audio Downloader (MP3 & MP4 Audio) — Paste a YouTube URL, click Convert, and download clean MP3 or M4A audio in seconds.`
- **Topics**:
  `youtube-audio-downloader`, `youtube-audio-download`, `youtube-audio-downloader-free`, `youtube-to-mp3`, `youtube-to-m4a`, `youtube-to-mp4`, `yt-dlp`, `nodejs`, `express`, `audio-downloader`

---

## License

Licensed under the [MIT License](./LICENSE).

> **Disclaimer**: YouAudio is intended for personal and educational use, such as downloading royalty-free audio or content you own/have permission to save. Please respect YouTube's Terms of Service and copyright laws.
