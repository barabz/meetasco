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


manager = ConnectionManager()
