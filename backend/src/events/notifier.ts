/**
 * Optional outbound alert dispatcher (Telegram Bot / generic Webhook).
 * Strictly opt-in via environment variables:
 *   - TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *   - STUDIO_NOTIFICATION_WEBHOOK_URL
 * Never throws or blocks the pipeline when unconfigured or offline.
 */

export interface ExternalAlertPayload {
  event: string;
  title: string;
  message: string;
  jobId?: string;
  severity?: 'info' | 'success' | 'warn' | 'error';
  timestamp?: string;
}

const ALERT_TIMEOUT_MS = 5000;
const DEDUP_WINDOW_MS = 30_000;
const recentAlerts = new Map<string, number>();

export function shouldDispatchAlert(key: string, now = Date.now()): boolean {
  const prev = recentAlerts.get(key);
  if (prev && now - prev < DEDUP_WINDOW_MS) return false;
  recentAlerts.set(key, now);
  if (recentAlerts.size > 200) {
    for (const [k, ts] of recentAlerts.entries()) {
      if (now - ts >= DEDUP_WINDOW_MS) recentAlerts.delete(k);
    }
  }
  return true;
}

export function clearAlertDeduplicationForTest() {
  recentAlerts.clear();
}

export async function dispatchExternalAlert(payload: ExternalAlertPayload): Promise<boolean> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const webhookUrl = (process.env.STUDIO_NOTIFICATION_WEBHOOK_URL || '').trim();

  if ((!token || !chatId) && !webhookUrl) return false;

  const dedupKey = `${payload.event}:${payload.jobId || ''}:${payload.title}`;
  if (!shouldDispatchAlert(dedupKey)) return false;

  const timestamp = payload.timestamp || new Date().toISOString();
  const tasks: Promise<void>[] = [];

  if (token && chatId) {
    const icon =
      payload.severity === 'error'
        ? '❌'
        : payload.severity === 'warn'
        ? '⚠️'
        : payload.severity === 'success'
        ? '✅'
        : 'ℹ️';
    const text = `${icon} ${payload.title}\n${payload.message}${payload.jobId ? `\nJob: ${payload.jobId}` : ''}`;
    tasks.push(
      fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS)
      })
        .then(() => undefined)
        .catch(() => undefined)
    );
  }

  if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
    tasks.push(
      fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, timestamp }),
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS)
      })
        .then(() => undefined)
        .catch(() => undefined)
    );
  }

  if (!tasks.length) return false;
  await Promise.allSettled(tasks);
  return true;
}
