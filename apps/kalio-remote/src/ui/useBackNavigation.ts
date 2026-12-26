import { useEffect, useRef } from 'react';

/** Mirrors open layers (chat, graph, sheet) in browser history, so Back closes the top one instead of leaving the app. */
export function useBackNavigation(depth: number, onBack: () => void): void {
  const pushed = useRef(0);
  const ignored = useRef(0);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    const onPop = () => {
      if (ignored.current > 0) { ignored.current -= 1; return; }
      if (pushed.current === 0) return;
      pushed.current -= 1;
      back.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (depth < pushed.current) {
      ignored.current += 1;
      window.history.go(depth - pushed.current);
      pushed.current = depth;
    }
    while (pushed.current < depth) { window.history.pushState(null, ''); pushed.current += 1; }
  }, [depth]);
}
