// Run from this folder: codex exec --json --sandbox read-only "..." | node bridge.mjs
// This viewer only consumes one turn of JSONL. No API keys or command execution.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const activities = new Map([
  ['command_execution', ['运行命令', '命令执行结束']],
  ['file_change', ['修改文件', '文件操作结束']],
  ['mcp_tool_call', ['调用工具', '工具调用结束']],
  ['web_search', ['检索网页', '网页检索结束']],
  ['todo_list', ['更新计划', '计划已更新']],
  ['agent_message', ['撰写回复', '正在整理回复']],
]);

function excerpt(text) {
  // Only the final agent answer may supply display text. Mask common secret formats.
  const cleaned = text.trim().slice(0, 5000)
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*/gi, '[密钥已隐藏]')
    .replace(/^.*(?:api[_-]?key|secret|token|password|authorization|密码|密钥)["']?\s*[:=].*$/gim, '[配置已隐藏]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|Bearer\s+)[A-Za-z0-9_.-]{8,}/gi, '[凭据已隐藏]');
  const chars = [...cleaned];
  return chars.length > 2000 ? chars.slice(0, 1999).join('') + '…' : cleaned;
}

export function observe(input, publish) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  let started = false, done = false, answer = '', hadError = false;
  const send = (phase, kind, title, detail) => {
    if (done) return;
    done = phase !== 'working';
    publish({ phase, kind, title, detail });
  };
  const stop = kind => send('stopped', kind, '任务中断', '未收到完整的成功记录，请检查终端。');
  const fail = kind => send('failed', kind, '任务失败', '请在终端查看错误详情。');
  lines.on('error', () => stop('stream.error'));
  lines.on('close', () => hadError ? fail('error') : stop('stream.ended'));
  lines.on('line', line => {
    if (done || !line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return stop('stream.invalid'); }
    if (typeof event?.type !== 'string') return stop('stream.invalid');
    const { type, item } = event;
    switch (type) {
      case 'thread.started':
        return send('working', type, '会话已连接', '等待 Codex 开始执行任务。');
      case 'turn.started':
        if (started) return stop('stream.invalid');
        started = true;
        return send('working', type, '开始工作', '已收到任务。');
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const activity = activities.get(item?.type);
        if (!activity) return;
        const finished = type === 'item.completed';
        if (finished && item.type === 'agent_message' && typeof item.text === 'string'
            && (item.phase == null || item.phase === 'final_answer')) {
          answer = excerpt(item.text);
        }
        return send('working', type, activity[Number(finished)], '任务仍在进行中。');
      }
      case 'error':
        // Codex can recover from transient errors before the end of a turn.
        hadError = true;
        return send('working', type, '出现错误', '等待 Codex 返回最终状态。');
      case 'turn.failed': return fail(type);
      case 'turn.interrupted':
      case 'turn.cancelled':
      case 'turn.canceled': return stop(type);
      case 'turn.completed': {
        const status = event.turn?.status ?? event.status ?? 'completed';
        if (event.error || event.turn?.error || status === 'failed') return fail(type);
        if (!started || status !== 'completed') return stop(type);
        return send('review', type, '等待验收', answer || '本轮执行结束，请在项目中核对交付物。');
      }
    }
  });
  return lines;
}

const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

export async function serve(input, html) {
  const page = html ?? await readFile(new URL('./index.html', import.meta.url));
  const base = '/' + randomBytes(24).toString('hex') + '/';
  const clients = new Set(), replay = [];
  let serial = 0;
  const broadcast = packet => {
    for (const res of clients) if (!res.write(packet)) res.destroy();
  };
  const server = createServer((req, res) => {
    const h = req.headers, site = h['sec-fetch-site'];
    if (h.host !== host || (h.origin !== undefined && h.origin !== origin)
        || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
      return res.writeHead(403, headers).end();
    }
    if (req.method !== 'GET') return res.writeHead(405, headers).end();
    if (req.url === base) return res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    if (req.url !== base + 'events') return res.writeHead(404, headers).end();
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write(': connected\n\n');
    const last = Number(h['last-event-id']) || 0;
    for (const { id, packet } of replay) if (id > last) res.write(packet);
    clients.add(res);
    res.on('close', () => clients.delete(res));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const host = '127.0.0.1:' + server.address().port, origin = 'http://' + host;
  const pulse = setInterval(() => broadcast(': keepalive\n\n'), 15000);
  const lines = observe(input, event => {
    const id = ++serial;
    const packet = 'id: ' + id + '\ndata: ' + JSON.stringify(event) + '\n\n';
    replay.push({ id, packet });
    if (replay.length > 20) replay.shift();
    broadcast(packet);
  });
  return {
    url: origin + base,
    close() {
      clearInterval(pulse);
      lines.close();
      server.close();
      server.closeAllConnections();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await serve(process.stdin);
  console.log('Pine Office · 本地只读监看\n' + url + '\n任务结束后仍可查看。按 Ctrl+C 关闭。');
}
