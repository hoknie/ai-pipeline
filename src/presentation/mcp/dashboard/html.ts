import { dashboardBridge } from './bridge.ts';
import { dashboardView } from './view.ts';

export const dashboardHtml = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AIP · Панель управления</title>
<style>
:root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif;
  --bg: light-dark(#f6f7f9,#16181d); --card: light-dark(#fff,#20232a);
  --line: light-dark(#e1e4e9,#363b46); --muted: light-dark(#626b79,#a7b0bf); }
* { box-sizing: border-box; } body { margin: 0; padding: 24px; background: var(--bg); color: light-dark(#192130,#f0f3f8); }
header, .row, .toolbar, .actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
header, .row { justify-content: space-between; } h1 { font-size: 23px; margin: 0; letter-spacing: -.6px; }
h2 { font-size: 16px; margin: 0 0 12px; } h3 { font-size: 15px; margin: 0; }
p { margin: 8px 0; overflow-wrap: anywhere; } .muted, small { color: var(--muted); }
.toolbar { margin: 20px 0 12px; } input { flex: 1; min-width: 150px; }
input, textarea, button { font: inherit; border: 1px solid var(--line); border-radius: 9px; padding: 8px 12px; background: var(--card); color: inherit; }
button { cursor: pointer; } button:hover { border-color: #6b8efa; } button:disabled { opacity: .5; cursor: wait; }
button.primary { background: #4263eb; border-color: #4263eb; color: white; }
button:focus-visible, input:focus-visible, textarea:focus-visible, summary:focus-visible { outline: 2px solid #6b8efa; outline-offset: 3px; }
.summary { display: grid; grid-template-columns: repeat(3,1fr); gap: 10px; margin: 20px 0; }
.stat, .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; }
.stat strong { display: block; font-size: 26px; } .stat span { color: var(--muted); font-size: 12px; }
.card { margin-bottom: 14px; } .badge { font-size: 12px; background: var(--bg); border: 1px solid var(--line); padding: 3px 9px; border-radius: 20px; }
.queue-item { display: flex; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
.queue-item:last-child { border: 0; } .actions { margin: 12px 0; }
details { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 10px; } summary { cursor: pointer; overflow-wrap: anywhere; }
details button { margin: 10px 8px 0 0; } progress { width: 100%; height: 8px; accent-color: #4263eb; }
textarea { width: 100%; min-height: 75px; margin-top: 12px; } pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 300px; overflow: auto; font-size: 12px; }
#error, .notice { color: light-dark(#a53720,#ffae9a); } #error:empty { display: none; }
@media(max-width: 440px) { body { padding: 14px; } .stat { padding: 10px; } .row { align-items: start; } }
</style></head><body>
<header><div><h1>AIP</h1><span class="muted">Панель управления агентами</span></div><small id="updated">Подключение…</small></header>
<div class="toolbar"><input id="repo" aria-label="Проект" placeholder="Путь или slug проекта"><button id="refresh" disabled>Обновить</button></div>
<p id="error" role="alert"></p><main id="content" aria-live="polite"><p class="muted">Ожидание состояния AIP…</p></main>
<script>${dashboardView}\n${dashboardBridge}</script></body></html>`;
