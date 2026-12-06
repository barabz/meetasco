import { useEffect, useRef } from 'react';

export type WsMessage = { type: string; [key: string]: unknown };

export function useWebSocket(
  boardId: number | undefined,
  onMessage: (msg: WsMessage) => void,
) {
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  useEffect(() => {
    if (!boardId) return;
    const token = localStorage.getItem('taskboard_token');
    if (!token) return;

    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://localhost:8000/ws/boards/${boardId}?token=${encodeURIComponent(token)}`);

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data) as WsMessage;
        onMessageRef.current(msg);
      } catch {}
    };

    ws.onerror = () => {};
    ws.onclose = () => {};

    return () => {
      ws.close();
    };
  }, [boardId]);
}
