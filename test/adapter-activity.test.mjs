import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runCodex } from '../src/codex.mjs';
import { probeCopilotCapabilities, runCopilot } from '../src/copilot.mjs';
import { probeClaudeCapabilities, runClaude } from '../src/claude.mjs';
import { digest } from '../src/snapshot.mjs';

const phases = ['session-started', 'response-started', 'response-received'];
const input = { task: { taskId: 'fixture/profile', role: 'orchestrator', outputs: ['project-profile'], scope: { actions: [] } },
  inputRevision: 'fixture', request: 'PRIVATE_REQUEST_SENTINEL', context: { files: [{ content: 'PRIVATE_SOURCE_SENTINEL' }] } };

// These process fixtures exercise the adapters' event parsers, not native CLI compatibility or authenticated services.
function fixture(t, platform) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-activity-'));
  const previous = { PATH: process.env.PATH, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.PATH = `${root}${path.delimiter}${previous.PATH}`;
  process.env.ANTHROPIC_API_KEY = 'PRIVATE_FIXTURE_KEY_SENTINEL';
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const write = (options = {}) => writeFileSync(path.join(root, platform), `#!${process.execPath}
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const platform = ${JSON.stringify(platform)}, root = ${JSON.stringify(root)}, options = ${JSON.stringify(options)};
const versions = {codex:'codex-cli 0.160.1',copilot:'GitHub Copilot CLI 1.0.105.',claude:'2.1.334 (Claude Code)'};
if (process.argv.includes('--version')) { console.log(versions[platform]); process.exit(0); }
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const probe = prompt === 'Return only {"ok":true}.';
const argument = (flag) => process.argv[process.argv.indexOf(flag) + 1];
const emit = (event) => console.log(JSON.stringify(event));
const checkpoint = async (phase) => {
  if (!probe && options.handshake) {
    // The parent must observe streamed activity while this child is still running.
    while (!existsSync(path.join(root, phase))) await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
let result;
if (probe) {
  const model = platform === 'copilot' ? 'gpt-6.1-sol' : 'claude-sonnet-4-6';
  const url = platform === 'copilot' ? process.env.COPILOT_PROVIDER_BASE_URL + '/responses'
    : process.env.ANTHROPIC_BASE_URL + '/v1/messages';
  const payload = platform === 'copilot' ? {model,tools:[]}
    : {model,tools:[],system:argument('--system-prompt'),messages:[{role:'user',content:prompt}]};
  const headers = {'content-type':'application/json',...(platform === 'claude' ? {'x-api-key':process.env.AGENTIC_COMMERCE_CLAUDE_KEY}:{})};
  const response = await fetch(url, {method:'POST',headers,body:JSON.stringify(payload)});
  if (!response.ok) throw new Error('Synthetic capability probe failed');
  await response.text(); result = {ok:true};
} else {
  const input = JSON.parse(prompt.split('INPUT DATA:\\n')[1]);
  result = {taskId:input.task.taskId,role:input.task.role,inputRevision:input.inputRevision,outcome:'delivered',
    artifacts:input.task.outputs.map((type)=>({type,content:'PRIVATE_ARTIFACT_SENTINEL'})),findings:[],questions:[],
    limitations:['Process fixture; no native or runtime verification.']};
}
const text = JSON.stringify(result);
if (platform === 'codex') {
  emit({type:'thread.started',thread_id:'PRIVATE_SESSION_SENTINEL'}); await checkpoint('session-started');
  emit({type:'thread.started',thread_id:'PRIVATE_SESSION_SENTINEL'});
  emit({type:'turn.started'}); await checkpoint('response-started');
  emit({type:'item.completed',item:{type:'reasoning',text:'PRIVATE_REASONING_SENTINEL'}});
  if (options.invalid) { emit({type:'item.completed',item:{type:'command_execution',command:'PRIVATE_COMMAND_SENTINEL'}}); }
  else {
    emit({type:'item.completed',item:{type:'agent_message',text}}); await checkpoint('response-received');
    emit({type:'item.completed',item:{type:'agent_message',text}});
    writeFileSync(argument('--output-last-message'),text);
    emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});
  }
} else if (platform === 'copilot') {
  emit({type:'session.info',data:{infoType:'configuration',message:'Disabled tools: PRIVATE_CONFIGURATION_SENTINEL'}});
  await checkpoint('session-started');
  emit({type:'session.info',data:{infoType:'configuration',message:'Disabled tools: PRIVATE_CONFIGURATION_SENTINEL'}});
  emit({type:'assistant.turn_start',data:{privateReasoning:'PRIVATE_REASONING_SENTINEL'}}); await checkpoint('response-started');
  emit({type:'model.call_start',data:{model:'gpt-6.1-sol'}});
  emit({type:'assistant.message',data:{content:text,toolRequests:options.invalid?[{name:'PRIVATE_TOOL_SENTINEL'}]:[]}});
  if (!options.invalid) {
    await checkpoint('response-received');
    emit({type:'model.call_finished',data:{outcome:'success'}});
    emit({type:'result',exitCode:0,usage:{codeChanges:{linesAdded:0,linesRemoved:0,filesModified:[]}}});
  }
} else {
  const session_id = 'PRIVATE_SESSION_SENTINEL', model = 'claude-sonnet-4-6';
  emit({type:'system',subtype:'init',session_id,cwd:process.cwd(),model,claude_code_version:'2.1.334',
    permissionMode:'dontAsk',tools:[],mcp_servers:[],skills:[],plugins:[],slash_commands:[]});
  await checkpoint('session-started');
  const assistant = (content) => ({type:'assistant',session_id,message:{id:'PRIVATE_MESSAGE_ID_SENTINEL',model,role:'assistant',content}});
  emit(assistant([{type:'thinking',thinking:'PRIVATE_REASONING_SENTINEL'}])); await checkpoint('response-started');
  emit(assistant([{type:'text',text}]));
  emit({type:'result',subtype:'success',session_id,is_error:false,num_turns:1,result:text,stop_reason:options.invalid?'tool_use':'end_turn',
    permission_denials:[],usage:{input_tokens:1,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0},modelUsage:{[model]:{}}});
  if (!options.invalid) await checkpoint('response-received');
}
`, { mode: 0o700 });
  write();
  return { root, write };
}

for (const platform of ['codex', 'copilot', 'claude']) {
  test(`${platform} streams only bounded activity phases before the worker exits`, async (t) => {
    const f = fixture(t, platform);
    const catalog = { models: [] };
    const capabilities = platform === 'copilot' ? await probeCopilotCapabilities()
      : platform === 'claude' ? await probeClaudeCapabilities()
        : { model: 'synthetic', catalog, catalogRevision: digest(JSON.stringify(catalog)) };
    const run = { codex: runCodex, copilot: runCopilot, claude: runClaude }[platform];
    const options = { capabilities, timeoutMs: 3000,
      ...(platform === 'copilot' ? { localProvider: 'http://127.0.0.1:1/v1' } : {}) };
    f.write({ handshake: true });
    let settled = false;
    const activity = [];
    const pending = run(input, { ...options, onActivity: (event) => {
      assert.equal(settled, false);
      activity.push(event);
      writeFileSync(path.join(f.root, event.activity), 'observed');
    } }).finally(() => { settled = true; });
    const response = await pending;
    assert.equal(response.result.artifacts[0].content, 'PRIVATE_ARTIFACT_SENTINEL');
    assert.deepEqual(activity, phases.map((phase) => ({ activity: phase })));
    assert.equal(JSON.stringify(activity).includes('PRIVATE_'), false);

    f.write({ invalid: true });
    const rejectedActivity = [];
    await assert.rejects(run(input, { ...options, onActivity: (event) => rejectedActivity.push(event) }),
      platform === 'codex' ? /Unexpected worker tool activity/ : platform === 'copilot' ? /Unexpected Copilot tool activity/ : /incomplete native turn/);
    assert.deepEqual(rejectedActivity, phases.slice(0, 2).map((phase) => ({ activity: phase })));
    assert.equal(JSON.stringify(rejectedActivity).includes('PRIVATE_'), false);
  });
}
