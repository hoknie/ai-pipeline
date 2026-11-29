export const dashboardView = String.raw`
let snapshot = null;
let busy = false;
const root = document.querySelector('#content');
const labels = { active: 'В работе', running: 'Работает', stopped: 'Остановлена',
  paused: 'Пауза', frozen: 'Заморожен', queued: 'В очереди', failed: 'Ошибка',
  finished: 'Завершён', done: 'Готово', ready: 'Готова к запуску',
  cancelled: 'Отменён', merged: 'Готово', waiting: 'Ожидание', needs_human: 'Нужен ответ' };
const titleOf = value => labels[value] || value;
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function showError(error) {
  document.querySelector('#error').textContent = error.message || String(error);
}
function button(label, handler, primary = false) {
  const element = node('button', label, primary ? 'primary' : '');
  element.disabled = busy || !connected;
  element.onclick = () => perform(handler);
  return element;
}
async function perform(handler) {
  if (busy) return;
  busy = true;
  document.querySelector('#error').textContent = '';
  document.querySelectorAll('button').forEach(b => b.disabled = true);
  try { await handler(); }
  catch (error) { showError(error); }
  finally {
    busy = false;
    document.querySelectorAll('button').forEach(b => b.disabled = !connected);
  }
}
async function refresh() {
  const repo = document.querySelector('#repo').value.trim() || snapshot?.repo;
  receive(await callTool('swarm_dashboard', repo ? { repo } : {}));
}
async function act(name, args) {
  await callTool(name, args);
  await refresh();
}
function render() {
  if (!snapshot) return;
  const { runs, queue, repo, updatedAt } = snapshot;
  root.replaceChildren();
  document.querySelector('#repo').value = repo;
  document.querySelector('#updated').textContent = 'Обновлено ' + new Date(updatedAt).toLocaleTimeString('ru');
  const summary = node('div', undefined, 'summary');
  for (const [value, label] of [[runs.filter(r => !r.finished).length, 'незавершённых'],
    [runs.reduce((sum, r) => sum + r.waiting, 0), 'ждут ответа'], [queue.items.length, 'в очереди']]) {
    const stat = node('div', undefined, 'stat');
    stat.append(node('strong', value), node('span', label)); summary.append(stat);
  }
  root.append(summary);
  const queueCard = node('section', undefined, 'card');
  const queueHead = node('div', undefined, 'row');
  queueHead.append(node('h2', queue.scope === 'global' ? 'Общая очередь' : 'Очередь проекта'),
    node('span', titleOf(queue.status), 'badge'));
  queueCard.append(queueHead, node('p', 'Параллельных запусков: ' + queue.parallel, 'muted'));
  if (queue.stop) {
    const stop = queue.stop;
    const stoppedRun = runs.find(run => run.id === stop.run);
    const reason = stop.kind === 'item' ? stop.error
      : stop.kind === 'limit' ? 'Достигнут лимит ' + (stop.providerName || stop.runtime)
      : 'Проблема в задаче ' + (stoppedRun ? '#' + stoppedRun.number : stop.run) + ': ' + titleOf(stop.reason);
    queueCard.append(node('p', reason, 'notice'));
  }
  queueCard.append(button(queue.status === 'running' ? 'Приостановить очередь' : 'Запустить очередь',
    () => act(queue.status === 'running' ? 'swarm_queue_pause' : 'swarm_queue_start', { repo }), true));
  for (const item of queue.items) {
    const row = node('div', undefined, 'queue-item');
    row.append(node('strong', '#' + item.number + ' · ' + (item.title || item.task || item.pipelineName)),
      node('span', titleOf(item.hold || item.readiness), 'muted'));
    queueCard.append(row);
  }
  if (!queue.items.length) queueCard.append(node('p', 'Ожидающих задач нет.', 'muted'));
  root.append(queueCard, node('h2', 'Запуски · активные и последние'));
  if (!runs.length) root.append(node('p', 'Запусков пока нет.', 'muted'));
  for (const run of runs) {
    const card = node('section', undefined, 'card');
    const head = node('div', undefined, 'row');
    head.append(node('h3', '#' + run.number + ' · ' + run.title), node('span', titleOf(run.state), 'badge'));
    card.append(head, node('p', run.pipelineName + ' · ' + run.repository, 'muted'));
    if (run.progress.total) {
      const progress = node('progress');
      progress.max = run.progress.total; progress.value = run.progress.done;
      progress.setAttribute('aria-label', 'Выполнено шагов');
      card.append(progress, node('small', run.progress.done + ' / ' + run.progress.total + ' шагов'));
    }
    const actions = node('div', undefined, 'actions');
    if (run.queueItem) actions.append(button('Продолжить сейчас', () => act('swarm_queue_run_now', {
      item: run.queueItem, repo: run.repository,
    })));
    else if (!run.finished) actions.append(button('Пауза', () => act('swarm_run_pause', { run_id: run.id })));
    card.append(actions);
    for (const group of [...run.system, ...run.groups]) {
      const detail = node('details');
      detail.append(node('summary', group.title + ' · ' + titleOf(group.status) + (group.stepName ? ' · ' + group.stepName : '')));
      if (group.reason) detail.append(node('p', group.reason, 'notice'));
      if (group.question) detail.append(node('p', group.question));
      detail.append(button('Подробности и лог', async () => {
        const result = await callTool('swarm_group', { run_id: run.id, group: group.slug, tail_lines: 50 });
        const output = node('pre', result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') || 'Нет данных');
        detail.querySelector('pre')?.remove(); detail.append(output);
      }));
      if (['failed', 'cancelled', 'conflict'].includes(group.status)) detail.append(button('Повторить',
        () => act('swarm_retry', { run_id: run.id, group: group.slug })));
      if (group.question || group.status === 'needs_human') {
        const input = node('textarea'); input.placeholder = 'Ответ специалисту';
        input.setAttribute('aria-label', 'Ответ специалисту');
        detail.append(input, button('Отправить ответ', async () => {
          const answer = input.value.trim();
          if (!answer) throw new Error('Введите ответ специалисту.');
          await act('swarm_answer', { run_id: run.id, group: group.slug, answer });
        }));
      }
      card.append(detail);
    }
    root.append(card);
  }
}
document.querySelector('#refresh').onclick = () => perform(refresh);
`;
