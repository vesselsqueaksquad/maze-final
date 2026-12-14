const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;
const WIDTH = 23;
const HEIGHT = 17;
const MAX_PLAYERS = 5;
const MIN_MOVABLE_WALLS = 8;
const MAX_MOVABLE_WALLS = 16;
const MOVABLE_WALL_RETURN_MS = 5000;
const rooms = new Map();

function makeMaze(seedText) {
  let seed = 0;
  for (const ch of seedText) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const grid = Array.from({ length: HEIGHT }, () => Array(WIDTH).fill(1));
  const carve = (x, y) => {
    grid[y][x] = 0;
    const dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]].sort(() => random() - 0.5);
    for (const [dx, dy] of dirs) {
      const nx = x + dx, ny = y + dy;
      if (nx > 0 && nx < WIDTH - 1 && ny > 0 && ny < HEIGHT - 1 && grid[ny][nx]) {
        grid[y + dy / 2][x + dx / 2] = 0;
        carve(nx, ny);
      }
    }
  };
  carve(1, 1);
  // Add a handful of loops so movement feels less like a single corridor.
  for (let i = 0; i < Math.floor(WIDTH * HEIGHT * 0.07); i++) {
    const x = 1 + Math.floor(random() * (WIDTH - 2));
    const y = 1 + Math.floor(random() * (HEIGHT - 2));
    if (grid[y][x] && ((grid[y - 1][x] === 0 && grid[y + 1][x] === 0) || (grid[y][x - 1] === 0 && grid[y][x + 1] === 0))) grid[y][x] = 0;
  }
  return grid;
}

function roomSnapshot(room) {
  return { type: 'room', hostId: room.hostId, maze: room.maze, movableWalls: (room.movableWalls || []).map(({ id, x, y }) => ({ id, x, y })), players: [...room.players.values()].map(({ id, name, x, y, color, role, alive, hits, healAvailable, speedAbilityAvailable }) => ({ id, name, x, y, color, role, alive, hits, healAvailable, speedAbilityAvailable })) };
}

function broadcast(room) {
  const message = JSON.stringify(roomSnapshot(room));
  for (const player of room.players.values()) if (player.socket.readyState === WebSocket.OPEN) player.socket.send(message);
}

function placePlayers(room) {
  const openCells = [];
  room.maze.forEach((row, y) => row.forEach((cell, x) => { if (!cell) openCells.push({ x: x + 0.5, y: y + 0.5 }); }));
  for (let i = openCells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [openCells[i], openCells[j]] = [openCells[j], openCells[i]];
  }
  [...room.players.values()].filter(player => player.role !== 'spectator').forEach((player, index) => {
    const spawn = openCells[index % openCells.length];
    player.x = spawn.x;
    player.y = spawn.y;
  });
}

function makeMovableWalls(maze) {
  const cells = [];
  maze.forEach((row, y) => row.forEach((cell, x) => {
    const vertical = maze[y - 1]?.[x] === 0 && maze[y + 1]?.[x] === 0;
    const horizontal = maze[y]?.[x - 1] === 0 && maze[y]?.[x + 1] === 0;
    if (cell && x > 0 && x < WIDTH - 1 && y > 0 && y < HEIGHT - 1 && (vertical || horizontal)) cells.push({ x, y, axis: vertical ? 'vertical' : 'horizontal' });
  }));
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const wallCount = MIN_MOVABLE_WALLS + Math.floor(Math.random() * (MAX_MOVABLE_WALLS - MIN_MOVABLE_WALLS + 1));
  const walls = [];
  for (const position of cells) {
    if (walls.length >= wallCount || maze[position.y][position.x] !== 1) continue;
    const sideDirections = position.axis === 'vertical' ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
    const side = sideDirections.find(([dx, dy]) => maze[position.y + dy]?.[position.x + dx] === 0) || sideDirections[0];
    maze[position.y + side[1]][position.x + side[0]] = 0;
    const x = position.x + 0.5, y = position.y + 0.5;
    walls.push({ id: `wall-${walls.length}`, x, y, defaultX: x, defaultY: y, returnTimer: null });
  }
  return walls;
}

function canOccupy(room, x, y) {
  const radius = 0.28;
  return [[x-radius,y-radius],[x+radius,y-radius],[x-radius,y+radius],[x+radius,y+radius]].every(([px, py]) => room.maze[Math.floor(py)]?.[Math.floor(px)] === 0);
}

function canWallMove(room, wall, x, y, movingPlayer) {
  const radius = 0.3;
  if (![[x-radius,y-radius],[x+radius,y-radius],[x-radius,y+radius],[x+radius,y+radius]].every(([px, py]) => room.maze[Math.floor(py)]?.[Math.floor(px)] === 0)) return false;
  if ((room.movableWalls || []).some(other => other.id !== wall.id && Math.hypot(other.x - x, other.y - y) < 0.62)) return false;
  return ![...room.players.values()].some(other => other.id !== movingPlayer?.id && other.alive && Math.hypot(other.x - x, other.y - y) < 0.62);
}

function findWallDestination(room, wall, preferredX, preferredY, movingPlayer) {
  const directions = [[-preferredY, preferredX], [preferredY, -preferredX], [preferredX, preferredY], [-preferredX, -preferredY]];
  for (const [dx, dy] of directions) {
    if (!dx && !dy) continue;
    const x = wall.x + dx, y = wall.y + dy;
    if (canWallMove(room, wall, x, y, movingPlayer)) return { x, y };
  }
  return null;
}

function findWallInDirection(room, player, dx, dy) {
  for (let distance = 1; distance < Math.max(WIDTH, HEIGHT); distance++) {
    const x = Math.floor(player.x + dx * distance), y = Math.floor(player.y + dy * distance);
    const cell = room.maze[y]?.[x];
    if (cell === undefined || cell === 1) return (room.movableWalls || []).find(wall => Math.floor(wall.x) === x && Math.floor(wall.y) === y) || null;
  }
  return null;
}

function scheduleWallReturn(room, wall) {
  clearTimeout(wall.returnTimer);
  wall.returnTimer = setTimeout(() => {
    if (!room.started || room.ended) return;
    const destination = { x: wall.defaultX, y: wall.defaultY };
    if (!canWallMove(room, wall, destination.x, destination.y, null)) return scheduleWallReturn(room, wall);
    room.maze[Math.floor(wall.y)][Math.floor(wall.x)] = 0;
    room.maze[Math.floor(destination.y)][Math.floor(destination.x)] = 1;
    wall.x = destination.x;
    wall.y = destination.y;
    broadcast(room);
  }, MOVABLE_WALL_RETURN_MS);
}

function moveWall(room, wall, dx, dy, player) {
  const destination = findWallDestination(room, wall, dx, dy, player);
  if (!destination) return false;
  room.maze[Math.floor(wall.y)][Math.floor(wall.x)] = 0;
  room.maze[Math.floor(destination.y)][Math.floor(destination.x)] = 1;
  wall.x = destination.x;
  wall.y = destination.y;
  scheduleWallReturn(room, wall);
  return true;
}

function movePlayer(room, player, x, y) {
  if (!canOccupy(room, x, y)) return false;
  player.x = x;
  player.y = y;
  return true;
}

function cancelHealing(player) {
  clearTimeout(player.healTimer);
  player.healTimer = null;
  player.healStartedAt = 0;
}

function bumpPlayers(room, movedPlayer) {
  const separation = 0.62;
  for (const other of room.players.values()) {
    if (other.id === movedPlayer.id || !other.alive || !movedPlayer.alive) continue;
    let dx = other.x - movedPlayer.x, dy = other.y - movedPlayer.y;
    let distance = Math.hypot(dx, dy);
    if (distance >= separation) continue;
    if (!distance) { dx = 1; dy = 0; distance = 1; }
    const nx = dx / distance, ny = dy / distance, push = (separation - distance) / 2 + 0.04;
    const movedX = movedPlayer.x - nx * push, movedY = movedPlayer.y - ny * push;
    const otherX = other.x + nx * push, otherY = other.y + ny * push;
    if (canOccupy(room, movedX, movedY)) { movedPlayer.x = movedX; movedPlayer.y = movedY; }
    if (canOccupy(room, otherX, otherY)) { other.x = otherX; other.y = otherY; }
  }
}

function resetGame(room) {
  if (!room.ended) return;
  room.ended = false;
  room.started = false;
  room.starting = false;
  room.hunterId = null;
  room.startedAt = 0;
  room.endsAt = 0;
  for (const player of room.players.values()) { cancelHealing(player); player.role = 'runner'; player.alive = true; player.hits = 0; player.healAvailable = true; player.speedAbilityAvailable = false; player.recoveredFromCritical = false; player.speedBoostUntil = 0; player.hitCooldownUntil = 0; }
  placePlayers(room);
  const message = JSON.stringify({ type: 'game-reset' });
  for (const player of room.players.values()) if (player.socket.readyState === WebSocket.OPEN) player.socket.send(message);
  broadcast(room);
}

function endGame(room, winner) {
  if (room.ended) return;
  room.ended = true;
  room.started = false;
  room.starting = false;
  clearTimeout(room.startTimer);
  clearTimeout(room.gameTimer);
  clearTimeout(room.resetTimer);
  const message = JSON.stringify({ type: 'game-ended', winner });
  for (const player of room.players.values()) if (player.socket.readyState === WebSocket.OPEN) player.socket.send(message);
  broadcast(room);
  room.resetTimer = setTimeout(() => resetGame(room), 10000);
}

const server = http.createServer((req, res) => {
  // Query parameters belong to the application, not to the static file path.
  // Without stripping the query, /?room=ROOM is looked up as a filename and
  // the browser receives a 404 before the client can read the room code.
  const requestPath = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  const file = requestPath === '/' ? '/index.html' : requestPath;
  const filePath = path.join(__dirname, 'public', path.normalize(file));
  if (!filePath.startsWith(path.join(__dirname, 'public'))) return res.writeHead(404).end();
  fs.readFile(filePath, (error, data) => {
    if (error) return res.writeHead(404).end('Not found');
    const type = filePath.endsWith('.html') ? 'text/html' : filePath.endsWith('.js') ? 'text/javascript' : 'text/css';
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });
wss.on('connection', socket => {
  let player;
  function removePlayer() {
    if (!player) return;
    const leavingPlayer = player;
    player = null;
    cancelHealing(leavingPlayer);
    const room = rooms.get(leavingPlayer.room);
    if (!room) return;
    room.players.delete(leavingPlayer.id);
    if (leavingPlayer.id === room.hostId) room.hostId = room.players.keys().next().value || null;
    if (room.starting && room.players.size < 2) {
      clearTimeout(room.startTimer);
      room.starting = false;
    }
    if (room.players.size) broadcast(room); else rooms.delete(leavingPlayer.room);
  }
  socket.on('message', raw => {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (message.type === 'join') {
      const code = String(message.room || '').trim().slice(0, 32);
      const name = String(message.name || 'Explorer').trim().slice(0, 18) || 'Explorer';
      if (!code || /\s/.test(code)) return socket.send(JSON.stringify({ type: 'error', message: 'Room codes must be 1-32 non-space characters.' }));
      if (!rooms.has(code) && !message.create) return socket.send(JSON.stringify({ type: 'error', message: 'That room does not exist yet. Check the code or create it first.' }));
      if (!rooms.has(code)) rooms.set(code, { maze: makeMaze(code), movableWalls: [], players: new Map(), hostId: null, hunterHistory: [] });
      const room = rooms.get(code);
      if (room.players.size >= MAX_PLAYERS) return socket.send(JSON.stringify({ type: 'error', message: 'This room is full. Rooms can hold up to five players.' }));
      const id = crypto.randomUUID();
      const spectator = room.started && !room.ended;
      player = { id, name, socket, color: `hsl(${Math.floor(Math.random() * 360)} 90% 65%)`, x: 1.5, y: 1.5, room: code, role: spectator ? 'spectator' : 'runner', alive: !spectator, hits: 0, healAvailable: !spectator, speedAbilityAvailable: false, recoveredFromCritical: false, phaseReadyAt: 0, speedBoostUntil: 0, hitCooldownUntil: 0, healTimer: null, healStartedAt: 0 };
      if (!room.hostId) room.hostId = id;
      room.players.set(id, player);
      socket.send(JSON.stringify({ type: 'joined', id, room: code }));
      if (spectator && room.endsAt) socket.send(JSON.stringify({ type: 'game-start', startedAt: room.startedAt, endsAt: room.endsAt }));
      broadcast(room);
    }
    if (message.type === 'leave' && player) {
      removePlayer();
      if (socket.readyState === WebSocket.OPEN) socket.close();
    }
    if (message.type === 'kick' && player) {
      const room = rooms.get(player.room);
      if (!room || player.id !== room.hostId) return;
      const target = room.players.get(String(message.playerId || ''));
      if (!target || target.id === player.id) return;
      room.players.delete(target.id);
      if (target.socket.readyState === WebSocket.OPEN) target.socket.send(JSON.stringify({ type: 'kicked', message: 'You were removed from the room by the host.' }));
      target.socket.close();
      broadcast(room);
    }
    if (message.type === 'start-game' && player) {
      const room = rooms.get(player.room);
      if (!room || player.id !== room.hostId || room.players.size < 2 || room.starting || room.started || room.ended) return;
      room.starting = true;
      const startAt = Date.now() + 3000;
      const countdown = JSON.stringify({ type: 'start-countdown', startAt });
      for (const roomPlayer of room.players.values()) if (roomPlayer.socket.readyState === WebSocket.OPEN) roomPlayer.socket.send(countdown);
      room.startTimer = setTimeout(() => {
        if (!rooms.has(player.room) || room.players.size < 2) return;
        room.maze = makeMaze(`${player.room}:${Date.now()}:${Math.random()}`);
        room.movableWalls = makeMovableWalls(room.maze);
        placePlayers(room);
        const roomPlayers = [...room.players.values()];
        roomPlayers.forEach(roomPlayer => { cancelHealing(roomPlayer); roomPlayer.role = 'runner'; roomPlayer.alive = true; roomPlayer.hits = 0; roomPlayer.healAvailable = true; roomPlayer.speedAbilityAvailable = false; roomPlayer.recoveredFromCritical = false; roomPlayer.speedBoostUntil = 0; roomPlayer.hitCooldownUntil = 0; });
        const history = room.hunterHistory || [];
        const blockedHunterId = history.length >= 2 && history[history.length - 1] === history[history.length - 2] ? history[history.length - 1] : null;
        const hunterCandidates = roomPlayers.filter(roomPlayer => roomPlayer.id !== blockedHunterId);
        const hunter = hunterCandidates[Math.floor(Math.random() * hunterCandidates.length)];
        hunter.role = 'hunter';
        room.hunterId = hunter.id;
        room.hunterHistory = [...history, hunter.id].slice(-2);
        room.starting = false;
        room.started = true;
        room.ended = false;
        const startedAt = Date.now();
        const endsAt = startedAt + 120000;
        room.startedAt = startedAt;
        room.endsAt = endsAt;
        const started = JSON.stringify({ type: 'game-start', startedAt, endsAt });
        for (const roomPlayer of room.players.values()) if (roomPlayer.socket.readyState === WebSocket.OPEN) roomPlayer.socket.send(started);
        broadcast(room);
        room.gameTimer = setTimeout(() => endGame(room, 'Runners win'), 120000);
      }, 3000);
    }
    if (message.type === 'phase' && player) {
      const room = rooms.get(player.room);
      if (!room || !room.started || room.ended || player.role !== 'hunter' || !player.alive || Date.now() < player.phaseReadyAt) return;
      const dx = Math.sign(Number(message.dx) || 0), dy = Math.sign(Number(message.dy) || 0);
      if (Math.abs(dx) + Math.abs(dy) !== 1) return;
      let sawWall = false;
      let destination = null;
      for (let distance = 0.1; distance <= 2.5; distance += 0.1) {
        const probeX = player.x + dx * distance, probeY = player.y + dy * distance;
        const cell = room.maze[Math.floor(probeY)]?.[Math.floor(probeX)];
        if (cell === undefined) break;
        if (cell !== 0) { sawWall = true; continue; }
        if (sawWall) { destination = { x: Math.floor(probeX) + 0.5, y: Math.floor(probeY) + 0.5 }; break; }
      }
      if (!destination) return;
      player.x = destination.x;
      player.y = destination.y;
      player.phaseReadyAt = Date.now() + 10000;
      socket.send(JSON.stringify({ type: 'phase-used', cooldownUntil: player.phaseReadyAt }));
      broadcast(room);
    }
    if (message.type === 'heal-start' && player) {
      const room = rooms.get(player.room);
      if (!room || !room.started || room.ended || player.role !== 'runner' || !player.alive || player.healStartedAt) return;
      if (!player.healAvailable) return socket.send(JSON.stringify({ type: 'heal-unavailable' }));
      if (player.hits <= 0) return socket.send(JSON.stringify({ type: 'heal-unavailable' }));
      player.healStartedAt = Date.now();
      const startedAt = player.healStartedAt;
      const healX = player.x, healY = player.y;
      player.healTimer = setTimeout(() => {
        if (!rooms.has(player.room) || player.healStartedAt !== startedAt || !player.alive || player.role !== 'runner' || player.hits <= 0 || Math.hypot(player.x - healX, player.y - healY) > 0.01) return;
        const hitsBeforeHealing = player.hits;
        player.hits -= 1;
        player.healAvailable = false;
        if (hitsBeforeHealing === 2) player.recoveredFromCritical = true;
        cancelHealing(player);
        if (player.socket.readyState === WebSocket.OPEN) player.socket.send(JSON.stringify({ type: 'healed', hits: player.hits }));
        broadcast(room);
      }, 5000);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'heal-started', healAt: startedAt + 5000 }));
    }
    if (message.type === 'speed-boost' && player) {
      const room = rooms.get(player.room);
      if (!room || !room.started || room.ended || player.role !== 'runner' || !player.alive || !player.speedAbilityAvailable) return;
      player.speedAbilityAvailable = false;
      player.speedBoostUntil = Date.now() + 5000;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'speed-boost-started', speedBoostUntil: player.speedBoostUntil }));
      broadcast(room);
    }
    if (message.type === 'heal-cancel' && player) cancelHealing(player);
    if (message.type === 'interact' && player) {
      const room = rooms.get(player.room);
      if (!room || !room.started || room.ended || !player.alive) return;
      const dx = Math.sign(Number(message.dx) || 0), dy = Math.sign(Number(message.dy) || 0);
      if (Math.abs(dx) + Math.abs(dy) !== 1) return;
      const wall = findWallInDirection(room, player, dx, dy);
      if (!wall) return;
      if (moveWall(room, wall, dx, dy, player)) broadcast(room);
    }
    if (message.type === 'move' && player) {
      const room = rooms.get(player.room);
      if (!room || room.starting || room.ended || player.role === 'spectator' || (room.started && !player.alive)) return;
      const x = Number(message.x), y = Number(message.y);
      if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - player.x) < 2 && Math.abs(y - player.y) < 2) {
        if (player.healStartedAt && Math.hypot(x - player.x, y - player.y) > 0.01) { cancelHealing(player); if (player.socket.readyState === WebSocket.OPEN) player.socket.send(JSON.stringify({ type: 'heal-cancelled' })); }
        if (!movePlayer(room, player, x, y)) { broadcast(room); return; }
        if (player.role === 'hunter') {
          for (const target of room.players.values()) {
            if (target.id !== player.id && target.alive && Date.now() >= target.hitCooldownUntil && Math.hypot(target.x - player.x, target.y - player.y) < 0.48) {
              if (target.healStartedAt) { cancelHealing(target); if (target.socket.readyState === WebSocket.OPEN) target.socket.send(JSON.stringify({ type: 'heal-cancelled' })); }
              target.hits += 1;
              target.healAvailable = true;
              if (target.recoveredFromCritical && target.hits === 2) {
                target.recoveredFromCritical = false;
                if (Math.random() < 0.45) { target.healAvailable = false; target.speedAbilityAvailable = true; }
              }
              target.hitCooldownUntil = Date.now() + 1000;
              target.speedBoostUntil = Date.now() + 3000;
              if (target.socket.readyState === WebSocket.OPEN) target.socket.send(JSON.stringify({ type: 'hit', hits: target.hits, speedBoostUntil: target.speedBoostUntil }));
              if (target.hits >= 3) {
                target.alive = false;
                target.role = 'spectator';
                if (target.socket.readyState === WebSocket.OPEN) target.socket.send(JSON.stringify({ type: 'eliminated', message: 'You faded away after three hits.' }));
              }
            }
          }
          const runners = [...room.players.values()].filter(roomPlayer => roomPlayer.role === 'runner');
          if (!runners.length) endGame(room, 'Hunter wins');
        }
        if (!room.ended) { bumpPlayers(room, player); broadcast(room); }
      }
    }
  });
  socket.on('close', () => {
    removePlayer();
  });
});

server.listen(PORT, () => console.log(`Maze Room running at http://localhost:${PORT}`));
