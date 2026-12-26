import { randomInt, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // without I, L, O, 0 and 1, which look alike
const LENGTH = 10;

/** One-time code that proves the person in Telegram can also see Kalio's settings. Kept in memory only. */
export class TelegramLinkCode {
  private code: string | null = null;

  get current(): string | null {
    return this.code;
  }

  issue(): void {
    this.code = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  }

  clear(): void {
    this.code = null;
  }

  /** True once for the right code. */
  redeem(input: string): boolean {
    const given = Buffer.from(input.replace(/[\s-]/g, '').toUpperCase());
    const expected = Buffer.from(this.code ?? '');
    if (expected.length === 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    this.clear();
    return true;
  }
}
