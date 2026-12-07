import type { RequestHandler } from 'express';
import { c, createLogger } from './logger.js';

const log = createLogger('http');

export const requestStats = {
  startedAt: Date.now(),
  total: 0,
  inFlight: 0,
  byClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 } as Record<string, number>,
  totalMs: 0,
  slowest: null as null | { method: string; path: string; ms: number; status: number },
};

/** Shorten UUIDs in paths so lines stay readable: /api/tests/1a2b3c4d…/result */
export function shortPath(url: string): string {
  return url
    .split('?')[0]
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => `${id.slice(0, 8)}…`);
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** One line per request: method, path, status, duration. Health checks only at debug level. */
export function requestLogger(): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    const started = process.hrtime.bigint();
    requestStats.inFlight++;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      requestStats.inFlight--;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const status = res.headersSent ? res.statusCode : 499; // 499: client went away first
      const path = shortPath(req.originalUrl);

      requestStats.total++;
      requestStats.totalMs += ms;
      requestStats.byClass[`${Math.floor(status / 100)}xx`] = (requestStats.byClass[`${Math.floor(status / 100)}xx`] ?? 0) + 1;
      if (!requestStats.slowest || ms > requestStats.slowest.ms) {
        requestStats.slowest = { method: req.method, path, ms, status };
      }

      const statusText = status >= 500 ? c.red(String(status)) : status >= 400 ? c.yellow(String(status)) : c.green(String(status));
      const dur = ms > 10_000 ? c.yellow(formatDuration(ms)) : c.gray(formatDuration(ms));
      const line = `${req.method.padEnd(6)} ${path} ${c.gray('→')} ${statusText} ${c.gray('·')} ${dur}`;

      if (req.path === '/health') log.debug(line);
      else if (status >= 500) log.error(line);
      else if (status >= 400 && status !== 401 && status !== 404) log.warn(line);
      else log.info(line);
    };

    res.on('finish', finish);
    res.on('close', finish);
    next();
  };
}
