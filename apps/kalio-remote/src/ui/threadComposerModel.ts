import { MAX_PROMPT_BYTES, promptBytes } from './newChatModel';

export type FollowUpClient = { sendMessage(sessionId: string, content: string): Promise<void> };
export type FollowUpResult = { ok: true } | { ok: false; error: string };

export const FOLLOW_UP_OFFLINE_HINT = 'Kalio must be online to send a message.';
export const FOLLOW_UP_DEMO_HINT = 'Sending messages is not available in the demo.';

/** Same rule as the relay: non-empty after trimming and at most 8 KiB of UTF-8. */
export function followUpBytes(text: string): number { return promptBytes(text.trim()); }
export function canSendFollowUp(text: string, sending: boolean, online: boolean): boolean {
  const bytes = followUpBytes(text);
  return online && !sending && bytes > 0 && bytes <= MAX_PROMPT_BYTES;
}
export function followUpTooLong(text: string): boolean { return followUpBytes(text) > MAX_PROMPT_BYTES; }

/** Resolves ok on `session.message.accepted`; a `session.rejected` reason (already readable) comes back as the error. */
export async function submitFollowUp(client: FollowUpClient, sessionId: string, text: string): Promise<FollowUpResult> {
  try {
    await client.sendMessage(sessionId, text.trim());
    return { ok: true };
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : 'The message could not be sent.' };
  }
}
