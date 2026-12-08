# F-44 local REST revocation restart receipt

This is partial synthetic evidence, not release or deployed-TEST acceptance.

- Source commit: `8b5cfdc1100dc846754102b879e20e478bec113a`. A post-build Git archive comparison checked 1,582 tracked files with zero mismatches.
- Runtime: task-owned `Instinct-F89-Clean-20261113` WSL; Node 22.23.5; PostgreSQL 16.15; unshared network and mount namespaces; loopback only, no external routes or providers.
- A shut-down, previously migrated synthetic PostgreSQL cluster was copied to a new task directory. No migrations were run. Real Better Auth signup and session, API HTTP routes and database-backed credentials were exercised with newly generated synthetic users.
- Results: 15 passed, 0 failed, 0 skipped. Revoked bearer access returned 401 before and after restarting the API; an unrevoked control returned 200 after restart. API and PostgreSQL stopped; independent `pg_controldata` reported `shut down`.
- The copied local dependencies came from an earlier lockfile. Their lock SHA-256 was `f55c121da83a322fa91eaf1a42c79d07f7c4aa8aed084990c3f1c645f9052aeb`; the source archive lock SHA-256 was `22499c8c536297c9cb33f65ed4688a2c79269c1993670cb26cf063738f3cdff0`. This is not a frozen-install result. Node 22.23.5 is not the separately specified Alpine image/runtime acceptance.
- `restart-result.json` SHA-256: `d6afa6c1967f11e85af9b8b2fe4ca5cdabecf3b3db25727467aaebb76b7aefdc`; retained offline build log SHA-256: `8551e4c5e4f4974cbd54d52c5562eb1a2771c1f258420ce76902bc012f0e27f3`.

The included scripts are the task-specific preparation, build, journey, launcher and source-verification inputs; one trailing space in the preparation script was removed after execution, with no command change. The executed commands were `python F44-restart-prepare-20261207.py`, `python F44-restart-build-20261207.py`, `python F44-restart-run-20261207.py`, and `python F44-restart-source-verify-20261207.py`. They require the named private WSL runtime, its retained synthetic fixture and local tools; they are not a general setup script and must not be pointed at a real or shared database. The task root and original fixture were retained. Tokens, passwords, session data, private database files and runtime logs are not included here.

Open: repeat on the final exact release source with its locked dependencies, test additional process instances and deployed TEST separately, and obtain the remaining F-44 and release evidence. This receipt does not change a readiness status.
