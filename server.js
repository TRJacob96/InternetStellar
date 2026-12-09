const express   = require('express');
const http      = require('http');
const { WebSocketServer } = require('ws');
const puppeteer = require('puppeteer');
const path      = require('path');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });
const PORT   = process.env.PORT || 3000;

const VIEWPORT = { width: 1280, height: 720 };

const ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--no-zygote',
  '--no-first-run',
  '--disable-extensions',
  '--mute-audio',
  '--hide-scrollbars',
  '--disable-background-networking',
  '--disable-sync',
];

app.use(express.static(path.join(__dirname, 'public')));

// Health check so Render doesn't mark it as failed before Chrome loads
app.get('/health', (_, res) => res.send('ok'));

wss.on('connection', async (ws) => {
  let browser = null;
  let page    = null;
  let busy    = false;
  let liveInterval = null;

  async function shot() {
    if (!page || ws.readyState !== 1) return;
    try {
      const img   = await page.screenshot({ type: 'jpeg', quality: 80 });
      const url   = page.url();
      const title = await page.title().catch(() => '');
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'frame',
          img: img.toString('base64'),
          url, title,
        }));
      }
    } catch {}
  }

  // ── Launch Chrome ──────────────────────────────────────────────────────
  try {
    const launchOpts = {
      headless: 'new',
      args: ARGS,
    };

    // On Render the cache dir env var points to where we installed Chrome
    if (process.env.PUPPETEER_CACHE_DIR) {
      launchOpts.userDataDir = '/tmp/puppeteer-user-data';
    }

    browser = await puppeteer.launch(launchOpts);
    page    = await browser.newPage();

    await page.setViewport(VIEWPORT);
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36'
    );

    // Keep screenshots flowing so the page feels live
    liveInterval = setInterval(() => shot(), 500);

    page.on('load',            () => shot());
    page.on('framenavigated', () => shot());

    ws.send(JSON.stringify({ type: 'ready', viewport: VIEWPORT }));
    await shot();

  } catch (err) {
    ws.send(JSON.stringify({ type: 'error', message: 'Chrome failed to start: ' + err.message }));
    ws.close();
    return;
  }

  // ── Commands ───────────────────────────────────────────────────────────
  ws.on('message', async (raw) => {
    if (busy) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'mousemove') {
      // Don't block on mousemove
      page.mouse.move(msg.x, msg.y).catch(() => {});
      return;
    }
    busy = true;
    try {
      switch (msg.type) {
        case 'navigate': {
          let url = (msg.url || '').trim();
          if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await shot();
          break;
        }
        case 'click':
          await page.mouse.click(msg.x, msg.y);
          await delay(250);
          await shot();
          break;
        case 'dblclick':
          await page.mouse.click(msg.x, msg.y, { clickCount: 2 });
          await delay(200);
          await shot();
          break;
        case 'scroll':
          await page.mouse.wheel({ deltaX: msg.dx || 0, deltaY: msg.dy || 0 });
          await delay(100);
          await shot();
          break;
        case 'keydown':
          await page.keyboard.down(msg.key);
          await delay(60);
          await shot();
          break;
        case 'keyup':
          await page.keyboard.up(msg.key);
          break;
        case 'back':
          await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await shot();
          break;
        case 'forward':
          await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await shot();
          break;
        case 'reload':
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
          await shot();
          break;
        case 'screenshot':
          await shot();
          break;
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', message: err.message }));
    }
    busy = false;
  });

  ws.on('close', async () => {
    clearInterval(liveInterval);
    try { if (browser) await browser.close(); } catch {}
  });
  ws.on('error', async () => {
    clearInterval(liveInterval);
    try { if (browser) await browser.close(); } catch {}
  });
});

const delay = ms => new Promise(r => setTimeout(r, ms));

server.listen(PORT, () => console.log(`Cloud browser on :${PORT}`));
