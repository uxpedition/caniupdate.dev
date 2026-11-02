import { parse, type AnyNode } from 'acorn';
import { Array, Effect, Match, Number as Num, Option, type Predicate, Schema, String } from 'effect';

import type { InstallFinding } from '../../../shared/comparison/evidence/installScripts.defs';
import {
  buildBindings,
  literal,
  property,
  reference,
  walkSyntax,
  SyntaxInspectionError,
  type Bindings,
  type Scope,
} from './bindings';

type Kind = InstallFinding['kind'];

export type ScriptSyntax = {
  findings: Omit<InstallFinding, 'script' | 'path'>[];
  imports: { specifier: string; mode: 'import' | 'require' }[];
  reasons: string[];
};

const isProcessCall = Schema.is(
  Schema.Literals(['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']),
);

const isNetworkCall = Schema.is(
  Schema.Literals(['get', 'request', 'connect', 'createConnection', 'Socket', 'WebSocket']),
);

const isReadCall = Schema.is(
  Schema.Literals(['readFile', 'readFileSync', 'readdir', 'readdirSync', 'createReadStream']),
);

const isWriteCall = Schema.is(
  Schema.Literals([
    'writeFile',
    'writeFileSync',
    'appendFile',
    'appendFileSync',
    'createWriteStream',
    'mkdir',
    'mkdirSync',
    'chmod',
    'chmodSync',
    'chown',
    'chownSync',
    'copyFile',
    'copyFileSync',
    'rename',
    'renameSync',
    'symlink',
    'symlinkSync',
  ]),
);

const isDeleteCall = Schema.is(Schema.Literals(['rm', 'rmSync', 'unlink', 'unlinkSync', 'rmdir', 'rmdirSync']));

const isNetworkModule: Predicate.Predicate<string> = Schema.is(
  Schema.String.check(Schema.isPattern(/^(https?|http2|net|tls|dns|dgram)$/)),
);

const isFileModule: Predicate.Predicate<string> = Schema.is(
  Schema.String.check(Schema.isPattern(/^fs(?:[/.]promises)?$/)),
);

const isVmCall: Predicate.Predicate<string> = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^(Script|SourceTextModule|compileFunction|runInThisContext|runInNewContext|runInContext)$/),
  ),
);

const isComputedTarget = Schema.is(
  Schema.String.check(Schema.isPattern(/^(?:module:[^.]+(?:[.]promises)?|global:(?:process|globalThis))$/)),
);

const matchModule = String.match(/^module:(.+)[.]([^.]+)$/);

const detailExcerpt = String.slice(0, 200);

const fileOperation = Match.type<string>().pipe(
  Match.whenOr('open', 'openSync', (): Kind => 'file-open'),
  Match.when(isReadCall, (): Kind => 'file-read'),
  Match.when(isWriteCall, (): Kind => 'file-write'),
  Match.when(isDeleteCall, (): Kind => 'file-delete'),
  Match.orElse(() => undefined),
);

const moduleOperation = Match.fn((module: string, _method: string) => module).pipe(
  Match.when('child_process', (_value, _module, method): Kind | undefined =>
    isProcessCall(method) ? 'process' : undefined,
  ),
  Match.when(isNetworkModule, (_value, _module, method): Kind | undefined =>
    isNetworkCall(method) ? 'network' : undefined,
  ),
  Match.when(isFileModule, (_value, _module, method) => fileOperation(method)),
  Match.when('vm', (_value, _module, method): Kind | undefined => (isVmCall(method) ? 'dynamic-code' : undefined)),
  Match.when('worker_threads', (_value, _module, method): Kind | undefined =>
    method === 'Worker' ? 'process' : undefined,
  ),
  Match.when('process', (_value, _module, method): Kind | undefined => (method === 'dlopen' ? 'process' : undefined)),
  Match.orElse(() => undefined),
);

const operation = Match.type<string | undefined>().pipe(
  Match.whenOr('global:fetch', 'global:globalThis.fetch', (): Kind => 'network'),
  Match.whenOr('global:eval', 'global:Function', (): Kind => 'dynamic-code'),
  Match.orElse((name) => {
    const match = name ? Option.getOrUndefined(matchModule(name)) : undefined;

    return match ? moduleOperation(match[1] ?? '', match[2] ?? '') : undefined;
  }),
);

const sourceExcerpt = (node: AnyNode, source: string): Pick<InstallFinding, 'line' | 'endLine' | 'excerpt'> => {
  const line = node.loc?.start.line ?? 1;
  const excerpt = String.slice(node.start, Num.min(node.end, Num.sum(node.start, 600)))(source);

  return { line, endLine: Num.subtract(Num.sum(line, Array.length(String.split(excerpt, '\n'))), 1), excerpt };
};

const addImport = (
  node: AnyNode | undefined | null,
  result: ScriptSyntax,
  mode: 'import' | 'require' = 'import',
): Effect.Effect<void> =>
  Effect.sync(() => {
    const specifier = literal(node);

    if (specifier === undefined) result.reasons.push('Import path only known when the script runs');
    else result.imports.push({ specifier, mode });
  });

const detectImport = Effect.fnUntraced(function* (
  node: AnyNode,
  state: Bindings,
  result: ScriptSyntax,
): Effect.fn.Return<void> {
  if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') yield* addImport(node.source, result);
  else if (node.type === 'ExportNamedDeclaration' && node.source) yield* addImport(node.source, result);
  else if (node.type === 'ImportExpression') yield* addImport(node.source, result);
  else if (node.type === 'CallExpression') {
    const scope = state.scopes.get(node);

    if (scope && (yield* reference(node.callee, scope, state)) === 'global:require')
      yield* addImport(node.arguments[0], result, 'require');
  }
});

const isWriteTarget = Match.fn((node: AnyNode, parent: AnyNode | undefined) => parent).pipe(
  Match.when({ type: 'AssignmentExpression' }, (value, node) => value.left === node),
  Match.when({ type: 'UpdateExpression' }, (value, node) => value.argument === node),
  Match.orElse(() => false),
);

const environmentRead = Effect.fnUntraced(function* (
  node: AnyNode,
  parent: AnyNode | undefined,
  scope: Scope,
  state: Bindings,
): Effect.fn.Return<boolean> {
  let target: string | undefined;

  if (node.type === 'MemberExpression' && !isWriteTarget(node, parent))
    target = yield* reference(node.object, scope, state);
  else if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern')
    target = yield* reference(node.init, scope, state);

  return target === 'global:process.env' || target === 'module:process.env';
});

const detectOperation = Effect.fnUntraced(function* (
  node: AnyNode,
  ancestors: AnyNode[],
  state: Bindings,
  source: string,
  result: ScriptSyntax,
): Effect.fn.Return<void> {
  const scope = state.scopes.get(node);

  if (!scope || result.findings.length >= 64) return;
  let kind: Kind | undefined;
  let detail = '';

  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    kind = operation(yield* reference(node.callee, scope, state));
    const argument = literal(node.arguments[0]);
    detail = argument === undefined ? '' : detailExcerpt(argument);
  } else if (yield* environmentRead(node, ancestors.at(-2), scope, state)) kind = 'environment';

  if (!kind) return;
  result.findings.push({ kind, ...sourceExcerpt(node, source), detail });

  if (kind === 'dynamic-code') result.reasons.push('Code created while the script runs was not inspected');
});

const detectComputedMethod = Effect.fnUntraced(function* (
  node: AnyNode,
  state: Bindings,
  result: ScriptSyntax,
): Effect.fn.Return<void> {
  if (node.type !== 'MemberExpression' || !node.computed || property(node) !== undefined) return;
  const scope = state.scopes.get(node);
  const name = scope ? yield* reference(node.object, scope, state) : undefined;

  if (name !== undefined && isComputedTarget(name))
    result.reasons.push('Function name only known when the script runs');
});

const parseProgram = (source: string, sourceType: 'module' | 'commonjs') =>
  Effect.try({
    try: () => parse(source, { ecmaVersion: 'latest', sourceType, locations: true, allowHashBang: true }),
    catch: () => new SyntaxInspectionError(),
  });

export const inspectJavaScript = Effect.fnUntraced(function* (source: string): Effect.fn.Return<ScriptSyntax> {
  const result: ScriptSyntax = { findings: [], imports: [], reasons: [] };
  yield* Effect.gen(function* () {
    const program = yield* parseProgram(source, 'module').pipe(Effect.catch(() => parseProgram(source, 'commonjs')));
    const state = yield* buildBindings(program);

    if (state.reassigned) result.reasons.push('Calls to replaced functions not followed');
    let count = 0;
    yield* walkSyntax(
      program,
      Effect.fnUntraced(function* (node, ancestors) {
        count = Num.increment(count);

        if (count > 50_000) return yield* new SyntaxInspectionError();
        yield* detectImport(node, state, result);
        yield* detectComputedMethod(node, state, result);
        yield* detectOperation(node, ancestors, state, source, result);
      }),
    );

    if (result.findings.length >= 64) result.reasons.push('The operation display limit was reached');
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        result.reasons.push('This file could not be fully parsed within inspection limits');
      }),
    ),
  );

  return result;
});
