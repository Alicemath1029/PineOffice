import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { observe, serve } from './bridge.mjs';

const start = { type: 'turn.started' }, finish = { type: 'turn.completed' };
const line = event => JSON.stringify(event) + '\n';
const reply = text => ({ type: 'item.completed', item: { type: 'agent_message', text } });
async function feed(...events) {
  const observed = [];
  const input = Readable.from(events.map(e => typeof e === 'string' ? e : line(e)));
  await once(observe(input, e => observed.push(e)), 'close');
  return observed;
}

test('only final agent text is shared, with basic masking and a size limit', async () => {
  const events = await feed(
    { type: 'thread.started', thread_id: 'private' }, start,
    { type: 'item.started', item: { type: 'command_execution', command: 'private' } },
    { type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'private' } },
    { type: 'item.completed', item: { type: 'reasoning', text: 'private' } },
    { type: 'item.completed', item: { type: 'agent_message', phase: 'commentary', text: 'private' } },
    reply('完成\nOPENAI_API_KEY=private\n' + '文'.repeat(2500)), finish,
  );
  assert.doesNotMatch(JSON.stringify(events), /private/);
  assert.ok(events.slice(0, -1).every(e => e.phase === 'working'));
  const end = events.at(-1);
  assert.equal(end.phase, 'review');
  assert.equal(end.kind, 'turn.completed');
  assert.match(end.detail, /^完成\n/);
  assert.equal(end.detail.length, 2000);
  for (const e of events) assert.deepEqual(Object.keys(e).sort(), ['detail', 'kind', 'phase', 'title']);
});

test('truncated, cancelled and failed streams cannot be presented as a success', async () => {
  for (const input of [[], [finish], [start], [start, reply('pending')],
    [start, '{truncated\n', finish], [start, { type: 'turn.interrupted' }, finish],
    [start, { ...finish, turn: { status: 'interrupted' } }]]) {
    assert.equal((await feed(...input)).at(-1).phase, 'stopped');
  }
  for (const error of [{ type: 'turn.failed' }, { type: 'error' }, { ...finish, status: 'failed' }]) {
    const events = await feed(start, reply('pending'), { ...error, message: 'private' });
    assert.equal(events.at(-1).phase, 'failed');
    assert.doesNotMatch(JSON.stringify(events), /private|pending/);
  }
});

async function receive(url, count, lastId = 0) {
  const res = await fetch(url + 'events', {
    headers: { 'Last-Event-ID': String(lastId), Origin: new URL(url).origin },
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  let buffer = '';
  const events = [];
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const pieces = (buffer + chunk).split('\n\n');
    buffer = pieces.pop();
    for (const p of pieces) {
      if (p.startsWith(':')) continue;
      const [id, data] = p.split('\n');
      events.push({ id: Number(id.slice(4)), ...JSON.parse(data.slice(6)) });
      if (events.length === count) return events;
    }
  }
  throw new Error('event stream ended early');
}

test('private loopback session denies wrong hosts, origins, paths and writes', async t => {
  const { url, close } = await serve(new PassThrough(), '<p>office</p>');
  t.after(close);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/);
  assert.equal(await (await fetch(url)).text(), '<p>office</p>');
  for (const path of ['bridge.mjs', 'events?x=1', '../', '../events', '%2e%2e/index.html']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal((await fetch(url + 'events', { method: 'POST' })).status, 405);
  for (const headers of [{ Host: 'outside.test' }, { Origin: 'https://outside.test' },
    { Origin: 'null' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const [res] = await once(get(url + 'events', { headers }), 'response');
    res.resume();
    assert.equal(res.statusCode, 403);
  }
});

test('SSE streams live, retains only 20 entries across EOF and resumes by ID', async t => {
  const input = new PassThrough();
  const { url, close } = await serve(input, 'office');
  t.after(close);
  input.write(line(start));
  assert.equal((await receive(url, 1))[0].phase, 'working');
  const activity = { type: 'item.started', item: { type: 'command_execution' } };
  input.write(line(activity).repeat(25));
  input.end(line(reply('完成\n第二行')) + line(finish));
  const recent = await receive(url, 20);
  assert.equal(recent[0].id, 9);
  assert.equal(recent[19].id, 28);
  assert.equal(recent[19].detail, '完成\n第二行');
  assert.deepEqual(await receive(url, 1, 27), [recent[19]]);
});
