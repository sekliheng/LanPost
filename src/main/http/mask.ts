import type { Exchange, Failure } from '../../shared/http.ts';
import type { HeaderList } from '../../shared/records.ts';
import type { ScriptReport } from '../../shared/scripts.ts';
import { encodeInQuery } from '../../shared/resolveRequest.ts';

export const MASK = '••••••';

/** Hides secrets in what the console, the history and error messages show. */
export class Masker {
  readonly #forms: string[];

  constructor(secrets: Iterable<string>) {
    const forms = new Set<string>();
    for (const secret of secrets) {
      if (secret === '') continue;
      forms.add(secret).add(secret.trim()).add(secret.toLowerCase());
      // The same secret looks different in a URL, a form and JSON.
      forms.add(encodeURIComponent(secret));
      forms.add(encodeURI(secret));
      forms.add(new URLSearchParams([['', secret]]).toString().slice(1));
      forms.add(JSON.stringify(secret).slice(1, -1));
      const inQuery = encodeInQuery(secret);
      forms.add(inQuery).add(new URL(`http://h/?${inQuery}`).search.slice(1));
      forms.add(
        new URL(`http://h/${secret.replace(/[?#]/g, encodeURIComponent)}`).pathname.slice(1),
      );
    }
    forms.delete('');
    // The longest first, so that no part of a longer form is left over.
    this.#forms = [...forms].sort((a, b) => b.length - a.length);
  }

  text(text: string): string {
    return this.#forms.reduce((result, form) => result.replaceAll(form, MASK), text);
  }

  exchange(exchange: Exchange): Exchange {
    const headers = (list: HeaderList): HeaderList =>
      list.map(([name, value]) => [name, this.text(value)]);
    return {
      ...exchange,
      url: this.text(exchange.url),
      requestHeaders: headers(exchange.requestHeaders),
      requestBody: this.text(exchange.requestBody),
      responseHeaders: headers(exchange.responseHeaders),
    };
  }

  report({ tests, logs, errors }: ScriptReport): ScriptReport {
    return {
      tests: tests.map((test) => ({
        ...test,
        name: this.text(test.name),
        message: this.text(test.message),
      })),
      logs: logs.map((line) => ({ ...line, text: this.text(line.text) })),
      errors: errors.map((error) => ({ ...error, message: this.text(error.message) })),
    };
  }

  failure(failure: Failure): Failure {
    return {
      ...failure,
      title: this.text(failure.title),
      detail: this.text(failure.detail),
      hints: failure.hints.map((hint) => this.text(hint)),
    };
  }
}
