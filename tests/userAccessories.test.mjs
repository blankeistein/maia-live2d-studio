import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_WORN_ACCESSORIES,
  accessoryAnchorOrigin,
  accessoryPartGeometry,
  accessoryPartId,
  augmentRigManifest,
  isUserAccessoryPartId,
  parseWorn,
  rigEyeUnit,
  serializeWorn,
  wearAccessory,
  wornFromLibraryItem,
} from '../src/accessories/userAccessories.ts';

const RIG = {
  packId: 'demo',
  contentHash: 'abc',
  canvasWidth: 800,
  canvasHeight: 1200,
  neckPivot: [400, 420],
  eyeLCenter: [450, 300],
  eyeRCenter: [350, 300],
  parts: [
    { id: 'body_inner', zIndex: 10 },
    { id: 'hair_bangs', zIndex: 80 },
  ],
};

const worn = (over = {}) => ({
  key: 'a1b2c3d4e5f60718',
  libraryId: 'a1b2c3d4e5f60718',
  name: 'Top Hat',
  anchor: 'head',
  placement: { x: 0, y: 0, size: 2 },
  src: '/api/accessories/a1b2c3d4e5f60718/image',
  width: 200,
  height: 100,
  ...over,
});

test('eye unit and anchor origins scale with the rig', () => {
  assert.equal(rigEyeUnit(RIG), 100);
  assert.equal(rigEyeUnit({ ...RIG, eyeLCenter: [400, 300], eyeRCenter: [400, 300] }), 96);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'head'), [400, 185]);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'body'), [400, 510]);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'float'), [630, 250]);
});

test('part ids pick the renderer role and never leak unsafe keys', () => {
  assert.equal(accessoryPartId('head', 'beef'), 'prop_user_hat_beef');
  assert.equal(accessoryPartId('body', 'beef'), 'badge_user_beef');
  assert.equal(accessoryPartId('float', 'beef'), 'prop_user_beef');
  assert.equal(accessoryPartId('float', 'hat/../x'), 'prop_user_0');
  assert.ok(isUserAccessoryPartId('badge_user_beef'));
  assert.ok(!isUserAccessoryPartId('prop_whale_plush'));
});

test('geometry: head accessories rest on their bottom edge, others are centred', () => {
  const head = accessoryPartGeometry(RIG, worn());
  assert.deepEqual(head.bounds, { x: 300, y: 85, w: 200, h: 100 });
  assert.deepEqual(head.pivot, [400, 185]);

  const body = accessoryPartGeometry(RIG, worn({ anchor: 'body', placement: { x: 0.5, y: -0.2, size: 1 } }));
  assert.deepEqual(body.bounds, { x: 400, y: 465, w: 100, h: 50 });
  assert.deepEqual(body.pivot, [450, 490]);
});

test('augmentRigManifest appends parts on top and only rehashes on picture changes', () => {
  assert.equal(augmentRigManifest(RIG, []), RIG);

  const hat = worn();
  const badge = worn({ key: 'ff00', libraryId: null, anchor: 'body', src: 'blob:x', name: 'Pin' });
  const out = augmentRigManifest(RIG, [hat, badge]);
  assert.equal(RIG.parts.length, 2, 'base manifest untouched');
  assert.deepEqual(
    out.parts.slice(2).map((p) => [p.id, p.zIndex, p.group, p.visible]),
    [
      ['prop_user_hat_a1b2c3d4e5f60718', 81, 'accessory', true],
      ['badge_user_ff00', 82, 'accessory', true],
    ]
  );
  assert.notEqual(out.contentHash, RIG.contentHash);

  const moved = augmentRigManifest(RIG, [worn({ placement: { x: 1, y: 1, size: 3 } }), badge]);
  assert.equal(moved.contentHash, out.contentHash);
  assert.notEqual(augmentRigManifest(RIG, [hat]).contentHash, out.contentHash);
});

test('wearAccessory replaces by key and enforces the limit', () => {
  let list = [];
  for (let i = 0; i < MAX_WORN_ACCESSORIES; i++) {
    list = wearAccessory(list, worn({ key: `a${i}` }));
  }
  assert.equal(list.length, MAX_WORN_ACCESSORIES);
  assert.equal(wearAccessory(list, worn({ key: 'ffff' })), null);
  const replaced = wearAccessory(list, worn({ key: 'a0', name: 'Renamed' }));
  assert.equal(replaced.length, MAX_WORN_ACCESSORIES);
  assert.equal(replaced.at(-1).name, 'Renamed');
});

test('persistence keeps published accessories only and rejects tampered entries', () => {
  const item = {
    id: 'a1b2c3d4e5f60718',
    name: 'Top Hat',
    anchor: 'head',
    placement: { x: 0.1, y: -0.2, size: 2 },
    width: 200,
    height: 100,
    bytes: 1,
    createdAt: 1,
  };
  const list = [wornFromLibraryItem(item), worn({ key: 'd1', libraryId: null, src: 'blob:draft' })];
  const restored = parseWorn(serializeWorn(list));
  assert.deepEqual(restored, [wornFromLibraryItem(item)]);

  assert.deepEqual(parseWorn('not json'), []);
  assert.deepEqual(parseWorn('{"id":"x"}'), []);
  const tampered = JSON.stringify([
    { ...item, id: '../../evil' },
    { ...item, anchor: 'tail' },
    { ...item, width: 99999 },
    { ...item, name: '<img src=x>' },
  ]);
  const cleaned = parseWorn(tampered);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].name, 'img src=x');
  assert.equal(cleaned[0].src, '/api/accessories/a1b2c3d4e5f60718/image');
});
