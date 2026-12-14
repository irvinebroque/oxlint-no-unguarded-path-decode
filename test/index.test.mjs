import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import plugin, { rule } from '../src/index.mjs';

const root = resolve(import.meta.dirname, '..');
const pluginPath = join(root, 'src/index.mjs');
const oxlintBin =
  process.env.OXLINT_BIN ??
  (existsSync(join(root, 'node_modules/.bin/oxlint'))
    ? join(root, 'node_modules/.bin/oxlint')
    : 'oxlint');

function lint(t, code, options, filename = 'fixture.ts') {
  const dir = mkdtempSync(join(tmpdir(), 'oxlint-no-unguarded-path-decode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, '.oxlintrc.json');
  const filePath = join(dir, filename);
  writeFileSync(
    configPath,
    JSON.stringify({
      categories: { correctness: 'off' },
      jsPlugins: [pluginPath],
      rules: {
        'oxlint-no-unguarded-path-decode/no-unguarded-path-decode': options
          ? ['error', options]
          : 'error',
      },
    }),
  );
  writeFileSync(filePath, code);
  const result = spawnSync(oxlintBin, ['-c', configPath, '-f', 'json', filePath], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stderr || result.stdout);
  return JSON.parse(result.stdout).diagnostics;
}

test('flags unguarded decodeURI/decodeURIComponent on pathname, substrings, regex captures, and function params', (t) => {
  const cases = [
    'const raw = new URL(req.url).pathname; const read = decodeURI; read(raw);',
    String.raw`const parts = u.pathname.match(/^\/topic\/([^/]+)$/); if (parts) decodeURIComponent(parts[1]!);`,
    String.raw`const m = /^\/(.+)$/.exec(u.pathname); if (m) globalThis.decodeURIComponent(m[1]);`,
    String.raw`const m = u.pathname.match(/^\/(?<slug>[^/]+)$/); if (m) decodeURIComponent(m[1]);`,
    "function parse(value: string) { return decodeURIComponent(value.split('/')[1]); } parse(url.pathname);",
    'decodeURIComponent(url.pathname.slice(1));',
    'decodeURIComponent(url.pathname.substring(1));',
    "decodeURIComponent(url.pathname.split('/').at(-1)!);",
    String.raw`\u0064ecodeURIComponent(url.p\u0061thname);`,
  ];
  for (const code of cases) {
    const diagnostics = lint(t, code);
    assert.equal(diagnostics.length, 1, code);
    assert.equal(diagnostics[0].code, 'oxlint-no-unguarded-path-decode(no-unguarded-path-decode)');
  }
});

test('allows guarded decodes, narrow captures, shadowed functions, and non-pathname inputs', (t) => {
  const cases = [
    'try { decodeURIComponent(u.pathname.slice(3)); } catch { returnError(); }',
    'function parse(value: string) { return decodeURIComponent(value); } try { parse(url.pathname); } catch {}',
    'const m = u.pathname.match(/([a-z]+)/); if (m) decodeURIComponent(m[1]);',
    'function f(decodeURIComponent: (s: string) => string) { decodeURIComponent(url.pathname); }',
    'decodeURIComponent(encodeURIComponent(u.pathname)); decodeURIComponent(validated);',
    "import { requirePresent as need } from '@acme/invariants'; function parse(v: string) { const m = v.match(/([^/]+)/); return decodeURIComponent(need(m![1])); } parse(url.pathname);",
  ];
  for (const code of cases) {
    const diagnostics = lint(t, code);
    assert.deepEqual(diagnostics, [], code);
  }
});

test('follows configured passthroughHelpers for named, aliased, default, and namespace imports', (t) => {
  const options = {
    passthroughHelpers: [
      { module: '@acme/invariants', name: 'requirePresent' },
      { module: '@acme/assert', name: 'default' },
    ],
  };

  const flagged = [
    "import { requirePresent as need } from '@acme/invariants'; function parse(v: string) { const m = v.match(/([^/]+)/); return decodeURIComponent(need(m![1])); } parse(url.pathname);",
    "import * as inv from '@acme/invariants'; decodeURIComponent(inv.requirePresent(url.pathname.slice(1)));",
    "import assertPresent from '@acme/assert'; decodeURIComponent(assertPresent(url.pathname));",
  ];
  for (const code of flagged) {
    const diagnostics = lint(t, code, options);
    assert.equal(diagnostics.length, 1, code);
  }

  const allowed = [
    "import { otherHelper } from '@acme/invariants'; decodeURIComponent(otherHelper(url.pathname));",
    "import { requirePresent } from '@other/pkg'; decodeURIComponent(requirePresent(url.pathname));",
    "import { requirePresent } from '@acme/invariants'; try { decodeURIComponent(requirePresent(url.pathname)); } catch {}",
  ];
  for (const code of allowed) {
    const diagnostics = lint(t, code, options);
    assert.deepEqual(diagnostics, [], code);
  }
});

test('exports the rule and default Oxlint plugin metadata', () => {
  assert.equal(plugin.meta.name, 'oxlint-no-unguarded-path-decode');
  assert.equal(plugin.rules['no-unguarded-path-decode'], rule);
  assert.equal(typeof rule.create, 'function');
});
