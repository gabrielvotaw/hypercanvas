// A Codex stdio tool scoped to the paired board. No shell commands or arbitrary URLs.
import { createInterface } from 'node:readline';

const tool = {
  name: 'board',
  description: 'Read and update the connected hypercanvas board. Use inbox once for new feedback. Use reply/ID with body text to answer a question. Use guide for all commands.',
  inputSchema: { type: 'object', properties: {
    command: { type: 'string', description: 'Relative command such as inbox, show/ID, reply/ID, add?color=green or guide' },
    body: { type: 'string', description: 'Note, reply, edit, JSON for compare, or base64 media for upload. Read results/ID after reveal.' },
  }, required: ['command'], additionalProperties: false },
};
const result = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

async function call({ name, arguments: input }) {
  if (name !== tool.name || typeof input?.command !== 'string') throw Error('Unknown tool');
  const [route, query] = input.command.split('?');
  if (!/^(guide|ls|show|section|find|inbox|settled|add|reply|edit|done|connect|rm|tidy|settle|unsettle|compare|results|upload)(\/[\w-]+){0,2}$/.test(route)) throw Error('Use a relative board command');
  const url = new URL((process.env.HYPERCANVAS_AGENT ?? process.env.TACKBOARD_AGENT) + (route === 'guide' ? '' : '/' + route));
  url.search = query || '';
  url.searchParams.delete('wait');
  url.searchParams.set('as', 'Codex');
  if (route === 'upload') url.searchParams.set('encoding', 'base64');
  const write = /^(add|reply|edit|done|connect|rm|tidy|settle|unsettle|compare|upload)(\/|$)/.test(route);
  const response = await fetch(url, { method: write ? 'POST' : 'GET', body: write ? input.body : undefined,
    headers: process.env.HYPERCANVAS_SESSION ? { 'x-hypercanvas-session': process.env.HYPERCANVAS_SESSION } : {},
    signal: AbortSignal.timeout(15000), redirect: 'error' });
  return result(await response.text(), !response.ok);
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id == null) continue;
  const reply = { jsonrpc: '2.0', id };
  try {
    if (method === 'initialize') reply.result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'hypercanvas', version: '1.0.0' } };
    else if (method === 'tools/list') reply.result = { tools: [tool] };
    else if (method === 'tools/call') reply.result = await call(params);
    else if (method === 'ping') reply.result = {};
    else reply.error = { code: -32601, message: 'Unknown method' };
  } catch (error) { reply.result = result(error.message, true); }
  console.log(JSON.stringify(reply));
}
