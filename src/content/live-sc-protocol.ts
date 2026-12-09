/**
 * MARGIN · Live room SC (SuperChat) protocol: event names, DOM selectors, and message types, plus strict validation at the entry (scId / scMessage).
 * Producer live-sc-source broadcasts margin:live-sc-update; consumers live-sc-receiver / shared/live-sc-archive parse per this contract.
 */
export const SC_START = 'margin:live-sc-start';
export const SC_UPDATE = 'margin:live-sc-update';
export const SC_CHAT_ASIDE = '#aside-area-vm';
export const SC_CHAT_CONTROL = '#chat-control-panel-vm';

export type LiveSc = {
  id: string;
  sentAt: number;
  nickname: string;
  amount: number;
  duration?: number;
  message: string;
};

export type ScUpdate =
  | { type: 'room'; room: string; start: number; live: boolean }
  | { type: 'messages'; room: string; start: number; items: LiveSc[] }
  | { type: 'delete'; room: string; start: number; ids: string[] };

export function scId(value: unknown): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  return (typeof value === 'number' || typeof value === 'string') && /^[1-9]\d{0,19}$/.test(String(value))
    ? String(value) : '';
}

export function scMessage(value: unknown): LiveSc | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, sentAt, nickname, amount, duration, message } = value as LiveSc;
  if (!scId(id) || !Number.isSafeInteger(sentAt) || sentAt <= 0 || sentAt > 8.64e12
    || !Number.isFinite(amount) || amount <= 0
    || typeof nickname !== 'string' || !nickname || nickname.length > 256
    || typeof message !== 'string' || message.length > 10000) return;
  return { id: String(id), sentAt, nickname, amount, message,
    duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : undefined };
}
