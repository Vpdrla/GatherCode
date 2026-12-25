// A stand-in for GatherCode's MCP bridge: one tool, whoami. Started by the CLI under test.
import readline from 'node:readline';
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  const reply = (result) => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') reply({ protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'gathercode', version: '1' } });
  else if (m.method === 'tools/list') reply({ tools: [{ name: 'whoami', description: 'Who am I on this team', inputSchema: { type: 'object', properties: {} } }] });
  else if (m.method === 'tools/call') reply({ content: [{ type: 'text', text: 'You are tester.' }] });
  else if (m.id !== undefined) reply({});
});
