// SPDX-License-Identifier: GPL-3.0-or-later
// Which garment points lie INSIDE the body? For every garment of a build and every body shape, in the rest pose and in
// sampled animation frames: how many points, how deep, and where. CPU only.
//
//   node tools/garment_inside.mjs [garment ...] [--dir output] [--bodies main|all|neutral,heavy,...] [--clips idle,walk,run]
//        [--poses rest,idle,...] [--frames 24] [--arm-clearance deg] [--detail] [--json file]
//   no garment = all of clothing.json; --bodies default: every shape (SHAPES) at rest, the 9 MAIN bodies in the clips.
//
// tools/cloth_integrity.mjs counts what can be SEEN (drawn skin, up to 3 cm deep) and tools/cloth_check.mjs uses the normal of
// the nearest visible vertex. Both miss a point that is far inside, or inside hidden skin. This tool measures the skinned
// garment (cloth simulation off: exactly what the solver gets as hard pins and as targets) against the whole closed body:
//   inside = winding number of the posed body at the point > 0.5 (tools/body_field.mjs); depth = distance to the nearest skin.
// Points = welded garment vertices, in three kinds:
//   pin  = hard pin of the cloth solver: it never leaves its skinned place, so nothing can push it out of the body;
//   skin = skinned only (a garment without cloth, or the part of a cloth garment above its simulated patch);
//   free = simulated: the skinned place is only its target, the solver pushes it out of the body capsules.
// Why it is inside, so that a pose is not mistaken for a bad fit:
//   fit     = in the skin it was made to lie on. A fault of the garment: its shape, its weights or its clearance.
//   contact = in skin that came from somewhere else: an arm hanging inside a loose coat, the other thigh in a skirt. Somewhere
//             else = skin of another limb (arm, leg, trunk) that is more than 20 mm from the point at rest, or skin of the same
//             limb that is 40 mm further away than the nearest skin (NEAR).
//   fold    = the skin under the point is itself inside the body (armpit, crotch, bent knee): no fabric can be outside there.
// RULE. Every garment, tight or layered, is built OUTSIDE the body (blender/cc_clothing.py: 2 mm for the underwear, 3 mm for the
// rest, more for what is worn over something else), so the limit is the same for all: no hard pin inside at all (0 mm), and no
// other point more than TOL = 2 mm deep. 2 mm is the offset of the tightest item and the error of straight edges over curved
// skin; it is the tolerance of cloth_check / cloth_integrity too. fit must be 0; contact and fold are reported apart.
// What tight and layered garments do change is the gap they need, so the closest approach at rest is printed as well.
// "drawn" = how many of the points are in skin that is drawn while the garment is worn (its body zones hide the rest): only those
// can be seen, but the solver and an engine without zones feel all of them.
// A layered garment against the garment UNDER it is not measured here: that is cloth_check (layers) and cloth_integrity.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData, createCharacter, bodySkin, targetWeights } from './cloth_sim.mjs';
import { createBodyField } from './body_field.mjs';
import { buildClothModel } from '../web/cloth/model.js';
import { morphBase, skinPositions } from '../web/cloth/skin.js';
import { CORRECTIVES, SLIDERS } from '../web/character.js';
import { hiddenZoneMask } from '../web/clothing_rules.js';

export const TOL = 0.002, NEAR = { otherLimb: 0.02, sameLimb: 0.04 };
export const KINDS = ['pin', 'skin', 'free'], CLASSES = ['fit', 'contact', 'fold'];
export const MAIN = ['neutral', 'tall', 'short', 'heavy', 'child', 'old', 'muscular', 'female', 'male'];
/** Body shapes: the 9 of the cloth harness, every other end of a body slider, every corner of two sliders that has a corrective
 *  morph (gender x age, weight x muscle, gender x muscle, gender x weight), the female breast extremes, the largest soft breast
 *  hanging low (LOW_BREAST), and two corners of all six body sliders (CORNERS): no corrective morph exists for those, so the
 *  morphs simply add up there, further from a real body than anywhere else. */
export const LOW_BREAST = ['soft+low', 'soft+low+wide', 'soft+low+wide+pointed'], CORNERS = ['corner_girl', 'corner_boy'];
export const SHAPES = (() => {
  const S = { neutral: {}, tall: { height: 1 }, short: { height: -1 }, heavy: { weight: 1 }, child: { age: -1 }, old: { age: 1 },
    muscular: { muscle: 1 }, female: { gender: -1 }, male: { gender: 1 } };
  const seen = new Set(Object.values(S).map(v => JSON.stringify(v)));
  const add = (name, v) => { const k = JSON.stringify(v); if (!seen.has(k)) { seen.add(k); S[name] = v; } };
  const body = SLIDERS.filter(s => s.group === 'body'), end = {};
  for (const s of body) for (const [m, v] of [[s.neg, -1], [s.pos, 1]]) { end[m] = [s.id, v]; add(m, { [s.id]: v }); }
  for (const c of CORRECTIVES) if (end[c.a] && end[c.b]) add(`${c.a}+${c.b}`, Object.fromEntries([end[c.a], end[c.b]]));
  for (const firm of [-1, 1]) add(`female+breast_max+firm${firm > 0 ? '+' : '-'}`, { gender: -1, breastSize: 1, breastFirmness: firm });
  add('female+breast_min', { gender: -1, breastSize: -1 });
  const low = { gender: -1, breastSize: 1, breastFirmness: -1, breastHeight: -1 };
  for (const [k, more] of [{}, { breastSpacing: 1 }, { breastSpacing: 1, breastProjection: 1 }].entries()) add(LOW_BREAST[k], { ...low, ...more });
  add('corner_girl', { gender: -1, age: -1, height: -1, weight: 1, muscle: -1, proportions: 1 });
  add('corner_boy', { gender: 1, age: -1, height: -1, weight: 1, muscle: 1, proportions: -1 });
  return S;
})();

/** Dominant bone per body vertex. */
export function domBone(D, v, g = D.body) {
  let b = 0, w = -1;
  for (let q = 0; q < 4; q++) if (g.skinWeight[4 * v + q] > w) { w = g.skinWeight[4 * v + q]; b = g.skinIndex[4 * v + q]; }
  return D.names[b];
}

/** Welded points of a garment: [{ v (GLB vertex), s (solver particle or -1), kind }]. */
export function garmentPoints(D, id) {
  const g = D.garments[id];
  if (g.item.cloth && g.pin) {
    const m = buildClothModel({ positions: g.positions, index: g.index, pin: g.pin }), inv = new Int32Array(m.particleCount).fill(-1);
    m.sim.particles.forEach((p, s) => { inv[p] = s; });
    return Array.from(m.rep, (v, p) => ({ v, s: inv[p], kind: m.pin[p] < 0.999 ? 'free' : inv[p] >= 0 ? 'pin' : 'skin' }));
  }
  const at = new Map(), P = g.positions;
  for (let v = 0; v < P.length / 3; v++) { const k = [0, 1, 2].map(c => Math.round(P[3 * v + c] * 1e5)).join(); if (!at.has(k)) at.set(k, v); }
  return [...at.values()].map(v => ({ v, s: -1, kind: 'skin' }));
}

/** Limb of every body triangle: 0 trunk + head, 1 / 2 left / right arm, 3 / 4 left / right leg. */
function limbs(D) {
  if (D.bodyLimb) return D.bodyLimb;
  const ARM = /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)/, LEG = /^(thigh|calf|foot|ball)/;
  const of = Object.fromEntries(D.names.map(n => [n, (ARM.test(n) ? 1 : LEG.test(n) ? 3 : 0) + (/_r$/.test(n) && (ARM.test(n) || LEG.test(n)) ? 1 : 0)]));
  const I = D.body.index;
  return (D.bodyLimb = Uint8Array.from({ length: I.length / 3 }, (_, t) => {
    const l = [0, 1, 2].map(k => of[domBone(D, I[3 * t + k])]);
    return l[1] === l[2] ? l[1] : l[0];
  }));
}
const fieldOf = D => (D.bodyField ??= createBodyField(D.body.positions, D.body.index));

/**
 * One garment on one body: { [pose]: result }. poses: 'rest' and clip names; frames = samples per clip, spread evenly over one
 * whole cycle. armClearance (degrees): null = what the garment asks for in clothing.json.
 * result = { points: { [kind]: count }, pinGap (mm, the closest a hard pin comes to the skin, negative = inside), gap (mm, the
 *   same over all points, rest only), [kind]: { [class]: { n (distinct points over the limit), drawn, frames, mm (deepest), at } } }
 */
export function measureGarment(D, id, values = {}, { poses = ['rest', 'idle', 'walk', 'run'], frames = 24, tol = TOL, armClearance = null, points = null } = {}) {
  const g = D.garments[id], pts = points ?? garmentPoints(D, id), n = pts.length, list = Int32Array.from(pts, p => p.v);
  const ch = createCharacter(D, values, [id]), bs = bodySkin(D, ch), F = fieldOf(D), T = F.index, limb = limbs(D);
  const w = targetWeights(g.targetNames, ch.influences);
  const base = morphBase(new Float32Array(g.positions.length), g.positions, g.targets.map((t, k) => (w[k] ? t : null)), w);
  const X0 = new Float32Array(3 * n); list.forEach((v, k) => X0.set(base.subarray(3 * v, 3 * v + 3), 3 * k));
  if (armClearance != null) ch.animator.setArmClearance(armClearance, { fade: 0 });
  F.refit(bs.base);
  const home = pts.map((_, k) => F.nearest(X0[3 * k], X0[3 * k + 1], X0[3 * k + 2]));
  const mask = D.body.zone ? hiddenZoneMask(D.catalog, [id]) : 0, hidden = t => mask !== 0 && [0, 1, 2].every(c => D.body.zone[T[3 * t + c]] & mask);
  const count = Object.fromEntries(KINDS.map(k => [k, pts.filter(p => p.kind === k).length]));
  const out = {};
  for (const pose of poses) {
    const r = { points: count, pinGap: Infinity };
    for (const k of KINDS) if (count[k]) r[k] = Object.fromEntries(CLASSES.map(c => [c, { set: new Set(), drawn: new Set(), frames: 0, mm: 0, at: null }]));
    const measure = (body, X, t) => {
      F.refit(body);
      const hit = new Set();
      for (let k = 0; k < n; k++) {
        const x = X[3 * k], y = X[3 * k + 1], z = X[3 * k + 2], inside = F.winding(x, y, z) > 0.5, { kind } = pts[k];
        if (!inside && kind !== 'pin') continue;
        const h = pose === 'rest' ? home[k] : F.nearest(x, y, z), mm = 1000 * h.d;
        if (kind === 'pin') r.pinGap = Math.min(r.pinGap, inside ? -mm : mm);
        if (!inside) continue;
        let cls = 'fit';
        if (pose !== 'rest') {
          if (F.winding(...F.pointOn(home[k], 0.001)) > 0.5) cls = 'fold';
          else {
            const b = bs.base, i = 3 * h.t, at = c => h.u * b[3 * T[i] + c] + h.v * b[3 * T[i + 1] + c] + h.w * b[3 * T[i + 2] + c];
            const away = Math.hypot(at(0) - X0[3 * k], at(1) - X0[3 * k + 1], at(2) - X0[3 * k + 2]);
            if (away > (limb[h.t] === limb[home[k].t] ? home[k].d + NEAR.sameLimb : NEAR.otherLimb)) cls = 'contact';
          }
        }
        const c = r[kind][cls];
        if (mm > (kind === 'pin' ? 0 : 1000 * tol)) { c.set.add(k); hit.add(c); if (!hidden(h.t)) c.drawn.add(k); }
        if (mm > c.mm) {
          c.mm = mm;
          c.at = { vertex: pts[k].v, particle: pts[k].s, in: domBone(D, T[3 * h.t]), t: +t.toFixed(3), rest: Array.from(X0.subarray(3 * k, 3 * k + 3), v => +v.toFixed(3)) };
        }
      }
      for (const c of hit) c.frames++;
    };
    if (pose === 'rest') {
      r.gap = Infinity;
      measure(bs.base, X0, 0);
      for (let k = 0; k < n; k++) r.gap = Math.min(r.gap, (F.winding(X0[3 * k], X0[3 * k + 1], X0[3 * k + 2]) > 0.5 ? -1000 : 1000) * home[k].d);
      r.gap = +r.gap.toFixed(2);
    } else {
      const X = new Float32Array(3 * n);
      for (let i = 0; i < frames; i++) {
        ch.animator.play(pose, { fade: 0 });
        const T1 = ch.animator.state().duration, t = (i / frames) * T1;
        ch.animator.seek(t); ch.animator.update(0); ch.update();
        skinPositions(bs.pos, bs.base, D.body.skinIndex, D.body.skinWeight, ch.skinMats);
        skinPositions(X, base, g.skinIndex, g.skinWeight, ch.skinMats, list);
        measure(bs.pos, X, t);
      }
    }
    r.pinGap = Number.isFinite(r.pinGap) ? +r.pinGap.toFixed(1) : null;
    for (const k of KINDS) for (const c of r[k] ? CLASSES : []) { const o = r[k][c]; r[k][c] = { n: o.set.size, drawn: o.drawn.size, frames: o.frames, mm: +o.mm.toFixed(1), at: o.at }; }
    out[pose] = r;
  }
  return out;
}

/** Worst case per pose group over bodies: rows = [{ garment, body, pose, r }] -> { [pose]: { [kind.class]: { n, mm, body, at } } }. */
export function summarize(rows) {
  const S = {};
  for (const { garment, body, pose, r } of rows) {
    const g = (S[garment] ??= {}), p = (g[pose] ??= { bodies: 0, pinGap: null, gap: null });
    p.bodies++;
    if (r.pinGap != null && (p.pinGap == null || r.pinGap < p.pinGap.mm)) p.pinGap = { mm: r.pinGap, body };
    if (r.gap != null && (p.gap == null || r.gap < p.gap.mm)) p.gap = { mm: r.gap, body };
    for (const k of KINDS) for (const c of r[k] ? CLASSES : []) {
      const o = r[k][c], q = (p[`${k}.${c}`] ??= { n: 0, drawn: 0, mm: 0, body: null, at: null, bodies: 0 });
      if (o.n) q.bodies++;
      q.n = Math.max(q.n, o.n); q.drawn = Math.max(q.drawn, o.drawn);
      if (o.mm > q.mm) Object.assign(q, { mm: o.mm, body, at: o.at });
    }
  }
  return S;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2), take = (n, d) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv.splice(i, 2)[1]; };
  const flag = n => { const i = argv.indexOf(`--${n}`); if (i >= 0) argv.splice(i, 1); return i >= 0; };
  const detail = flag('detail'), json = take('json', null), frames = Number(take('frames', 24));
  const D = loadData(path.resolve(take('dir', fileURLToPath(new URL('../output', import.meta.url)))));
  const bodies = take('bodies', null), clips = take('clips', 'idle,walk,run').split(',').filter(Boolean), poses = take('poses', `rest,${clips}`).split(',').filter(Boolean);
  const ac = take('arm-clearance', null), armClearance = ac == null ? null : Number(ac);
  const of = s => (s === 'all' ? Object.keys(SHAPES) : s === 'main' ? MAIN : s.split(','));
  const rest = of(bodies ?? 'all'), moving = of(bodies ?? 'main');
  for (const b of rest) if (!SHAPES[b]) throw new Error(`unknown body ${b}; known: ${Object.keys(SHAPES)}`);
  const ids = argv.length ? argv : D.catalog.items.map(i => i.id), rows = [];
  for (const id of ids) {
    const t0 = performance.now(), points = garmentPoints(D, id);
    for (const b of rest) {
      const res = measureGarment(D, id, SHAPES[b], { poses: poses.filter(p => p === 'rest' || moving.includes(b)), frames, armClearance, points });
      for (const [pose, r] of Object.entries(res)) rows.push({ garment: id, body: b, pose, r });
    }
    const S = summarize(rows.filter(x => x.garment === id))[id];
    console.log(`\n${id}: ${KINDS.map(k => `${points.filter(p => p.kind === k).length} ${k}`).join(', ')} points  (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    for (const [pose, p] of Object.entries(S)) {
      const cells = Object.entries(p).filter(([k, v]) => k.includes('.') && v.mm > 0)
        .map(([k, v]) => `${k} ${v.n} pts (${v.drawn} drawn) / ${v.mm} mm on ${v.bodies} bodies, worst ${v.body} v${v.at.vertex}${v.at.particle >= 0 ? ` (particle ${v.at.particle})` : ''} in ${v.at.in}`);
      console.log(`  ${pose.padEnd(6)} ${String(p.bodies).padStart(2)} bodies; ${p.gap ? `closest point ${p.gap.mm} mm (${p.gap.body}); ` : ''}${p.pinGap ? `closest hard pin ${p.pinGap.mm} mm (${p.pinGap.body}); ` : ''}${cells.length ? '' : 'nothing inside'}`);
      for (const c of cells) console.log(`         ${c}`);
    }
    if (detail) for (const x of rows.filter(y => y.garment === id)) {
      const c = KINDS.flatMap(k => (x.r[k] ? CLASSES.map(q => [`${k}.${q}`, x.r[k][q]]) : [])).filter(([, o]) => o.mm > 0).map(([k, o]) => `${k} ${o.n}/${o.mm}`);
      console.log(`    ${x.body.padEnd(30)} ${x.pose.padEnd(6)} ${x.r.pinGap != null ? `pin gap ${x.r.pinGap}  ` : ''}${c.join('  ')}`);
    }
  }
  if (json) fs.writeFileSync(json, JSON.stringify({ tolMm: TOL * 1000, frames, rows }, null, 1) + '\n');
}
