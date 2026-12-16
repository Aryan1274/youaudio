(() => {
  const form = document.getElementById('convert-form');
  const urlInput = document.getElementById('yt-url');
  const pasteBtn = document.getElementById('paste-btn');
  const convertBtn = document.getElementById('convert-btn');
  const btnLabel = convertBtn.querySelector('.btn-label');
  const formStatus = document.getElementById('form-status');

  const resultCard = document.getElementById('result-card');
  const videoThumb = document.getElementById('video-thumb');
  const videoDuration = document.getElementById('video-duration');
  const videoTitle = document.getElementById('video-title');
  const videoChannel = document.getElementById('video-channel');
  const downloadMp3 = document.getElementById('download-mp3');
  const downloadMp4 = document.getElementById('download-mp4');
  const downloadStatus = document.getElementById('download-status');
  const themeToggle = document.getElementById('theme-toggle');

  // Theme initialization
  const savedTheme = localStorage.getItem('youaudio-theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', savedTheme);
    themeToggle.setAttribute('aria-pressed', String(savedTheme === 'dark'));
  }

  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = current ? current === 'dark' : prefersDark;
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('youaudio-theme', next);
    themeToggle.setAttribute('aria-pressed', String(next === 'dark'));
  });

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
    btnLabel.textContent = loading ? 'Converting...' : 'Convert';
  }

  // Clear error state on input (never yell while typing)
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
    showStatus('Fetching video details and preparing MP3 & MP4 audio options...', 'info');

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
    } catch {
      showStatus('Network error. Please make sure the YouAudio server is running.', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Download feedback
  [downloadMp3, downloadMp4].forEach((link) => {
    link.addEventListener('click', () => {
      const formatLabel = link.dataset.format === 'mp3' ? 'MP3' : 'MP4 Audio (M4A)';
      downloadStatus.textContent = `Preparing your ${formatLabel} download... Your browser will save the file automatically in a few seconds.`;
      downloadStatus.classList.add('is-visible');
    });
  });
})();
