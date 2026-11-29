/** Self-contained MCP Apps bridge; no external scripts or network access in the iframe. */
export const dashboardBridge = String.raw`
let sequence = 0;
const pending = new Map();
let connected = false;
const legacy = !!window.openai?.callTool;
function post(message) {
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = 'aip-' + (++sequence);
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Нет ответа от приложения. Обновите панель.'));
    }, 60000);
    pending.set(id, { resolve, reject, timeout });
    post({ id, method, params });
  });
}
async function callTool(name, args) {
  if (!connected) throw new Error('Панель ещё не подключена.');
  const result = legacy
    ? await window.openai.callTool(name, args)
    : await request('tools/call', { name, arguments: args });
  if (result.isError) throw new Error(result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') || 'Ошибка AIP');
  return result;
}
function receive(result) {
  if (result?.isError) {
    showError(new Error(result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') || 'Ошибка AIP'));
    return;
  }
  const data = result?.structuredContent ?? result;
  if (data?.kind === 'aip-dashboard') {
    snapshot = data;
    render();
  }
}
function theme(context) {
  if (context?.theme) document.documentElement.style.colorScheme = context.theme;
}
function onMessage(event) {
  if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
  const message = event.data;
  const waiting = pending.get(message.id);
  if (waiting && !message.method) {
    pending.delete(message.id);
    clearTimeout(waiting.timeout);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  } else if (message.method === 'ui/notifications/tool-result') receive(message.params);
  else if (message.method === 'ui/notifications/host-context-changed') theme(message.params);
  else if (message.method === 'ping' || message.method === 'ui/resource-teardown') {
    if (message.method === 'ui/resource-teardown') {
      connected = false;
      observer?.disconnect();
      window.removeEventListener('message', onMessage);
      window.removeEventListener('openai:set_globals', onGlobals);
      for (const entry of pending.values()) {
        clearTimeout(entry.timeout);
        entry.reject(new Error('Панель закрыта.'));
      }
      pending.clear();
    }
    post({ id: message.id, result: {} });
  }
}
window.addEventListener('message', onMessage);
function onGlobals(event) { receive(event.detail?.globals?.toolOutput); }
async function connect() {
  if (legacy) {
    connected = true;
    receive(window.openai.toolOutput);
    window.addEventListener('openai:set_globals', onGlobals);
  } else if (window.parent !== window) {
    const result = await request('ui/initialize', {
      appInfo: { name: 'AIP control panel', version: '1.0.0' },
      appCapabilities: {}, protocolVersion: '2026-01-26',
    });
    theme(result.hostContext);
    connected = true;
    post({ method: 'ui/notifications/initialized', params: {} });
  } else {
    throw new Error('Откройте swarm_dashboard в приложении с поддержкой MCP Apps.');
  }
  document.querySelector('#refresh').disabled = false;
}
const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
  if (connected && !legacy) post({ method: 'ui/notifications/size-changed', params: {
    height: document.documentElement.scrollHeight, width: document.documentElement.clientWidth,
  } });
}) : null;
observer?.observe(document.body);
connect().catch(showError);
`;
