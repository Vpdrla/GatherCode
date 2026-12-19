// HTTP side of the bridge: the stdio MCP servers and the Claude mail hook call these routes.

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function readJson(req) {
  const raw = await readBody(req);
  return raw ? JSON.parse(raw) : {};
}

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// getContext() → { handle(member, tool, args), board, members: Map } | null
export function createBridgeRouter({ token, getContext }) {
  return async function route(req, res) {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/bridge/')) return false;
    if (req.headers['x-gc-token'] !== token) {
      send(res, 401, { text: 'unauthorized', isError: true });
      return true;
    }
    const ctx = getContext();
    if (!ctx) {
      send(res, 409, { text: 'no active GatherCode session', isError: true });
      return true;
    }
    const known = (m) => typeof m === 'string' && ctx.members.has(m);
    try {
      if (req.method === 'POST' && url.pathname === '/bridge/call') {
        const { member, tool, args } = await readJson(req);
        if (!known(member)) return send(res, 400, { text: `unknown member ${member}`, isError: true }), true;
        send(res, 200, await ctx.handle(member, String(tool), args ?? {}));
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/bridge/unread') {
        const member = url.searchParams.get('member');
        if (!known(member)) return send(res, 400, { messages: [] }), true;
        send(res, 200, { messages: ctx.board.unread(member, { consume: url.searchParams.get('consume') === '1' }) });
        return true;
      }
      send(res, 404, { text: 'not found', isError: true });
    } catch (e) {
      send(res, 500, { text: e.message, isError: true });
    }
    return true;
  };
}
