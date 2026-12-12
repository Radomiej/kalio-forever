import { MAX_PROMPT_BYTES, promptBytes } from './newChatModel';

export type FollowUpClient = { sendMessage(sessionId: string, content: string): Promise<void> };
export type FollowUpResult = { ok: true } | { ok: false; error: string };

export const FOLLOW_UP_OFFLINE_HINT = 'Wysyłanie wiadomości wymaga połączenia z Kalio.';
export const FOLLOW_UP_DEMO_HINT = 'Wysyłanie wiadomości nie jest dostępne w trybie demo.';

/** Same rule as the relay: non-empty after trimming and at most 8 KiB of UTF-8. */
export function followUpBytes(text: string): number { return promptBytes(text.trim()); }
export function canSendFollowUp(text: string, sending: boolean, online: boolean): boolean {
  const bytes = followUpBytes(text);
  return online && !sending && bytes > 0 && bytes <= MAX_PROMPT_BYTES;
}
export function followUpTooLong(text: string): boolean { return followUpBytes(text) > MAX_PROMPT_BYTES; }

/** Resolves ok on `session.message.accepted`; a `session.rejected` reason (already Polish) comes back as the error. */
export async function submitFollowUp(client: FollowUpClient, sessionId: string, text: string): Promise<FollowUpResult> {
  try {
    await client.sendMessage(sessionId, text.trim());
    return { ok: true };
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : 'Nie udało się wysłać wiadomości.' };
  }
}
