const en = {
  intro:
    'From recurring problems to tested improvements. Review the evidence and decide what to accept.',
  settings: 'Configure automation',
  history: 'Research history',
  policy: 'Automation',
  details: 'Details and inheritance',
  scopeHint: 'Choose where to look for improvements and which agent to use.',
  analysisHint: 'Budget and execution limits for identifying recurring problems.',
  generationHint: 'Budget and execution limits for creating candidates.',
  probesHint: 'Limit the number of comparison runs and concurrent probes.',
  consentHint:
    'Consent is required separately at each level. Saving a mode does not apply any proposed changes.',
  limitsHint:
    'Money and token limits of 0 prevent spending. Global limits are shared across projects.',
  draft: 'Changes take effect after saving.',
  project_consent_required: 'This project needs explicit consent in its improvement settings.',
  project_excluded:
    'This project is outside the allowed scope. Review the project selection in settings.',
  quota_exhausted: 'A resource limit has been reached.',
};
type Copy = typeof en;
const ru: Copy = {
  intro:
    'От повторяющихся проблем к проверенным улучшениям. Изучайте доказательства и решайте, что принять.',
  settings: 'Настроить автоматику',
  history: 'История исследований',
  policy: 'Автоматика',
  details: 'Подробности и наследование',
  scopeHint: 'Где искать улучшения и какого агента использовать.',
  analysisHint: 'Бюджет и ограничения поиска повторяющихся проблем.',
  generationHint: 'Бюджет и ограничения создания кандидатов.',
  probesHint: 'Количество сравнительных запусков и параллельных проб.',
  consentHint:
    'Согласие требуется отдельно на каждом уровне. Сохранение режима не применяет предложенные правки.',
  limitsHint: 'Лимит денег или токенов 0 запрещает расход. Общие лимиты делятся между проектами.',
  draft: 'Изменения вступят в силу после сохранения.',
  project_consent_required: 'Для проекта нужно явное согласие в настройках улучшений.',
  project_excluded: 'Проект вне разрешённой области. Проверьте список проектов в настройках.',
  quota_exhausted: 'Достигнут лимит ресурсов.',
};
const es: Copy = {
  intro: 'De problemas recurrentes a mejoras verificadas. Revise las pruebas y decida qué aceptar.',
  settings: 'Configurar automatización',
  history: 'Historial de investigación',
  policy: 'Automatización',
  details: 'Detalles y herencia',
  scopeHint: 'Dónde buscar mejoras y qué agente utilizar.',
  analysisHint: 'Presupuesto y límites para detectar problemas recurrentes.',
  generationHint: 'Presupuesto y límites para crear candidatos.',
  probesHint: 'Número de ejecuciones comparativas y pruebas simultáneas.',
  consentHint:
    'Cada nivel requiere consentimiento explícito. Guardar un modo no aplica cambios propuestos.',
  limitsHint:
    'Un límite monetario o de tokens de 0 impide el gasto. Los límites globales se comparten entre proyectos.',
  draft: 'Los cambios entran en vigor al guardar.',
  project_consent_required:
    'Este proyecto necesita consentimiento explícito en sus ajustes de mejora.',
  project_excluded:
    'El proyecto está fuera del ámbito permitido. Revise la selección en los ajustes.',
  quota_exhausted: 'Se ha alcanzado un límite de recursos.',
};
const zh: Copy = {
  intro: '从重复问题到经过验证的改进。查看证据并决定接受哪些更改。',
  settings: '配置自动化',
  history: '研究历史',
  policy: '自动化',
  details: '详情与继承',
  scopeHint: '选择查找改进的范围及使用的智能体。',
  analysisHint: '识别重复问题的预算与执行限制。',
  generationHint: '创建候选方案的预算与执行限制。',
  probesHint: '限制对比运行次数与并发试验数量。',
  consentHint: '每个层级都需要单独明确同意。保存模式不会应用提议的更改。',
  limitsHint: '金额或令牌限制为 0 时禁止消耗。全局限制由所有项目共享。',
  draft: '更改将在保存后生效。',
  project_consent_required: '此项目需要在改进设置中明确同意。',
  project_excluded: '此项目不在允许范围内。请检查设置中的项目列表。',
  quota_exhausted: '已达到资源限制。',
};
export function improvementCopy(language: string): Copy {
  return { en, ru, es, zh }[language.split('-')[0]!] ?? en;
}

export function improvementReason(language: string, code: string): string {
  const copy = improvementCopy(language);
  const key = code === 'project_opt_in_required' ? 'project_consent_required' : code;
  return key in copy ? copy[key as keyof Copy] : code;
}
