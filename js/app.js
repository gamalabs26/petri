/* ═══════════════════════════════════════════════
   PETRI — El ecosistema en tu pantalla.
   Simulador de vida artificial con evolución
   darwiniana REAL corriendo en canvas:
   · Criaturas con genoma (velocidad, tamaño,
     percepción, dieta, metabolismo) → el color
     se deriva del genoma.
   · Ecosistema de 3 niveles: algas (logístico),
     herbívoros, depredadores.
   · Reproducción asexual con mutación gaussiana.
   · Sin función de aptitud: la selección EMERGE
     de la física de la energía.
   · Cero dependencias, cero assets.
   ═══════════════════════════════════════════════ */

'use strict';

/* ─────────── CONFIGURACIÓN (todo afinable aquí) ─────────── */

const CFG = {
  algaR: 2.3, algaE: 32,
  algaK: 700, algaGrow: 0.030, algaSeed: 440,
  herbSeed: 150, predSeed: 20,
  cell: 54,                 /* rejilla espacial (px) */
  basal: 0.013,             /* costo por unidad de tamaño² */
  moveK: 0.018,             /* costo por velocidad²·tamaño */
  senseK: 0.0012,           /* costo lineal por percepción (bajo: evita erosión suicida) */
  effCostRed: 0.42,         /* cuánto abarata la eficiencia */
  effSpeedRed: 0.32,        /* cuánto frena la eficiencia */
  reproBase: 36, reproSizeK: 3.5, reproGive: 0.47, minAge: 65, predReproExtra: 0,
  killGain: 0.35, killBonus: 74, killCap: 250, preyEdge: 1.05, digest: 30, predSpeedBonus: 1.3,
  meteorR: 74, sterileLife: 460, sterileDmg: 0.55,
  maxCreatures: 340, maxAlgae: 1000,
  sampleEvery: 14, histLen: 200,
  gene: {
    speed: { min: 0.30, max: 2.4 },
    size:  { min: 3.0,  max: 11  },
    sense: { min: 22,   max: 100 },
    diet:  { min: 0,    max: 1   },
    eff:   { min: 0,    max: 1   },
  },
};

/* ─────────── UTILIDADES ─────────── */

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
function randn() {                /* normal estándar (Box-Muller) */
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185 * v);
}

/* ─────────── ESTADO GLOBAL ─────────── */

const world = {
  w: 0, h: 0, cx: 0, cy: 0, R: 0,   /* caja de Petri circular */
  running: false, steps: 1,
  envMult: 1, env: 'normal',        /* sequía / abundancia */
  tick: 0, maxGen: 1, born: 0,
  algaAcc: 0,
};

let algae = [];
let creatures = [];
let sterile = [];
let flashes = [];
let inspected = null;
let hoverPos = null;

const hist = { alga: [], herb: [], pred: [] };
const avg = { herb: null, pred: null };

/* ─────────── CANVAS ─────────── */

const canvas = document.getElementById('dish');
const ctx = canvas.getContext('2d', { alpha: false });
let DPR = 1;

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  world.w = window.innerWidth;
  world.h = window.innerHeight;
  canvas.width = Math.floor(world.w * DPR);
  canvas.height = Math.floor(world.h * DPR);
  canvas.style.width = world.w + 'px';
  canvas.style.height = world.h + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  world.cx = world.w / 2;
  world.cy = world.h / 2;
  world.R = Math.min(world.w, world.h) * 0.46;
}
window.addEventListener('resize', resize);
resize();

/* ─────────── COLOR DERIVADO DEL GENOMA ─────────── */
/* matiz = dieta (herbívoro teal → depredador coral),
   saturación = velocidad, luminosidad = tamaño.       */

function recolor(c) {
  const g = c.g;
  const hue = (172 - g.diet * 196 + 360) % 360;
  const sn = (g.speed - 0.3) / 2.7;
  const zn = (g.size - 2.5) / 8.5;
  const sat = Math.round(46 + sn * 48);
  const lig = Math.round(48 + zn * 16);
  c.colCore = `hsla(${hue.toFixed(0)},${sat}%,${lig}%,0.95)`;
  c.colGlow = `hsla(${hue.toFixed(0)},${sat}%,${Math.min(lig + 8, 72)}%,0.17)`;
}

/* ─────────── CRIATURAS ─────────── */

function makeCreature(x, y, g, energy, gen) {
  const c = { x, y, vx: rand(-0.4, 0.4), vy: rand(-0.4, 0.4), g, energy, age: 0, gen, dead: false, cool: 0 };
  recolor(c);
  return c;
}

function seedGenome(kind) {
  if (kind === 'pred') {
    return {
      speed: rand(2.1, 2.4), size: rand(4.2, 5.6), sense: rand(56, 80),
      diet: rand(0.72, 0.92), eff: rand(0.12, 0.35),
    };
  }
  return {
    speed: rand(1.0, 1.8), size: rand(3.4, 5.0), sense: rand(34, 58),
    diet: rand(0.05, 0.34), eff: rand(0.3, 0.6),
  };
}

function mutate(g) {
  const G = CFG.gene, out = {};
  for (const k in G) {
    const range = G[k].max - G[k].min;
    out[k] = clamp(g[k] + randn() * 0.08 * range, G[k].min, G[k].max);
  }
  return out;
}

function reproThreshold(c) {
  return CFG.reproBase + CFG.reproSizeK * c.g.size * c.g.size + (c.g.diet >= 0.5 ? CFG.predReproExtra : 0);
}

/* ─────────── SIEMBRA ─────────── */

function randInDish(margin) {
  const a = Math.random() * 6.283185;
  const r = Math.sqrt(Math.random()) * (world.R - (margin || 0));
  return { x: world.cx + Math.cos(a) * r, y: world.cy + Math.sin(a) * r };
}

function seed() {
  algae = []; creatures = []; sterile = []; flashes = [];
  world.tick = 0; world.maxGen = 1; world.born = 0;
  hist.alga.length = 0; hist.herb.length = 0; hist.pred.length = 0;
  for (let i = 0; i < CFG.algaSeed; i++) spawnAlga();
  for (let i = 0; i < CFG.herbSeed; i++) {
    const p = randInDish(20);
    creatures.push(makeCreature(p.x, p.y, seedGenome('herb'), rand(80, 150), 1));
  }
  for (let i = 0; i < CFG.predSeed; i++) {
    const p = randInDish(20);
    creatures.push(makeCreature(p.x, p.y, seedGenome('pred'), rand(150, 230), 1));
  }
}

function spawnAlga() {
  if (algae.length >= CFG.maxAlgae) return;
  const p = randInDish(4);
  for (const s of sterile) {                 /* no germina en zona estéril */
    if ((p.x - s.x) ** 2 + (p.y - s.y) ** 2 < s.r * s.r) return;
  }
  algae.push({ x: p.x, y: p.y, h: 118 + rand(-14, 22) });
}

/* ─────────── REJILLA ESPACIAL ─────────── */

const GRID_COLS = 4096;   /* clave entera: fila·COLS + columna (con sesgo +2000) */
const keyOf = (x, y) => (((y / CFG.cell) | 0) + 2000) * GRID_COLS + (((x / CFG.cell) | 0) + 2000);

function buildGrid(list) {
  const g = new Map();
  for (const it of list) {
    if (it.dead) continue;
    const k = keyOf(it.x, it.y);
    let arr = g.get(k);
    if (!arr) { arr = []; g.set(k, arr); }
    arr.push(it);
  }
  return g;
}

function eachNeighbor(grid, x, y, cb) {
  const c0 = ((x / CFG.cell) | 0) + 2000, r0 = ((y / CFG.cell) | 0) + 2000;
  for (let dr = -1; dr <= 1; dr++) {
    const base = (r0 + dr) * GRID_COLS;
    for (let dc = -1; dc <= 1; dc++) {
      const arr = grid.get(base + c0 + dc);
      if (arr) for (let i = 0; i < arr.length; i++) cb(arr[i]);
    }
  }
}

let algaGrid = null, creatureGrid = null;

/* ─────────── ZONAS ESTÉRILES ─────────── */

function sterileDamageAt(x, y) {
  for (const s of sterile) {
    if ((x - s.x) ** 2 + (y - s.y) ** 2 < s.r * s.r) return CFG.sterileDmg * (s.life / CFG.sterileLife);
  }
  return 0;
}

/* ─────────── FÍSICA DE UNA CRIATURA ─────────── */

function stepCreature(c) {
  c.age++;
  if (c.cool > 0) c.cool--;
  const g = c.g;
  const isPred = g.diet >= 0.5;
  const eMax = g.speed * (1 - CFG.effSpeedRed * g.eff) * (isPred ? CFG.predSpeedBonus : 1);
  const hunting = isPred && c.cool === 0;   /* mientras digiere no caza ni come */
  const s2 = g.sense * g.sense;
  /* SELECCIÓN DISRUPTIVA: la dieta a medias es pésima en ambas estrategias.
     El herbívoro puro (dieta→0) digiere algas; el carnívoro puro (dieta→1) caza.
     Esto empuja la dieta a los extremos y mantiene separados los dos nichos. */
  const herbEff = clamp(1 - Math.pow(g.diet / 0.5, 3), 0.06, 1);
  const predEff = clamp(1 - Math.pow((1 - g.diet) / 0.5, 3), 0.06, 1);

  let dx = 0, dy = 0;   /* dirección deseada */

  if (!isPred) {
    /* HERBÍVORO: busca alga cercana */
    let bestD = s2, bx = 0, by = 0, found = false;
    eachNeighbor(algaGrid, c.x, c.y, (a) => {
      const ddx = a.x - c.x, ddy = a.y - c.y, d = ddx * ddx + ddy * ddy;
      if (d < bestD) { bestD = d; bx = ddx; by = ddy; found = true; }
    });
    if (found) { const m = Math.sqrt(bestD) || 1; dx += bx / m; dy += by / m; }
    /* huye del depredador más cercano (peso fuerte y creciente con la cercanía) */
    let tD = s2, tx = 0, ty = 0, threat = false;
    eachNeighbor(creatureGrid, c.x, c.y, (o) => {
      if (o === c || o.dead || o.g.diet < 0.5) return;
      if (o.g.size < g.size * CFG.preyEdge) return;      /* solo temo a lo que puede comerme */
      const ddx = o.x - c.x, ddy = o.y - c.y, d = ddx * ddx + ddy * ddy;
      if (d < tD) { tD = d; tx = ddx; ty = ddy; threat = true; }
    });
    if (threat) {
      const m = Math.sqrt(tD) || 1;
      const w = 2.4 * (1 - Math.sqrt(tD) / g.sense);
      dx -= (tx / m) * (1 + w); dy -= (ty / m) * (1 + w);
    }
  } else if (hunting) {
    /* DEPREDADOR (sin digerir): caza a la presa comestible más cercana */
    let bestD = s2, bx = 0, by = 0, found = false;
    eachNeighbor(creatureGrid, c.x, c.y, (o) => {
      if (o === c || o.dead) return;
      if (o.g.size >= g.size * CFG.preyEdge) return;     /* cazo lo que mi cuerpo alcanza (incl. depredadores menores) */
      const ddx = o.x - c.x, ddy = o.y - c.y, d = ddx * ddx + ddy * ddy;
      if (d < bestD) { bestD = d; bx = ddx; by = ddy; found = true; }
    });
    if (found) { const m = Math.sqrt(bestD) || 1; dx += (bx / m) * 1.4; dy += (by / m) * 1.4; }
  }

  /* deambular */
  dx += (Math.random() - 0.5) * 0.5;
  dy += (Math.random() - 0.5) * 0.5;

  /* contención en el borde de la caja */
  const rx = c.x - world.cx, ry = c.y - world.cy;
  const rr = Math.sqrt(rx * rx + ry * ry);
  if (rr > world.R * 0.9) {
    const push = (rr - world.R * 0.9) / (world.R * 0.1);
    dx -= (rx / (rr || 1)) * push * 2.2;
    dy -= (ry / (rr || 1)) * push * 2.2;
  }

  /* dirección → velocidad objetivo, giro suave */
  const dm = Math.hypot(dx, dy);
  if (dm > 0.001) {
    const tvx = (dx / dm) * eMax, tvy = (dy / dm) * eMax;
    c.vx += (tvx - c.vx) * 0.09;
    c.vy += (tvy - c.vy) * 0.09;
  }
  const sp = Math.hypot(c.vx, c.vy);
  if (sp > eMax) { c.vx = c.vx / sp * eMax; c.vy = c.vy / sp * eMax; }
  c.x += c.vx; c.y += c.vy;

  /* dura contención */
  const nrx = c.x - world.cx, nry = c.y - world.cy, nrr = Math.hypot(nrx, nry);
  if (nrr > world.R) { c.x = world.cx + nrx / nrr * world.R; c.y = world.cy + nry / nrr * world.R; }

  /* costo metabólico */
  const spd = Math.hypot(c.vx, c.vy);
  let cost = CFG.basal * g.size * g.size + CFG.moveK * spd * spd * g.size + CFG.senseK * g.sense;
  cost *= (1 - CFG.effCostRed * g.eff);
  cost += sterileDamageAt(c.x, c.y);
  c.energy -= cost;

  /* comer */
  if (!isPred) {
    const reach = g.size * 1.4 + CFG.algaR;   /* boca proporcional al cuerpo */
    const r2 = reach * reach;
    const bite = CFG.algaE * herbEff * clamp(g.size / 4.5, 0.45, 1.7); /* cuerpo grande = más nutrición por alga */
    eachNeighbor(algaGrid, c.x, c.y, (a) => {
      if (a.dead) return;
      if ((a.x - c.x) ** 2 + (a.y - c.y) ** 2 < r2) {
        a.dead = true; c.energy += bite;
      }
    });
  } else if (hunting) {
    let victim = null, vd = 1e9;
    eachNeighbor(creatureGrid, c.x, c.y, (o) => {
      if (o === c || o.dead) return;
      if (o.g.size >= g.size * CFG.preyEdge) return;
      const reach = (g.size + o.g.size) * 0.7;
      const d = (o.x - c.x) ** 2 + (o.y - c.y) ** 2;
      if (d < reach * reach && d < vd) { vd = d; victim = o; }
    });
    if (victim) {                                   /* una presa por caza, luego digiere */
      victim.dead = true;
      c.energy += Math.min((victim.energy * CFG.killGain + CFG.killBonus) * predEff, CFG.killCap);
      c.cool = CFG.digest;
    }
  }

  /* tope de energía: sin acaparar (evita el estallido de reproducción tras el tope) */
  const thr = reproThreshold(c);
  if (c.energy > thr * 1.6) c.energy = thr * 1.6;

  /* reproducción asexual con mutación */
  if (c.energy >= thr && c.age > CFG.minAge && creatures.length < CFG.maxCreatures) {
    const childE = c.energy * CFG.reproGive;
    c.energy -= childE;
    const ng = mutate(g);
    const ang = Math.random() * 6.283185;
    const child = makeCreature(
      c.x + Math.cos(ang) * (g.size + 2), c.y + Math.sin(ang) * (g.size + 2),
      ng, childE, c.gen + 1
    );
    creatures.push(child);
    world.born++;
    if (c.gen + 1 > world.maxGen) world.maxGen = c.gen + 1;
  }

  /* muerte */
  if (c.energy <= 0) {
    c.dead = true;
    if (Math.random() < 0.35 && sterileDamageAt(c.x, c.y) === 0) {   /* descomposición → nutriente */
      algae.push({ x: c.x, y: c.y, h: 118 + rand(-14, 22) });
    }
  }
}

/* ─────────── UN TICK DE SIMULACIÓN ─────────── */

function tick() {
  world.tick++;

  /* crecimiento logístico de algas */
  const N = algae.length;
  world.algaAcc += CFG.algaGrow * N * (1 - N / CFG.algaK) * world.envMult;
  if (world.algaAcc < 0) world.algaAcc = 0;   /* sin deriva negativa que estanque el rebrote */
  while (world.algaAcc >= 1) { spawnAlga(); world.algaAcc -= 1; }

  for (let i = 0; i < creatures.length; i++) {
    if (!creatures[i].dead) stepCreature(creatures[i]);
  }

  /* limpiar muertos */
  if (world.tick % 2 === 0) {
    algae = algae.filter(a => !a.dead);
    creatures = creatures.filter(c => !c.dead);
  }

  /* zonas estériles envejecen */
  for (const s of sterile) s.life--;
  sterile = sterile.filter(s => s.life > 0);

  /* muestreo para gráfica + promedios */
  if (world.tick % CFG.sampleEvery === 0) sample();
}

function sample() {
  let herb = 0, pred = 0;
  let hv = 0, hz = 0, hs = 0, pv = 0, pz = 0, ps = 0;
  for (const c of creatures) {
    if (c.dead) continue;
    if (c.g.diet < 0.5) { herb++; hv += c.g.speed; hz += c.g.size; hs += c.g.sense; }
    else { pred++; pv += c.g.speed; pz += c.g.size; ps += c.g.sense; }
  }
  push(hist.alga, algae.length);
  push(hist.herb, herb);
  push(hist.pred, pred);
  avg.herb = herb ? { v: hv / herb, z: hz / herb, s: hs / herb, n: herb } : null;
  avg.pred = pred ? { v: pv / pred, z: pz / pred, s: ps / pred, n: pred } : null;
}
function push(arr, v) { arr.push(v); if (arr.length > CFG.histLen) arr.shift(); }

/* ─────────── METEORITO ─────────── */

function meteor(x, y) {
  const dx = x - world.cx, dy = y - world.cy;
  if (dx * dx + dy * dy > world.R * world.R) return;      /* solo dentro de la caja */
  const R = CFG.meteorR, r2 = R * R;
  for (const c of creatures) if (!c.dead && (c.x - x) ** 2 + (c.y - y) ** 2 < r2) c.dead = true;
  for (const a of algae) if (!a.dead && (a.x - x) ** 2 + (a.y - y) ** 2 < r2) a.dead = true;
  sterile.push({ x, y, r: R * 1.28, life: CFG.sterileLife });
  flashes.push({ x, y, t: 0 });
}

/* ─────────── RENDER ─────────── */

function draw() {
  ctx.fillStyle = '#05080a';
  ctx.fillRect(0, 0, world.w, world.h);

  /* anillos de la caja de Petri */
  ctx.save();
  ctx.strokeStyle = 'rgba(94,234,212,0.09)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(world.cx, world.cy, world.R, 0, 6.2832); ctx.stroke();
  ctx.strokeStyle = 'rgba(94,234,212,0.05)';
  ctx.beginPath(); ctx.arc(world.cx, world.cy, world.R * 0.66, 0, 6.2832); ctx.stroke();
  ctx.beginPath(); ctx.arc(world.cx, world.cy, world.R * 0.33, 0, 6.2832); ctx.stroke();
  ctx.restore();

  /* zonas estériles (cráter tóxico) */
  for (const s of sterile) {
    const a = 0.22 * (s.life / CFG.sterileLife);
    const gr = ctx.createRadialGradient(s.x, s.y, s.r * 0.2, s.x, s.y, s.r);
    gr.addColorStop(0, `rgba(120,20,24,${a * 1.4})`);
    gr.addColorStop(1, 'rgba(120,20,24,0)');
    ctx.fillStyle = gr;
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.2832); ctx.fill();
  }

  /* organismos bioluminiscentes (mezcla aditiva) */
  ctx.globalCompositeOperation = 'lighter';
  for (const a of algae) {
    if (a.dead) continue;
    ctx.fillStyle = `hsla(${a.h},70%,58%,0.85)`;
    ctx.beginPath(); ctx.arc(a.x, a.y, CFG.algaR, 0, 6.2832); ctx.fill();
  }
  for (const c of creatures) {
    if (c.dead) continue;
    ctx.fillStyle = c.colGlow;
    ctx.beginPath(); ctx.arc(c.x, c.y, c.g.size * 2.3, 0, 6.2832); ctx.fill();
    ctx.fillStyle = c.colCore;
    ctx.beginPath(); ctx.arc(c.x, c.y, c.g.size, 0, 6.2832); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';

  /* destello de impacto */
  for (const f of flashes) {
    f.t += 1;
    const p = f.t / 22;
    const rr = CFG.meteorR * (0.4 + p * 1.7);
    ctx.strokeStyle = `rgba(255,${180 - p * 120},120,${(1 - p) * 0.8})`;
    ctx.lineWidth = 3 * (1 - p) + 0.5;
    ctx.beginPath(); ctx.arc(f.x, f.y, rr, 0, 6.2832); ctx.stroke();
  }
  flashes = flashes.filter(f => f.t < 22);

  /* espécimen inspeccionado */
  if (inspected && !inspected.dead) {
    const c = inspected;
    ctx.strokeStyle = 'rgba(94,234,212,0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.arc(c.x, c.y, c.g.sense, 0, 6.2832); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = '#5eead4';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(c.x, c.y, c.g.size + 4, 0, 6.2832); ctx.stroke();
  }
}

/* ─────────── GRÁFICA DE POBLACIÓN ─────────── */

const gcanvas = document.getElementById('graph');
const gctx = gcanvas.getContext('2d');
let GW = 0, GH = 0;
function sizeGraph() {
  const r = gcanvas.getBoundingClientRect();
  GW = r.width; GH = r.height;
  gcanvas.width = GW * DPR; gcanvas.height = GH * DPR;
  gctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}

function drawGraph() {
  if (!GW) return;
  gctx.clearRect(0, 0, GW, GH);
  const len = hist.alga.length;
  if (len < 2) return;
  let mx = 10;
  for (let i = 0; i < len; i++) mx = Math.max(mx, hist.alga[i], hist.herb[i], hist.pred[i]);
  mx *= 1.1;
  const line = (arr, col) => {
    gctx.strokeStyle = col; gctx.lineWidth = 1.4; gctx.beginPath();
    for (let i = 0; i < len; i++) {
      const x = (i / (CFG.histLen - 1)) * GW;
      const y = GH - (arr[i] / mx) * GH;
      i ? gctx.lineTo(x, y) : gctx.moveTo(x, y);
    }
    gctx.stroke();
  };
  line(hist.alga, 'rgba(110,231,160,0.85)');
  line(hist.herb, 'rgba(94,234,212,0.95)');
  line(hist.pred, 'rgba(255,122,107,0.95)');
}

/* ─────────── HUD ─────────── */

const el = (id) => document.getElementById(id);
const dom = {
  alga: el('cAlga'), herb: el('cHerb'), pred: el('cPred'),
  gen: el('cGen'), tick: el('cTick'),
  avgHerb: el('avgHerb'), avgPred: el('avgPred'),
};

function bar(v, mn, mx) {
  const p = clamp((v - mn) / (mx - mn), 0, 1);
  return `<i style="width:${(p * 100).toFixed(0)}%"></i>`;
}
function avgRow(a) {
  if (!a) return '<span class="none">extinto</span>';
  const G = CFG.gene;
  return `
    <div class="gm"><span>vel</span><em class="mb">${bar(a.v, G.speed.min, G.speed.max)}</em><b>${a.v.toFixed(2)}</b></div>
    <div class="gm"><span>tam</span><em class="mb">${bar(a.z, G.size.min, G.size.max)}</em><b>${a.z.toFixed(1)}</b></div>
    <div class="gm"><span>vis</span><em class="mb">${bar(a.s, G.sense.min, G.sense.max)}</em><b>${a.s.toFixed(0)}</b></div>`;
}

let herbN = 0, predN = 0;
function updateHUD() {
  let herb = 0, pred = 0;
  for (const c of creatures) { if (c.dead) continue; c.g.diet < 0.5 ? herb++ : pred++; }
  herbN = herb; predN = pred;
  dom.alga.textContent = algae.length;
  dom.herb.textContent = herb;
  dom.pred.textContent = pred;
  dom.gen.textContent = world.maxGen;
  dom.tick.textContent = (world.tick / 1000).toFixed(1) + 'k';
  dom.avgHerb.innerHTML = avgRow(avg.herb);
  dom.avgPred.innerHTML = avgRow(avg.pred);
}

/* ─────────── INSPECTOR (hover) ─────────── */

const insp = el('inspector');
function findAt(x, y) {
  let best = null, bd = 1e9;
  for (const c of creatures) {
    if (c.dead) continue;
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    const r = Math.max(c.g.size + 6, 11);
    if (d < r * r && d < bd) { bd = d; best = c; }
  }
  return best;
}
function updateInspector() {
  if (!hoverPos) { inspected = null; insp.classList.remove('show'); return; }
  const c = findAt(hoverPos.x, hoverPos.y);
  inspected = c;
  if (!c) { insp.classList.remove('show'); return; }
  const g = c.g, G = CFG.gene, isPred = g.diet >= 0.5;
  const hue = (172 - g.diet * 196 + 360) % 360;
  insp.innerHTML = `
    <div class="ih"><span class="dot" style="background:hsl(${hue},70%,58%)"></span>
      <b>${isPred ? 'Depredador' : 'Herbívoro'}</b>
      <span class="gen">gen ${c.gen}</span></div>
    <div class="ig"><span>velocidad</span>${bar(g.speed, G.speed.min, G.speed.max)}<b>${g.speed.toFixed(2)}</b></div>
    <div class="ig"><span>tamaño</span>${bar(g.size, G.size.min, G.size.max)}<b>${g.size.toFixed(1)}</b></div>
    <div class="ig"><span>percepción</span>${bar(g.sense, G.sense.min, G.sense.max)}<b>${g.sense.toFixed(0)}</b></div>
    <div class="ig"><span>dieta</span>${bar(g.diet, 0, 1)}<b>${(g.diet * 100).toFixed(0)}%</b></div>
    <div class="ig"><span>eficiencia</span>${bar(g.eff, 0, 1)}<b>${(g.eff * 100).toFixed(0)}%</b></div>
    <div class="ie">energía <b>${c.energy.toFixed(0)}</b> · edad <b>${(c.age / 1000).toFixed(1)}k</b></div>`;
  insp.style.left = clamp(hoverPos.x + 18, 8, world.w - 210) + 'px';
  insp.style.top = clamp(hoverPos.y + 18, 8, world.h - 200) + 'px';
  insp.classList.add('show');
}

/* ─────────── BUCLE PRINCIPAL ─────────── */

let extinctShown = false;
function frame() {
  if (world.running) {
    algaGrid = buildGrid(algae);          /* algas estáticas → basta 1 vez por frame */
    for (let i = 0; i < world.steps; i++) {
      if (i % 2 === 0) creatureGrid = buildGrid(creatures); /* cada 2 ticks: se mueven poco */
      tick();
    }
  }
  draw();
  drawGraph();
  updateHUD();
  updateInspector();

  const alive = herbN + predN;
  if (alive === 0 && world.tick > 0 && !extinctShown) {
    extinctShown = true; el('extinct').classList.add('show');
  } else if (alive > 0 && extinctShown) {
    extinctShown = false; el('extinct').classList.remove('show');
  }
  requestAnimationFrame(frame);
}

/* ─────────── INTERACCIÓN ─────────── */

canvas.addEventListener('pointerdown', (e) => {
  const r = canvas.getBoundingClientRect();
  meteor(e.clientX - r.left, e.clientY - r.top);
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const r = canvas.getBoundingClientRect();
  hoverPos = { x: e.clientX - r.left, y: e.clientY - r.top };
});
canvas.addEventListener('pointerleave', () => { hoverPos = null; });

/* controles */
const pauseBtn = el('pauseBtn');
pauseBtn.addEventListener('click', () => {
  world.running = !world.running;
  pauseBtn.innerHTML = world.running ? '❚❚ PAUSA' : '▶ REANUDAR';
});

const speedBtn = el('speedBtn');
const speeds = [1, 4, 16];
speedBtn.addEventListener('click', () => {
  const i = (speeds.indexOf(world.steps) + 1) % speeds.length;
  world.steps = speeds[i];
  speedBtn.innerHTML = '» TIEMPO ×' + world.steps;
});

function setEnv(mode) {
  world.env = (world.env === mode) ? 'normal' : mode;
  world.envMult = world.env === 'sequia' ? 0.24 : world.env === 'abundancia' ? 2.4 : 1;
  el('droughtBtn').classList.toggle('on', world.env === 'sequia');
  el('bloomBtn').classList.toggle('on', world.env === 'abundancia');
  document.body.dataset.env = world.env;
}
el('droughtBtn').addEventListener('click', () => setEnv('sequia'));
el('bloomBtn').addEventListener('click', () => setEnv('abundancia'));

el('reseedBtn').addEventListener('click', () => {
  seed(); el('extinct').classList.remove('show'); extinctShown = false;
});

/* arranque */
const gate = el('gate');
function cerrarGate() {
  gate.classList.add('is-gone');
  el('hud').hidden = false;
  sizeGraph();               /* el HUD ya es visible → el canvas de la gráfica tiene tamaño */
  world.running = true;
}
el('startBtn').addEventListener('click', cerrarGate);
gate.addEventListener('click', cerrarGate);

/* la caja ya bulle VIVA detrás del gate y el velo se desvanece solo */
seed();
sizeGraph();
world.running = true;
window.addEventListener('resize', sizeGraph);
requestAnimationFrame(frame);
setTimeout(cerrarGate, 2600);
