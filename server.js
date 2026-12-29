const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

app.use(express.static(path.join(__dirname, 'public')));

// Карта Linear:
// 0 - воздух
// 1 - обычная стена (можно хукаться)
// 2 - нехукаемая стена (темно-серая / металлическая)
// 3 - Freeze (заморозка на 3 секунды)
// 4 - Unfreeze (разморозка)
// 5 - Старт (спавн)
// 6 - Финиш
const TILE_SIZE = 40;
const MAP_WIDTH = 90;
const MAP_HEIGHT = 18;

function createLinearMap() {
  const map = Array.from({ length: MAP_HEIGHT }, () => Array(MAP_WIDTH).fill(0));

  // Внешние границы карты
  for (let x = 0; x < MAP_WIDTH; x++) {
    map[0][x] = 1;
    map[MAP_HEIGHT - 1][x] = 3; // Пол из Freeze внизу
  }
  for (let y = 0; y < MAP_HEIGHT; y++) {
    map[y][0] = 1;
    map[y][MAP_WIDTH - 1] = 1;
  }

  // Зона старта (x: 1..6)
  for (let x = 1; x <= 6; x++) {
    map[14][x] = 1;
    map[15][x] = 1;
    map[16][x] = 1;
  }
  map[13][3] = 5;

  // Участок 1: Разминка с прыжками и хуком за потолок
  for (let x = 9; x <= 14; x++) map[13][x] = 1;
  for (let x = 12; x <= 18; x++) map[4][x] = 1; // Потолок для хука
  for (let x = 17; x <= 22; x++) map[12][x] = 1;

  // Участок 2: Нехукаемая стена (нужно подсадить напарника или хукнуть друга)
  for (let y = 8; y <= 16; y++) {
    map[y][25] = 2; // Нехукаемая стена
  }
  map[7][25] = 1; // Верхний край хукаемый, чтобы первый запрыгнул и затянул второго
  for (let x = 26; x <= 32; x++) map[13][x] = 1;

  // Участок 3: Тоннель с Freeze и Unfreeze
  for (let x = 35; x <= 48; x++) {
    map[5][x] = 1;  // Хукаемый потолок
    map[15][x] = 3; // Freeze снизу
  }
  // Остров безопасности + Unfreeze посередине
  for (let x = 40; x <= 43; x++) {
    map[12][x] = 1;
  }
  map[11][41] = 4; // Тайлы Unfreeze
  map[11][42] = 4;

  // Участок 4: Вертикальный подъем в шахте (кооперативный хук)
  for (let y = 4; y <= 14; y++) {
    map[y][52] = 2; // Левая нехукаемая стенка
    map[y][57] = (y % 3 === 0) ? 1 : 2; // Правая стенка с редкими хукаемыми блоками
  }
  for (let x = 52; x <= 57; x++) {
    map[14][x] = 1;
  }
  for (let x = 58; x <= 64; x++) {
    map[5][x] = 1; // Верхняя площадка
  }
  map[4][61] = 4; // Unfreeze перед финалом

  // Участок 5: Финальный перелет над Freeze к финишу
  for (let x = 67; x <= 76; x++) {
    map[3][x] = 1; // Потолок для раскачки
  }
  // Нехукаемый барьер перед финишем (нужно пролететь снизу на хуке)
  for (let y = 1; y <= 9; y++) {
    map[y][78] = 2;
  }

  // Платформа финиша (x: 81..88)
  for (let x = 81; x <= 88; x++) {
    map[13][x] = 1;
    map[14][x] = 1;
    map[15][x] = 1;
    map[16][x] = 1;
  }
  for (let y = 9; y <= 12; y++) {
    map[y][85] = 6; // Линия финиша
    map[y][86] = 6;
  }

  return map;
}

const MAP = createLinearMap();
const SPAWN_X = 3 * TILE_SIZE + TILE_SIZE / 2;
const SPAWN_Y = 12 * TILE_SIZE + TILE_SIZE / 2;

const players = {};

const PHYSICS = {
  GRAVITY: 0.55,
  MAX_FALL_SPEED: 14,
  GROUND_ACCEL: 1.1,
  AIR_ACCEL: 0.65,
  GROUND_FRICTION: 0.82,
  AIR_FRICTION: 0.95,
  MAX_SPEED: 7.5,
  JUMP_FORCE: -11.2,
  DOUBLE_JUMP_FORCE: -10.2,
  HOOK_SPEED: 26,
  HOOK_MAX_LEN: 340,
  HOOK_PULL_FORCE: 0.95,
  HOOK_PLAYER_PULL: 0.65,
  PLAYER_RADIUS: 16
};

function getTileAt(px, py) {
  const tx = Math.floor(px / TILE_SIZE);
  const ty = Math.floor(py / TILE_SIZE);
  if (tx < 0 || tx >= MAP_WIDTH || ty < 0 || ty >= MAP_HEIGHT) return 1;
  return MAP[ty][tx];
}

function isSolid(tile) {
  return tile === 1 || tile === 2;
}

function resolveMapCollision(p) {
  const r = PHYSICS.PLAYER_RADIUS;
  p.grounded = false;

  // Движение по X
  p.x += p.vx;
  const left = Math.floor((p.x - r) / TILE_SIZE);
  const right = Math.floor((p.x + r) / TILE_SIZE);
  const top = Math.floor((p.y - r + 2) / TILE_SIZE);
  const bottom = Math.floor((p.y + r - 2) / TILE_SIZE);

  for (let ty = top; ty <= bottom; ty++) {
    for (let tx = left; tx <= right; tx++) {
      if (tx >= 0 && tx < MAP_WIDTH && ty >= 0 && ty < MAP_HEIGHT) {
        const tile = MAP[ty][tx];
        if (isSolid(tile)) {
          if (p.vx > 0) {
            p.x = tx * TILE_SIZE - r;
            p.vx = 0;
          } else if (p.vx < 0) {
            p.x = (tx + 1) * TILE_SIZE + r;
            p.vx = 0;
          }
        }
      }
    }
  }

  // Движение по Y
  p.y += p.vy;
  const leftY = Math.floor((p.x - r + 2) / TILE_SIZE);
  const rightY = Math.floor((p.x + r - 2) / TILE_SIZE);
  const topY = Math.floor((p.y - r) / TILE_SIZE);
  const bottomY = Math.floor((p.y + r) / TILE_SIZE);

  for (let ty = topY; ty <= bottomY; ty++) {
    for (let tx = leftY; tx <= rightY; tx++) {
      if (tx >= 0 && tx < MAP_WIDTH && ty >= 0 && ty < MAP_HEIGHT) {
        const tile = MAP[ty][tx];
        if (isSolid(tile)) {
          if (p.vy > 0) {
            p.y = ty * TILE_SIZE - r;
            p.vy = 0;
            p.grounded = true;
            p.jumpsLeft = 2;
          } else if (p.vy < 0) {
            p.y = (ty + 1) * TILE_SIZE + r;
            p.vy = 0;
          }
        }
      }
    }
  }
}

function checkSpecialTiles(p, now) {
  const r = PHYSICS.PLAYER_RADIUS - 2;
  const points = [
    [p.x, p.y],
    [p.x - r, p.y],
    [p.x + r, p.y],
    [p.x, p.y - r],
    [p.x, p.y + r]
  ];

  for (const [px, py] of points) {
    const tile = getTileAt(px, py);
    if (tile === 3) {
      // Freeze на 3 секунды
      if (p.frozenUntil < now) {
        p.hook.state = 'idle';
        p.hook.targetPlayerId = null;
      }
      p.frozenUntil = now + 3000;
    } else if (tile === 4) {
      // Unfreeze
      p.frozenUntil = 0;
    } else if (tile === 6) {
      // Финиш
      if (!p.finished) {
        p.finished = true;
        p.finishTime = now;
        io.emit('playerFinished', { id: p.id, name: p.name });
      }
    }
  }
}

function updateHook(p) {
  const h = p.hook;
  if (h.state === 'idle') return;

  if (h.state === 'flying') {
    const step = PHYSICS.HOOK_SPEED;
    const steps = 4;
    const subStep = step / steps;

    for (let i = 0; i < steps; i++) {
      h.x += Math.cos(h.angle) * subStep;
      h.y += Math.sin(h.angle) * subStep;

      const dist = Math.hypot(h.x - p.x, h.y - p.y);
      if (dist >= PHYSICS.HOOK_MAX_LEN) {
        h.state = 'idle';
        return;
      }

      // Проверка попадания в другого игрока
      for (const otherId in players) {
        if (otherId === p.id) continue;
        const other = players[otherId];
        const dPlayer = Math.hypot(h.x - other.x, h.y - other.y);
        if (dPlayer <= PHYSICS.PLAYER_RADIUS + 8) {
          h.state = 'attached_player';
          h.targetPlayerId = otherId;
          h.attachedAt = Date.now();
          return;
        }
      }

      // Проверка попадания в тайл карты
      const tile = getTileAt(h.x, h.y);
      if (tile === 1) {
        h.state = 'attached_wall';
        return;
      } else if (tile === 2) {
        // Нехукаемая стена - отскок
        h.state = 'idle';
        return;
      }
    }
  } else if (h.state === 'attached_wall') {
    const dx = h.x - p.x;
    const dy = h.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 28) {
      const nx = dx / dist;
      const ny = dy / dist;
      p.vx += nx * PHYSICS.HOOK_PULL_FORCE;
      p.vy += ny * PHYSICS.HOOK_PULL_FORCE;
    }
  } else if (h.state === 'attached_player') {
    const target = players[h.targetPlayerId];
    if (!target) {
      h.state = 'idle';
      h.targetPlayerId = null;
      return;
    }
    h.x = target.x;
    h.y = target.y;

    const dx = target.x - p.x;
    const dy = target.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 36) {
      const nx = dx / dist;
      const ny = dy / dist;
      // Взаимное притягивание в стиле DDNet
      p.vx += nx * (PHYSICS.HOOK_PLAYER_PULL * 0.65);
      p.vy += ny * (PHYSICS.HOOK_PLAYER_PULL * 0.65);
      target.vx -= nx * PHYSICS.HOOK_PLAYER_PULL;
      target.vy -= ny * PHYSICS.HOOK_PLAYER_PULL;
    }
  }
}

io.on('connection', (socket) => {
  players[socket.id] = {
    id: socket.id,
    name: 'Tee_' + socket.id.slice(0, 4),
    x: SPAWN_X,
    y: SPAWN_Y,
    vx: 0,
    vy: 0,
    grounded: false,
    jumpsLeft: 2,
    frozenUntil: 0,
    finished: false,
    skin: {
      bodyColor: '#4ade80',
      feetColor: '#166534',
      pattern: 'none', // none, stripes, ninja, crown
      eyeStyle: 'normal' // normal, cute, cyber, angry
    },
    emote: 'none',
    emoteUntil: 0,
    aimAngle: 0,
    input: {
      left: false,
      right: false,
      jumpPressed: false,
      hookDown: false
    },
    hook: {
      state: 'idle', // idle, flying, attached_wall, attached_player
      x: 0,
      y: 0,
      angle: 0,
      targetPlayerId: null
    }
  };

  socket.emit('init', {
    id: socket.id,
    map: MAP,
    tileSize: TILE_SIZE,
    players
  });

  socket.on('input', (data) => {
    const p = players[socket.id];
    if (!p) return;

    const now = Date.now();
    const isFrozen = now < p.frozenUntil;

    p.aimAngle = Number(data.aimAngle) || 0;

    if (isFrozen) {
      p.input.left = false;
      p.input.right = false;
      p.hook.state = 'idle';
      p.hook.targetPlayerId = null;
      return;
    }

    p.input.left = !!data.left;
    p.input.right = !!data.right;

    // Прыжок / Двойной прыжок
    if (data.jump && !p.input.jumpPressed) {
      if (p.grounded) {
        p.vy = PHYSICS.JUMP_FORCE;
        p.grounded = false;
        p.jumpsLeft = 1;
      } else if (p.jumpsLeft > 0) {
        p.vy = PHYSICS.DOUBLE_JUMP_FORCE;
        p.jumpsLeft--;
      }
    }
    p.input.jumpPressed = !!data.jump;

    // Хук
    if (data.hook && !p.input.hookDown) {
      p.hook.state = 'flying';
      p.hook.x = p.x;
      p.hook.y = p.y;
      p.hook.angle = p.aimAngle;
      p.hook.targetPlayerId = null;
    } else if (!data.hook && p.input.hookDown) {
      p.hook.state = 'idle';
      p.hook.targetPlayerId = null;
    }
    p.input.hookDown = !!data.hook;
  });

  socket.on('updateSkin', (skinData) => {
    const p = players[socket.id];
    if (!p || !skinData) return;
    if (typeof skinData.bodyColor === 'string') p.skin.bodyColor = skinData.bodyColor.slice(0, 20);
    if (typeof skinData.feetColor === 'string') p.skin.feetColor = skinData.feetColor.slice(0, 20);
    if (['none', 'stripes', 'ninja', 'crown'].includes(skinData.pattern)) p.skin.pattern = skinData.pattern;
    if (['normal', 'cute', 'cyber', 'angry'].includes(skinData.eyeStyle)) p.skin.eyeStyle = skinData.eyeStyle;
  });

  socket.on('updateName', (name) => {
    const p = players[socket.id];
    if (!p || typeof name !== 'string') return;
    const clean = name.trim().slice(0, 16);
    if (clean) p.name = clean;
  });

  socket.on('emote', (emoteName) => {
    const p = players[socket.id];
    if (!p) return;
    const allowed = ['happy', 'angry', 'sad', 'surprised', 'love'];
    if (allowed.includes(emoteName)) {
      p.emote = emoteName;
      p.emoteUntil = Date.now() + 2500;
    }
  });

  socket.on('respawn', () => {
    const p = players[socket.id];
    if (!p) return;
    p.x = SPAWN_X;
    p.y = SPAWN_Y;
    p.vx = 0;
    p.vy = 0;
    p.frozenUntil = 0;
    p.finished = false;
    p.hook.state = 'idle';
    p.hook.targetPlayerId = null;
  });

  socket.on('disconnect', () => {
    // Отцепляем хуки других игроков, если они держали вышедшего
    for (const id in players) {
      if (players[id].hook.targetPlayerId === socket.id) {
        players[id].hook.state = 'idle';
        players[id].hook.targetPlayerId = null;
      }
    }
    delete players[socket.id];
  });
});

// Игровой тик (60 FPS)
setInterval(() => {
  const now = Date.now();

  for (const id in players) {
    const p = players[id];
    const isFrozen = now < p.frozenUntil;

    if (p.emote !== 'none' && now > p.emoteUntil) {
      p.emote = 'none';
    }

    if (!isFrozen) {
      const accel = p.grounded ? PHYSICS.GROUND_ACCEL : PHYSICS.AIR_ACCEL;
      if (p.input.left) p.vx -= accel;
      if (p.input.right) p.vx += accel;
    }

    // Трение и ограничение скорости (если не летим на хуке)
    if (p.hook.state !== 'attached_wall') {
      const friction = p.grounded ? PHYSICS.GROUND_FRICTION : PHYSICS.AIR_FRICTION;
      p.vx *= friction;
      if (Math.abs(p.vx) < 0.05) p.vx = 0;
      if (p.vx > PHYSICS.MAX_SPEED) p.vx = PHYSICS.MAX_SPEED;
      if (p.vx < -PHYSICS.MAX_SPEED) p.vx = -PHYSICS.MAX_SPEED;
    } else {
      p.vx *= 0.985;
      p.vy *= 0.985;
    }

    // Гравитация
    p.vy += PHYSICS.GRAVITY;
    if (p.vy > PHYSICS.MAX_FALL_SPEED) p.vy = PHYSICS.MAX_FALL_SPEED;

    // Обновление хука
    if (!isFrozen) {
      updateHook(p);
    }

    // Коллизии со стенами
    resolveMapCollision(p);

    // Проверка Freeze / Unfreeze / Finish
    checkSpecialTiles(p, now);
  }

  // Коллизия между игроками (легкое расталкивание как в DDNet)
  const ids = Object.keys(players);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = players[ids[i]];
      const b = players[ids[j]];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const minDist = PHYSICS.PLAYER_RADIUS * 2;
      if (dist > 0 && dist < minDist) {
        const overlap = (minDist - dist) * 0.5;
        const nx = dx / dist;
        const ny = dy / dist;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        a.vx -= nx * 0.3;
        b.vx += nx * 0.3;
      }
    }
  }

  io.emit('state', { players, now });
}, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`DDNet Linear server running on port ${PORT}`);
});
