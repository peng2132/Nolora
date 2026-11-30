import fc from 'fast-check';

export function check(property, options = {}) {
  const { FC_SEED, FC_RUNS, FC_PATH } = process.env;
  return fc.assert(property, {
    includeErrorInReport: true,
    ...options,
    ...(FC_SEED === undefined ? {} : { seed: Number(FC_SEED) }),
    ...(FC_RUNS === undefined ? {} : { numRuns: Number(FC_RUNS) }),
    ...(FC_PATH === undefined ? {} : { path: FC_PATH }),
  });
}
