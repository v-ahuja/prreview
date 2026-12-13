import postgres from 'npm:postgres@3.4.7';
import { sharingHandler } from '../../../app/src/sharing/handler.js';
import { sharingRepository } from '../../../app/src/sharing/repository.js';
import { githubClient } from '../../../app/src/sharing/github.js';

function required(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

// Use a dedicated login with membership in walkthrough_backend, via
// Supavisor transaction pooling. Do not use the postgres owner or service-role key.
const sql = postgres(required('SHARING_DATABASE_URL'), { prepare: false, max: 1,
  idle_timeout: 20, connect_timeout: 10 });
const adapter = (client: typeof sql) => ({query: async (query: string, values: Parameters<typeof sql.unsafe>[1] = []) => ({ rows: await client.unsafe(query, values) })});
const db = { ...adapter(sql), transaction: (work: (tx: ReturnType<typeof adapter>) => Promise<unknown>) => sql.begin(tx => work(adapter(tx as unknown as typeof sql))) };

Deno.serve(sharingHandler({ repository: sharingRepository(db), github: githubClient(),
  encryptionKey: required('SHARING_ENCRYPTION_KEY'), viewerOrigin: required('SHARING_VIEWER_ORIGIN'),
  webhookSecret:required('SHARING_WEBHOOK_SECRET'),pathPrefix: '/sharing', clientAddress: (request: Request) => request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown',
  oauth: { clientId:required('SHARING_GITHUB_CLIENT_ID'),clientSecret:required('SHARING_GITHUB_CLIENT_SECRET'),
    apiOrigin:required('SHARING_API_ORIGIN'),pathPrefix:'/functions/v1/sharing' } }));
