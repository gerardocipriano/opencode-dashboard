'use strict';
// Spawns the real server on a free port and checks the network and file-serving guards.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

function request(port, p, { headers = {}, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function withServer(env, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocd-sec-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, HOME: home, CLAUDE_DIR: path.join(home, '.claude'), PORT: String(port), NODE_NO_WARNINGS: '1', ...env },
    stdio: 'ignore',
  });
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await request(port, '/api/health', { headers: { Host: `127.0.0.1:${port}` } })).status === 200) break; } catch {}
      await new Promise(r => setTimeout(r, 50));
    }
    await fn(port, home);
  } finally {
    child.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('security: listens on loopback only by default', async () => {
  await withServer({}, async (port) => {
    const external = Object.values(os.networkInterfaces()).flat().find(i => i && !i.internal && i.family === 'IPv4');
    if (external) {
      await assert.rejects(new Promise((resolve, reject) => {
        const s = net.connect({ host: external.address, port }, () => { s.destroy(); resolve(); });
        s.on('error', reject);
      }));
    }
    assert.strictEqual((await request(port, '/api/health', { headers: { Host: `localhost:${port}` } })).status, 200);
  });
});

test('security: Host header must be a local name on the server port (DNS rebinding)', async () => {
  await withServer({}, async (port) => {
    const ok = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `LOCALHOST:${port}`];
    for (const h of ok) assert.strictEqual((await request(port, '/api/health', { headers: { Host: h } })).status, 200, h);
    const bad = ['evil.example:' + port, 'evil.example', `127.0.0.1.evil.example:${port}`, `localhost:${port + 1}`, `127.0.0.1`, 'x@localhost:' + port];
    for (const h of bad) {
      for (const p of ['/api/overview', '/api/session?id=x', '/api/stream', '/']) {
        assert.strictEqual((await request(port, p, { headers: { Host: h } })).status, 403, `${h} ${p}`);
      }
    }
  });
});

test('security: cross-origin requests are refused and no CORS header is ever sent', async () => {
  await withServer({}, async (port) => {
    const host = `127.0.0.1:${port}`;
    for (const origin of ['http://evil.example', 'https://evil.example:' + port, 'null', 'http://localhost:' + (port + 1), 'file://']) {
      const r = await request(port, '/api/overview', { headers: { Host: host, Origin: origin } });
      assert.strictEqual(r.status, 403, origin);
      assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
    }
    const same = await request(port, '/api/overview', { headers: { Host: host, Origin: `http://127.0.0.1:${port}` } });
    assert.strictEqual(same.status, 200);
    assert.strictEqual(same.headers['access-control-allow-origin'], undefined);
    const site = await request(port, '/api/overview', { headers: { Host: host, 'Sec-Fetch-Site': 'cross-site' } });
    assert.strictEqual(site.status, 403);
    const pre = await request(port, '/api/overview', { method: 'OPTIONS', headers: { Host: host, Origin: 'http://evil.example', 'Access-Control-Request-Method': 'GET' } });
    assert.ok(pre.status === 403 || pre.status === 405);
    assert.strictEqual(pre.headers['access-control-allow-origin'], undefined);
  });
});

test('security: only GET and HEAD are accepted', async () => {
  await withServer({}, async (port) => {
    const host = `127.0.0.1:${port}`;
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      assert.strictEqual((await request(port, '/api/overview', { method, headers: { Host: host } })).status, 405, method);
    }
    assert.strictEqual((await request(port, '/api/health', { method: 'HEAD', headers: { Host: host } })).status, 200);
  });
});

test('security: OC_ALLOWED_HOSTS opts a name in, others stay refused', async () => {
  await withServer({ OC_ALLOWED_HOSTS: 'box.lan' }, async (port) => {
    assert.strictEqual((await request(port, '/api/health', { headers: { Host: `box.lan:${port}` } })).status, 200);
    assert.strictEqual((await request(port, '/api/health', { headers: { Host: `other.lan:${port}` } })).status, 403);
  });
});

test('security: static files cannot escape the public directory', async () => {
  await withServer({}, async (port) => {
    const host = `127.0.0.1:${port}`;
    const paths = ['/../server.js', '/..%2fserver.js', '/%2e%2e/server.js', '/%2e%2e%2fpackage.json', '/..%5cserver.js', '/%00', '/..//..//etc/passwd', '/%E0%A4%A', '/public-evil/x'];
    for (const p of paths) {
      const r = await request(port, p, { headers: { Host: host } });
      assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
      assert.ok(!r.body.includes('createServer') && !r.body.includes('"license"'), p);
    }
    assert.strictEqual((await request(port, '/', { headers: { Host: host } })).status, 200);
  });
});

test('security: sibling directory sharing the public prefix is not served', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ocd-pub-'));
  try {
    fs.mkdirSync(path.join(base, 'public'));
    fs.mkdirSync(path.join(base, 'public-evil'));
    fs.writeFileSync(path.join(base, 'public', 'index.html'), 'ok');
    fs.writeFileSync(path.join(base, 'public-evil', 'secret.txt'), 'leak');
    await withServer({ PUBLIC_DIR: path.join(base, 'public') }, async (port) => {
      const host = `127.0.0.1:${port}`;
      const r = await request(port, '/../public-evil/secret.txt', { headers: { Host: host } });
      assert.notStrictEqual(r.status, 200);
      assert.ok(!r.body.includes('leak'));
    });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('security: responses carry CSP, nosniff and no-referrer', async () => {
  await withServer({}, async (port) => {
    for (const p of ['/', '/api/health']) {
      const r = await request(port, p, { headers: { Host: `127.0.0.1:${port}` } });
      assert.match(r.headers['content-security-policy'], /default-src 'self'/);
      assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
      assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline|unsafe-eval|script-src[^;]*\*/);
      assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
    }
  });
});

test('xss: the front-end never builds HTML from strings', () => {
  const dir = path.join(ROOT, 'public');
  const banned = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval|new Function|srcdoc)\b|setAttribute\(\s*['"]on/;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      assert.ok(!banned.test(line), `${f}:${i + 1}: ${line.trim()}`);
    });
  }
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `${f} has an inline script`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${f} has an inline event handler`);
  }
});
