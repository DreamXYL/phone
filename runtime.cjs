'use strict';

// The generated module embeds this function. No GitHub token or API key is stored here.
module.exports = function createCloudTransport(options = {}) {
  const nativeFetch = options.fetchImpl || globalThis.fetch.bind(globalThis);

  function hostContext() {
    const candidates = [globalThis];
    try { if (globalThis.parent && globalThis.parent !== globalThis) candidates.push(globalThis.parent); } catch (_) {}
    try { if (globalThis.top && !candidates.includes(globalThis.top)) candidates.push(globalThis.top); } catch (_) {}
    for (const win of candidates) {
      try {
        const st = win.SillyTavern;
        const context = st?.getContext?.() || st;
        const getHeaders = typeof context?.getRequestHeaders === 'function' ? () => context.getRequestHeaders() :
          typeof st?.getRequestHeaders === 'function' ? () => st.getRequestHeaders() :
          typeof win.getRequestHeaders === 'function' ? () => win.getRequestHeaders() : null;
        const href = win.location?.href;
        if (getHeaders && /^https?:/.test(href || '')) return { href, getHeaders, fetch: win.fetch?.bind(win) };
      } catch (_) {}
    }
    throw new Error('请在酒馆助手脚本库中运行云端版；未找到酒馆宿主或请求头接口');
  }

  function redact(value, key) {
    let text = String(value || '');
    if (key) text = text.split(String(key)).join('[KEY]');
    return text.replace(/(?:sk-|ghp_)[a-zA-Z0-9_-]{12,}/g, '[KEY]').slice(0, 600);
  }

  function normalizeBase(base) {
    const url = new URL(String(base || '').trim().replace(/[\\/]+$/, ''));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('API 地址请填不含密钥的 HTTP(S) Base URL');
    url.search = '';
    url.hash = '';
    let path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models|completions)$/, '');
    if (!/\/v\d+(?:beta\d*)?(?:\/|$)/.test(path)) path += '/v1';
    url.pathname = path;
    return url.href.replace(/\/+$/, '');
  }

  function validateProfile(profile) {
    if (!profile?.url || !profile?.key) throw new Error('请先填写 API URL 和 API Key');
    if (profile.apiFormat === 'gemini') throw new Error('此云端转发请选 OpenAI 兼容格式；Gemini 原生格式请使用酒馆支持的对应后端');
    return {
      chat_completion_source: 'custom',
      custom_url: normalizeBase(profile.url),
      custom_include_headers: JSON.stringify({ Authorization: 'Bearer ' + String(profile.key).trim() }),
      reverse_proxy: '',
      proxy_password: ''
    };
  }

  async function post(route, body, signal) {
    // Resolve both host and CSRF at point of use; chat reloads and logins rotate them.
    const host = options.resolveHost ? null : hostContext();
    const resolved = options.resolveHost ? await options.resolveHost() : host.href;
    const base = typeof resolved === 'string' ? resolved : resolved.href || resolved.origin;
    const headers = options.getHeaders ? await options.getHeaders() : host.getHeaders();
    const send = options.fetchImpl || host?.fetch || nativeFetch;
    return send(new URL('/api/backends/chat-completions/' + route, base).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
  }

  function modelIds(payload) {
    const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data :
      Array.isArray(payload?.models) ? payload.models : Array.isArray(payload?.data?.data) ? payload.data.data :
      Array.isArray(payload?.data?.models) ? payload.data.models : [];
    return [...new Set(list.map(item => typeof item === 'string' ? item : item && (item.id || item.name || item.displayName))
      .filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()))].sort();
  }

  function errorMessage(payload) {
    if (!payload || typeof payload !== 'object') return '';
    if (payload.error) {
      if (typeof payload.error === 'string') return payload.error;
      return payload.error.message || payload.message || payload.data?.error?.message || '酒馆后端转发失败，请检查中转地址、Key 和酒馆日志';
    }
    if (payload.data?.error) return typeof payload.data.error === 'string' ? payload.data.error : payload.data.error.message || '酒馆后端转发失败';
    return '';
  }

  async function json(response, key) {
    const text = await response.text();
    let payload;
    if (/^\s*data:/m.test(text)) {
      let content = '';
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(data); } catch (_) { throw new Error('流式响应含无效 JSON'); }
        const error = errorMessage(chunk);
        if (error) throw new Error(redact(error, key));
        const choice = chunk.choices?.[0];
        const delta = choice?.delta?.content ?? choice?.message?.content ?? choice?.text ?? '';
        if (typeof delta === 'string') content += delta;
        else if (Array.isArray(delta)) content += delta.map(p => p.text || '').join('');
      }
      if (!response.ok) throw new Error('酒馆 HTTP ' + response.status + ': ' + redact(content, key));
      return { choices: [{ message: { content } }] };
    }
    try { payload = JSON.parse(text); } catch (_) {
      throw new Error('酒馆 HTTP ' + response.status + '：返回的不是 JSON，请检查登录状态或云酒馆路由');
    }
    const error = errorMessage(payload);
    if (!response.ok || error) {
      throw new Error('酒馆 HTTP ' + response.status + ': ' + redact(error || payload?.message || response.statusText, key));
    }
    return payload;
  }

  async function models(profile) {
    const body = validateProfile(profile);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (profile.signal?.aborted) controller.abort();
    else profile.signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, options.modelsTimeoutMs ?? 30000);
    try {
      const response = await post('status', body, controller.signal);
      const ids = modelIds(await json(response, profile.key));
      if (!ids.length) throw new Error('接口返回了空模型列表，可输入服务商给出的模型名后按回车');
      return ids;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error(profile.signal?.aborted ? '模型拉取已取消' : '模型拉取超时，请检查云酒馆与中转站连接');
      throw new Error(redact(error?.message || error, profile.key));
    } finally {
      clearTimeout(timer);
      profile.signal?.removeEventListener('abort', cancel);
    }
  }

  async function chat(profile, messages, signal) {
    const body = validateProfile(profile);
    if (!profile.model) throw new Error('请先选择模型并保存配置');
    return post('generate', {
      ...body, model: profile.model, messages,
      temperature: typeof profile.temperature === 'number' ? profile.temperature : 1,
      stream: true,
      custom_include_body: '', custom_exclude_body: '', custom_prompt_post_processing: '',
      request_images: false, include_reasoning: false, group_names: [], enable_web_search: false
    }, signal);
  }

  return { models, chat, json, modelIds, normalizeBase, redact, version: '2.1.0' };
};
