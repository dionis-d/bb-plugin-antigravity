// agy delivers this service notice in the same stream as ordinary assistant text.
// Require the entire message to have the CLI format before changing a turn outcome.
function quotaNotice(text: string, now: number) {
  const match = /^⚠\uFE0F?\s+(?:(?:Individual|Model) )?quota (?:reached|exceeded|exhausted)\.(?: Please upgrade your subscription to increase your limits\.)?(?:\s+Resets in ([^.!?\n]+)\.?)?$/i.exec(text.trim());
  if (!match) return null;
  const duration = match[1] && /^(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/.exec(match[1].trim());
  let resetsAtMs: number | null = null;
  if (duration && duration[0]) {
    const [, days, hours, minutes, seconds] = duration;
    const reset = now + 1000 * (Number(days || 0) * 86400 + Number(hours || 0) * 3600 + Number(minutes || 0) * 60 + Number(seconds || 0));
    if (Number.isSafeInteger(reset)) resetsAtMs = reset;
  }
  return { resetsAtMs };
}

function rateLimits(blocked: boolean, resetsAtMs: number | null) {
  const status = blocked ? 'blocked' : 'allowed';
  return { kind: 'provider.rateLimits', rateLimits: {
    providerId: 'antigravity-cli', kind: 'subscription-window', status,
    overageReason: null, overageStatus: null, reachedReason: blocked ? 'quota_reached' : null,
    windows: blocked ? [{ label: 'Antigravity quota', providerKey: null, status, resetsAtMs }] : [],
  } };
}

const noticeBufferSize = 512;

export function createQuotaNoticeTracker() {
  const messages = new Map<string, { text: string; closed: boolean }>();
  const blocked = new Set<string>();
  return {
    *classify(thread: string, deltas: any[]) {
      for (const delta of deltas) {
        const message = messages.get(thread);
        if (delta?.kind === 'turn.boundary') {
          const notice = message && message.text.length < noticeBufferSize && delta.status === 'completed' && quotaNotice(message.text, Date.now());
          messages.delete(thread);
          if (notice) {
            blocked.add(thread);
            yield rateLimits(true, notice.resetsAtMs);
            yield { kind: 'provider.error', message: message.text, errorInfo: {
              category: 'rate-limit', httpStatusCode: 429, providerCode: 'quota_reached',
            } };
            yield { ...delta, status: 'failed' };
            continue;
          }
          if (delta.status === 'completed' && blocked.delete(thread)) yield rateLimits(false, null);
        } else if (delta?.channel === 'agentMessage' && delta.kind === 'item.textDelta' && typeof delta.text === 'string') {
          const previous = message && !message.closed ? message.text : '';
          // A full buffer can never match. Retain the prefix until this message closes.
          if (previous.length < noticeBufferSize) {
            messages.set(thread, { text: previous + delta.text.slice(0, noticeBufferSize - previous.length), closed: false });
          }
        } else if (delta?.channel === 'agentMessage' && delta.kind === 'item.textClose') {
          if (typeof delta.text === 'string') {
            messages.set(thread, { text: delta.text.slice(0, noticeBufferSize), closed: true });
          } else if (message) {
            message.closed = true;
          }
        } else if (delta?.kind !== 'item.textClose' || delta.channel !== 'reasoningText') {
          messages.delete(thread);
        }
        yield delta;
      }
    },
    forget(thread: string) { messages.delete(thread); blocked.delete(thread); },
    clear() { messages.clear(); blocked.clear(); },
  };
}
