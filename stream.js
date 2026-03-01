#!/usr/bin/env node
/**
 * Livepeer Stream Script
 * Captures the Hex Empire game from headless Chrome and streams to Livepeer via RTMP.
 */

const { spawn } = require('child_process');
const puppeteer = require('puppeteer');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;

const STREAM_KEY = process.env.STREAM_KEY || 'live_100952321_BY6ejTGBYJaINF6fSZJM6TdQ2Mtd1i';
const RTMP_URL = `rtmp://rtmp.livepeer.com/live/${STREAM_KEY}`;
const GAME_URL = 'http://localhost:3000';
const FPS = 10;
const WIDTH = 1280;
const HEIGHT = 900;
const FRAME_INTERVAL = Math.round(1000 / FPS);

async function waitForServer(url, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`Server at ${url} did not start within ${timeout}ms`);
}

async function main() {
  // 1. Start the game server
  console.log('[stream] Starting game server...');
  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', d => process.stdout.write(`[server] ${d}`));
  server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));

  await waitForServer(GAME_URL);
  console.log('[stream] Game server is up.');

  // 2. Launch headless Chrome
  console.log('[stream] Launching browser...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--window-size=${WIDTH},${HEIGHT}`
    ]
  });

  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT });
  await page.goto(GAME_URL, { waitUntil: 'networkidle0' });
  console.log('[stream] Page loaded.');

  // Wait for canvas to render
  await page.waitForSelector('#map', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 2000));

  // 3. Start ffmpeg RTMP stream
  console.log(`[stream] Starting RTMP stream to Livepeer...`);
  console.log(`[stream] RTMP URL: rtmp://rtmp.livepeer.com/live/***`);

  const ffmpeg = spawn(ffmpegPath, [
    '-f', 'image2pipe',
    '-framerate', String(FPS),
    '-i', '-',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p',
    '-r', String(FPS),
    '-g', String(FPS * 2),
    '-b:v', '2500k',
    '-maxrate', '2500k',
    '-bufsize', '5000k',
    '-f', 'flv',
    RTMP_URL
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  ffmpeg.stdout.on('data', d => process.stdout.write(`[ffmpeg] ${d}`));
  ffmpeg.stderr.on('data', d => {
    const msg = d.toString();
    // Only log important ffmpeg messages
    if (msg.includes('Error') || msg.includes('frame=') || msg.includes('Opening') || msg.includes('Stream')) {
      process.stderr.write(`[ffmpeg] ${msg}`);
    }
  });

  ffmpeg.on('close', code => {
    console.log(`[stream] ffmpeg exited with code ${code}`);
  });

  let streaming = true;

  // 4. Auto-click Start to begin the battle (after a short delay)
  console.log('[stream] Auto-starting battle in 3s...');
  await new Promise(r => setTimeout(r, 3000));

  await page.evaluate(() => {
    const btn = document.getElementById('startBattleButton');
    if (btn && !btn.disabled) btn.click();
  });
  console.log('[stream] Battle started! Streaming frames...');

  // 5. Frame capture loop
  async function captureLoop() {
    while (streaming) {
      try {
        const screenshot = await page.screenshot({
          type: 'jpeg',
          quality: 85,
          encoding: 'binary'
        });

        if (!ffmpeg.stdin.destroyed) {
          ffmpeg.stdin.write(screenshot);
        } else {
          console.log('[stream] ffmpeg stdin closed, stopping capture.');
          streaming = false;
          break;
        }
      } catch (err) {
        if (streaming) {
          console.error('[stream] Screenshot error:', err.message);
        }
        break;
      }

      await new Promise(r => setTimeout(r, FRAME_INTERVAL));
    }
  }

  captureLoop();

  // Graceful shutdown
  function shutdown() {
    console.log('\n[stream] Shutting down...');
    streaming = false;
    if (!ffmpeg.stdin.destroyed) ffmpeg.stdin.end();
    setTimeout(async () => {
      ffmpeg.kill('SIGTERM');
      await browser.close();
      server.kill('SIGTERM');
      process.exit(0);
    }, 2000);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Monitor game completion
  setInterval(async () => {
    try {
      const done = await page.evaluate(() => {
        return window.game && (window.game.isVictory() || window.game.turns >= 150) && !window.game.running;
      });
      if (done) {
        console.log('[stream] Game finished! Streaming for 30 more seconds...');
        await new Promise(r => setTimeout(r, 30000));
        shutdown();
      }
    } catch {}
  }, 5000);
}

main().catch(err => {
  console.error('[stream] Fatal error:', err);
  process.exit(1);
});
