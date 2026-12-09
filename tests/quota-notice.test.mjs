import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuotaNoticeTracker } from '../quota-notice.ts';

const text = text => ({ kind: 'item.textDelta', channel: 'agentMessage', text });
const close = { kind: 'item.textClose', channel: 'agentMessage' };
const completed = { kind: 'turn.boundary', status: 'completed' };
const notice = '\u26a0 Model quota exceeded.';

test('a terminal quota notice reports the CLI reset time once, then clears the block on success', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const tracker = createQuotaNoticeTracker();
  const run = (...deltas) => [...tracker.classify('thread', deltas)];
  run(text(notice), text(' Resets in 1d 2h.'), close);
  const [snapshot, error, end] = run(completed);
  assert.equal(snapshot.rateLimits.windows[0].resetsAtMs, 1000 + 26 * 3600000);
  assert.equal(error.errorInfo.category, 'rate-limit');
  assert.equal(end.status, 'failed');
  assert.equal(run(completed)[0].rateLimits.status, 'allowed');
  assert.deepEqual(run(completed), [completed]);
});

test('a missing or unrecognized reset remains unknown', () => {
  for (const suffix of ['', ' Resets in 2h 30 months.']) {
    const tracker = createQuotaNoticeTracker();
    const deltas = [...tracker.classify('thread', [text(notice + suffix), close, completed])];
    assert.equal(deltas.find(d => d.kind === 'provider.rateLimits').rateLimits.windows[0].resetsAtMs, null);
  }
});

test('the final text on the assistant close determines the turn outcome', () => {
  const tracker = createQuotaNoticeTracker();
  const final = { ...close, text: 'The command succeeded.' };
  const healthy = [text(notice), final, completed];
  assert.deepEqual([...tracker.classify('thread', healthy)], healthy);
  const limited = [...tracker.classify('thread', [{ ...close, text: notice }, completed])];
  assert.equal(limited.at(-1).status, 'failed');
});

test('only a final CLI notice in the same completed turn can trigger retry', () => {
  const tracker = createQuotaNoticeTracker();
  for (const deltas of [
    [text('The CLI said ' + notice), completed],
    [text(notice + ' '.repeat(550) + 'Example'), completed],
    [text(notice), close, { kind: 'item.close', item: { type: 'command' } }, completed],
    [text(notice), close, text('Continuing'), completed],
    [text(notice), { kind: 'turn.boundary', status: 'interrupted' }],
  ]) assert.deepEqual([...tracker.classify('thread', deltas)], deltas);
  assert.deepEqual([...tracker.classify('a', [text(notice)])], [text(notice)]);
  assert.deepEqual([...tracker.classify('b', [completed])], [completed]);
  tracker.forget('a');
  assert.deepEqual([...tracker.classify('a', [completed])], [completed]);
});
