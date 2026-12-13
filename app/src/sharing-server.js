import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { database } from './db.js';
import { sharingRepository } from './sharing/repository.js';
import { sharingHandler } from './sharing/handler.js';
import { githubClient } from './sharing/github.js';
import { Readable } from 'node:stream';

// Node fallback for the same Fetch handler. No generator or worker is imported.
export function createSharingServer(options) {
  const handle = sharingHandler({ ...options, clientAddress: request => request.headers.get('x-walkthrough-client-ip') || 'unknown' });
  return http.createServer(async (req, res) => {
    try {
      const incoming = new Headers(req.headers);
      incoming.set('x-walkthrough-client-ip', req.socket.remoteAddress || 'unknown');
      const request = new Request(`${options.oauth?.apiOrigin || 'http://sharing.local'}${req.url}`, {
        method: req.method, headers: incoming,
        ...(!['GET','HEAD'].includes(req.method) ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
      const response = await handle(request);
      const headers = Object.fromEntries(response.headers);
      if (response.headers.getSetCookie().length) headers['set-cookie'] = response.headers.getSetCookie();
      res.writeHead(response.status, headers);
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
    webhookSecret:process.env.SHARING_WEBHOOK_SECRET, encryptionKey: process.env.SHARING_ENCRYPTION_KEY, viewerOrigin: process.env.SHARING_VIEWER_ORIGIN,
    oauth: process.env.SHARING_GITHUB_CLIENT_ID ? { clientId:process.env.SHARING_GITHUB_CLIENT_ID,
      clientSecret:process.env.SHARING_GITHUB_CLIENT_SECRET,apiOrigin:process.env.SHARING_API_ORIGIN } : undefined });
  server.listen(Number(process.env.PORT || 3001), process.env.HOST || '127.0.0.1');
}
