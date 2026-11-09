import http from 'node:http';

const port = Number(process.env.PORT || 4321);

const page = `<!doctype html><meta charset="utf-8"><title>Demo</title>
<style>body{font:15px/1.6 system-ui;margin:48px;color:#111}
h1{font-size:28px;margin:0 0 8px}code{background:#f2f2ef;padding:2px 6px;border-radius:3px}</style>
<h1>Demo 示例项目</h1>
<p>这个页面由 <code>node scripts/dev.mjs</code> 提供，用来验证 DevDeck 的启动 / 停止 / 日志。</p>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
  console.log(`${new Date().toISOString()} ${req.method} ${req.url} 200`);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`dev server listening on http://127.0.0.1:${port}`);
});

setInterval(() => console.log(`heartbeat ${new Date().toLocaleTimeString('zh-CN')}`), 15000);

process.on('SIGTERM', () => server.close(() => process.exit(0)));
