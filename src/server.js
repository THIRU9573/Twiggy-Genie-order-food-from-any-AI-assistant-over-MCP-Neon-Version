import express from 'express';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { createCommerce, Problem, tools } from './commerce.js';
import { allergenNames, cities } from './catalog.js';
import { createGenie } from './genie.js';

function messageFor(error) {
  if (error instanceof z.ZodError) return error.issues.map(issue =>
    [issue.path.join('.'), issue.message].filter(Boolean).join(': ')).join('; ');
  if (error instanceof Problem) return error.message;
  console.error('Twiggy request failed', error.code ?? error.name);
  return 'An unexpected server error occurred.';
}

export async function connectMcp(url, token) {
  const client = new Client({ name: 'twiggy-genie-client', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }));
  return client;
}

function createApp({ enableEval, ...commerceOptions }) {
  const commerce = createCommerce(commerceOptions);
  const genie = createGenie(commerce.chatState, commerce.loadCatalog);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '24kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api') || req.path === '/mcp') res.set('Cache-Control', 'no-store');
    next();
  });
  const auth = async (req, res, next) => {
    req.token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    req.user = await commerce.authenticate(req.token);
    next();
  };
  const attempts = new Map();
  const rateLimit = (req, res, next) => {
    const minute = Math.floor(Date.now() / 60000);
    for (const [address, entry] of attempts) if (entry.minute !== minute) attempts.delete(address);
    const entry = attempts.get(req.ip) ?? { minute, count: 0 };
    attempts.set(req.ip, entry);
    if (++entry.count > 120) throw new Problem('Too many requests. Try again in a minute.', 429);
    next();
  };
  app.get('/api/health', async (req, res) => {
    await commerce.ready();
    res.json({ ok: true });
  });
  app.get('/api/options', (req, res) => res.json({ cities, allergens: allergenNames, demo: enableEval }));
  if (enableEval) app.post('/api/eval/token', rateLimit, async (req, res) => res.status(201).json(await commerce.evalToken(req.body)));
  app.post('/api/signup', rateLimit, async (req, res) => res.status(201).json(await commerce.signup(req.body)));
  app.post('/api/login', rateLimit, async (req, res) => res.json(await commerce.login(req.body)));
  app.get('/api/profile', auth, (req, res) => res.json({ ...req.user.profile, email: req.user.email }));
  app.get('/api/restaurants', auth, async (req, res) => {
    const { min_price, max_price, max_eta, min_rating, veg, ...query } = req.query;
    res.json(await commerce.call(req.user, 'search_restaurants', {
      ...query, min_price: min_price === undefined ? undefined : Number(min_price),
      max_price: max_price === undefined ? undefined : Number(max_price),
      max_eta: max_eta === undefined ? undefined : Number(max_eta),
      min_rating: min_rating === undefined ? undefined : Number(min_rating),
      veg: veg === undefined ? undefined : z.enum(['true', 'false']).parse(veg) === 'true'
    }));
  });
  app.get('/api/restaurants/:id/menu', auth, async (req, res) =>
    res.json(await commerce.call(req.user, 'get_menu', { restaurant_id: req.params.id })));
  app.get('/api/cart', auth, async (req, res) => res.json(await commerce.call(req.user, 'view_cart', {})));
  app.post('/api/cart', auth, async (req, res) => res.json(await commerce.call(req.user, 'add_to_cart', req.body)));
  app.post('/api/orders/preview', auth, async (req, res) => res.json(await commerce.call(req.user, 'preview_order', req.body ?? {})));
  app.post('/api/orders', auth, async (req, res) => res.status(201).json(await commerce.call(req.user, 'place_order', req.body)));
  app.get('/api/orders', auth, async (req, res) => {
    const page = z.object({
      limit: z.coerce.number().int().min(1).max(50).default(20),
      offset: z.coerce.number().int().nonnegative().default(0)
    }).parse(req.query);
    res.json(await commerce.orderHistory(req.user, page));
  });
  app.get('/api/orders/:id', auth, async (req, res) =>
    res.json(await commerce.call(req.user, 'track_order', { order_id: req.params.id })));
  app.post('/api/orders/:id/cancel', auth, async (req, res) =>
    res.json(await commerce.call(req.user, 'cancel_order', { order_id: req.params.id })));

  app.all('/mcp', auth, async (req, res) => {
    if (req.get('origin') && req.get('origin') !== process.env.MCP_ALLOWED_ORIGIN) {
      throw new Problem('Origin forbidden.', 403);
    }
    const server = new McpServer({ name: 'twiggy-commerce', version: '1.0.0' });
    for (const [name, spec] of Object.entries(tools)) {
      server.registerTool(name, { description: spec.description, inputSchema: spec.input, outputSchema: spec.output }, async args => {
        try {
          const data = await commerce.call(req.user, name, args);
          return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: messageFor(error) }] };
        }
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.post('/api/chat', auth, async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(1000) }).parse(req.body);
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emit = event => {
      if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      const result = await genie({ user: req.user, message, emit,
        invoke: (name, args) => commerce.call(req.user, name, args) });
      for (const match of result.text.matchAll(/\S+\s*/g)) emit({ type: 'delta', text: match[0] });
      emit({ type: 'reply', ...result });
    } catch (error) {
      emit({ type: 'reply', kind: 'error', text: messageFor(error) });
    } finally {
      res.end();
    }
  });
  app.get('/api/orders/:id/live', auth, async (req, res) => {
    const track = () => commerce.call(req.user, 'track_order', { order_id: req.params.id });
    let order = await track();
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let previous;
    let lastFrameAt = 0;
    let timer;
    function write() {
      if (res.destroyed) return;
      const now = Date.now();
      if (order.status !== previous) {
        res.write(`data: ${JSON.stringify(order)}\n\n`);
        lastFrameAt = now;
      } else if (now - lastFrameAt >= 10000) {
        res.write(': heartbeat\n\n');
        lastFrameAt = now;
      }
      previous = order.status;
      if (['DELIVERED', 'CANCELLED'].includes(order.status)) res.end();
      else timer = setTimeout(async () => {
        try { order = await track(); write(); }
        catch (error) { messageFor(error); res.end(); }
      }, 1000);
    }
    res.on('close', () => clearTimeout(timer));
    write();
  });
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof z.ZodError ? 400 : error.status ?? 500;
    if (status === 401) res.set('WWW-Authenticate', 'Bearer');
    res.status(status).json({ error: status === 400 && error.type === 'entity.parse.failed' ?
      'Invalid JSON body.' : messageFor(error) });
  });
  return { app, commerce };
}

let deployedApp;
export default function handler(req, res) {
  if (!process.env.DATABASE_URL && process.env.VERCEL) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Set DATABASE_URL to the Neon connection in deployment settings.' }));
  }
  deployedApp ??= createApp({ enableEval: process.env.ENABLE_EVAL_TOKEN === '1' }).app;
  return deployedApp(req, res);
}

export async function start({ port = Number(process.env.PORT ?? 3000), host = process.env.HOST ?? '127.0.0.1',
  enableEval = process.env.ENABLE_EVAL_TOKEN !== '0', ...commerceOptions } = {}) {
  const { app, commerce } = createApp({ enableEval, ...commerceOptions });
  try { await commerce.ready(); }
  catch (error) { await commerce.close(); throw error; }
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(port, host, () => resolve(instance));
    instance.once('error', reject);
  });
  const base = `http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${server.address().port}`;
  return { url: base, close: async () => {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
    await commerce.close();
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = await start();
    console.log(`Twiggy Genie is running at ${server.url}`);
  } catch (error) {
    console.error('Twiggy Genie could not start', error.code ?? error.name);
    process.exitCode = 1;
  }
}
