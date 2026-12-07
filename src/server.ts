import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import workerApp, { type Bindings } from './index';
import { createLocalD1Database } from './d1-local';

const localDb = createLocalD1Database();
const nodeApp = new Hono<{ Bindings: Bindings }>();

// Forward all API routes to the Worker-compatible Hono app
nodeApp.route('/', workerApp);

// Serve static frontend files from ./public in local Node.js runtime
nodeApp.use('/*', serveStatic({ root: './public' }));
nodeApp.get('*', serveStatic({ path: './public/index.html' }));

const port = Number(process.env.PORT) || 3000;
serve(
  {
    fetch: (request) =>
      nodeApp.fetch(request, {
        DB: localDb,
        ADMIN_PIN: process.env.ADMIN_PIN,
        SESSION_SECRET: process.env.SESSION_SECRET,
      }),
    port,
    hostname: '0.0.0.0',
  },
  (info) => {
    console.log(`Server listening on http://0.0.0.0:${info.port}`);
  }
);
