import * as monaco from 'monaco-editor/editor/editor.api.js';
// All features, before the first editor is made. JSON support loads them later anyway, and
// features added to an editor service that already exists fail.
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/go/register.js';
import 'monaco-editor/languages/definitions/graphql/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/php/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/features/json/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';

// Bundled workers. Nothing is fetched from the internet.
self.MonacoEnvironment = {
  getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()),
};

const defineTheme = (name: string, base: 'vs' | 'vs-dark', background: string, muted: string) =>
  monaco.editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [],
    colors: {
      'editor.background': background,
      'editorGutter.background': background,
      'editor.placeholder.foreground': muted,
    },
  });
defineTheme('app-light', 'vs', '#ffffff', '#586668');
defineTheme('app-dark', 'vs-dark', '#15191c', '#98a5ab');

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => monaco.editor.setTheme(dark.matches ? 'app-dark' : 'app-light');
dark.addEventListener('change', applyTheme);
applyTheme();

export { monaco };
