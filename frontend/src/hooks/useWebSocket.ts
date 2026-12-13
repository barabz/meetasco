import { useEffect, useRef } from 'react';
import api, { API_URL, REALTIME, msSinceLastWrite } from '../api/client';
import { pendingSaves } from '../utils/saveQueue';

export type WsMessage = { type: string; [key: string]: unknown };

const POLL_MS = 3000;
/** how long after this browser's own save before a teammate check may reload the board */
const QUIET_MS = 4000;

/**
 * Keeps a board in sync with what teammates do.
 * - 'ws' mode: a live WebSocket; every change arrives instantly as its own message.
 * - 'poll' mode (serverless hosting such as Vercel, which can't hold a live connection):
 *   every few seconds ask for the board's change stamp; when it moves, send a single
 *   `board_refresh` message so the page reloads the board. Your own edits still show at once.
 */
export function useWebSocket(
  boardId: number | undefined,
  onMessage: (msg: WsMessage) => void,
) {
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; });

  useEffect(() => {
    if (!boardId) return;
    const token = localStorage.getItem('taskboard_token');
    if (!token) return;

    if (REALTIME === 'poll') {
      let last: string | null = null;
      let stopped = false;
      let timer = 0;
      const tick = async () => {
        if (stopped) return;
        // skip while the tab is hidden or a card is being dragged
        // skip while the tab is hidden, a card is being dragged, or this browser just saved something
        // (its own change is already on screen; reloading mid-save could briefly show the old state)
        if (!document.hidden && !document.querySelector('.is-dragging, .drag-clone') && msSinceLastWrite() > QUIET_MS && pendingSaves() === 0) {
          try {
            const { data } = await api.get<{ version: string }>(`/api/boards/${boardId}/version`);
            if (stopped) return;           // the user left this board while we were asking
            if (last !== null && data.version !== last) onMessageRef.current({ type: 'board_refresh', board_id: boardId });
            last = data.version;
          } catch { /* network blip: try again next round */ }
        }
        if (!stopped) timer = window.setTimeout(tick, POLL_MS);
      };
      tick();
      const onVisible = () => { if (!document.hidden) { window.clearTimeout(timer); tick(); } };
      document.addEventListener('visibilitychange', onVisible);
      return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
    }

    const base = API_URL || window.location.origin;
    const wsBase = base.replace(/^http/, 'ws');
    const ws = new WebSocket(`${wsBase}/ws/boards/${boardId}?token=${encodeURIComponent(token)}`);
    ws.onmessage = (e) => {
      try {
        onMessageRef.current(JSON.parse(e.data) as WsMessage);
      } catch { /* ignore malformed */ }
    };
    ws.onerror = () => {};
    ws.onclose = () => {};
    return () => { ws.close(); };
  }, [boardId]);
}
