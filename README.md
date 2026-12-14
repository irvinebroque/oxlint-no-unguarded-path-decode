# oxlint-no-unguarded-path-decode

An Oxlint plugin that requires `try`/`catch` around `decodeURI` and `decodeURIComponent` calls on values derived from `URL.pathname`.

## The Problem

`new URL(request.url)` succeeds on URLs whose path contains malformed percent-escapes (such as `/%E0%A4%A` or `/%ZZ`) and invalid UTF-8 byte sequences—`URL.pathname` preserves them verbatim. Calling `decodeURI()` or `decodeURIComponent()` on that path or any substring captured from it throws a `URIError`.

In production, an unguarded decode on request routing or parameter extraction causes:

- **HTTP 500 crashes from trivial client probes**: Scanners, bots, and broken link crawlers routinely send malformed `%` sequences in paths. Without a `try`/`catch` that turns `URIError` into a `400 Bad Request` (or `404`), every probe triggers an uncaught exception, noisy error alerts, and `500` responses.
- **Hidden failures across helper boundaries**: Passing `url.pathname` into a local router helper or unwrapping a regex capture with a non-null assertion hides the fact that the string still holds raw, unvalidated percent-escapes.

## Problematic Code

### Direct and aliased `URL.pathname` decoding

```ts
const raw = new URL(request.url).pathname;
const read = decodeURI;
read(raw);

globalThis.decodeURIComponent(url.pathname);
```

### Substring, split, and slice derivations

```ts
const slug = decodeURIComponent(url.pathname.slice(1));
const segment = decodeURIComponent(url.pathname.substring(1));
const last = decodeURIComponent(url.pathname.split('/').at(-1)!);
```

### Open regex captures (`[^/]+`, `.+`, `.*`)

```ts
const parts = url.pathname.match(/^\/topic\/([^/]+)$/);
if (parts) {
  const topic = decodeURIComponent(parts[1]!);
}

const match = /^\/(.+)$/.exec(url.pathname);
if (match) {
  const path = globalThis.decodeURIComponent(match[1]);
}
```

### Local helper functions called without a `try`/`catch`

```ts
function parseTopic(value: string) {
  return decodeURIComponent(value.split('/')[1]);
}

// The call site does not catch URIError
const topic = parseTopic(url.pathname);
```

### Values passed through configured `passthroughHelpers`

When an assertion helper (such as `requirePresent`) checks for `undefined`/`null` without validating percent-escapes, configuring it in `passthroughHelpers` lets the rule trace through it:

```ts
import { requirePresent as need } from '@acme/invariants';

const parts = url.pathname.match(/^\/topic\/([^/]+)$/);
const topic = decodeURIComponent(need(parts?.[1]));
```

## Safe Alternatives

### Catch `URIError` at the decode site or request boundary

```ts
let slug: string;
try {
  slug = decodeURIComponent(url.pathname.slice(1));
} catch {
  return new Response('Malformed path encoding', { status: 400 });
}
```

### Guard calls to decoding helpers inside `try`/`catch`

```ts
function parseTopic(value: string) {
  return decodeURIComponent(value.split('/')[1]);
}

try {
  const topic = parseTopic(url.pathname);
  return handleTopic(topic);
} catch {
  return new Response('Malformed path encoding', { status: 400 });
}
```

### Restrict captures to characters that cannot contain `%` escapes

```ts
const match = url.pathname.match(/^\/topic\/([a-z0-9-]+)$/);
if (match) {
  // Narrow character classes cannot match arbitrary percent-escapes
  const topic = decodeURIComponent(match[1]);
}
```

## Usage

Install the plugin alongside `oxlint`:

```sh
npm install -D oxlint oxlint-no-unguarded-path-decode
```

Add it to your `.oxlintrc.json`:

```json
{
  "jsPlugins": ["oxlint-no-unguarded-path-decode"],
  "rules": {
    "oxlint-no-unguarded-path-decode/no-unguarded-path-decode": "error"
  }
}
```

### Options

- `passthroughHelpers` (`Array<{ module: string, name: string }>`, default: `[]`): Imported helper functions whose first argument is returned without validating or encoding percent-escapes (for example, non-null assertion utilities). Use `"name": "default"` to match a module's default export.

```json
{
  "jsPlugins": ["oxlint-no-unguarded-path-decode"],
  "rules": {
    "oxlint-no-unguarded-path-decode/no-unguarded-path-decode": [
      "error",
      {
        "passthroughHelpers": [
          { "module": "@acme/invariants", "name": "requirePresent" }
        ]
      }
    ]
  }
}
```

You can also import the rule definition directly to compose it into a custom plugin:

```js
import { rule } from 'oxlint-no-unguarded-path-decode';

export default {
  meta: { name: 'my-plugin' },
  rules: {
    'no-unguarded-path-decode': rule,
  },
};
```

## Development

```sh
npm install
npm test
```

## License

MIT © Brendan Irvine-Broque — see [LICENSE](LICENSE).
