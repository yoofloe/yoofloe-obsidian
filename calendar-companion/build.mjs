import { builtinModules, createRequire } from 'node:module';
import { mkdir, copyFile, readFile, readdir } from 'node:fs/promises';
import { watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../package.json', import.meta.url));
const { build, context, transform } = require('esbuild');
const test = process.argv.includes('--test');
await mkdir(new URL('dist/', import.meta.url), { recursive: true });
const notices = await Promise.all(['htmlparser2/LICENSE', 'entities/LICENSE', 'postal-mime/LICENSE.txt', 'xlsx/LICENSE'].map(async path => {
  const text = await readFile(new URL('../node_modules/' + path, import.meta.url), 'utf8');
  return '/*! ' + path + '\n' + text.replaceAll('\r\n', '\n').replaceAll('*/', '* /') + '\n*/';
}));
// Package the browser worker locally. The public plugin still ships a single JS file.
const worker = await build({ absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['src/excel-worker.ts'], bundle: true, minify: true, write: false, metafile: true,
  platform: 'browser', format: 'iife', target: 'es2022', legalComments: 'inline' });
const options = { absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  define: { __EXCEL_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
  footer: test ? {} : { js: notices.join('\n') },
  entryPoints: test ? ['src/chronohud-protocol.ts','src/chronohud-lookup-session.ts','src/chronohud-access.ts','src/calendar-insights.ts','src/calendar-workspace-access.ts','src/calendar-workspace-catalog.ts','src/calendar-workspace-draft.ts','src/calendar-workspace-query.ts','src/calendar-workspace-lookup-session.ts','src/calendar-workspace-change.ts','src/calendar-workspace-change-session.ts','src/calendar-change.ts','src/calendar-change-session.ts','src/calendar-change-draft.ts','src/calendar-change-controller.ts','src/input-budget.ts','src/selection-reference.ts','src/protocol.ts','src/session.ts','src/notes.ts','src/openai.ts','src/ai-preferences.ts','src/openai-models.ts','src/gemini.ts','src/gemini-models.ts','src/ai-session.ts','src/ai-models.ts','src/modal-inputs.ts','src/record-types.ts','src/question-query.ts','src/question-input.ts','src/note-context.ts','src/note-workspace.ts','src/effort.ts','src/agent-policy.ts','src/agent-protocol.ts','src/agent-task.ts','src/responses-socket.ts','src/work-activity.ts','src/vault-agent.ts','src/workspace.ts','src/request-limit.ts','src/chat-history.ts','src/chat-copy.ts','src/conversation-intent.ts','src/conversation-library.ts','src/conversation-context.ts','src/research.ts','src/generated-files.ts','src/attachments.ts','src/provider-files.ts'] : ['src/main.ts'],
  outdir: 'dist', bundle: true, platform: 'browser', format: test ? 'esm' : 'cjs', external: ['obsidian', 'node:*', ...builtinModules, 'bufferutil', 'utf-8-validate'],
  // Keep the Node WebSocket entry behind the desktop-only dynamic import.
  alias: { ws: require.resolve('ws') },
  target: 'es2022', minify: !test, logLevel: 'warning' };
if (test) options.entryPoints.push('src/command-editor.ts', 'src/tool-library.ts', 'src/discovery.ts', 'src/productivity.ts', 'src/study.ts', 'src/tool-session.ts', 'src/smart-actions.ts', 'src/change-sections.ts', 'src/task-progress.ts', 'src/chat-tables.ts', 'src/device-records.ts', 'src/conversation-storage.ts', 'src/shared-conversations.ts', 'src/composer-input.ts',
  'src/diagnostics.ts', 'src/diagnostic-network.ts', 'src/openai-request.ts', 'src/android-model-stream.ts', 'src/background-response.ts');
if (test) options.entryPoints.push('src/eml.ts');
const copyPayload = async () => {
  if (test) return;
  const css = await transform(await readFile(new URL('styles.css', import.meta.url), 'utf8'), { loader: 'css', minify: true, logLevel: 'silent' });
  if (/!\s*important\b/i.test(css.code)) throw Error('Directory CSS check failed: replace !important with scoped selector specificity.');
  if (/\bdisplay:contents\b/i.test(css.code)) throw Error('Directory CSS check failed: use an explicit layout container instead of partially supported display:contents.');
  for (const name of ['manifest.json','styles.css']) await copyFile(new URL(name, import.meta.url),new URL(`dist/${name}`, import.meta.url));
};
if (process.argv.includes('--watch') && !test) {
  const ctx = await context({ ...options, plugins: [{ name: 'copy-payload', setup(builder) { builder.onEnd(async result => { if (!result.errors.length) await copyPayload(); }); } }] });
  await ctx.watch();
  const watchers = ['manifest.json', 'styles.css'].map(name => watch(new URL(name, import.meta.url), () => { void copyPayload().catch(() => process.stderr.write('Could not copy the local payload. Rebuild before installing.\n')); }));
  const stop = () => { for (const watcher of watchers) watcher.close(); void ctx.dispose().then(() => process.exit(0)); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
} else {
  const result = await build({ ...options, metafile: !test });
  if (!test) {
    const included = new Set([...Object.keys(result.metafile.inputs), ...Object.keys(worker.metafile.inputs)]);
    const excluded = (await readdir(new URL('src/', import.meta.url))).filter(name => name.endsWith('.ts') && !included.has('src/' + name));
    const reasons = new Map([
      ['calendar-workspace-file.ts', 'Shared type contract'],
      ['tool-context.ts', 'Shared note tool interfaces'],
      ['gemini.ts', 'Dormant provider'],
      ['gemini-models.ts', 'Dormant catalog']
    ]);
    const unexpected = excluded.filter(name => !reasons.has(name));
    if (unexpected.length) throw Error('Review source files outside the public entry: ' + unexpected.join(', '));
    for (const [name, reason] of reasons) {
      if (!excluded.includes(name)) throw Error('Review the public entry for ' + name);
      console.log('Excluded', name, reason);
    }
  }
  await copyPayload();
}
