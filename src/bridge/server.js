// Localhost-only HTTP server the bridge processes call back to.
import http from 'node:http';
import crypto from 'node:crypto';
import { createBridgeRouter } from './http.js';

// extraHosts: other names the bridge is reached by (host.docker.internal from a sandbox on macOS).
export async function startBridgeServer({ getContext, port = 0, extraHosts = [] }) {
  const token = crypto.randomBytes(24).toString('hex');
  const route = createBridgeRouter({ token, getContext });
  let allowedHosts = new Set();
  const server = http.createServer(async (req, res) => {
    if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end('{"text":"forbidden host","isError":true}');
      return;
    }
    if (!(await route(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  server.keepAliveTimeout = 1000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const p = server.address().port;
  allowedHosts = new Set([`127.0.0.1:${p}`, `localhost:${p}`, ...extraHosts.map((h) => `${h}:${p}`)]);
  return {
    url: `http://127.0.0.1:${p}`,
    token,
    port: p,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
