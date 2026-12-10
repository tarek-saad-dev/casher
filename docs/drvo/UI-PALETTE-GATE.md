# DRVO palette regression gate

Source of truth: `src/lib/theme.ts` and semantic classes mapped by `src/app/globals.css`.

- Use card/background/surface-muted and their foregrounds for surfaces, primary for actions, brand for brand context, success/warning/destructive/info for states. Pair solid action backgrounds with their foreground tokens. Do not use fixed Tailwind hues or literal RGB/hex values in application UI.
- CI scans tracked TSX/JSX under src/app and src/components, excludes tests, compares occurrence counts per changed file against the checked-out merge base, and fails when new detected occurrences appear. A rename is treated as delete + add. Existing occurrences are inventory debt, not an approval to introduce more. CSS is report-only. Theme definitions are outside the gate by design.
- Explicit artwork/brand exemptions are documented in the script. Print variants and translucent black scrims are permitted. Do not expand exceptions to bypass the gate; review and document a genuine branding/artwork requirement. This is a lightweight lexical check, not a TypeScript/CSS parser: dynamic strings, external styles, named colors, indirect style maps, and actual rendered contrast are not fully covered.

## Local commands

```sh
node scripts/ci/palette-guard.mjs --report
CI_BASE_SHA=$(git merge-base HEAD origin/main) node scripts/ci/palette-guard.mjs
node --test scripts/ci/palette-guard.test.mjs
```

Inventory reads tracked working-tree UI; blocking comparison reads committed HEAD and base. No database access, runtime service, new dependency or deployment operation. CI inventory prints totals and highest-count files, not source content. Browser QA in light/dark, mobile and independent review remain mandatory. Existing UI PRs #397, #401, #403, #405, #409, #411, #414, #419, #426, #454 were independently scoped and must not be mistaken for a combined visual verification.
