const express = require('express');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: process.env.NODE_ENV === 'production' ? '1d' : 0,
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
        // Convert space-separated Netscape cookie lines (e.g. from web textareas) to tab-separated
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
    '--js-runtimes',
    'node',
    '--extractor-args',
    cookiesFile
      ? 'youtube:player_client=tv,web,mweb'
      : 'youtube:player_client=android_vr,tv,web',
  ];

  if (cookiesFile) {
    args.push('--cookies', cookiesFile);
  }

  return args;
}

function formatYtDlpError(rawMessage, fallbackMessage) {
  const msg = String(rawMessage || '');
  if (/not a bot|confirm you.?re not a bot|sign in to confirm/i.test(msg)) {
    return 'YouTube blocked this cloud server IP (bot check). Add YT_COOKIES in your hosting environment variables to bypass it.';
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

/**
 * Extracts and normalizes a YouTube video URL to a canonical watch URL.
 * Returns null if the URL is not a valid YouTube video URL.
 */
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
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Live / Unknown';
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

function runYtDlpJson(canonicalUrl) {
  return new Promise((resolve, reject) => {
    const args = [
      ...buildYtDlpBaseArgs(),
      '--dump-single-json',
      '--skip-download',
      canonicalUrl,
    ];

    execFile('yt-dlp', args, { timeout: 45000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const message = (stderr || err.message || 'Failed to fetch video info').trim();
        reject(new Error(message));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('Invalid metadata returned by extractor.'));
      }
    });
  });
}

function runYtDlpDownload(canonicalUrl, format, outputTemplate) {
  return new Promise((resolve, reject) => {
    const isMp3 = format === 'mp3';
    const args = [
      ...buildYtDlpBaseArgs(),
      '--no-part',
      ...(isMp3 ? [] : ['-f', 'bestaudio[ext=m4a]/bestaudio']),
      '-x',
      '--audio-format',
      isMp3 ? 'mp3' : 'm4a',
      '--audio-quality',
      '0',
      '-o',
      outputTemplate,
      canonicalUrl,
    ];

    const child = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`));
      }
    });
  });
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'YouAudio' });
});

app.post('/api/info', async (req, res) => {
  const parsed = parseYouTubeUrl(req.body?.url);
  if (!parsed) {
    return res.status(400).json({
      error: 'Please enter a valid YouTube video URL (youtube.com or youtu.be).',
    });
  }

  try {
    const info = await runYtDlpJson(parsed.canonicalUrl);
    if (info.is_live) {
      return res.status(400).json({
        error: 'Live streams cannot be converted. Please use a standard YouTube video URL.',
      });
    }

    const thumbnail =
      info.thumbnail ||
      `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg`;

    return res.json({
      id: parsed.videoId,
      url: parsed.canonicalUrl,
      title: info.title || 'YouTube Audio',
      channel: info.channel || info.uploader || 'YouTube Creator',
      duration: info.duration || 0,
      durationText: formatDuration(info.duration),
      thumbnail,
      formats: [
        {
          id: 'mp3',
          label: 'MP3 Audio',
          ext: 'mp3',
          quality: '320 kbps',
          description: 'Universal MP3 audio compatible with all devices',
        },
        {
          id: 'mp4',
          label: 'MP4 Audio',
          ext: 'm4a',
          quality: 'High AAC',
          description: 'Crisp MPEG-4 audio (M4A) with smaller file size',
        },
      ],
    });
  } catch (err) {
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

app.get('/api/download', async (req, res) => {
  const parsed = parseYouTubeUrl(req.query.url);
  const format = String(req.query.format || '').toLowerCase();

  if (!parsed) {
    return res.status(400).json({ error: 'Invalid YouTube URL.' });
  }
  if (format !== 'mp3' && format !== 'mp4') {
    return res.status(400).json({ error: 'Invalid format. Only mp3 and mp4 audio are supported.' });
  }

  const tmpDir = path.join(os.tmpdir(), `youaudio-${crypto.randomUUID()}`);
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  };

  try {
    await fsp.mkdir(tmpDir, { recursive: true });
    const outputTemplate = path.join(tmpDir, 'audio.%(ext)s');

    await runYtDlpDownload(parsed.canonicalUrl, format, outputTemplate);

    const files = await fsp.readdir(tmpDir);
    const targetExt = format === 'mp3' ? '.mp3' : '.m4a';
    const audioFile = files.find((f) => f.toLowerCase().endsWith(targetExt)) || files[0];

    if (!audioFile) {
      await cleanup();
      return res.status(500).json({ error: 'Audio conversion failed. No output file generated.' });
    }

    const filePath = path.join(tmpDir, audioFile);
    const stat = await fsp.stat(filePath);
    const baseName = sanitizeFilename(req.query.title, parsed.videoId);
    const downloadName = `${baseName}${targetExt}`;
    const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_') || `youaudio-${parsed.videoId}${targetExt}`;

    res.setHeader('Content-Type', format === 'mp3' ? 'audio/mpeg' : 'audio/mp4');
    res.setHeader('Content-Length', stat.size);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    res.setHeader('Cache-Control', 'no-store');

    res.on('finish', cleanup);
    res.on('close', cleanup);

    const stream = fs.createReadStream(filePath);
    stream.on('error', async () => {
      await cleanup();
      if (!res.headersSent) {
        res.status(500).end('Failed to stream audio file.');
      }
    });
    stream.pipe(res);
  } catch (err) {
    await cleanup();
    console.error('[/api/download error]', err.message);
    if (!res.headersSent) {
      return res.status(502).json({
        error: formatYtDlpError(err.message, 'Audio conversion failed. Please try again.'),
        details: process.env.NODE_ENV === 'development' ? err.message : undefined,
      });
    }
  }
});

app.listen(PORT, () => {
  console.log(`YouAudio server running at http://localhost:${PORT}`);
});
