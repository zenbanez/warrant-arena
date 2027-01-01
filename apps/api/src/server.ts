import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
const defaultStaticDir = resolve(here, '../../web/dist');

const port = Number.parseInt(process.env.PORT ?? '8787', 10);
const staticDir = process.env.STATIC_DIR ?? defaultStaticDir;

const app = createApp({
  serverApiKey: process.env.GEMINI_API_KEY,
  staticDir,
});

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`WarrantArena API listening on http://0.0.0.0:${info.port}`);
});
