import { lazy, Suspense } from 'react';

export type EditorHandle = {
  find: () => void;
  /** Puts text where the cursor is. */
  insert: (text: string) => void;
  /** Adds lines at the end. */
  append: (text: string) => void;
};

export interface CodeEditorProps {
  value: string;
  language: string;
  label: string;
  /** Leave out for a read-only view. */
  onChange?: (value: string) => void;
  placeholder?: string;
  handleRef?: React.RefObject<EditorHandle | null>;
  /** Marks variables, and shows their value under the mouse. */
  marksVariables?: boolean;
}

// The editor is by far the largest part of the app, so it is only loaded when one is shown.
const MonacoEditor = lazy(async () => ({
  default: (await import('./MonacoEditor.tsx')).MonacoEditor,
}));

export const CodeEditor = (props: CodeEditorProps) => (
  <Suspense fallback={<div className="h-full" />}>
    <MonacoEditor {...props} />
  </Suspense>
);
