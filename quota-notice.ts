// agy delivers this service notice in the same stream as ordinary assistant text.
// Require the CLI format before changing a turn outcome. The notice is the entire message, or
// its last line when agy appends it to earlier text. An appended notice always ends with a newline.
function quotaNotice(text: string, now: number) {
  const match = /(?:^\s*|\n(?=⚠.*\n$))(⚠\uFE0F?\s+(?:[\w-]+ )?quota (?:reached|exceeded|exhausted)\.(?: Please upgrade your subscription to increase your limits\.)?(?:\s+Resets in ([^.!?\n]+)\.?)?)\s*$/i.exec(text);
  if (!match) return null;
  const duration = match[2] && /^(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/.exec(match[2].trim());
  let resetsAtMs: number | null = null;
  if (duration && duration[0]) {
    const [, days, hours, minutes, seconds] = duration;
    const reset = now + 1000 * (Number(days || 0) * 86400 + Number(hours || 0) * 3600 + Number(minutes || 0) * 60 + Number(seconds || 0));
    if (Number.isSafeInteger(reset)) resetsAtMs = reset;
  }
  return { message: match[1], resetsAtMs };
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
          const notice = message && delta.status === 'completed' && quotaNotice(message.text, Date.now());
          messages.delete(thread);
          if (notice) {
            blocked.add(thread);
            yield rateLimits(true, notice.resetsAtMs);
            yield { kind: 'provider.error', message: notice.message, errorInfo: {
              category: 'rate-limit', httpStatusCode: 429, providerCode: 'quota_reached',
            } };
            yield { ...delta, status: 'failed' };
            continue;
          }
          if (delta.status === 'completed' && blocked.delete(thread)) yield rateLimits(false, null);
        } else if (delta?.channel === 'agentMessage' && delta.kind === 'item.textDelta' && typeof delta.text === 'string') {
          const previous = message && !message.closed ? message.text : '';
          // Only the end of a message can hold the notice.
          messages.set(thread, { text: (previous + delta.text).slice(-noticeBufferSize), closed: false });
        } else if (delta?.channel === 'agentMessage' && delta.kind === 'item.textClose') {
          if (typeof delta.text === 'string') {
            messages.set(thread, { text: delta.text.slice(-noticeBufferSize), closed: true });
          } else if (message) {
            message.closed = true;
          }
        } else if (delta?.kind === 'turn.open' || (delta?.kind?.startsWith('item.') && (delta.kind !== 'item.textClose' || delta.channel !== 'reasoningText'))) {
          // Usage and other thread-level updates can arrive between the notice and the turn boundary.
          messages.delete(thread);
        }
        yield delta;
      }
    },
    forget(thread: string) { messages.delete(thread); blocked.delete(thread); },
    clear() { messages.clear(); blocked.clear(); },
  };
}
