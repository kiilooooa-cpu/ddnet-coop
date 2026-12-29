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

// Тайлы:
// 0 = пусто
// 1 = хукаемый блок (чёрный / трава)
// 2 = Freeze (заморозка на 3 сек)
// 3 = Unfreeze (солнышки-разморозка)
// 4 = синий Hookthrough-блок (твёрдый для колобка, но хук летит сквозь него)
// 5 = Finish
const PHYS = {
  GRAVITY: 1750,
  MAX_SPEED_GROUND: 460,
  MAX_SPEED_AIR: 440,
  ACCEL_GROUND: 5600,
  ACCEL_AIR: 3400,
  FRICTION_GROUND: 0.56,
  FRICTION_AIR: 0.90,         // Гасит лишнюю горизонтальную инерцию в воздухе, чтобы не улетать бесконечно после прыжка
  JUMP_IMPULSE: -650,
  DOUBLE_JUMP_IMPULSE: -600,
  HOOK_SPEED: 6800,           // Почти мгновенный выстрел крюка до блока
  HOOK_MAX_LEN: 560,
  HOOK_PULL_MIN: 1900,
  HOOK_PULL_MAX: 5400,
  HOOK_MAX_PULL_SPEED: 700,
  HOOK_BRAKE_DIST: 150,
  HOOK_PLAYER_PULL_MIN: 3500,
  HOOK_PLAYER_PULL_MAX: 7600,
  HOOK_PLAYER_LIFT: 2400,
  HAMMER_RANGE: 95,
  HAMMER_FORCE_X: 420,        // Сделали молот аккуратнее и слабее, чтобы не уносить друга в космос
  HAMMER_FORCE_Y: -360,
  GUN_SPEED: 1500,
  GUN_LIFE: 1.5
};

function createFilledGrid(cols, rows, fillVal = 1) {
  return Array.from({ length: rows }, () => Array(cols).fill(fillVal));
}

function carveRect(grid, c1, r1, c2, r2, val = 0) {
  const minC = Math.max(2, Math.min(c1, c2));
  const maxC = Math.min(grid[0].length - 3, Math.max(c1, c2));
  const minR = Math.max(2, Math.min(r1, r2));
  const maxR = Math.min(grid.length - 3, Math.max(r1, r2));
  for (let r = minR; r <= maxR; r++) {
    for (let c = minC; c <= maxC; c++) {
      grid[r][c] = val;
    }
  }
}

function setTileSafe(grid, c, r, val) {
  if (r >= 2 && r < grid.length - 2 && c >= 2 && c < grid[0].length - 2) {
    grid[r][c] = val;
  }
}

// =========================================================================
// РЕЖИМ 1: NOVICE — многоярусная карта с движением ВЛЕВО, ВПРАВО, ВВЕРХ и ВНИЗ
// и разнообразными кооперативными комнатами (без однотипного копипаста)
// =========================================================================
function generateNoviceMap(lengthMode = 'medium', diffMode = 'normal') {
  const colsByLen = { short: 118, medium: 156, long: 198 };
  const cols = colsByLen[lengthMode] || 156;
  const rows = 92; // 4 уровня: Этаж 1 (->), Этаж 2 (<-), Этаж 3 (->), Этаж 4 (<-) + башня финиша
  const grid = createFilledGrid(cols, rows, 1);
  const signs = [];

  const f1 = 82; // Этаж 1 (нижний): слева -> направо
  const f2 = 60; // Этаж 2: справа -> налево
  const f3 = 38; // Этаж 3: слева -> направо
  const f4 = 17; // Этаж 4: справа -> налево к финишу в левом верхнем углу

  // Старт (нижний левый угол)
  carveRect(grid, 4, f1 - 11, 18, f1, 0);
  carveRect(grid, 9, f1 - 4, 13, f1 - 4, 1);
  signs.push({ x: 7 * TILE_SIZE, y: (f1 + 1) * TILE_SIZE, text: 'START ->' });

  // --- ЭТАЖ 1: СЛЕВА -> НАПРАВО (разнообразные секции с перепадами высот) ---
  let x = 18;
  let y = f1;
  let idx = 0;
  const roomsF1 = ['hookthrough_pit', 'coop_toss_ledge', 'sky_swing_islands', 'unfreeze_stairs'];
  while (x < cols - 24) {
    const w = 18 + (idx % 3) * 4;
    const nx = Math.min(cols - 16, x + w);
    const kind = roomsF1[idx % roomsF1.length];

    if (kind === 'hookthrough_pit') {
      // Яма с фризом и синей Hookthrough-стеной посередине: 1-й перепрыгивает и хукает 2-го сквозь синюю стену
      carveRect(grid, x, y - 12, nx, y + 2, 0);
      carveRect(grid, x, y + 1, x + 4, y + 2, 1);
      carveRect(grid, nx - 4, y + 1, nx, y + 2, 1);
      if (diffMode !== 'easy') carveRect(grid, x + 5, y + 2, nx - 5, y + 2, 2);
      const mid = Math.floor((x + nx) / 2);
      carveRect(grid, mid, y - 8, mid + 1, y - 2, 4); // Синяя стена сквозь которую летит хук
      setTileSafe(grid, nx - 2, y, 3); // Солнышко разморозки
    } else if (kind === 'coop_toss_ledge') {
      // Высокий уступ: один запрыгивает по хук-блоку сверху и затягивает друга вверх
      carveRect(grid, x, y - 14, nx, y, 0);
      const mid = Math.floor((x + nx) / 2);
      carveRect(grid, mid - 2, y - 10, mid + 1, y - 9, 1);
      carveRect(grid, mid + 2, y - 5, nx, y, 1);
      carveRect(grid, mid + 3, y - 6, mid + 5, y - 6, 3); // Солнышки на уступе
      y = y - 5;
    } else if (kind === 'sky_swing_islands') {
      // Островки в воздухе над фризом: раскачка на хуке
      carveRect(grid, x, y - 12, nx, y + 3, 0);
      if (diffMode !== 'easy') carveRect(grid, x + 2, y + 3, nx - 2, y + 3, 2);
      carveRect(grid, x + 5, y - 7, x + 8, y - 6, 1);
      carveRect(grid, x + 12, y - 9, x + 15, y - 8, 1);
      carveRect(grid, nx - 4, y, nx, y + 3, 1);
    } else {
      // Ступеньки вниз с синими перемычками и разморозкой
      const ny = Math.min(f1 + 2, y + 4);
      carveRect(grid, x, y - 11, nx, ny, 0);
      carveRect(grid, x + 4, y - 3, x + 8, y - 2, 4);
      carveRect(grid, x + 10, ny - 5, x + 13, ny - 4, 1);
      setTileSafe(grid, x + 11, ny - 6, 3);
      y = ny;
    }
    x = nx;
    idx++;
  }

  // Правая шахта подъёма на Этаж 2 (вверх)
  carveRect(grid, cols - 18, f2 - 12, cols - 6, y, 0);
  for (let sy = y - 5; sy > f2 - 4; sy -= 7) {
    carveRect(grid, cols - 18, sy, cols - 14, sy, 1);
    carveRect(grid, cols - 10, sy - 3, cols - 6, sy - 3, 4);
  }
  signs.push({ x: (cols - 12) * TILE_SIZE, y: (y + 1) * TILE_SIZE, text: 'UP & LEFT <-' });

  // --- ЭТАЖ 2: СПРАВА -> НАЛЕВО (движение в обратную сторону!) ---
  x = cols - 18;
  y = f2;
  idx = 0;
  const roomsF2 = ['l_hookthrough_tunnel', 'hammer_boost_gap', 'double_hang_drop', 'split_level_coop'];
  while (x > 24) {
    const w = 18 + (idx % 3) * 4;
    const nx = Math.max(12, x - w);
    const kind = roomsF2[idx % roomsF2.length];

    if (kind === 'l_hookthrough_tunnel') {
      // Г-образный синий коридор (как на 2-м фото пользователя): хук сквозь синюю стену
      carveRect(grid, nx, y - 12, x, y, 0);
      const mid = Math.floor((x + nx) / 2);
      carveRect(grid, mid - 3, y - 9, mid + 3, y - 8, 4);
      carveRect(grid, mid - 3, y - 8, mid - 2, y - 3, 4);
      if (diffMode !== 'easy') carveRect(grid, mid - 2, y, mid + 3, y, 2);
      setTileSafe(grid, mid - 5, y, 3);
    } else if (kind === 'hammer_boost_gap') {
      // Широкий пролёт: разгон молотом или двойной хук за напарника
      carveRect(grid, nx, y - 12, x, y + 2, 0);
      if (diffMode !== 'easy') carveRect(grid, nx + 3, y + 2, x - 3, y + 2, 2);
      const mid = Math.floor((x + nx) / 2);
      carveRect(grid, mid - 1, y - 8, mid + 2, y - 7, 1);
      setTileSafe(grid, nx + 1, y, 3);
    } else if (kind === 'double_hang_drop') {
      // Спуск и подъём волной влево
      const ny = Math.min(f2 + 3, y + 3);
      carveRect(grid, nx, y - 12, x, ny, 0);
      carveRect(grid, nx + 5, y - 6, nx + 9, y - 5, 1);
      carveRect(grid, nx + 11, ny - 3, nx + 14, ny, 4);
      y = ny;
    } else {
      // Двухэтажная развилка влево: верхний путь для хукера, нижний через фриз для напарника
      carveRect(grid, nx, y - 13, x, y, 0);
      carveRect(grid, nx + 3, y - 6, x - 3, y - 5, 4);
      if (diffMode !== 'easy') carveRect(grid, nx + 4, y, x - 4, y, 2);
      setTileSafe(grid, nx + 2, y, 3);
      setTileSafe(grid, nx + 2, y - 7, 3);
    }
    x = nx;
    idx++;
  }

  // Левая шахта подъёма на Этаж 3 (вверх)
  carveRect(grid, 6, f3 - 12, 18, y, 0);
  for (let sy = y - 5; sy > f3 - 4; sy -= 7) {
    carveRect(grid, 14, sy, 18, sy, 1);
    carveRect(grid, 6, sy - 3, 10, sy - 3, 4);
  }
  signs.push({ x: 12 * TILE_SIZE, y: (y + 1) * TILE_SIZE, text: 'UP & RIGHT ->' });

  // --- ЭТАЖ 3: СЛЕВА -> НАПРАВО ---
  x = 18;
  y = f3;
  idx = 0;
  while (x < cols - 24) {
    const w = 19 + (idx % 2) * 5;
    const nx = Math.min(cols - 16, x + w);
    carveRect(grid, x, y - 12, nx, y, 0);
    const mid = Math.floor((x + nx) / 2);

    if (idx % 2 === 0) {
      carveRect(grid, mid - 2, y - 8, mid + 2, y - 7, 1);
      carveRect(grid, mid - 1, y - 3, mid + 1, y, 4);
      if (diffMode !== 'easy') setTileSafe(grid, mid + 2, y, 2);
      setTileSafe(grid, mid + 4, y, 3);
    } else {
      carveRect(grid, mid - 3, y - 9, mid + 3, y - 6, 4);
      if (diffMode !== 'easy') carveRect(grid, mid - 2, y, mid + 2, y, 2);
      setTileSafe(grid, mid + 4, y, 3);
    }
    x = nx;
    idx++;
  }

  // Правая шахта на Этаж 4 (финальный)
  carveRect(grid, cols - 18, f4 - 11, cols - 6, y, 0);
  for (let sy = y - 5; sy > f4 - 3; sy -= 6) {
    carveRect(grid, cols - 18, sy, cols - 14, sy, 1);
  }
  signs.push({ x: (cols - 12) * TILE_SIZE, y: (y + 1) * TILE_SIZE, text: 'TOP TIER <-' });

  // --- ЭТАЖ 4: СПРАВА -> НАЛЕВО К ФИНИШУ В ВЕРХНЕМ ЛЕВОМ УГЛУ ---
  x = cols - 18;
  y = f4;
  idx = 0;
  while (x > 26) {
    const w = 20;
    const nx = Math.max(16, x - w);
    carveRect(grid, nx, y - 11, x, y, 0);
    const mid = Math.floor((x + nx) / 2);
    carveRect(grid, mid - 2, y - 7, mid + 1, y - 6, 1);
    if (diffMode !== 'easy') setTileSafe(grid, mid, y, 2);
    setTileSafe(grid, mid - 3, y, 3);
    x = nx;
    idx++;
  }

  // Финишная комната слева наверху
  carveRect(grid, 5, f4 - 11, x, f4, 0);
  for (let r = f4 - 5; r <= f4; r++) {
    setTileSafe(grid, 7, r, 5);
  }
  signs.push({ x: 11 * TILE_SIZE, y: (f4 + 1) * TILE_SIZE, text: 'FINISH!' });

  return {
    cols, rows, tileSize: TILE_SIZE, grid, signs,
    mapType: 'novice', lengthMode, diffMode,
    spawn: { x: 6 * TILE_SIZE + 20, y: (f1 - 1) * TILE_SIZE }
  };
}

// =========================================================================
// РЕЖИМ 2: KOG — скилловые туннели во все стороны (вверх, вниз, влево, вправо)
// с фризом на стенах/полу и площадками SAFE
// =========================================================================
function generateKogMap(lengthMode = 'medium', diffMode = 'normal') {
  const segCounts = { short: 12, medium: 18, long: 26 };
  const numNodes = segCounts[lengthMode] || 18;
  const cols = 34 + numNodes * 10;
  const rows = 92;
  const grid = createFilledGrid(cols, rows, 1);
  const signs = [];

  const nodes = [];
  let cx = 10;
  let cy = 72;
  nodes.push({ x: cx, y: cy, safe: true });

  for (let i = 1; i <= numNodes; i++) {
    const mode = i % 5;
    if (mode === 1) {
      cx += 11;
      cy = Math.max(16, cy - 12);
    } else if (mode === 2) {
      // Петля влево и вверх (как на 4 фото)
      cx = Math.max(11, cx - 6);
      cy = Math.max(14, cy - 9);
    } else if (mode === 3) {
      cx += 13;
      cy = Math.min(76, Math.max(16, cy - 3));
    } else if (mode === 4) {
      // Глубокий нырок вниз
      cx += 9;
      cy = Math.min(78, cy + 15);
    } else {
      // Поворот влево-вниз и выход вправо
      cx = Math.max(12, cx - 4);
      cy = Math.min(76, cy + 7);
    }
    cx = Math.min(cols - 14, cx);
    const isSafe = (i === numNodes) || (i % (diffMode === 'easy' ? 2 : 3) === 0);
    nodes.push({ x: cx, y: cy, safe: isSafe });
  }

  const halfR = diffMode === 'hard' ? 3 : 4;
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 2;
    for (let s = 0; s <= steps; s++) {
      const t = s / Math.max(1, steps);
      const px = Math.round(a.x + (b.x - a.x) * t);
      const py = Math.round(a.y + (b.y - a.y) * t);
      carveRect(grid, px - halfR, py - halfR, px + halfR, py + halfR, 0);
    }
  }

  const freezeCopy = grid.map(row => [...row]);
  for (let r = 3; r < rows - 3; r++) {
    for (let c = 3; c < cols - 3; c++) {
      if (grid[r][c] === 0) {
        const touchTop = grid[r - 1][c] === 1;
        const touchBot = grid[r + 1][c] === 1;
        const touchLeft = grid[r][c - 1] === 1;
        const touchRight = grid[r][c + 1] === 1;
        if (touchBot || touchLeft || touchRight || (diffMode === 'hard' && touchTop)) {
          freezeCopy[r][c] = 2;
        }
      }
    }
  }
  for (let r = 3; r < rows - 3; r++) {
    for (let c = 3; c < cols - 3; c++) {
      grid[r][c] = freezeCopy[r][c];
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.safe) {
      carveRect(grid, n.x - 4, n.y - 4, n.x + 4, n.y + 3, 0);
      carveRect(grid, n.x - 4, n.y + 4, n.x + 4, n.y + 5, 1);
      carveRect(grid, n.x - 4, n.y + 2, n.x + 4, n.y + 3, 0);
      if (i === 0) {
        signs.push({ x: n.x * TILE_SIZE, y: (n.y + 4) * TILE_SIZE, text: 'KOG START ->' });
      } else if (i === nodes.length - 1) {
        for (let fr = n.y - 2; fr <= n.y + 3; fr++) {
          setTileSafe(grid, n.x + 3, fr, 5);
        }
        signs.push({ x: n.x * TILE_SIZE, y: (n.y + 4) * TILE_SIZE, text: 'KOG FINISH!' });
      } else {
        signs.push({ x: n.x * TILE_SIZE, y: (n.y + 4) * TILE_SIZE, text: 'SAFE' });
      }
    }
  }

  return {
    cols, rows, tileSize: TILE_SIZE, grid, signs,
    mapType: 'kog', lengthMode, diffMode,
    spawn: { x: nodes[0].x * TILE_SIZE, y: (nodes[0].y + 2) * TILE_SIZE }
  };
}

function generateMap(mapType = 'novice', lengthMode = 'medium', diffMode = 'normal') {
  if (mapType === 'kog') return generateKogMap(lengthMode, diffMode);
  return generateNoviceMap(lengthMode, diffMode);
}

let currentMap = generateMap('novice', 'medium', 'normal');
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

function raycastHookWall(x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist / 4));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    const tile = getTileAt(x, y);
    if (tile === 1) return { hit: true, type: 'wall', x, y };
  }
  return { hit: false };
}

function raycastSolidWall(x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist / 5));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    const tile = getTileAt(x, y);
    if (isSolid(tile)) return { hit: true, x, y };
  }
  return { hit: false };
}

// Проверка попадания хука по лучу (чтобы мгновенный хук никогда не пролетал сквозь напарника)
function raycastPlayer(x1, y1, x2, y2, ownerId) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist / 6));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    for (const otherId in players) {
      if (otherId === ownerId) continue;
      const other = players[otherId];
      if (Math.hypot(other.x - x, other.y - y) <= PLAYER_RADIUS + 20) {
        return other;
      }
    }
  }
  return null;
}

function createPlayer(id) {
  return {
    id,
    name: 'Tee-' + id.slice(0, 4),
    x: currentMap.spawn.x + (Math.random() - 0.5) * 36,
    y: currentMap.spawn.y,
    vx: 0,
    vy: 0,
    grounded: false,
    jumpsLeft: 2,
    freezeTimer: 0,
    finished: false,
    weapon: 'hammer',
    skin: { preset: 'default', bodyColor: '#56c242', feetColor: '#3a8c2a', eyes: 'normal', customDataUrl: null },
    emote: null,
    emoteTimer: 0,
    aimAngle: 0,
    hook: {
      state: 'idle',
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      targetId: null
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

function resolvePlayerToPlayerBump() {
  const ids = Object.keys(players);
  const minDist = PLAYER_RADIUS * 2;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = players[ids[i]];
      const b = players[ids[j]];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.01 && dist < minDist) {
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        a.x -= nx * overlap * 0.5;
        a.y -= ny * overlap * 0.5;
        b.x += nx * overlap * 0.5;
        b.y += ny * overlap * 0.5;

        const relVx = a.vx - b.vx;
        const relVy = a.vy - b.vy;
        const approach = relVx * nx + relVy * ny;
        if (approach > 0) {
          const bump = 130 + approach * 0.5;
          b.vx += nx * bump;
          b.vy += ny * bump * 0.5;
          a.vx -= nx * bump * 0.4;
          a.vy -= ny * bump * 0.25;

          if (b.vx * nx > 30) b.vx += Math.sign(b.vx) * 140;
          if (a.vx * (-nx) > 30) a.vx += Math.sign(a.vx) * 140;
        }
      }
    }
  }
}

function handleAttack(p, angle) {
  if (p.freezeTimer > 0) return;
  p.aimAngle = angle;

  if (p.weapon === 'hammer') {
    const hx = p.x + Math.cos(angle) * 34;
    const hy = p.y + Math.sin(angle) * 34;
    io.emit('fx', { type: 'hammer', x: hx, y: hy, angle, ownerId: p.id });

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
        const momentumBonus = (other.vx * dirX > 40) ? Math.min(200, Math.abs(other.vx) * 0.45) : 0;
        other.vx = dirX * (PHYS.HAMMER_FORCE_X + momentumBonus);
        other.vy = Math.min(dirY * 420 - 160, PHYS.HAMMER_FORCE_Y);
        other.grounded = false;
      }
    }
  } else if (p.weapon === 'gun') {
    const bx = p.x + Math.cos(angle) * 26;
    const by = p.y + Math.sin(angle) * 26;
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

  socket.on('moveState', (data) => {
    const p = players[socket.id];
    if (!p) return;
    p.input.left = !!data.left;
    p.input.right = !!data.right;
    if (typeof data.aimAngle === 'number') p.aimAngle = data.aimAngle;
  });

  socket.on('jumpOnce', () => {
    const p = players[socket.id];
    if (p) handleJump(p);
  });

  socket.on('attackOnce', (angle) => {
    const p = players[socket.id];
    if (p) handleAttack(p, typeof angle === 'number' ? angle : p.aimAngle);
  });

  // Бесконечный быстрый хук без задержки и перезарядки: каждый клик сразу запускает крюк
  socket.on('hookAction', (data) => {
    const p = players[socket.id];
    if (!p || p.freezeTimer > 0) return;
    if (data.active) {
      const ang = typeof data.angle === 'number' ? data.angle : p.aimAngle;
      p.aimAngle = ang;
      p.hook.state = 'flying';
      p.hook.x = p.x;
      p.hook.y = p.y;
      p.hook.vx = Math.cos(ang) * PHYS.HOOK_SPEED;
      p.hook.vy = Math.sin(ang) * PHYS.HOOK_SPEED;
      p.hook.targetId = null;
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

  socket.on('proposeMap', (opts) => {
    const p = players[socket.id];
    if (!p || activeVote) return;
    const mapType = ['novice', 'kog'].includes(opts?.mapType) ? opts.mapType : 'novice';
    const lengthMode = ['short', 'medium', 'long'].includes(opts?.lengthMode) ? opts.lengthMode : 'medium';
    const diffMode = ['easy', 'normal', 'hard'].includes(opts?.diffMode) ? opts.diffMode : 'normal';

    const totalPlayers = Object.keys(players).length;
    if (totalPlayers <= 1) {
      currentMap = generateMap(mapType, lengthMode, diffMode);
      for (const id in players) respawnPlayer(players[id]);
      io.emit('mapChanged', { map: currentMap, players });
      return;
    }

    activeVote = {
      proposerName: p.name,
      mapType,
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
      const { mapType, lengthMode, diffMode } = activeVote;
      activeVote = null;
      currentMap = generateMap(mapType, lengthMode, diffMode);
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

const TICK_RATE = 60;
const DT = 1 / TICK_RATE;

setInterval(() => {
  if (activeVote && Date.now() > activeVote.expiresAt) {
    activeVote = null;
    io.emit('voteUpdate', null);
  }

  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    b.life -= DT;
    const nx = b.x + b.vx * DT;
    const ny = b.y + b.vy * DT;
    const hit = raycastSolidWall(b.x, b.y, nx, ny);
    if (hit.hit || b.life <= 0) {
      if (hit.hit) io.emit('fx', { type: 'bullet_hit', x: hit.x, y: hit.y });
      bullets.splice(i, 1);
    } else {
      b.x = nx;
      b.y = ny;
    }
  }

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
        // Если в воздухе отпустил кнопки A/D — плавно гасим скорость, чтобы не улетать бесконечно после прыжка
        p.vx *= PHYS.FRICTION_AIR;
        if (Math.abs(p.vx) < 15) p.vx = 0;
      }
    }

    p.vy += PHYS.GRAVITY * DT;
    if (p.vy > 1300) p.vy = 1300;

    if (p.hook.state === 'flying') {
      const nx = p.hook.x + p.hook.vx * DT;
      const ny = p.hook.y + p.hook.vy * DT;

      const grabbedOther = raycastPlayer(p.hook.x, p.hook.y, nx, ny, id);
      if (grabbedOther) {
        p.hook.state = 'hooked_player';
        p.hook.targetId = grabbedOther.id;
        p.hook.x = grabbedOther.x;
        p.hook.y = grabbedOther.y;
        io.emit('fx', { type: 'hook_hit', x: grabbedOther.x, y: grabbedOther.y });
      } else {
        const wallHit = raycastHookWall(p.hook.x, p.hook.y, nx, ny);
        if (wallHit.hit) {
          p.hook.state = 'hooked_wall';
          p.hook.x = wallHit.x;
          p.hook.y = wallHit.y;
          io.emit('fx', { type: 'hook_hit', x: wallHit.x, y: wallHit.y });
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
      if (dist > 26) {
        const nx = dx / dist;
        const ny = dy / dist;

        const distRatio = Math.min(1, Math.max(0, (dist - 26) / (PHYS.HOOK_MAX_LEN - 26)));
        const pullAccel = PHYS.HOOK_PULL_MIN + (PHYS.HOOK_PULL_MAX - PHYS.HOOK_PULL_MIN) * distRatio;
        const gravComp = Math.max(0, -ny) * PHYS.GRAVITY * 0.92;

        p.vx += nx * (pullAccel + gravComp) * DT;
        p.vy += ny * (pullAccel + gravComp) * DT;

        const nearFactor = Math.min(1, Math.max(0.18, dist / PHYS.HOOK_BRAKE_DIST));
        const allowedSpeed = PHYS.HOOK_MAX_PULL_SPEED * nearFactor;
        const radialVel = p.vx * nx + p.vy * ny;

        if (radialVel > allowedSpeed) {
          const excess = radialVel - allowedSpeed;
          p.vx -= nx * excess * 0.75;
          p.vy -= ny * excess * 0.75;
        } else if (radialVel < 0 && dist > 110) {
          p.vx -= nx * radialVel * 0.45;
          p.vy -= ny * radialVel * 0.45;
        }

        if (dist < 75) {
          p.vx *= 0.9;
          p.vy *= 0.9;
        }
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
        if (dist > 34) {
          const nx = dx / dist;
          const ny = dy / dist;
          const ratio = Math.min(1, Math.max(0, (dist - 34) / (PHYS.HOOK_MAX_LEN - 34)));
          const pull = PHYS.HOOK_PLAYER_PULL_MIN + (PHYS.HOOK_PLAYER_PULL_MAX - PHYS.HOOK_PLAYER_PULL_MIN) * ratio;

          target.vx -= nx * pull * DT;
          target.vy -= ny * pull * DT;
          if (ny < 0) {
            target.vy -= PHYS.HOOK_PLAYER_LIFT * DT;
          }
          p.vx += nx * (pull * 0.25) * DT;
          p.vy += ny * (pull * 0.25) * DT;
        }
      }
    }

    for (let step = 0; step < 2; step++) {
      p.x += p.vx * (DT * 0.5);
      p.y += p.vy * (DT * 0.5);
      resolveCollisions(p);
    }

    checkTileEffects(p);

    if (p.y > currentMap.rows * TILE_SIZE + 80) {
      respawnPlayer(p);
    }
  }

  resolvePlayerToPlayerBump();

  io.emit('state', { players, bullets });
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`DDNet Coop Server running on port ${PORT}`);
});
