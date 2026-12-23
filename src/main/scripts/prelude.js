/*
 * Runs inside the sandbox before each script, and builds what scripts can use. It is loaded as
 * text and never runs in the app itself. The supported calls are listed in docs/SCRIPTING.md.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-expressions -- The host takes its value.
(function start(inputText) {
  const { parse, stringify } = JSON;
  const { chai } = globalThis;
  delete globalThis.chai;
  const input = parse(inputText);
  const isTest = input.kind === 'test';
  const LOGS_KEPT = 1000;
  const LOG_LENGTH = 10000;

  const changes = [];
  const tests = [];
  const logs = [];
  let error = null;

  // Clear errors for what is not supported

  /** Names that JavaScript and the assertions look for by themselves. */
  const quiet = new Set(['then', 'toJSON', 'inspect', 'nodeType', 'asymmetricMatch', 'length']);
  const reasons = {
    'pm.sendRequest': 'Scripts have no network access.',
    'pm.response': 'There is no response before the request is sent. Use it in a test script.',
    'pm.setNextRequest': 'The runner always goes through requests in order.',
    'pm.execution': 'The runner always goes through requests in order.',
    'pm.cookies': 'Read the Set-Cookie header of the response instead.',
    'pm.visualizer': 'There is no visualizer.',
    'pm.require': 'Scripts cannot load packages.',
  };
  const unsupported = (name) =>
    new Error(`${name} is not supported. ${reasons[name] || 'The scripting guide lists what is.'}`);
  /** Using something that does not exist says so, where JavaScript would stay silent. */
  const guard = (name, target) =>
    new Proxy(target, {
      get(object, key, receiver) {
        if (key in object || typeof key === 'symbol' || quiet.has(key)) {
          return Reflect.get(object, key, receiver);
        }
        throw unsupported(`${name}.${key}`);
      },
      set(object, key, value, receiver) {
        const { set } = Object.getOwnPropertyDescriptor(object, key) || {};
        if (!set) throw new Error(`${name}.${String(key)} cannot be set by a script.`);
        return Reflect.set(object, key, value, receiver);
      },
    });

  // Variables

  const toText = (value) => {
    if (typeof value === 'string') return value;
    if (value === undefined || value === null) return String(value);
    return typeof value === 'object' ? stringify(value) : String(value);
  };
  const maps = {};
  for (const scope of ['local', 'data', 'environment', 'project', 'global']) {
    const entries = input.variables[scope];
    maps[scope] = entries && new Map(entries);
  }
  const order = ['local', 'data', 'environment', 'project', 'global'];
  const find = (scopes, key) => {
    const scope = scopes.find((name) => maps[name] && maps[name].has(key));
    return scope && { value: maps[scope].get(key) };
  };
  const random = (limit) => Math.floor(Math.random() * limit);
  const dynamic = {
    $guid: () =>
      'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (letter) =>
        (letter === 'x' ? random(16) : 8 + random(4)).toString(16),
      ),
    $timestamp: () => String(Math.floor(Date.now() / 1000)),
    $randomInt: () => String(random(1001)),
  };
  const replaceIn = (scopes, text, parents = []) =>
    toText(text).replace(/\{\{([^{}]+)\}\}/g, (original, inner) => {
      const name = inner.trim();
      if (Object.hasOwn(dynamic, name)) return dynamic[name]();
      const found = find(scopes, name);
      if (!found || parents.includes(name) || parents.length > 20) return original;
      return replaceIn(scopes, found.value, [...parents, name]);
    });

  const missing = {
    environment: 'No environment is chosen, so nothing can be saved in it. Choose one at the top.',
    project: 'This request is not in a project, so it has no project variables.',
  };
  const change = (scope, key, value) => {
    const name = toText(key).trim();
    if (!maps[scope]) throw new Error(missing[scope]);
    if (!/^[^{}$][^{}]{0,199}$/.test(name)) {
      throw new Error(`“${name}” cannot be the name of a variable.`);
    }
    if (value === null) maps[scope].delete(name);
    else maps[scope].set(name, value);
    changes.push({ scope, key: name, value });
  };
  const variables = (name, writes, reads, more = {}) =>
    guard(name, {
      get: (key) => find(reads, toText(key))?.value,
      has: (key) => find(reads, toText(key)) !== undefined,
      set: (key, value) => change(writes, key, toText(value)),
      unset: (key) => {
        if (maps[writes] && maps[writes].has(toText(key))) change(writes, key, null);
      },
      clear: () => {
        for (const key of [...(maps[writes] || new Map()).keys()]) change(writes, key, null);
      },
      toObject: () => {
        const all = [...reads].reverse().flatMap((scope) => [...(maps[scope] || [])]);
        return Object.fromEntries(all);
      },
      replaceIn: (text) => replaceIn(reads, text),
      ...more,
    });

  // Lists of names and values, such as headers

  const list = (name, entries, { ignoresCase = false, refuse = null, changed = () => {} } = {}) => {
    const same = (a, b) => (ignoresCase ? a.toLowerCase() === b.toLowerCase() : a === b);
    const matching = (key) => entries.filter(([k]) => same(k, toText(key)));
    const items = () => entries.map(([key, value]) => ({ key, value }));
    const edit = (work) => {
      if (refuse) throw new Error(`${name} cannot be changed here. ${refuse}`);
      work();
      changed();
    };
    const pairOf = (item, value) => {
      if (typeof item === 'object' && item !== null) return [toText(item.key), toText(item.value)];
      if (value !== undefined) return [toText(item), toText(value)];
      throw new Error(`${name} needs a key and a value, such as { key: 'a', value: 'b' }.`);
    };
    const remove = (key) => {
      const target = typeof key === 'object' && key !== null ? key.key : key;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (same(entries[i][0], toText(target))) entries.splice(i, 1);
      }
    };
    return guard(name, {
      get: (key) => matching(key).at(-1)?.[1],
      has: (key, value) =>
        matching(key).some(([, found]) => value === undefined || found === toText(value)),
      one: (key) => {
        const [found] = matching(key).slice(-1);
        return found && { key: found[0], value: found[1] };
      },
      all: items,
      each: (work) => items().forEach(work),
      map: (work) => items().map(work),
      filter: (work) => items().filter(work),
      find: (work) => items().find(work),
      count: () => entries.length,
      toObject: () => Object.fromEntries(entries),
      add: (item, value) => edit(() => entries.push(pairOf(item, value))),
      upsert: (item, value) =>
        edit(() => {
          const pair = pairOf(item, value);
          const index = entries.findIndex(([key]) => same(key, pair[0]));
          remove(pair[0]);
          entries.splice(index < 0 ? entries.length : index, 0, pair);
        }),
      remove: (key) => edit(() => remove(key)),
      toString: () => entries.map(([key, value]) => `${key}: ${value}`).join('\n'),
    });
  };

  // The request

  const sent = input.request;
  let isChanged = false;
  let newBody = null;
  const touch = () => (isChanged = true);
  const refuse = isTest ? 'The request has been sent already.' : null;
  const onlyBefore = (what) => {
    if (refuse) throw new Error(`${what} cannot be changed here. ${refuse}`);
    touch();
  };

  const splitUrl = () => {
    const [, base, query, fragment] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(sent.url) || [];
    return { base: base || '', query: query || '', fragment: fragment || '' };
  };
  const queryOf = () => {
    const { query } = splitUrl();
    const pairs = query === '' ? [] : query.split('&');
    return pairs.map((pair) => {
      const equals = pair.indexOf('=');
      return equals < 0 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)];
    });
  };
  const setQuery = (pairs) => {
    const { base, fragment } = splitUrl();
    const query = pairs.map(([key, value]) => `${key}=${value}`).join('&');
    sent.url = `${base}${query === '' ? '' : `?${query}`}${fragment}`;
    touch();
  };
  const addressParts = () => {
    const [, protocol, host, path] =
      /^(?:([a-z][a-z\d+.-]*):\/\/)?([^/]*)(.*)$/is.exec(splitUrl().base) || [];
    return { protocol: protocol || '', host: host || '', path: path || '' };
  };
  const url = guard('pm.request.url', {
    toString: () => sent.url,
    get protocol() {
      return addressParts().protocol;
    },
    getHost: () => addressParts().host.replace(/:\d+$/, ''),
    getPath: () => addressParts().path || '/',
    getQueryString: () => splitUrl().query,
    getPathWithQuery: () => {
      const { query } = splitUrl();
      return `${addressParts().path || '/'}${query === '' ? '' : `?${query}`}`;
    },
    get query() {
      const pairs = queryOf();
      return list('pm.request.url.query', pairs, { refuse, changed: () => setQuery(pairs) });
    },
    addQueryParams: (added) => {
      onlyBefore('The URL');
      const more =
        typeof added === 'string'
          ? added.split('&').map((pair) => {
              const [key, ...rest] = pair.split('=');
              return [key, rest.join('=')];
            })
          : [added].flat().map(({ key, value }) => [toText(key), toText(value)]);
      setQuery([...queryOf(), ...more]);
    },
    removeQueryParams: (names) => {
      onlyBefore('The URL');
      const gone = [names].flat().map((name) => toText(name?.key ?? name));
      setQuery(queryOf().filter(([key]) => !gone.includes(key)));
    },
    update: (value) => {
      onlyBefore('The URL');
      sent.url = toText(value);
    },
  });

  const headers = list('pm.request.headers', sent.headers, {
    ...{ ignoresCase: true, refuse, changed: touch },
  });
  const makeBody = () => {
    const { body } = sent;
    const setRaw = (text) => {
      onlyBefore('The body');
      sent.body = { mode: 'raw', raw: toText(text) };
      newBody = { raw: sent.body.raw };
    };
    const rowsOf = (mode) => {
      if (body.mode !== mode) return undefined;
      const isForm = mode === 'formdata';
      return list(`pm.request.body.${mode}`, body.rows, {
        refuse: refuse || (isForm ? 'Only URL-encoded and raw bodies can be.' : null),
        changed: () => {
          touch();
          newBody = { urlencoded: body.rows };
        },
      });
    };
    return guard('pm.request.body', {
      mode: body.mode,
      get raw() {
        return body.mode === 'raw' ? sent.body.raw : undefined;
      },
      set raw(text) {
        setRaw(text);
      },
      urlencoded: rowsOf('urlencoded'),
      formdata: rowsOf('formdata'),
      graphql:
        body.mode === 'graphql'
          ? Object.freeze({ query: body.query, variables: body.variables })
          : undefined,
      update: (value) => {
        if (typeof value !== 'object' || value === null) return setRaw(value);
        if (value.mode !== undefined && value.mode !== 'raw') {
          throw new Error('Scripts can only replace the body with raw text.');
        }
        return setRaw(value.raw);
      },
      isEmpty: () => body.mode === 'none' || (body.mode === 'raw' && sent.body.raw === ''),
      toString: () => {
        if (body.mode === 'raw') return sent.body.raw;
        if (body.mode === 'graphql') return stringify(body);
        return (body.rows || []).map(([key, value]) => `${key}=${value}`).join('&');
      },
    });
  };
  const request = guard('pm.request', {
    get method() {
      return sent.method;
    },
    set method(value) {
      onlyBefore('The method');
      sent.method = toText(value);
    },
    get url() {
      return url;
    },
    set url(value) {
      url.update(value);
    },
    get headers() {
      return headers;
    },
    get body() {
      return makeBody();
    },
    addHeader: (item) => headers.add(item),
    upsertHeader: (item) => headers.upsert(item),
    removeHeader: (key) => headers.remove(key),
    getHeaders: () => headers.toObject(),
    addQueryParams: (added) => url.addQueryParams(added),
    removeQueryParams: (names) => url.removeQueryParams(names),
  });

  // The response

  const makeResponse = () => {
    const { status, statusText, headers: received, timeMs, size, body } = input.response;
    const text = () => {
      if (body === null) throw new Error('This response is too large to read in a script.');
      return body;
    };
    return {
      code: status,
      status: statusText,
      responseTime: timeMs,
      responseSize: size,
      headers: list('pm.response.headers', received, {
        ...{ ignoresCase: true, refuse: 'The response has been received already.' },
      }),
      text,
      json: () => {
        try {
          return parse(text());
        } catch (cause) {
          if (body === null) throw cause;
          throw new Error(`The response is not JSON. ${cause.message}`, { cause });
        }
      },
      reason: () => statusText,
      size: () => ({ body: size }),
    };
  };
  let response;

  const { expect } = chai;
  chai.use(({ Assertion }, util) => {
    const isResponse = (assertion) => util.flag(assertion, 'object') === response;
    const only = (assertion, name) => {
      if (!isResponse(assertion)) throw new Error(`“${name}” only works on pm.response.`);
    };
    const statuses = {
      ...{ info: [100, 199], success: [200, 299], redirection: [300, 399] },
      ...{ clientError: [400, 499], serverError: [500, 599], error: [400, 599] },
      ...{ accepted: [202, 202], badRequest: [400, 400], unauthorized: [401, 401] },
      ...{ forbidden: [403, 403], notFound: [404, 404], rateLimited: [429, 429] },
    };
    const checkStatus = (assertion, name, [from, to]) => {
      const { code } = response;
      const wanted = from === to ? `status ${from}` : `a status from ${from} to ${to}`;
      assertion.assert(
        code >= from && code <= to,
        `expected ${wanted} (${name}), but got ${code}`,
        `expected something other than ${wanted}, but got ${code}`,
      );
    };
    for (const [name, range] of Object.entries(statuses)) {
      Assertion.addProperty(name, function check() {
        only(this, name);
        checkStatus(this, name, range);
      });
    }
    Assertion.overwriteProperty(
      'ok',
      (original) =>
        function ok() {
          if (isResponse(this)) checkStatus(this, 'ok', [200, 299]);
          else original.call(this);
        },
    );
    Assertion.addMethod('status', function status(wanted) {
      only(this, 'status');
      const actual = typeof wanted === 'number' ? response.code : response.status;
      this.assert(
        actual === wanted,
        `expected status ${wanted}, but got ${actual}`,
        `expected the status not to be ${wanted}`,
      );
    });
    Assertion.addMethod('header', function header(name, value) {
      only(this, 'header');
      const actual = response.headers.get(name);
      this.assert(
        value === undefined ? actual !== undefined : actual === toText(value),
        value === undefined
          ? `expected a header “${name}”`
          : `expected header “${name}” to be “${value}”, but got “${actual}”`,
        `expected no such header “${name}”`,
      );
    });
    Assertion.addMethod('body', function body(wanted) {
      only(this, 'body');
      const actual = response.text();
      const isMatch =
        wanted === undefined
          ? actual !== ''
          : wanted instanceof RegExp
            ? wanted.test(actual)
            : actual === wanted;
      this.assert(isMatch, 'expected another response body', 'expected not to get this body');
    });
    Assertion.addMethod('jsonBody', function jsonBody(path, value) {
      only(this, 'jsonBody');
      const data = response.json();
      if (path === undefined) return;
      const target = new Assertion(data);
      util.transferFlags(this, target, false);
      if (typeof path === 'object') target.eql(path);
      else if (value === undefined) target.have.nested.property(path);
      else target.have.nested.property(path).that.eqls(value);
    });
    Assertion.addProperty('json', function json() {
      only(this, 'json');
      let isJson = true;
      try {
        response.json();
      } catch {
        isJson = false;
      }
      this.assert(isJson, 'expected a JSON body', 'expected the body not to be JSON');
    });
    Assertion.addProperty('responseTime', function responseTime() {
      only(this, 'responseTime');
      util.flag(this, 'object', response.responseTime);
    });
  });
  if (input.response) {
    const made = makeResponse();
    Object.defineProperty(made, 'to', { get: () => expect(response).to });
    response = guard('pm.response', made);
  }

  // Tests and the console

  const lineOf = (cause) => {
    const [, line] = /script\.js:(\d+)/.exec(String(cause?.stack)) || [];
    return line === undefined ? null : Number(line);
  };
  const messageOf = (cause) => {
    if (typeof cause !== 'object' || cause === null) return toText(cause);
    const { name, message } = cause;
    return !name || name === 'Error' || name === 'AssertionError' ? message : `${name}: ${message}`;
  };
  const test = (name, work) => {
    const entry = { name: toText(name), status: 'failed', message: 'This test did not finish.' };
    tests.push(entry);
    const pass = () => Object.assign(entry, { status: 'passed', message: '' });
    const fail = (cause) => Object.assign(entry, { status: 'failed', message: messageOf(cause) });
    if (typeof work !== 'function') return void fail(new Error('A test needs a function.'));
    try {
      if (work.length > 0) work((cause) => (cause ? fail(cause) : pass()));
      else {
        const result = work();
        if (result && typeof result.then === 'function') result.then(pass, fail);
        else pass();
      }
    } catch (cause) {
      fail(cause);
    }
  };
  test.skip = (name) => void tests.push({ name: toText(name), status: 'skipped', message: '' });

  const show = (value) => {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value !== 'object' || value === null) return String(value);
    try {
      const text = stringify(value, null, 2);
      return text === undefined || text === '{}' ? chai.util.inspect(value) : text;
    } catch {
      return String(value);
    }
  };
  const log =
    (level) =>
    (...values) => {
      if (logs.length > LOGS_KEPT) return;
      const text =
        logs.length === LOGS_KEPT
          ? 'This script writes too much. The rest is left out.'
          : values.map(show).join(' ').slice(0, LOG_LENGTH);
      logs.push({ level, text });
    };

  // What scripts see

  const scope = (name) => [name];
  const pm = {
    info: Object.freeze({ ...input.info, eventName: isTest ? 'test' : 'prerequest' }),
    test,
    expect,
    variables: variables('pm.variables', 'local', order),
    environment: variables('pm.environment', 'environment', scope('environment'), {
      name: input.environmentName ?? undefined,
    }),
    collectionVariables: variables('pm.collectionVariables', 'project', scope('project')),
    globals: variables('pm.globals', 'global', scope('global')),
    iterationData: guard('pm.iterationData', {
      get: (key) => maps.data.get(toText(key)),
      has: (key) => maps.data.has(toText(key)),
      toObject: () => Object.fromEntries(maps.data),
    }),
    request,
    ...(response && { response }),
  };

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const btoa = (value) => {
    const text = String(value);
    let result = '';
    for (let i = 0; i < text.length; i += 3) {
      const codes = [0, 1, 2].map((offset) => text.charCodeAt(i + offset));
      if (codes.some((code) => code > 255)) throw new Error('btoa only takes Latin-1 text.');
      const bits = (codes[0] << 16) | ((codes[1] || 0) << 8) | (codes[2] || 0);
      const left = text.length - i;
      result += alphabet[bits >> 18] + alphabet[(bits >> 12) & 63];
      result += left > 1 ? alphabet[(bits >> 6) & 63] : '=';
      result += left > 2 ? alphabet[bits & 63] : '=';
    }
    return result;
  };
  const atob = (value) => {
    const text = String(value).replace(/[\s=]/g, '');
    let [bits, count, result] = [0, 0, ''];
    for (const letter of text) {
      const index = alphabet.indexOf(letter);
      if (index < 0) throw new Error('atob got text that is not Base64.');
      bits = ((bits << 6) | index) & 0xffffff;
      count += 6;
      if (count >= 8) {
        count -= 8;
        result += String.fromCharCode((bits >> count) & 255);
      }
    }
    return result;
  };

  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('pm', guard('pm', pm));
  define('atob', atob);
  define('btoa', btoa);
  define(
    'console',
    guard('console', {
      ...{ log: log('log'), info: log('info'), warn: log('warn') },
      ...{ error: log('error'), debug: log('debug') },
    }),
  );
  const noTimers = 'Scripts cannot wait.';
  const noNetwork = 'Scripts have no network access.';
  const noPackages = 'Scripts cannot load packages.';
  const calls = {
    ...{ setTimeout: noTimers, setInterval: noTimers, setImmediate: noTimers },
    ...{ fetch: noNetwork, XMLHttpRequest: noNetwork, WebSocket: noNetwork, require: noPackages },
    xml2Json: 'Check the text of the response instead.',
  };
  for (const [name, why] of Object.entries(calls)) {
    define(name, () => {
      throw new Error(`${name} is not supported. ${why}`);
    });
  }
  const older = {
    postman: 'pm',
    tests: 'pm.test',
    responseBody: 'pm.response.text()',
    responseCode: 'pm.response.code',
    responseTime: 'pm.response.responseTime',
    responseHeaders: 'pm.response.headers',
    CryptoJS: null,
    cheerio: null,
    tv4: null,
    moment: null,
    _: null,
  };
  for (const [name, now] of Object.entries(older)) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        throw new Error(
          `${name} is not supported. ${now ? `Use ${now} instead.` : 'Scripts have no packages.'}`,
        );
      },
      set(value) {
        define(name, value);
      },
    });
  }

  const stop = (cause) => (error = { message: messageOf(cause), line: lineOf(cause) });
  return {
    /** Starts the script. Its promises are settled by the host afterwards. */
    run: (script) => void script().then(undefined, stop),
    finish: () =>
      stringify({
        ...{ changes, tests, logs, error },
        request: isChanged
          ? { method: sent.method, url: sent.url, headers: sent.headers, body: newBody }
          : null,
      }),
  };
});
