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

const PHYS = {
  GRAVITY: 1750,
  MAX_SPEED_GROUND: 470,
  MAX_SPEED_AIR: 470,
  ACCEL_GROUND: 5400,
  ACCEL_AIR: 3600,
  FRICTION_GROUND: 0.62,
  FRICTION_AIR: 0.992,
  JUMP_IMPULSE: -660,
  DOUBLE_JUMP_IMPULSE: -610,
  HOOK_SPEED: 3000,
  HOOK_MAX_LEN: 560,
  HOOK_REST_LEN: 44,          // Длина покоя троса (чуть ниже потолка для маятника)
  HOOK_DRAG_ACCEL: 5600,      // Тяга троса к точке зацепа
  HOOK_PLAYER_PULL: 3600,
  HAMMER_RANGE: 95,
  HAMMER_FORCE_X: 720,
  HAMMER_FORCE_Y: -560,
  GUN_SPEED: 1500,
  GUN_LIFE: 1.5
};

function createBlankGrid(cols, rows) {
  return Array.from({ length: rows }, () => Array(cols).fill(0));
}

function fillRect(grid, c1, r1, c2, r2, val) {
  for (let r = Math.max(2, r1); r <= Math.min(grid.length - 3, r2); r++) {
    for (let c = Math.max(2, c1); c <= Math.min(grid[0].length - 3, c2); c++) {
      grid[r][c] = val;
    }
  }
}

function generateMap(lengthMode = 'medium', diffMode = 'normal') {
  const rows = 44;
  const segCounts = { short: 6, medium: 10, long: 15 };
  const numSegs = segCounts[lengthMode] || 10;
  const segW = 26;
  const cols = 14 + numSegs * segW + 16;

  const grid = createBlankGrid(cols, rows);
  const signs = [];

  for (let c = 0; c < cols; c++) {
    grid[0][c] = 1; grid[1][c] = 1;
    grid[rows - 1][c] = 1; grid[rows - 2][c] = 1;
  }
  for (let r = 0; r < rows; r++) {
    grid[r][0] = 1; grid[r][1] = 1;
    grid[r][cols - 1] = 1; grid[r][cols - 2] = 1;
  }

  let curY = 26;
  fillRect(grid, 2, curY, 13, rows - 3, 1);
  signs.push({ x: 5 * TILE_SIZE, y: curY * TILE_SIZE, text: 'START ->' });

  const patterns = ['climb_up', 'snake_zig_zag', 'drop_canyon', 'coop_pull_bridge', 'hammer_tower', 'reverse_hook_loop'];

  let curX = 14;
  for (let i = 0; i < numSegs; i++) {
    let type = patterns[Math.floor(Math.random() * patterns.length)];
    if (curY <= 13 && (type === 'climb_up' || type === 'hammer_tower')) type = 'drop_canyon';
    if (curY >= 34 && type === 'drop_canyon') type = 'climb_up';

    curY = buildSnakeSection(grid, signs, curX, segW, rows, curY, type, diffMode);
    curX += segW;
  }

  fillRect(grid, curX, curY, cols - 3, rows - 3, 1);
  for (let r = curY - 5; r <= curY - 1; r++) {
    if (r >= 3) grid[r][curX + 7] = 5;
  }
  signs.push({ x: (curX + 3) * TILE_SIZE, y: curY * TILE_SIZE, text: 'FINISH!' });

  return {
    cols,
    rows,
    tileSize: TILE_SIZE,
    grid,
    signs,
    lengthMode,
    diffMode,
    spawn: { x: 4 * TILE_SIZE + 20, y: 24 * TILE_SIZE }
  };
}

function buildSnakeSection(grid, signs, x0, w, rows, yIn, type, diffMode) {
  const x1 = x0 + w - 1;
  const freezePad = diffMode === 'easy' ? 0 : 2;

  if (type === 'climb_up') {
    const yOut = Math.max(10, yIn - 8);
    fillRect(grid, x0, yIn, x0 + 6, rows - 3, 1);
    fillRect(grid, x0 + 10, yIn - 4, x0 + 16, yIn - 3, 1);
    fillRect(grid, x0 + 5, yOut - 7, x0 + 10, yOut - 6, 1);
    fillRect(grid, x0 + 14, yOut - 8, x0 + 20, yOut - 7, 1);
    if (freezePad) fillRect(grid, x0 + 7, yIn + 3, x1 - 4, yIn + 3, freezePad);
    fillRect(grid, x1 - 6, yOut, x1, rows - 3, 1);
    signs.push({ x: (x0 + 3) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'HOOK UP ^' });
    return yOut;

  } else if (type === 'snake_zig_zag') {
    const yTop = Math.max(10, yIn - 9);
    fillRect(grid, x0, yIn, x0 + 14, rows - 3, 1);
    if (freezePad) fillRect(grid, x0 + 8, yIn - 1, x0 + 12, yIn - 1, freezePad);
    fillRect(grid, x0 + 16, yIn - 7, x0 + 21, yIn - 6, 1);
    fillRect(grid, x0 + 3, yTop, x0 + 13, yTop + 1, 1);
    grid[yTop - 1][x0 + 4] = 3;
    fillRect(grid, x0 + 14, yTop - 7, x0 + 19, yTop - 6, 1);
    fillRect(grid, x1 - 5, yTop, x1, rows - 3, 1);
    signs.push({ x: (x0 + 4) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'SNAKE <- ->' });
    return yTop;

  } else if (type === 'drop_canyon') {
    const yOut = Math.min(36, yIn + 7);
    fillRect(grid, x0, yIn, x0 + 5, rows - 3, 1);
    fillRect(grid, x0 + 8, yIn - 5, x0 + 12, yIn - 4, 1);
    fillRect(grid, x0 + 13, yIn - 5, x0 + 17, yIn - 4, 4);
    fillRect(grid, x0 + 18, yIn - 4, x0 + 21, yIn - 3, 1);
    if (freezePad) fillRect(grid, x0 + 6, yOut + 2, x1 - 6, yOut + 2, freezePad);
    fillRect(grid, x1 - 5, yOut, x1, rows - 3, 1);
    signs.push({ x: (x0 + 3) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'CANYON ->' });
    return yOut;

  } else if (type === 'coop_pull_bridge') {
    fillRect(grid, x0, yIn, x0 + 6, rows - 3, 1);
    fillRect(grid, x0 + 6, yIn + 2, x1 - 6, rows - 3, 1);
    fillRect(grid, x0 + 6, yIn + 1, x1 - 6, yIn + 1, 2);
    fillRect(grid, x0 + 6, yIn - 8, x0 + 10, yIn - 7, 1);
    fillRect(grid, x0 + 11, yIn - 8, x1 - 6, yIn - 7, 4);
    fillRect(grid, x1 - 5, yIn, x1, rows - 3, 1);
    signs.push({ x: (x0 + 4) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'HOOK FRIEND!' });
    return yIn;

  } else if (type === 'hammer_tower') {
    const yOut = Math.max(11, yIn - 6);
    fillRect(grid, x0, yIn, x0 + 12, rows - 3, 1);
    fillRect(grid, x0 + 7, yIn - 1, x0 + 10, yIn - 1, 2);
    fillRect(grid, x0 + 5, yIn - 8, x0 + 9, yIn - 7, 1);
    fillRect(grid, x0 + 14, yOut, x1, rows - 3, 1);
    if (diffMode === 'hard') fillRect(grid, x0 + 16, yOut - 1, x0 + 18, yOut - 1, 2);
    signs.push({ x: (x0 + 4) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'HAMMER UNFREEZE' });
    return yOut;

  } else {
    fillRect(grid, x0, yIn, x0 + 7, rows - 3, 1);
    fillRect(grid, x0 + 1, yIn - 8, x0 + 6, yIn - 7, 1);
    fillRect(grid, x0 + 11, yIn - 11, x0 + 15, yIn - 10, 1);
    fillRect(grid, x1 - 6, yIn - 2, x1, rows - 3, 1);
    signs.push({ x: (x0 + 4) * TILE_SIZE, y: yIn * TILE_SIZE, text: 'LOOP <- ^ ->' });
    return yIn - 2;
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
  const steps = Math.max(1, Math.ceil(dist / 5));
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
        other.vx = dirX * PHYS.HAMMER_FORCE_X;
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
    const hit = raycastWall(b.x, b.y, nx, ny);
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

    // Полная гравитация всегда действует (именно она создаёт маятник при раскачке на хуке!)
    p.vy += PHYS.GRAVITY * DT;
    if (p.vy > 1350) p.vy = 1350;

    if (p.hook.state === 'flying') {
      const nx = p.hook.x + p.hook.vx * DT;
      const ny = p.hook.y + p.hook.vy * DT;

      let grabbedOther = null;
      for (const otherId in players) {
        if (otherId === id) continue;
        const other = players[otherId];
        if (Math.hypot(other.x - nx, other.y - ny) <= PLAYER_RADIUS + 18) {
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
        const wallHit = raycastWall(p.hook.x, p.hook.y, nx, ny);
        if (wallHit.hit) {
          if (wallHit.type === 'wall') {
            p.hook.state = 'hooked_wall';
            p.hook.x = wallHit.x;
            p.hook.y = wallHit.y;
            io.emit('fx', { type: 'hook_hit', x: wallHit.x, y: wallHit.y });
          } else {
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
      if (dist > PHYS.HOOK_REST_LEN) {
        const nx = dx / dist;
        const ny = dy / dist;

        // 1. Упругая тяга троса к точке зацепа (чем дальше, тем сильнее вытягивает; вблизи — мягко держит)
        const stretch = Math.min(1, (dist - PHYS.HOOK_REST_LEN) / (PHYS.HOOK_MAX_LEN - PHYS.HOOK_REST_LEN));
        const dragAccel = 2400 + PHYS.HOOK_DRAG_ACCEL * stretch;
        p.vx += nx * dragAccel * DT;
        p.vy += ny * dragAccel * DT;

        // 2. Физика маятника DDNet (Saturated / Orthogonal velocity damping):
        // Гасим только радиальную скорость (удаление/врезание в трос), сохраняя тангенциальную скорость раскачки!
        const radialVel = p.vx * nx + p.vy * ny;
        if (radialVel < 0) {
          // Игрок падает вниз, натягивая трос -> переводим падение в раскачку по дуге!
          p.vx -= nx * radialVel * 0.88;
          p.vy -= ny * radialVel * 0.88;
        } else if (dist < 110 && radialVel > 240) {
          // Мягкое торможение при подлёте к самому блоку, чтобы не залипать в потолок
          p.vx -= nx * (radialVel - 240) * 0.65;
          p.vy -= ny * (radialVel - 240) * 0.65;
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
        if (dist > PHYS.HOOK_REST_LEN) {
          const nx = dx / dist;
          const ny = dy / dist;
          const stretch = Math.min(1, (dist - PHYS.HOOK_REST_LEN) / (PHYS.HOOK_MAX_LEN - PHYS.HOOK_REST_LEN));
          const pull = 1800 + PHYS.HOOK_PLAYER_PULL * stretch;

          target.vx -= nx * pull * DT;
          target.vy -= ny * pull * DT;
          p.vx += nx * (pull * 0.75) * DT;
          p.vy += ny * (pull * 0.75) * DT;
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

  io.emit('state', { players, bullets });
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`DDNet Coop Server running on port ${PORT}`);
});
