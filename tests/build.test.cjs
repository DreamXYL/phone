'use strict';

// Exercise source extracted from the delivered bundle, not a hand-written copy.
// No real API calls or API credentials are used in this test file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const filename = path.join(root, 'index.cloud.js');
const code = fs.readFileSync(filename, 'utf8');
const original = fs.readFileSync(path.join(root, 'upstream', 'index.original.js'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'build-manifest.json'), 'utf8'));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function modelLoaderSandbox(implementation) {
  const start = code.indexOf('async function ID(e){');
  const end = code.indexOf('function TD(){', start);
  assert.ok(start >= 0 && end > start, 'actual ID/TD function boundaries must exist');
  const requestsDeclaration = code.match(/const __phoneModelRequests=\{[^;]+\};/);
  assert.ok(requestsDeclaration, 'actual model request counter declaration must exist');
  const values = new Map();
  const notifications = { success: [], error: [], warning: [] };
  const calls = [];
  const sandbox = {
    xD: { value: { url: 'https://primary.example/v1', key: 'test-primary-key', apiFormat: 'openai' } },
    hD: { value: { url: 'https://secondary.example/v1', key: 'test-secondary-key', apiFormat: 'openai' } },
    ND: { value: false }, zD: { value: false },
    ED: { value: [] }, VD: { value: [] },
    CD: 'phone_api_models', mD: 'phone_api_models_secondary',
    __phoneCloud: { models: profile => { calls.push(profile); return implementation(profile); } },
    localStorage: {
      getItem: name => values.has(name) ? values.get(name) : null,
      setItem: (name, value) => values.set(name, String(value)),
      removeItem: name => values.delete(name),
    },
    Ee: Object.fromEntries(Object.keys(notifications).map(type => [type, message => notifications[type].push(message)])),
  };
  vm.createContext(sandbox);
  vm.runInContext(requestsDeclaration[0] + code.slice(start, end), sandbox, { filename: 'delivered-index-model-loader.js' });
  return { ...sandbox, values, notifications, calls };
}

test('delivered bundle parses as ESM and has no runtime CDN imports', () => {
  const source = "const fs=require('node:fs'),vm=require('node:vm'); const m=new vm.SourceTextModule(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(JSON.stringify(m.dependencySpecifiers));";
  const checked = spawnSync(process.execPath, ['--experimental-vm-modules', '-e', source, filename], { encoding: 'utf8', timeout: 15000 });
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), []);
  assert.ok(!code.startsWith("import{v4 as e}from"));
});

test('cloud bundle uses only host backend and contains no loopback dependency', () => {
  assert.ok(!/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/.test(code), 'no executable loopback URL');
  assert.doesNotMatch(code, /proxyBase:new URL\(import\.meta\.url\)\.origin/);
  assert.doesNotMatch(code, /(?:window|globalThis)\.fetch\s*=/);
  assert.equal((code.match(/\bfetch\(/g) || []).length, 10);
  assert.equal((code.match(/__phoneCloud\.chat\(r,a,n\.signal\)/g) || []).length, 1);
  assert.ok(code.includes("'/api/backends/chat-completions/' + route"));
  assert.ok(code.includes("post('status'"));
  assert.ok(code.includes("post('generate'"));
});

test('original backup and delivered bundle match their SHA-256 manifest', () => {
  assert.equal(sha256(original), '4114f63d851b1c4b96c0be8faf629c98d90675b39027d18d9f5cc5836244581d');
  assert.equal(manifest.version, '2.1.0');
  assert.equal(sha256(original), manifest.original.sha256);
  assert.equal(original.length, manifest.original.bytes);
  assert.equal(sha256(Buffer.from(code)), manifest.output.sha256);
  assert.equal(Buffer.byteLength(code), manifest.output.bytes);
});

test('models are never fabricated from a hard-coded provider fallback', () => {
  assert.doesNotMatch(code, /deepseek-v4\.1-flash(?:-1017)?/);
  assert.doesNotMatch(code, /var fb=\[/);
  const start = code.indexOf('async function ID(e){');
  const end = code.indexOf('function TD(){', start);
  assert.match(code.slice(start, end), /await __phoneCloud\.models\(snapshot\)/);
});

test('actual chat error branch redacts upstream errors before display or logging', () => {
  assert.ok(code.includes('if(!t.ok){const e=__phoneCloud.redact(await t.text(),r.key),n='));
  assert.ok(code.includes('const o=await __phoneCloud.json(t,r.key)'));
  // The original Stop control still owns cancellation; it was not replaced by null.
  const start = code.indexOf('async function F(e,n,t){');
  const end = code.indexOf('async function N(e,n,t){', start);
  assert.match(code.slice(start, end), /n=\(0,c\.jY\)\(\)/);
  assert.match(code.slice(start, end), /__phoneCloud\.chat\(r,a,n\.signal\)/);
});

function chatSandbox(handler) {
  const start = code.indexOf('async function F(e,n,t){');
  const end = code.indexOf('async function N(e,n,t){', start);
  assert.ok(start >= 0 && end > start, 'actual F/N function boundaries');
  const controller = new AbortController();
  const profile = {url:'https://relay.example/v1',key:'test-api-key',model:'real-model',apiFormat:'openai',temperature:0.7};
  const calls = [];
  let cleanupCount = 0;
  const sandbox = {
    Error, D: () => '', x: () => profile, w: value => value,
    console: {groupCollapsed(){},info(){},groupEnd(){}},
    c: {jY:() => controller,AM:() => {cleanupCount++;}},
    __phoneCloud: {
      chat: (config,messages,signal) => {calls.push({config,messages,signal});return handler({config,messages,signal,controller});},
      json: response => response.json(),
      redact: (text,key) => text.split(key).join('[KEY]'),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code.slice(start,end),sandbox,{filename:'delivered-cloud-chat.js'});
  return {sandbox,calls,controller,profile,cleanupCount:()=>cleanupCount};
}

test('actual chat function passes chosen profile/messages/Stop signal to cloud transport', async () => {
  const app = chatSandbox(async () => ({ok:true,json:async()=>({choices:[{message:{content:'real answer'}}]})}));
  const input = [{role:'user',content:'test input'}];
  const result = await app.sandbox.F(input,undefined,'privateChat');
  assert.equal(result.success,true);
  assert.equal(result.content,'real answer');
  assert.equal(app.calls.length,1);
  assert.equal(app.calls[0].config.url,app.profile.url);
  assert.equal(app.calls[0].config.key,app.profile.key);
  assert.equal(app.calls[0].config.model,app.profile.model);
  assert.equal(app.calls[0].messages,input);
  assert.equal(app.calls[0].signal,app.controller.signal);
  assert.equal(app.cleanupCount(),1);
});

test('actual chat function redacts rejected upstream text and retains controller cleanup', async () => {
  const app = chatSandbox(async () => ({ok:false,status:401,text:async()=> 'echo test-api-key rejected'}));
  const result = await app.sandbox.F([{role:'user',content:'test'}],undefined,'privateChat');
  assert.equal(result.success,false);
  assert.match(result.error,/401/);
  assert.ok(result.error.includes('[KEY]'));
  assert.ok(!result.error.includes('test-api-key'));
  assert.equal(app.cleanupCount(),1);
});

test('actual chat Stop signal cancellation follows original AbortError branch', async () => {
  const app = chatSandbox(async ({controller}) => {
    controller.abort();
    throw Object.assign(new Error('test cancellation'),{name:'AbortError'});
  });
  const result = await app.sandbox.F([{role:'user',content:'test'}],undefined,'privateChat');
  assert.equal(result.success,false);
  assert.equal(result.error,'请求已被用户终止');
  assert.equal(app.controller.signal.aborted,true);
  assert.equal(app.cleanupCount(),1);
});

test('actual primary model loader writes real IDs/cache and clears loading in finally', async () => {
  const result = deferred();
  const app = modelLoaderSandbox(() => result.promise);
  const pending = app.ID('primary');
  assert.equal(app.ND.value, true);
  assert.equal(app.zD.value, false);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].url, 'https://primary.example/v1');
  result.resolve(['real-primary-a', 'real-primary-b']);
  await pending;
  assert.deepEqual(app.ED.value, ['real-primary-a', 'real-primary-b']);
  assert.deepEqual(JSON.parse(app.values.get(app.CD)), ['real-primary-a', 'real-primary-b']);
  assert.equal(app.values.has(app.mD), false);
  assert.equal(app.ND.value, false);
  assert.equal(app.notifications.success.length, 1);
});

test('actual secondary model loader is isolated from primary state/cache', async () => {
  const app = modelLoaderSandbox(async () => ['real-secondary']);
  app.ED.value = ['keep-primary'];
  await app.ID('secondary');
  assert.deepEqual(app.VD.value, ['real-secondary']);
  assert.deepEqual(app.ED.value, ['keep-primary']);
  assert.deepEqual(JSON.parse(app.values.get(app.mD)), ['real-secondary']);
  assert.equal(app.values.has(app.CD), false);
  assert.equal(app.calls[0].url, 'https://secondary.example/v1');
  assert.equal(app.zD.value, false);
});

test('missing configuration does not call transport or alter loading', async () => {
  const app = modelLoaderSandbox(() => { throw new Error('transport should not be called'); });
  app.xD.value.key = '';
  await app.ID('primary');
  assert.equal(app.calls.length, 0);
  assert.equal(app.ND.value, false);
  assert.equal(app.notifications.warning.length, 1);
});

test('failed primary fetch clears only its stale models/cache and restores loading', async () => {
  const result = deferred();
  const app = modelLoaderSandbox(() => result.promise);
  app.ED.value = ['stale-model'];
  app.VD.value = ['secondary-keep'];
  app.values.set(app.CD, '["stale-model"]');
  app.values.set(app.mD, '["secondary-keep"]');
  const pending = app.ID('primary');
  assert.equal(app.ND.value, true);
  result.reject(new Error('HTTP 401: Invalid API key'));
  await pending;
  assert.deepEqual(Array.from(app.ED.value), []);
  assert.equal(app.values.has(app.CD), false);
  assert.equal(app.values.get(app.mD), '["secondary-keep"]');
  assert.deepEqual(app.VD.value, ['secondary-keep']);
  assert.equal(app.ND.value, false);
  assert.match(app.notifications.error[0], /401/);
});

test('failed secondary fetch clears secondary cache without touching primary', async () => {
  const app = modelLoaderSandbox(async () => { throw new Error('HTTP 403'); });
  app.ED.value = ['primary-keep'];
  app.VD.value = ['stale-secondary'];
  app.values.set(app.CD, '["primary-keep"]');
  app.values.set(app.mD, '["stale-secondary"]');
  await app.ID('secondary');
  assert.deepEqual(Array.from(app.VD.value), []);
  assert.equal(app.values.has(app.mD), false);
  assert.equal(app.values.get(app.CD), '["primary-keep"]');
  assert.equal(app.zD.value, false);
});

test('configuration mutation during fetch discards stale successful results', async () => {
  const result = deferred();
  const app = modelLoaderSandbox(() => result.promise);
  app.ED.value = ['current-list'];
  app.values.set(app.CD, '["current-list"]');
  const pending = app.ID('primary');
  app.xD.value.url = 'https://new.example/v1';
  result.resolve(['old-site-model']);
  await pending;
  assert.deepEqual(app.ED.value, ['current-list']);
  assert.equal(app.values.get(app.CD), '["current-list"]');
  assert.equal(app.notifications.success.length, 0);
  assert.equal(app.notifications.warning.length, 1);
  assert.equal(app.ND.value, false);
});

test('configuration object replacement during fetch also discards stale results', async () => {
  const result = deferred();
  const app = modelLoaderSandbox(() => result.promise);
  app.ED.value = ['new-site-cache'];
  app.values.set(app.CD, '["new-site-cache"]');
  const pending = app.ID('primary');
  app.xD.value = { ...app.xD.value, url: 'https://new.example/v1', key: 'new-test-key' };
  result.resolve(['old-site-model']);
  await pending;
  assert.deepEqual(app.ED.value, ['new-site-cache']);
  assert.equal(app.values.get(app.CD), '["new-site-cache"]');
  assert.equal(app.notifications.success.length, 0);
  assert.equal(app.ND.value, false);
});

test('a stale failed request cannot erase a newer configuration cache', async () => {
  const result = deferred();
  const app = modelLoaderSandbox(() => result.promise);
  const pending = app.ID('primary');
  app.xD.value.url = 'https://new.example/v1';
  app.ED.value = ['new-site-cache'];
  app.values.set(app.CD, '["new-site-cache"]');
  result.reject(new Error('old-site request failed'));
  await pending;
  assert.deepEqual(app.ED.value, ['new-site-cache']);
  assert.equal(app.values.get(app.CD), '["new-site-cache"]');
  assert.equal(app.ND.value, false);
});

test('older concurrent completion cannot clear newer loading state or overwrite models', async () => {
  const old = deferred();
  const latest = deferred();
  let calls = 0;
  const app = modelLoaderSandbox(() => (++calls === 1 ? old.promise : latest.promise));
  const first = app.ID('primary');
  const second = app.ID('primary');
  old.resolve(['outdated-model']);
  await first;
  assert.equal(app.ND.value, true, 'newer request remains loading');
  assert.deepEqual(Array.from(app.ED.value), []);
  assert.equal(app.values.has(app.CD), false);
  latest.resolve(['latest-model']);
  await second;
  assert.equal(app.ND.value, false);
  assert.deepEqual(app.ED.value, ['latest-model']);
  assert.equal(app.notifications.success.length, 1);
});

test('older concurrent failure cannot erase the newer successful cache', async () => {
  const old = deferred();
  const latest = deferred();
  let calls = 0;
  const app = modelLoaderSandbox(() => (++calls === 1 ? old.promise : latest.promise));
  const first = app.ID('secondary');
  const second = app.ID('secondary');
  latest.resolve(['latest-secondary']);
  await second;
  old.reject(new Error('outdated error'));
  await first;
  assert.deepEqual(app.VD.value, ['latest-secondary']);
  assert.equal(app.values.get(app.mD), '["latest-secondary"]');
  assert.equal(app.zD.value, false);
  assert.equal(app.notifications.error.length, 0);
  assert.equal(app.notifications.success.length, 1);
});

test('actual primary/secondary Enter handlers select in place without reload', () => {
  const handlers = [...code.matchAll(/placeholder:'筛选模型，或输入模型名按回车',onKeydown:([\s\S]*?),onClick:/g)].map(match => match[1]);
  assert.equal(handlers.length, 2);
  const selected = { primary: [], secondary: [] };
  let reloads = 0;
  let prevented = 0;
  const sandbox = {
    i: { unref: value => value && typeof value === 'object' && 'value' in value ? value.value : value },
    E: { value: name => selected.primary.push(name) },
    w: { value: name => selected.secondary.push(name) },
    location: { reload: () => { reloads++; } },
  };
  vm.createContext(sandbox);
  const primary = vm.runInContext('(' + handlers[0] + ')', sandbox);
  const secondary = vm.runInContext('(' + handlers[1] + ')', sandbox);
  const event = (value, key = 'Enter') => ({ key, target: { value }, preventDefault: () => { prevented++; } });
  primary(event('  provider/primary-model  '));
  secondary(event('provider/secondary-model'));
  primary(event('   '));
  secondary(event('ignored', 'Escape'));
  assert.deepEqual(selected.primary, ['provider/primary-model']);
  assert.deepEqual(selected.secondary, ['provider/secondary-model']);
  assert.equal(reloads, 0);
  assert.equal(prevented, 3);
});
