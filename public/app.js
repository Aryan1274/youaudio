import { FFmpeg } from '/vendor/ffmpeg/index.js';
import { toBlobURL } from '/vendor/util/index.js';

const form = document.getElementById('convert-form');
const urlInput = document.getElementById('yt-url');
const pasteBtn = document.getElementById('paste-btn');
const sampleBtn = document.getElementById('sample-btn');
const convertBtn = document.getElementById('convert-btn');
const btnLabel = convertBtn.querySelector('.btn-label');
const formStatus = document.getElementById('form-status');

const resultCard = document.getElementById('result-card');
const readyPill = document.getElementById('ready-pill');
const readyPillText = document.getElementById('ready-pill-text');
const videoThumb = document.getElementById('video-thumb');
const videoDuration = document.getElementById('video-duration');
const videoTitle = document.getElementById('video-title');
const videoChannel = document.getElementById('video-channel');
const downloadMp3 = document.getElementById('download-mp3');
const downloadMp4 = document.getElementById('download-mp4');
const downloadStatus = document.getElementById('download-status');

const prepareWrap = document.getElementById('prepare-progress-wrap');
const prepareStage = document.getElementById('prepare-stage');
const preparePercent = document.getElementById('prepare-percent');
const prepareBar = document.getElementById('prepare-bar');
const progressTrack = prepareWrap.querySelector('.progress-track');

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.nosebs.ru',
];

let currentVideo = null;
let ffmpegInstance = null;
let ffmpegLoadingPromise = null;
let isBusy = false;

function extractVideoId(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    return seg && VIDEO_ID_REGEX.test(seg) ? seg : null;
  }

  const vParam = parsed.searchParams.get('v');
  if (vParam && VIDEO_ID_REGEX.test(vParam)) return vParam;

  const parts = parsed.pathname.split('/').filter(Boolean);
  if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1] && VIDEO_ID_REGEX.test(parts[1])) {
    return parts[1];
  }

  return null;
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

function showStatus(message, type = 'info') {
  formStatus.textContent = message;
  formStatus.className = `form-status is-${type}`;
}

function clearStatus() {
  formStatus.textContent = '';
  formStatus.className = 'form-status';
  urlInput.removeAttribute('aria-invalid');
}

function setLoading(loading) {
  convertBtn.disabled = loading;
  convertBtn.classList.toggle('is-loading', loading);
  btnLabel.textContent = loading ? 'Fetching...' : 'Convert';
}

function updateProgress(percent, stageText, isDone = false) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  prepareWrap.hidden = false;
  prepareBar.style.width = `${clamped}%`;
  prepareBar.classList.toggle('is-done', isDone);
  preparePercent.textContent = `${clamped}%`;
  prepareStage.textContent = stageText;
  progressTrack.setAttribute('aria-valuenow', String(clamped));
}

function sanitizeDownloadName(title, fallbackId) {
  const cleaned = String(title || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || `youaudio-${fallbackId}`;
}

function pickBestAudioStream(audioStreams) {
  if (!Array.isArray(audioStreams) || audioStreams.length === 0) return null;

  const mp4Streams = audioStreams
    .filter((s) => s.url && /audio\/mp4|m4a/i.test(s.mimeType || ''))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  if (mp4Streams.length > 0) return mp4Streams[0];

  const anyStreams = audioStreams
    .filter((s) => s.url)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  return anyStreams[0] || null;
}

async function fetchPipedVideo(videoId) {
  let lastError = 'All public Piped instances are currently busy. Please try again.';

  for (const baseUrl of PIPED_INSTANCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${baseUrl}/streams/${videoId}`, {
        signal: controller.signal,
      });
      if (!res.ok) {
        lastError = `Piped instance responded with ${res.status}`;
        continue;
      }

      const data = await res.json();
      if (data.error) {
        lastError = data.error;
        continue;
      }

      if (data.livestream) {
        throw new Error('LIVE_STREAM');
      }

      const bestAudio = pickBestAudioStream(data.audioStreams);
      if (!bestAudio) {
        lastError = 'No audio stream found on this instance.';
        continue;
      }

      return {
        id: videoId,
        title: data.title || 'YouTube Audio',
        channel: data.uploader || 'YouTube Creator',
        duration: Number(data.duration) || 0,
        durationText: formatDuration(Number(data.duration) || 0),
        thumbnail: data.thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        audioUrl: bestAudio.url,
        mimeType: bestAudio.mimeType || 'audio/mp4',
        instance: baseUrl,
      };
    } catch (err) {
      if (err.message === 'LIVE_STREAM') {
        throw new Error('Live streams cannot be converted. Please use a standard YouTube video URL.');
      }
      lastError = err.name === 'AbortError' ? 'Instance timed out' : err.message;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(lastError);
}

async function getFFmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  if (ffmpegLoadingPromise) return ffmpegLoadingPromise;

  ffmpegLoadingPromise = (async () => {
    const ffmpeg = new FFmpeg();
    ffmpeg.on('progress', ({ progress }) => {
      if (isBusy && Number.isFinite(progress)) {
        const pct = 55 + Math.min(1, Math.max(0, progress)) * 45;
        updateProgress(pct, `Converting to MP3 in browser... ${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`);
      }
    });

    const coreURL = await toBlobURL('/vendor/core/ffmpeg-core.js', 'text/javascript');
    const wasmURL = await toBlobURL('/vendor/core/ffmpeg-core.wasm', 'application/wasm');
    await ffmpeg.load({ coreURL, wasmURL });

    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })();

  try {
    return await ffmpegLoadingPromise;
  } catch (err) {
    ffmpegLoadingPromise = null;
    throw err;
  }
}

async function fetchStreamBytes(streamUrl, progressMax = 95) {
  const res = await fetch(streamUrl);
  if (!res.ok) {
    throw new Error(`Stream returned HTTP ${res.status}`);
  }

  const contentLength = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;

    const mb = (received / (1024 * 1024)).toFixed(1);
    if (contentLength > 0) {
      const pct = 10 + (received / contentLength) * (progressMax - 10);
      updateProgress(pct, `Downloading audio (${mb} MB)...`);
    } else {
      const pct = Math.min(progressMax - 5, 10 + received / (150 * 1024));
      updateProgress(pct, `Downloading audio (${mb} MB)...`);
    }
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function triggerBlobDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}

function setActionButtonsDisabled(disabled) {
  downloadMp3.classList.toggle('is-preparing', disabled);
  downloadMp4.classList.toggle('is-preparing', disabled);
}

// Clear error state on input
urlInput.addEventListener('input', () => {
  urlInput.setCustomValidity('');
  clearStatus();
});

// Validate on blur only if user entered something
urlInput.addEventListener('blur', () => {
  const val = urlInput.value.trim();
  if (val && !extractVideoId(val)) {
    urlInput.setAttribute('aria-invalid', 'true');
    showStatus('Please enter a valid YouTube link (youtube.com or youtu.be).', 'error');
  }
});

// Paste button
pasteBtn.addEventListener('click', async () => {
  if (!navigator.clipboard?.readText) {
    urlInput.focus();
    showStatus('Press Ctrl+V (or Cmd+V) to paste your YouTube link.', 'info');
    return;
  }
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      urlInput.value = text.trim();
      clearStatus();
      urlInput.focus();
    }
  } catch {
    urlInput.focus();
    showStatus('Clipboard permission denied. Please paste manually with Ctrl+V.', 'info');
  }
});

// Try sample video button
sampleBtn.addEventListener('click', () => {
  urlInput.value = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  clearStatus();
  form.requestSubmit();
});

// Submit form: Client-side Piped API extraction with auto-fallback
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawUrl = urlInput.value.trim();
  const videoId = extractVideoId(rawUrl);

  if (!videoId) {
    urlInput.setAttribute('aria-invalid', 'true');
    showStatus('Please paste a valid YouTube video URL first.', 'error');
    urlInput.focus();
    return;
  }

  clearStatus();
  downloadStatus.classList.remove('is-visible');
  downloadStatus.textContent = '';
  prepareWrap.hidden = true;
  setLoading(true);
  showStatus('Fetching stream from public Piped instances...', 'info');

  try {
    const data = await fetchPipedVideo(videoId);
    currentVideo = data;

    clearStatus();
    videoThumb.src = data.thumbnail;
    videoThumb.alt = `${data.title} thumbnail`;
    videoDuration.textContent = data.durationText;
    videoTitle.textContent = data.title;
    videoChannel.textContent = data.channel;

    readyPill.classList.remove('is-preparing');
    readyPillText.textContent = 'Ready to download';

    downloadMp4.href = '#';
    downloadMp3.href = '#';

    resultCard.hidden = false;
    resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    resultCard.hidden = true;
    showStatus(err.message || 'Could not fetch this YouTube video. Please try again.', 'error');
  } finally {
    setLoading(false);
  }
});

// Download MP4 Audio (direct browser fetch from Piped audio stream)
downloadMp4.addEventListener('click', async (e) => {
  e.preventDefault();
  if (!currentVideo || isBusy) return;

  isBusy = true;
  setActionButtonsDisabled(true);
  const mp4Span = downloadMp4.querySelector('span');
  mp4Span.textContent = 'Downloading...';
  downloadStatus.classList.remove('is-visible');
  clearStatus();

  try {
    updateProgress(8, 'Fetching stream...');
    const audioBytes = await fetchStreamBytes(currentVideo.audioUrl, 98);
    updateProgress(100, 'MP4 Audio ready! Saving file...', true);

    const blob = new Blob([audioBytes.buffer], { type: 'audio/mp4' });
    const fileName = `${sanitizeDownloadName(currentVideo.title, currentVideo.id)}.m4a`;
    triggerBlobDownload(blob, fileName);

    downloadStatus.textContent = 'MP4 Audio (M4A) downloaded!';
    downloadStatus.classList.add('is-visible');
  } catch (err) {
    prepareWrap.hidden = true;
    showStatus(`Download failed (${err.message}). Try clicking Convert again to use another mirror.`, 'error');
  } finally {
    isBusy = false;
    setActionButtonsDisabled(false);
    mp4Span.textContent = 'Download MP4 Audio';
  }
});

// Download MP3 (browser fetch + @ffmpeg/ffmpeg WebAssembly conversion)
downloadMp3.addEventListener('click', async (e) => {
  e.preventDefault();
  if (!currentVideo || isBusy) return;

  isBusy = true;
  setActionButtonsDisabled(true);
  const mp3Span = downloadMp3.querySelector('span');
  mp3Span.textContent = 'Converting MP3...';
  downloadStatus.classList.remove('is-visible');
  clearStatus();

  try {
    updateProgress(5, 'Fetching stream...');
    const [audioBytes, ffmpeg] = await Promise.all([
      fetchStreamBytes(currentVideo.audioUrl, 52),
      getFFmpeg(),
    ]);

    updateProgress(55, 'Converting to MP3 in browser...');
    const inputName = /webm/i.test(currentVideo.mimeType) ? 'input.webm' : 'input.m4a';
    await ffmpeg.writeFile(inputName, audioBytes);
    await ffmpeg.exec(['-i', inputName, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', 'output.mp3']);
    const mp3Data = await ffmpeg.readFile('output.mp3');

    await Promise.allSettled([
      ffmpeg.deleteFile(inputName),
      ffmpeg.deleteFile('output.mp3'),
    ]);

    updateProgress(100, 'MP3 Ready! Saving file...', true);

    const mp3Blob = new Blob([mp3Data.buffer], { type: 'audio/mpeg' });
    const fileName = `${sanitizeDownloadName(currentVideo.title, currentVideo.id)}.mp3`;
    triggerBlobDownload(mp3Blob, fileName);

    downloadStatus.textContent = 'MP3 converted in your browser and saved!';
    downloadStatus.classList.add('is-visible');
  } catch (err) {
    prepareWrap.hidden = true;
    showStatus(`MP3 conversion failed (${err.message}). Try MP4 Audio or re-Convert.`, 'error');
  } finally {
    isBusy = false;
    setActionButtonsDisabled(false);
    mp3Span.textContent = 'Download MP3';
  }
});
