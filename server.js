const express = require('express');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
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
const COOKIES_PATH = path.join(os.tmpdir(), 'youaudio-yt-cookies.txt');
const CACHE_ROOT = path.join(os.tmpdir(), 'youaudio-cache');
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ITEMS = 8;

// Map<videoId, { dir, mp3Path, mp4Path, createdAt }>
const preparedCache = new Map();
// Map<videoId, { promise, listeners: Set<fn>, lastEvent }>
const inFlightPrepares = new Map();

function cleanupOldCache() {
  const now = Date.now();
  for (const [id, entry] of preparedCache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS) {
      preparedCache.delete(id);
      fsp.rm(entry.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  while (preparedCache.size > MAX_CACHE_ITEMS) {
    const oldestKey = preparedCache.keys().next().value;
    const oldest = preparedCache.get(oldestKey);
    preparedCache.delete(oldestKey);
    if (oldest) {
      fsp.rm(oldest.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

setInterval(cleanupOldCache, 60 * 1000).unref();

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

async function fetchFastVideoInfo(canonicalUrl, videoId) {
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
      thumbnail: oembed.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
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

function runFfmpegConvert(inputPath, outputArgs) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, ...outputArgs], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    ff.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
    });
  });
}

/**
 * Downloads audio once and prepares both MP4 Audio (.m4a) and MP3 (.mp3) in cache.
 */
function startPrepareJob(videoId, canonicalUrl) {
  const existing = inFlightPrepares.get(videoId);
  if (existing) return existing;

  const job = {
    listeners: new Set(),
    lastEvent: { progress: 5, stage: 'Connecting to YouTube...', mp4Ready: false, mp3Ready: false },
    emit(event) {
      this.lastEvent = event;
      for (const listener of this.listeners) {
        listener(event);
      }
    },
    promise: null,
  };

  inFlightPrepares.set(videoId, job);

  job.promise = (async () => {
    cleanupOldCache();
    const dir = path.join(CACHE_ROOT, `${videoId}-${Date.now()}`);
    await fsp.mkdir(dir, { recursive: true });
    const rawTemplate = path.join(dir, 'source.%(ext)s');

    try {
      job.emit({ progress: 12, stage: 'Fetching audio stream...', mp4Ready: false, mp3Ready: false });

      await new Promise((resolve, reject) => {
        const args = [
          ...buildYtDlpBaseArgs(),
          '-N',
          '4',
          '--newline',
          '-f',
          'bestaudio[ext=m4a]/bestaudio/best',
          '-o',
          rawTemplate,
          canonicalUrl,
        ];
        const ytdlp = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stderr = '';

        ytdlp.stdout.on('data', (chunk) => {
          const text = chunk.toString();
          const match = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (match) {
            const dlPct = Math.min(100, Number(match[1]));
            const overall = Math.round(15 + dlPct * 0.5); // 15% -> 65%
            job.emit({
              progress: overall,
              stage: `Downloading audio (${Math.round(dlPct)}%)...`,
              mp4Ready: false,
              mp3Ready: false,
            });
          }
        });

        ytdlp.stderr.on('data', (chunk) => {
          stderr += chunk.toString();
        });

        ytdlp.on('error', reject);
        ytdlp.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`));
        });
      });

      const files = await fsp.readdir(dir);
      const sourceFile = files.find((f) => f.startsWith('source.'));
      if (!sourceFile) {
        throw new Error('No audio file downloaded.');
      }

      const sourcePath = path.join(dir, sourceFile);
      let mp4Path = path.join(dir, 'audio.m4a');
      const mp3Path = path.join(dir, 'audio.mp3');

      if (sourceFile.toLowerCase().endsWith('.m4a')) {
        await fsp.rename(sourcePath, mp4Path);
      } else {
        job.emit({ progress: 70, stage: 'Preparing MP4 Audio...', mp4Ready: false, mp3Ready: false });
        await runFfmpegConvert(sourcePath, ['-vn', '-c:a', 'aac', '-b:a', '192k', mp4Path]);
      }

      // MP4 Audio is ready immediately!
      preparedCache.set(videoId, { dir, mp4Path, mp3Path: null, createdAt: Date.now() });
      job.emit({ progress: 78, stage: 'MP4 Audio ready! Converting MP3...', mp4Ready: true, mp3Ready: false });

      const mp3Input = fs.existsSync(mp4Path) ? mp4Path : sourcePath;
      await runFfmpegConvert(mp3Input, ['-vn', '-c:a', 'libmp3lame', '-b:a', '160k', '-compression_level', '7', mp3Path]);

      if (fs.existsSync(sourcePath) && sourcePath !== mp4Path) {
        await fsp.rm(sourcePath, { force: true }).catch(() => {});
      }

      preparedCache.set(videoId, { dir, mp4Path, mp3Path, createdAt: Date.now() });
      job.emit({ progress: 100, stage: 'Ready for instant download!', mp4Ready: true, mp3Ready: true, done: true });
    } catch (err) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      console.error('[/api/prepare error]', err.message);
      job.emit({
        error: formatYtDlpError(err.message, 'Failed to prepare audio. Please try again.'),
        done: true,
      });
    } finally {
      inFlightPrepares.delete(videoId);
    }
  })();

  return job;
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
    let info = await fetchFastVideoInfo(parsed.canonicalUrl, parsed.videoId);

    if (!info) {
      const fallback = await runYtDlpFastPrint(parsed.canonicalUrl);
      info = {
        ...fallback,
        thumbnail: `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg`,
      };
    }

    return res.json({
      id: parsed.videoId,
      url: parsed.canonicalUrl,
      title: info.title,
      channel: info.channel,
      duration: info.duration,
      durationText: formatDuration(info.duration),
      thumbnail: info.thumbnail,
      formats: [
        {
          id: 'mp3',
          label: 'MP3 Audio',
          ext: 'mp3',
          quality: 'High Quality',
          description: 'Universal MP3 audio compatible with all devices',
        },
        {
          id: 'mp4',
          label: 'MP4 Audio',
          ext: 'm4a',
          quality: 'Original AAC',
          description: 'Crisp MPEG-4 audio (M4A) with smaller file size',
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

app.post('/api/prepare', (req, res) => {
  const parsed = parseYouTubeUrl(req.body?.url);
  if (!parsed) {
    return res.status(400).json({ error: 'Invalid YouTube URL.' });
  }

  const cached = preparedCache.get(parsed.videoId);
  if (cached && cached.mp4Path && cached.mp3Path && fs.existsSync(cached.mp4Path) && fs.existsSync(cached.mp3Path)) {
    return res.json({
      progress: 100,
      stage: 'Ready for instant download!',
      mp4Ready: true,
      mp3Ready: true,
      done: true,
    });
  }

  const job = startPrepareJob(parsed.videoId, parsed.canonicalUrl);
  return res.json(job.lastEvent);
});

app.get('/api/prepare-status', (req, res) => {
  const parsed = parseYouTubeUrl(req.query.url);
  if (!parsed) {
    return res.status(400).json({ error: 'Invalid YouTube URL.' });
  }

  res.setHeader('Cache-Control', 'no-store');

  const cached = preparedCache.get(parsed.videoId);
  if (cached && cached.mp4Path && cached.mp3Path && fs.existsSync(cached.mp4Path) && fs.existsSync(cached.mp3Path)) {
    return res.json({
      progress: 100,
      stage: 'Ready for instant download!',
      mp4Ready: true,
      mp3Ready: true,
      done: true,
    });
  }

  const job = inFlightPrepares.get(parsed.videoId);
  if (job) {
    return res.json(job.lastEvent);
  }

  if (cached && cached.mp4Path && fs.existsSync(cached.mp4Path)) {
    return res.json({
      progress: 78,
      stage: 'MP4 Audio ready! Converting MP3...',
      mp4Ready: true,
      mp3Ready: false,
      done: false,
    });
  }

  const started = startPrepareJob(parsed.videoId, parsed.canonicalUrl);
  return res.json(started.lastEvent);
});

app.get('/api/prepare-stream', (req, res) => {
  const parsed = parseYouTubeUrl(req.query.url);
  if (!parsed) {
    return res.status(400).json({ error: 'Invalid YouTube URL.' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const cached = preparedCache.get(parsed.videoId);
  if (cached && cached.mp4Path && cached.mp3Path && fs.existsSync(cached.mp4Path) && fs.existsSync(cached.mp3Path)) {
    sendEvent({ progress: 100, stage: 'Ready for instant download!', mp4Ready: true, mp3Ready: true, done: true });
    res.end();
    return;
  }

  const job = startPrepareJob(parsed.videoId, parsed.canonicalUrl);
  sendEvent(job.lastEvent);

  const listener = (event) => {
    sendEvent(event);
    if (event.done) {
      job.listeners.delete(listener);
      res.end();
    }
  };

  job.listeners.add(listener);
  req.on('close', () => {
    job.listeners.delete(listener);
  });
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

  const isMp3 = format === 'mp3';
  const targetExt = isMp3 ? '.mp3' : '.m4a';
  const baseName = sanitizeFilename(req.query.title, parsed.videoId);
  const downloadName = `${baseName}${targetExt}`;
  const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_') || `youaudio-${parsed.videoId}${targetExt}`;

  // 1. Instant download from pre-prepared cache!
  const cached = preparedCache.get(parsed.videoId);
  const cachedFile = cached ? (isMp3 ? cached.mp3Path : cached.mp4Path) : null;

  if (cachedFile && fs.existsSync(cachedFile)) {
    try {
      const stat = await fsp.stat(cachedFile);
      res.writeHead(200, {
        'Content-Type': isMp3 ? 'audio/mpeg' : 'audio/mp4',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(cachedFile).pipe(res);
      return;
    } catch {
      // Fall through to live streaming if cached file vanished
    }
  }

  // 2. Fallback: live stream directly if not cached yet
  const ytdlpArgs = [
    ...buildYtDlpBaseArgs(),
    '-N',
    '4',
    '-f',
    isMp3 ? 'bestaudio/best' : 'bestaudio[ext=m4a]/bestaudio/best',
    '-o',
    '-',
    parsed.canonicalUrl,
  ];

  const ytdlp = spawn('yt-dlp', ytdlpArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  let ffmpeg = null;
  let outputStream = ytdlp.stdout;
  let ytdlpStderr = '';
  let ffmpegStderr = '';
  let headersSent = false;
  let closed = false;

  const cleanupProcesses = () => {
    if (closed) return;
    closed = true;
    if (ytdlp && !ytdlp.killed) ytdlp.kill('SIGTERM');
    if (ffmpeg && !ffmpeg.killed) ffmpeg.kill('SIGTERM');
  };

  if (isMp3) {
    ffmpeg = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '160k',
        '-compression_level',
        '7',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    ytdlp.stdout.pipe(ffmpeg.stdin);
    ffmpeg.stdin.on('error', () => {});
    ffmpeg.stderr.on('data', (chunk) => {
      ffmpegStderr += chunk.toString();
    });
    outputStream = ffmpeg.stdout;
  }

  ytdlp.stderr.on('data', (chunk) => {
    ytdlpStderr += chunk.toString();
  });

  outputStream.once('data', (firstChunk) => {
    if (closed) return;
    headersSent = true;
    res.writeHead(200, {
      'Content-Type': isMp3 ? 'audio/mpeg' : 'audio/mp4',
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
      'Cache-Control': 'no-store',
    });
    res.write(firstChunk);
    outputStream.pipe(res);
  });

  const handleFailure = (reason) => {
    cleanupProcesses();
    console.error('[/api/download error]', reason);
    if (!headersSent && !res.headersSent) {
      res.status(502).json({
        error: formatYtDlpError(reason, 'Audio conversion failed. Please try again.'),
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  };

  ytdlp.on('error', (err) => handleFailure(err.message));
  ytdlp.on('close', (code) => {
    if (code !== 0 && !headersSent) {
      handleFailure(ytdlpStderr || `yt-dlp exited with code ${code}`);
    }
  });

  if (ffmpeg) {
    ffmpeg.on('error', (err) => handleFailure(err.message));
    ffmpeg.on('close', (code) => {
      if (code !== 0 && !headersSent) {
        handleFailure(ffmpegStderr || ytdlpStderr || `ffmpeg exited with code ${code}`);
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  }

  res.on('close', cleanupProcesses);
});

app.listen(PORT, () => {
  console.log(`YouAudio server running at http://localhost:${PORT}`);
});
