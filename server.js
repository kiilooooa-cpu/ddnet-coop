const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  pingInterval: 5000,
  pingTimeout: 10000
});

app.use(express.static(path.join(__dirname, 'public')));

const TILE_SIZE = 40;
const PLAYER_RADIUS = 17;

// Точные константы DDNet (60 тиков в секунду)
const PHYS = {
  GRAVITY: 1750,
  MAX_SPEED_GROUND: 460,
  MAX_SPEED_AIR: 340,
  ACCEL_GROUND: 5200,
  ACCEL_AIR: 2600,
  FRICTION_GROUND: 0.62, // Резкая остановка на земле без скольжения
  FRICTION_AIR: 0.96,
  JUMP_IMPULSE: -650,
  DOUBLE_JUMP_IMPULSE: -600,
  HOOK_SPEED: 2250,
  HOOK_MAX_LEN: 430,
  HOOK_PULL_ACCEL: 2700,
  HOOK_PLAYER_PULL: 2200,
  HOOK_DAMPING: 0.92,
  HAMMER_RANGE: 95,
  HAMMER_FORCE_X: 680,
  HAMMER_FORCE_Y: -540,
  GUN_SPEED: 1450,
  GUN_LIFE: 1.4
};

// Тайлы: 0=пусто, 1=земля/трава, 2=лед(Freeze), 3=разморозка(Unfreeze), 4=нехукаемая стена(Unhookable), 5=финиш(Finish)
function createBlankGrid(cols, rows) {
  return Array.from({ length: rows }, () => Array(cols).fill(0));
}

function generateMap(lengthMode = 'medium', diffMode = 'normal') {
  const rows = 24;
  const sectionCounts = { short: 4, medium: 7, long: 11 };
  const numSections = sectionCounts[lengthMode] || 7;
  const sectionWidth = 24;
  const cols = 14 + numSections * sectionWidth + 14;

  const grid = createBlankGrid(cols, rows);
  const signs = [];

  // Внешний периметр карты (потолок и левая/правая границы)
  for (let c = 0; c < cols; c++) {
    grid[0][c] = 1;
    grid[1][c] = 1;
  }
  for (let r = 0; r < rows; r++) {
    grid[r][0] = 1;
    grid[r][1] = 1;
    grid[r][cols - 1] = 1;
    grid[r][cols - 2] = 1;
  }

  // Стартовая зона (колонки 2..13)
  for (let c = 2; c < 14; c++) {
    for (let r = 17; r < rows; r++) grid[r][c] = 1;
  }
  signs.push({ x: 5 * TILE_SIZE, y: 17 * TILE_SIZE, text: 'START ->' });

  const poolEasy = ['hook_swing', 'double_jump_gap', 'coop_pull_basic', 'hammer_unfreeze_easy'];
  const poolNormal = ['hook_swing', 'coop_pull_freeze', 'hammer_unfreeze_boost', 'unhookable_arch', 'air_hook_duo'];
  const poolHard = ['coop_pull_freeze', 'hammer_unfreeze_boost', 'unhookable_arch', 'air_hook_duo', 'freeze_canyon'];

  const pool = diffMode === 'easy' ? poolEasy : (diffMode === 'hard' ? poolHard : poolNormal);

  let curX = 14;
  for (let s = 0; s < numSections; s++) {
    const type = pool[Math.floor(Math.random() * pool.length)];
    buildSection(grid, signs, curX, sectionWidth, rows, type, diffMode);
    curX += sectionWidth;
  }

  // Финишная зона
  for (let c = curX; c < cols - 2; c++) {
    for (let r = 17; r < rows; r++) grid[r][c] = 1;
  }
  for (let r = 12; r <= 16; r++) {
    grid[r][curX + 6] = 5;
  }
  signs.push({ x: (curX + 3) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'FINISH!' });

  return {
    cols,
    rows,
    tileSize: TILE_SIZE,
    grid,
    signs,
    lengthMode,
    diffMode,
    spawn: { x: 4 * TILE_SIZE + 20, y: 15 * TILE_SIZE }
  };
}

function buildSection(grid, signs, startX, w, rows, type, diffMode) {
  const endX = startX + w;

  if (type === 'hook_swing') {
    // Входная и выходная площадки (открытые проходы!)
    for (let c = startX; c < startX + 5; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    for (let c = endX - 5; c < endX; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Потолочные блоки для раскачки на хуке над пропастью
    for (let c = startX + 7; c < startX + 11; c++) {
      grid[7][c] = 1;
      grid[8][c] = 1;
    }
    for (let c = startX + 14; c < startX + 18; c++) {
      grid[6][c] = 1;
      grid[7][c] = 1;
    }
    if (diffMode === 'easy') {
      // Островок страховки посередине
      for (let c = startX + 11; c < startX + 14; c++) grid[19][c] = 1;
    }
    signs.push({ x: (startX + 3) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'HOOK UP (ПКМ)' });
  } else if (type === 'double_jump_gap') {
    for (let c = startX; c < startX + 5; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Ступенька вверх
    for (let c = startX + 9; c < startX + 14; c++) {
      for (let r = 14; r < rows; r++) grid[r][c] = 1;
    }
    // Выходная площадка
    for (let c = endX - 6; c < endX; c++) {
      for (let r = 16; r < rows; r++) grid[r][c] = 1;
    }
    signs.push({ x: (startX + 3) * TILE_SIZE, y: 17 * TILE_SIZE, text: '2x JUMP' });
  } else if (type === 'coop_pull_basic' || type === 'coop_pull_freeze') {
    // Пол с зоной заморозки (или ямой) посередине
    for (let c = startX; c < startX + 6; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    for (let c = startX + 6; c < endX - 6; c++) {
      for (let r = 18; r < rows; r++) grid[r][c] = 1;
      grid[17][c] = type === 'coop_pull_freeze' ? 2 : 0;
    }
    for (let c = endX - 6; c < endX; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Верхняя хукаемая балка только с одной стороны, чтобы первый перелетел и подтянул второго хуком
    for (let c = startX + 6; c < startX + 10; c++) {
      grid[8][c] = 1;
      grid[9][c] = 1;
    }
    for (let c = startX + 10; c < endX - 6; c++) {
      grid[8][c] = 4; // Нехукаемый потолок дальше — нужен хук за напарника!
      grid[9][c] = 4;
    }
    signs.push({ x: (startX + 4) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'HOOK FRIEND!' });
  } else if (type === 'hammer_unfreeze_easy' || type === 'hammer_unfreeze_boost') {
    // Секция с заморозкой и разморозкой молотом (ЛКМ)
    for (let c = startX; c < endX; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Островки заморозки на полу
    for (let c = startX + 6; c < startX + 10; c++) grid[16][c] = 2;
    for (let c = startX + 14; c < startX + 18; c++) grid[16][c] = 2;
    // Верхний блок для перелёта первого игрока
    for (let c = startX + 10; c < startX + 14; c++) {
      grid[9][c] = 1;
      grid[10][c] = 1;
    }
    signs.push({ x: (startX + 4) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'HAMMER (ЛКМ)' });
  } else if (type === 'unhookable_arch') {
    // Нехукаемая арка, через которую напарник перекидывает хуком или молотом
    for (let c = startX; c < endX; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Нехукаемая стенка высотой 4 тайла (можно перепрыгнуть двойным прыжком или подсадить)
    for (let r = 13; r <= 16; r++) {
      grid[r][startX + 11] = 4;
      grid[r][startX + 12] = 4;
    }
    grid[16][startX + 9] = 2;
    grid[16][startX + 10] = 2;
    signs.push({ x: (startX + 6) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'COOP BOOST!' });
  } else {
    // air_hook_duo / freeze_canyon
    for (let c = startX; c < startX + 5; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    for (let c = endX - 5; c < endX; c++) {
      for (let r = 17; r < rows; r++) grid[r][c] = 1;
    }
    // Потолок с чередованием хукаемых и нехукаемых блоков
    for (let c = startX + 6; c < startX + 9; c++) grid[8][c] = 1;
    for (let c = startX + 9; c < startX + 15; c++) grid[8][c] = 4;
    for (let c = startX + 15; c < startX + 18; c++) grid[8][c] = 1;
    signs.push({ x: (startX + 3) * TILE_SIZE, y: 17 * TILE_SIZE, text: 'TEAM HOOK' });
  }
}

let currentMap = generateMap('medium', 'normal');
const players = {};
const bullets = [];
let activeVote = null;

function getTileAt(px, py) {
  const c = Math.floor(px / TILE_SIZE);
  const r = Math.floor(py / TILE_SIZE);
  if (r < 0 || r >= currentMap.rows || c < 0 || c >= currentMap.cols) return 1;
  return currentMap.grid[r][c];
}

function isSolid(tile) {
  return tile === 1 || tile === 4;
}

function raycastWall(x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist / 6));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    const tile = getTileAt(x, y);
    if (tile === 1) return { hit: true, type: 'wall', x, y };
    if (tile === 4) return { hit: true, type: 'unhookable', x, y };
  }
  return { hit: false };
}

function createPlayer(id) {
  return {
    id,
    name: 'Tee-' + id.slice(0, 4),
    x: currentMap.spawn.x + (Math.random() - 0.5) * 40,
    y: currentMap.spawn.y,
    vx: 0,
    vy: 0,
    grounded: false,
    jumpsLeft: 2,
    freezeTimer: 0,
    finished: false,
    weapon: 'hammer', // 'hammer' | 'gun'
    skin: { preset: 'default', bodyColor: '#56c242', feetColor: '#3a8c2a', eyes: 'normal', customDataUrl: null },
    emote: null,
    emoteTimer: 0,
    aimAngle: 0,
    hook: {
      state: 'idle', // idle | flying | hooked_wall | hooked_player
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      targetId: null,
      length: 0
    },
    input: { left: false, right: false }
  };
}

function respawnPlayer(p) {
  p.x = currentMap.spawn.x + (Math.random() - 0.5) * 30;
  p.y = currentMap.spawn.y;
  p.vx = 0;
  p.vy = 0;
  p.freezeTimer = 0;
  p.finished = false;
  p.jumpsLeft = 2;
  p.hook.state = 'idle';
  p.hook.targetId = null;
}

function checkTileEffects(p) {
  const checkPts = [
    [p.x, p.y],
    [p.x - PLAYER_RADIUS + 3, p.y],
    [p.x + PLAYER_RADIUS - 3, p.y],
    [p.x, p.y - PLAYER_RADIUS + 3],
    [p.x, p.y + PLAYER_RADIUS - 2]
  ];
  for (const [cx, cy] of checkPts) {
    const t = getTileAt(cx, cy);
    if (t === 2 && p.freezeTimer <= 0) {
      p.freezeTimer = 3.0;
      p.hook.state = 'idle';
      p.hook.targetId = null;
      io.emit('fx', { type: 'freeze', x: p.x, y: p.y });
    } else if (t === 3 && p.freezeTimer > 0) {
      p.freezeTimer = 0;
      io.emit('fx', { type: 'unfreeze', x: p.x, y: p.y });
    } else if (t === 5 && !p.finished) {
      p.finished = true;
      io.emit('fx', { type: 'finish', x: p.x, y: p.y, name: p.name });
    }
  }
}

function resolveCollisions(p) {
  p.grounded = false;
  // Горизонталь
  const minR = Math.floor((p.y - PLAYER_RADIUS + 3) / TILE_SIZE);
  const maxR = Math.floor((p.y + PLAYER_RADIUS - 3) / TILE_SIZE);
  if (p.vx > 0) {
    const rightC = Math.floor((p.x + PLAYER_RADIUS) / TILE_SIZE);
    for (let r = minR; r <= maxR; r++) {
      if (isSolid(currentMap.grid[r]?.[rightC])) {
        p.x = rightC * TILE_SIZE - PLAYER_RADIUS;
        p.vx = 0;
        break;
      }
    }
  } else if (p.vx < 0) {
    const leftC = Math.floor((p.x - PLAYER_RADIUS) / TILE_SIZE);
    for (let r = minR; r <= maxR; r++) {
      if (isSolid(currentMap.grid[r]?.[leftC])) {
        p.x = (leftC + 1) * TILE_SIZE + PLAYER_RADIUS;
        p.vx = 0;
        break;
      }
    }
  }

  // Вертикаль
  const minC = Math.floor((p.x - PLAYER_RADIUS + 3) / TILE_SIZE);
  const maxC = Math.floor((p.x + PLAYER_RADIUS - 3) / TILE_SIZE);
  if (p.vy >= 0) {
    const botR = Math.floor((p.y + PLAYER_RADIUS) / TILE_SIZE);
    for (let c = minC; c <= maxC; c++) {
      if (isSolid(currentMap.grid[botR]?.[c])) {
        p.y = botR * TILE_SIZE - PLAYER_RADIUS;
        p.vy = 0;
        p.grounded = true;
        p.jumpsLeft = 2;
        break;
      }
    }
  } else if (p.vy < 0) {
    const topR = Math.floor((p.y - PLAYER_RADIUS) / TILE_SIZE);
    for (let c = minC; c <= maxC; c++) {
      if (isSolid(currentMap.grid[topR]?.[c])) {
        p.y = (topR + 1) * TILE_SIZE + PLAYER_RADIUS;
        p.vy = 0;
        break;
      }
    }
  }
}

function handleAttack(p, angle) {
  if (p.freezeTimer > 0) return;
  p.aimAngle = angle;

  if (p.weapon === 'hammer') {
    const hx = p.x + Math.cos(angle) * 32;
    const hy = p.y + Math.sin(angle) * 32;
    io.emit('fx', { type: 'hammer', x: hx, y: hy, angle, ownerId: p.id });

    // Проверяем удар по другим колобкам (разморозка + импульс DDNet)
    for (const otherId in players) {
      if (otherId === p.id) continue;
      const other = players[otherId];
      const dist = Math.hypot(other.x - hx, other.y - hy);
      if (dist <= PHYS.HAMMER_RANGE) {
        if (other.freezeTimer > 0) {
          other.freezeTimer = 0;
          io.emit('fx', { type: 'unfreeze', x: other.x, y: other.y });
        }
        const dirX = Math.cos(angle);
        const dirY = Math.sin(angle);
        other.vx = dirX * PHYS.HAMMER_FORCE_X;
        other.vy = Math.min(dirY * 600 - 220, PHYS.HAMMER_FORCE_Y);
        other.grounded = false;
      }
    }
  } else if (p.weapon === 'gun') {
    const bx = p.x + Math.cos(angle) * 24;
    const by = p.y + Math.sin(angle) * 24;
    bullets.push({
      x: bx,
      y: by,
      vx: Math.cos(angle) * PHYS.GUN_SPEED,
      vy: Math.sin(angle) * PHYS.GUN_SPEED,
      life: PHYS.GUN_LIFE,
      ownerId: p.id
    });
    io.emit('fx', { type: 'gun_shot', x: bx, y: by, angle, ownerId: p.id });
  }
}

function handleJump(p) {
  if (p.freezeTimer > 0) return;
  if (p.grounded) {
    p.vy = PHYS.JUMP_IMPULSE;
    p.grounded = false;
    p.jumpsLeft = 1;
    io.emit('fx', { type: 'jump', x: p.x, y: p.y + PLAYER_RADIUS });
  } else if (p.jumpsLeft > 0) {
    p.vy = PHYS.DOUBLE_JUMP_IMPULSE;
    p.jumpsLeft--;
    io.emit('fx', { type: 'double_jump', x: p.x, y: p.y + PLAYER_RADIUS });
  }
}

io.on('connection', (socket) => {
  const player = createPlayer(socket.id);
  players[socket.id] = player;

  socket.emit('init', {
    id: socket.id,
    map: currentMap,
    phys: PHYS,
    players,
    vote: activeVote
  });
  socket.broadcast.emit('playerJoined', player);

  // Непрерывное движение (влево/вправо и угол прицела)
  socket.on('moveState', (data) => {
    const p = players[socket.id];
    if (!p) return;
    p.input.left = !!data.left;
    p.input.right = !!data.right;
    if (typeof data.aimAngle === 'number') p.aimAngle = data.aimAngle;
  });

  // Одиночный прыжок (без автозажатия)
  socket.on('jumpOnce', () => {
    const p = players[socket.id];
    if (p) handleJump(p);
  });

  // Одиночный выстрел/удар оружием на ЛКМ (без автозажатия)
  socket.on('attackOnce', (angle) => {
    const p = players[socket.id];
    if (p) handleAttack(p, typeof angle === 'number' ? angle : p.aimAngle);
  });

  // Хук на ПКМ
  socket.on('hookAction', (data) => {
    const p = players[socket.id];
    if (!p || p.freezeTimer > 0) return;
    if (data.active) {
      if (p.hook.state === 'idle') {
        const ang = typeof data.angle === 'number' ? data.angle : p.aimAngle;
        p.aimAngle = ang;
        p.hook.state = 'flying';
        p.hook.x = p.x;
        p.hook.y = p.y;
        p.hook.vx = Math.cos(ang) * PHYS.HOOK_SPEED;
        p.hook.vy = Math.sin(ang) * PHYS.HOOK_SPEED;
        p.hook.targetId = null;
      }
    } else {
      p.hook.state = 'idle';
      p.hook.targetId = null;
    }
  });

  socket.on('selectWeapon', (w) => {
    const p = players[socket.id];
    if (p && (w === 'hammer' || w === 'gun')) p.weapon = w;
  });

  socket.on('respawn', () => {
    const p = players[socket.id];
    if (p) respawnPlayer(p);
  });

  socket.on('updateProfile', (data) => {
    const p = players[socket.id];
    if (!p) return;
    if (typeof data.name === 'string' && data.name.trim()) {
      p.name = data.name.trim().slice(0, 16);
    }
    if (data.skin && typeof data.skin === 'object') {
      p.skin = {
        preset: data.skin.preset || 'default',
        bodyColor: data.skin.bodyColor || '#56c242',
        feetColor: data.skin.feetColor || '#3a8c2a',
        eyes: data.skin.eyes || 'normal',
        customDataUrl: typeof data.skin.customDataUrl === 'string' && data.skin.customDataUrl.length < 350000
          ? data.skin.customDataUrl
          : null
      };
    }
    io.emit('profileUpdated', { id: p.id, name: p.name, skin: p.skin });
  });

  socket.on('emote', (emoteName) => {
    const p = players[socket.id];
    if (!p) return;
    p.emote = emoteName;
    p.emoteTimer = 2.5;
  });

  // Голосование за новую карту
  socket.on('proposeMap', (opts) => {
    const p = players[socket.id];
    if (!p || activeVote) return;
    const lengthMode = ['short', 'medium', 'long'].includes(opts?.lengthMode) ? opts.lengthMode : 'medium';
    const diffMode = ['easy', 'normal', 'hard'].includes(opts?.diffMode) ? opts.diffMode : 'normal';

    const totalPlayers = Object.keys(players).length;
    if (totalPlayers <= 1) {
      currentMap = generateMap(lengthMode, diffMode);
      for (const id in players) respawnPlayer(players[id]);
      io.emit('mapChanged', { map: currentMap, players });
      return;
    }

    activeVote = {
      proposerName: p.name,
      lengthMode,
      diffMode,
      votes: { [socket.id]: true },
      expiresAt: Date.now() + 15000
    };
    io.emit('voteUpdate', activeVote);
  });

  socket.on('castVote', (agree) => {
    if (!activeVote) return;
    activeVote.votes[socket.id] = !!agree;
    const total = Object.keys(players).length;
    const yesCount = Object.values(activeVote.votes).filter(Boolean).length;
    const noCount = Object.values(activeVote.votes).filter(v => v === false).length;

    if (yesCount >= Math.ceil(total / 2)) {
      const { lengthMode, diffMode } = activeVote;
      activeVote = null;
      currentMap = generateMap(lengthMode, diffMode);
      for (const id in players) respawnPlayer(players[id]);
      io.emit('voteUpdate', null);
      io.emit('mapChanged', { map: currentMap, players });
    } else if (noCount > Math.floor(total / 2)) {
      activeVote = null;
      io.emit('voteUpdate', null);
    } else {
      io.emit('voteUpdate', activeVote);
    }
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    io.emit('playerLeft', socket.id);
  });
});

// Главный цикл сервера 60 FPS с саб-степами
const TICK_RATE = 60;
const DT = 1 / TICK_RATE;

setInterval(() => {
  if (activeVote && Date.now() > activeVote.expiresAt) {
    activeVote = null;
    io.emit('voteUpdate', null);
  }

  // Обновление пуль пистолета
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    b.life -= DT;
    const nx = b.x + b.vx * DT;
    const ny = b.y + b.vy * DT;
    const hit = raycastWall(b.x, b.y, nx, ny);
    if (hit.hit || b.life <= 0) {
      if (hit.hit) io.emit('fx', { type: 'bullet_hit', x: hit.x, y: hit.y });
      bullets.splice(i, 1);
    } else {
      b.x = nx;
      b.y = ny;
    }
  }

  // Физика каждого игрока
  for (const id in players) {
    const p = players[id];

    if (p.emoteTimer > 0) {
      p.emoteTimer -= DT;
      if (p.emoteTimer <= 0) p.emote = null;
    }

    if (p.freezeTimer > 0) {
      p.freezeTimer = Math.max(0, p.freezeTimer - DT);
      p.input.left = false;
      p.input.right = false;
    }

    // Движение влево/вправо и чёткое торможение на земле (без льда)
    const moveDir = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
    if (p.freezeTimer <= 0 && moveDir !== 0) {
      const accel = p.grounded ? PHYS.ACCEL_GROUND : PHYS.ACCEL_AIR;
      const maxSpd = p.grounded ? PHYS.MAX_SPEED_GROUND : PHYS.MAX_SPEED_AIR;
      p.vx += moveDir * accel * DT;
      if (Math.abs(p.vx) > maxSpd && Math.sign(p.vx) === moveDir) {
        p.vx = moveDir * maxSpd;
      }
    } else {
      if (p.grounded) {
        p.vx *= PHYS.FRICTION_GROUND;
        if (Math.abs(p.vx) < 12) p.vx = 0;
      } else {
        p.vx *= PHYS.FRICTION_AIR;
      }
    }

    // Гравитация
    p.vy += PHYS.GRAVITY * DT;
    if (p.vy > 1300) p.vy = 1300;

    // Логика крюка (хука)
    if (p.hook.state === 'flying') {
      const nx = p.hook.x + p.hook.vx * DT;
      const ny = p.hook.y + p.hook.vy * DT;

      // Проверяем захват другого колобка (увеличенный хитбокс)
      let grabbedOther = null;
      for (const otherId in players) {
        if (otherId === id) continue;
        const other = players[otherId];
        if (Math.hypot(other.x - nx, other.y - ny) <= PLAYER_RADIUS + 16) {
          grabbedOther = other;
          break;
        }
      }

      if (grabbedOther) {
        p.hook.state = 'hooked_player';
        p.hook.targetId = grabbedOther.id;
        p.hook.x = grabbedOther.x;
        p.hook.y = grabbedOther.y;
        p.hook.length = Math.hypot(grabbedOther.x - p.x, grabbedOther.y - p.y);
        io.emit('fx', { type: 'hook_hit', x: grabbedOther.x, y: grabbedOther.y });
      } else {
        const wallHit = raycastWall(p.hook.x, p.hook.y, nx, ny);
        if (wallHit.hit) {
          if (wallHit.type === 'wall') {
            p.hook.state = 'hooked_wall';
            p.hook.x = wallHit.x;
            p.hook.y = wallHit.y;
            p.hook.length = Math.hypot(wallHit.x - p.x, wallHit.y - p.y);
            io.emit('fx', { type: 'hook_hit', x: wallHit.x, y: wallHit.y });
          } else {
            // Нехукаемая стена
            p.hook.state = 'idle';
            io.emit('fx', { type: 'unhookable_hit', x: wallHit.x, y: wallHit.y });
          }
        } else {
          p.hook.x = nx;
          p.hook.y = ny;
          if (Math.hypot(p.hook.x - p.x, p.hook.y - p.y) > PHYS.HOOK_MAX_LEN) {
            p.hook.state = 'idle';
          }
        }
      }
    } else if (p.hook.state === 'hooked_wall') {
      const dx = p.hook.x - p.x;
      const dy = p.hook.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 36) {
        const nx = dx / dist;
        const ny = dy / dist;
        p.vx += nx * PHYS.HOOK_PULL_ACCEL * DT;
        p.vy += ny * PHYS.HOOK_PULL_ACCEL * DT;
        p.vx *= 0.96;
        p.vy *= 0.96;
      }
    } else if (p.hook.state === 'hooked_player') {
      const target = players[p.hook.targetId];
      if (!target) {
        p.hook.state = 'idle';
        p.hook.targetId = null;
      } else {
        p.hook.x = target.x;
        p.hook.y = target.y;
        const dx = target.x - p.x;
        const dy = target.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 42) {
          const nx = dx / dist;
          const ny = dy / dist;
          // Взаимное притягивание напарника и игрока
          target.vx -= nx * PHYS.HOOK_PLAYER_PULL * DT;
          target.vy -= ny * PHYS.HOOK_PLAYER_PULL * DT;
          p.vx += nx * (PHYS.HOOK_PLAYER_PULL * 0.65) * DT;
          p.vy += ny * (PHYS.HOOK_PLAYER_PULL * 0.65) * DT;
        }
      }
    }

    // Перемещение с 2 саб-степами против проваливания
    for (let step = 0; step < 2; step++) {
      p.x += p.vx * (DT * 0.5);
      p.y += p.vy * (DT * 0.5);
      resolveCollisions(p);
    }

    checkTileEffects(p);

    // Авто-респавн при падении за пределы карты
    if (p.y > currentMap.rows * TILE_SIZE + 80) {
      respawnPlayer(p);
    }
  }

  io.emit('state', { players, bullets });
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`DDNet Coop Server running on port ${PORT}`);
});
