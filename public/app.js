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

let currentVideo = null;
let ffmpegInstance = null;
let ffmpegLoadingPromise = null;
let isConvertingMp3 = false;

function isLikelyYouTubeUrl(value) {
  try {
    const parsed = new URL(value.startsWith('http') ? value : `https://${value}`);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtu.be' ||
      host === 'www.youtu.be'
    );
  } catch {
    return false;
  }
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

async function getFFmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  if (ffmpegLoadingPromise) return ffmpegLoadingPromise;

  ffmpegLoadingPromise = (async () => {
    const ffmpeg = new FFmpeg();
    ffmpeg.on('progress', ({ progress }) => {
      if (isConvertingMp3 && Number.isFinite(progress)) {
        const pct = 55 + Math.min(1, Math.max(0, progress)) * 45; // 55% -> 100%
        updateProgress(pct, `Converting to MP3... ${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`);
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

async function fetchRawAudioWithProgress(url) {
  const res = await fetch(url);
  if (!res.ok) {
    let message = 'Failed to download audio stream from server.';
    try {
      const errData = await res.json();
      if (errData.error) message = errData.error;
    } catch {
      // Ignore JSON parse error
    }
    throw new Error(message);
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
      const pct = 10 + (received / contentLength) * 40;
      updateProgress(pct, `Downloading audio (${mb} MB)...`);
    } else {
      // Smoothly advance between 10% and 48% while streaming
      const pct = Math.min(48, 10 + received / (150 * 1024));
      updateProgress(pct, `Downloading audio (${mb} MB)...`);
    }
  }

  const result = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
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

// Clear error state on input
urlInput.addEventListener('input', () => {
  urlInput.setCustomValidity('');
  clearStatus();
});

// Validate on blur only if user entered something
urlInput.addEventListener('blur', () => {
  const val = urlInput.value.trim();
  if (val && !isLikelyYouTubeUrl(val)) {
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

// Submit form (Instant metadata lookup)
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawUrl = urlInput.value.trim();

  if (!rawUrl || !isLikelyYouTubeUrl(rawUrl)) {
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

  try {
    const response = await fetch('/api/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: rawUrl }),
    });

    const data = await response.json();

    if (!response.ok) {
      urlInput.setAttribute('aria-invalid', 'true');
      showStatus(data.error || 'Could not process this YouTube URL.', 'error');
      resultCard.hidden = true;
      return;
    }

    currentVideo = data;
    clearStatus();
    videoThumb.src = data.thumbnail;
    videoThumb.alt = `${data.title} thumbnail`;
    videoDuration.textContent = data.durationText;
    videoTitle.textContent = data.title;
    videoChannel.textContent = data.channel;

    readyPill.classList.remove('is-preparing');
    readyPillText.textContent = 'Ready to download';

    const baseQuery = `url=${encodeURIComponent(data.url)}&title=${encodeURIComponent(data.title)}`;
    downloadMp4.href = `/api/download?${baseQuery}`;
    downloadMp3.href = '#';

    resultCard.hidden = false;
    resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch {
    showStatus('Network error. Please make sure the YouAudio server is running.', 'error');
  } finally {
    setLoading(false);
  }
});

// Direct MP4 Audio download (streams straight from backend with zero FFmpeg)
downloadMp4.addEventListener('click', () => {
  downloadStatus.textContent = 'Starting direct MP4 Audio (M4A) download...';
  downloadStatus.classList.add('is-visible');
});

// Client-side MP3 conversion using @ffmpeg/ffmpeg WebAssembly
downloadMp3.addEventListener('click', async (e) => {
  e.preventDefault();
  if (!currentVideo || isConvertingMp3) return;

  isConvertingMp3 = true;
  const mp3Span = downloadMp3.querySelector('span');
  downloadMp3.classList.add('is-preparing');
  mp3Span.textContent = 'Converting MP3...';
  downloadStatus.classList.remove('is-visible');
  clearStatus();

  try {
    updateProgress(5, 'Downloading audio...');
    const rawUrl = `/api/download?url=${encodeURIComponent(currentVideo.url)}&mode=raw`;

    // Load FFmpeg.wasm in parallel with downloading audio
    const [audioBytes, ffmpeg] = await Promise.all([
      fetchRawAudioWithProgress(rawUrl),
      getFFmpeg(),
    ]);

    updateProgress(55, 'Converting to MP3...');
    await ffmpeg.writeFile('input.m4a', audioBytes);
    await ffmpeg.exec(['-i', 'input.m4a', '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', 'output.mp3']);
    const mp3Data = await ffmpeg.readFile('output.mp3');

    await Promise.allSettled([
      ffmpeg.deleteFile('input.m4a'),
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
    showStatus(err.message || 'Could not convert to MP3. Try MP4 Audio instead.', 'error');
  } finally {
    isConvertingMp3 = false;
    downloadMp3.classList.remove('is-preparing');
    mp3Span.textContent = 'Download MP3';
  }
});
