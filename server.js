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
// 3 = Unfreeze (солнышки-разморозка, мгновенно снимает Freeze)
// 4 = синий Hookthrough-блок (твёрдый для колобка, но ХУК ЛЕТИТ СКВОЗЬ НЕГО!)
// 5 = Finish
const PHYS = {
  GRAVITY: 1750,
  MAX_SPEED_GROUND: 470,
  MAX_SPEED_AIR: 470,
  ACCEL_GROUND: 5400,
  ACCEL_AIR: 3500,
  FRICTION_GROUND: 0.62,
  FRICTION_AIR: 0.985,
  JUMP_IMPULSE: -660,
  DOUBLE_JUMP_IMPULSE: -610,
  HOOK_SPEED: 3100,
  HOOK_MAX_LEN: 560,
  HOOK_PULL_MIN: 1850,
  HOOK_PULL_MAX: 5600,
  HOOK_MAX_PULL_SPEED: 740,
  HOOK_BRAKE_DIST: 150,
  // Усиленный хук за напарника: позволяет уверенно перекидывать и вытягивать друга
  HOOK_PLAYER_PULL_MIN: 3400,
  HOOK_PLAYER_PULL_MAX: 7600,
  HOOK_PLAYER_LIFT: 2400,
  HAMMER_RANGE: 100,
  HAMMER_FORCE_X: 680,
  HAMMER_FORCE_Y: -540,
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
// РЕЖИМ 1: NOVICE (Кооперативная S-карта с синими Hookthrough-блоками,
// солнышками Unfreeze и задачами, где нужно закинуть/протянуть напарника)
// =========================================================================
function generateNoviceMap(lengthMode = 'medium', diffMode = 'normal') {
  const colsByLen = { short: 130, medium: 175, long: 230 };
  const cols = colsByLen[lengthMode] || 175;
  const rows = 84;
  const grid = createFilledGrid(cols, rows, 1);
  const signs = [];

  const tier1Floor = 74;
  const tier2Floor = 48;
  const tier3Floor = 22;

  // Стартовая комната
  carveRect(grid, 4, tier1Floor - 12, 18, tier1Floor, 0);
  carveRect(grid, 8, tier1Floor - 4, 11, tier1Floor - 4, 1);
  signs.push({ x: 7 * TILE_SIZE, y: (tier1Floor + 1) * TILE_SIZE, text: 'NOVICE COOP ->' });

  // ЭТАЖ 1 (слева -> направо): парные перебросы через синие Hookthrough-стены и солнышки Unfreeze
  let x = 18;
  let y = tier1Floor;
  let stepIdx = 0;
  while (x < cols - 26) {
    const segW = 16 + ((stepIdx * 5) % 7);
    const nextX = Math.min(cols - 14, x + segW);
    const dy = (stepIdx % 3 === 0) ? -2 : ((stepIdx % 3 === 1) ? 2 : 0);
    const nextY = Math.max(tier1Floor - 5, Math.min(tier1Floor + 4, y + dy));
    const topR = Math.min(y, nextY) - 12;
    const botR = Math.max(y, nextY);

    carveRect(grid, x, topR, nextX, botR, 0);
    const midX = Math.floor((x + nextX) / 2);

    if (stepIdx % 2 === 0) {
      // Синяя Hookthrough-перегородка сверху и фриз-ванна снизу:
      // 1-й игрок пролетает/перепрыгивает, цепляет 2-го сквозь синюю стену и перетягивает!
      carveRect(grid, midX - 2, topR + 1, midX + 2, topR + 5, 4);
      carveRect(grid, midX - 1, botR - 2, midX + 1, botR, 1);
      if (diffMode !== 'easy') {
        carveRect(grid, midX + 2, botR, Math.min(nextX - 1, midX + 4), botR, 2);
      }
      // Солнышки Unfreeze после препятствия
      setTileSafe(grid, Math.min(nextX - 1, midX + 5), botR, 3);
      setTileSafe(grid, Math.min(nextX - 1, midX + 6), botR, 3);
    } else {
      // Полка с солнышками Unfreeze и переброс напарника на верхний уступ
      carveRect(grid, midX - 2, botR - 5, midX + 2, botR - 4, 1);
      carveRect(grid, midX - 2, botR - 6, midX + 2, botR - 6, 3); // Солнышки на полке
      carveRect(grid, midX + 3, botR - 3, midX + 4, botR, 4);     // Синий бортик для хука сквозь стену
    }

    x = nextX;
    y = nextY;
    stepIdx++;
  }

  // Правая шахта вверх на Этаж 2
  const rightShaftX1 = cols - 18;
  const rightShaftX2 = cols - 6;
  carveRect(grid, rightShaftX1, tier2Floor - 12, rightShaftX2, y, 0);
  for (let sy = y - 5; sy > tier2Floor - 4; sy -= 7) {
    carveRect(grid, rightShaftX1, sy, rightShaftX1 + 4, sy, 1);
    carveRect(grid, rightShaftX2 - 4, sy - 3, rightShaftX2, sy - 3, 4);
  }
  signs.push({ x: (rightShaftX1 + 3) * TILE_SIZE, y: (y + 1) * TILE_SIZE, text: 'HOOK FRIEND UP ^' });

  // ЭТАЖ 2 (обратный ход справа -> налево, как на 2-м фото с синим Г-образным коридором)
  x = rightShaftX1;
  y = tier2Floor;
  stepIdx = 0;
  while (x > 24) {
    const segW = 16 + ((stepIdx * 5) % 8);
    const nextX = Math.max(10, x - segW);
    const dy = (stepIdx % 3 === 0) ? -2 : ((stepIdx % 3 === 1) ? 2 : 0);
    const nextY = Math.max(tier2Floor - 5, Math.min(tier2Floor + 4, y + dy));
    const topR = Math.min(y, nextY) - 12;
    const botR = Math.max(y, nextY);

    carveRect(grid, nextX, topR, x, botR, 0);
    const midX = Math.floor((x + nextX) / 2);

    // Г-образная синяя Hookthrough-конструкция (сквозь неё можно хукать напарника или верхний чёрный блок)
    carveRect(grid, midX - 3, topR + 3, midX + 2, topR + 3, 4);
    carveRect(grid, midX + 2, topR + 3, midX + 2, botR - 3, 4);
    if (diffMode !== 'easy') {
      carveRect(grid, midX - 2, botR, midX + 2, botR, 2);
    }
    setTileSafe(grid, midX - 4, botR, 3);
    setTileSafe(grid, midX - 5, botR, 3);

    x = nextX;
    y = nextY;
    stepIdx++;
  }

  // Левая шахта вверх на Этаж 3
  const leftShaftX1 = 6;
  const leftShaftX2 = 19;
  carveRect(grid, leftShaftX1, tier3Floor - 12, leftShaftX2, y, 0);
  for (let sy = y - 5; sy > tier3Floor - 4; sy -= 7) {
    carveRect(grid, leftShaftX2 - 4, sy, leftShaftX2, sy, 1);
    carveRect(grid, leftShaftX1, sy - 3, leftShaftX1 + 4, sy - 3, 4);
  }
  signs.push({ x: (leftShaftX1 + 4) * TILE_SIZE, y: (y + 1) * TILE_SIZE, text: 'FINAL TIER ^' });

  // ЭТАЖ 3 (слева -> направо к финишу)
  x = leftShaftX2;
  y = tier3Floor;
  stepIdx = 0;
  while (x < cols - 28) {
    const segW = 16 + ((stepIdx * 6) % 8);
    const nextX = Math.min(cols - 18, x + segW);
    const dy = (stepIdx % 3 === 0) ? -2 : ((stepIdx % 3 === 1) ? 2 : 0);
    const nextY = Math.max(13, Math.min(tier3Floor + 3, y + dy));
    const topR = Math.min(y, nextY) - 11;
    const botR = Math.max(y, nextY);

    carveRect(grid, x, topR, nextX, botR, 0);
    const midX = Math.floor((x + nextX) / 2);

    carveRect(grid, midX - 2, topR + 2, midX + 2, topR + 4, 4);
    if (diffMode !== 'easy') {
      carveRect(grid, midX - 1, botR, midX + 2, botR, 2);
      setTileSafe(grid, midX + 3, botR, 3);
    }

    x = nextX;
    y = nextY;
    stepIdx++;
  }

  // Финиш
  const finTop = Math.max(6, y - 13);
  carveRect(grid, x, finTop, cols - 5, y, 0);
  carveRect(grid, cols - 13, finTop + 5, cols - 5, finTop + 6, 1);
  for (let r = finTop + 1; r <= finTop + 4; r++) {
    setTileSafe(grid, cols - 7, r, 5);
  }
  signs.push({ x: (cols - 11) * TILE_SIZE, y: (finTop + 5) * TILE_SIZE, text: 'FINISH!' });

  return {
    cols, rows, tileSize: TILE_SIZE, grid, signs,
    mapType: 'novice', lengthMode, diffMode,
    spawn: { x: 6 * TILE_SIZE + 20, y: (tier1Floor - 1) * TILE_SIZE }
  };
}

// =========================================================================
// РЕЖИМ 2: KOG (Скилловый туннель с фризом по периметру стен/пола/потолка
// и редкими безопасными "сейв"-островками как на 3 и 4 скриншотах)
// =========================================================================
function generateKogMap(lengthMode = 'medium', diffMode = 'normal') {
  const segCounts = { short: 12, medium: 18, long: 26 };
  const numNodes = segCounts[lengthMode] || 18;
  const cols = 30 + numNodes * 11;
  const rows = 88;
  const grid = createFilledGrid(cols, rows, 1);
  const signs = [];

  // Прокладываем извилистый маршрут с поворотами вверх, вниз, влево и вправо (как на 3-4 скрине)
  const nodes = [];
  let cx = 9;
  let cy = 66;
  nodes.push({ x: cx, y: cy, safe: true });

  for (let i = 1; i <= numNodes; i++) {
    const mode = i % 4;
    if (mode === 1) {
      // Рывок вправо и подъём вверх
      cx += 10 + (i % 4);
      cy = Math.max(16, cy - (10 + (i % 5)));
    } else if (mode === 2) {
      // Петля немного влево и вверх (как на 4 фото)
      cx = Math.max(10, cx - (4 + (i % 3)));
      cy = Math.max(14, cy - (8 + (i % 4)));
    } else if (mode === 3) {
      // Диагональный пролёт вправо
      cx += 12 + (i % 4);
      cy = Math.min(72, Math.max(16, cy + ((i % 2 === 0) ? -4 : 6)));
    } else {
      // Глубокий спуск вниз и поворот вправо (как на 3 фото)
      cx += 9 + (i % 3);
      cy = Math.min(74, cy + (12 + (i % 5)));
    }
    cx = Math.min(cols - 14, cx);
    // Сейв-площадка каждые 3 узла (на easy каждые 2)
    const isSafe = (i === numNodes) || (i % (diffMode === 'easy' ? 2 : 3) === 0);
    nodes.push({ x: cx, y: cy, safe: isSafe });
  }

  // 1. Вырезаем извилистый туннель шириной 7-8 тайлов между узлами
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

  // 2. Покрываем стены, пол и потолок туннеля слоем Freeze (как тёмная каёмка фриза в KoG)
  const freezeCopy = grid.map(row => [...row]);
  for (let r = 3; r < rows - 3; r++) {
    for (let c = 3; c < cols - 3; c++) {
      if (grid[r][c] === 0) {
        // Если рядом есть стена (1), ставим Freeze прямо на кромке стены или на полу/стенах туннеля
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

  // 3. Вырезаем безопасные "сейв"-карманы (без фриза, где можно постоять и передохнуть)
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.safe) {
      carveRect(grid, n.x - 4, n.y - 4, n.x + 4, n.y + 3, 0);
      // Твёрдый безопасный пол без фриза (1)
      carveRect(grid, n.x - 4, n.y + 4, n.x + 4, n.y + 5, 1);
      // Чистим фриз над сейв-полом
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

// Для хука: синий тайл (4) НЕ останавливает луч хука — хук летит прямо сквозь него!
function raycastHookWall(x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist / 5));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    const tile = getTileAt(x, y);
    if (tile === 1) return { hit: true, type: 'wall', x, y };
  }
  return { hit: false };
}

// Для пуль пистолета: останавливаются об любые твёрдые стены (1 и 4)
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

// Мягкое столкновение между колобками с передачей импульса при движении
function resolvePlayerToPlayerBump(dt) {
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

        // Разводим колобков
        a.x -= nx * overlap * 0.5;
        a.y -= ny * overlap * 0.5;
        b.x += nx * overlap * 0.5;
        b.y += ny * overlap * 0.5;

        // Базовое лёгкое отталкивание + усиление скорости в сторону движения ударенного колобка
        const relVx = a.vx - b.vx;
        const relVy = a.vy - b.vy;
        const approach = relVx * nx + relVy * ny;
        if (approach > 0) {
          const bump = 160 + approach * 0.65;
          b.vx += nx * bump;
          b.vy += ny * bump * 0.6;
          a.vx -= nx * bump * 0.45;
          a.vy -= ny * bump * 0.3;

          // Если ударенный колобок уже двигался в направлении удара — ускоряем его ещё сильнее!
          if (b.vx * nx > 30) {
            b.vx += Math.sign(b.vx) * 190;
          }
          if (a.vx * (-nx) > 30) {
            a.vx += Math.sign(a.vx) * 190;
          }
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
        // Если напарник уже двигался в ту же сторону — добавляем бонусный импульс разгона!
        const momentumBonus = (other.vx * dirX > 40) ? Math.min(340, Math.abs(other.vx) * 0.6) : 0;
        other.vx = dirX * (PHYS.HAMMER_FORCE_X + momentumBonus);
        other.vy = Math.min(dirY * 620 - 240, PHYS.HAMMER_FORCE_Y);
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
        p.vx *= PHYS.FRICTION_AIR;
      }
    }

    p.vy += PHYS.GRAVITY * DT;
    if (p.vy > 1300) p.vy = 1300;

    if (p.hook.state === 'flying') {
      const nx = p.hook.x + p.hook.vx * DT;
      const ny = p.hook.y + p.hook.vy * DT;

      let grabbedOther = null;
      for (const otherId in players) {
        if (otherId === id) continue;
        const other = players[otherId];
        if (Math.hypot(other.x - nx, other.y - ny) <= PLAYER_RADIUS + 20) {
          grabbedOther = other;
          break;
        }
      }

      if (grabbedOther) {
        p.hook.state = 'hooked_player';
        p.hook.targetId = grabbedOther.id;
        p.hook.x = grabbedOther.x;
        p.hook.y = grabbedOther.y;
        io.emit('fx', { type: 'hook_hit', x: grabbedOther.x, y: grabbedOther.y });
      } else {
        // Синие блоки (4) пропускают хук насквозь! Цепляется только за чёрные блоки (1)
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

          // Сильное притягивание и подброс напарника (чтобы можно было перекидывать через стенки и фриз!)
          target.vx -= nx * pull * DT;
          target.vy -= ny * pull * DT;
          if (ny < 0) {
            target.vy -= PHYS.HOOK_PLAYER_LIFT * DT; // Подбрасывает напарника вверх при перебросе
          }
          // Сам тянущий игрок почти не срывается со своей платформы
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

  resolvePlayerToPlayerBump(DT);

  io.emit('state', { players, bullets });
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`DDNet Coop Server running on port ${PORT}`);
});
