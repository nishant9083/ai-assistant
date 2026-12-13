import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { Agent } from '../../core/agent/agent';
import { toCompatHistory } from '../../core/agent/compat';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import { CoreConfig, DEFAULT_CONFIG } from '../../core/config/types';
import type { Host } from '../../core/host';
import { mcpToolResult } from '../../core/mcp/result';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import { PermissionService } from '../../core/permissions/permissionService';
import { ImagePart, Message, newId, ToolResultPart } from '../../core/protocol/messages';
import { toOllamaMessages } from '../../core/providers/ollama';
import { toOpenAIMessages } from '../../core/providers/openaiCompatible';
import type { ChatChunk, ChatRequest, LLMProvider, ModelCapabilities } from '../../core/providers/types';
import { readFileTool } from '../../core/tools/builtin/fileTools';
import { ToolRegistry } from '../../core/tools/registry';
import type { Tool } from '../../core/tools/types';
import { MAX_IMAGE_BYTES, prepareToolImages, sniffImage } from '../../core/util/images';
import { call, user } from './agent.test';
import { ctxFor, makeWorkspace } from './tools.test';

// a valid 1x1 PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_B64, 'base64');
const img = (data = PNG_B64): ImagePart => ({ type: 'image', mimeType: 'image/png', data });

const toolMsg = (...results: Partial<ToolResultPart>[]): Message => ({
  id: newId('m'),
  role: 'tool',
  createdAt: 0,
  parts: results.map(r => ({ type: 'tool_result', callId: newId('c'), name: 'read_file', content: 'ok', ...r })),
});

suite('core: images from tools', () => {
  test('recognises image formats by their bytes', () => {
    assert.strictEqual(sniffImage(PNG), 'image/png');
    assert.strictEqual(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.strictEqual(sniffImage(Buffer.from('GIF89a')), 'image/gif');
    assert.strictEqual(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
    assert.strictEqual(sniffImage(Buffer.from('hello world')), undefined);
  });

  test('read_file returns an image to a vision model', async () => {
    const root = makeWorkspace();
    fs.writeFileSync(path.join(root, 'shot.png'), PNG);
    const r = await readFileTool.execute({ path: 'shot.png' }, { ...ctxFor(root), vision: true });
    assert.strictEqual(r.images?.length, 1);
    assert.strictEqual(r.images[0].mimeType, 'image/png');
    assert.strictEqual(r.images[0].data, PNG_B64);
    assert.match(r.content, /shot\.png: PNG image/);
  });

  test('read_file explains when the model cannot see images, or the image is too big or unsupported', async () => {
    const root = makeWorkspace();
    fs.writeFileSync(path.join(root, 'shot.png'), PNG);
    await assert.rejects(readFileTool.execute({ path: 'shot.png' }, ctxFor(root)), /cannot see images.*vision model/);

    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    fs.writeFileSync(path.join(root, 'big.png'), big);
    await assert.rejects(readFileTool.execute({ path: 'big.png' }, { ...ctxFor(root), vision: true }), /smaller copy/);

    fs.writeFileSync(path.join(root, 'icon.bmp'), Buffer.from('BM\0\0\0\0\0\0\0\0'));
    await assert.rejects(readFileTool.execute({ path: 'icon.bmp' }, { ...ctxFor(root), vision: true }), /Convert it to PNG/);

    // SVG is text and is still read as text
    fs.writeFileSync(path.join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
    const svg = await readFileTool.execute({ path: 'logo.svg' }, { ...ctxFor(root), vision: true });
    assert.ok(!svg.images && svg.content.includes('<svg'));
  });

  test('only the most recent tool images are sent; none to a model without vision', () => {
    const history = [
      toolMsg({ images: [img('a'), img('b')] }),
      user('next'),
      toolMsg({ images: [img('c')] }, { images: [img('d'), img('e')] }),
    ];
    const kept = prepareToolImages(history, { vision: true, max: 3 });
    const data = kept.flatMap(m => m.parts.flatMap(p => (p.type === 'tool_result' ? (p.images ?? []).map(i => i.data) : [])));
    assert.deepStrictEqual(data, ['c', 'd', 'e']);
    const oldest = kept[0].parts[0] as ToolResultPart;
    assert.strictEqual(oldest.images, undefined);
    assert.match(oldest.content, /2 older images .* no longer attached/);
    assert.strictEqual(history[0].parts[0].type === 'tool_result' && history[0].parts[0].images?.length, 2, 'input not mutated');

    const none = prepareToolImages(history, { vision: false });
    assert.ok(none.every(m => m.parts.every(p => p.type !== 'tool_result' || !p.images)));
    assert.match((none[2].parts[1] as ToolResultPart).content, /2 images not shown: the current model cannot see images/);
  });

  test('Ollama: tool images follow the results as a user message', () => {
    const out = toOllamaMessages(toolMsg({ content: 'r1' }, { content: 'r2', summary: 'Read shot.png', images: [img()] }));
    assert.deepStrictEqual(
      out.map(m => m.role),
      ['tool', 'tool', 'user']
    );
    assert.deepStrictEqual(out[2].images, [PNG_B64]);
    assert.match(out[2].content, /Image returned by the read_file tool \(Read shot\.png\)/);
  });

  test('OpenAI-compatible: images go in a user message after all tool messages', () => {
    const out = toOpenAIMessages([toolMsg({ content: 'r1', images: [img()] }, { content: 'r2' })]);
    assert.deepStrictEqual(
      out.map(m => m.role),
      ['tool', 'tool', 'user']
    );
    const content = out[2].content as { type: string; image_url?: { url: string } }[];
    assert.strictEqual(content[1].image_url?.url, `data:image/png;base64,${PNG_B64}`);
  });

  test('prompt-based tool calling keeps the images on the result message', () => {
    const [m] = toCompatHistory([toolMsg({ images: [img()] })]);
    assert.strictEqual(m.role, 'user');
    assert.ok(m.parts.some(p => p.type === 'image'));
  });

  test('MCP image content becomes images; unsupported formats stay as notes', () => {
    const r = mcpToolResult({
      content: [
        { type: 'text', text: 'Screenshot taken' },
        { type: 'image', mimeType: 'image/png', data: PNG_B64 },
        { type: 'image', mimeType: 'image/tiff', data: 'AAAA' },
        { type: 'resource', resource: { uri: 'file:///x.jpg', mimeType: 'image/jpeg', blob: '/9j/AAAA' } },
      ],
    });
    assert.strictEqual(r.images?.length, 2);
    assert.match(r.content, /Screenshot taken\n\[image 1: image\/png, .*attached\]\n\[image image\/tiff.*not viewable\]/);
  });

  test('system prompt mentions images only for vision models', () => {
    const base = { env: { os: 'test' }, mode: 'agent' as const, hasTools: true, toolNames: ['read_file'], editorBudgetChars: 0 };
    assert.match(buildSystemPrompt({ ...base, vision: true }), /## Images\nYou can see images: read an image file/);
    assert.doesNotMatch(buildSystemPrompt(base), /## Images/);
  });
});

// ------------------------------------------------------------------ agent end to end

const caps = (vision: boolean): ModelCapabilities => ({
  completion: true,
  tools: true,
  vision,
  thinking: false,
  insert: false,
  embedding: false,
  remote: false,
  contextLength: 32768,
  source: 'reported',
});

function agentWith(vision: boolean, script: ChatChunk[][]) {
  const requests: ChatRequest[] = [];
  const provider: LLMProvider = {
    id: 'fake',
    displayName: 'Fake',
    listModels: async () => [{ id: 'm', provider: 'fake', capabilities: caps(vision) }],
    getCapabilities: async () => caps(vision),
    async *chat(req) {
      requests.push(req);
      for (const c of script.shift() ?? [{ type: 'text', text: 'done' }]) {
        yield c;
      }
      yield { type: 'done' };
    },
  };
  const cfg: CoreConfig = DEFAULT_CONFIG;
  const host: Host = {
    name: 'cli',
    log: { info() {}, warn() {}, error() {} },
    storageDir: () => '.',
    workspaceRoot: () => undefined,
    workspaceId: () => undefined,
    environment: async () => ({ os: 'test' }),
  };
  const screenshot: Tool<Record<string, never>> = {
    name: 'screenshot',
    description: 'Take a screenshot',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    modes: ['agent'],
    summarize: () => 'Screenshot',
    execute: async (_a, ctx) => ({ content: `vision=${ctx.vision}`, images: [img(), img(), img(), img(), img(), img()] }),
  };
  const tools = new ToolRegistry();
  tools.register(screenshot as Tool<never>);
  const agent = new Agent({
    provider: () => provider,
    capabilities: new CapabilityService(
      () => provider,
      () => cfg
    ),
    config: () => cfg,
    host,
    tools,
    permissions: new PermissionService({ config: () => cfg, host }),
    approvals: new ApprovalBroker(),
  });
  return { agent, requests };
}

async function runTurn(agent: Agent) {
  const messages: Message[] = [];
  for await (const ev of agent.runTurn([user('look')], {
    model: 'm',
    mode: 'agent',
    signal: new AbortController().signal,
    sessionId: 's',
  })) {
    if (ev.type === 'message_end') {
      messages.push(ev.message);
    }
  }
  return messages;
}

suite('core: agent and tool images', () => {
  test('a vision model receives the images a tool returns (at most 4 per result)', async () => {
    const { agent, requests } = agentWith(true, [[call('screenshot', {})]]);
    const messages = await runTurn(agent);
    const result = messages[1].parts[0] as ToolResultPart;
    assert.strictEqual(result.content, 'vision=true');
    assert.strictEqual(result.images?.length, 4);
    const sent = requests[1].messages.at(-1)!.parts[0] as ToolResultPart;
    assert.strictEqual(sent.images?.length, 4);
  });

  test('a model without vision gets a note instead of the images', async () => {
    const { agent, requests } = agentWith(false, [[call('screenshot', {})]]);
    await runTurn(agent);
    const sent = requests[1].messages.at(-1)!.parts[0] as ToolResultPart;
    assert.strictEqual(sent.images, undefined);
    assert.match(sent.content, /^vision=false\n\[4 images not shown/);
  });
});
