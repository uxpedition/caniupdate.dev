import { expect, it } from 'vitest';

import { relocationTransform } from './comparisonFormWorkflow';

it('preserves signed infinity and NaN when geometry changes after the area guard', () => {
  let widthReads = 0;
  let heightReads = 0;

  const destination: DOMRect = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 20,
    bottom: 10,
    get width() {
      widthReads += 1;

      return widthReads === 1 ? 20 : -0;
    },
    get height() {
      heightReads += 1;

      return heightReads === 1 ? 10 : 0;
    },
    toJSON: () => ({}),
  };

  const transform = relocationTransform(destination, { top: 0, left: 0, width: 40, height: 0 });
  const scale = transform?.match(/scale\(\s*([^,]+),\s*([^)]+)\)/);

  expect(scale?.slice(1).map(Number)).toEqual([-Infinity, NaN]);
  expect([widthReads, heightReads]).toEqual([2, 2]);
});
