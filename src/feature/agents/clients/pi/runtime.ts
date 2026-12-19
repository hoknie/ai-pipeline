import { join } from 'node:path';
import {
  endpointOf,
  systemPrompt,
  userMessage,
  type LaunchContext,
  type Runtime,
  type RuntimeExtra,
  type GeneratedFile,
} from '../../types/index.ts';
import {
  attemptServers,
  conversationOf,
  gateFiles,
  serverNote,
  toolPolicy,
} from '../policy/index.ts';
import { history, sessionId } from './history.ts';
import { createParser, transcript } from './events.ts';

function modelArgs(
  model: string | null,
  home: string,
  env: Record<string, string | undefined>,
  files: GeneratedFile[],
) {
  if (!model) throw new Error('pi: an explicit model is required');
  const endpoint = endpointOf('pi', env);
  if (!endpoint) return ['--model', model];
  files.push({
    path: join(home, 'models.json'),
    content: JSON.stringify({
      providers: {
        aip: {
          baseUrl: endpoint.baseUrl,
          api: 'openai-responses',
          apiKey: '$' + endpoint.keyEnv,
          models: [{ id: model, name: model, reasoning: true }],
        },
      },
    }),
  });
  return ['--provider', 'aip', '--model', model];
}

function base(home: string) {
  return [
    '--agent-dir',
    home,
    '--mode',
    'json',
    '--offline',
    '--no-approve',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
  ];
}

function policyExtension(home: string, worker: string) {
  return `import {execFileSync} from 'node:child_process';
 export default function(pi){
 pi.on('tool_result',(event,ctx)=>{
 if(event.toolName===${JSON.stringify('mcp__' + worker + '__swarm_report')} && !event.isError &&
 event.content.some(part=>part.type==='text' && part.text.startsWith('Recorded verdict '))) ctx.abort();
 })
 pi.on('tool_call',event=>{
 try{
 const r=JSON.parse(execFileSync(process.execPath,[${JSON.stringify(join(home, 'gate.mjs'))}],{input:JSON.stringify({toolName:event.toolName,input:event.input}),encoding:'utf8',timeout:10000}));
 if(r.block===false)return;
 return {block:true,reason:r.reason};
 }catch{return {block:true,reason:'Pi tool policy unavailable'}}
 })
 }`;
}

function launch(context: LaunchContext, executable: string, extra: RuntimeExtra) {
  const dir = conversationOf(context, 'pi');
  const home = join(context.attemptDirectory, 'pi');
  const sessions = join(dir, 'pi-sessions');
  const resume = context.resumeSession ? history(dir, context.resumeSession) : null;
  if (context.resumeSession && !resume)
    throw new Error('pi: the requested session history is missing');
  const servers = attemptServers(context);
  // Pi maps punctuation to underscores. Use unambiguous names before applying the policy.
  servers.worker = 'aip_' + sessionId.parse(context.sessionId).replace(/[^a-zA-Z0-9]/g, '_');
  servers.own = servers.own.map((server, i) => ({
    ...server,
    name:
      servers.worker +
      '_s' +
      i +
      '_' +
      server.name.slice(('aip-' + context.sessionId + '-').length).replace(/[^a-zA-Z0-9]/g, '_'),
  }));
  const mcpServers = Object.fromEntries(
    [{ name: servers.worker, command: servers.command, args: servers.args }, ...servers.own].map(
      ({ name, ...server }) => [name, { ...server, exposure: 'direct' }],
    ),
  );
  const gate = gateFiles({
    directory: home,
    module: 'pi/gate',
    policy: { ...toolPolicy(context, servers), checksOnly: context.specialist.slug === 'qa' },
    failure: { block: true, reason: 'Invalid Pi policy' },
  });
  const extension = join(home, 'policy.mjs');
  const files: GeneratedFile[] = [
    ...gate.files,
    { path: join(home, 'mcp.json'), content: JSON.stringify({ mcpServers }) },
    {
      path: extension,
      content: policyExtension(home, servers.worker),
    },
  ];
  const tools = ['mcp__*'];
  if (['read', 'edit', 'full'].includes(context.specialist.permissions)) tools.push('read');
  if (['edit', 'full'].includes(context.specialist.permissions))
    tools.push(...(context.specialist.slug === 'qa' ? ['bash'] : ['edit', 'write', 'bash']));
  return {
    command: executable,
    args: [
      ...extra.args,
      ...base(home),
      ...modelArgs(context.specialist.model, home, { ...context.environment, ...extra.env }, files),
      '--session-dir',
      sessions,
      ...(resume
        ? ['--session', resume.path]
        : ['--session-id', sessionId.parse(context.sessionId)]),
      '-e',
      'builtin:mcp',
      '-e',
      extension,
      '--tools',
      tools.join(','),
      '--append-system-prompt',
      [systemPrompt(context.specialist, context.input), serverNote(servers)].join('\n\n'),
      '-p',
      userMessage(context.input, context.attachmentsDirectory),
    ],
    env: { ...extra.env, RTK_DISABLED: '1', PI_CODING_AGENT_DIR: home },
    files,
    sessionId: context.resumeSession,
  };
}

export function createPiRuntime(
  executable = 'pi',
  extra: RuntimeExtra = { args: [], env: {} },
  environment: NodeJS.ProcessEnv = {},
): Runtime {
  return {
    name: 'pi',
    executable,
    canResume: (dir, id) => !!history(dir, id),
    historyFingerprint: (dir, id) => history(dir, id)?.hash ?? null,
    builtinTools: [],
    listModels: async () => ({ models: [], error: null }),
    loadsExtraSkills: false,
    skillDirectories: () => [],
    buildLaunch: (context) => launch(context, executable, extra),
    createParser,
    transcript,
    buildOneShot: (request) => {
      const home = join(request.directory, 'pi'),
        files: GeneratedFile[] = [];
      return {
        command: executable,
        args: [
          ...extra.args,
          ...base(home),
          ...modelArgs(request.model, home, { ...environment, ...extra.env }, files),
          '--no-context-files',
          '--no-mcp',
          '--no-tools',
          '--no-session',
          '-p',
          request.prompt,
        ],
        env: { ...extra.env, RTK_DISABLED: '1', PI_CODING_AGENT_DIR: home },
        files,
        sessionId: null,
      };
    },
  };
}
