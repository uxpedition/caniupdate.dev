import { describe, expect, it } from 'vitest';

import { nodeRequirementNotice } from './nodeRequirementNotice';

const change = (from: string | null, to: string | null) => ({
  changed: from !== to,
  from,
  to,
  fromDeclared: from !== null,
  toDeclared: to !== null,
});

describe('Node requirement notice', () => {
  it('leads with the target and describes each alternative in the previous release', () => {
    expect(
      nodeRequirementNotice('next', '15.5.28', '16.4.2', change('^18.18.0 || ^19.8.0 || >= 20.0.0', '>=20.9.0')),
    ).toEqual({
      heading: 'Next.js 16.4.2 requires Node.js 20.9.0 or later',
      detail: 'Next.js 15.5.28 declared support for Node.js 18 (from 18.18.0), 19 (from 19.8.0), or 20.0.0 or later.',
    });
  });

  it('keeps bounded majors and reverses the release roles on a reverse comparison', () => {
    expect(nodeRequirementNotice('@scope/tool', '2.0.0', '1.0.0', change('>=24', '^20.19 || ^22 || >=24.0'))).toEqual({
      heading: '@scope/tool 1.0.0 requires Node.js 20 (from 20.19), 22.x, or 24.0 or later',
      detail: '@scope/tool 2.0.0 declared support for Node.js 24 or later.',
    });
  });

  it.each(['', '>=18 <20', '>18', '^0.3.0', '>=18.0.0-rc.1', '>=18 || ~20.0.0', '>=18 ||', '>=9007199254740992'])(
    'does not infer a floor or report a missing declaration for %j',
    (range) => {
      expect(nodeRequirementNotice('example', '1.0.0', '2.0.0', change(null, range))).toEqual({
        heading: 'example 2.0.0 declares a Node.js requirement',
        detail: 'example 1.0.0 did not declare a Node.js requirement.',
      });
    },
  );

  it('does not imply unrestricted compatibility when the target removes its requirement', () => {
    expect(nodeRequirementNotice('typescript', '7.0.2', '8.0.0', change('>=16.20.0', null))).toEqual({
      heading: 'TypeScript 8.0.0 does not declare a Node.js requirement',
      detail: 'TypeScript 7.0.2 declared support for Node.js 16.20.0 or later.',
    });
  });

  it('does not show a notice when the declaration is unchanged', () => {
    expect(nodeRequirementNotice('example', '1.0.0', '2.0.0', change('>=18', '>=18'))).toBeUndefined();
  });
});
