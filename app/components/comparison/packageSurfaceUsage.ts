import { Array as Arr, Boolean as Bool, Number as Num, Predicate, Schema, String as Str } from 'effect';

import type { SurfaceBranch, SurfaceUsage } from './packageSurface.defs';
import type { ModuleFormat } from './packageSurfaceMetadata';

type LoadingMode = 'import' | 'require';

type UsageState =
  | 'No route declared'
  | 'Blocked'
  | 'Pattern'
  | 'File-specific'
  | 'Runtime-dependent'
  | 'Conditional'
  | 'Route declared';

const DETAILS: Record<UsageState, string> = {
  'No route declared': 'No matching loading route is declared. This is not a runtime compatibility test.',
  Blocked: 'These matching declarations explicitly block this path. Other conditions may differ.',
  Pattern: 'Replace * with a matching path. Published files have not been checked.',
  'File-specific': 'This target needs file-specific loading rules. No generic JavaScript example is shown.',
  'Runtime-dependent':
    'This route points to an ES module. require() depends on your Node version and the module; support is not established here.',
  Conditional:
    'The target depends on conditions and fallback order. The example shows syntax, not verified runtime support.',
  'Route declared':
    'The package declares a route for this syntax. Runtime support and exported values have not been checked.',
};

const isTypesVersion = Str.startsWith('types@');

const isImport = Schema.is(Schema.Literal('import'));

const isRequire = Schema.is(Schema.Literal('require'));

const isModule = Schema.is(Schema.Literal('module'));

const isPattern = Str.includes('*');

const isMjs = Str.endsWith('.mjs');

const isJs = Str.endsWith('.js');

const isJavaScript = Schema.is(Schema.String.check(Schema.isPattern(/\.(?:[cm]?js)$/)));

const hasTarget = (branch: SurfaceBranch) => Predicate.isNotNull(branch.target);

const isJavaScriptTarget = Predicate.and(Predicate.isNotNull, isJavaScript);

const hasJavaScriptTarget = ({ target }: SurfaceBranch) => isJavaScriptTarget(target);

const hasExtraCondition = ({ conditions }: SurfaceBranch) => Arr.some(conditions, isExtraCondition);

const ordinaryConditions = ['import', 'require', 'default', 'main'];

const isExtraCondition = Predicate.not((condition: string) => Arr.contains(ordinaryConditions, condition));

const exampleStates: readonly UsageState[] = ['Runtime-dependent', 'Conditional', 'Route declared'];

const excludesImport = Predicate.or(Schema.is(Schema.Literals(['require', 'types'])), isTypesVersion);

const excludesRequire = Predicate.or(Schema.is(Schema.Literals(['import', 'types'])), isTypesVersion);

const importBranches = Arr.filter<SurfaceBranch>(({ conditions }) => Bool.not(Arr.some(conditions, excludesImport)));

const requireBranches = Arr.filter<SurfaceBranch>(({ conditions }) => Bool.not(Arr.some(conditions, excludesRequire)));

function usageState(
  path: string,
  mode: LoadingMode,
  matching: readonly SurfaceBranch[],
  format: ModuleFormat,
): UsageState {
  if (!Arr.isReadonlyArrayNonEmpty(matching)) return 'No route declared';

  const targets = Arr.filter(matching, hasTarget);

  if (Bool.not(Arr.isReadonlyArrayNonEmpty(targets))) return 'Blocked';

  if (isPattern(path)) return 'Pattern';

  if (Bool.not(Arr.every(targets, hasJavaScriptTarget))) return 'File-specific';

  if (
    Arr.some(
      targets,
      ({ target }) => Predicate.isNotNull(target) && (isMjs(target) || (isJs(target) && isModule(format.type))),
    ) &&
    isRequire(mode)
  )
    return 'Runtime-dependent';

  if (Num.isGreaterThan(Arr.length(matching), 1) || Arr.some(matching, hasExtraCondition)) return 'Conditional';

  return 'Route declared';
}

export function loadingUsage(
  path: string,
  mode: LoadingMode,
  entries: readonly SurfaceBranch[],
  format: ModuleFormat,
): SurfaceUsage {
  const matching = isImport(mode) ? importBranches(entries) : requireBranches(entries);

  const label = usageState(path, mode, matching, format);
  const hasExample = Arr.contains(exampleStates, label);

  // JSON string escaping produces the package path's JavaScript string literal.
  const example = isImport(mode)
    ? `import * as pkg from ${JSON.stringify(path)};`
    : `const pkg = require(${JSON.stringify(path)});`;

  return { label, example: hasExample ? example : null, detail: DETAILS[label], branches: matching };
}
