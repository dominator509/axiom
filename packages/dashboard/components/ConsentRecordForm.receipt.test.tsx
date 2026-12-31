import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  send: vi.fn(), refresh: vi.fn(), setMessage: vi.fn(), setBusy: vi.fn(), setError: vi.fn(), setPending: vi.fn(),
  active: { current: false }, intent: { current: null as unknown }, stateSlot: 0,
  issueKey: vi.fn(() => 'one-retry-key'),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock('./LocaleProvider', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => [initial, [state.setBusy, state.setError, state.setMessage, state.setPending][state.stateSlot++]],
  useRef: (initial: unknown) => initial === false ? state.active : state.intent,
}));
vi.mock('@/lib/mutation', () => ({ createIdempotencyKey: state.issueKey, mutationFetch: state.send }));

import ConsentRecordForm from './ConsentRecordForm';

function mockForm() {
  const OriginalFormData = FormData;
  const form = { reset: vi.fn() };
  vi.stubGlobal('FormData', class extends OriginalFormData {
    constructor(source?: typeof form) {
      super();
      if (source !== form) return;
      this.set('platform', 'fanvue');
      this.set('docKind', 'model_release');
      this.set('subjectRef', 'fixture-subject');
      this.set('validFrom', '2026-01-01');
      this.set('document', new Blob(['%PDF-1.7 fixture'], { type: 'application/pdf' }), 'fixture.pdf');
    }
  });
  type FormElement = { props: { onSubmit: (event: { preventDefault(): void; currentTarget: typeof form }) => Promise<void> } };
  const view = ConsentRecordForm({ modelId: 'fixture-model' }) as unknown as { props: { children: unknown[] } };
  const submit = () => (view.props.children[1] as FormElement).props.onSubmit({ preventDefault: () => {}, currentTarget: form });
  return { form, submit };
}

const receipt = { id: 'persisted-fixture-record', modelId: 'fixture-model', hasDocument: true };
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 201, headers: { 'Content-Type': 'application/json' } });
afterEach(() => {
  state.stateSlot = 0;
  state.active.current = false;
  state.intent.current = null;
  state.send.mockReset();
  state.issueKey.mockReset().mockReturnValue('one-retry-key');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  ['empty envelope', {}],
  ['missing record ID', { data: { modelId: 'fixture-model', hasDocument: true } }],
  ['missing model ID', { data: { id: receipt.id, hasDocument: true } }],
  ['wrong model ID', { data: { ...receipt, modelId: 'other-model' } }],
  ['not attached', { data: { ...receipt, hasDocument: false } }],
  ['missing attachment receipt', { data: { id: receipt.id, modelId: 'fixture-model' } }],
] as const)('keeps the form and exact retry when a 201 carries %s', async (_reason, body) => {
  state.send.mockResolvedValueOnce(reply(body)).mockResolvedValueOnce(reply({ data: receipt }));
  const { form, submit } = mockForm();
  await submit();
  expect(form.reset).not.toHaveBeenCalled();
  expect(state.refresh).not.toHaveBeenCalled();
  expect(state.setError).toHaveBeenLastCalledWith('consent.saveUnconfirmed');
  expect(state.setMessage).not.toHaveBeenCalledWith('consent.saved');
  expect(state.setPending).toHaveBeenLastCalledWith(true);
  await submit();
  expect(state.send).toHaveBeenCalledTimes(2);
  expect(state.issueKey).toHaveBeenCalledOnce();
  expect(state.send.mock.calls[0]?.[2]).toEqual({ idempotencyKey: 'one-retry-key' });
  expect(state.send.mock.calls[1]?.[2]).toEqual({ idempotencyKey: 'one-retry-key' });
  expect(state.send.mock.calls[0]?.[1].body).toBe(state.send.mock.calls[1]?.[1].body);
  const wire = state.send.mock.calls[0]?.[1];
  expect(wire.body).toBeInstanceOf(Blob);
  expect(wire.headers).toEqual(state.send.mock.calls[1]?.[1].headers);
  expect(wire.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
  const decoded = await new Response(wire.body, { headers: wire.headers }).formData();
  expect(decoded.get('subjectRef')).toBe('fixture-subject');
  expect(await (decoded.get('document') as File).text()).toBe('%PDF-1.7 fixture');
  expect(state.setMessage).toHaveBeenLastCalledWith('consent.saved');
  expect(state.setPending).toHaveBeenLastCalledWith(false);
  expect(state.refresh).toHaveBeenCalledOnce();
});

it.each([true, false])('reuses the save intent only for an in-progress conflict (pending: %s)', async (pending) => {
  state.issueKey.mockReturnValueOnce('original-key').mockReturnValueOnce('next-key');
  const first = new Response('{}', { status: 409, headers: pending ? { 'Retry-After': '2' } : {} });
  state.send.mockResolvedValueOnce(first).mockResolvedValueOnce(reply({ data: receipt }));
  const { form, submit } = mockForm();
  await submit();
  expect(state.setError).toHaveBeenLastCalledWith(pending ? 'consent.saveUnconfirmed' : 'consent.saveHttp');
  expect(state.setPending).toHaveBeenLastCalledWith(pending);
  expect(form.reset).not.toHaveBeenCalled();
  await submit();
  expect(state.send.mock.calls[0]?.[2]).toEqual({ idempotencyKey: 'original-key' });
  expect(state.send.mock.calls[1]?.[2]).toEqual({ idempotencyKey: pending ? 'original-key' : 'next-key' });
  const firstBody = state.send.mock.calls[0]?.[1].body;
  const nextBody = state.send.mock.calls[1]?.[1].body;
  if (pending) expect(nextBody).toBe(firstBody);
  else expect(nextBody).not.toBe(firstBody);
  expect(state.refresh).toHaveBeenCalledOnce();
});
