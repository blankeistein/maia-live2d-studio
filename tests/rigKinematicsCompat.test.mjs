import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveOutfitAccessoryIds } from '../src/characters/outfitAccessories.ts';
import { deriveRigCapabilities, parseRigManifest } from '../src/characters/parseRig.ts';
import { PartRole, classifyPartRole } from '../src/engine/partRole.ts';

function loadPackAndRig(id) {
  const pack = JSON.parse(
    readFileSync(new URL(`../src/characters/${id}/pack.json`, import.meta.url), 'utf8')
  );
  const assetBaseRel = String(pack.assetBase || `./characters/${id}`)
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  const rigFile = typeof pack.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json';
  const rawRig = JSON.parse(
    readFileSync(new URL(`../public/${assetBaseRel}/${rigFile}`, import.meta.url), 'utf8')
  );
  const rig = parseRigManifest(rawRig, id);
  const propIds = Array.isArray(pack.props) ? pack.props.map((p) => p.id) : [];
  return { pack, rig, propIds };
}

const GOLDEN_CHARACTERS = [
  {
    id: 'langcore',
    capabilities: {
      ledGlow: true,
      tail: false,
      headFins: false,
      catEars: true,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_R', 'strap_R', 'strap_L', 'hip_pouch_ribbon_L'],
    expectedRoles: {
      cat_ear_R: PartRole.CAT_EAR,
      cat_ear_L: PartRole.CAT_EAR,
    },
    nonTailPartIds: [],
  },
  {
    id: 'dafeiyu',
    capabilities: {
      ledGlow: false,
      tail: true,
      headFins: true,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: [],
    expectedRoles: {
      whale_tail: PartRole.TAIL,
      head_fin_R: PartRole.HEAD_FIN,
      head_fin_L: PartRole.HEAD_FIN,
      prop_iron_basin_hat: PartRole.PROP_HEAD,
      prop_white_rice_bowl: PartRole.PROP_HAND,
      prop_begging_basin: PartRole.PROP_HAND,
      prop_fat_fish_plush: PartRole.PROP_FLOAT,
      prop_server_busy: PartRole.PROP_FLOAT,
      prop_deepthink_bubble: PartRole.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'sori',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['strap_zipper_R', 'strap_zipper_L', 'collar_headphones'],
    expectedRoles: {
      twintail_R: PartRole.TWINTAIL,
      twintail_L: PartRole.TWINTAIL,
    },
    nonTailPartIds: ['twintail_R', 'twintail_L'],
  },
  {
    id: 'idunn',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['waist_ribbon'],
    expectedRoles: {
      twintail_R: PartRole.TWINTAIL,
      twintail_L: PartRole.TWINTAIL,
    },
    nonTailPartIds: ['twintail_R', 'twintail_L'],
  },
  {
    id: 'moling',
    capabilities: {
      ledGlow: true,
      tail: false,
      headFins: false,
      catEars: true,
      starryEyes: true,
      bust: false,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_tail', 'ribbon_collar_R', 'ribbon_collar_L'],
    expectedRoles: {
      ribbon_tail: PartRole.RIBBON,
      cat_ear_R: PartRole.CAT_EAR,
      cat_ear_L: PartRole.CAT_EAR,
    },
    nonTailPartIds: ['ribbon_tail'],
  },
  {
    id: 'murasame',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_R', 'strap_R', 'strap_L', 'hip_pouch_L', 'ribbon_L'],
    expectedRoles: {
      prop_unit_tag: PartRole.PROP_FLOAT,
      prop_t_particle_alert: PartRole.PROP_FLOAT,
      prop_old_photo: PartRole.PROP_FLOAT,
      prop_paintbrush: PartRole.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'yukishi',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: [],
    expectedRoles: {
      prop_sleeping_cat: PartRole.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'lana',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['waist_ribbon'],
    expectedRoles: {},
    nonTailPartIds: ['jacket_back_tail'],
  },
  {
    id: 'ai-gemini',
    capabilities: {
      ledGlow: false,
      tail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: false,
      head9Axis: false,
    },
    outfitAccessories: ['cat_tail', 'skirt_ribbons'],
    expectedRoles: {},
    nonTailPartIds: ['cat_tail'],
  },
];

test(
  'bundled character kinematics compatibility golden invariants (roles, capabilities, outfit accessories)',
  () => {
    let checkedCount = 0;
    for (const spec of GOLDEN_CHARACTERS) {
      if (!existsSync(new URL(`../src/characters/${spec.id}/pack.json`, import.meta.url))) {
        continue;
      }
      checkedCount++;
      const { rig, propIds } = loadPackAndRig(spec.id);
      const partById = new Map(rig.parts.map((p) => [p.id, p]));

      const capabilities = deriveRigCapabilities(rig.parts, rig.bust, rig.head9Axis);
      for (const [key, expected] of Object.entries(spec.capabilities)) {
        assert.equal(capabilities[key], expected, `${spec.id}: capabilities.${key} mismatch`);
      }

      const outfitAccessories = resolveOutfitAccessoryIds(rig, propIds);
      assert.deepEqual(
        outfitAccessories,
        spec.outfitAccessories,
        `${spec.id}: resolveOutfitAccessoryIds mismatch`
      );

      for (const [partId, expectedRole] of Object.entries(spec.expectedRoles)) {
        const part = partById.get(partId);
        assert.ok(part, `${spec.id}: expected part "${partId}" to exist in rig.json`);
        assert.equal(
          classifyPartRole(part).role,
          expectedRole,
          `${spec.id}: role mismatch for "${partId}"`
        );
      }

      for (const partId of spec.nonTailPartIds) {
        const part = partById.get(partId);
        assert.ok(part, `${spec.id}: expected non-tail part "${partId}" to exist in rig.json`);
        assert.notEqual(
          classifyPartRole(part).role,
          PartRole.TAIL,
          `${spec.id}: "${partId}" must never be classified as PartRole.TAIL`
        );
      }
    }
    assert.ok(checkedCount > 0, 'expected at least one golden character pack to be present');
  }
);
