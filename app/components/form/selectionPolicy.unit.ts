import { expect, it } from 'vitest';

import { indexOptions } from './selectionPolicy';

it('renders the last duplicate option even when its fields equal the earlier option', () => {
  const earlier = { value: 'version', label: 'Version' };
  const last = { value: 'version', label: 'Version' };

  const entries = Array.from(indexOptions([earlier, last]));

  expect(entries[0]?.[1]).toBe(last);
});

it('does not read display fields of an overwritten option while indexing', () => {
  const earlier = {
    value: 'version',
    get label(): string {
      throw new Error('An overwritten label must not be rendered');
    },
  };

  const last = { value: 'version', label: 'Visible version' };

  const entries = Array.from(indexOptions([earlier, last]));

  expect(entries[0]?.[1].label).toBe('Visible version');
});
