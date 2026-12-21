/**
 * Temporary probe for .github/workflows/changed-files-typecheck.yml.
 *
 * It carries one deliberate type error so the job can be seen failing on a new error in a new
 * file, then passing once the error is fixed, then skipping once the probe is removed. It is
 * deleted before this branch merges.
 */
export const probe: number = 'deliberately not a number';
