const express = require('express');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// Required for SharedArrayBuffer / @ffmpeg/ffmpeg in the browser
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  next();
});

// Serve @ffmpeg/ffmpeg, @ffmpeg/util, and @ffmpeg/core from same-origin
app.use('/vendor/ffmpeg', express.static(path.join(__dirname, 'node_modules/@ffmpeg/ffmpeg/dist/esm'), { maxAge: '7d' }));
app.use('/vendor/util', express.static(path.join(__dirname, 'node_modules/@ffmpeg/util/dist/esm'), { maxAge: '7d' }));
app.use('/vendor/core', express.static(path.join(__dirname, 'node_modules/@ffmpeg/core/dist/esm'), { maxAge: '7d' }));

app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: 0,
  etag: true,
}));

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const POT_PROVIDER_URL = process.env.POT_PROVIDER_URL || 'http://127.0.0.1:4416';
const COOKIES_PATH = path.join(os.tmpdir(), 'youaudio-yt-cookies.txt');

/**
 * Prepares an optional Netscape cookies file from YT_COOKIES or YT_COOKIES_BASE64 env vars.
 */
function getCookiesFilePath() {
  const raw = process.env.YT_COOKIES;
  const b64 = process.env.YT_COOKIES_BASE64;
  if (!raw && !b64) return null;

  try {
    const decoded = raw || Buffer.from(b64, 'base64').toString('utf8');
    const lines = decoded
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return trimmed;
        if (trimmed.includes('\t')) return trimmed;
        const parts = trimmed.split(/\s+/);
        return parts.length >= 7 ? parts.slice(0, 6).concat(parts.slice(6).join(' ')).join('\t') : trimmed;
      });
    const normalized = lines.join('\n').trim();
    if (!normalized) return null;
    fs.writeFileSync(COOKIES_PATH, `${normalized}\n`, 'utf8');
    return COOKIES_PATH;
  } catch (err) {
    console.error('[cookies] Failed to write cookies file:', err.message);
    return null;
  }
}

function buildYtDlpBaseArgs() {
  const cookiesFile = getCookiesFilePath();
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--socket-timeout',
    '15',
    '--js-runtimes',
    'node',
  ];

  if (cookiesFile) {
    args.push('--extractor-args', 'youtube:player_client=tv,web,mweb', '--cookies', cookiesFile);
  }

  return args;
}

function formatYtDlpError(rawMessage, fallbackMessage) {
  const msg = String(rawMessage || '');
  if (/not a bot|confirm you.?re not a bot|sign in to confirm/i.test(msg)) {
    return 'YouTube temporarily challenged this server IP. Please retry in a few seconds.';
  }
  if (/private video|members-only|unavailable/i.test(msg)) {
    return 'This YouTube video is private, members-only, or unavailable.';
  }
  const lines = msg
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLine = [...lines].reverse().find((line) => line.startsWith('ERROR:')) || lines[lines.length - 1];
  if (errorLine) {
    return `${fallbackMessage} (${errorLine.replace(/^ERROR:\s*/, '').slice(0, 180)})`;
  }
  return fallbackMessage;
}

function parseYouTubeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) return null;

  let parsed;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  let videoId = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const firstSegment = parsed.pathname.split('/').filter(Boolean)[0];
    if (firstSegment && VIDEO_ID_REGEX.test(firstSegment)) {
      videoId = firstSegment;
    }
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam && VIDEO_ID_REGEX.test(vParam)) {
      videoId = vParam;
    } else {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1] && VIDEO_ID_REGEX.test(parts[1])) {
        videoId = parts[1];
      }
    }
  }

  if (!videoId) return null;

  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Audio';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function sanitizeFilename(title, fallbackId) {
  const cleaned = String(title || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || `youaudio-${fallbackId}`;
}

async function fetchFastVideoInfo(canonicalUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const [oembedRes, pageRes] = await Promise.allSettled([
      fetch(oembedUrl, { signal: controller.signal }),
      fetch(canonicalUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      }),
    ]);

    if (oembedRes.status !== 'fulfilled' || !oembedRes.value.ok) {
      return null;
    }

    const oembed = await oembedRes.value.json();
    let duration = 0;

    if (pageRes.status === 'fulfilled' && pageRes.value.ok) {
      const html = await pageRes.value.text();
      if (/"isLiveContent":true/i.test(html) && /"isLive":true/i.test(html)) {
        throw new Error('LIVE_STREAM');
      }
      const match = html.match(/"lengthSeconds":"(\d+)"/);
      if (match) {
        duration = Number(match[1]);
      }
    }

    return {
      title: oembed.title || 'YouTube Audio',
      channel: oembed.author_name || 'YouTube Creator',
      duration,
    };
  } finally {
    clearTimeout(timer);
  }
}

function runYtDlpFastPrint(canonicalUrl) {
  return new Promise((resolve, reject) => {
    const args = [
      ...buildYtDlpBaseArgs(),
      '--skip-download',
      '--print',
      '%(title)s\t%(channel)s\t%(duration)s\t%(is_live)s',
      canonicalUrl,
    ];

    execFile('yt-dlp', args, { timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || 'Failed to fetch video info').trim()));
        return;
      }
      const [title, channel, durationRaw, isLiveRaw] = stdout.trim().split('\t');
      if (isLiveRaw === 'True') {
        reject(new Error('LIVE_STREAM'));
        return;
      }
      resolve({
        title: title || 'YouTube Audio',
        channel: channel || 'YouTube Creator',
        duration: Number(durationRaw) || 0,
      });
    });
  });
}

app.get('/api/health', async (_req, res) => {
  let potAlive = false;
  try {
    const r = await fetch(`${POT_PROVIDER_URL}/ping`, { signal: AbortSignal.timeout(1500) });
    potAlive = r.ok;
  } catch {
    potAlive = false;
  }
  res.json({
    status: 'ok',
    service: 'YouAudio',
    potProvider: POT_PROVIDER_URL,
    potAlive,
    hasCookies: Boolean(getCookiesFilePath()),
  });
});

app.get('/api/thumb', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!VIDEO_ID_REGEX.test(id)) {
    return res.status(400).end('Invalid video ID');
  }

  try {
    const imgRes = await fetch(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`);
    if (!imgRes.ok) {
      return res.status(404).end('Thumbnail not found');
    }
    const buf = Buffer.from(await imgRes.arrayBuffer());
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch {
    res.status(502).end('Failed to fetch thumbnail');
  }
});

app.post('/api/info', async (req, res) => {
  const parsed = parseYouTubeUrl(req.body?.url);
  if (!parsed) {
    return res.status(400).json({
      error: 'Please enter a valid YouTube video URL (youtube.com or youtu.be).',
    });
  }

  try {
    let info = await fetchFastVideoInfo(parsed.canonicalUrl);
    if (!info) {
      info = await runYtDlpFastPrint(parsed.canonicalUrl);
    }

    return res.json({
      id: parsed.videoId,
      url: parsed.canonicalUrl,
      title: info.title,
      channel: info.channel,
      duration: info.duration,
      durationText: formatDuration(info.duration),
      thumbnail: `/api/thumb?id=${parsed.videoId}`,
      formats: [
        {
          id: 'mp3',
          label: 'MP3 Audio',
          ext: 'mp3',
          quality: '192 kbps',
          description: 'Converted in your browser via WebAssembly',
        },
        {
          id: 'mp4',
          label: 'MP4 Audio',
          ext: 'm4a',
          quality: 'Original AAC',
          description: 'Direct crisp MPEG-4 audio (M4A) stream',
        },
      ],
    });
  } catch (err) {
    if (err.message === 'LIVE_STREAM') {
      return res.status(400).json({
        error: 'Live streams cannot be converted. Please use a standard YouTube video URL.',
      });
    }
    console.error('[/api/info error]', err.message);
    return res.status(502).json({
      error: formatYtDlpError(
        err.message,
        'Could not fetch this YouTube video. Please check the URL or try another video.'
      ),
      details: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
});

// Direct raw M4A audio stream from yt-dlp stdout -> HTTP response (Zero Server FFmpeg & Zero Disk I/O)
app.get('/api/download', (req, res) => {
  const parsed = parseYouTubeUrl(req.query.url);
  const mode = String(req.query.mode || 'attachment').toLowerCase();

  if (!parsed) {
    return res.status(400).json({ error: 'Invalid YouTube URL.' });
  }

  const baseName = sanitizeFilename(req.query.title, parsed.videoId);
  const downloadName = `${baseName}.m4a`;
  const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_') || `youaudio-${parsed.videoId}.m4a`;

  const ytdlpArgs = [
    ...buildYtDlpBaseArgs(),
    '-f',
    'bestaudio[ext=m4a]/bestaudio/best',
    '-o',
    '-',
    parsed.canonicalUrl,
  ];

  const ytdlp = spawn('yt-dlp', ytdlpArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let headersSent = false;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (!ytdlp.killed) ytdlp.kill('SIGTERM');
  };

  ytdlp.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  ytdlp.stdout.once('data', (firstChunk) => {
    if (closed) return;
    headersSent = true;

    const headers = {
      'Content-Type': 'audio/mp4',
      'Cache-Control': 'no-store',
    };

    if (mode !== 'raw') {
      headers['Content-Disposition'] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
    }

    res.writeHead(200, headers);
    res.write(firstChunk);
    ytdlp.stdout.pipe(res);
  });

  ytdlp.on('error', (err) => {
    cleanup();
    console.error('[/api/download error]', err.message);
    if (!headersSent && !res.headersSent) {
      res.status(502).json({ error: formatYtDlpError(err.message, 'Audio stream failed. Please try again.') });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  ytdlp.on('close', (code) => {
    if (code !== 0 && !headersSent) {
      console.error('[/api/download error]', stderr);
      if (!res.headersSent) {
        res.status(502).json({
          error: formatYtDlpError(stderr || `yt-dlp exited with code ${code}`, 'Audio stream failed. Please try again.'),
        });
      }
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  res.on('close', cleanup);
});

app.listen(PORT, () => {
  console.log(`YouAudio server running at http://localhost:${PORT}`);
});
