import anyio
from fastapi import WebSocket
from typing import Dict, Set


class ConnectionManager:
    def __init__(self):
        self.rooms: Dict[int, Set[WebSocket]] = {}

    async def connect(self, board_id: int, ws: WebSocket):
        await ws.accept()
        self.rooms.setdefault(board_id, set()).add(ws)

    def disconnect(self, board_id: int, ws: WebSocket):
        room = self.rooms.get(board_id)
        if room:
            room.discard(ws)
            if not room:
                del self.rooms[board_id]

    async def broadcast(self, board_id: int, payload: dict):
        room = set(self.rooms.get(board_id, set()))
        dead = []
        for ws in room:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(board_id, ws)

    def send(self, board_id: int, payload: dict):
        """Broadcast from a normal route. FastAPI runs those in a worker thread, so their blocking
        database work no longer freezes every other request on the server."""
        if not self.rooms.get(board_id):
            return                      # nobody watching (always the case on Vercel, which polls instead)
        try:
            anyio.from_thread.run(self.broadcast, board_id, payload)
        except RuntimeError:            # not inside a FastAPI worker thread (scripts, tests): nothing to notify
            pass


manager = ConnectionManager()
