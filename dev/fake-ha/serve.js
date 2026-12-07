// Serves the fake Home Assistant pages (/ chores, /floor the floor plan) and Hearth's cards file, never cached, on http://127.0.0.1:8765/
const http = require('http');
const fs = require('fs');
const path = require('path');
const CARDS = path.join(__dirname, '..', '..', 'custom_components', 'hearth', 'frontend', 'hearth.js');
const PORT = Number(process.argv[2]) || 8765;
http
  .createServer((req, res) => {
    const url = req.url.split('?')[0];
    const file = url.endsWith('/hearth.js') ? CARDS : path.join(__dirname, url === '/floor' ? 'floor.html' : 'index.html');
    fs.readFile(file, (err, body) => {
      if (err) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html', 'Cache-Control': 'no-store' });
      res.end(body);
    });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Fake Home Assistant on http://127.0.0.1:${PORT}/`));
