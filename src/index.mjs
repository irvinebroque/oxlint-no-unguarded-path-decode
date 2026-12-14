import { propertyName } from './ast.mjs';
import { binding, globalName, mayEscapeLetter, origin } from './value-origin.mjs';

function guarded(node) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (parent.type === 'TryStatement' && parent.block === child && parent.handler) {
      return true;
    }
    if (parent.type.endsWith('FunctionExpression') || parent.type === 'FunctionDeclaration') {
      break;
    }
  }
  return false;
}

function matchesPassthroughHelper(source, callee, passthroughHelpers) {
  if (!passthroughHelpers.length) {
    return false;
  }
  let importedName;
  let moduleName;
  if (callee.type === 'MemberExpression') {
    const ns = binding(source, origin(source, callee.object))?.defs[0];
    if (ns?.node.type === 'ImportNamespaceSpecifier') {
      importedName = propertyName(callee);
      moduleName = ns.parent.source.value;
    }
  } else {
    const spec = binding(source, callee)?.defs[0];
    if (spec?.node.type === 'ImportSpecifier') {
      importedName = spec.node.imported.name ?? spec.node.imported.value;
      moduleName = spec.parent.source.value;
    } else if (spec?.node.type === 'ImportDefaultSpecifier') {
      importedName = 'default';
      moduleName = spec.parent.source.value;
    }
  }
  return (
    importedName !== undefined &&
    passthroughHelpers.some(
      (helper) => helper.name === importedName && helper.module === moduleName,
    )
  );
}

// A URL preserves both malformed escapes and invalid UTF-8. Follow substrings
// and captures, but stop at transformations that might validate or encode them.
function pathInput(source, value, passthroughHelpers, seen = new Set()) {
  const node = origin(source, value);
  if (!node || seen.has(node)) {
    return false;
  }
  seen.add(node);
  const from = (expression) => pathInput(source, expression, passthroughHelpers, seen);
  if (node.type === 'MemberExpression') {
    return (
      propertyName(node) === 'pathname' ||
      (typeof propertyName(node) === 'number' && from(node.object))
    );
  }
  if (node.type === 'CallExpression') {
    const callee = origin(source, node.callee);
    const method = propertyName(callee);
    if (['slice', 'substring', 'split', 'at'].includes(method)) {
      return from(callee.object);
    }
    if (method === 'match' || method === 'exec') {
      const match = method === 'match';
      const pattern = origin(source, match ? node.arguments[0] : callee.object)?.regex?.pattern;
      // Only open captures can pass an arbitrary escape sequence through.
      return Boolean(
        pattern &&
          /\(\??(?:<\w+>)?(?:\[\^\/\]|\.)(?:\+|\*)/u.test(pattern) &&
          from(match ? callee.object : node.arguments[0]),
      );
    }
    return matchesPassthroughHelper(source, callee, passthroughHelpers) && from(node.arguments[0]);
  }
  if (node.type !== 'Identifier') {
    return false;
  }
  const def = binding(source, node)?.defs[0];
  if (def?.type !== 'Parameter' || def.node.type !== 'FunctionDeclaration') {
    return false;
  }
  const index = def.node.params.indexOf(def.name);
  const callers = binding(source, def.node.id)?.references;
  return Boolean(
    index >= 0 &&
      callers?.some(({ identifier }) => {
        const call = identifier.parent;
        return (
          call.type === 'CallExpression' &&
          call.callee === identifier &&
          !guarded(call) &&
          from(call.arguments[index])
        );
      }),
  );
}

export const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require try/catch around decodeURI and decodeURIComponent calls on values derived from URL.pathname.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          passthroughHelpers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                module: { type: 'string' },
                name: { type: 'string' },
              },
              required: ['module', 'name'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { sourceCode, report } = context;
    const passthroughHelpers = context.options?.[0]?.passthroughHelpers ?? [];
    const { text } = sourceCode;
    if (!(text.includes('decodeURI') && text.includes('pathname')) && !mayEscapeLetter(text)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' && node.callee.type !== 'MemberExpression') {
          return;
        }
        const callee = origin(sourceCode, node.callee);
        const name =
          globalName(sourceCode, callee) ??
          (globalName(sourceCode, callee.object) === 'globalThis' && propertyName(callee));
        if (
          ['decodeURIComponent', 'decodeURI'].includes(name) &&
          !guarded(node) &&
          pathInput(sourceCode, node.arguments[0], passthroughHelpers)
        ) {
          report({
            node,
            message:
              'URL paths can contain invalid escapes or UTF-8. Catch decoding failures and reject the malformed path at the request boundary.',
          });
        }
      },
    };
  },
};

export default {
  meta: { name: 'oxlint-no-unguarded-path-decode' },
  rules: { 'no-unguarded-path-decode': rule },
};
