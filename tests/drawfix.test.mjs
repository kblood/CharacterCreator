// SPDX-License-Identifier: GPL-3.0-or-later
// Drawn-frame contacts (web/cloth/drawfix.js): the panel test. One cloth triangle with corners 8 cm apart and a toe between them.
// Every corner has its own contact, a part of the foot that lies quietly behind it, so the corners know nothing of the toe: only
// the panel as a whole can be pushed back over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrawFix, PANEL_DEPTH, PANEL_GAP } from '../web/cloth/drawfix.js';
import { loadData } from '../tools/cloth_sim.mjs';
import { CONFIG, runCase } from '../tools/cloth_integrity.mjs';

// front of the cloth = +z; corners at (0, .5), (.08, .5), (.04, .58)
const X = Float32Array.from([0, 0.5, 0, 0.08, 0.5, 0, 0.04, 0.58, 0]), NONE = new Float32Array(0);
const sim = pin => ({ count: 3, pin: Float32Array.from(pin), tris: Uint32Array.from([0, 1, 2]) });
const QUIET = [0, 1, 2].flatMap(i => [X[3 * i], X[3 * i + 1], -0.02, 0, 0, 1, 0]);       // layer points behind the corners
const toe = (z, x = 0.04, y = 0.53) => Float32Array.from([...QUIET, x, y, z, 0, 0, 1, 0]);   // + one facing the panel's middle
const centroidZ = P => (P[2] * 0.3125 + P[5] * 0.3125 + P[8] * 0.375);                  // the panel's z where the toe is
function draw(pin, solvedToe, drawnToe, shift = 0) {
  const fix = createDrawFix(sim(pin), { thickness: 0.02, layerThickness: 0.0 }), P = X.slice();
  for (let i = 2; i < 9; i += 3) P[i] += shift;
  fix.setRef(X, NONE, solvedToe);
  fix.apply(P, X, NONE, drawnToe);
  return P;
}

test('panel contact: a toe that came through the middle of a panel since the solved frame is covered again', () => {
  const P = draw([0, 0, 0], toe(-0.01), toe(0.012));
  console.log(`# panel at the toe ${(1000 * centroidZ(P)).toFixed(1)} mm, toe 12 mm  (want ${12 + 1000 * PANEL_GAP})`);
  assert.ok(Math.abs(centroidZ(P) - 0.012 - PANEL_GAP) < 1e-4);
  for (let i = 0; i < 9; i++) if (i % 3 !== 2) assert.ok(Math.abs(P[i] - X[i]) < 1e-6, 'moves along the panel normal only');
  // the same when the lag shift pulled the panel back over a toe that stood still
  const Q = draw([0, 0, 0], toe(-0.002), toe(-0.002), -0.012);
  assert.ok(centroidZ(Q) > -0.002 + 0.0015, `panel ${centroidZ(Q)}`);
});

test('panel contact: leaves alone what is not its business', () => {
  const same = (P, why) => assert.deepEqual([...P], [...X], why);
  same(draw([0, 0, 0], toe(-0.03), toe(-0.01)), 'still behind the panel');
  same(draw([0, 0, 0], toe(0.02), toe(0.02)), 'it was in front already in the solved frame (a foot in the open front)');
  same(draw([0, 0, 0], toe(-0.01, 0.2), toe(0.012, 0.2)), 'beside the panel');
  same(draw([0, 0, 0], toe(-0.01), toe(PANEL_DEPTH + 0.01)), 'too far through to be the same contact');
  same(draw([1, 1, 1], toe(-0.01), toe(0.012)), 'pinned corners never move');
  const P = draw([1, 1, 0], toe(-0.01), toe(0.012));
  assert.deepEqual([...P.subarray(0, 6)], [...X.subarray(0, 6)], 'pinned corners never move');
  assert.ok(P[8] > 0 && P[8] < 1.5 * (0.012 + PANEL_GAP), 'the free one does not make up for them');
});

// The event behind it: 0.07-0.1 s into walk -> run the right toe moves 68 mm a frame, and the prediction the worker solved the
// coat against is 2 cm off. Looked at in EVERY frame (the matrix of integrity.test.mjs samples every 6th), and also without the
// arm capsules: the arms lean on the coat there and used to hide the fault (3 of 3 runs failed without them, 2026-12-13).
for (const arms of [true, false]) {
  test(`coat hem covers the toe in every frame of walk -> run${arms ? '' : ', arm capsules removed'}`, () => {
    const D = loadData();
    if (!arms) D.colliders = { ...D.colliders, cloth: { ...D.colliders.cloth, capsules: D.colliders.cloth.capsules.filter(c => !/arm|hand/i.test(JSON.stringify(c))) } };
    const cfg = { ...CONFIG, timeline: [[-0.5, 'preroll', 'idle'], [0, 'idle', 'idle'], [0.5, 'walk', 'walk'], [1.7, 'run', 'run']], duration: 2, every: 1 };
    const bad = [];
    let frames = 0;
    runCase(D, CONFIG.outfits['tee+skirt+coat'], {}, { cfg, onFrame: ({ t, m }) => {
      const v = m['trenchcoat:body'].poke;
      if (t >= 1.7) frames++;
      if (v.n > 2 && v.mm > 5) bad.push(`${t.toFixed(3)} s: ${v.n} / ${v.mm.toFixed(1)} mm ${v.at.bone}`);
    } });
    console.log(`# ${frames} frames of the fade, over the limit: ${bad.length}`);
    assert.ok(frames >= 18);
    assert.deepEqual(bad, []);
  });
}
