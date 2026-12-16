const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');

// Enable SharedArrayBuffer for @ffmpeg/ffmpeg while allowing cross-origin Piped API & thumbnail fetches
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

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'YouAudio', mode: 'client-side' });
});

app.listen(PORT, () => {
  console.log(`YouAudio server running at http://localhost:${PORT}`);
});
