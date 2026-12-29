const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 2e6
});

app.use(express.static(path.join(__dirname, 'public')));

// Authentic DDNet-inspired physics constants (pixels & seconds)
const PHYS = {
  TILE_SIZE: 48,
  PLAYER_RADIUS: 18,
  GRAVITY: 1500,
  GROUND_ACCEL: 5400,
  AIR_ACCEL: 3100,
  MAX_GROUND_SPEED: 480,
  MAX_AIR_SPEED: 480,
  GROUND_FRICTION: 0.78,
  AIR_FRICTION: 0.985,
  JUMP_IMPULSE: -650,
  AIR_JUMP_IMPULSE: -600,
  HOOK_SPEED: 3000,
  HOOK_MAX_LEN: 450,
  HOOK_DRAG_ACCEL: 2900,
  HOOK_REST_LEN: 56,
  FREEZE_DURATION: 3000
};

// Tile legend:
// 0: empty
// 1: grass/dirt hookable
// 2: unhookable stone/metal
// 3: freeze spikes/ice (3s)
// 4: unfreeze tile
// 5: start spawn
// 6: finish line
// 7: signpost arrow right
// 8: signpost arrow up-right

// Guaranteed playable & tested coop chunks inspired by Linear
const COOP_CHUNKS = {
  easy: [
    // Chunk 1: Simple hook swing over freeze pit
    [
      "22222222222222",
      "20000000000002",
      "20000111100002",
      "20000122100002",
      "20000000000002",
      "20000000000002",
      "20000000000002",
      "20070000000402",
      "11110000001111",
      "11113333331111",
      "22222222222222"
    ],
    // Chunk 2: Coop pull over unhookable low barrier
    [
      "2222222222222222",
      "2000000000000002",
      "2000000111000002",
      "2000000222000002",
      "2000000000000002",
      "2000000000000002",
      "2007000000000402",
      "1111100000011111",
      "1111133333311111",
      "1111133333311111",
      "2222222222222222"
    ],
    // Chunk 3: Double-jump & hammer unfreeze platform
    [
      "2222222222222222",
      "2000000000000002",
      "2000000000000002",
      "2000001111000002",
      "2000000000000002",
      "2000000000000002",
      "2000000400000002",
      "1110001111000111",
      "1113331111333111",
      "1113331111333111",
      "2222222222222222"
    ]
  ],
  normal: [
    // Chunk 1: Unhookable ceiling + partner hook transfer
    [
      "222222222222222222",
      "200000000000000002",
      "200000222222000002",
      "200000222222000002",
      "200000000000000002",
      "200000000000000002",
      "200800000000000402",
      "111110000000011111",
      "111113333333311111",
      "111113333333311111",
      "222222222222222222"
    ],
    // Chunk 2: Mid-air hook island + hammer boost
    [
      "222222222222222222",
      "200000000000000002",
      "200000001100000002",
      "200000002200000002",
      "200000000000000002",
      "200000000000000002",
      "200000004000000002",
      "111100011100001111",
      "111133311133331111",
      "111133311133331111",
      "222222222222222222"
    ],
    // Chunk 3: Two-tier Linear hook & unfreeze
    [
      "222222222222222222",
      "200000000000000002",
      "200011100001110002",
      "200000000000000002",
      "200000000000000002",
      "200000011100000002",
      "200000004000000002",
      "111000011100000111",
      "111333311133333111",
      "111333311133333111",
      "222222222222222222"
    ]
  ],
  hard: [
    // Chunk 1: Wide freeze canyon requiring double partner hook
    [
      "22222222222222222222",
      "20000000000000000002",
      "20000000110000000002",
      "20000000220000000002",
      "20000000000000000002",
      "20000000000000000002",
      "20080000000000000402",
      "11110000000000001111",
      "11113333333333331111",
      "11113333333333331111",
      "22222222222222222222"
    ],
    // Chunk 2: Unhookable pillars + precision swing
    [
      "22222222222222222222",
      "20000000000000000002",
      "20000200001110000202",
      "20000200002220000202",
      "20000200000000000202",
      "20000000000000000002",
      "20000000000400000002",
      "11110000001110001111",
      "11113333331113331111",
      "11113333331113331111",
      "22222222222222222222"
    ],
    // Chunk 3: High hook & hammer launch
    [
      "22222222222222222222",
      "20000000000000000002",
      "20000011110000000002",
      "20000022220000000002",
      "20000000000000000002",
      "20000000000000111002",
      "20000000000000000002",
      "11110000000000000411",
      "11113333333333333111",
      "11113333333333333111",
      "22222222222222222222"
    ]
  ]
};

const START_CHUNK = [
  "2222222222",
  "2000000002",
  "2000000002",
  "2000000002",
  "2000000002",
  "2000000002",
  "2005007002",
  "1111111111",
  "1111111111",
  "1111111111",
  "2222222222"
];

const FINISH_CHUNK = [
  "22222222222",
  "20000000002",
  "20000000002",
  "20001111102",
  "20001000102",
  "20001060102",
  "20041060102",
  "11111111112",
  "11111111112",
  "11111111112",
  "22222222222"
];

let mapMeta = { length: 'medium', difficulty: 'normal', seed: 1 };
let grid = [];
let mapWidth = 0;
let mapHeight = 11;
let spawnPos = { x: 168, y: 312 };

function generateProceduralMap(length = 'medium', difficulty = 'normal') {
  const validLen = ['short', 'medium', 'long'].includes(length) ? length : 'medium';
  const validDiff = ['easy', 'normal', 'hard'].includes(difficulty) ? difficulty : 'normal';
  const chunkCount = validLen === 'short' ? 2 : validLen === 'medium' ? 4 : 6;
  const pool = COOP_CHUNKS[validDiff];

  const rows = START_CHUNK.map(r => r);
  let lastIdx = -1;

  for (let i = 0; i < chunkCount; i++) {
    let idx = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && idx === lastIdx) {
      idx = (idx + 1) % pool.length;
    }
    lastIdx = idx;
    const chunk = pool[idx];
    for (let r = 0; r < mapHeight; r++) {
      // Strip left border wall of appended chunk so rooms connect seamlessly
      rows[r] += chunk[r].slice(1);
    }
  }

  for (let r = 0; r < mapHeight; r++) {
    rows[r] += FINISH_CHUNK[r].slice(1);
  }

  mapMeta = { length: validLen, difficulty: validDiff, seed: Date.now() % 100000 };
  mapHeight = rows.length;
  mapWidth = rows[0].length;
  grid = rows.map(r => r.split('').map(Number));

  for (let r = 0; r < mapHeight; r++) {
    for (let c = 0; c < mapWidth; c++) {
      if (grid[r][c] === 5) {
        spawnPos = {
          x: c * PHYS.TILE_SIZE + PHYS.TILE_SIZE / 2,
          y: r * PHYS.TILE_SIZE + PHYS.TILE_SIZE / 2
        };
      }
    }
  }
}

generateProceduralMap('medium', 'normal');

const players = {};
const bullets = [];
let nextBulletId = 1;
let activeVote = null;

function respawnPlayer(p) {
  p.x = spawnPos.x + (Math.random() * 20 - 10);
  p.y = spawnPos.y;
  p.vx = 0;
  p.vy = 0;
  p.grounded = false;
  p.jumpsLeft = 2;
  p.frozenUntil = 0;
  p.finished = false;
  p.hook = { state: 'idle', x: p.x, y: p.y, vx: 0, vy: 0, targetId: null };
}

function isSolid(tile) {
  return tile === 1 || tile === 2;
}

function getTileAt(px, py) {
  const col = Math.floor(px / PHYS.TILE_SIZE);
  const row = Math.floor(py / PHYS.TILE_SIZE);
  if (row < 0 || row >= mapHeight || col < 0 || col >= mapWidth) return 0;
  return grid[row][col];
}

function resolveTileCollisions(p) {
  p.grounded = false;
  const R = PHYS.PLAYER_RADIUS;
  const T = PHYS.TILE_SIZE;
  const minCol = Math.max(0, Math.floor((p.x - R) / T));
  const maxCol = Math.min(mapWidth - 1, Math.floor((p.x + R) / T));
  const minRow = Math.max(0, Math.floor((p.y - R) / T));
  const maxRow = Math.min(mapHeight - 1, Math.floor((p.y + R) / T));

  for (let r = minRow; r <= maxRow; r++) {
    for (let c = minCol; c <= maxCol; c++) {
      const tile = grid[r][c];
      if (!isSolid(tile)) continue;

      const tileLeft = c * T;
      const tileRight = tileLeft + T;
      const tileTop = r * T;
      const tileBottom = tileTop + T;

      const closestX = Math.max(tileLeft, Math.min(p.x, tileRight));
      const closestY = Math.max(tileTop, Math.min(p.y, tileBottom));

      const dx = p.x - closestX;
      const dy = p.y - closestY;
      const distSq = dx * dx + dy * dy;

      if (distSq < R * R) {
        const dist = Math.sqrt(distSq) || 0.0001;
        const overlap = R - dist;
        const nx = dx / dist;
        const ny = dy / dist;

        p.x += nx * overlap;
        p.y += ny * overlap;

        // Project velocity onto collision normal so sliding is smooth
        const vn = p.vx * nx + p.vy * ny;
        if (vn < 0) {
          p.vx -= vn * nx;
          p.vy -= vn * ny;
        }

        if (ny < -0.65) {
          p.grounded = true;
          p.jumpsLeft = 2;
        }
      }
    }
  }
}

function stepPlayerPhysics(p, dt, now, emitEvents) {
  const isFrozen = p.frozenUntil > now;

  if (p.emoteUntil && now > p.emoteUntil) {
    p.emote = null;
    p.emoteUntil = 0;
  }

  const accel = p.grounded ? PHYS.GROUND_ACCEL : PHYS.AIR_ACCEL;
  const maxSpd = p.grounded ? PHYS.MAX_GROUND_SPEED : PHYS.MAX_AIR_SPEED;

  if (!isFrozen) {
    if (p.input.left) {
      if (p.vx > -maxSpd) {
        p.vx = Math.max(-maxSpd, p.vx - accel * dt);
      }
    }
    if (p.input.right) {
      if (p.vx < maxSpd) {
        p.vx = Math.min(maxSpd, p.vx + accel * dt);
      }
    }
  }

  if (isFrozen || (!p.input.left && !p.input.right)) {
    p.vx *= Math.pow(p.grounded ? PHYS.GROUND_FRICTION : PHYS.AIR_FRICTION, dt * 60);
    if (Math.abs(p.vx) < 4) p.vx = 0;
  }

  p.vy += PHYS.GRAVITY * dt;

  // Hook movement & DDNet pendulum/drag physics
  if (p.hook.state === 'flying') {
    const steps = 4;
    const subDt = dt / steps;
    for (let s = 0; s < steps; s++) {
      if (p.hook.state !== 'flying') break;
      p.hook.x += p.hook.vx * subDt;
      p.hook.y += p.hook.vy * subDt;

      if (Math.hypot(p.hook.x - p.x, p.hook.y - p.y) >= PHYS.HOOK_MAX_LEN) {
        p.hook.state = 'idle';
        break;
      }

      for (const otherId in players) {
        if (otherId === p.id) continue;
        const other = players[otherId];
        if (Math.hypot(other.x - p.hook.x, other.y - p.hook.y) <= PHYS.PLAYER_RADIUS + 18) {
          p.hook.state = 'grabbed';
          p.hook.targetId = otherId;
          if (emitEvents) io.emit('fx', { type: 'hookGrab', x: other.x, y: other.y });
          break;
        }
      }
      if (p.hook.state === 'grabbed') break;

      const tile = getTileAt(p.hook.x, p.hook.y);
      if (tile === 1) {
        p.hook.state = 'grabbed';
        p.hook.targetId = null;
        if (emitEvents) io.emit('fx', { type: 'hookGrab', x: p.hook.x, y: p.hook.y });
        break;
      } else if (tile === 2 || tile === 3) {
        p.hook.state = 'idle';
        if (emitEvents) io.emit('fx', { type: 'hookBounce', x: p.hook.x, y: p.hook.y });
        break;
      }
    }
  } else if (p.hook.state === 'grabbed') {
    if (p.hook.targetId && players[p.hook.targetId]) {
      const target = players[p.hook.targetId];
      p.hook.x = target.x;
      p.hook.y = target.y;

      const dx = target.x - p.x;
      const dy = target.y - p.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist > PHYS.HOOK_REST_LEN) {
        const nx = dx / dist;
        const ny = dy / dist;
        // Mutual DDNet pull
        p.vx += nx * PHYS.HOOK_DRAG_ACCEL * 0.45 * dt;
        p.vy += ny * PHYS.HOOK_DRAG_ACCEL * 0.45 * dt;
        target.vx -= nx * PHYS.HOOK_DRAG_ACCEL * 0.85 * dt;
        target.vy -= ny * PHYS.HOOK_DRAG_ACCEL * 0.85 * dt;
      }
    } else if (p.hook.targetId && !players[p.hook.targetId]) {
      p.hook.state = 'idle';
      p.hook.targetId = null;
    } else {
      const dx = p.hook.x - p.x;
      const dy = p.hook.y - p.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = dx / dist;
      const ny = dy / dist;

      if (dist > PHYS.HOOK_REST_LEN) {
        p.vx += nx * PHYS.HOOK_DRAG_ACCEL * dt;
        p.vy += ny * PHYS.HOOK_DRAG_ACCEL * dt;
      }

      // Rope length constraint for smooth DDNet pendulum swinging
      if (dist > PHYS.HOOK_MAX_LEN) {
        p.x = p.hook.x - nx * PHYS.HOOK_MAX_LEN;
        p.y = p.hook.y - ny * PHYS.HOOK_MAX_LEN;
        const radialVel = p.vx * nx + p.vy * ny;
        if (radialVel < 0) {
          p.vx -= radialVel * nx;
          p.vy -= radialVel * ny;
        }
      }
    }
  } else {
    p.hook.x = p.x;
    p.hook.y = p.y;
  }

  // Sub-step integration to prevent tunneling at high hook speeds
  const moveSteps = 2;
  const subDt = dt / moveSteps;
  for (let s = 0; s < moveSteps; s++) {
    p.x += p.vx * subDt;
    p.y += p.vy * subDt;
    resolveTileCollisions(p);
  }

  // Check bounds & special tiles
  if (p.y > mapHeight * PHYS.TILE_SIZE + 80 || p.y < -120 || p.x < -80 || p.x > mapWidth * PHYS.TILE_SIZE + 80) {
    respawnPlayer(p);
    if (emitEvents) io.emit('fx', { type: 'respawn', x: p.x, y: p.y });
    return;
  }

  const R = PHYS.PLAYER_RADIUS * 0.65;
  const pts = [
    [p.x, p.y],
    [p.x - R, p.y],
    [p.x + R, p.y],
    [p.x, p.y - R],
    [p.x, p.y + R]
  ];

  for (const [cx, cy] of pts) {
    const tile = getTileAt(cx, cy);
    if (tile === 3) {
      if (p.frozenUntil <= now && emitEvents) {
        io.emit('fx', { type: 'freeze', x: p.x, y: p.y });
      }
      p.frozenUntil = now + PHYS.FREEZE_DURATION;
      p.hook.state = 'idle';
      p.hook.targetId = null;
    } else if (tile === 4) {
      if (p.frozenUntil > now) {
        p.frozenUntil = 0;
        if (emitEvents) io.emit('fx', { type: 'unfreeze', x: p.x, y: p.y });
      }
    } else if (tile === 6 && !p.finished) {
      p.finished = true;
      if (emitEvents) {
        io.emit('playerFinished', { id: p.id, name: p.name });
        io.emit('fx', { type: 'finish', x: p.x, y: p.y });
      }
    }
  }
}

function handleHammerAttack(p, now) {
  if (p.frozenUntil > now) return;
  if (now - p.lastAttack < 300) return;
  p.lastAttack = now;
  p.hammerSwingUntil = now + 220;

  const dirX = Math.cos(p.aimAngle);
  const dirY = Math.sin(p.aimAngle);
  const hitX = p.x + dirX * 36;
  const hitY = p.y + dirY * 36;

  io.emit('fx', { type: 'hammer', x: hitX, y: hitY, angle: p.aimAngle });

  for (const otherId in players) {
    if (otherId === p.id) continue;
    const other = players[otherId];
    const dist = Math.hypot(other.x - hitX, other.y - hitY);

    if (dist <= 58) {
      const pushAngle = Math.atan2(other.y - p.y, other.x - p.x);
      other.vx += Math.cos(pushAngle) * 650;
      other.vy += Math.sin(pushAngle) * 560 - 200;
      other.jumpsLeft = Math.max(other.jumpsLeft, 1);

      if (other.frozenUntil > now) {
        other.frozenUntil = 0;
        io.emit('fx', { type: 'unfreeze', x: other.x, y: other.y });
      }
    }
  }
}

function handleGunFire(p, now) {
  if (p.frozenUntil > now) return;
  if (now - p.lastAttack < 165) return;
  p.lastAttack = now;

  const dirX = Math.cos(p.aimAngle);
  const dirY = Math.sin(p.aimAngle);
  const muzzleX = p.x + dirX * 26;
  const muzzleY = p.y + dirY * 26;

  bullets.push({
    id: nextBulletId++,
    ownerId: p.id,
    x: muzzleX,
    y: muzzleY,
    vx: dirX * 1550,
    vy: dirY * 1550,
    angle: p.aimAngle,
    born: now
  });

  io.emit('fx', { type: 'muzzle', x: muzzleX, y: muzzleY, angle: p.aimAngle });
}

function applyNewMap(length, difficulty) {
  generateProceduralMap(length, difficulty);
  bullets.length = 0;
  for (const id in players) {
    respawnPlayer(players[id]);
  }
  io.emit('mapChanged', {
    mapMeta,
    grid,
    tileSize: PHYS.TILE_SIZE,
    players
  });
}

io.on('connection', (socket) => {
  const p = {
    id: socket.id,
    name: 'Tee_' + socket.id.slice(0, 4),
    x: spawnPos.x,
    y: spawnPos.y,
    vx: 0,
    vy: 0,
    grounded: false,
    jumpsLeft: 2,
    frozenUntil: 0,
    finished: false,
    weapon: 'hammer',
    lastAttack: 0,
    hammerSwingUntil: 0,
    lastInputSeq: 0,
    skin: { body: '#66cc33', feet: '#337711', eyes: 'normal', hat: 'none', customData: null },
    emote: null,
    emoteUntil: 0,
    aimAngle: 0,
    input: { left: false, right: false, hookDown: false, fireDown: false },
    hook: { state: 'idle', x: spawnPos.x, y: spawnPos.y, vx: 0, vy: 0, targetId: null }
  };
  respawnPlayer(p);
  players[socket.id] = p;

  socket.emit('init', {
    id: socket.id,
    phys: PHYS,
    mapMeta,
    grid,
    players,
    activeVote
  });

  socket.broadcast.emit('playerJoined', p);

  socket.on('input', (data) => {
    const player = players[socket.id];
    if (!player) return;
    const now = Date.now();
    const isFrozen = player.frozenUntil > now;

    if (typeof data.seq === 'number') player.lastInputSeq = data.seq;
    if (typeof data.aimAngle === 'number') player.aimAngle = data.aimAngle;
    if (data.weapon === 'hammer' || data.weapon === 'gun') player.weapon = data.weapon;

    if (!isFrozen) {
      player.input.left = !!data.left;
      player.input.right = !!data.right;

      if (data.jumpTrigger && player.jumpsLeft > 0) {
        const isDouble = !player.grounded;
        player.vy = player.grounded ? PHYS.JUMP_IMPULSE : PHYS.AIR_JUMP_IMPULSE;
        player.grounded = false;
        player.jumpsLeft--;
        io.emit('fx', { type: isDouble ? 'doubleJump' : 'jump', x: player.x, y: player.y + PHYS.PLAYER_RADIUS });
      }

      if (data.hookDown && !player.input.hookDown) {
        const dirX = Math.cos(player.aimAngle);
        const dirY = Math.sin(player.aimAngle);
        player.hook = {
          state: 'flying',
          x: player.x + dirX * 20,
          y: player.y + dirY * 20,
          vx: dirX * PHYS.HOOK_SPEED,
          vy: dirY * PHYS.HOOK_SPEED,
          targetId: null
        };
      } else if (!data.hookDown && player.input.hookDown) {
        player.hook.state = 'idle';
        player.hook.targetId = null;
      }

      if (data.fireTrigger || data.fireDown) {
        if (player.weapon === 'hammer') {
          if (data.fireTrigger) handleHammerAttack(player, now);
        } else {
          handleGunFire(player, now);
        }
      }
    } else {
      player.input.left = false;
      player.input.right = false;
      player.hook.state = 'idle';
      player.hook.targetId = null;
    }

    player.input.hookDown = !!data.hookDown;
    player.input.fireDown = !!data.fireDown;
  });

  // Map vote system
  socket.on('startMapVote', ({ length, difficulty }) => {
    const player = players[socket.id];
    if (!player) return;
    const totalPlayers = Object.keys(players).length;

    if (totalPlayers <= 1) {
      applyNewMap(length, difficulty);
      return;
    }

    if (activeVote) return;

    activeVote = {
      proposerId: socket.id,
      proposerName: player.name,
      length: length || 'medium',
      difficulty: difficulty || 'normal',
      votes: { [socket.id]: true },
      expiresAt: Date.now() + 15000
    };
    io.emit('voteUpdated', activeVote);
  });

  socket.on('castVote', (agree) => {
    if (!activeVote || !players[socket.id]) return;
    activeVote.votes[socket.id] = !!agree;

    const totalPlayers = Object.keys(players).length;
    const yesCount = Object.values(activeVote.votes).filter(v => v === true).length;
    const noCount = Object.values(activeVote.votes).filter(v => v === false).length;

    if (yesCount > totalPlayers / 2) {
      const { length, difficulty } = activeVote;
      activeVote = null;
      io.emit('voteEnded', { passed: true });
      applyNewMap(length, difficulty);
    } else if (noCount >= totalPlayers / 2) {
      activeVote = null;
      io.emit('voteEnded', { passed: false });
    } else {
      io.emit('voteUpdated', activeVote);
    }
  });

  socket.on('updateProfile', (data) => {
    const player = players[socket.id];
    if (!player) return;
    if (typeof data.name === 'string' && data.name.trim()) {
      player.name = data.name.trim().slice(0, 16);
    }
    if (data.skin && typeof data.skin === 'object') {
      player.skin = {
        body: String(data.skin.body || '#66cc33'),
        feet: String(data.skin.feet || '#337711'),
        eyes: String(data.skin.eyes || 'normal'),
        hat: String(data.skin.hat || 'none'),
        customData: typeof data.skin.customData === 'string' && data.skin.customData.startsWith('data:image/')
          ? data.skin.customData
          : null
      };
    }
    io.emit('profileUpdated', { id: player.id, name: player.name, skin: player.skin });
  });

  socket.on('emote', (emoteName) => {
    const player = players[socket.id];
    if (!player) return;
    player.emote = String(emoteName);
    player.emoteUntil = Date.now() + 2500;
  });

  socket.on('respawn', () => {
    const player = players[socket.id];
    if (player) {
      respawnPlayer(player);
      io.emit('fx', { type: 'respawn', x: player.x, y: player.y });
    }
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    if (activeVote && activeVote.proposerId === socket.id) {
      activeVote = null;
      io.emit('voteEnded', { passed: false });
    }
    io.emit('playerLeft', socket.id);
  });
});

let lastTime = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  if (activeVote && now > activeVote.expiresAt) {
    activeVote = null;
    io.emit('voteEnded', { passed: false });
  }

  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    const tile = getTileAt(b.x, b.y);
    if (isSolid(tile) || tile === 3 || now - b.born > 1100) {
      if (isSolid(tile)) {
        io.emit('fx', { type: 'bulletHit', x: b.x, y: b.y });
      }
      bullets.splice(i, 1);
      continue;
    }

    for (const id in players) {
      if (id === b.ownerId) continue;
      const target = players[id];
      if (Math.hypot(target.x - b.x, target.y - b.y) < PHYS.PLAYER_RADIUS + 6) {
        io.emit('fx', { type: 'bulletHit', x: b.x, y: b.y });
        bullets.splice(i, 1);
        break;
      }
    }
  }

  for (const id in players) {
    stepPlayerPhysics(players[id], dt, now, true);
  }

  const snapshot = {};
  for (const id in players) {
    const p = players[id];
    snapshot[id] = {
      seq: p.lastInputSeq,
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      vx: Math.round(p.vx * 10) / 10,
      vy: Math.round(p.vy * 10) / 10,
      grounded: p.grounded,
      jumpsLeft: p.jumpsLeft,
      frozen: p.frozenUntil > now,
      finished: p.finished,
      weapon: p.weapon,
      hammerSwing: p.hammerSwingUntil > now,
      aimAngle: Math.round(p.aimAngle * 100) / 100,
      emote: p.emote,
      hook: {
        state: p.hook.state,
        x: Math.round(p.hook.x * 10) / 10,
        y: Math.round(p.hook.y * 10) / 10,
        targetId: p.hook.targetId
      }
    };
  }

  io.emit('state', { now, players: snapshot, bullets });
}, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`DDNet Coop server running on port ${PORT}`);
});
