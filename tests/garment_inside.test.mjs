// SPDX-License-Identifier: GPL-3.0-or-later
// No garment point inside the body (tools/garment_inside.mjs has the rule). First the tool itself: it must find the two faults the
// trench coat had, put back on purpose. Then every garment at rest on every body shape, and the coat in the clips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, createCharacter, bodySkin } from '../tools/cloth_sim.mjs';
import { createBodyField } from '../tools/body_field.mjs';
import { measureGarment, garmentPoints, KINDS, CLASSES, MAIN, SHAPES } from '../tools/garment_inside.mjs';
import { armClearanceOf } from '../web/clothing_rules.js';
import { CLIPS } from '../web/animation/clips.js';

const D = loadData();
const report = (name, v, tol) => console.log(`# ${name}: ${JSON.stringify(v)}  (tolerance ${tol})`);
const sum = (r, kinds, what) => kinds.reduce((s, k) => s + CLASSES.reduce((a, c) => a + (r[k]?.[c][what] ?? 0), 0), 0);
const worst = (r, kinds) => Math.max(0, ...kinds.flatMap(k => CLASSES.map(c => r[k]?.[c].mm ?? 0)));

test('body field: the body is closed, the fast winding number agrees with the exact one, depth is right', () => {
  const F = createBodyField(D.body.positions, D.body.index);
  let seed = 7, flips = 0, off = 0;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 400; i++) {
    const p = [1.4 * rnd() - 0.7, 1.8 * rnd(), 0.5 * rnd() - 0.2], e = F.windingExact(...p), w = F.winding(...p);
    off = Math.max(off, Math.abs(e - Math.round(e)));
    if ((e > 0.5) !== (w > 0.5)) flips++;
  }
  report('closed body: distance of the exact winding number from a whole number', off, '< 0.001');
  assert.ok(off < 1e-3);
  assert.equal(flips, 0, 'fast and exact winding number disagree on inside / outside');
  const P = D.body.positions, N = D.body.normals;
  for (let v = 0; v < P.length / 3; v += 997) for (const s of [0.001, -0.001]) {
    const q = [0, 1, 2].map(c => P[3 * v + c] + s * N[3 * v + c]);
    if (Math.abs(F.windingExact(...q) - Math.round(F.windingExact(...q))) < 1e-3) assert.ok(F.nearest(...q).d <= 0.0011, `vertex ${v}: depth ${F.nearest(...q).d}`);
  }
});

// The coat as it was before 2026-12-13: the arms as the clips have them (0 degrees clearance), and the two upper front corners of the
// belt at the body's axis.
const OLD = { pins: [831, 851], corners: [2188, 2224] };
test('finds the known fault: hard pins of the coat waist inside the hanging forearms (clearance 0)', () => {
  const r = measureGarment(D, 'trenchcoat', {}, { poses: ['idle'], frames: 1, armClearance: 0 }).idle;
  const pts = garmentPoints(D, 'trenchcoat');
  const deep = OLD.pins.map(s => measureGarment(D, 'trenchcoat', {}, { poses: ['idle'], frames: 1, armClearance: 0, points: pts.filter(p => p.s === s) }).idle.pin.contact);
  report('particles 831 / 851 in idle frame 0', deep.map(c => [c.mm, c.at?.in]), '> 10 mm, in the forearms');
  for (const c of deep) { assert.ok(c.mm > 10); assert.match(c.at.in, /^lowerarm_/); }
  assert.ok(r.pinGap < -10, `pin gap ${r.pinGap} mm`);
});

test('finds the known fault: collapsed belt corners, at rest', () => {
  const g = D.garments.trenchcoat, positions = g.positions.slice();
  for (const v of OLD.corners) { positions[3 * v] = Math.sign(positions[3 * v]) * 0.001; positions[3 * v + 2] = 0.02; }
  const broken = { ...D, garments: { ...D.garments, trenchcoat: { ...g, positions } } };
  const r = measureGarment(broken, 'trenchcoat', {}, { poses: ['rest'] }).rest;
  report('collapsed corners', [r.skin.fit.n, r.skin.fit.mm, r.skin.fit.at.vertex], '2 points, > 40 mm');
  assert.equal(r.skin.fit.n, 2);
  assert.ok(r.skin.fit.mm > 40 && OLD.corners.includes(r.skin.fit.at.vertex));
});

// What other garments have today (measured 2026-12-13, not fixed): points over the limit on the worst shape, deepest mm. A ratchet:
// it may only go down.
const KNOWN_REST = { dress: [1, 3.3], jeans: [1, 2.1], boots: [2, 3.1] };
test('rest pose: no garment point inside the body on any shape (known small faults may not grow)', () => {
  for (const { id } of D.catalog.items) {
    const points = garmentPoints(D, id), [n, mm] = KNOWN_REST[id] ?? [0, 0];
    let most = 0, deep = 0, gap = Infinity, pin = Infinity, at = null;
    for (const [body, values] of Object.entries(SHAPES)) {
      const r = measureGarment(D, id, values, { poses: ['rest'], points }).rest, c = sum(r, KINDS, 'n');
      if (c) { deep = Math.max(deep, worst(r, KINDS)); at = body; }
      most = Math.max(most, c); gap = Math.min(gap, r.gap); pin = Math.min(pin, r.pinGap ?? Infinity);
    }
    report(`${id}: points inside, deepest mm, closest mm, closest hard pin mm`, [most, deep, gap, Number.isFinite(pin) ? pin : null, at], `${n} / ${mm}`);
    assert.ok(most <= n && deep <= mm, `${id}: ${most} points, ${deep} mm (${at})`);
    assert.ok(pin > 0, `${id}: hard pin ${pin} mm`);
  }
});

test('trench coat: hard pins >= 8 mm outside the body in idle, walk and run, on the main bodies', () => {
  for (const body of MAIN) {
    const R = measureGarment(D, 'trenchcoat', SHAPES[body], { poses: ['idle', 'walk', 'run'], frames: 8 });
    report(`${body}: closest hard pin mm`, Object.fromEntries(Object.entries(R).map(([p, r]) => [p, r.pinGap])), '>= 8');
    for (const [pose, r] of Object.entries(R)) assert.ok(r.pinGap >= 8, `${body} ${pose}: ${r.pinGap} mm`);
  }
});

test('trench coat: no hard pin inside the body in any clip', () => {
  for (const body of ['neutral', 'female', 'child']) {
    const R = measureGarment(D, 'trenchcoat', SHAPES[body], { poses: Object.keys(CLIPS), frames: 12, points: garmentPoints(D, 'trenchcoat').filter(p => p.kind === 'pin') });
    report(`${body}: closest hard pin mm`, Object.fromEntries(Object.entries(R).map(([p, r]) => [p, r.pinGap])), '> 0');
    for (const [pose, r] of Object.entries(R)) assert.ok(r.pinGap > 0, `${body} ${pose}: ${r.pinGap} mm`);
  }
});

test('arm clearance: base + morph deltas, the largest of the worn items, never below 0', () => {
  const catalog = { items: [{ id: 'a' }, { id: 'b', armClearance: { deg: 6, morphs: { x: 4, y: -9 } } }, { id: 'c', armClearance: { deg: 7, morphs: {} } }] };
  assert.equal(armClearanceOf(catalog, [], { x: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['a'], { x: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['b'], { x: 0.5 }), 8);
  assert.equal(armClearanceOf(catalog, ['b'], { y: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['a', 'b', 'c'], { x: -0.5 }), 7);
  assert.equal(armClearanceOf(null, ['b']), 0);
  // only the coat stands off the waist where the arms hang; its morph names must exist on the body
  for (const it of D.catalog.items) assert.equal(!!it.armClearance, it.id === 'trenchcoat', it.id);
  for (const m of Object.keys(D.garments.trenchcoat.item.armClearance.morphs)) assert.ok(D.body.targetNames.includes(m), m);
});

test('arm clearance moves the arms only, and nothing at 0', () => {
  const pose = (worn, deg = null) => {
    const ch = createCharacter(D, {}, worn), out = {};
    if (deg != null) ch.animator.setArmClearance(deg, { fade: 0 });
    for (const clip of Object.keys(CLIPS)) {
      ch.animator.play(clip, { fade: 0 }); ch.animator.seek(0.3 * ch.animator.state().duration); ch.animator.update(0);
      out[clip] = ch.bones.map((b, i) => [D.names[i], b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]);
    }
    return out;
  };
  const plain = pose([]), coat = pose(['trenchcoat']);
  assert.deepEqual(pose(['trenchcoat'], 0), plain, 'clearance 0 = the clips as authored');
  for (const clip of Object.keys(CLIPS)) {
    const moved = plain[clip].filter((b, i) => b.some((x, k) => x !== coat[clip][i][k])).map(b => b[0]);
    assert.ok(moved.length >= 2 && moved.every(n => /^(clavicle|upperarm|lowerarm|hand)_/.test(n)), `${clip}: ${moved}`);
  }
});

test('arm clearance eases in and out while a clip plays', () => {
  const ch = createCharacter(D, {}), a = ch.animator;
  a.play('idle', { fade: 0 }); a.update(0);
  a.setArmClearance(9, { fade: 0.3 });
  assert.equal(a.armClearance, 0);
  for (let i = 0; i < 9; i++) a.update(1 / 60);
  assert.ok(Math.abs(a.armClearance - 4.5) < 0.1, `half way ${a.armClearance}`);
  for (let i = 0; i < 12; i++) a.update(1 / 60);
  assert.equal(a.armClearance, 9);
  a.pause(); a.setArmClearance(0);
  assert.equal(a.armClearance, 0, 'paused: at once');
  assert.ok(bodySkin(D, ch).base.every(Number.isFinite));
});
