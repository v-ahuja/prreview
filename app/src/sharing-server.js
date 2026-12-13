import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { database } from './db.js';
import { sharingRepository } from './sharing/repository.js';
import { sharingHandler } from './sharing/handler.js';
import { githubClient } from './sharing/github.js';

// Node fallback for the same Fetch handler. No generator or worker is imported.
export function createSharingServer(options) {
  const handle = sharingHandler(options);
  return http.createServer(async (req, res) => {
    try {
      const request = new Request(`http://sharing.local${req.url}`, { method: req.method, headers: req.headers });
      const response = await handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Sharing is temporarily unavailable.' }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of ['SHARING_DATABASE_URL', 'SHARING_ENCRYPTION_KEY', 'SHARING_VIEWER_ORIGIN'])
    if (!process.env[name]) throw new Error(`Missing ${name}`);
  const db = database(process.env.SHARING_DATABASE_URL);
  const server = createSharingServer({ repository: sharingRepository(db), github: githubClient(),
    encryptionKey: process.env.SHARING_ENCRYPTION_KEY, viewerOrigin: process.env.SHARING_VIEWER_ORIGIN });
  server.listen(Number(process.env.PORT || 3001), process.env.HOST || '127.0.0.1');
}
