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
import { colors, type Color } from '../../../shared/colors.ts';

// Bundled workers. Nothing is fetched from the internet.
self.MonacoEnvironment = {
  getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()),
};

/** The colors of the app, with different ones for the parts of code. */
function defineTheme(theme: 'light' | 'dark') {
  const c = colors[theme];
  const rule = (tokens: string, color: Color) =>
    tokens.split(' ').map((token) => ({ token, foreground: c[color].slice(1) }));
  /** See-through, for marks that text stays readable on. */
  const faint = (color: Color) => `${c[color]}38`;
  monaco.editor.defineTheme(`app-${theme}`, {
    base: theme === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      ...rule('comment metatag', 'muted'),
      ...rule('string string.value.json attribute.value string.sql', 'success'),
      ...rule('string.key.json attribute.name type key', 'info'),
      ...rule('number constant regexp', 'warning'),
      ...rule('keyword keyword.json predefined', 'patch'),
      ...rule('tag metatag.html', 'live'),
      ...rule('variable annotation string.escape', 'delete'),
      ...rule('delimiter operator', 'ink'),
    ],
    colors: {
      foreground: c.ink,
      focusBorder: c.brand,
      'editor.background': c.canvas,
      'editor.foreground': c.ink,
      'editorGutter.background': c.canvas,
      'editor.placeholder.foreground': c.muted,
      'editorLineNumber.foreground': c.muted,
      'editorLineNumber.activeForeground': c.ink,
      'editorCursor.foreground': c.ink,
      'editor.selectionBackground': faint('brand'),
      'editor.inactiveSelectionBackground': faint('field'),
      'editor.selectionHighlightBackground': faint('field'),
      'editor.wordHighlightBackground': faint('field'),
      'editor.lineHighlightBorder': c.line,
      'editor.findMatchBackground': `${c.warning}70`,
      'editor.findMatchHighlightBackground': faint('warning'),
      'editorIndentGuide.background1': c.line,
      'editorIndentGuide.activeBackground1': c.field,
      'editorBracketMatch.background': c.raised,
      'editorBracketMatch.border': c.field,
      'editorBracketHighlight.foreground1': c.info,
      'editorBracketHighlight.foreground2': c.patch,
      'editorBracketHighlight.foreground3': c.live,
      'editorError.foreground': c.danger,
      'editorWarning.foreground': c.warning,
      'editorInfo.foreground': c.info,
      'editorWidget.background': c.float,
      'editorWidget.foreground': c.ink,
      'editorWidget.border': c.line,
      'editorHoverWidget.background': c.float,
      'editorHoverWidget.border': c.line,
      'editorSuggestWidget.background': c.float,
      'editorSuggestWidget.border': c.line,
      'editorSuggestWidget.foreground': c.ink,
      'editorSuggestWidget.selectedBackground': c.selected,
      'editorSuggestWidget.selectedForeground': c.ink,
      'editorSuggestWidget.highlightForeground': c.brand,
      'editorSuggestWidget.focusHighlightForeground': c.brand,
      'input.background': c.raised,
      'input.foreground': c.ink,
      'input.border': c.field,
      'input.placeholderForeground': c.muted,
      'inputOption.activeBackground': c.selected,
      'inputOption.activeBorder': c.brand,
      'inputOption.activeForeground': c.ink,
      'list.hoverBackground': c.raised,
      'menu.background': c.float,
      'menu.foreground': c.ink,
      'menu.selectionBackground': c.raised,
      'menu.selectionForeground': c.ink,
      'menu.separatorBackground': c.line,
      'textLink.foreground': c.brand,
      'textLink.activeForeground': c.brand,
      'progressBar.background': c.info,
      'scrollbar.shadow': `${c.canvas}00`,
      'scrollbarSlider.background': faint('field'),
      'scrollbarSlider.hoverBackground': `${c.field}80`,
      'scrollbarSlider.activeBackground': c.field,
      'diffEditor.insertedTextBackground': faint('success'),
      'diffEditor.removedTextBackground': faint('danger'),
      'diffEditor.insertedLineBackground': `${c.success}1a`,
      'diffEditor.removedLineBackground': `${c.danger}1a`,
    },
  });
}
defineTheme('light');
defineTheme('dark');

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => monaco.editor.setTheme(dark.matches ? 'app-dark' : 'app-light');
dark.addEventListener('change', applyTheme);
applyTheme();

export { monaco };
