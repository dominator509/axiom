# Cold retrieval buffer observation — 2026-12-08

This is a failed synthetic fixture observation, not an acceptance pass or a root-cause finding.

- Source: `6d4317ce0c9033b2b66cbe8ea5db69476b7d13e7` (PR #261). The production-retrieval and eviction code in this run was not changed by that PR.
- Evidence: [hosted test job](https://github.com/dominator509/axiom/actions/runs/48000672583/job/147254730285), `AXIOM_RETRIEVAL_COLD_EVICTION_DIAGNOSTIC`.
- At 20 models, before sample 11, 20 cache-buster attempts left 9 application buffers. The diagnostic mapped 7 main-fork pages in `pg_toast_19124`, 1 visibility-map page in the same TOAST relation, and 1 main-fork page in `pg_toast_19124_index` to `public.viral_exemplar`. All reported zero pins; the visibility-map page was dirty. The job failed before completing the 20-model samples.
- Earlier completed 50-sample scales in the same job had p95 19.69 ms at one model, 18.96 ms at five and 18.21 ms at ten. These do not establish a passing 20-model result. The job reported removal of its one owned container and network.
- The earlier PR #254 failure reported 34 pages for a relation with the same displayed OID-derived name in a different disposable database, without a parent mapping. This new observation does not prove that earlier relation's owner; OIDs are database-local.
- The fixture makes at most two passes through its cache-buster windows and requires zero application pages before timing. The observed remaining pages do not establish why PostgreSQL retained or reloaded them. Do not weaken the zero-residency check or the strict p95 target based on this receipt.

Next: reproduce or inspect the buffer behavior with a bounded, isolated PostgreSQL experiment that preserves fork, pin, dirty and usage information; distinguish insufficient eviction from concurrent reloading before considering a fixture change. No provider, production or shared database access is needed. Do not infer release readiness from this observation.
