const express = require('express');
const axios   = require('axios');
const cheerio = require('cheerio');
const path    = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

// Serve browser UI
app.use(express.static(path.join(__dirname, 'public')));

// Headers that break embedding / must be stripped
const STRIP = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'transfer-encoding',
  'connection',
]);

// ── Proxy endpoint ──────────────────────────────────────────────────────────
app.get('/proxy', async (req, res) => {
  const target = (req.query.url || '').trim();

  if (!target) return res.status(400).send(errorPage('No URL provided', ''));

  let parsed;
  try { parsed = new URL(target); }
  catch { return res.status(400).send(errorPage('Invalid URL', target)); }

  if (!['http:', 'https:'].includes(parsed.protocol))
    return res.status(400).send(errorPage('Only http/https URLs are supported', target));

  try {
    const upstream = await axios({
      method: 'get',
      url: target,
      responseType: 'arraybuffer',
      timeout: 15000,
      maxRedirects: 5,
      validateStatus: () => true,
      headers: {
        'User-Agent':      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate',
      },
    });

    // Forward safe upstream headers
    for (const [k, v] of Object.entries(upstream.headers)) {
      if (!STRIP.has(k.toLowerCase())) {
        try { res.setHeader(k, v); } catch {}
      }
    }

    const ct = (upstream.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();

    if (ct === 'text/html') {
      const html = upstream.data.toString('utf-8');
      const rewritten = rewriteHtml(html, target);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(upstream.status).send(rewritten);
    }

    // Pass everything else (images, CSS, JS, fonts…) straight through
    res.status(upstream.status).send(upstream.data);

  } catch (err) {
    const status = err.response?.status || 502;
    res.status(status).send(errorPage(err.message, target));
  }
});

// ── HTML rewriter ───────────────────────────────────────────────────────────
function rewriteHtml(html, base) {
  const $ = cheerio.load(html);

  function proxy(u) {
    if (!u) return u;
    const s = u.trim();
    if (!s || s.startsWith('javascript:') || s.startsWith('data:') || s.startsWith('#') || s.startsWith('mailto:') || s.startsWith('tel:')) return s;
    if (s.startsWith('/proxy?url=')) return s; // already proxied
    try {
      return '/proxy?url=' + encodeURIComponent(new URL(s, base).href);
    } catch { return u; }
  }

  $('base').remove();

  $('[href]').each((_, el)   => { const v=$(el).attr('href');   if(v) $(el).attr('href',   proxy(v)); });
  $('[src]').each((_, el)    => { const v=$(el).attr('src');    if(v) $(el).attr('src',    proxy(v)); });
  $('[action]').each((_, el) => { const v=$(el).attr('action'); if(v) $(el).attr('action', proxy(v)); });
  $('[poster]').each((_, el) => { const v=$(el).attr('poster'); if(v) $(el).attr('poster', proxy(v)); });
  $('[srcset]').each((_, el) => {
    const ss = $(el).attr('srcset');
    if (!ss) return;
    const rw = ss.split(',').map(part => {
      const bits = part.trim().split(/\s+/);
      bits[0] = proxy(bits[0]);
      return bits.join(' ');
    }).join(', ');
    $(el).attr('srcset', rw);
  });

  // Inject navigation interceptor so link clicks bubble up to the parent frame
  $('body').append(`<script>
(function(){
  document.addEventListener('click', function(e){
    const a = e.target.closest('a[href]');
    if (!a) return;
    const h = a.getAttribute('href');
    if (!h || h.startsWith('#') || h.startsWith('javascript:')) return;
    if (h.startsWith('/proxy?url=')) return; // already handled
    e.preventDefault();
    try { window.top.postMessage({type:'navigate', url: new URL(h, '${esc(base)}').href}, '*'); }
    catch(_){}
  });
  document.addEventListener('submit', function(e){
    e.preventDefault();
    const form = e.target;
    const url = form.action || '${esc(base)}';
    try { window.top.postMessage({type:'navigate', url}, '*'); } catch(_){}
  });
})();
</script>`);

  return $.html();
}

function esc(s) { return String(s).replace(/'/g,"\\'"); }

function errorPage(msg, url) {
  return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;padding:40px;color:#333;background:#fafafa">
<h2 style="color:#d93025">&#x26a0; Could not load page</h2>
${url ? `<p><b>URL:</b> ${escHtml(url)}</p>` : ''}
<p><b>Reason:</b> ${escHtml(msg)}</p>
<p style="color:#666;font-size:13px;margin-top:12px">
  Many sites block automated requests (Cloudflare, login walls, etc.).<br>
  Try wikipedia.org, example.com, or other open pages.
</p>
</body></html>`;
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

app.listen(PORT, () => console.log(`Browser proxy on :${PORT}`));
