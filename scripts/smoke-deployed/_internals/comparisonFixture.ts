/** The fixed package comparison exercised by deployed browser verification. */
export const DEPLOYED_COMPARISON = {
  packageName: 'is-number',
  from: '6.0.0',
  to: '7.0.0',
  heading: 'is-number 6 vs 7: What changed from 6.0.0 to 7.0.0?',
  overviewHeading: 'Before upgrading to is-number 7',
  searchOptionName: /^is-number\b/,
  description:
    'Compare is-number 6.0.0 and 7.0.0: check Node.js requirements, dependencies, bundle size, and security advisories.',
} as const;
