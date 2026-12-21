# Contributing to Terrae

Install Node 24 and run `npm ci`. Use `npm run check` for type checking, the engine boundary check and tests. On smaller machines run `npm run typecheck`, `npm run boundary` and `npm test -- --maxWorkers=2` separately.

- Keep host-specific controls, account state, URLs and storage in the consuming application.
- Add a deterministic test using synthetic inputs. Avoid personal tracks and provider downloads.
- For rendering changes run `npm run showcase` and `npm run build:showcase`. Compare both cameras at the same distance. For changes to streaming, test in a host with compatible data as well.
- Document changes to public exports and record the origin and license of contributed assets. Run `node tools/notices.mjs` after changing dependencies.
- Run `npm pack --dry-run` to inspect the package. Check that fixtures and the showcase stay out of it.

In a pull request describe the behaviour, tests and compatibility impact. Include screenshots for visual changes. Submit only material you have the right to contribute under AGPL-3.0-only.
