import { isAxiosError } from 'axios';

const MAX_DELAY_MS = 10_000;

function isDroppedRequest(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  return !error.response || [502, 503, 504].includes(error.response.status);
}

/**
 * For reading the state of work that goes on in the backend. A dropped request says nothing about that
 * work, so it is asked again until the backend answers or nobody watches any more. Never use it for a
 * request that starts something.
 */
export async function followRequest<T>(request: () => Promise<T>, isWatched: () => boolean = () => true, firstDelayMs = 1000): Promise<T> {
  for (let delay = firstDelayMs; ; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
    try {
      return await request();
    } catch (error) {
      if (!isDroppedRequest(error) || !isWatched()) throw error;
      console.warn(`[followRequest] No answer from the backend, asking again in ${delay} ms`, error);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
