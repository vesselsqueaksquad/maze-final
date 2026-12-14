const form = document.querySelector('#join-form'), landing = document.querySelector('.app-shell'), view = document.querySelector('#maze-view');
const canvas = document.querySelector('#maze'), ctx = canvas.getContext('2d'), error = document.querySelector('#error');
const startButton = document.querySelector('#start-game'), gameStatus = document.querySelector('#game-status'), abilityStatus = document.querySelector('#ability-status'), healMeter = document.querySelector('#heal-meter'), healMeterFill = document.querySelector('#heal-meter-fill'), healthStatus = document.querySelector('#health-status'), gameResult = document.querySelector('#game-result'), gameResultText = document.querySelector('#game-result-text');
const roomPlaceholders = ['NIGHT-OWL', 'MOON-RUN', 'MOSS-COVE', 'FROST-BYTE', 'EMBER-NEST', 'STARLING', 'GHOST-LANE', 'PINE-CODE', 'RIVER-FOX', 'DUSK-HARBOR', 'CLOUD-ROOM', 'HONEY-BADGER', 'LUNAR-LOOP', 'QUIET-VAULT', 'NEON-GROVE', 'COMET-CAMP', 'SHADOW-KEY', 'MAPLE-DEN', 'ORBIT-HALL', 'SILVER-MOTH'];
const namePlaceholders = ['Nova', 'Juno', 'Milo', 'Rook', 'Echo', 'Scout', 'Pixel', 'Orbit', 'Sunny', 'Clover', 'Atlas', 'Indigo', 'Piper', 'Quinn', 'Wren', 'Sable', 'Mochi', 'Basil', 'Skye', 'Tango'];
const randomFrom = list => list[Math.floor(Math.random() * list.length)];
document.querySelector('#room').placeholder = randomFrom(roomPlaceholders);
document.querySelector('#name').placeholder = randomFrom(namePlaceholders);
let socket, myId, maze, movableWalls = [], players = [], hostId, roomCode, keys = {}, lastSent = 0, mode = 'create', resultTimer;
let countdownEnd = 0, gameEndsAt = 0, phaseCooldownUntil = 0, healingUntil = 0, healingRequested = false, healNoticeUntil = 0, speedBoostUntil = 0, speedBoostKind = 'hit', lastHits = 0, lastDirection = { x: 1, y: 0 };
const colors = ['#d9f56a','#ff7e56','#8cd8ff','#d9a4ff','#ffc870'];
const playerMotion = new Map();
let spectateTargetId = null;
let renderCamera = { x: 0, y: 0, sizeX: 48, sizeY: 48, fullMap: false };
const PLAYER_ZOOM = 1.2;
const camera = { width: 900, height: 650, tileSize: 48 };
const mobileViewport = matchMedia('(max-width: 760px), (orientation: landscape) and (max-height: 600px)');
const mobileCanvas = () => mobileViewport.matches;

// Keep the camera viewport a fixed size in world space. Browser zoom can make
// the canvas look smaller, but it cannot reveal more of the maze.
canvas.width = camera.width;
canvas.height = camera.height;
let canvasScale = 1;
function resizeCamera() {
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  // A high-DPI backing canvas is expensive on phones. CSS still keeps the
  // canvas sharp enough at this size, while desktop retains its normal DPR.
  const dpr = mobileCanvas() ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  const nextWidth = Math.round(bounds.width), nextHeight = Math.round(bounds.height);
  if (camera.width === nextWidth && camera.height === nextHeight && canvasScale === dpr) return;
  camera.width = nextWidth;
  camera.height = nextHeight;
  camera.tileSize = Math.min(96, Math.max(24, Math.min(camera.width / 14, camera.height / 10) * PLAYER_ZOOM));
  canvasScale = dpr;
  canvas.width = Math.round(camera.width * dpr);
  canvas.height = Math.round(camera.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', () => { resizeCamera(); draw(); });
if ('ResizeObserver' in window) new ResizeObserver(() => { resizeCamera(); draw(); }).observe(document.querySelector('.canvas-wrap'));
canvas.addEventListener('click', event => {
  const me = players.find(player => player.id === myId);
  if (me?.role !== 'spectator' || !maze) return;
  const worldX = (event.offsetX + renderCamera.x) / renderCamera.sizeX;
  const worldY = (event.offsetY + renderCamera.y) / renderCamera.sizeY;
  const target = players.filter(player => player.role !== 'spectator' && player.alive).sort((a, b) => Math.hypot(a.x - worldX, a.y - worldY) - Math.hypot(b.x - worldX, b.y - worldY))[0];
  spectateTargetId = target && Math.hypot(target.x - worldX, target.y - worldY) < Math.max(.75, 18 / Math.min(renderCamera.sizeX, renderCamera.sizeY)) ? target.id : null;
  updateSpectatorStatus();
  draw();
});

const touchControls = document.createElement('div');
touchControls.className = 'touch-controls';
touchControls.setAttribute('aria-label', 'Touch movement controls');
touchControls.innerHTML = '<div class="joystick" role="group" aria-label="Movement joystick"><span class="joystick-knob"></span></div><div class="touch-action-stack"><button type="button" class="touch-ability" aria-label="Use ability">USE ABILITY</button><button type="button" class="touch-action" data-touch-key="e" aria-label="Interact">E</button></div>';
document.querySelector('.canvas-wrap').append(touchControls);
const orientationLock = document.createElement('div');
orientationLock.className = 'orientation-lock';
orientationLock.setAttribute('role', 'status');
orientationLock.innerHTML = '<div class="orientation-lock-card"><span class="orientation-icon">↻</span><strong>ROTATE TO PLAY</strong><span>Turn your device sideways<br>to enter the maze.</span></div>';
view.append(orientationLock);
function isMobilePortrait() { return matchMedia('(max-width: 760px) and (orientation: portrait)').matches; }
function syncOrientationLock() { view.classList.toggle('portrait-lock', isMobilePortrait()); }
addEventListener('resize', syncOrientationLock);
addEventListener('orientationchange', syncOrientationLock);
syncOrientationLock();

const modeButtons = document.querySelector('#mode-buttons');
modeButtons.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => selectMode(button.dataset.mode)));
document.querySelector('#back-button').addEventListener('click', () => { document.querySelector('#form-topline').hidden = true; modeButtons.hidden = false; form.hidden = true; error.textContent = ''; });
form.hidden = true;
const invitedRoom = new URLSearchParams(location.search).get('room');
if (invitedRoom) { selectMode('join'); document.querySelector('#room').value = invitedRoom; }
function selectMode(next) { mode = next; modeButtons.hidden = true; form.hidden = false; document.querySelector('#form-topline').hidden = false; document.querySelector('#selected-mode').textContent = next === 'create' ? 'CREATE A ROOM' : 'JOIN A ROOM'; document.querySelector('#mode-kicker').textContent = next === 'create' ? 'NEW ROOM' : 'EXISTING ROOM'; document.querySelector('#form-title').innerHTML = next === 'create' ? 'Make a<br>room.' : 'Join a<br>room.'; document.querySelector('#form-subtitle').textContent = next === 'create' ? 'Create your room code so that a room is created, and invite your friends to play with you.' : 'Enter the exact room code shared by the host.'; document.querySelector('#submit-button').innerHTML = next === 'create' ? 'CREATE ROOM <span>↗</span>' : 'JOIN ROOM <span>→</span>'; document.querySelector('#room').focus(); }

const qrButton = document.createElement('button');
qrButton.type = 'button';
qrButton.className = 'qr-button';
qrButton.textContent = 'SHOW QR';
qrButton.hidden = true;
document.querySelector('.maze-header').append(qrButton);
const qrModal = document.createElement('div');
qrModal.className = 'qr-modal';
qrModal.hidden = true;
qrModal.innerHTML = '<div class="qr-card" role="dialog" aria-modal="true" aria-labelledby="qr-title"><button type="button" class="qr-close" aria-label="Close QR code">×</button><p class="small-kicker">Invite people!</p><h2 id="qr-title">Scan with your phone or QR scanner to join.</h2><img class="qr-image" alt="QR code to join this Battle Maze room"><p class="qr-room">ROOM <strong></strong></p><p class="qr-help">Scan this code with your phone camera to open the join screen.</p></div>';
view.append(qrModal);
qrButton.addEventListener('click', () => {
  if (myId !== hostId || !roomCode) return;
  const joinUrl = `${location.origin}/?room=${encodeURIComponent(roomCode)}`;
  qrModal.querySelector('.qr-image').src = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(joinUrl)}`;
  qrModal.querySelector('.qr-room strong').textContent = roomCode;
  qrModal.hidden = false;
});
qrModal.querySelector('.qr-close').addEventListener('click', () => { qrModal.hidden = true; });
qrModal.addEventListener('click', event => { if (event.target === qrModal) qrModal.hidden = true; });

form.addEventListener('submit', event => {
  event.preventDefault(); const room = document.querySelector('#room').value.trim(), name = document.querySelector('#name').value.trim(); if (!room || !name) return;
  error.textContent = ''; landing.hidden = true; view.hidden = false; document.querySelector('#room-label').textContent = 'CONNECTING…';
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  socket.onopen = () => socket.send(JSON.stringify({ type: 'join', room, name, create: mode === 'create' }));
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.type === 'error') { landing.hidden = false; view.hidden = true; error.textContent = message.message; socket.close(); return; }
    if (message.type === 'kicked') { socket.close(); landing.hidden = false; view.hidden = true; selectMode('join'); error.textContent = message.message; return; }
    if (message.type === 'start-countdown') { countdownEnd = message.startAt; gameEndsAt = 0; gameStatus.textContent = 'STARTING…'; startButton.disabled = true; }
    if (message.type === 'game-start') { countdownEnd = 0; gameEndsAt = message.endsAt; gameStatus.textContent = 'TIME 02:00'; gameResult.hidden = true; }
    if (message.type === 'game-ended') { gameEndsAt = 0; countdownEnd = 0; healingRequested = false; healingUntil = 0; gameStatus.textContent = message.winner; gameResultText.textContent = message.winner; gameResult.hidden = false; startButton.disabled = true; }
    if (message.type === 'game-reset') { gameEndsAt = 0; countdownEnd = 0; healingRequested = false; healingUntil = 0; spectateTargetId = null; gameResult.hidden = true; gameStatus.textContent = 'WAITING FOR HOST'; updatePlayers(); }
    if (message.type === 'phase-used') phaseCooldownUntil = message.cooldownUntil;
    if (message.type === 'heal-started') { healingRequested = false; healNoticeUntil = 0; healingUntil = message.healAt; abilityStatus.hidden = false; abilityStatus.textContent = 'HEALING 5s'; }
    if (message.type === 'heal-cancelled' || message.type === 'heal-unavailable') { healingRequested = false; healingUntil = 0; }
    if (message.type === 'healed') { healingRequested = false; healingUntil = 0; healNoticeUntil = Date.now() + 1500; updatePlayers(); abilityStatus.hidden = false; abilityStatus.textContent = 'HEALED +1'; }
    if (message.type === 'hit') { speedBoostUntil = message.speedBoostUntil; speedBoostKind = 'hit'; }
    if (message.type === 'speed-boost-started') { speedBoostUntil = message.speedBoostUntil; speedBoostKind = 'ability'; }
    if (message.type === 'eliminated') { healingUntil = 0; gameStatus.textContent = 'ELIMINATED'; }
    if (message.type === 'joined') { myId = message.id; roomCode = message.room; history.replaceState(null, '', `/?room=${encodeURIComponent(roomCode)}`); document.querySelector('#room-label').textContent = roomCode; }
    if (message.type === 'room') { const localPlayer = players.find(player => player.id === myId), serverPlayer = message.players.find(player => player.id === myId); maze = message.maze; movableWalls = message.movableWalls || []; hostId = message.hostId; players = message.players; if (localPlayer && serverPlayer && Math.hypot(localPlayer.x - serverPlayer.x, localPlayer.y - serverPlayer.y) < 0.5) { serverPlayer.x = localPlayer.x; serverPlayer.y = localPlayer.y; } draw(); updatePlayers(); }
  };
  socket.onerror = () => { landing.hidden = false; view.hidden = true; error.textContent = 'Could not connect. Is the server running?'; };
});

function returnToLobby() { clearTimeout(resultTimer); if (socket?.readyState === WebSocket.OPEN && myId) socket.send(JSON.stringify({ type: 'leave' })); socket?.close(); socket = null; view.hidden = true; landing.hidden = false; gameResult.hidden = true; modeButtons.hidden = false; form.hidden = true; document.querySelector('#form-topline').hidden = true; document.querySelector('#room').value = ''; document.querySelector('#name').value = ''; error.textContent = ''; movableWalls = []; players = []; hostId = null; roomCode = ''; myId = null; maze = null; gameEndsAt = 0; countdownEnd = 0; spectateTargetId = null; }
document.querySelector('#leave').onclick = () => { qrModal.hidden = true; returnToLobby(); };
document.querySelector('#copy-room').onclick = async () => { await navigator.clipboard?.writeText(roomCode); document.querySelector('#copy-room').textContent = 'COPIED'; setTimeout(() => document.querySelector('#copy-room').textContent = 'COPY', 1300); };
startButton.addEventListener('click', () => { if (players.length >= 2 && myId === hostId && socket?.readyState === 1) socket.send(JSON.stringify({ type: 'start-game' })); });
document.querySelector('#players').addEventListener('click', event => { const button = event.target.closest('[data-kick]'); if (button && socket?.readyState === 1) socket.send(JSON.stringify({ type: 'kick', playerId: button.dataset.kick })); });
addEventListener('keydown', event => { if (event.target.matches('input, textarea, [contenteditable="true"]')) return; if (isMobilePortrait()) { event.preventDefault(); return; } const key = event.key.toLowerCase(), wasDown = keys[key]; keys[key] = true; if (key === ' ') { event.preventDefault(); const me = players.find(player => player.id === myId); if (!wasDown && me?.role === 'hunter' && me.alive && Date.now() >= phaseCooldownUntil && socket?.readyState === 1) socket.send(JSON.stringify({ type: 'phase', dx: lastDirection.x, dy: lastDirection.y })); if (!wasDown && me?.role === 'runner' && me.alive && me.healAvailable && gameEndsAt && socket?.readyState === 1) { const healing = healingRequested || healingUntil > Date.now(); healingRequested = !healing; if (healing) { healingUntil = 0; socket.send(JSON.stringify({ type: 'heal-cancel' })); } else { healingRequested = true; socket.send(JSON.stringify({ type: 'heal-start' })); } } } if (!wasDown && key === 'e' && socket?.readyState === 1 && gameEndsAt) { event.preventDefault(); interactWithWall(); socket.send(JSON.stringify({ type: 'interact', dx: lastDirection.x, dy: lastDirection.y })); } if (['arrowup','arrowdown','arrowleft','arrowright'].includes(key)) event.preventDefault(); });
addEventListener('keyup', event => { keys[event.key.toLowerCase()] = false; });
addEventListener('keydown', event => { if (event.key === ' ' && !event.repeat && players.find(player => player.id === myId)?.speedAbilityAvailable) { event.preventDefault(); triggerAbility(); } });
const joystick = touchControls.querySelector('.joystick'), joystickKnob = touchControls.querySelector('.joystick-knob'), abilityButton = touchControls.querySelector('.touch-ability'), interactButton = touchControls.querySelector('.touch-action');
let joystickPointerId = null;
function clearJoystick() { keys.w = false; keys.a = false; keys.s = false; keys.d = false; joystickKnob.style.transform = 'translate(-50%, -50%)'; }
function updateJoystick(event) {
  const bounds = joystick.getBoundingClientRect(), radius = bounds.width * .36;
  let dx = event.clientX - (bounds.left + bounds.width / 2), dy = event.clientY - (bounds.top + bounds.height / 2);
  const distance = Math.hypot(dx, dy), scale = distance > radius ? radius / distance : 1;
  dx *= scale; dy *= scale;
  joystickKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  const deadZone = 10;
  keys.w = dy < -deadZone; keys.a = dx < -deadZone; keys.s = dy > deadZone; keys.d = dx > deadZone;
}
joystick.addEventListener('pointerdown', event => { event.preventDefault(); joystickPointerId = event.pointerId; joystick.setPointerCapture?.(event.pointerId); updateJoystick(event); });
joystick.addEventListener('pointermove', event => { if (event.pointerId === joystickPointerId) { event.preventDefault(); updateJoystick(event); } });
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => joystick.addEventListener(type, event => { if (event.pointerId === joystickPointerId) { joystickPointerId = null; clearJoystick(); } }));
interactButton.addEventListener('pointerdown', event => { event.preventDefault(); interactButton.setPointerCapture?.(event.pointerId); triggerInteract(); interactButton.classList.add('pressed'); });
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => interactButton.addEventListener(type, event => { event.preventDefault(); interactButton.classList.remove('pressed'); }));
abilityButton.addEventListener('pointerdown', event => { event.preventDefault(); abilityButton.setPointerCapture?.(event.pointerId); triggerAbility(); abilityButton.classList.add('pressed'); });
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => abilityButton.addEventListener(type, event => { event.preventDefault(); abilityButton.classList.remove('pressed'); }));

function updateSpectatorStatus() {
  const me = players.find(player => player.id === myId);
  if (me?.role !== 'spectator') return;
  const target = players.find(player => player.id === spectateTargetId && player.role !== 'spectator' && player.alive);
  if (!target) spectateTargetId = null;
  gameStatus.textContent = target ? `FOLLOWING ${target.name}` : 'SPECTATING MAP';
}
function updatePlayers() {
  document.querySelector('#count').textContent = players.length.toString().padStart(2, '0');
  const me = players.find(player => player.id === myId), amHost = myId === hostId;
  canvas.classList.toggle('spectator-canvas', me?.role === 'spectator');
  if (me && me.hits > lastHits) { speedBoostUntil = Date.now() + 3000; lastHits = me.hits; }
  startButton.hidden = !amHost; qrButton.hidden = !amHost; startButton.disabled = players.length < 2 || Boolean(countdownEnd || gameEndsAt || !gameResult.hidden); startButton.textContent = players.length < 2 ? 'WAITING FOR PLAYERS' : 'START GAME';
  if (me?.role === 'hunter') { abilityStatus.hidden = false; abilityStatus.textContent = Date.now() < phaseCooldownUntil ? `PHASE ${Math.ceil((phaseCooldownUntil - Date.now()) / 1000)}s` : 'SPACE / PHASE READY'; } else if (me?.role === 'runner') { abilityStatus.hidden = false; abilityStatus.textContent = me.speedAbilityAvailable ? 'SPACE / SPEED' : me.hits > 0 && me.healAvailable ? 'SPACE / HEAL' : me.hits > 0 ? 'HEAL USED' : 'FULL HEALTH'; } else abilityStatus.hidden = true;
  if (me?.role === 'runner') { healthStatus.hidden = false; healthStatus.textContent = `HEALTH ${Math.max(0, 3 - (me.hits || 0))}/3`; } else healthStatus.hidden = true;
  if (me?.role === 'spectator') updateSpectatorStatus(); else if (me && !me.alive) gameStatus.textContent = 'ELIMINATED';
  document.querySelector('#players').innerHTML = players.map((player, index) => `<div class="player"><i class="player-dot" style="color:${player.color || colors[index % colors.length]}"></i><span class="player-name">${escapeHtml(player.name)}</span>${player.role === 'hunter' ? '<span class="hunter-badge">HUNTER</span>' : ''}${player.role === 'spectator' ? '<span class="dead-badge">SPECTATOR</span>' : ''}${player.id === hostId ? '<span class="host-badge">HOST</span>' : ''}${!player.alive && player.role !== 'spectator' ? '<span class="dead-badge">OUT</span>' : ''}${player.hits ? `<span class="hit-count">${player.hits}/3</span>` : ''}${player.id === myId ? '<span class="you">YOU</span>' : ''}${amHost && player.id !== myId ? `<button class="kick-button" data-kick="${player.id}">KICK</button>` : ''}</div>`).join('');
}
function escapeHtml(value) { return value.replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[character])); }
function canMove(x, y) { const r = .28, checks = [[x-r,y-r],[x+r,y-r],[x-r,y+r],[x+r,y+r]]; return checks.every(([a,b]) => maze[Math.floor(b)]?.[Math.floor(a)] === 0); }
function interactWithWall() { const me = players.find(player => player.id === myId); if (!me) return; let wall = null; for (let distance = 1; distance < Math.max(maze[0].length, maze.length); distance++) { const x = Math.floor(me.x + lastDirection.x * distance), y = Math.floor(me.y + lastDirection.y * distance); const cell = maze[y]?.[x]; if (cell === undefined || cell === 1) { wall = movableWalls.find(candidate => Math.floor(candidate.x) === x && Math.floor(candidate.y) === y); break; } } if (!wall) return; const directions = [[-lastDirection.y, lastDirection.x], [lastDirection.y, -lastDirection.x], [lastDirection.x, lastDirection.y], [-lastDirection.x, -lastDirection.y]]; let nextX, nextY; for (const [dx, dy] of directions) { if (!dx && !dy) continue; const candidateX = wall.x + dx, candidateY = wall.y + dy; if (maze[Math.floor(candidateY)]?.[Math.floor(candidateX)] === 0) { nextX = candidateX; nextY = candidateY; break; } } if (nextX === undefined) return; maze[Math.floor(wall.y)][Math.floor(wall.x)] = 0; maze[Math.floor(nextY)][Math.floor(nextX)] = 1; wall.x = nextX; wall.y = nextY; }
function triggerInteract() { if (isMobilePortrait() || socket?.readyState !== 1 || !gameEndsAt) return; interactWithWall(); socket.send(JSON.stringify({ type: 'interact', dx: lastDirection.x, dy: lastDirection.y })); }
function triggerAbility() {
  if (isMobilePortrait() || socket?.readyState !== 1) return;
  const me = players.find(player => player.id === myId);
  if (!me?.alive) return;
  if (me.role === 'hunter' && Date.now() >= phaseCooldownUntil) socket.send(JSON.stringify({ type: 'phase', dx: lastDirection.x, dy: lastDirection.y }));
  if (me.role === 'runner' && me.speedAbilityAvailable && gameEndsAt) { socket.send(JSON.stringify({ type: 'speed-boost' })); return; }
  if (me.role === 'runner' && me.healAvailable && gameEndsAt) {
    const healing = healingRequested || healingUntil > Date.now();
    healingRequested = !healing;
    if (healing) { healingUntil = 0; socket.send(JSON.stringify({ type: 'heal-cancel' })); }
    else { healingRequested = true; socket.send(JSON.stringify({ type: 'heal-start' })); }
  }
}
function hasLineOfSight(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const steps = Math.ceil(distance / 0.08);
  for (let step = 1; step < steps; step++) {
    const progress = step / steps;
    const x = from.x + dx * progress, y = from.y + dy * progress;
    if (maze[Math.floor(y)]?.[Math.floor(x)] !== 0) return false;
  }
  return true;
}
function formatTime(milliseconds) { const seconds = Math.floor(milliseconds / 1000); return `${String(Math.floor(seconds / 60)).padStart(2,'0')}:${String(seconds % 60).padStart(2,'0')}`; }
function updateHealMeter() { const remaining = healingUntil - Date.now(), active = remaining > 0; healMeter.hidden = !active; if (active) healMeterFill.style.width = `${Math.min(100, Math.max(0, (1 - remaining / 5000) * 100))}%`; }

function tick(time) {
  if (countdownEnd) { const left = Math.max(0, countdownEnd - Date.now()); gameStatus.textContent = left ? `STARTING ${Math.ceil(left / 1000)}` : 'STARTING…'; }
  if (gameEndsAt) gameStatus.textContent = `TIME ${formatTime(Math.max(0, gameEndsAt - Date.now()))}`;
  const me = players.find(player => player.id === myId);
  gameStatus.classList.toggle('timer-active', Boolean(countdownEnd || gameEndsAt));
  if (me?.role === 'spectator') updateSpectatorStatus();
  if (me && me.hits > lastHits) { speedBoostUntil = Date.now() + 3000; lastHits = me.hits; }
  if (me?.role === 'hunter' && me.alive) abilityStatus.textContent = Date.now() < phaseCooldownUntil ? `PHASE ${Math.ceil((phaseCooldownUntil - Date.now()) / 1000)}s` : 'SPACE / PHASE READY';
  if (me?.role === 'runner' && me.alive) abilityStatus.textContent = healNoticeUntil > Date.now() ? 'HEALED +1' : speedBoostKind === 'ability' && speedBoostUntil > Date.now() ? `SPEED ${Math.ceil((speedBoostUntil - Date.now()) / 1000)}s` : healingUntil > Date.now() ? `HEALING ${Math.ceil((healingUntil - Date.now()) / 1000)}s` : me.speedAbilityAvailable ? 'SPACE / SPEED' : me.hits > 0 && me.healAvailable ? 'SPACE / HEAL' : me.hits > 0 ? 'HEAL USED' : 'FULL HEALTH';
  updateHealMeter();
  const movementAllowed = !isMobilePortrait() && !countdownEnd && (!gameEndsAt || Date.now() < gameEndsAt) && gameResult.hidden;
  if (me && me.alive && maze && movementAllowed) {
    let dx = 0, dy = 0; if (keys.w || keys.arrowup) dy -= 1; if (keys.s || keys.arrowdown) dy += 1; if (keys.a || keys.arrowleft) dx -= 1; if (keys.d || keys.arrowright) dx += 1;
    if (dx || dy) { const length = Math.hypot(dx, dy); dx /= length; dy /= length; lastDirection = { x: Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 0, y: Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0 }; const speed = Date.now() < speedBoostUntil ? (speedBoostKind === 'ability' ? .09 : .12) : .075, nx = me.x + dx * speed, ny = me.y + dy * speed; if (canMove(nx, me.y)) me.x = nx; if (canMove(me.x, ny)) me.y = ny; if (socket?.readyState === 1 && time - lastSent > 70) { socket.send(JSON.stringify({ type:'move', x:me.x, y:me.y })); lastSent = time; } }
    draw();
  }
  requestAnimationFrame(tick);
}

function draw() {
  resizeCamera();
  if (!maze) return;
  const me = players.find(player => player.id === myId);
  const spectator = me?.role === 'spectator';
  const target = spectator ? players.find(player => player.id === spectateTargetId && player.role !== 'spectator' && player.alive) : me;
  if (spectator && !target) spectateTargetId = null;
  const fullMap = spectator && !target;
  const sizeX = fullMap ? camera.width / maze[0].length : Math.min(96, Math.max(24, camera.width / 14 * PLAYER_ZOOM));
  const sizeY = fullMap ? camera.height / maze.length : Math.min(96, Math.max(24, camera.height / 10 * PLAYER_ZOOM));
  const mapWidth = maze[0].length * sizeX, mapHeight = maze.length * sizeY;
  const cameraX = fullMap ? -(camera.width - mapWidth) / 2 : target ? mapWidth <= camera.width ? -(camera.width - mapWidth) / 2 : Math.min(Math.max(target.x * sizeX - camera.width / 2, 0), mapWidth - camera.width) : 0;
  const cameraY = fullMap ? -(camera.height - mapHeight) / 2 : target ? mapHeight <= camera.height ? -(camera.height - mapHeight) / 2 : Math.min(Math.max(target.y * sizeY - camera.height / 2, 0), mapHeight - camera.height) : 0;
  renderCamera = { x: cameraX, y: cameraY, sizeX, sizeY, fullMap };
  const visionActive = Boolean(me && me.role !== 'spectator' && gameEndsAt);
  // Active players follow their own position; follow cameras clamp to the maze
  // edges so empty space never opens between the HUD and the maze.
  const toScreenX = worldX => worldX * sizeX - cameraX;
  const toScreenY = worldY => worldY * sizeY - cameraY;

  ctx.save();
  ctx.clearRect(0, 0, camera.width, camera.height);
  ctx.fillStyle = '#0d1d17';
  ctx.fillRect(0, 0, camera.width, camera.height);
  ctx.beginPath();
  ctx.rect(0, 0, camera.width, camera.height);
  ctx.clip();
  maze.forEach((row,y) => row.forEach((cell,x) => {
    const screenX = toScreenX(x), screenY = toScreenY(y);
    ctx.fillStyle = cell ? '#28483a' : '#183127';
    ctx.fillRect(screenX, screenY, sizeX, sizeY);
    if (cell) { ctx.fillStyle = '#315441'; ctx.fillRect(screenX + 3, screenY + 3, sizeX - 6, sizeY - 6); }
  }));
  movableWalls.forEach(wall => {
    const x = toScreenX(wall.x), y = toScreenY(wall.y);
    const wallWidth = Math.min(sizeX, sizeY) * .88, wallHeight = Math.min(sizeX, sizeY) * .88;
    ctx.fillStyle = '#315441'; ctx.fillRect(x - wallWidth / 2, y - wallHeight / 2, wallWidth, wallHeight);
    ctx.strokeStyle = '#547c60'; ctx.lineWidth = 2; ctx.strokeRect(x - wallWidth * .43, y - wallHeight * .43, wallWidth * .86, wallHeight * .86);
  });
  players.forEach(player => {
    if (player.role === 'spectator') return;
    if (visionActive && player.id !== myId && !hasLineOfSight(me, player)) return;
    const x = toScreenX(player.x), y = toScreenY(player.y);
    const previous = playerMotion.get(player.id) || { x: player.x, y: player.y, facingX: 1, facingY: 0 };
    const movementX = player.x - previous.x, movementY = player.y - previous.y;
    const moving = Math.hypot(movementX, movementY) > .001;
    const directionX = player.id === myId ? lastDirection.x : movementX;
    const directionY = player.id === myId ? lastDirection.y : movementY;
    let facingX = previous.facingX, facingY = previous.facingY;
    if (Math.abs(directionY) > Math.abs(directionX) && Math.abs(directionY) > 0) { facingX = 0; facingY = Math.sign(directionY); }
    else if (Math.abs(directionX) > 0) { facingX = Math.sign(directionX); facingY = 0; }
    const verticalFacing = facingY !== 0;
    const walkCycle = moving ? Math.sin(performance.now() / 85) : 0;
    const bob = moving ? Math.abs(walkCycle) * 1.5 : 0;
    // Keep the avatar at the desktop visual size on compact mobile viewports.
    const avatarScale = Math.max(1, Math.min(sizeX, sizeY) / 48);
    playerMotion.set(player.id, { x: player.x, y: player.y, facingX, facingY });
    ctx.globalAlpha = player.alive ? 1 : .08;
    ctx.save(); ctx.translate(x, y - bob); ctx.scale(verticalFacing ? avatarScale : facingX * avatarScale, avatarScale);
    ctx.fillStyle='#0d1d17'; ctx.beginPath(); ctx.ellipse(-5, 10 + walkCycle * 2, 4, 2.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(5, 10 - walkCycle * 2, 4, 2.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 0, 11, 10, 0, 0, Math.PI * 2); ctx.fillStyle=player.color; ctx.shadowColor=player.color; ctx.shadowBlur=mobileCanvas() ? 0 : player.id===myId?18:6; ctx.fill();
    ctx.shadowBlur=0; ctx.fillStyle='#16251f';
    if (verticalFacing) {
      const eyeY = facingY > 0 ? 3 : -3;
      ctx.beginPath(); ctx.arc(-4, eyeY, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(4, eyeY, 2.2, 0, Math.PI * 2); ctx.fill();
      if (player.role === 'hunter') { ctx.strokeStyle='#401b1b'; ctx.lineWidth=2.2; ctx.lineCap='round'; ctx.beginPath(); ctx.moveTo(-7, eyeY - 4); ctx.lineTo(-2, eyeY - 2); ctx.moveTo(2, eyeY - 2); ctx.lineTo(7, eyeY - 4); ctx.stroke(); }
    } else {
      ctx.beginPath(); ctx.arc(4, -3, 2.5, 0, Math.PI * 2); ctx.fill();
      if (player.role === 'hunter') { ctx.strokeStyle='#401b1b'; ctx.lineWidth=2.2; ctx.lineCap='round'; ctx.beginPath(); ctx.moveTo(1, -7); ctx.lineTo(8, -5); ctx.stroke(); }
    }
    ctx.restore();
    ctx.font='10px DM Mono'; ctx.fillStyle='#dce8d0'; ctx.fillText(player.name,x-ctx.measureText(player.name).width/2,y-18-bob); ctx.globalAlpha=1;
  });
  ctx.restore();
}
requestAnimationFrame(tick);
