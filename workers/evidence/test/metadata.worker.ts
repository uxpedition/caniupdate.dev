import { Predicate } from 'effect';

import { SqlEvidenceCache } from '../store';

export { default, PackageEvidence } from '../index';

// Observe entry after the real loader has synchronously checked its in-flight map.
// Wrap the method descriptor without binding it; Proxy.apply preserves each real cache instance as its receiver.
const load: unknown = Object.getOwnPropertyDescriptor(SqlEvidenceCache.prototype, 'load')?.value;

if (!Predicate.isFunction(load)) throw new Error('Evidence cache loader is missing');

Reflect.set(
  SqlEvidenceCache.prototype,
  'load',
  new Proxy(load, {
    apply(target, cache, args) {
      const pending: unknown = Reflect.apply(target, cache, args);
      void fetch('https://metadata-fixture.invalid/cache-entered');

      return pending;
    },
  }),
);
