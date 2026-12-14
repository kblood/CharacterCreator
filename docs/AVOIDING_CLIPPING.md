# Avoiding clipping (cloth through cloth, body through cloth)

What was learned while building the garments, the hoodie / shirt / shorts and dress / jacket / boots batches
(2026-10-01). It is practical, not complete: some root causes are still open (section 4). The build is in
`blender/cc_clothing.py`, the runtime cloth in `web/cloth/`, the checks in `tools/`. Recipe and pitfalls table:
[CLOTHING_GUIDE.md](CLOTHING_GUIDE.md).

## 1. Symptom -> likely cause -> what to try

| symptom | likely cause | what to try |
|---|---|---|
| Lower garment (T-shirt, skirt) shows through an outer garment in walk / run | Outer fitted too close; skinning differs between the two meshes | `clearance()` fits each garment over every earlier one (`lower`); raise `EPS_LAYER` gap for that pair via `sim_layer_gap` (over a simulated skirt) or `hide_lower` (drop tee triangles under a fully pinned outer). |
| A garment ignores another one completely (dress skirt 22-30 mm through the coat) | `GARMENTS` order: a garment built earlier never sees a later one (clearance uses `self.done`) | Declare `CONFLICTS` unless the order can change (zone bits are the `GARMENTS` index, so it usually cannot). |
| Skin "sinks" through a loose waist / hem when the hands hang at the hips | Skin under a loose garment stays drawn (garment > 2 cm off the skin) | `zone_near` (0.045 shirt / hoodie, 0.05 dress, 0.07 jacket). |
| Thigh through the pinned top of a cloth skirt in jump | Pinned vertices get no thigh share; the skin there is the zone boundary | `zone_near_pinned=(0.2, 0.10)`. `legShareFront` 1.0 alone was not enough and cost stretch. |
| Red shards / bodice through a belt | Belt placed by rays at its 36 columns only | `belt_clamp` (closed `coat_skirt`), never above the belt's top edge (pulls the bodice under the skin). |
| T-shirt armpit through the jacket side in jump | Ray along the normal misses the outer garment in the armpit | `hide_grow=2`. |
| Hidden skin visible between garment triangles ("holes") | Zone computed on quads, GLB draws triangles | `zone_tris=True`. |
| A tiny island of skin stays drawn inside a shoe / boot (20-30 mm "through the boot") | Not in MakeHuman's delete list | `zone_fill=True` (islands of <= 8 vertices enclosed by the zone join it). |
| Toe 2-3 mm through the middle of a large toe-cap face | Every boot vertex clears the skin, the face does not | `wrap_body=True` (skin points wrapped like a closed lower layer), reach `WRAP_BODY_REACH` 0.01 m. |
| A spike of one boot toe through the floor at one body corner only | `wrap_body` with the full `FIX_RANGE` reach: toe sides against the squashed sole met far sole faces, repeated wrap rounds added up to 75 mm | Short wrap reach (above). Check: per-target max delta should be left/right symmetric. |
| Sock / boot shaft triangle outside the shoe while all its vertices are inside | Exporter triangulated an n-gon differently from the fit's fan (a sliver folded over) | `dissolve_flat` triangulates the inner part's (`cc_sec`) n-gons itself. Not the outer boot: that changed the jeans fit. |
| Shoe through the jeans hem | One collider per lower garment let the sock hide the tongue | Every connected part is its own clearance collider; `wrap()` for closed lower garments. |
| Hole under the jaw showing the mouth interior (red) | Zone ray from the jaw underside met the collar within `reach` -> skin above the garment hidden | Zone limited to the garment's highest vertex + 5 mm (open garments). |
| Long hair / braid into a hood or tall collar | Hair is static | `web/materials.js` `createHairCollider` + `calibrate(garments)`; a strand starting at the nape can still touch. |
| Forearm inside the waist of a loose coat while standing; hard pins inside the body | The waist stands 5-8 cm off the body and is pinned; the clips let the arms hang where a T-shirt leaves room | `arm_clearance` (section 2), at most 12 degrees. What is missing then: `waist_in` on the morphs that need it. Not a smaller waist for everybody: that changes the cut. |
| A strip of T-shirt between the jacket's hem and the belt, on a big soft body only | Belt and skirt are bound to the skin, and that slides down with the belly; the hem does not | `hem_overlap` (`coat_hem_under_belt`): per morph, the belt stays 8 mm over the hem. |
| The skirt bulges out over the belt, on a body where the waist is narrow | Less than `layerThickness` (15 mm) between the skirt and the T-shirt under it: the solver pushes the skirt out, the belt is pinned | Bring the skirt in, the belt less (`waist_in_belt`). |
| A large breast inside the pinned waist, only with several breast sliders together | The detail morphs (height, spacing, form) are fitted one at a time, and on the largest cup, not the largest SOFT cup | `breast_room` (`coat_breast_room`): the rest over all 27 settings goes into the corrective of large + soft. |
| A toe comes through the middle of a hem panel for 1-2 frames, all particles around it are in front of it | The contacts move particles, and those are 4-8 cm apart | Fixed in `web/cloth/drawfix.js` (panels, docs/CLOTH_RUNTIME.md Frame flow 6). |
| A spike from a belt corner into the belly | `coat_skirt`: above the skirt the ray at a front edge passes through the open front, radius 0 | Fixed: the corner takes the radius of the belt row below. Seen only by `garment_inside`: it lies inside hidden skin. |
| Step / bump at the hip sides of a cloth skirt (dress), cloth on only | UNVERIFIED, see section 4 | - |

## 2. Design-time rules for a new garment

**Layer order and conflicts**
- Layers: 1 shoes / boots, 2 bottoms, 3 tops (and the dress), 4 outerwear. A garment is fitted over everything
  built before it in `GARMENTS` with a lower layer. Something built later is invisible to it.
- If two items cannot be fitted in a fixed order for every outfit, declare `CONFLICTS` in `cc_clothing.py`
  (mirrored by `web/clothing_rules.js resolveOutfit`). A conflict is cheaper than a fragile fit. Current:
  hoodie x coat, jacket x coat / hoodie / dress, dress x coat.
- `coat_envelope=False` on garments that must not widen the coat's generated skirt (shirt, shorts, dress).

**Clearance and thickness**
- `EPS_LAYER` 3 mm minimum over a lower garment; `FIX_RANGE` 3 cm: anything deeper is treated as mis-associated
  and not moved. Do not raise `FIX_RANGE` to "fix" a poke; find the wrong association.
- Over a simulated lower garment (skirt): `hides_lower=True` + `sim_layer_gap` 0.018.
- Coat `layerThickness` 0.015 (0.018 gave new toe pokes). Change it only with the full matrix.
- Loose tops: `inflate` (jacket 8 mm, hoodie 6 mm) before clearance, same offset in every shape key.

**What to pin (cloth garments)**
- Pin (`pinTop` / `pinBottom`) everything the body holds: waist band, bodice. Only the skirt below the hips is free.
- `legShare` / `legShareFront`: thigh skinning share of the skirt. Dress: 0.6 / 0.8 (1.0 cost stretch p99).
- `limit="arms,hips"` capsules push particles out; `limitSlack` 0.008 on the dress (hands at the sides).
- Keep `check_garment` stretch rows green: p99 <= 1.65, mean <= 1.3, body pen <= cloth off.

**Arms beside a loose garment**
- The clips hold the arms where a body in thin clothes holds them (upper arm 6 deg out in idle). A coat waist 5-8 cm off the body is
  then in the way, and a hard pin cannot give way. `arm_clearance=(deg, {morph: deg})` on the garment holds the upper arms further
  out, in every clip, while it is worn. Legs, trunk and the garment itself do not change.
- `arm_clearance` has a `max`, 12 degrees for the coat: with 21.6 degrees, which the fit gave heavy + no muscle, the character stood like a
  gunslinger. Beyond the cap the waist gives way (`waist_in`), and what is left stays inside (section 4).
- The need depends on the body: 0 deg on a thin one, 15 deg on heavy + no muscle. So it is a base angle plus one delta per
  morph, not one angle for all. Fit: the smallest angle on 132 shapes (32 named, 100 random) that keeps every hard pin 8 mm clear in idle,
  walk and run and the fabric up to 5 cm above the pins out of the arm, then a linear fit that is never below it.

**Zones (hidden skin)**
- Zone bit = index in `GARMENTS` (dress 2048, jacket 4096, boots 8192). Adding a garment in the middle of the
  list renumbers all later ones.
- Zone rules in `covered()`: `zone_tris`, `zone_near`, `zone_near_pinned`, `zone_fill`; plus the top limit.
  A hidden vertex must have garment over it in every pose, or it is a hole; a drawn vertex near the zone
  boundary is what pokes through.

**Shoes, boots, hems**
- Shoe soles: `sole=dict(top, floor)` squashes everything below `top` onto the floor band.
- Socks / shafts (`cc_sec`, `secondary_from="small_components"`): `sock_weights` + `keep_inside` keep them >= 3 mm
  inside the shoe at every shape.
- Jeans over the boot shaft (boots layer 1, jeans fitted over them) passes the harness. Tucking in would need the
  boot fitted over every jeans shape; not tried.
- Hem / tuck: a top over a skirt keeps `sim_layer_gap`; a flared skirt uses `flare` (no new vertices).

## 3. The checks: what they do, how long they take

| check | what | time (this PC) | when |
|---|---|---|---|
| `node tools/check_garment.mjs <id> --bodies all` | budgets, licence, skinning, 92 morphs, clearance to skin / lower layers on 9 bodies + 69 morph extremes, holes, cloth sim rows (cloth garments), integrity per body | ~1-2 min skinned, ~5-10 min a cloth garment | every garment change; must end `=> OK` |
| `node tools/garment_inside.mjs [id ...]` | skinned points INSIDE the closed body (winding number), hard pins apart, rest on 37 shapes + idle / walk / run on 9 bodies; also finds what hidden skin covers up | ~1-4 min a garment | every new garment, every change of a clip or of `cloth` pins |
| `node --test` | whole suite incl. reduced integrity matrix, sock-inside, hole tests, walk / run limits | ~4 min | before handing over |
| `node tools/cloth_integrity.mjs` (default timeline) | full matrix: every outfit x 9 bodies x idle / walk / run / idle>run, worker path | ~30-40 min | on demand only |
| `... --timeline moves` / `--timeline land` | strafe, walk_back, jump, idle variants / fall + land | ~1 h / ~30 min | on demand only |
| headless screenshots of a staged copy | what no metric sees (spikes at one morph corner, jaw hole, hip step) | ~10 min for ~40 strips | after a visual-affecting change |

The long matrix is a measuring tool, not a ship gate: it has a known nonzero baseline (20 / 5108 default) and
several cases are chaotic (section 4). Compare before / after on the same machine and timeline; report the delta.
A case fails at > 2 vertices AND > 5 mm.

Fast loops used while tuning: build into a scratch folder (`build_base.py -- <dir>/base_body.glb`), run
`check_garment <dir>/clothing_<id>.glb`, then `cloth_integrity` on just the outfits / bodies involved
(`runCase(D, outfit, body, {cfg})` with `loadData(dir)`). Note: cloth params come from the GLB extras
(`ccCloth`), so editing `clothing.json` does not change the sim; override `D.garments[id].extras` in a script.

## 4. Known unsolved problems (UNVERIFIED hypotheses)

**Coat over T-shirt + jeans, female (`tests/cloth.test.mjs`)** - chaotic. Moving the T-shirt by +-1e-7 m flips
pass / fail; 4 of 8 perturbations pass on the dress / jacket / boots build (1 of 8 before). Seen: tee / jeans at
the front hip through the coat in run, 2-4 vertices, 24-36 mm.
- Since ROADMAP M2 the test runs a FIXED set of 8 seeded perturbations (`tools/perturb.mjs`, the T-shirt's bind
  positions +-1e-7 m) and asserts how many pass (`COAT_CHAOTIC` in `tests/cloth.test.mjs`; threshold >= 6 of 8 is
  PROVISIONAL until the owner decides ROADMAP decision 3). Same seeds -> same count on every run. Measured on
  87bd0d7: 5 of 8 (seeds 3, 4, 6, 7, 8 pass), so the test is red; the solver is not tuned to make it green.
- 2026-12-13, with `arm_clearance` on the coat: 8 of 8, nothing through the coat on any seed, median stretch p99 1.593 -> 1.215.
  The forearms no longer push on the pinned waist. Solver and thresholds are unchanged.
- Hypothesis: the coat's free panel at the hip sits within one solver iteration of the layer; a small phase
  difference decides which side it settles on.
- Next: measure the margin (closest coat particle to the tee at the hip over the run) instead of pass / fail;
  try a hip-only `layerThickness` or a pinned band 2-3 cm lower at the hip. Do not pick a lucky build.

**Toe through the coat hem, walk -> run: solved 2026-12-13** (`integrity: tee+skirt+coat / neutral` was red for a day)
- Cause: in a fade the worker's prediction misses by about 2 cm, the lag shift then pulls the hem back over a toe that moves 68 mm
  a frame, and the toe passes between particles that are 4-8 cm apart. Not the arms: they leaned on the coat and hid it. Fix: the
  panel contact of `web/cloth/drawfix.js`.
- Chaotic (coat bind positions +-1e-7 m), so counted over 49 seeds of that test: 0 fail, 3 before the arm clearance, 6 with it alone.
  Full matrix, the six outfits with the coat: 2 of 1800 cases over the limit, 5 and 9 before.
  Wider (3 outfits x 9 bodies x 4 seeds, every 2nd frame): 3 of 15012 frames over the limit, 75 and 22 before.
- Left: run, child 12 vertices / 24 mm and female 3 / 8 mm, shoe through the coat in one frame. There the foot is 2-3 cm through in the
  SOLVED frame already, so it is the solver's contact at 60 fps, not the drawn frame.

**Hard pins of the coat inside the body, at the arm cap (2026-12-13)** - more than 12 degrees looks like a gunslinger, so some bodies keep
less room than the 8 mm the fit asks for. Ordinary bodies (sliders within +-0.6, 150 random ones) are all clear in idle, walk and run, by
5.7 mm or more. Of random bodies over the full slider range 61 of 150 and 75 of 200 want more than 12 degrees (up to 29), and in idle 19 of
the 150 and 5 of the 200 have a pin inside. The known groups (mm inside, idle / walk / run):
- heavy, no muscle, uncommon proportions, any age, either sex: the worst group, the forearm presses into the waist. Boy 20 / 20 / 20, the worst
  random boy 24 / 22 / 22, girl 14 / 13 / 13, short old man 19 / 10 / 6, an average-height adult 6 / 2 / 3. A grown man of average height is clear, by 5;
- a short girl without muscle, uncommon proportions (the worst of 100 random bodies): 13 mm in idle, 7 in walk; another, taller: 3 mm in run;
- the corner of all sliders (`corner_girl`): 4 mm in walk, 18 in run, there the thigh and the belly. `corner_boy` is clear, by 0.6 mm in walk.
- the other clips, 37 shapes x 12 clips: girl `idle_fidget` 8 mm (3 without the cap), `soft+low+wide+pointed` jump 5, `corner_boy` jump 11,
  `corner_girl` jump 32 / land 25 / `idle_fidget` 13. Heavy + no muscle and the child touch in `idle_fidget` (2 and 1 mm in the independent
  check, 0.1 and none in `garment_inside`). The heavy, uncommon group was not measured in these clips.
- No morph belongs to those mixes, so there is nothing to correct in the build. `tests/garment_inside.test.mjs` `PIN_FLOOR` holds the
  numbers. Next, if it ever shows: the elbow (forearm outwards), not more shoulder.

**T-shirt visible between the coat's jacket and belt, extreme shapes (2026-12-13)** - seen in the independent check, not fixed:
- large soft breasts, worst when low: thin slivers in idle and run. Inferred: the belt is pushed out, the jacket is not;
- a short thin girl with uncommon proportions: a hole in the jacket's back above the belt. Inferred: `waist_in` pulls the jacket in;
- heavy with uncommon proportions: patches at the back of the belt; heavy + no muscle: a hairline at the belt in run.

**Armpit fabric of the coat inside the body** - on heavy + no muscle 106 / 117 / 164 points in idle / walk / run, up to 38 mm. Hidden by the arm.

**T-shirt speck at the rear armpit of the coat, run (female, heavy)** - one T-shirt vertex (shoulder blade side, 1.19-1.25 m) comes 15 mm
through while the arm swings back; the arm used to hide it. Below the limit of the harness, visible in a close-up.
- Next: hide that T-shirt part under the coat (zone), not a thicker coat.

**Dress hip step (cloth on, clearest on male bodies)** - a step / bump in the skirt at the hip sides below the
belt; cloth off is smooth.
- Not the `hips` limit capsule: `limit="arms"` changed nothing measurable.
- Hypothesis: the pinned -> free transition (`pinBottom="hip-0.12"`, `clearance_ramp` 0.15): the pinned top holds
  the 3 cm clearance, the free part below drops inward under gravity, and the smoothstep is narrow.
- Next: screenshot strips with `pinBottom` -0.08 / -0.16 and a wider ramp; compare stretch p99 and the jump case
  (`zone_near_pinned` depends on `pinTop`).

**Jeans / shorts at the pelvis, old body, jump / land (briefs and body, 3-4 vertices, 5-7 mm)** - also without
boots. Hypothesis: the old body's pelvis corrective plus the deep crouch; jeans are skinned only.

**Bra under dress / jacket, female `idle_fidget` (3 vertices, 29.9 mm sink)** - `under_outer` now keeps the bra
under the dress and jacket at every shape, which moved it slightly. Hypothesis: the hand in fidget is not a cloth
layer, the 29.9 mm is the hand reaching the chest.

**Coat:jeans neutral jump (5 vertices, 7.4 mm)** - new since jeans are fitted over the boots (the jeans changed
slightly everywhere). Hypothesis: same hip region as the chaotic coat case.

**Hair at collars** - static hair; `calibrate()` grows the upper-back capsule to the worn garments. A strand rooted
at the nape can still meet a hood roll or jacket collar.

## 5. Adding a regression case

- Static, every body (bind pose): add a test in `tests/integrity.test.mjs` like "sock triangles stay inside":
  build surfaces with `outfitSurfaces(D, createCharacter(D, sliders), [item], CFG)` and assert the bad list is
  `[]`. Include the male variant (`{ gender: 1, ...body }`): many problems appear only at male corners.
- Animated, a few bodies: add `[outfit, body]` to `MATRIX` in `tests/integrity.test.mjs` (short timeline,
  `every: 6`). If a case must stay failing for now, add it to `KNOWN_FAILING` with a reason; the suite checks that
  every known entry still fails.
- Per garment: limits in `tests/clothing.test.mjs` (`LIM` walk / run skin / mm / layers / legs, holes `MAX`,
  `UNDER` layers). Write the measured value and the date in a comment next to the limit; never raise a limit to
  pass.
- A new outfit for the long matrix: `CONFIG.outfits` in `tools/cloth_integrity.mjs` (and a reason in a comment if
  a pair is left out because of a conflict).
- Checker-level: `tools/check_garment.mjs` `CONFIG` (budgets, holes `max` with a `reason`). Put any exception in
  `knownExceptions` with a reason and a TODO, not a silent threshold change.
