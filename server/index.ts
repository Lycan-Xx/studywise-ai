// Load environment variables and the log format FIRST, before any other imports
import './config.js';

import express from 'express';
import cors from 'cors';
import router from './routes';
import { createLogger } from './lib/logger.js';
import { requestLogger } from './lib/requestLog.js';
import { startPriceRefresh } from './lib/pricing.js';
import {
  printBanner,
  runAndPrintChecks,
  interactiveEnabled,
  startKeyboard,
  installShutdownHandlers,
} from './lib/devConsole.js';

const log = createLogger('server');
const app = express();
const PORT = parseInt(process.env.PORT || '5000', 10);
const isProduction = process.env.NODE_ENV === 'production';

// Middleware
app.use(cors({
  origin: true,
  credentials: true
}));

// One log line per request (first, so requests rejected by the body parser are logged too)
app.use(requestLogger());

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Browsers may keep API responses but must check them with the server before
// reuse. Express sends an ETag, so unchanged data comes back as an empty
// 304 instead of the whole payload. "private" keeps shared caches out.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') res.set('Cache-Control', 'private, no-cache');
  next();
});

// API routes
app.use('/api', router);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Database check endpoint (details only outside production: it needs no login)
app.get('/api/db-check', async (req, res) => {
  try {
    const { supabase } = await import('./lib/supabase.js');
    const { error } = await supabase.from('courses').select('id', { head: true }).limit(1);

    if (error) {
      return res.status(503).json({
        status: 'error',
        message: 'Database tables not found or not accessible',
        ...(isProduction ? {} : { error: error.message }),
      });
    }
    return res.json({ status: 'ok', message: 'Database tables exist and are accessible' });
  } catch (error) {
    return res.status(503).json({
      status: 'error',
      message: 'Failed to check database',
      ...(isProduction ? {} : { error: error instanceof Error ? error.message : 'Unknown error' }),
    });
  }
});

// Global error handling middleware
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload Too Large', message: 'The request is too large.' });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Bad Request', message: 'The request body is not valid JSON.' });
  }
  log.error(`Unhandled error on ${req.method} ${req.originalUrl}:`, err);
  res.status(500).json({
    error: 'Internal Server Error',
    // Internal error messages can reveal implementation details; keep them local
    message: isProduction ? 'Something went wrong on our side.' : (err instanceof Error ? err.message : 'Unknown error occurred'),
  });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  printBanner(PORT);
  startPriceRefresh(); // list prices for the usage log
  void runAndPrintChecks().then(() => {
    if (interactiveEnabled()) startKeyboard(server);
  });
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    log.error(`Port ${PORT} is already in use — another server is probably still running. Stop it, or start with PORT=${PORT + 1}.`);
  } else {
    log.error('Server failed to start:', err);
  }
  process.exit(1);
});

installShutdownHandlers(server);

process.on('unhandledRejection', (reason) => log.error('Unhandled promise rejection:', reason));

// Add TypeScript declaration for req.user
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email?: string;
        user_metadata?: Record<string, any>;
      };
    }
  }
}

export default app;
