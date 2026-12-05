'use strict';

// All network responses in this file are local mocks. No credentials or API
// endpoints belonging to a real account are used during these tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const createCloudTransport = require('../runtime.cjs');

const HOST = 'https://tavern.example/chat';
const RELAY = 'https://relay.example';
const KEY_A = 'unit-test-key-alpha';
const KEY_B = 'unit-test-key-beta';
const profile = (extra = {}) => ({
  url: RELAY + '/v1', key: KEY_A, model: 'unit-test-model',
  apiFormat: 'openai', temperature: 0.6, ...extra,
});
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json' },
});

function setup(handler, options = {}) {
  const calls = [];
  let host = HOST;
  let csrf = 'test-csrf-a';
  const transport = createCloudTransport({
    resolveHost: () => host,
    getHeaders: () => ({ 'X-CSRF-Token': csrf }),
    ...options,
    fetchImpl: async (input, init) => {
      calls.push({ input: String(input), init });
      return handler(input, init);
    },
  });
  return { transport, calls, setHost: value => { host = value; }, setCSRF: value => { csrf = value; } };
}

for (const suffix of ['', '/v1', '/v1/', '/v1/models', '/v1/models/', '/v1/chat/completions', '/v1\\']) {
  test('normalizes OpenAI API base ' + JSON.stringify(suffix), () => {
    const { transport } = setup(() => json({}));
    assert.equal(transport.normalizeBase(RELAY + suffix), RELAY + '/v1');
  });
}

test('preserves a versioned API base rather than appending duplicate v1', () => {
  const { transport } = setup(() => json({}));
  assert.equal(transport.normalizeBase(RELAY + '/api/v2/models'), RELAY + '/api/v2');
});

test('rejects basic-auth URL credentials and non-HTTP API addresses', () => {
  const { transport } = setup(() => json({}));
  assert.throws(() => transport.normalizeBase('https://user:pass@relay.example/v1'));
  assert.throws(() => transport.normalizeBase('file:///tmp/models'));
});

test('parses real IDs in data, models, array and nested data shapes', () => {
  const { transport } = setup(() => json({}));
  for (const value of [
    { data: [{ id: 'zeta' }, { id: 'alpha' }, { id: 'zeta' }] },
    { models: [{ name: 'zeta' }, 'alpha', { id: 'zeta' }] },
    ['zeta', { id: 'alpha' }, 'zeta'],
    { data: { models: ['zeta', 'alpha', 'zeta'] } },
    { data: ['zeta', 'alpha', 'zeta'] },
  ]) assert.deepEqual(transport.modelIds(value), ['alpha', 'zeta']);
});

test('model listing goes through current tavern status endpoint with CSRF', async () => {
  const { transport, calls } = setup(() => json({ data: [{ id: 'real-z' }, { id: 'real-a' }] }));
  assert.deepEqual(await transport.models(profile()), ['real-a', 'real-z']);
  assert.equal(calls.length, 1);
  const { input, init } = calls[0];
  assert.equal(input, 'https://tavern.example/api/backends/chat-completions/status');
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'same-origin');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('x-csrf-token'), 'test-csrf-a');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.equal(headers.has('authorization'), false);
  const body = JSON.parse(init.body);
  assert.equal(body.chat_completion_source, 'custom');
  assert.equal(body.custom_url, RELAY + '/v1');
  assert.deepEqual(JSON.parse(body.custom_include_headers), { Authorization: 'Bearer ' + KEY_A });
  assert.equal(input.includes(KEY_A), false);
  assert.doesNotMatch(input, /127\.0\.0\.1|localhost|jsdelivr/);
});

test('host, CSRF, relay URL and key are re-resolved for every request', async () => {
  const { transport, calls, setHost, setCSRF } = setup(() => json({ data: ['current-model'] }));
  await transport.models(profile());
  setHost('https://new-tavern.example/another-chat');
  setCSRF('test-csrf-b');
  await transport.models(profile({ url: RELAY + '/v2/models', key: KEY_B }));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input, 'https://new-tavern.example/api/backends/chat-completions/status');
  assert.equal(new Headers(calls[1].init.headers).get('x-csrf-token'), 'test-csrf-b');
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.custom_url, RELAY + '/v2');
  assert.deepEqual(JSON.parse(body.custom_include_headers), { Authorization: 'Bearer ' + KEY_B });
  assert.equal(calls[1].init.body.includes(KEY_A), false);
});

test('requires explicit model-list URL and key before sending requests', async () => {
  const { transport, calls } = setup(() => json({ data: ['unused'] }));
  await assert.rejects(transport.models(profile({ url: '' })));
  await assert.rejects(transport.models(profile({ key: '' })));
  assert.equal(calls.length, 0);
});

test('returns actual HTTP 401 errors without fabricating a model list', async () => {
  const { transport } = setup(() => json({ error: { message: 'incorrect API key' } }, 401));
  await assert.rejects(transport.models(profile()), /401/);
});

test('detects upstream error objects wrapped in HTTP 200', async () => {
  const { transport } = setup(() => json({ error: { message: 'quota exhausted' } }));
  await assert.rejects(transport.models(profile()), /quota exhausted/);
});

test('detects tavern HTTP 200 error=true and nested empty data status response', async () => {
  const { transport } = setup(() => json({ error: true, data: { data: [] } }));
  await assert.rejects(transport.models(profile()));
});

test('rejects empty actual result instead of hardcoded provider fallbacks', async () => {
  const { transport } = setup(() => json({ data: [] }));
  await assert.rejects(transport.models(profile()));
});

test('rejects non-JSON login/error HTML', async () => {
  const { transport } = setup(() => new Response('<html>please log in</html>', {
    headers: { 'content-type': 'text/html' },
  }));
  await assert.rejects(transport.models(profile()));
});

test('redacts exact key from model error messages', async () => {
  const { transport } = setup(() => json({ error: { message: 'invalid credential ' + KEY_A } }, 401));
  await assert.rejects(transport.models(profile()), error => {
    assert.equal(error.message.includes(KEY_A), false);
    assert.match(error.message, /401/);
    return true;
  });
});

test('model timeout aborts transport and returns no fallback data', async () => {
  const { transport } = setup((_input, init) => new Promise((_resolve, reject) => {
    if (init.signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }), { modelsTimeoutMs: 20 });
  await assert.rejects(transport.models(profile()));
});

test('generation uses tavern custom backend and returns original response', async () => {
  const expected = new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  const { transport, calls } = setup(() => expected);
  const messages = [{ role: 'user', content: 'hello from test' }];
  const controller = new AbortController();
  const response = await transport.chat(profile(), messages, controller.signal);
  assert.equal(response, expected);
  assert.equal(calls.length, 1);
  const { input, init } = calls[0];
  assert.equal(input, 'https://tavern.example/api/backends/chat-completions/generate');
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.signal, controller.signal);
  assert.equal(new Headers(init.headers).get('x-csrf-token'), 'test-csrf-a');
  const body = JSON.parse(init.body);
  assert.equal(body.chat_completion_source, 'custom');
  assert.equal(body.custom_url, RELAY + '/v1');
  assert.equal(body.model, 'unit-test-model');
  assert.equal(body.temperature, 0.6);
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, messages);
  assert.deepEqual(JSON.parse(body.custom_include_headers), { Authorization: 'Bearer ' + KEY_A });
  assert.equal(input.includes(KEY_A), false);
});

test('generation abort signal stays owned by original Stop control', async () => {
  const controller = new AbortController();
  const { transport, calls } = setup((_input, init) => new Promise((_resolve, reject) => {
    if (init.signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const pending = transport.chat(profile(), [{ role: 'user', content: 'stop test' }], controller.signal);
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
  assert.equal(calls[0].init.signal, controller.signal);
});

test('JSON reader returns ordinary OpenAI completion payload', async () => {
  const { transport } = setup(() => json({}));
  const payload = { choices: [{ message: { content: 'ok' } }] };
  assert.deepEqual(await transport.json(json(payload), KEY_A), payload);
});

test('JSON reader aggregates SSE chunks, comments, Unicode and DONE', async () => {
  const { transport } = setup(() => json({}));
  const text = [
    ': keepalive', '',
    'data: {"choices":[{"delta":{"role":"assistant"}}]}', '',
    'data: {"choices":[{"delta":{"content":"你好"}}]}', '',
    'data: {"choices":[{"delta":{"content":"，world"}}]}', '',
    'data: [DONE]', '',
  ].join('\r\n');
  const result = await transport.json(new Response(text, { headers: { 'content-type': 'text/event-stream' } }), KEY_A);
  assert.equal(result.choices[0].message.content, '你好，world');
});

test('JSON reader detects streamed error and redacts exact key', async () => {
  const { transport } = setup(() => json({}));
  const text = 'data: ' + JSON.stringify({ error: { message: 'bad credential ' + KEY_A } }) + '\n\n';
  await assert.rejects(transport.json(new Response(text, { headers: { 'content-type': 'text/event-stream' } }), KEY_A), error => {
    assert.equal(error.message.includes(KEY_A), false);
    assert.match(error.message, /bad credential/);
    return true;
  });
});

test('JSON reader rejects HTTP and embedded JSON errors', async () => {
  const { transport } = setup(() => json({}));
  await assert.rejects(transport.json(json({ error: { message: 'denied' } }, 403), KEY_A), /403/);
  await assert.rejects(transport.json(json({ error: { message: 'quota issue' } }), KEY_A), /quota issue/);
});

test('opaque script frame uses parent-bound fetch and re-resolves replacement parent/CSRF', async () => {
  let csrf = 'parent-csrf-a';
  const calls = [];
  let frameCalls = 0;
  function parentWindow(href, id, directHeaders = false) {
    const headers = () => ({ 'X-CSRF-Token': csrf });
    return {
      location: { href },
      SillyTavern: directHeaders ? { getRequestHeaders: headers } : {
        getContext: () => ({ getRequestHeaders: headers }),
      },
      fetch(input, init) {
        calls.push({ owner: this, input: String(input), init });
        return Promise.resolve(json({ data: [{ id }] }));
      },
    };
  }
  const parentA = parentWindow('https://cloud.example/chat', 'parent-a-model');
  const sandbox = {
    URL, AbortController, setTimeout, clearTimeout,
    location: { href: 'about:srcdoc' },
    parent: parentA, top: parentA,
    fetch() { frameCalls++; throw new Error('opaque frame fetch must not be used'); },
  };
  const transport = vm.runInNewContext('(' + createCloudTransport.toString() + ')()', sandbox);
  assert.deepEqual(Array.from(await transport.models(profile())), ['parent-a-model']);
  assert.equal(frameCalls, 0);
  assert.equal(calls[0].owner, parentA);
  assert.equal(calls[0].input, 'https://cloud.example/api/backends/chat-completions/status');
  assert.equal(new Headers(calls[0].init.headers).get('x-csrf-token'), 'parent-csrf-a');
  assert.equal(calls[0].init.credentials, 'same-origin');

  csrf = 'parent-csrf-b';
  const parentB = parentWindow('https://next-cloud.example/new-chat', 'parent-b-model', true);
  sandbox.parent = parentB;
  assert.deepEqual(Array.from(await transport.models(profile({ key: KEY_B }))), ['parent-b-model']);
  assert.equal(frameCalls, 0);
  assert.equal(calls[1].owner, parentB);
  assert.equal(calls[1].input, 'https://next-cloud.example/api/backends/chat-completions/status');
  assert.equal(new Headers(calls[1].init.headers).get('x-csrf-token'), 'parent-csrf-b');
  assert.deepEqual(JSON.parse(JSON.parse(calls[1].init.body).custom_include_headers), {
    Authorization: 'Bearer ' + KEY_B,
  });
});

test('host discovery tolerates inaccessible parent and uses accessible top window fetch', async () => {
  const calls = [];
  const top = {
    location: { href: 'https://top-cloud.example/' },
    SillyTavern: { getRequestHeaders: () => ({ 'X-CSRF-Token': 'top-csrf' }) },
    fetch(input, init) {
      calls.push({ owner: this, input: String(input), init });
      return Promise.resolve(json({ data: ['top-model'] }));
    },
  };
  const sandbox = {
    URL, AbortController, setTimeout, clearTimeout, top,
    location: { href: 'about:srcdoc' },
    fetch() { throw new Error('frame fetch must not be used'); },
  };
  Object.defineProperty(sandbox, 'parent', { get() { throw new Error('cross-origin parent access'); } });
  const transport = vm.runInNewContext('(' + createCloudTransport.toString() + ')()', sandbox);
  assert.deepEqual(Array.from(await transport.models(profile())), ['top-model']);
  assert.equal(calls[0].owner, top);
  assert.equal(calls[0].input, 'https://top-cloud.example/api/backends/chat-completions/status');
  assert.equal(new Headers(calls[0].init.headers).get('x-csrf-token'), 'top-csrf');
});
