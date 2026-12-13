// SPDX-License-Identifier: GPL-3.0-or-later
// How far is a garment's SKINNED shape (cloth simulation off) inside the body? CPU only, no three.js.
// tools/cloth_integrity.mjs counts penetrations that can be SEEN, on drawn skin, up to 3 cm deep; this tool measures the
// garment geometry itself against the whole body (hidden skin included): every welded garment vertex gets its exact
// distance to the nearest body triangle, negative when the point is inside the closed body (generalized winding
// number > 0.5). The cloth solver takes exactly these positions as anchors (a hard pin never leaves them).
//
//   node tools/garment_inside.mjs [garment] [--dir output] [--bodies neutral,heavy|all] [--poses bind,idle,walk,run]
//        [--every 4] [--json file]
// --bodies: default = the 9 bodies of cloth_integrity; 'all' = every body slider end + pairs of ends (SHAPES).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData, createCharacter, createGarmentSim, bodySkin } from './cloth_sim.mjs';
import { skinPositions } from '../web/cloth/skin.js';

export const SHAPES = {
  neutral: {}, male: { gender: 1 }, female: { gender: -1 }, tall: { height: 1 }, short: { height: -1 },
  heavy: { weight: 1 }, thin: { weight: -1 }, child: { age: -1 }, old: { age: 1 }, muscular: { muscle: 1 }, weak: { muscle: -1 },
  propUncommon: { proportions: -1 }, propIdeal: { proportions: 1 },
  femaleHeavy: { gender: -1, weight: 1 }, femaleThin: { gender: -1, weight: -1 }, maleHeavy: { gender: 1, weight: 1 },
  maleMuscular: { gender: 1, muscle: 1 }, maleThin: { gender: 1, weight: -1 }, heavyMuscular: { weight: 1, muscle: 1 }, heavyOld: { weight: 1, age: 1 },
  femaleCupMax: { gender: -1, breastSize: 1 }, maleHeavyMuscular: { gender: 1, weight: 1, muscle: 1 },
};
export const MAIN = ['neutral', 'tall', 'short', 'heavy', 'child', 'old', 'muscular', 'female', 'male'];

/** Exact signed distance to a triangle soup P (flat xyz), T (indices); sign from the winding number. */
export function bodyDistance(P, T, cell = 0.03, reach = 0.06) {
  const n = T.length / 3, grid = new Map(), key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);
  const f = v => Math.floor(v / cell);
  for (let t = 0; t < n; t++) {
    const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2], lo = [], hi = [];
    for (let k = 0; k < 3; k++) { lo.push(f(Math.min(P[a + k], P[b + k], P[c + k]))); hi.push(f(Math.max(P[a + k], P[b + k], P[c + k]))); }
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const k = key(x, y, z); let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(t);
    }
  }
  const stamp = new Int32Array(n).fill(-1); let q = 0;
  const near = (px, py, pz) => {                     // nearest triangle within `reach`: [distance, triangle, point]
    let best = reach * reach, bt = -1, bp = null; q++;
    const R = Math.ceil(reach / cell), cx = f(px), cy = f(py), cz = f(pz);
    for (let r = 0; r <= R; r++) {
      if (r > 0 && best <= ((r - 1) * cell) ** 2) break;
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
        const l = grid.get(key(cx + x, cy + y, cz + z)); if (!l) continue;
        for (const t of l) {
          if (stamp[t] === q) continue; stamp[t] = q;
          const c = closest(P, 3 * T[3 * t], 3 * T[3 * t + 1], 3 * T[3 * t + 2], px, py, pz);
          const d = (c[0] - px) ** 2 + (c[1] - py) ** 2 + (c[2] - pz) ** 2;
          if (d < best) { best = d; bt = t; bp = c; }
        }
      }
    }
    return bt < 0 ? null : { d: Math.sqrt(best), t: bt, p: bp };
  };
  const winding = (px, py, pz) => {
    let s = 0;
    for (let t = 0; t < n; t++) {
      const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
      const ax = P[a] - px, ay = P[a + 1] - py, az = P[a + 2] - pz, bx = P[b] - px, by = P[b + 1] - py, bz = P[b + 2] - pz;
      const cx = P[c] - px, cy = P[c + 1] - py, cz = P[c + 2] - pz;
      const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      s += Math.atan2(det, la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb);
    }
    return s / (2 * Math.PI);
  };
  return { near, winding,
    /** { sd, t, p } or null (farther than reach from the skin) */
    signed(px, py, pz) {
      const h = near(px, py, pz); if (!h) return null;
      // the face normal decides where the nearest point is clearly off the plane; the winding number (slow) elsewhere
      const a = 3 * T[3 * h.t], b = 3 * T[3 * h.t + 1], c = 3 * T[3 * h.t + 2];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const dot = ((px - h.p[0]) * nx + (py - h.p[1]) * ny + (pz - h.p[2]) * nz) / ((Math.hypot(nx, ny, nz) || 1) * (h.d || 1));
      return { sd: dot > 0.9 ? h.d : winding(px, py, pz) > 0.5 ? -h.d : h.d, t: h.t, p: h.p };
    } };
}
function closest(P, a, b, c, px, py, pz) {          // Ericson, Real-Time Collision Detection 5.1.5
  const abx = P[b] - P[a], aby = P[b + 1] - P[a + 1], abz = P[b + 2] - P[a + 2], acx = P[c] - P[a], acy = P[c + 1] - P[a + 1], acz = P[c + 2] - P[a + 2];
  const apx = px - P[a], apy = py - P[a + 1], apz = pz - P[a + 2], d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [P[a], P[a + 1], P[a + 2]];
  const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [P[b], P[b + 1], P[b + 2]];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [P[a] + v * abx, P[a + 1] + v * aby, P[a + 2] + v * abz]; }
  const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [P[c], P[c + 1], P[c + 2]];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [P[a] + w * acx, P[a + 1] + w * acy, P[a + 2] + w * acz]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [P[b] + w * (P[c] - P[b]), P[b + 1] + w * (P[c + 1] - P[b + 1]), P[b + 2] + w * (P[c + 2] - P[b + 2])];
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return [P[a] + abx * v + acx * w, P[a + 1] + aby * v + acy * w, P[a + 2] + abz * v + acz * w];
}

/** Dominant bone per body vertex. */
export function domBone(D, v, g = D.body) {
  let b = 0, w = -1;
  for (let q = 0; q < 4; q++) if (g.skinWeight[4 * v + q] > w) { w = g.skinWeight[4 * v + q]; b = g.skinIndex[4 * v + q]; }
  return D.names[b];
}

/** Garment sample set: one entry per welded particle: { p, v (GLB vertex), s (solver index or -1), pin, x (bind) }. */
export function garmentPoints(D, id) {
  const sim = createGarmentSim(D, id, createCharacter(D));
  const m = sim.model, inv = new Int32Array(m.particleCount).fill(-1);
  m.sim.particles.forEach((p, s) => { inv[p] = s; });
  const P = D.garments[id].positions;
  return { model: m, pts: Array.from(m.rep, (v, p) => ({ p, v, s: inv[p], pin: m.pin[p], x: [P[3 * v], P[3 * v + 1], P[3 * v + 2]] })) };
}

/** Every measured pose of one body shape: fn({ pose, t, body (world positions), coat (world, welded points) }). */
export function eachPose(D, id, values, { poses, every }, fn) {
  const ch = createCharacter(D, values), g = D.garments[id], { pts } = garmentPoints(D, id);
  const list = Int32Array.from(pts, p => p.v), bs = bodySkin(D, ch), sim = createGarmentSim(D, id, ch);
  const sub = new Float32Array(list.length * 3);
  if (poses.includes('bind')) { list.forEach((v, k) => sub.set(sim.base.subarray(3 * v, 3 * v + 3), 3 * k)); fn({ pose: 'bind', t: 0, body: bs.base, coat: sub }); }
  for (const clip of poses.filter(p => p !== 'bind')) {
    const c2 = createCharacter(D, values);
    c2.animator.play(clip, { fade: 0 });
    const n = Math.round(({ idle: 4, walk: 1.2, run: 0.8 }[clip] ?? 2) * 60);
    for (let i = 0; i <= n; i++) {
      c2.animator.update(i ? 1 / 60 : 0);
      if (i % every) continue;
      c2.update();
      skinPositions(bs.pos, bs.base, D.body.skinIndex, D.body.skinWeight, c2.skinMats);
      skinPositions(sub, sim.base, g.skinIndex, g.skinWeight, c2.skinMats, list);
      fn({ pose: clip, t: i / 60, body: bs.pos, coat: sub });
    }
  }
}

const ARM = /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)/;
/** Body triangles split in two: arms (with hands) and everything else, so a coat side inside the hanging forearm (a pose
 *  fault) is not mixed up with a coat side inside the trunk (a fit or weight fault). */
export function splitBody(D) {
  const arm = [], trunk = [], I = D.body.index;
  for (let t = 0; t < I.length; t += 3) {
    const n = [0, 1, 2].filter(k => ARM.test(domBone(D, I[t + k]))).length;
    (n >= 2 ? arm : trunk).push(I[t], I[t + 1], I[t + 2]);
  }
  return { arm: Uint32Array.from(arm), trunk: Uint32Array.from(trunk) };
}
/** Garment part of a point: 'sleeve' (mostly arm bones), 'free' (simulated, can move), 'pin' (hard pin of the solver),
 *  'waist' (skinned only, up to 10 cm over the hard pins), 'upper' (skinned only, above that). */
export function partOf(D, g, q, pinY) {
  let a = 0;
  for (let k = 0; k < 4; k++) if (ARM.test(D.names[g.skinIndex[4 * q.v + k]])) a += g.skinWeight[4 * q.v + k];
  return a > 0.5 ? 'sleeve' : q.pin < 0.999 ? 'free' : q.s >= 0 ? 'pin' : q.x[1] < pinY + 0.1 ? 'waist' : 'upper';
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv[i + 1]; };
  const id = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'trenchcoat';
  const D = loadData(path.resolve(opt('dir', fileURLToPath(new URL('../output', import.meta.url)))));
  const bl = opt('bodies', MAIN.join(',')), bodies = bl === 'all' ? Object.keys(SHAPES) : bl.split(',');
  const poses = opt('poses', 'bind,idle,walk,run').split(','), every = Number(opt('every', 4));
  const g = D.garments[id], { pts } = garmentPoints(D, id), split = splitBody(D);
  const pinY = Math.max(...pts.filter(q => q.s >= 0 && q.pin >= 0.999).map(q => q.x[1]));
  const part = pts.map(q => partOf(D, g, q, pinY)), PARTS = ['pin', 'waist', 'upper', 'sleeve', 'free'], rows = [];
  console.log(`points: ${PARTS.map(p => `${p} ${part.filter(x => x === p).length}`).join(', ')}; cells = points ever inside / deepest mm`);
  for (const b of bodies) for (const pose of poses) {
    const cell = {};
    for (const p of PARTS) for (const z of ['trunk', 'arm']) cell[`${p}:${z}`] = { set: new Set(), mm: 0, at: null, min: Infinity };
    eachPose(D, id, SHAPES[b], { poses: [pose], every }, ({ t, body, coat }) => {
      for (const z of ['trunk', 'arm']) {
        const B = bodyDistance(body, split[z]);
        pts.forEach((q, k) => {
          const h = B.signed(coat[3 * k], coat[3 * k + 1], coat[3 * k + 2]);
          if (!h) return;
          const c = cell[`${part[k]}:${z}`], mm = -1000 * h.sd;
          c.min = Math.min(c.min, -mm);
          if (mm <= 0) return;
          c.set.add(q.p);
          if (mm > c.mm) { c.mm = mm; c.at = { glbVertex: q.v, solver: q.s, bone: domBone(D, split[z][3 * h.t]), t: +t.toFixed(3), bind: q.x.map(v => +v.toFixed(3)) }; }
        });
      }
    });
    const o = { body: b, pose };
    for (const [k, c] of Object.entries(cell)) o[k] = { points: c.set.size, mm: +c.mm.toFixed(1), closestMm: Number.isFinite(c.min) ? +c.min.toFixed(1) : null, at: c.at };
    rows.push(o);
    console.log(`${b.padEnd(17)} ${pose.padEnd(5)} ${Object.entries(cell).map(([k, c]) => `${k} ${c.set.size}/${c.mm.toFixed(1)}`).join('  ')}`);
  }
  if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify({ garment: id, rows }, null, 1));
}
