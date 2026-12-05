'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const createCloudTransport = require('./runtime.cjs');
const root = __dirname;
const expectedHash = '4114f63d851b1c4b96c0be8faf629c98d90675b39027d18d9f5cc5836244581d';

function replaceOnce(code, before, after, label) {
  const hits = code.split(before).length - 1;
  if (hits !== 1) throw new Error(label + ': expected one anchor, found ' + hits);
  return code.replace(before, after);
}

function build() {
  const original = fs.readFileSync(path.join(root, 'upstream/index.original.js'));
  const hash = crypto.createHash('sha256').update(original).digest('hex');
  if (hash !== expectedHash) throw new Error('Original digest mismatch');
  let code = original.toString('utf8');
  code = replaceOnce(code, "import{v4 as e}from'https://testingcf.jsdelivr.net/npm/uuid/+esm';",
    "function e(){const c=globalThis.crypto;if(c?.randomUUID)return c.randomUUID();const b=c.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;return Array.from(b,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('')}", 'inline uuid');
  const start = code.indexOf('async function ID(e){');
  const end = code.indexOf('function TD(){', start);
  if (start < 0 || end < 0 || end - start > 5000) throw new Error('Model function boundary changed');
  code = code.slice(0, start) + `const __phoneModelRequests={primary:0,secondary:0};async function ID(e){
    const n='secondary'===e?hD.value:xD.value,
      t='secondary'===e?e=>zD.value=e:e=>ND.value=e,
      a='secondary'===e?e=>VD.value=e:e=>ED.value=e,
      r='secondary'===e?mD:CD;
    if(!n.url||!n.key){Ee.warning('请先填写 API URL 和 API Key');return}
    const panel='secondary'===e?'secondary':'primary',requestId=++__phoneModelRequests[panel],snapshot={...n};
    const isCurrent=()=>{const current=panel==='secondary'?hD.value:xD.value;return __phoneModelRequests[panel]===requestId&&current.url===snapshot.url&&current.key===snapshot.key&&current.apiFormat===snapshot.apiFormat};t(!0);
    try{const ids=await __phoneCloud.models(snapshot);
      if(!isCurrent()){if(__phoneModelRequests[panel]===requestId)Ee.warning('API 配置已变化，请重新拉取模型');return}
      a(ids);localStorage.setItem(r,JSON.stringify(ids));Ee.success('成功获取 '+ids.length+' 个模型')
    }catch(error){if(isCurrent()){a([]);localStorage.removeItem(r);Ee.error('获取模型失败: '+error.message)}}finally{if(__phoneModelRequests[panel]===requestId)t(!1)}
  }` + code.slice(end);
  code = replaceOnce(code,
    "const t=await fetch(e,{method:'POST',headers:'gemini'===r.apiFormat?{'Content-Type':'application/json'}:{'Content-Type':'application/json',Authorization:`Bearer ${r.key}`},body:JSON.stringify('gemini'===r.apiFormat?E(a,r.temperature):{model:r.model,messages:a,temperature:r.temperature,stream:!1}),signal:n.signal});",
    'const t=await __phoneCloud.chat(r,a,n.signal);', 'chat via tavern');
  code = replaceOnce(code, "const o=await t.json(),i='gemini'===r.apiFormat?",
    "const o=await __phoneCloud.json(t,r.key),i='gemini'===r.apiFormat?", 'SSE and JSON validation');
  code = replaceOnce(code, "if(!t.ok){const e=await t.text(),n={success:!1,content:'',error:`API 请求失败: ${t.status} - ${e}`};",
    "if(!t.ok){const e=__phoneCloud.redact(await t.text(),r.key),n={success:!1,content:'',error:`API 请求失败: ${t.status} - ${e}`};", 'redact errors');
  const filters = code.split("placeholder:'输入关键字筛选...'");
  if (filters.length !== 3) throw new Error('Model filter anchors changed');
  const manual = selector => "placeholder:'筛选模型，或输入模型名按回车',onKeydown:(ev)=>{if(ev.key==='Enter'){ev.preventDefault();const name=String(ev.target.value||'').trim();if(name){(0,i.unref)(" + selector + ")(name)}}}";
  code = filters[0] + manual('E') + filters[1] + manual('w') + filters[2];
  code = code.replace(/\n\/\/# sourceMappingURL=index\.js\.map\s*$/, '');
  code = '/* phone cloud v2.1.0; API calls use the current Tavern backend, not GitHub or localhost. */\n' +
    'const __phoneCloud=(' + createCloudTransport.toString() + ')();\n' +
    'globalThis.__phoneCloudTransport=__phoneCloud;\n' + code;
  fs.writeFileSync(path.join(root, 'index.cloud.js'), code);
  fs.writeFileSync(path.join(root, 'loader.js'), "import 'https://dreamxyl.github.io/phone/index.cloud.js?v=2.1.0';\n");
  const manifest = {
    version: '2.1.0',
    original: { url: 'https://phone-ctn.pages.dev/index.js', sha256: hash, bytes: original.length },
    output: { bytes: Buffer.byteLength(code), sha256: crypto.createHash('sha256').update(code).digest('hex') },
    changes: ['models through Tavern status backend', 'chat through Tavern generate backend', 'no localhost dependency', 'inline UUID', 'real model IDs and concurrency checks', 'SSE parsing and Stop signal preserved']
  };
  fs.writeFileSync(path.join(root, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest, null, 2));
  return manifest;
}
if (require.main === module) build();
module.exports = { build, replaceOnce };
