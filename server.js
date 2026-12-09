const express = require('express');
const http    = require('http');
const { WebSocketServer } = require('ws');
const puppeteer = require('puppeteer');
const path    = require('path');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });
const PORT   = process.env.PORT || 3000;

const VIEWPORT = { width: 1280, height: 720 };

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--no-zygote',
  '--no-first-run',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-translate',
  '--mute-audio',
  '--hide-scrollbars',
];

app.use(express.static(path.join(__dirname, 'public')));

wss.on('connection', async (ws) => {
  let browser = null;
  let page    = null;
  let busy    = false;

  async function shot() {
    if (!page || ws.readyState !== 1) return;
    try {
      const [img, url, title] = await Promise.all([
        page.screenshot({ type: 'jpeg', quality: 72 }),
        page.url(),
        page.title().catch(() => ''),
      ]);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'frame', img: img.toString('base64'), url, title }));
      }
    } catch {}
  }

  // Launch Chromium
  try {
    browser = await puppeteer.launch({ headless: true, args: LAUNCH_ARGS });
    page    = await browser.newPage();
    await page.setViewport(VIEWPORT);
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Safari/537.36'
    );
    page.on('load', () => shot());
    ws.send(JSON.stringify({ type: 'ready', viewport: VIEWPORT }));
    await shot();
  } catch (err) {
    ws.send(JSON.stringify({ type: 'error', message: 'Launch failed: ' + err.message }));
    ws.close();
    return;
  }

  ws.on('message', async (raw) => {
    if (busy) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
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
          await delay(200);
          await shot();
          break;

        case 'mousemove':
          await page.mouse.move(msg.x, msg.y);
          break;

        case 'scroll':
          await page.mouse.wheel({ deltaX: msg.dx || 0, deltaY: msg.dy || 0 });
          await delay(120);
          await shot();
          break;

        case 'keydown':
          await page.keyboard.down(msg.key);
          await delay(80);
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
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
          await shot();
          break;

        case 'ping':
          await shot();
          break;
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', message: err.message }));
    }
    busy = false;
  });

  ws.on('close', async () => {
    try { if (browser) await browser.close(); } catch {}
  });
  ws.on('error', async () => {
    try { if (browser) await browser.close(); } catch {}
  });
});

const delay = (ms) => new Promise(r => setTimeout(r, ms));

server.listen(PORT, () => console.log(`Cloud browser on :${PORT}`));
