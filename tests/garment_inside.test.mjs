// SPDX-License-Identifier: GPL-3.0-or-later
// No garment point inside the body (tools/garment_inside.mjs has the rule). First the tool itself: it must find the two faults the
// trench coat had, put back on purpose. Then every garment at rest on every body shape, and the coat in the clips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, createCharacter, bodySkin } from '../tools/cloth_sim.mjs';
import { createBodyField } from '../tools/body_field.mjs';
import { measureGarment, garmentPoints, KINDS, CLASSES, MAIN, SHAPES, LOW_BREAST, CORNERS } from '../tools/garment_inside.mjs';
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
// it may only go down. The soft low breast and the two corners of all sliders have their own numbers below.
const ORDINARY = Object.keys(SHAPES).filter(b => !LOW_BREAST.includes(b) && !CORNERS.includes(b));
const KNOWN_REST = { dress: [1, 3.3], jeans: [1, 2.1], boots: [2, 3.1] };
test('rest pose: no garment point inside the body on any ordinary shape (known small faults may not grow)', () => {
  for (const { id } of D.catalog.items) {
    const points = garmentPoints(D, id), [n, mm] = KNOWN_REST[id] ?? [0, 0];
    let most = 0, deep = 0, gap = Infinity, pin = Infinity, at = null;
    for (const body of ORDINARY) {
      const r = measureGarment(D, id, SHAPES[body], { poses: ['rest'], points }).rest, c = sum(r, KINDS, 'n');
      if (c) { deep = Math.max(deep, worst(r, KINDS)); at = body; }
      most = Math.max(most, c); gap = Math.min(gap, r.gap); pin = Math.min(pin, r.pinGap ?? Infinity);
    }
    report(`${id}: points inside, deepest mm, closest mm, closest hard pin mm`, [most, deep, gap, Number.isFinite(pin) ? pin : null, at], `${n} / ${mm}`);
    assert.ok(most <= n && deep <= mm, `${id}: ${most} points, ${deep} mm (${at})`);
    assert.ok(pin > 0, `${id}: hard pin ${pin} mm`);
  }
});

// The same on the shapes no garment was fitted for (tools/garment_inside.mjs LOW_BREAST, CORNERS), measured 2026-12-13, a ratchet too:
// [points, mm] on the low breast, then on the corners. Almost all of it is under hidden skin. The coat is the only one corrected for
// the low breast (blender/cc_clothing.py coat_breast_room).
const KNOWN_EXTREME = {
  briefs: [1, 2.7, 1, 2], panties: [1, 2.7, 1, 2], bra: [2, 2.2, 0, 0], dress: [8, 7.7, 73, 14.3], shirt: [6, 9.2, 34, 15.9], tshirt: [8, 9, 46, 16.4],
  hoodie: [5, 13.5, 42, 17.2], jacket: [2, 3.1, 33, 19.5], jeans: [0, 0, 44, 17.2], shorts: [0, 0, 12, 8.2], skirt: [0, 0, 16, 5.5],
  boots: [0, 0, 77, 7.7], shoes: [0, 0, 78, 8.7], trenchcoat: [0, 0, 44, 14.1],
};
test('rest pose, extreme shapes: what is inside may not grow, and no hard pin is inside', () => {
  for (const { id } of D.catalog.items) {
    const points = garmentPoints(D, id), known = KNOWN_EXTREME[id] ?? [0, 0, 0, 0];
    [LOW_BREAST, CORNERS].forEach((bodies, k) => {
      const [n, mm] = known.slice(2 * k);
      for (const body of bodies) {
        const r = measureGarment(D, id, SHAPES[body], { poses: ['rest'], points }).rest, c = sum(r, KINDS, 'n'), deep = c ? worst(r, KINDS) : 0;
        report(`${id} / ${body}: points inside, deepest mm, closest hard pin mm`, [c, deep, r.pinGap], `${n} / ${mm} / > 0`);
        assert.ok(c <= n && deep <= mm, `${id} ${body}: ${c} points, ${deep} mm`);
        assert.ok(r.pinGap == null || r.pinGap > 0, `${id} ${body}: hard pin ${r.pinGap} mm`);
      }
    });
  }
});

test('trench coat: hard pins >= 8 mm outside the body in idle, walk and run, on the main bodies', () => {
  for (const body of MAIN) {
    const R = measureGarment(D, 'trenchcoat', SHAPES[body], { poses: ['idle', 'walk', 'run'], frames: 8 });
    report(`${body}: closest hard pin mm`, Object.fromEntries(Object.entries(R).map(([p, r]) => [p, r.pinGap])), '>= 8');
    for (const [pose, r] of Object.entries(R)) assert.ok(r.pinGap >= 8, `${body} ${pose}: ${r.pinGap} mm`);
  }
});

// Where the arms would have to be held out further than the 12 degrees that still look natural (the garment's armClearance.max), and
// the shapes no morph corrects: the closest hard pin in idle / walk / run, mm, measured 2026-12-13 and rounded down. Negative = inside.
// A ratchet: it may only go up. SLIM_GIRL is the worst of 100 random bodies.
const SLIM_GIRL = { gender: -1, age: -0.98, height: -0.72, weight: 0.15, muscle: -0.95, proportions: -0.96 };
// the worst group: the capped arms press into the waist (docs/AVOIDING_CLIPPING.md section 4)
const HEAVY = { weight: 1, muscle: -1, proportions: -1 };
const EXTREME = {
  slim_girl: SLIM_GIRL, heavy_adult: HEAVY, heavy_boy: { ...HEAVY, gender: 1, age: -1, height: -1 },
  heavy_girl: { ...HEAVY, gender: -1, age: -1, height: -1 }, heavy_old_man: { ...HEAVY, gender: 1, age: 1, height: -1 },
};
const PIN_FLOOR = {
  'weight_max+muscle_min': [10, 14, 10], 'gender_female+muscle_min': [20, 31, 31], 'gender_female+age_child': [7, 12, 16], proportions_uncommon: [13, 25, 29],
  'soft+low': [13, 14, 9], 'soft+low+wide': [13, 10, 1], 'soft+low+wide+pointed': [13, 11, 0],
  corner_girl: [4, -4, -18], corner_boy: [1, 0, 3], slim_girl: [-13, -7, 3],
  heavy_adult: [-6, -3, -3], heavy_boy: [-21, -21, -20], heavy_girl: [-14, -14, -13], heavy_old_man: [-19, -10, -7],
};
test('trench coat: hard pins on the shapes that need more than the capped arm clearance, or a low soft breast, get no worse', () => {
  const points = garmentPoints(D, 'trenchcoat').filter(p => p.kind === 'pin'), clips = ['idle', 'walk', 'run'];
  for (const [body, floor] of Object.entries(PIN_FLOOR)) {
    const R = measureGarment(D, 'trenchcoat', SHAPES[body] ?? EXTREME[body], { poses: clips, frames: 12, points }), got = clips.map(c => R[c].pinGap);
    report(`${body}: closest hard pin mm, idle / walk / run`, got, `>= ${floor}`);
    clips.forEach((c, k) => assert.ok(got[k] >= floor[k], `${body} ${c}: ${got[k]} mm`));
  }
});

test('trench coat: no hard pin inside the body in any clip', () => {
  for (const body of ['neutral', 'female', 'child']) {
    const R = measureGarment(D, 'trenchcoat', SHAPES[body], { poses: Object.keys(CLIPS), frames: 12, points: garmentPoints(D, 'trenchcoat').filter(p => p.kind === 'pin') });
    report(`${body}: closest hard pin mm`, Object.fromEntries(Object.entries(R).map(([p, r]) => [p, r.pinGap])), '> 0');
    for (const [pose, r] of Object.entries(R)) assert.ok(r.pinGap > 0, `${body} ${pose}: ${r.pinGap} mm`);
  }
});

test('arm clearance: base + morph deltas, the largest of the worn items, never below 0 or above max', () => {
  const catalog = { items: [{ id: 'a' }, { id: 'b', armClearance: { deg: 6, morphs: { x: 4, y: -9 } } }, { id: 'c', armClearance: { deg: 7, morphs: {} } }] };
  assert.equal(armClearanceOf(catalog, [], { x: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['a'], { x: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['b'], { x: 0.5 }), 8);
  assert.equal(armClearanceOf(catalog, ['b'], { y: 1 }), 0);
  assert.equal(armClearanceOf(catalog, ['a', 'b', 'c'], { x: -0.5 }), 7);
  assert.equal(armClearanceOf(null, ['b']), 0);
  catalog.items[1].armClearance.max = 7.5;
  assert.equal(armClearanceOf(catalog, ['b'], { x: 1 }), 7.5, 'never above max');
  assert.equal(armClearanceOf(catalog, ['b'], { x: 0.25 }), 7);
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
