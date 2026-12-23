# Scripting

Scripts are JavaScript. A **pre-request script** runs before a request is sent and can change it. A **test script** runs after the response has arrived and can check it. Projects, folders and requests can each have both.

**Order:** project, then folders from the outside in, then the request. This holds for both kinds.

- If a pre-request script fails, nothing is sent.
- If a test script fails, the other test scripts still run.
- Test scripts only run if there is a response.

The names follow Postman's `pm` object, but only what is listed here works. Anything else stops the script with an error that says so.

## Variables

| Name                     | Reads                            | `set` writes to                              |
| ------------------------ | -------------------------------- | -------------------------------------------- |
| `pm.variables`           | Every scope, by priority         | Script variables, until the send or run ends |
| `pm.environment`         | The chosen environment           | That environment                             |
| `pm.collectionVariables` | The project                      | The project                                  |
| `pm.globals`             | Global variables                 | Global variables                             |
| `pm.iterationData`       | The current row of the data file | Read-only: `get`, `has`, `toObject`          |

Priority, highest first: script, data file, environment, project, global.

Each has `get(name)`, `set(name, value)`, `has(name)`, `unset(name)`, `clear()`, `toObject()` and `replaceIn('{{name}}')`. `pm.environment.name` is the name of the environment. Values are kept as text; objects are turned into JSON.

**What a script saves stays on your computer.** In a shared project, nobody else gets it. If the variable exists, its value on this computer changes. If not, it is listed under "Set by scripts on this computer". A value that looks secret is encrypted.

```js
pm.environment.set('token', pm.response.json().token);
```

## The request

`pm.request` has `method`, `url`, `headers` and `body`. A pre-request script can change them. It sees the text as it was typed, with `{{variables}}` not filled in yet, and it does not see the headers that Auth adds. A test script sees what was really sent and cannot change it.

```js
pm.request.method = 'POST';
pm.request.url = 'http://localhost:3000/items';
pm.request.addQueryParams([{ key: 'page', value: '2' }]);
pm.request.headers.upsert({ key: 'X-Id', value: pm.variables.replaceIn('{{$guid}}') });
pm.request.body.raw = JSON.stringify({ name: 'Rex' });
```

- **Lists** (`headers`, `url.query`, `body.urlencoded`, `body.formdata`): `get`, `has`, `one`, `all`, `each`, `map`, `filter`, `find`, `count`, `toObject`, `add`, `upsert`, `remove`. Form data can only be read.
- **`url`**: `toString()`, `protocol`, `getHost()`, `getPath()`, `getQueryString()`, `getPathWithQuery()`, `query`, `addQueryParams()`, `removeQueryParams()`, `update()`.
- **`body`**: `mode`, `raw`, `urlencoded`, `formdata`, `graphql`, `update()`, `isEmpty()`, `toString()`. A script can replace the body with raw text only. File contents cannot be read.
- **Short forms**: `addHeader`, `upsertHeader`, `removeHeader`, `getHeaders`, `addQueryParams`, `removeQueryParams`.

## The response

Only in test scripts: `pm.response.code`, `status` (the text, such as `OK`), `responseTime` (ms), `responseSize`, `headers`, `text()`, `json()`, `reason()` and `size()`. The body cannot be read if the response is too large to be shown whole.

## Tests

```js
pm.test('Status is 200', () => {
  pm.response.to.have.status(200);
});
pm.test('Has a name', () => {
  pm.expect(pm.response.json().name).to.be.a('string');
});
```

`pm.expect` is Chai's [`expect`](https://www.chaijs.com/api/bdd/). A test function may return a promise or take a `done` callback. `pm.test.skip(name)` leaves a test out.

For `pm.response.to` there are also:

- `have.status(200)` or `have.status('OK')`, `have.header(name, value)`, `have.body(text)`, `have.jsonBody(path, value)`, `have.responseTime.below(500)`
- `be.ok`, `be.json`, `be.info`, `be.success`, `be.redirection`, `be.clientError`, `be.serverError`, `be.error`, `be.accepted`, `be.badRequest`, `be.unauthorized`, `be.forbidden`, `be.notFound`, `be.rateLimited`

## Also available

- `console.log`, `info`, `warn`, `error` and `debug` write to the console (Cmd/Ctrl+J). Secret values are hidden there.
- `pm.info` has `eventName`, `requestName`, `requestId`, `iteration` (from 0) and `iterationCount`.
- `atob`, `btoa` and standard JavaScript, `await` included.

## Not supported

| Name                                                                 | Instead                                                   |
| -------------------------------------------------------------------- | --------------------------------------------------------- |
| `pm.sendRequest`, `fetch`                                            | Scripts have no network access                            |
| `pm.setNextRequest`, `pm.execution`                                  | The runner always goes in order                           |
| `pm.cookies`                                                         | Read the `Set-Cookie` header of the response              |
| `setTimeout`, `setInterval`                                          | Scripts cannot wait. The runner has a delay               |
| `require`, `pm.require`, `CryptoJS`, `moment`, `cheerio`, `tv4`, `_` | Scripts have no packages                                  |
| `postman`, `tests[…]`, `responseBody`, `responseCode`                | `pm`, `pm.test`, `pm.response.text()`, `pm.response.code` |
| `pm.visualizer`, `xml2Json`                                          | Nothing                                                   |

## Limits and safety

Each script runs in an engine of its own (QuickJS) without files, network or access to the app. It may take 5 seconds and 128 MB of memory.

Scripts can read your variables, secrets included, and can change where a request goes. So a script that came from another person or an imported file is shown to you before it first runs, and again after it changes. Approval is for the exact text.

## The runner

Right-click a project or folder and choose **Run…**. Requests run in the order of the sidebar.

- **Data file:** CSV with names in the first row, or a JSON list of objects. Each iteration uses one row. If there are more iterations than rows, the last row is used again.
- **A request fails** if there is no response, or if a script or test fails. A status such as 404 is not a failure by itself; test for it.
- **Results** can be saved as JSON or CSV. They are forgotten when the tab is closed, and closing the tab stops the run.
- One run can send up to 50,000 requests.
