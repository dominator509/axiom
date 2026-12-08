import { writeFileSync } from 'node:fs';

/** Persist and emit a sanitized snapshot before touching owned resources. */
export function preserveBeforeCleanup(path, snapshot, cleanup, write = writeFileSync, emit = console.log) {
  const text = JSON.stringify(snapshot, null, 2) + '\n';
  write(path, text, { flag: 'wx', mode: 0o600 });
  emit('AXIOM_PRE_CLEANUP_EVIDENCE ' + JSON.stringify(snapshot));
  return cleanup();
}
