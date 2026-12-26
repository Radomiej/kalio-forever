/** Below the `sm` breakpoint the Architect side panels start collapsed and open over the canvas. */
export const PHONE_SCREEN_QUERY = '(max-width: 639px)';

export function isPhoneScreen(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(PHONE_SCREEN_QUERY).matches;
}
