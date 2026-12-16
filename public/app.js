(() => {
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
  const readyNote = document.getElementById('ready-note');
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

  let activePollTimer = null;
  let activeJobToken = 0;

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

  function setButtonReady(btn, ready, labelWhenReady, labelWhenPreparing) {
    const span = btn.querySelector('span');
    btn.classList.toggle('is-preparing', !ready);
    btn.setAttribute('aria-disabled', String(!ready));
    span.textContent = ready ? labelWhenReady : labelWhenPreparing;
  }

  function stopPolling() {
    activeJobToken += 1;
    if (activePollTimer) {
      clearTimeout(activePollTimer);
      activePollTimer = null;
    }
  }

  function resetPrepareUI() {
    stopPolling();
    prepareWrap.hidden = false;
    prepareBar.style.width = '0%';
    prepareBar.classList.remove('is-done');
    preparePercent.textContent = '0%';
    prepareStage.textContent = 'Starting download...';
    progressTrack.setAttribute('aria-valuenow', '0');

    readyPill.classList.add('is-preparing');
    readyPillText.textContent = 'Preparing audio...';
    readyNote.textContent = 'Preparing your MP3 & MP4 audio files so download starts in 1 second...';

    setButtonReady(downloadMp3, false, 'Download MP3', 'Preparing MP3...');
    setButtonReady(downloadMp4, false, 'Download MP4 Audio', 'Preparing MP4...');
  }

  function applyPrepareState(data) {
    if (data.error) {
      stopPolling();
      prepareWrap.hidden = true;
      readyPill.classList.remove('is-preparing');
      readyPillText.textContent = 'Error';
      showStatus(data.error, 'error');
      return true;
    }

    const pct = Math.max(0, Math.min(100, Number(data.progress) || 0));
    prepareBar.style.width = `${pct}%`;
    preparePercent.textContent = `${pct}%`;
    progressTrack.setAttribute('aria-valuenow', String(pct));
    if (data.stage) {
      prepareStage.textContent = data.stage;
    }

    if (data.mp4Ready) {
      setButtonReady(downloadMp4, true, 'Download MP4 Audio', 'Preparing MP4...');
    }
    if (data.mp3Ready) {
      setButtonReady(downloadMp3, true, 'Download MP3', 'Preparing MP3...');
    }

    if (data.done) {
      stopPolling();
      prepareBar.classList.add('is-done');
      readyPill.classList.remove('is-preparing');
      readyPillText.textContent = 'Ready for instant download';
      readyNote.textContent = 'Both MP3 and MP4 Audio are ready — click to download immediately!';
      return true;
    }

    return false;
  }

  async function startPrepareStream(canonicalUrl) {
    resetPrepareUI();
    const myToken = activeJobToken;

    try {
      const startRes = await fetch('/api/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: canonicalUrl }),
      });
      if (myToken !== activeJobToken) return;
      if (startRes.ok) {
        const initial = await startRes.json();
        if (applyPrepareState(initial)) return;
      }
    } catch {
      // Continue to polling
    }

    const poll = async () => {
      if (myToken !== activeJobToken) return;
      try {
        const res = await fetch(`/api/prepare-status?url=${encodeURIComponent(canonicalUrl)}`);
        if (myToken !== activeJobToken) return;
        if (res.ok) {
          const data = await res.json();
          if (applyPrepareState(data)) return;
        }
      } catch {
        // Retry on next tick
      }
      if (myToken === activeJobToken) {
        activePollTimer = setTimeout(poll, 450);
      }
    };

    activePollTimer = setTimeout(poll, 450);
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

  // Submit form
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

      clearStatus();
      videoThumb.src = data.thumbnail;
      videoThumb.alt = `${data.title} thumbnail`;
      videoDuration.textContent = data.durationText;
      videoTitle.textContent = data.title;
      videoChannel.textContent = data.channel;

      const baseQuery = `url=${encodeURIComponent(data.url)}&title=${encodeURIComponent(data.title)}`;
      downloadMp3.href = `/api/download?${baseQuery}&format=mp3`;
      downloadMp4.href = `/api/download?${baseQuery}&format=mp4`;

      resultCard.hidden = false;
      resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

      // Start preparing audio immediately in background with live horizontal progress bar
      startPrepareStream(data.url);
    } catch {
      showStatus('Network error. Please make sure the YouAudio server is running.', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Download feedback
  [downloadMp3, downloadMp4].forEach((link) => {
    link.addEventListener('click', (e) => {
      if (link.classList.contains('is-preparing')) {
        e.preventDefault();
        return;
      }
      const formatLabel = link.dataset.format === 'mp3' ? 'MP3' : 'MP4 Audio (M4A)';
      downloadStatus.textContent = `Downloading your ${formatLabel} file now!`;
      downloadStatus.classList.add('is-visible');
    });
  });
})();
