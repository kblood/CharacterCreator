// SPDX-License-Identifier: GPL-3.0-or-later
// Inside / distance queries against a posed triangle mesh (the skinned body). CPU only, no dependencies.
//   winding(x, y, z)       generalized winding number (Jacobson 2013): ~1 inside, ~0 outside, ~2 where two parts of the
//                          body overlap (an arm pressed into the chest). It sums the solid angle of EVERY triangle, so
//                          holes, folds and a wrong nearest normal cannot flip it. Far groups of triangles are replaced by
//                          their dipole (Barill 2018, "fast winding numbers"); windingExact() is the plain sum.
//   nearest(x, y, z, max)  closest triangle, unlimited reach by default: { d, t (triangle), u, v, w (barycentric) }
//   refit(P)               new positions, same triangles (a new pose): O(triangles), no rebuild
const LEAF = 8, BETA = 2.2;

export function createBodyField(P0, index) {
  const T = Uint32Array.from(index), n = T.length / 3, order = Uint32Array.from({ length: n }, (_, i) => i);
  let P = P0;
  const cen = new Float64Array(3 * n);
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) cen[3 * t + k] = (P[3 * T[3 * t] + k] + P[3 * T[3 * t + 1] + k] + P[3 * T[3 * t + 2] + k]) / 3;
  // ---- tree: nodes in depth-first order, children always after their parent (refit walks backwards) ----
  const lo = [], hi = [], left = [], right = [];
  (function build(a, b) {
    const me = lo.length; lo.push(a); hi.push(b); left.push(-1); right.push(-1);
    if (b - a <= LEAF) return me;
    let ax = 0, ext = -1;
    for (let k = 0; k < 3; k++) {
      let l = Infinity, h = -Infinity;
      for (let i = a; i < b; i++) { const c = cen[3 * order[i] + k]; if (c < l) l = c; if (c > h) h = c; }
      if (h - l > ext) { ext = h - l; ax = k; }
    }
    order.subarray(a, b).sort((x, y) => cen[3 * x + ax] - cen[3 * y + ax] || x - y);
    const m = (a + b) >> 1;
    left[me] = build(a, m); right[me] = build(m, b);
    return me;
  })(0, n);
  const N = lo.length, box = new Float64Array(6 * N), dip = new Float64Array(7 * N);   // dip: area-weighted centre, normal * area, radius^2 * beta^2
  const area = new Float64Array(N);
  const stack = new Int32Array(128);

  function refit(Pn) {
    P = Pn;
    for (let q = N - 1; q >= 0; q--) {
      const b = 6 * q, d = 7 * q; let A = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      if (left[q] < 0) {
        for (let i = lo[q]; i < hi[q]; i++) {
          const t = order[i], a = 3 * T[3 * t], e = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
          for (const v of [a, e, c]) {
            if (P[v] < x0) x0 = P[v]; if (P[v] > x1) x1 = P[v];
            if (P[v + 1] < y0) y0 = P[v + 1]; if (P[v + 1] > y1) y1 = P[v + 1];
            if (P[v + 2] < z0) z0 = P[v + 2]; if (P[v + 2] > z1) z1 = P[v + 2];
          }
          const ux = P[e] - P[a], uy = P[e + 1] - P[a + 1], uz = P[e + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
          const mx = (uy * wz - uz * wy) / 2, my = (uz * wx - ux * wz) / 2, mz = (ux * wy - uy * wx) / 2, s = Math.hypot(mx, my, mz);
          A += s; nx += mx; ny += my; nz += mz;
          cx += s * (P[a] + P[e] + P[c]) / 3; cy += s * (P[a + 1] + P[e + 1] + P[c + 1]) / 3; cz += s * (P[a + 2] + P[e + 2] + P[c + 2]) / 3;
        }
      } else for (const c of [left[q], right[q]]) {
        const B = 6 * c, E = 7 * c, s = area[c];
        x0 = Math.min(x0, box[B]); y0 = Math.min(y0, box[B + 1]); z0 = Math.min(z0, box[B + 2]);
        x1 = Math.max(x1, box[B + 3]); y1 = Math.max(y1, box[B + 4]); z1 = Math.max(z1, box[B + 5]);
        A += s; cx += s * dip[E]; cy += s * dip[E + 1]; cz += s * dip[E + 2]; nx += dip[E + 3]; ny += dip[E + 4]; nz += dip[E + 5];
      }
      box[b] = x0; box[b + 1] = y0; box[b + 2] = z0; box[b + 3] = x1; box[b + 4] = y1; box[b + 5] = z1;
      area[q] = A;
      if (A > 0) { cx /= A; cy /= A; cz /= A; } else { cx = (x0 + x1) / 2; cy = (y0 + y1) / 2; cz = (z0 + z1) / 2; }
      const rx = Math.max(x1 - cx, cx - x0), ry = Math.max(y1 - cy, cy - y0), rz = Math.max(z1 - cz, cz - z0);
      dip[d] = cx; dip[d + 1] = cy; dip[d + 2] = cz; dip[d + 3] = nx; dip[d + 4] = ny; dip[d + 5] = nz; dip[d + 6] = (rx * rx + ry * ry + rz * rz) * BETA * BETA;
    }
    return field;
  }

  /** signed solid angle of triangle t from p (van Oosterom & Strackee), as a fraction of 2 pi * 2 */
  function solid(t, px, py, pz) {
    const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
    const ax = P[a] - px, ay = P[a + 1] - py, az = P[a + 2] - pz, bx = P[b] - px, by = P[b + 1] - py, bz = P[b + 2] - pz;
    const cx = P[c] - px, cy = P[c + 1] - py, cz = P[c + 2] - pz;
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    return Math.atan2(det, la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb);
  }
  function winding(px, py, pz) {
    let s = 0, far = 0, sp = 0; stack[sp++] = 0;
    while (sp) {
      const q = stack[--sp], d = 7 * q, rx = dip[d] - px, ry = dip[d + 1] - py, rz = dip[d + 2] - pz, r2 = rx * rx + ry * ry + rz * rz;
      if (r2 > dip[d + 6]) far += (rx * dip[d + 3] + ry * dip[d + 4] + rz * dip[d + 5]) / (r2 * Math.sqrt(r2));
      else if (left[q] < 0) for (let i = lo[q]; i < hi[q]; i++) s += solid(order[i], px, py, pz);
      else { stack[sp++] = left[q]; stack[sp++] = right[q]; }
    }
    return s / (2 * Math.PI) + far / (4 * Math.PI);
  }
  function windingExact(px, py, pz) { let s = 0; for (let t = 0; t < n; t++) s += solid(t, px, py, pz); return s / (2 * Math.PI); }

  const boxD2 = (q, px, py, pz) => {
    const b = 6 * q, dx = Math.max(box[b] - px, 0, px - box[b + 3]), dy = Math.max(box[b + 1] - py, 0, py - box[b + 4]), dz = Math.max(box[b + 2] - pz, 0, pz - box[b + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  const C = [0, 0, 0];                                 // barycentric of the last closest()
  function nearest(px, py, pz, max = Infinity) {
    let best = max * max, bt = -1, bu = 0, bv = 0, bw = 0, sp = 0; stack[sp++] = 0;
    while (sp) {
      const q = stack[--sp];
      if (boxD2(q, px, py, pz) >= best) continue;
      if (left[q] < 0) for (let i = lo[q]; i < hi[q]; i++) {
        const d = closest(P, 3 * T[3 * order[i]], 3 * T[3 * order[i] + 1], 3 * T[3 * order[i] + 2], px, py, pz, C);
        if (d < best) { best = d; bt = order[i]; [bu, bv, bw] = C; }
      } else {
        const l = left[q], r = right[q], a = boxD2(l, px, py, pz), b = boxD2(r, px, py, pz);
        if (a < b) { stack[sp++] = r; stack[sp++] = l; } else { stack[sp++] = l; stack[sp++] = r; }
      }
    }
    return bt < 0 ? null : { d: Math.sqrt(best), t: bt, u: bu, v: bv, w: bw };
  }
  /** Point of triangle t (barycentric u, v, w), moved `lift` metres out along the triangle's normal. */
  function pointOn({ t, u, v, w }, lift = 0) {
    const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2], o = [0, 1, 2].map(k => u * P[a + k] + v * P[b + k] + w * P[c + k]);
    if (!lift) return o;
    const x = [0, 1, 2].map(k => P[b + k] - P[a + k]), y = [0, 1, 2].map(k => P[c + k] - P[a + k]);
    const m = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]], l = Math.hypot(...m) || 1;
    return o.map((p, k) => p + lift * m[k] / l);
  }
  const field = { triangles: n, index: T, refit, winding, windingExact, nearest, pointOn };
  return refit(P0);
}

/** Squared distance p -> triangle (Ericson, Real-Time Collision Detection 5.1.5); barycentric of the closest point in o. */
function closest(P, a, b, c, px, py, pz, o) {
  const abx = P[b] - P[a], aby = P[b + 1] - P[a + 1], abz = P[b + 2] - P[a + 2], acx = P[c] - P[a], acy = P[c + 1] - P[a + 1], acz = P[c + 2] - P[a + 2];
  const apx = px - P[a], apy = py - P[a + 1], apz = pz - P[a + 2], d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const set = (u, v, w) => {
    o[0] = u; o[1] = v; o[2] = w;
    const x = apx - v * abx - w * acx, y = apy - v * aby - w * acy, z = apz - v * abz - w * acz;
    return x * x + y * y + z * z;
  };
  if (d1 <= 0 && d2 <= 0) return set(1, 0, 0);
  const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(0, 1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / ((d1 - d3) || 1); return set(1 - v, v, 0); }
  const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(0, 0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / ((d2 - d6) || 1); return set(1 - w, 0, w); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3 + d5 - d6) || 1); return set(0, 1 - w, w); }
  const den = 1 / (va + vb + vc);
  return set(va * den, vb * den, vc * den);
}
