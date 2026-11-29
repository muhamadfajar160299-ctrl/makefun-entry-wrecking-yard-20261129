// WRECKING YARD — game logic, rendering, challenges, self-test.
// One file, no libraries. Canvas 1280x720, ground at y=620.

(function () {
  'use strict';
  const W = 1280, H = 720, GROUND = 620;
  const params = new URLSearchParams(location.search);
  const SHOT = params.get('shot') || '';
  const SELFTEST = params.get('selftest') === '1';

  // Deterministic RNG in shot mode so screenshots are reproducible.
  function mulberry32(seed) {
    let a = seed;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  if (SHOT) {
    const seeds = { cover: 11, chain: 22, deadeye: 33, free: 44 };
    Math.random = mulberry32(seeds[SHOT] || 7);
  }

  const canvas = document.getElementById('cv');
  const ctx = canvas.getContext('2d');
  const hudTitle = document.getElementById('hud-title');
  const hudGoal = document.getElementById('hud-goal');
  const hudStats = document.getElementById('hud-stats');
  const banner = document.getElementById('banner');

  let world, boxes = [], tnts = [], ball = null, craneX = 300, towerLinks = [], chainGroups = [];
  let tool = 'ball';
  let challenge = params.get('challenge') || 'tower';
  let tntLeft = 3, swings = 0, swingsMax = 99, timeLeft = 60;
  let damage = 0, brokenSeen = 0;
  let won = false, lost = false, running = true, started = false;
  let dragging = null, dragMoved = false;
  let draggingCrane = false, craneLastX = 0;
  let steps = 0;

  const CHALLENGES = {
    tower: { name: 'TOWER DOWN', goal: 'KNOCK THE TOWER FLAT IN 60s', time: 60, tnt: 3, swings: 99 },
    chain: { name: 'CHAIN REACTION', goal: 'TOPPLE ALL 3 STRUCTURES', time: 60, tnt: 1, swings: 1 },
    deadeye: { name: 'DEAD EYE', goal: 'SMASH THE GOLD BLOCK', time: 60, tnt: 0, swings: 3 },
    free: { name: 'FREE PLAY', goal: 'BUILD ANYTHING. SMASH EVERYTHING.', time: 999, tnt: 3, swings: 99 },
  };

  function boxCenter(b) {
    let x = 0, y = 0;
    for (const p of b.points) { x += p.x; y += p.y; }
    return { x: x / 4, y: y / 4 };
  }

  // Link two stacked boxes into one rigid frame: 2 vertical sticks (top to
  // top, spanning a full floor) + an X-brace of diagonals. Verticals alone
  // let the stack shear sideways like a folding ladder; the X-brace locks
  // it. Stacks held only by point contact pancake/tip on their own in this
  // engine; a frame stands until the ball or a blast strains its links.
  function linkBoxes(lower, upper, strength) {
    const links = [
      world.addStick(lower.points[0], upper.points[0], { strength: strength, kind: 'wood' }),
      world.addStick(lower.points[1], upper.points[1], { strength: strength, kind: 'wood' }),
      world.addStick(lower.points[3], upper.points[1], { strength: strength, kind: 'wood' }),
      world.addStick(lower.points[2], upper.points[0], { strength: strength, kind: 'wood' }),
    ];
    return links;
  }

  function buildTower(cx, baseY, floors, bw, bh, strength) {
    const list = [];
    for (let f = 0; f < floors; f++) {
      const y = baseY - bh / 2 - f * (bh + 1);
      list.push(world.addBox(cx, y, bw, bh, { strength: strength || 0.22, color: f % 2 ? '#c98a3d' : '#b57a33' }));
    }
    list.links = [];
    for (let f = 0; f < floors - 1; f++) {
      // Tag the inter-floor links so a fast ball can sever a whole joint
      // (see stepOnce): kind 'link' + the joint index between the floors.
      const grp = linkBoxes(list[f], list[f + 1], 0.5);
      for (const s of grp) { s.kind = 'link'; s.joint = f; }
      list.links.push(...grp);
    }
    return list;
  }

  function buildScene(name) {
    challenge = name;
    world = makeWorld(W, H, GROUND);
    // Less damping than the engine default (0.992) so a pulled-back ball
    // keeps its speed through the swing instead of dying mid-arc.
    world.damping = 0.997;
    boxes = []; tnts = []; damage = 0; brokenSeen = 0; towerLinks = []; chainGroups = [];
    won = false; lost = false; running = true; started = false;
    swings = 0; steps = 0;
    const c = CHALLENGES[name];
    timeLeft = c.time; tntLeft = c.tnt; swingsMax = c.swings;
    // Crane per mode, so the ball's arc crosses its target: tower crane
    // sits left of the tower, deadeye crane left of the gold scaffold.
    const CRANE_X = { tower: 700, chain: 550, deadeye: 620, free: 500 };
    craneX = CRANE_X[name] || 300;
    // Long chain (420): the ball's rest point is low enough that the
    // bottom of its swing overlaps the tower's lower two-thirds.
    ball = world.addBall(craneX, 90, 420, 30);

    if (name === 'tower') {
      const t = buildTower(780, GROUND, 8, 92, 46, 0.9);
      towerLinks = t.links;
      boxes = boxes.concat(t);
      boxes.push(world.addBox(620, GROUND - 23, 80, 46, { strength: 0.9 }));
      boxes.push(world.addBox(960, GROUND - 23, 80, 46, { strength: 0.9 }));
    } else if (name === 'chain') {
      // Three structures in a row: small tower, domino row, wall.
      // The tower is 4 floors so a ball hit mid-tower severs a low joint
      // and the top falls right onto the dominoes. The dominoes start
      // closer to the tower and the wall is tall narrow slabs (they tip
      // over when pushed; flat wide boxes only slide).
      const t = buildTower(600, GROUND, 4, 80, 44, 0.9);
      towerLinks = t.links;
      boxes = boxes.concat(t);
      const doms = [];
      for (let i = 0; i < 5; i++) {
        doms.push(world.addBox(700 + i * 52, GROUND - 40, 26, 80, { strength: 0.9, color: '#d8a04a' }));
      }
      boxes = boxes.concat(doms);
      const px = 1000;
      const wall = [
        world.addBox(px - 46, GROUND - 44, 46, 88, { strength: 0.9 }),
        world.addBox(px, GROUND - 44, 46, 88, { strength: 0.9 }),
        world.addBox(px + 46, GROUND - 44, 46, 88, { strength: 0.9 }),
      ];
      boxes = boxes.concat(wall);
      // The 3 structures, for the win check: a structure is down when
      // at least half its blocks have moved from their start spot.
      chainGroups = [
        { list: t, need: 2 },
        { list: doms, need: 3 },
        { list: wall, need: 2 },
      ];
      // Remember starting positions for the win check.
      for (const b of boxes) { const cc = boxCenter(b); b.homeX = cc.x; b.homeY = cc.y; }
    } else if (name === 'deadeye') {
      // Short scaffold: the gold block sits where the ball's arc passes
      // at full speed (low on the arc, near the bottom). The old tall
      // scaffold put the gold high on the arc where the ball is nearly
      // stopped, so it could never break. The gold is fragile (0.08) so
      // one clean hit shatters it.
      const s0 = world.addBox(800, GROUND - 23, 90, 46, { strength: 0.9 });
      const s1 = world.addBox(800, GROUND - 70, 90, 46, { strength: 0.9 });
      const gold = world.addBox(800, GROUND - 117, 70, 44, { strength: 0.08, color: '#e8b800', gold: true });
      linkBoxes(s0, s1, 0.9);
      linkBoxes(s1, gold, 0.08);
      boxes.push(s0, s1, gold);
      boxes.push(world.addBox(1080, GROUND - 23, 80, 46, { strength: 0.9 }));
      boxes.push(world.addBox(1080, GROUND - 70, 80, 46, { strength: 0.9 }));
      linkBoxes(boxes[3], boxes[4], 0.9);
    } else {
      // Free play yard: a tower, a row of blocks, a wall.
      const t = buildTower(520, GROUND, 4, 88, 46, 0.5);
      towerLinks = t.links;
      boxes = boxes.concat(t);
      boxes.push(world.addBox(760, GROUND - 23, 90, 46, { strength: 0.9 }));
      boxes.push(world.addBox(850, GROUND - 23, 90, 46, { strength: 0.9 }));
      boxes.push(world.addBox(940, GROUND - 23, 90, 46, { strength: 0.9 }));
      boxes.push(world.addBox(1020, GROUND - 22, 88, 44, { strength: 0.9 }));
      boxes.push(world.addBox(1110, GROUND - 22, 88, 44, { strength: 0.9 }));
      boxes.push(world.addBox(1065, GROUND - 22, 88, 44, { strength: 0.9 }));
    }
    updateHud();
  }

  function updateHud() {
    const c = CHALLENGES[challenge];
    hudTitle.textContent = 'WRECKING YARD — ' + c.name;
    hudGoal.textContent = c.goal;
    const tntTxt = 'TNT ' + tntLeft;
    const swTxt = swingsMax === 99 ? '' : ' · SWINGS ' + swings + '/' + swingsMax;
    hudStats.textContent = 'TIME ' + Math.max(0, Math.ceil(timeLeft)) + 's · DAMAGE ' + damage + ' · ' + tntTxt + swTxt;
  }

  function checkWin() {
    if (won || lost) return;
    if (challenge === 'tower') {
      const tower = boxes.slice(0, 8);
      let down = 0;
      for (const b of tower) if (b.shattered || boxCenter(b).y > 520) down++;
      if (down >= 7) return endGame(true, 'TOWER DOWN! FLATTENED!');
    } else if (challenge === 'chain') {
      // Topple ALL 3 structures: each one counts as down when at least
      // half its blocks have moved (or shattered) from their start spot.
      // (Counting every single block was unwinnable — one stubborn box
      // could block the win even after all three structures fell.)
      let allDown = chainGroups.length === 3;
      for (const g of chainGroups) {
        let moved = 0;
        for (const b of g.list) {
          if (b.shattered) { moved++; continue; }
          const cc = boxCenter(b);
          if (Math.abs(cc.x - b.homeX) > 60 || Math.abs(cc.y - b.homeY) > 60) moved++;
        }
        if (moved < g.need) { allDown = false; break; }
      }
      if (allDown) return endGame(true, 'CHAIN REACTION! ALL 3 DOWN!');
    } else if (challenge === 'deadeye') {
      const gold = boxes.find((b) => b.gold);
      if (gold && gold.sticks.every((s) => s.broken)) return endGame(true, 'DEAD EYE! GOLD SMASHED!');
    }
  }

  function endGame(win, text) {
    won = win; running = false;
    banner.textContent = text;
    banner.className = win ? 'win' : 'lose';
    banner.style.display = 'block';
  }

  function shatterBox(box) {
    if (box.shattered) return;
    box.shattered = true;
    const c = boxCenter(box);
    for (const p of box.points) p.dead = true;
    for (const s of box.sticks) s.broken = true;
    world.spawnDebris(c.x, c.y, 10);
    world.spawnDust(c.x, c.y, 14, '#8a7a5a');
    damage += 6;
  }

  // Blast: boxes at the core shatter into debris; the rest get flung.
  function gameBlast(x, y, radius, power) {
    for (const box of boxes) {
      const c = boxCenter(box);
      if (Math.hypot(c.x - x, c.y - y) < radius * 0.45) shatterBox(box);
    }
    return world.blast(x, y, radius, power);
  }

  function detonate() {
    if (!tnts.length || !running) return;
    for (const t of tnts) {
      const c = boxCenter(t);
      gameBlast(c.x, c.y, 260, 20);
      world.spawnDebris(c.x, c.y, 10);
      for (const p of t.points) p.dead = true;
      for (const s of t.sticks) s.broken = true;
    }
    tnts = [];
    updateHud();
  }

  function placeTnt(x, y) {
    if (tntLeft <= 0 || !running) return;
    const t = world.addBox(x, y, 44, 44, { strength: 0.5, color: '#c03028', kind: 'tnt' });
    boxes.push(t); tnts.push(t); tntLeft--;
    updateHud();
  }

  function placeBlock(x, y) {
    if (!running) return;
    boxes.push(world.addBox(x, y, 72, 40, { strength: 0.9 }));
  }

  function eraseAt(x, y) {
    for (let i = boxes.length - 1; i >= 0; i--) {
      const c = boxCenter(boxes[i]);
      if (Math.abs(c.x - x) < 50 && Math.abs(c.y - y) < 40) {
        for (const p of boxes[i].points) p.dead = true;
        for (const s of boxes[i].sticks) s.broken = true;
        boxes.splice(i, 1);
        return;
      }
    }
  }

  // ---- input ----
  function evtPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  }
  canvas.addEventListener('mousedown', (e) => {
    if (!running) return;
    const p = evtPos(e);
    started = true;
    // Drag the crane jib (top strip) to slide the whole crane along.
    if (p.y < 110 && Math.abs(p.x - craneX) < 80) { draggingCrane = true; craneLastX = p.x; return; }
    if (tool === 'ball') {
      const b = ball.ball;
      if (Math.hypot(p.x - b.x, p.y - b.y) < 70) { dragging = b; dragMoved = false; }
    } else if (tool === 'tnt') placeTnt(p.x, p.y);
    else if (tool === 'block') placeBlock(p.x, p.y);
    else if (tool === 'eraser') eraseAt(p.x, p.y);
  });
  canvas.addEventListener('mousemove', (e) => {
    if (draggingCrane) {
      const p = evtPos(e);
      const dx = Math.max(-260, Math.min(260, p.x - craneLastX));
      craneLastX = p.x;
      craneX = Math.max(120, Math.min(1160, craneX + dx));
      const shift = craneX - ball.pivot.x;
      for (const pt of ball.chain) { pt.x += shift; pt.px += shift; }
      return;
    }
    if (!dragging) return;
    const p = evtPos(e);
    dragging.x = p.x; dragging.y = p.y;
    dragging.px = p.x; dragging.py = p.y;
    dragMoved = true;
  });
  window.addEventListener('mouseup', () => {
    draggingCrane = false;
    if (dragging) {
      // Release: give the ball a fling from the drag.
      if (dragMoved) { swings++; }
      dragging = null;
      updateHud();
    }
  });
  document.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tool = btn.getAttribute('data-tool');
      document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b === btn));
      if (tool === 'boom') { detonate(); }
    });
  });
  document.getElementById('btn-reset').addEventListener('click', () => buildScene(challenge));
  document.querySelectorAll('[data-chal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      challenge = btn.getAttribute('data-chal');
      document.querySelectorAll('[data-chal]').forEach((b) => b.classList.toggle('active', b === btn));
      banner.style.display = 'none';
      buildScene(challenge);
    });
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { e.preventDefault(); detonate(); }
    if (e.key === '1') setTool('ball');
    if (e.key === '2') setTool('tnt');
    if (e.key === '3') setTool('block');
    if (e.key === '4') setTool('eraser');
  });
  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tool') === t));
  }

  // ---- render ----
  function draw() {
    // Sky.
    const sky = ctx.createLinearGradient(0, 0, 0, GROUND);
    sky.addColorStop(0, '#ffd98a'); sky.addColorStop(0.6, '#ffeec2'); sky.addColorStop(1, '#f7d9a0');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, GROUND);
    // Sun.
    ctx.fillStyle = '#fff3c4';
    ctx.beginPath(); ctx.arc(1120, 90, 46, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#ffdf6b';
    ctx.beginPath(); ctx.arc(1120, 90, 34, 0, 6.29); ctx.fill();
    // Clouds.
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (const [cx, cy, s] of [[300, 130, 1], [640, 90, 0.8], [980, 170, 0.9]]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, 70 * s, 20 * s, 0, 0, 6.29);
      ctx.ellipse(cx + 40 * s, cy + 8, 48 * s, 15 * s, 0, 0, 6.29);
      ctx.fill();
    }
    // Dirt ground.
    ctx.fillStyle = '#8a5a2e'; ctx.fillRect(0, GROUND, W, H - GROUND);
    ctx.fillStyle = '#a06a35'; ctx.fillRect(0, GROUND, W, 10);
    ctx.fillStyle = '#6e451f';
    for (let x = 0; x < W; x += 90) ctx.fillRect(x + 20, GROUND + 26, 46, 8);
    // Tower crane: one solid structure, mast -> jib -> cable -> ball.
    // The ball pivot (ball.chain[0]) always sits ON the jib, so the ball
    // never looks like it floats. The jib reaches the pivot in every
    // shot/challenge because it is drawn to the pivot's live x.
    const pivot = ball.chain[0];
    const MAST_X = 60, MAST_W = 32, JIB_Y = 84, JIB_H = 12;
    const jibEnd = pivot.x + 14;
    // Mast lattice, ground to jib.
    ctx.fillStyle = '#e8a81c';
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 3;
    ctx.fillRect(MAST_X - MAST_W / 2, 48, MAST_W, GROUND - 48);
    ctx.strokeRect(MAST_X - MAST_W / 2, 48, MAST_W, GROUND - 48);
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 2;
    ctx.beginPath();
    for (let y = 96; y < GROUND - 20; y += 44) {
      ctx.moveTo(MAST_X - MAST_W / 2, y); ctx.lineTo(MAST_X + MAST_W / 2, y);
      ctx.moveTo(MAST_X - MAST_W / 2, y); ctx.lineTo(MAST_X + MAST_W / 2, y + 44);
    }
    ctx.stroke();
    // Footing.
    ctx.fillStyle = '#7a4d12';
    ctx.fillRect(MAST_X - 26, GROUND - 12, 52, 12);
    // Operator cab at the top of the mast, just under the jib.
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(MAST_X - 14, 56, 28, 24);
    ctx.fillStyle = '#9fd4e8';
    ctx.fillRect(MAST_X - 10, 60, 20, 11);
    // Apex (A-frame) above the mast.
    ctx.fillStyle = '#e8a81c';
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(MAST_X - MAST_W / 2, 52); ctx.lineTo(MAST_X, 16); ctx.lineTo(MAST_X + MAST_W / 2, 52);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    // Jib: mast to just past the pivot.
    ctx.fillStyle = '#e8a81c';
    ctx.fillRect(MAST_X - MAST_W / 2, JIB_Y, jibEnd - (MAST_X - MAST_W / 2), JIB_H);
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 3;
    ctx.strokeRect(MAST_X - MAST_W / 2, JIB_Y, jibEnd - (MAST_X - MAST_W / 2), JIB_H);
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = MAST_X + 30; x < jibEnd - 8; x += 40) {
      ctx.moveTo(x, JIB_Y); ctx.lineTo(x, JIB_Y + JIB_H);
    }
    ctx.stroke();
    // Counter-jib + counterweight on the back of the mast.
    ctx.fillStyle = '#e8a81c';
    ctx.fillRect(8, JIB_Y, MAST_X - MAST_W / 2 - 8, JIB_H);
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 3;
    ctx.strokeRect(8, JIB_Y, MAST_X - MAST_W / 2 - 8, JIB_H);
    ctx.fillStyle = '#5a5a5a';
    ctx.fillRect(12, JIB_Y + JIB_H, 26, 34);
    ctx.strokeStyle = '#222'; ctx.lineWidth = 2;
    ctx.strokeRect(12, JIB_Y + JIB_H, 26, 34);
    // Tie bars from the apex to the jib tip and to the counterweight.
    ctx.strokeStyle = '#7a4d12'; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(MAST_X, 20); ctx.lineTo(jibEnd - 4, JIB_Y);
    ctx.moveTo(MAST_X, 20); ctx.lineTo(25, JIB_Y);
    ctx.stroke();
    // Chain links + ball.
    ctx.strokeStyle = '#4a4a4a'; ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(ball.chain[0].x, ball.chain[0].y);
    for (let i = 1; i < ball.chain.length; i++) ctx.lineTo(ball.chain[i].x, ball.chain[i].y);
    ctx.stroke();
    // Trolley block on the jib at the pivot — the chain hangs from it.
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(pivot.x - 13, JIB_Y - 6, 26, 22);
    ctx.strokeStyle = '#111'; ctx.lineWidth = 2;
    ctx.strokeRect(pivot.x - 13, JIB_Y - 6, 26, 22);
    // Drag cue above the trolley: grip arrows + DRAG label so a
    // first-time player can find the crane slide. (The crane drag was
    // the only way to win before, and nothing in the game mentioned it.)
    ctx.fillStyle = '#1d1a16';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('◀ DRAG ▶', pivot.x, JIB_Y - 12);
    ctx.textAlign = 'left';
    // Ball.
    const b = ball.ball;
    const g = ctx.createRadialGradient(b.x - 10, b.y - 12, 4, b.x, b.y, b.radius);
    g.addColorStop(0, '#6a6f78'); g.addColorStop(1, '#22252b');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.radius, 0, 6.29); ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.radius, 0, 6.29); ctx.stroke();
    // Boxes.
    for (const box of boxes) {
      const pts = box.points;
      if (pts.some((p) => p.dead)) continue;
      const broken = box.sticks.filter((s) => s.broken).length;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.fillStyle = box.gold ? '#e8b800' : box.color;
      ctx.fill();
      ctx.strokeStyle = box.gold ? '#8a6d00' : '#5a3a14'; ctx.lineWidth = 3; ctx.stroke();
      // X brace.
      ctx.strokeStyle = 'rgba(90,58,20,0.55)'; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[2].x, pts[2].y);
      ctx.moveTo(pts[1].x, pts[1].y); ctx.lineTo(pts[3].x, pts[3].y);
      ctx.stroke();
      // Crack marks on damaged boxes.
      if (broken > 0) {
        ctx.strokeStyle = '#3a2410'; ctx.lineWidth = 2;
        const c = boxCenter(box);
        ctx.beginPath();
        ctx.moveTo(c.x - 12, c.y - 8); ctx.lineTo(c.x - 2, c.y + 2); ctx.lineTo(c.x + 8, c.y - 6);
        if (broken > 2) { ctx.moveTo(c.x + 14, c.y + 10); ctx.lineTo(c.x + 4, c.y + 2); }
        ctx.stroke();
      }
      const isTnt = tnts.indexOf(box) !== -1;
      if (isTnt) {
        ctx.fillStyle = '#fff'; ctx.font = 'bold 15px sans-serif';
        ctx.textAlign = 'center'; ctx.fillText('TNT', boxCenter(box).x, boxCenter(box).y + 5); ctx.textAlign = 'left';
      }
      if (box.gold) {
        ctx.fillStyle = '#5a4700'; ctx.font = 'bold 15px sans-serif';
        ctx.textAlign = 'center'; ctx.fillText('GOLD', boxCenter(box).x, boxCenter(box).y + 5); ctx.textAlign = 'left';
      }
    }
    // Goal line for the tower challenge (drawn after the boxes so the
    // label always stays legible over the rubble).
    if (challenge === 'tower') {
      ctx.fillStyle = 'rgba(200,40,30,0.85)';
      ctx.fillRect(660, 520, 360, 6);
      ctx.fillStyle = 'rgba(20,16,12,0.6)';
      ctx.fillRect(660, 482, 360, 30);
      ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#ffd23e';
      ctx.fillText('FLATTEN BELOW THIS LINE', 668, 505);
    }
    // Debris.
    for (const d of world.debris) {
      ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.rot);
      ctx.globalAlpha = Math.max(0, d.life);
      ctx.fillStyle = '#7a5a30'; ctx.fillRect(-d.w / 2, -d.h / 2, d.w, d.h);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    // Dust.
    for (const d of world.dust) {
      ctx.globalAlpha = Math.max(0, d.life) * 0.7;
      ctx.fillStyle = d.color;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 6.29); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // ---- main loop ----
  let last = 0, acc = 0;
  function frame(ts) {
    if (!running && !SHOT) { draw(); return; }
    requestAnimationFrame(frame);
    if (!last) last = ts;
    acc += Math.min(50, ts - last); last = ts;
    while (acc >= 16.7) {
      acc -= 16.7;
      stepOnce();
    }
    draw();
  }

  function stepOnce() {
    steps++;
    world.step();
    // A fast ball smashes what it touches: the GOLD block's own sticks,
    // and the inter-floor 'link' sticks of a tower. A link hit severs
    // the WHOLE joint (all 4 links between the same two floors), so the
    // frame above loses its footing and comes down instead of just
    // getting dented. (Before this, a full-power swing did 0 damage —
    // the ball only pushed the tower as a rigid body.)
    const bv = ball.ball;
    const bspeed = Math.hypot(bv.x - bv.px, bv.y - bv.py);
    if (bspeed > 2.5 && running) {
      for (const box of boxes) {
        for (const s of box.sticks) {
          if (s.broken || s.kind === 'chain') continue;
          if (!box.gold && s.kind !== 'link') continue;
          const mx = (s.a.x + s.b.x) / 2, my = (s.a.y + s.b.y) / 2;
          if (Math.hypot(mx - bv.x, my - bv.y) < bv.radius + 40) {
            s.broken = true;
            world.spawnDust(mx, my, 3, '#8a7a5a');
          }
        }
      }
      const hitJoints = new Set();
      for (const s of world.sticks) {
        if (s.broken || s.kind !== 'link') continue;
        const mx = (s.a.x + s.b.x) / 2, my = (s.a.y + s.b.y) / 2;
        if (Math.hypot(mx - bv.x, my - bv.y) < bv.radius + 40) hitJoints.add(s.joint);
      }
      if (hitJoints.size) {
        for (const s of world.sticks) {
          if (s.kind === 'link' && hitJoints.has(s.joint)) s.broken = true;
        }
      }
    }
    const broken = world.brokenCount();
    if (broken > brokenSeen) { damage += broken - brokenSeen; brokenSeen = broken; }
    if (started && challenge !== 'free') {
      timeLeft -= 1 / 60;
      if (timeLeft <= 0 && !won) { endGame(false, 'TIME UP!'); }
      if (challenge === 'deadeye' && swings >= swingsMax && !won && !started) { /* noop */ }
      if (challenge === 'deadeye' && swings >= swingsMax && !won) {
        const gold = boxes.find((bb) => bb.gold);
        if (gold && !gold.sticks.every((s) => s.broken)) endGame(false, 'OUT OF SWINGS!');
      }
      if (challenge === 'chain' && swings >= swingsMax && tntLeft === 0 && !won) {
        // Give the chain 8s to finish toppling before calling it.
        if (steps > 60 * 12) endGame(false, 'CHAIN FAILED!');
      }
    }
    checkWin();
    if (steps % 30 === 0) updateHud();
  }

  // Rotate a box around (px0, py0) by `angle` (radians, positive tips
  // the top to the right) and give it a continuing angular velocity of
  // `spin` rad/step by offsetting its previous positions backwards.
  function tiltBox(box, angle, px0, py0, spin) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const cos2 = Math.cos(angle - spin), sin2 = Math.sin(angle - spin);
    for (const p of box.points) {
      const dx = p.x - px0, dy = p.y - py0;
      p.x = px0 + dx * cos - dy * sin;
      p.y = py0 + dx * sin + dy * cos;
      p.px = px0 + dx * cos2 - dy * sin2;
      p.py = py0 + dx * sin2 + dy * cos2;
    }
  }

  // ---- shot mode: scripted, deterministic, frozen frame ----
  function runShot() {
    challenge = SHOT === 'cover' ? 'tower' : SHOT;
    buildScene(challenge);
    const c = CHALLENGES[challenge];
    if (SHOT === 'cover') {
      // Pull the ball back modestly and let it swing into the tower; blow the base.
      // Freeze MID-collapse: the tower leaning, blocks in the air, dust up.
      ball.ball.x = 470; ball.ball.y = 300; ball.ball.px = 455; ball.ball.py = 300;
      for (let i = 0; i < 25; i++) world.step();
      placeTnt(780, GROUND - 120); detonate();
      for (let i = 0; i < 28; i++) world.step();
    } else if (SHOT === 'chain') {
      // Blow the tower, then stage the wave mid-fall: dominoes at
      // progressive angles (first down, last still up), the wall
      // toppling right, ball mid-swing. Freeze early (18 steps) so
      // dust and debris are still in the air.
      // boxes: 0-3 tower, 4-8 dominoes, 9-11 wall.
      placeTnt(600, GROUND - 100); detonate();
      const domAngles = [1.15, 0.85, 0.5, 0.2, 0.05];
      for (let i = 0; i < 5; i++) {
        const d = boxes[4 + i];
        const c = boxCenter(d);
        tiltBox(d, domAngles[i], c.x, GROUND, 0.045);
      }
      const wallAngles = [0.55, 0.35, 0.2];
      for (let i = 0; i < 3; i++) {
        const w = boxes[9 + i];
        const c = boxCenter(w);
        tiltBox(w, wallAngles[i], c.x + 23, GROUND, 0.03);
      }
      world.spawnDust(820, 580, 22, '#8a7a5a');
      world.spawnDust(1010, 580, 14, '#8a7a5a');
      world.spawnDust(600, 560, 10, '#ffcf5a');
      world.spawnDebris(820, 570, 8);
      ball.ball.x = 430; ball.ball.y = 280; ball.ball.px = 415; ball.ball.py = 280;
      for (let i = 0; i < 18; i++) world.step();
    } else if (SHOT === 'deadeye') {
      // Ball on the arc just left of the gold, flying right into it.
      // Freeze 5 steps in, right as it touches the gold — any later
      // and the ball has bounced up off the impact and away from it.
      ball.ball.x = 745; ball.ball.y = 500; ball.ball.px = 738; ball.ball.py = 500;
      for (let i = 0; i < 5; i++) world.step();
    } else {
      // free: ball mid-swing through a full yard, no TNT — keep it dense.
      // 38 steps so the ball is down among the blocks, not still high.
      ball.ball.x = 420; ball.ball.y = 320; ball.ball.px = 408; ball.ball.py = 320;
      for (let i = 0; i < 38; i++) world.step();
    }
    const broken = world.brokenCount();
    damage = broken;
    updateHud();
    draw();
    document.title = 'SHOT READY';
  }

  // ---- self-test ----
  function runSelfTest() {
    const results = [];
    let dbg = '';
    function t(name, fn) {
      try { results.push([name, !!fn()]); }
      catch (e) { results.push([name, false]); }
    }
    t('world-builds', () => {
      const w = makeWorld(800, 600, 500);
      w.addBox(400, 400, 60, 40, {});
      return w.points.length === 4 && w.sticks.length === 6;
    });
    t('gravity-pulls', () => {
      const w = makeWorld(800, 600, 500);
      const p = w.addPoint(100, 100, {});
      w.step(); w.step(); w.step();
      return p.y > 100;
    });
    t('ball-swings', () => {
      const w = makeWorld(800, 600, 500);
      const b = w.addBall(200, 50, 200, 25);
      b.ball.x = 320; b.ball.px = 320;
      const x0 = b.ball.x;
      for (let i = 0; i < 40; i++) w.step();
      return Math.abs(b.ball.x - x0) > 5;
    });
    t('tnt-blasts', () => {
      const w = makeWorld(800, 600, 500);
      const p = w.addPoint(400, 400, {});
      const y0 = p.y;
      w.blast(400, 430, 150, 16);
      w.step();
      return p.y < y0 - 2 || Math.abs(p.x - 400) > 2;
    });
    t('box-rests-on-ground', () => {
      const w = makeWorld(800, 600, 500);
      const b = w.addBox(400, 200, 60, 40, {});
      for (let i = 0; i < 240; i++) w.step();
      const c = { x: 0, y: 0 };
      for (const p of b.points) { c.x += p.x; c.y += p.y; }
      return (c.y / 4) > 450 && (c.y / 4) < 500;
    });
    t('tower-falls', () => {
      buildScene('tower');
      // Destroy the base floor and its links to floor 1: the frame above
      // loses its footing and must come down.
      for (const s of boxes[0].sticks) s.broken = true;
      for (const s of towerLinks.slice(0, 4)) s.broken = true;
      for (let i = 0; i < 240; i++) world.step();
      let down = 0;
      for (const b of boxes.slice(0, 5)) {
        if (boxCenter(b).y > 520) down++;
      }
      return down >= 3;
    });
    t('tower-win-detects', () => {
      buildScene('tower');
      for (const b of boxes.slice(0, 8)) {
        for (const p of b.points) { p.y = 560; p.py = 560; }
      }
      checkWin();
      return won === true;
    });
    t('gold-break-detects', () => {
      buildScene('deadeye');
      const gold = boxes.find((b) => b.gold);
      for (const s of gold.sticks) s.broken = true;
      checkWin();
      return won === true;
    });
    t('scaffold-stands', () => {
      buildScene('deadeye');
      for (let i = 0; i < 600; i++) world.step();
      const gold = boxes.find((b) => b.gold);
      const c = boxCenter(gold);
      dbg += ' scaffold gold=(' + Math.round(c.x) + ',' + Math.round(c.y) + ') dmg=' + damage + ' broken=' + world.sticks.filter((s) => s.broken).length + ';';
      return c.y < 550 && Math.abs(c.x - 800) < 40 && !won;
    });
    t('tower-stands', () => {
      buildScene('tower');
      for (let i = 0; i < 600; i++) world.step();
      const top = boxCenter(boxes[7]);
      const bot = boxCenter(boxes[0]);
      dbg += ' tower top=(' + Math.round(top.x) + ',' + Math.round(top.y) + ') base=(' + Math.round(bot.x) + ',' + Math.round(bot.y) + ') dmg=' + damage + ' broken=' + world.sticks.filter((s) => s.broken).length + ';';
      return top.y < 330 && Math.abs(top.x - 780) < 40 && !won;
    });
    const passed = results.filter((r) => r[1]).length;
    const div = document.getElementById('selftest');
    div.style.display = 'block';
    div.textContent = 'SELFTEST ' + passed + '/' + results.length + ' ' +
      (passed === results.length ? 'PASS' : 'FAIL') + ' — ' +
      results.map((r) => r[0] + ':' + (r[1] ? 'ok' : 'FAIL')).join(' ') + dbg;
    console.log(div.textContent);
    document.title = 'SELFTEST ' + passed + '/' + results.length;
    return passed;
  }

  buildScene(challenge);
  if (SELFTEST) { runSelfTest(); }
  else if (SHOT) { runShot(); }
  else { requestAnimationFrame(frame); }
})();
