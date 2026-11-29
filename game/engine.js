// WRECKING YARD — custom verlet physics engine (no libraries).
// Points + sticks, gravity, ground friction, point repulsion so boxes
// can pile, stick breakage under strain, and radial blast impulses.

function makeWorld(width, height, groundY) {
  const world = {
    width, height, groundY,
    points: [], sticks: [], balls: [], dust: [], debris: [],
    gravity: 0.38, damping: 0.992, iterations: 9,
    time: 0,
  };

  world.addPoint = function (x, y, opts) {
    const p = {
      x, y, px: x, py: y,
      mass: (opts && opts.mass) || 1,
      radius: (opts && opts.radius) || 7,
      pinned: !!(opts && opts.pinned),
      dead: false,
    };
    world.points.push(p);
    return p;
  };

  world.addStick = function (a, b, opts) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const s = {
      a, b,
      rest: Math.hypot(dx, dy),
      strength: (opts && opts.strength) || 0.30,
      broken: false,
      kind: (opts && opts.kind) || 'wood',
    };
    world.sticks.push(s);
    return s;
  };

  // A rigid-ish box made of 4 corner points + 6 sticks (edges + diagonals).
  world.addBox = function (cx, cy, w, h, opts) {
    const o = opts || {};
    const hw = w / 2, hh = h / 2;
    const tl = world.addPoint(cx - hw, cy - hh, { mass: o.mass || 1, radius: 1 });
    const tr = world.addPoint(cx + hw, cy - hh, { mass: o.mass || 1, radius: 1 });
    const br = world.addPoint(cx + hw, cy + hh, { mass: o.mass || 1, radius: 1 });
    const bl = world.addPoint(cx - hw, cy + hh, { mass: o.mass || 1, radius: 1 });
    const str = o.strength || 0.30;
    const edges = [
      world.addStick(tl, tr, { strength: str, kind: o.kind || 'wood' }),
      world.addStick(tr, br, { strength: str, kind: o.kind || 'wood' }),
      world.addStick(br, bl, { strength: str, kind: o.kind || 'wood' }),
      world.addStick(bl, tl, { strength: str, kind: o.kind || 'wood' }),
      world.addStick(tl, br, { strength: str * 1.4, kind: o.kind || 'wood' }),
      world.addStick(tr, bl, { strength: str * 1.4, kind: o.kind || 'wood' }),
    ];
    const box = {
      points: [tl, tr, br, bl], sticks: edges,
      color: o.color || '#c98a3d', target: !!o.target,
      gold: !!o.gold, id: world.points.length,
    };
    return box;
  };

  // A heavy wrecking ball: one big point on a chain of small points
  // hanging from a fixed crane pivot.
  world.addBall = function (pivotX, pivotY, chainLen, ballRadius) {
    const links = 7;
    const pts = [];
    let prev = world.addPoint(pivotX, pivotY, { pinned: true, radius: 4 });
    pts.push(prev);
    for (let i = 1; i < links; i++) {
      const p = world.addPoint(pivotX, pivotY + (chainLen / links) * i, { mass: 0.6, radius: 4 });
      world.addStick(prev, p, { strength: 10, kind: 'chain' });
      pts.push(p); prev = p;
    }
    const ball = world.addPoint(pivotX, pivotY + chainLen, { mass: 9, radius: ballRadius });
    world.addStick(prev, ball, { strength: 10, kind: 'chain' });
    pts.push(ball);
    const b = { pivot: pts[0], ball, chain: pts, radius: ballRadius, dragged: false };
    world.balls.push(b);
    return b;
  };

  world.blast = function (x, y, radius, power) {
    let broken = 0;
    for (const p of world.points) {
      if (p.pinned || p.dead) continue;
      const dx = p.x - x, dy = p.y - y;
      const d = Math.hypot(dx, dy);
      if (d < radius && d > 0.01) {
        const f = (1 - d / radius) * power / p.mass;
        p.px -= (dx / d) * f;
        p.py -= (dy / d) * f;
      }
    }
    for (const s of world.sticks) {
      if (s.broken || s.kind === 'chain') continue;
      const mx = (s.a.x + s.b.x) / 2, my = (s.a.y + s.b.y) / 2;
      if (Math.hypot(mx - x, my - y) < radius * 0.45) { s.broken = true; broken++; }
    }
    world.spawnDust(x, y, 26, '#8a7a5a');
    world.spawnDust(x, y, 12, '#ffcf5a');
    return broken;
  };

  world.spawnDust = function (x, y, n, color) {
    for (let i = 0; i < n; i++) {
      world.dust.push({
        x, y,
        vx: (Math.random() - 0.5) * 5, vy: (Math.random() - 0.7) * 4,
        life: 1, decay: 0.02 + Math.random() * 0.03,
        r: 3 + Math.random() * 7, color,
      });
    }
  };

  world.spawnDebris = function (x, y, n) {
    for (let i = 0; i < n; i++) {
      world.debris.push({
        x, y, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 8,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3,
        life: 1, w: 4 + Math.random() * 8, h: 3 + Math.random() * 5,
      });
    }
  };

  function solveStick(s) {
    if (s.broken) return;
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
    const d = Math.hypot(dx, dy) || 0.0001;
    const strain = Math.abs(d - s.rest) / s.rest;
    if (strain > s.strength) {
      s.broken = true;
      world.spawnDust((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, 4, '#7a6a4a');
      return;
    }
    const diff = (d - s.rest) / d;
    const wa = s.a.pinned ? 0 : 1 / s.a.mass;
    const wb = s.b.pinned ? 0 : 1 / s.b.mass;
    const sum = wa + wb;
    if (sum === 0) return;
    const ox = dx * diff * 0.5, oy = dy * diff * 0.5;
    s.a.x += ox * (wa / sum) * 2 * 0.5 * 2;
    s.a.y += oy * (wa / sum) * 2 * 0.5 * 2;
    s.b.x -= ox * (wb / sum) * 2 * 0.5 * 2;
    s.b.y -= oy * (wb / sum) * 2 * 0.5 * 2;
  }

  function collidePoints(applyFriction) {
    const pts = world.points;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      if (a.dead) continue;
      for (let j = i + 1; j < pts.length; j++) {
        const b = pts[j];
        if (b.dead) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const minD = a.radius + b.radius;
        const d2 = dx * dx + dy * dy;
        if (d2 < minD * minD && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const push = (minD - d) / d * 0.5;
          const wa = a.pinned ? 0 : 1 / a.mass;
          const wb = b.pinned ? 0 : 1 / b.mass;
          const sum = wa + wb;
          if (sum === 0) continue;
          a.x -= dx * push * (wa / sum) * 2;
          a.y -= dy * push * (wa / sum) * 2;
          b.x += dx * push * (wb / sum) * 2;
          b.y += dy * push * (wb / sum) * 2;
          // Box-on-box friction (once per step, on the last iteration):
          // blend the two points' horizontal velocities toward their
          // mass-weighted average so stacked boxes don't slide off.
          if (applyFriction) {
            const vax = a.x - a.px, vbx = b.x - b.px;
            const avg = (vax * wa + vbx * wb) / sum;
            const f = 0.3;
            if (!a.pinned) a.px = a.x - (vax + (avg - vax) * f);
            if (!b.pinned) b.px = b.x - (vbx + (avg - vbx) * f);
          }
        }
      }
    }
  }

  // Substepped: 3 small steps per frame so fast points can't tunnel
  // through the thin (radius-1) box-corner collision wall.
  world.step = function () {
    world.time++;
    const SUB = 3;
    for (let s = 0; s < SUB; s++) {
      for (const p of world.points) {
        if (p.pinned || p.dead) continue;
        const vx = (p.x - p.px) * world.damping;
        const vy = (p.y - p.py) * world.damping;
        p.px = p.x; p.py = p.y;
        p.x += vx;
        p.y += vy + world.gravity / SUB;
      }
      for (let k = 0; k < world.iterations; k++) {
        for (const st of world.sticks) solveStick(st);
        for (const p of world.points) {
          if (p.dead) continue;
          if (p.y > world.groundY - p.radius) {
            p.y = world.groundY - p.radius;
            p.px += (p.x - p.px) * 0.25; // ground friction
          }
          if (p.x < p.radius) p.x = p.radius;
          if (p.x > world.width - p.radius) p.x = world.width - p.radius;
          if (p.y < p.radius) p.y = p.radius;
        }
      }
      // Collision once per substep, AFTER the sticks converge — running
      // it inside the iteration loop ratchets stacked points upward and
      // then lets them tunnel through each other.
      collidePoints(true);
    }
    for (const d of world.dust) {
      d.x += d.vx; d.y += d.vy; d.vy += 0.08; d.life -= d.decay;
    }
    world.dust = world.dust.filter((d) => d.life > 0);
    for (const d of world.debris) {
      d.x += d.vx; d.y += d.vy; d.vy += 0.35; d.rot += d.vr; d.life -= 0.012;
      if (d.y > world.groundY - 2) { d.y = world.groundY - 2; d.vy *= -0.4; d.vx *= 0.7; }
    }
    world.debris = world.debris.filter((d) => d.life > 0);
  };

  world.brokenCount = function () {
    let n = 0;
    for (const s of world.sticks) if (s.broken && s.kind !== 'chain') n++;
    return n;
  };

  return world;
}

// Export for Node self-test / main.ts (browser loads via <script>).
if (typeof module !== 'undefined') module.exports = { makeWorld };
