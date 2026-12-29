import { describe, expect, it } from 'vitest';
import {
  describeRuntimeError,
  installRuntimeFailureHandlers,
  redactRuntimeText,
  type RuntimeFailureEvent,
} from './runtime-errors.js';
import { resolveRelaySecret } from './runtime-config.js';

describe('runtime failure handling', () => {
  it('redacts credentials from process-level error text', () => {
    expect(
      redactRuntimeText('Bearer abc authorization:xyz access_token=secret refresh-token=next'),
    ).toBe(
      'Bearer [REDACTED] authorization:[REDACTED] access_token=[REDACTED] refresh-token=[REDACTED]',
    );
  });

  it('redacts quoted credential fields without exposing values in messages or stacks', () => {
    const payload = '{\"password\":\"synthetic pass, with space\",\"access_token\":\"synthetic-token\"}';
    const details = describeRuntimeError(new Error(payload));
    expect(details.message).not.toContain('synthetic pass');
    expect(details.message).not.toContain('synthetic-token');
    expect(details.stack).not.toContain('synthetic pass');
    expect(details.stack).not.toContain('synthetic-token');
    expect(redactRuntimeText('password=\"synthetic quoted value\"')).not.toContain('synthetic quoted value');
    const escaped = JSON.stringify({ password: 'synthetic \"quoted\" value', status: 'safe-status' });
    const sanitized = redactRuntimeText(escaped);
    expect(sanitized).not.toContain('synthetic');
    expect(sanitized).toContain('safe-status');
    expect(redactRuntimeText("api_key='synthetic value'")).not.toContain('synthetic value');
  });

  it('bounds and scrubs unknown runtime errors', () => {
    const details = describeRuntimeError(
      new Error(`authorization=top-secret\n${'frame '.repeat(1000)}`),
    );
    expect(details.message).toContain('authorization=[REDACTED]');
    expect(details.stack.length).toBeLessThanOrEqual(100_000);
    expect(details.stack).not.toContain('top-secret');
  });

  it('logs each fatal event once and exits fail-closed', () => {
    const handlers = new Map<RuntimeFailureEvent, (reason: unknown) => void>();
    const entries: unknown[] = [];
    const exits: number[] = [];
    const fakeProcess = {
      once(event: RuntimeFailureEvent, handler: (reason: unknown) => void) {
        handlers.set(event, handler);
      },
      exit(code: number): never {
        exits.push(code);
        throw new Error(`exit:${code}`);
      },
    };

    installRuntimeFailureHandlers({
      service: 'worker',
      process: fakeProcess,
      write: (entry) => entries.push(entry),
    });

    expect(() => handlers.get('unhandledRejection')?.('Bearer leaked')).toThrow('exit:1');
    expect(() => handlers.get('uncaughtException')?.(new Error('second failure'))).not.toThrow();
    expect(exits).toEqual([1]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'fatal',
      event: 'unhandledRejection',
      service: 'worker',
      error: { message: 'Error: Bearer [REDACTED]' },
    });
  });

  it('still exits when fatal log writing fails', () => {
    const handlers = new Map<RuntimeFailureEvent, (reason: unknown) => void>();
    const exits: number[] = [];
    installRuntimeFailureHandlers({
      service: 'synthetic-worker',
      process: {
        once(event, handler) { handlers.set(event, handler); },
        exit(code): never { exits.push(code); throw new Error(`exit:${code}`); },
      },
      write: () => { throw new Error('synthetic log failure'); },
    });

    expect(() => handlers.get('unhandledRejection')?.(new Error('synthetic fatal'))).toThrow('exit:1');
    expect(exits).toEqual([1]);
  });

  it('still exits when the fatal reason cannot be formatted', () => {
    const handlers = new Map<RuntimeFailureEvent, (reason: unknown) => void>();
    const exits: number[] = [];
    installRuntimeFailureHandlers({
      service: 'synthetic-worker',
      process: {
        once(event, handler) { handlers.set(event, handler); },
        exit(code): never { exits.push(code); throw new Error(`exit:${code}`); },
      },
      write: () => { throw new Error('unexpected write'); },
    });
    const reason = { toString: () => { throw new Error('synthetic formatting failure'); } };
    expect(() => handlers.get('uncaughtException')?.(reason)).toThrow('exit:1');
    expect(exits).toEqual([1]);
  });

  it('uses a development fallback but rejects weak production relay secrets', () => {
    expect(resolveRelaySecret({ NODE_ENV: 'test' })).toBe('axiom-dev-secret');
    expect(() => resolveRelaySecret({ NODE_ENV: 'production', RELAY_SECRET: 'too-short' })).toThrow(
      'RELAY_SECRET must be at least 32 characters in production',
    );
    expect(resolveRelaySecret({ NODE_ENV: 'production', RELAY_SECRET: 'x'.repeat(32) })).toBe(
      'x'.repeat(32),
    );
  });
});
