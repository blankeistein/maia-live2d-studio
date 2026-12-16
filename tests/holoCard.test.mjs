import test from 'node:test';
import assert from 'node:assert/strict';

test('holo card parameter clamps, view vector, and backside visibility obey holo-card contract', async () => {
  const {
    clampHoloDepth,
    clampContourGlow,
    clampFoilPower,
    computeHoloViewVector,
    isHoloCardFrontVisible,
    snapCardFlipBase,
  } = await import('../src/engine/holoCardMath.ts');

  assert.equal(clampHoloDepth(-10), -3);
  assert.equal(clampHoloDepth(10), 3);
  assert.equal(clampHoloDepth(1.25), 1.25);
  assert.equal(clampHoloDepth(Number.NaN), 0);

  assert.equal(clampContourGlow(-1), 0);
  assert.equal(clampContourGlow(5), 3);
  assert.equal(clampFoilPower(-0.5), 0);
  assert.equal(clampFoilPower(3), 1.5);

  const view = computeHoloViewVector(30, -30);
  assert.ok(Math.abs(view.viewX - -0.325) < 1e-6);
  assert.ok(Math.abs(view.viewY - 0.325) < 1e-6);

  // Front visible around 0 deg and 360 deg; back isolated around 180 deg
  assert.equal(isHoloCardFrontVisible(0, 0), true);
  assert.equal(isHoloCardFrontVisible(20, 40), true);
  assert.equal(isHoloCardFrontVisible(0, 180), false);
  assert.equal(isHoloCardFrontVisible(10, 195), false);
  assert.equal(isHoloCardFrontVisible(0, 360), true);

  assert.equal(snapCardFlipBase(40), 0);
  assert.equal(snapCardFlipBase(130), 180);
  assert.equal(snapCardFlipBase(-120), -180);
  assert.equal(snapCardFlipBase(350), 360);
});

test('computeArtAspectScale preserves exact character proportions across desktop, mobile, and 5:7 sources', async () => {
  const { computeArtAspectScale } = await import('../src/engine/holoCardMath.ts');

  // Wide desktop canvas (1440x900) mapped onto 5:7 portrait card (aspect 1.4) -> crops X only
  const desktop = computeArtAspectScale(1440, 900, 1.4);
  assert.equal(desktop.scaleY, 1);
  assert.ok(Math.abs(desktop.scaleX - (900 / 1440) / 1.4) < 1e-6);

  // Tall mobile canvas (390x844) mapped onto 5:7 portrait card -> crops Y only
  const mobile = computeArtAspectScale(390, 844, 1.4);
  assert.equal(mobile.scaleX, 1);
  assert.ok(Math.abs(mobile.scaleY - 1.4 / (844 / 390)) < 1e-6);

  // Matching 5:7 imported image -> exact 1:1 UV
  const exact = computeArtAspectScale(1000, 1400, 1.4);
  assert.deepEqual(exact, { scaleX: 1, scaleY: 1 });
});

test('computeCardTiltFromTracking and stepCardOrientation couple cleanly to gyro, webcam, demo, and cursor', async () => {
  const { computeCardTiltFromTracking, stepCardOrientation } = await import(
    '../src/engine/holoCardMath.ts'
  );

  const gyroTilt = computeCardTiltFromTracking({
    mode: 'gyro',
    timeSec: 0,
    pointerNormX: 0,
    pointerNormY: 0,
    headYawDeg: 20,
    headPitchDeg: -12,
  });
  assert.ok(gyroTilt.tiltY > 15 && gyroTilt.tiltY <= 34);
  assert.ok(gyroTilt.tiltX > 10 && gyroTilt.tiltX <= 30);

  const demo0 = computeCardTiltFromTracking({
    mode: 'demo',
    timeSec: 0,
    pointerNormX: 0,
    pointerNormY: 0,
    headYawDeg: 0,
    headPitchDeg: 0,
  });
  assert.ok(Math.abs(demo0.tiltY - 30) < 1e-6);

  let pose = { x: 0, y: 0, tx: 12, ty: 180, base: 180 };
  for (let i = 0; i < 40; i++) {
    pose = stepCardOrientation(pose, 0.03);
  }
  assert.ok(Math.abs(pose.x - 12) < 0.1);
  assert.ok(Math.abs(pose.y - 180) < 0.2);
});

test('classifyImportedCardFiles detects holo-card packs, banana3-25d-parallax folders, and single backgrounds', async () => {
  const { classifyImportedCardFiles } = await import('../src/engine/holoCardMath.ts');

  const holo = classifyImportedCardFiles([
    'my-card/manifest.json',
    'my-card/character.png',
    'my-card/background.png',
    'my-card/ui.png',
    'my-card/structure.png',
    'my-card/back.png',
  ]);
  assert.equal(holo.kind, 'holo-pack');
  assert.equal(holo.character, 'my-card/character.png');
  assert.equal(holo.background, 'my-card/background.png');
  assert.equal(holo.ui, 'my-card/ui.png');
  assert.equal(holo.structure, 'my-card/structure.png');
  assert.equal(holo.back, 'my-card/back.png');

  const parallax = classifyImportedCardFiles([
    '20261211_110000/original_raw.jpg',
    '20261211_110000/original_clean.png',
    '20261211_110000/qa/qa_layers_composite.png',
    '20261211_110000/scene_config.json',
    '20261211_110000/layers/L3.png',
    '20261211_110000/layers/L1.png',
    '20261211_110000/layers/L2.png',
  ]);
  assert.equal(parallax.kind, 'parallax-layers');
  assert.equal(parallax.sceneConfig, '20261211_110000/scene_config.json');
  assert.deepEqual(parallax.parallaxLayers, [
    '20261211_110000/layers/L1.png',
    '20261211_110000/layers/L2.png',
    '20261211_110000/layers/L3.png',
  ]);

  const single = classifyImportedCardFiles(['wallpaper.png']);
  assert.equal(single.kind, 'single-background');
  assert.equal(single.background, 'wallpaper.png');
});

test('3D volumetric slab layout, parallax Z planes, and dynamic wall lighting satisfy physical invariants', async () => {
  const {
    DEFAULT_HOLO_CARD_SETTINGS,
    clampHoloThickness,
    computeVolumetricSlabLayout,
    computeParallaxLayerZOffsets,
    computeSlabFaceLighting,
  } = await import('../src/engine/holoCardMath.ts');

  assert.equal(DEFAULT_HOLO_CARD_SETTINGS.displayMode, 'flat');
  assert.equal(DEFAULT_HOLO_CARD_SETTINGS.frameStyle, 'none');
  assert.equal(DEFAULT_HOLO_CARD_SETTINGS.depth, 0);
  assert.equal(DEFAULT_HOLO_CARD_SETTINGS.freezeSubject, true);
  assert.equal(DEFAULT_HOLO_CARD_SETTINGS.thickness, 28);

  assert.equal(clampHoloThickness(-5), 0);
  assert.equal(clampHoloThickness(99), 48);
  assert.equal(clampHoloThickness(Number.NaN), 28);

  // Zero thickness degrades cleanly to flat card
  const flat = computeVolumetricSlabLayout({ thicknessMm: 0, depth: 1.5, cardWidthPx: 340 });
  assert.equal(flat.volumetric, false);
  assert.equal(flat.slabPx, 0);
  assert.equal(flat.extrusionStrength, 0);

  // Volumetric recessed depth places character physically between recessed backdrop and front crystal glass
  const recessed = computeVolumetricSlabLayout({ thicknessMm: 28, depth: -2.0, cardWidthPx: 340 });
  assert.equal(recessed.volumetric, true);
  assert.ok(recessed.slabPx > 25);
  assert.ok(recessed.backPlateZ < recessed.backdropZ);
  assert.ok(recessed.backdropZ < recessed.characterZ);
  assert.ok(recessed.characterZ < recessed.frontGlassZ);
  assert.ok(recessed.extrusionStrength > 0.5);

  // Positive pop-out depth floats character physically in front of the front glass plane, with plaque ahead
  const popOut = computeVolumetricSlabLayout({ thicknessMm: 32, depth: 2.2, cardWidthPx: 340 });
  assert.ok(popOut.characterZ > popOut.frontGlassZ);
  assert.ok(popOut.plaqueZ > popOut.characterZ);

  // Multi-layer banana3-25d-parallax Z slices are strictly ascending inside the shadowbox chamber
  const zs = computeParallaxLayerZOffsets(4, recessed.halfSlabPx);
  assert.equal(zs.length, 4);
  for (let i = 1; i < zs.length; i++) {
    assert.ok(zs[i] > zs[i - 1], 'parallax layers must advance strictly forward along Z');
  }
  assert.ok(zs[0] >= -recessed.halfSlabPx);
  assert.ok(zs[zs.length - 1] < recessed.halfSlabPx);

  // Lighting responds monotonically to card rotation
  const tiltedLeft = computeSlabFaceLighting(-8, -32, 30);
  const tiltedRight = computeSlabFaceLighting(-8, 32, 30);
  assert.ok(tiltedLeft.rightLight > tiltedRight.rightLight);
  assert.ok(tiltedRight.leftLight > tiltedLeft.leftLight);
  assert.ok(tiltedLeft.frontDot > 0);
  assert.ok(computeSlabFaceLighting(0, 180, 30).frontDot < 0);
});

test('computeSubjectAutoFitRect frames any Live2D silhouette isotropically without cropping hands or ears', async () => {
  const { computeSubjectAutoFitRect } = await import('../src/engine/holoCardMath.ts');

  // 1) Knee-up portrait touching bottom of 1440x900 canvas -> grounded near bottom with 6% side/top margin
  const kneeUp = computeSubjectAutoFitRect(
    { minX: 460, minY: 70, maxX: 980, maxY: 899, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.equal(kneeUp.bottomGrounded, true);
  assert.ok(kneeUp.dx >= 59 && kneeUp.dx + kneeUp.dw <= 941);
  assert.ok(kneeUp.dy >= 83 && kneeUp.dy + kneeUp.dh <= 1366);
  // Strict isotropic scaling (no horizontal/vertical distortion)
  assert.ok(Math.abs(kneeUp.dw / kneeUp.sw - kneeUp.dh / kneeUp.sh) < 1e-6);

  // 2) Full-body floating chibi well above bottom edge -> vertically centered inside the card/brick
  const chibi = computeSubjectAutoFitRect(
    { minX: 500, minY: 200, maxX: 900, maxY: 620, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.equal(chibi.bottomGrounded, false);
  assert.ok(Math.abs((chibi.dy + chibi.dh / 2) - 700) < 2);
  assert.ok(Math.abs(chibi.dw / chibi.sw - chibi.dh / chibi.sh) < 1e-6);

  // 3) Wide-winged character -> constrained cleanly by horizontal padding without chopping wings
  const winged = computeSubjectAutoFitRect(
    { minX: 100, minY: 200, maxX: 1300, maxY: 700, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.ok(winged.dx >= 59 && winged.dx + winged.dw <= 941);
  assert.ok(Math.abs(winged.dw / winged.sw - winged.dh / winged.sh) < 1e-6);
});

test('buildStandaloneHoloCardHtml emits a self-contained offline HTML card with escaped metadata and zero external CDN links', async () => {
  const { buildStandaloneHoloCardHtml } = await import('../src/engine/holoCardExport.ts');

  const html = buildStandaloneHoloCardHtml({
    name: 'Test <Card> & "SSR"',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 32,
    contourGlow: 0.6,
    foilPower: 1.1,
    characterDataUrl: 'data:image/png;base64,AAAA',
    backgroundDataUrl: 'data:image/png;base64,BBBB',
    uiDataUrl: 'data:image/png;base64,CCCC',
    backDataUrl: 'data:image/png;base64,DDDD',
  });

  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('Test &lt;Card&gt; &amp; &quot;SSR&quot;'));
  assert.ok(html.includes('data:image/png;base64,AAAA'));
  assert.ok(html.includes('wall-r') && html.includes('--slab:32px'));
  assert.ok(html.includes('2.5D Flat Card') && html.includes('3D Acrylic Brick'));
  assert.ok(html.includes('DeviceOrientationEvent'));
  assert.ok(html.includes('encodeHDR'));
  assert.ok(!/<script[^>]+src=/i.test(html), 'standalone HTML must have zero external script tags');
  assert.ok(!/<link[^>]+href=/i.test(html), 'standalone HTML must have zero external stylesheet links');
});

test('buildStandaloneHoloCardHtml preserves background, frame/UI, and card back in opaque 3D slab mode while keeping crystal-clear slabs transparent', async () => {
  const { buildStandaloneHoloCardHtml } = await import('../src/engine/holoCardExport.ts');

  const extractManifest = (html) => {
    const m = html.match(/const MANIFEST = (\{[\s\S]*?\});/);
    assert.ok(m, 'Expected inline MANIFEST JSON in exported HTML');
    return JSON.parse(m[1]);
  };
  const extractScript = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'Expected inline <script> in exported HTML');
    return m[1];
  };
  const extractStyle = (html) => {
    const m = html.match(/<style>([\s\S]*?)<\/style>/);
    assert.ok(m, 'Expected inline <style> in exported HTML');
    return m[1];
  };

  // 1) Non-transparent 3D slab (Studio opaque background + frame + card back)
  const opaqueHtml = buildStandaloneHoloCardHtml({
    name: 'LangCore SSR',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0.5,
    thickness: 32,
    transparentAcrylic: false,
    contourGlow: 0.6,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backgroundDataUrl: 'data:image/png;base64,BG',
    uiDataUrl: 'data:image/png;base64,UI',
    backDataUrl: 'data:image/png;base64,BACK',
  });

  // Inline script must be syntactically valid JS
  assert.doesNotThrow(() => new Function(extractScript(opaqueHtml)));

  const opaqueManifest = extractManifest(opaqueHtml);
  assert.equal(opaqueManifest.transparentAcrylic, false);
  assert.equal(opaqueManifest.assets.background, 'data:image/png;base64,BG');
  assert.equal(opaqueManifest.assets.ui, 'data:image/png;base64,UI');
  assert.equal(opaqueManifest.assets.back, 'data:image/png;base64,BACK');

  assert.match(opaqueHtml, /<div class="card slab-mode slab-opaque"/);
  assert.doesNotMatch(opaqueHtml, /<div class="card slab-mode slab-clear"/);
  assert.match(opaqueHtml, /<div class="slab-backdrop"[^>]*><img class="slab-backdrop-img"/);
  assert.match(opaqueHtml, /<div class="face front-glass"[^>]*><img class="front-ui"/);
  assert.match(opaqueHtml, /<div class="face back"><img alt="Card back" \/><\/div>/);
  assert.ok(opaqueHtml.includes('chamber-l') && opaqueHtml.includes('chamber-r'));

  const css = extractStyle(opaqueHtml);
  // Regression guard for #274: card back must only be hidden in crystal-clear slab mode, never unconditionally for all slabs
  assert.doesNotMatch(css, /\.slab-mode\s+\.back\s+img\b/);
  assert.match(css, /\.slab-mode\.slab-clear\s+\.back\s+img,\s*\.slab-mode\.slab-clear\s+\.back-fallback\s*\{\s*display:\s*none\s*\}/);
  assert.match(css, /\.slab-mode\.slab-opaque\s+\.slab-interior\s*\{\s*display:\s*block\s*\}/);
  assert.match(css, /\.slab-interior\s*\{[^}]*transform-style:\s*preserve-3d/);
  assert.doesNotMatch(css, /\.slab-interior\s*\{[^}]*(?:overflow:\s*hidden|opacity:|filter:|isolation:)/);
  assert.doesNotMatch(css, /\.slab-mode\s+\.back\s*\{[^}]*visibility:\s*visible/);
  assert.match(css, /\.slab-mode\.slab-clear\s+\.back\s*\{[^}]*visibility:\s*visible!important/);

  const script = extractScript(opaqueHtml);
  assert.ok(script.includes('MANIFEST.transparentAcrylic'), 'exported script must read MANIFEST.transparentAcrylic');
  assert.ok(script.includes('MANIFEST.assets.background'), 'exported script must bind slab backdrop image');
  assert.ok(script.includes('MANIFEST.assets.ui'), 'exported script must bind front glass UI overlay image');
  assert.ok(script.includes('u_clear'), 'exported WebGL shader must receive u_clear for opaque vs clear crystal edges');

  // 2) Crystal-clear 3D slab (transparentAcrylic: true) keeps full see-through glass back & no opaque backdrop
  const clearHtml = buildStandaloneHoloCardHtml({
    name: 'Crystal Cutout',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 28,
    transparentAcrylic: true,
    contourGlow: 0.5,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backgroundDataUrl: null,
    uiDataUrl: 'data:image/png;base64,UI',
    backDataUrl: null,
  });

  assert.doesNotThrow(() => new Function(extractScript(clearHtml)));
  assert.equal(extractManifest(clearHtml).transparentAcrylic, true);
  assert.match(clearHtml, /<div class="card slab-mode slab-clear"/);
  assert.doesNotMatch(clearHtml, /<div class="card slab-mode slab-opaque"/);
  assert.match(clearHtml, /<div class="slab-backdrop"[^>]*><\/div>/);
  assert.match(clearHtml, /<div class="face front-glass"[^>]*><img class="front-ui"/);

  // 3) Omitting transparentAcrylic infers opaque when background or back is supplied, and clear when both are absent in slab mode
  const inferredOpaque = buildStandaloneHoloCardHtml({
    name: 'Inferred Opaque',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 28,
    contourGlow: 0.45,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backgroundDataUrl: 'data:image/png;base64,BG',
  });
  assert.equal(extractManifest(inferredOpaque).transparentAcrylic, false);
  assert.match(inferredOpaque, /<div class="card slab-mode slab-opaque"/);

  const inferredOpaqueFromBack = buildStandaloneHoloCardHtml({
    name: 'Inferred Opaque Back',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 28,
    contourGlow: 0.45,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backDataUrl: 'data:image/png;base64,BACK',
  });
  assert.equal(extractManifest(inferredOpaqueFromBack).transparentAcrylic, false);
  assert.match(inferredOpaqueFromBack, /<div class="card slab-mode slab-opaque"/);

  const inferredClear = buildStandaloneHoloCardHtml({
    name: 'Inferred Clear',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 28,
    contourGlow: 0.45,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
  });
  assert.equal(extractManifest(inferredClear).transparentAcrylic, true);
  assert.match(inferredClear, /<div class="card slab-mode slab-clear"/);

  // 4) Flat export with opaque assets starts flat without slab classes, while keeping slab backdrop/UI ready for mode toggle
  const flatOpaque = buildStandaloneHoloCardHtml({
    name: 'Flat Start',
    aspect: 1.4,
    displayMode: 'flat',
    depth: 0,
    thickness: 0,
    transparentAcrylic: false,
    contourGlow: 0.45,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backgroundDataUrl: 'data:image/png;base64,BG',
    uiDataUrl: 'data:image/png;base64,UI',
    backDataUrl: 'data:image/png;base64,BACK',
  });
  assert.equal(extractManifest(flatOpaque).transparentAcrylic, false);
  assert.match(flatOpaque, /<div class="card"/);
  assert.match(flatOpaque, /<div class="slab-backdrop"[^>]*><img class="slab-backdrop-img"/);
  assert.match(flatOpaque, /<div class="face front-glass"[^>]*><img class="front-ui"/);

  // 5) Execute the exported inline viewer script in a lightweight DOM+WebGL2 sandbox
  //    to verify front/back flip visibility, mode switching, and Z-ordering at runtime.
  const vm = await import('node:vm');
  const runViewerRuntime = async (html, { hasBg, hasUi, hasBack }) => {
    const src = extractScript(html);
    const makeClassList = (init = []) => {
      const set = new Set(init);
      return {
        toggle(cls, force) {
          if (force === undefined) {
            if (set.has(cls)) {
              set.delete(cls);
              return false;
            }
            set.add(cls);
            return true;
          }
          if (force) set.add(cls);
          else set.delete(cls);
          return force;
        },
        contains(cls) {
          return set.has(cls);
        },
        remove(cls) {
          set.delete(cls);
        },
      };
    };
    const makeEl = (initClasses = []) => ({
      classList: makeClassList(initClasses),
      style: {
        _props: {},
        visibility: '',
        transform: '',
        setProperty(k, v) {
          this._props[k] = v;
        },
      },
      attrs: {},
      dataset: {},
      listeners: {},
      children: {},
      textContent: '',
      value: '',
      src: '',
      hidden: false,
      disabled: false,
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      addEventListener(ev, fn) {
        (this.listeners[ev] ||= []).push(fn);
      },
      querySelector(sel) {
        return this.children[sel] ?? null;
      },
    });

    const uniform1fCalls = {};
    const glStub = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      ARRAY_BUFFER: 3,
      STATIC_DRAW: 4,
      FLOAT: 5,
      TEXTURE_2D: 6,
      TEXTURE_MIN_FILTER: 7,
      TEXTURE_MAG_FILTER: 8,
      TEXTURE_WRAP_S: 9,
      TEXTURE_WRAP_T: 10,
      LINEAR: 11,
      CLAMP_TO_EDGE: 12,
      UNPACK_FLIP_Y_WEBGL: 13,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 14,
      RGBA: 15,
      UNSIGNED_BYTE: 16,
      FRAMEBUFFER: 17,
      COLOR_ATTACHMENT0: 18,
      TEXTURE0: 100,
      TRIANGLES: 19,
      createShader: () => ({}),
      shaderSource() {},
      compileShader() {},
      createProgram: () => ({}),
      attachShader() {},
      linkProgram() {},
      createVertexArray: () => ({}),
      createBuffer: () => ({}),
      bindVertexArray() {},
      bindBuffer() {},
      bufferData() {},
      enableVertexAttribArray() {},
      vertexAttribPointer() {},
      createTexture: () => ({}),
      bindTexture() {},
      texParameteri() {},
      pixelStorei() {},
      texImage2D() {},
      createFramebuffer: () => ({}),
      bindFramebuffer() {},
      framebufferTexture2D() {},
      useProgram() {},
      getUniformLocation: (_p, name) => name,
      uniform1i() {},
      uniform1f(loc, val) {
        uniform1fCalls[loc] = val;
      },
      uniform2f() {},
      activeTexture() {},
      viewport() {},
      drawArrays() {},
    };

    const backImg = hasBack ? makeEl() : null;
    const bgImg = hasBg ? makeEl() : null;
    const uiImg = hasUi ? makeEl() : null;
    const back = makeEl();
    back.children = { img: backImg };
    const slabInterior = makeEl();
    slabInterior.children = { '.slab-backdrop img': bgImg };
    const frontGlass = makeEl();
    frontGlass.children = { img: uiImg };
    const charPlane = makeEl();
    const card = makeEl(['card']);
    const canvas = makeEl();
    canvas.getContext = () => glStub;
    const btnFlat = makeEl();
    btnFlat.dataset.mode = 'flat';
    const btnSlab = makeEl();
    btnSlab.dataset.mode = 'slab';
    const flipBtn = makeEl();
    const els = {
      canvas,
      '.card': card,
      '.char-plane': charPlane,
      '.front-glass': frontGlass,
      '.slab-interior': slabInterior,
      '.back': back,
      '#hint': makeEl(),
      '#depth': makeEl(),
      '#thickness': makeEl(),
      '#glow': makeEl(),
      '#wallLabelR': makeEl(),
      '#motion': makeEl(),
      '#immersive': makeEl(),
      '#flip': flipBtn,
      '#reset': makeEl(),
      'output[for="depth"]': makeEl(),
      'output[for="thickness"]': makeEl(),
      'output[for="glow"]': makeEl(),
    };

    let rafCb = null;
    const sandbox = {
      document: {
        body: makeEl(),
        querySelector: (sel) => els[sel] ?? null,
        querySelectorAll: (sel) => (sel === '.mode-tabs button' ? [btnFlat, btnSlab] : []),
        addEventListener() {},
      },
      window: {},
      innerWidth: 1280,
      matchMedia: () => ({ matches: true }), // easing = 1 so flip settles in 1 frame
      requestAnimationFrame(cb) {
        rafCb = cb;
      },
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      Image: class {
        naturalWidth = 100;
        naturalHeight = 140;
        set src(v) {
          this._src = v;
          queueMicrotask(() => this.onload?.());
        }
      },
      Promise,
      Error,
      Math,
      Number,
      Boolean,
      Array,
      Float32Array,
      Uint8Array,
      String,
    };

    vm.runInNewContext(src, sandbox);
    // Let async boot() resolve its loadImg() microtasks and register loop
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(rafCb, 'Expected viewer animation loop to start');

    const stepFrame = () => {
      const cb = rafCb;
      rafCb = null;
      cb();
    };
    return {
      card,
      charPlane,
      frontGlass,
      slabInterior,
      back,
      bgImg,
      uiImg,
      backImg,
      btnFlat,
      btnSlab,
      flipBtn,
      uniform1fCalls,
      stepFrame,
    };
  };

  // Opaque slab runtime check (also verifies minimum thickness 8mm & depth -3 keeps backdropZ < charZ)
  const minOpaqueHtml = buildStandaloneHoloCardHtml({
    name: 'Opaque Runtime',
    aspect: 1.4,
    displayMode: 'slab',
    depth: -3,
    thickness: 8,
    transparentAcrylic: false,
    contourGlow: 0.6,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,CHAR',
    backgroundDataUrl: 'data:image/png;base64,BG',
    uiDataUrl: 'data:image/png;base64,UI',
    backDataUrl: 'data:image/png;base64,BACK',
  });
  const op = await runViewerRuntime(minOpaqueHtml, { hasBg: true, hasUi: true, hasBack: true });
  op.stepFrame();
  assert.equal(op.card.classList.contains('slab-opaque'), true);
  assert.equal(op.card.classList.contains('slab-clear'), false);
  assert.equal(op.bgImg.src, 'data:image/png;base64,BG');
  assert.equal(op.uiImg.src, 'data:image/png;base64,UI');
  assert.equal(op.backImg.src, 'data:image/png;base64,BACK');
  assert.equal(op.uniform1fCalls.u_clear, 0);
  assert.ok(
    parseFloat(op.card.style._props['--backdrop-z']) < parseFloat(op.card.style._props['--char-z']),
    'recessed backdrop must stay strictly behind character plane even at minimum thickness'
  );
  // Front-facing frame: interior (chamber + backdrop), character, front glass visible; card back hidden
  assert.equal(op.slabInterior.style.visibility, 'visible');
  assert.equal(op.charPlane.style.visibility, 'visible');
  assert.equal(op.frontGlass.style.visibility, 'visible');
  assert.equal(op.back.style.visibility, 'hidden');
  // Flip to back: card back visible; entire front interior (chamber + backdrop), character, and front glass hidden
  op.flipBtn.listeners.click[0]();
  op.stepFrame();
  assert.equal(op.back.style.visibility, 'visible');
  assert.equal(op.slabInterior.style.visibility, 'hidden');
  assert.equal(op.charPlane.style.visibility, 'hidden');
  assert.equal(op.frontGlass.style.visibility, 'hidden');
  // Toggle flat -> slab preserves slab-opaque (never degrades to slab-clear)
  op.btnFlat.listeners.click[0]();
  assert.equal(op.card.classList.contains('slab-mode'), false);
  assert.equal(op.card.classList.contains('slab-opaque'), false);
  op.btnSlab.listeners.click[0]();
  assert.equal(op.card.classList.contains('slab-mode'), true);
  assert.equal(op.card.classList.contains('slab-opaque'), true);
  assert.equal(op.card.classList.contains('slab-clear'), false);

  // Crystal-clear slab runtime check: stays 360-degree see-through on both front and back
  const cl = await runViewerRuntime(clearHtml, { hasBg: false, hasUi: true, hasBack: false });
  cl.stepFrame();
  assert.equal(cl.card.classList.contains('slab-clear'), true);
  assert.equal(cl.card.classList.contains('slab-opaque'), false);
  assert.equal(cl.uniform1fCalls.u_clear, 1);
  assert.equal(cl.slabInterior.style.visibility, 'hidden');
  assert.equal(cl.charPlane.style.visibility, 'visible');
  assert.equal(cl.frontGlass.style.visibility, 'visible');
  assert.equal(cl.back.style.visibility, 'visible');
  cl.flipBtn.listeners.click[0]();
  cl.stepFrame();
  assert.equal(cl.charPlane.style.visibility, 'visible');
  assert.equal(cl.frontGlass.style.visibility, 'visible');
  assert.equal(cl.back.style.visibility, 'visible');
  assert.equal(cl.slabInterior.style.visibility, 'hidden');
});

test('reusable CLI pipeline builds a standalone offline 2.5D/3D collectible from any transparent character PNG', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { PNG } = await import('pngjs');
  const { runBuildHoloCardCli } = await import('../scripts/build-holo-card.mjs');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'holo-cli-test-'));
  try {
    // Synthesize a 120x120 transparent PNG containing an off-center opaque character silhouette
    const png = new PNG({ width: 120, height: 120 });
    for (let y = 20; y < 100; y++) {
      for (let x = 40; x < 90; x++) {
        const i = (y * 120 + x) * 4;
        png.data[i] = 95;
        png.data[i + 1] = 211;
        png.data[i + 2] = 243;
        png.data[i + 3] = 255;
      }
    }
    const charPath = path.join(tmpDir, 'custom_oc.png');
    const outPath = path.join(tmpDir, 'custom_oc_brick.html');
    await fs.writeFile(charPath, PNG.sync.write(png));

    const res = await runBuildHoloCardCli([
      '--character',
      charPath,
      '--name',
      'Custom OC',
      '--mode',
      'slab',
      '--thickness',
      '34',
      '--out',
      outPath,
    ]);
    assert.equal(res.outPath, outPath);
    assert.equal(res.mode, 'slab');

    const html = await fs.readFile(outPath, 'utf8');
    assert.ok(html.includes('Custom OC'));
    assert.ok(html.includes('--slab:34px'));
    assert.ok(html.includes('data:image/png;base64,'));
    assert.match(html, /<div class="card slab-mode slab-clear"/);
    assert.ok(!/<script[^>]+src=/i.test(html));

    // Opaque 3D slab via CLI (--background + --ui + --back) preserves all layers
    const solidPng = new PNG({ width: 32, height: 44 });
    solidPng.data.fill(200);
    const bgPath = path.join(tmpDir, 'bg.png');
    const uiPath = path.join(tmpDir, 'ui.png');
    const backPath = path.join(tmpDir, 'back.png');
    await Promise.all([
      fs.writeFile(bgPath, PNG.sync.write(solidPng)),
      fs.writeFile(uiPath, PNG.sync.write(solidPng)),
      fs.writeFile(backPath, PNG.sync.write(solidPng)),
    ]);

    const opaqueOutPath = path.join(tmpDir, 'custom_oc_opaque.html');
    await runBuildHoloCardCli([
      '--character', charPath,
      '--background', bgPath,
      '--ui', uiPath,
      '--back', backPath,
      '--name', 'Opaque OC',
      '--mode', 'slab',
      '--out', opaqueOutPath,
    ]);
    const opaqueHtml = await fs.readFile(opaqueOutPath, 'utf8');
    assert.match(opaqueHtml, /<div class="card slab-mode slab-opaque"/);
    assert.match(opaqueHtml, /"transparentAcrylic":false/);
    assert.match(opaqueHtml, /<img class="slab-backdrop-img"/);
    assert.match(opaqueHtml, /<img class="front-ui"/);
    assert.match(opaqueHtml, /<div class="face back"><img alt="Card back" \/><\/div>/);

    // Explicit --back without --background in slab mode also keeps opaque slab so back art is not hidden
    const backOnlyOutPath = path.join(tmpDir, 'custom_oc_back_only.html');
    await runBuildHoloCardCli([
      '--character', charPath,
      '--back', backPath,
      '--name', 'Back Only OC',
      '--mode', 'slab',
      '--out', backOnlyOutPath,
    ]);
    const backOnlyHtml = await fs.readFile(backOnlyOutPath, 'utf8');
    assert.match(backOnlyHtml, /<div class="card slab-mode slab-opaque"/);
    assert.match(backOnlyHtml, /"transparentAcrylic":false/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('offline cards inherit the UI language and escape HTML and inline script content', async () => {
  const { buildStandaloneHoloCardHtml } = await import('../src/engine/holoCardExport.ts');
  const payload = {
    locale: 'zh-TW', name: '角色</script><b>標題</b>', aspect: 1.4, depth: 0,
    contourGlow: 0.4, foilPower: 1, characterDataUrl: 'data:image/png;base64,AAAA',
  };
  const html = buildStandaloneHoloCardHtml(payload);
  assert.match(html, /<html lang="zh-TW">/);
  assert.match(html, /角色&lt;\/script&gt;/);
  assert.doesNotMatch(html, /角色<\/script>/);
  const escaped = buildStandaloneHoloCardHtml({ ...payload, locale: 'ja" data-extra="value' });
  assert.doesNotMatch(escaped, /lang="ja" data-extra/);
});

test('mobile Holo Card immersive exit button is never stretched by the return-button left rule', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cardCss = fs
    .readFileSync(path.join(root, 'src/components/cardStudio.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const holoTsx = fs.readFileSync(path.join(root, 'src/components/HoloCardStage.tsx'), 'utf8');

  const findJsxButtonTag = (source, pattern) => {
    const match = typeof pattern === 'string' ? { index: source.indexOf(pattern) } : pattern.exec(source);
    assert.ok(match && match.index >= 0, `Expected ${String(pattern)} in HoloCardStage.tsx`);
    const start = source.lastIndexOf('<button', match.index);
    assert.ok(start >= 0, `Expected <button> tag before ${String(pattern)}`);
    let braceDepth = 0;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === '>' && braceDepth === 0) return source.slice(start, i + 1);
    }
    assert.fail(`Unterminated <button> opening tag for ${String(pattern)}`);
  };

  const extractMediaBlocks = (css, queryPattern) => {
    const blocks = [];
    for (const match of css.matchAll(queryPattern)) {
      const openBrace = css.indexOf('{', match.index);
      if (openBrace < 0) continue;
      let depth = 0;
      for (let i = openBrace; i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') {
          depth--;
          if (depth === 0) {
            blocks.push(css.slice(openBrace + 1, i));
            break;
          }
        }
      }
    }
    return blocks;
  };

  // Regression guard for #241: no `.holo-nav` or `:first-of-type`/`:first-child` button rule
  // (without `.holo-return`) may set `left` / `inset`, because when `.holo-return` unmounts in
  // immersive mode the right-anchored immersive button becomes the first `.holo-nav` inside `.holo-studio`.
  const leftOffsetProp = /(?:^|[;{\s])(?:left|inset|inset-inline|inset-inline-start)\s*:/;
  for (const [, selector, body] of cardCss.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (!leftOffsetProp.test(body)) continue;
    for (const part of selector.split(',')) {
      const canHitImmersiveBtn =
        /(?:\.holo-nav\b|\bbutton:first-(?:of-type|child)\b)/.test(part) &&
        !/\.holo-return\b/.test(part);
      assert.equal(
        canHitImmersiveBtn,
        false,
        `cardStudio.css selector "${part.trim()}" must not set a left offset on .holo-nav without .holo-return`
      );
    }
  }

  // Confirm the mobile safe-area left offset is scoped to `.holo-studio .holo-return` inside @media (max-width: 1023px).
  const mobileBlocks = extractMediaBlocks(cardCss, /@media\s*\(\s*max-width:\s*1023px\s*\)\s*\{/g);
  assert.ok(mobileBlocks.length > 0, 'Expected @media (max-width: 1023px) block in cardStudio.css');
  assert.ok(
    mobileBlocks.some((block) =>
      /\.holo-studio\s+\.holo-return\s*\{[^}]*(?:^|[;{\s])left:\s*max\(12px,\s*env\(safe-area-inset-left\)\)\s*!important\s*;/.test(
        block
      )
    ),
    'Expected `.holo-studio .holo-return { left: max(12px, env(safe-area-inset-left)) !important; }` inside @media (max-width: 1023px)'
  );

  // Confirm HoloCardStage keeps `.holo-return` exclusively on the top-left return pill,
  // while the top-right immersive toggle stays right-anchored without `.holo-return` or inline `left:`.
  const returnBtn = findJsxButtonTag(holoTsx, /className="[^"]*\bholo-return\b/);
  assert.match(returnBtn, /className="[^"]*\bholo-nav\b/);
  assert.match(returnBtn, /className="[^"]*\bholo-return\b/);

  const immersiveBtn = findJsxButtonTag(holoTsx, 'aria-pressed={settings.immersive}');
  assert.match(immersiveBtn, /className="[^"]*\bholo-nav\b/);
  assert.doesNotMatch(immersiveBtn, /\bholo-return\b/);
  assert.match(immersiveBtn, /(?:^|[{,\s])right\s*:/);
  assert.doesNotMatch(immersiveBtn, /(?:^|[{,\s])left\s*:/);
});

test('Holo Card GLSL ES 3.00 shaders never call pow() with negative bases or quadratic exponents', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { buildStandaloneHoloCardHtml } = await import('../src/engine/holoCardExport.ts');

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rendererTs = fs.readFileSync(path.join(root, 'src/engine/holoCardRenderer.ts'), 'utf8');

  const stripGlslComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith('/*') ? m.replace(/[^\n]/g, ' ') : ''));

  const splitTopLevelArgs = (argList) => {
    const args = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < argList.length; i++) {
      const ch = argList[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth < 0) return null;
      } else if (ch === ',' && depth === 0) {
        args.push(argList.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (depth !== 0) return null;
    const tail = argList.slice(start).trim();
    if (tail.length > 0 || args.length > 0) args.push(tail);
    return args;
  };

  const parseSingleCall = (expr) => {
    const trimmed = expr.trim();
    const header = /^([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (!header) return null;
    const openIdx = header[0].length - 1;
    let depth = 0;
    for (let i = openIdx; i < trimmed.length; i++) {
      if (trimmed[i] === '(') depth++;
      else if (trimmed[i] === ')') {
        depth--;
        if (depth === 0) {
          if (i !== trimmed.length - 1) return null;
          const args = splitTopLevelArgs(trimmed.slice(openIdx + 1, i));
          return args ? { name: header[1], args } : null;
        }
      }
    }
    return null;
  };

  const parsePositiveScalar = (expr) => {
    const trimmed = expr.trim();
    const ratio = /^(\d+(?:\.\d*)?|\.\d+)\s*\/\s*(\d+(?:\.\d*)?|\.\d+)$/.exec(trimmed);
    if (ratio) {
      const n = Number(ratio[1]) / Number(ratio[2]);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const isNonNegativeLiteral = (expr) => {
    const trimmed = expr.trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0;
  };

  const isPositiveExponent = (expr) => {
    if (parsePositiveScalar(expr) !== null) return true;
    const call = parseSingleCall(expr);
    if (!call || !/^vec[234]$/.test(call.name)) return false;
    return call.args.length >= 1 && call.args.every((arg) => parsePositiveScalar(arg) !== null);
  };

  const isQuadraticExponent = (expr) => {
    if (parsePositiveScalar(expr) === 2) return true;
    const call = parseSingleCall(expr);
    if (!call || !/^vec[234]$/.test(call.name)) return false;
    return call.args.some((arg) => parsePositiveScalar(arg) === 2);
  };

  const collectFractReturningFns = (cleanGlsl) => {
    const fns = new Set();
    for (const m of cleanGlsl.matchAll(/\bfloat\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{([^{}]*)\}/g)) {
      const body = m[2].trim();
      const ret = /^return\s+([^;]+);$/.exec(body);
      if (!ret) continue;
      const call = parseSingleCall(ret[1]);
      if (call && call.name === 'fract' && call.args.length === 1) {
        fns.add(m[1]);
      }
    }
    return fns;
  };

  const isProvablyNonNegativeBase = (base, fractReturningFns) => {
    const call = parseSingleCall(base);
    if (!call) return false;
    if (fractReturningFns.has(call.name)) return true;
    if (call.name === 'fract' || call.name === 'length' || call.name === 'abs') {
      return call.args.length === 1;
    }
    if (call.name === 'max' && call.args.length === 2) {
      return isNonNegativeLiteral(call.args[0]) || isNonNegativeLiteral(call.args[1]);
    }
    if (call.name === 'clamp' && call.args.length === 3) {
      return (
        isNonNegativeLiteral(call.args[1]) &&
        isNonNegativeLiteral(call.args[2]) &&
        Number(call.args[1]) <= Number(call.args[2])
      );
    }
    return false;
  };

  const extractPowCalls = (glsl) => {
    const clean = stripGlslComments(glsl);
    const calls = [];
    const re = /\bpow\s*\(/g;
    let match;
    while ((match = re.exec(clean)) !== null) {
      const start = match.index + match[0].length;
      let depth = 1;
      let i = start;
      for (; i < clean.length && depth > 0; i++) {
        if (clean[i] === '(') depth++;
        else if (clean[i] === ')') depth--;
      }
      assert.equal(depth, 0, `Unbalanced pow() near offset ${match.index}`);
      const args = splitTopLevelArgs(clean.slice(start, i - 1));
      assert.ok(args && args.length === 2, `Expected 2 args in pow() near offset ${match.index}`);
      const line = clean.slice(0, match.index).split('\n').length;
      calls.push({ line, base: args[0], exponent: args[1], raw: clean.slice(match.index, i) });
    }
    return calls;
  };

  const extractShaderTemplate = (source, constName) => {
    const match = new RegExp(`const\\s+${constName}\\s*=\\s*\`([\\s\\S]*?)\`;`).exec(source);
    assert.ok(match, `Expected GLSL template literal const ${constName}`);
    assert.ok(match[1].trimStart().startsWith('#version 300 es'), `${constName} must be GLSL ES 3.00`);
    return match[1];
  };

  // Sanity-check that the analyzer rejects the exact pre-fix negative-base expressions,
  // quadratic scalar/vector exponents, and signed fract()-based helper functions.
  assert.equal(isProvablyNonNegativeBase('frac - 0.32', new Set(['hash'])), false);
  assert.equal(isProvablyNonNegativeBase('f-.32', new Set(['hash'])), false);
  assert.equal(isProvablyNonNegativeBase('max(0.0, x) - 1.0', new Set(['hash'])), false);
  assert.equal(isQuadraticExponent('2.0'), true);
  assert.equal(isQuadraticExponent('2.'), true);
  assert.equal(isQuadraticExponent('2.0e0'), true);
  assert.equal(isQuadraticExponent('vec3(2.0)'), true);
  assert.equal(isQuadraticExponent('vec3(2.2)'), false);
  assert.deepEqual(
    [...collectFractReturningFns('float ok(vec2 p){return fract(sin(p.x));} float bad(vec2 p){return fract(p.x) - 0.5;}')],
    ['ok']
  );

  const exportedHtml = buildStandaloneHoloCardHtml({
    name: 'Shader Check',
    aspect: 1.4,
    displayMode: 'slab',
    depth: 0,
    thickness: 28,
    contourGlow: 0.6,
    foilPower: 1.0,
    characterDataUrl: 'data:image/png;base64,AAAA',
  });

  // Ensure no newly added GLSL ES 3.00 shader escapes static scanning.
  assert.equal((rendererTs.match(/#version 300 es/g) ?? []).length, 3);
  assert.equal((exportedHtml.match(/#version 300 es/g) ?? []).length, 3);

  const shaders = [
    { label: 'holoCardRenderer.ts VERT_SRC', glsl: extractShaderTemplate(rendererTs, 'VERT_SRC'), expectPow: false },
    { label: 'holoCardRenderer.ts CARD_FRAG_SRC', glsl: extractShaderTemplate(rendererTs, 'CARD_FRAG_SRC'), expectPow: true },
    { label: 'holoCardRenderer.ts BLUR_FRAG_SRC', glsl: extractShaderTemplate(rendererTs, 'BLUR_FRAG_SRC'), expectPow: false },
    { label: 'holoCardExport.ts VERT', glsl: extractShaderTemplate(exportedHtml, 'VERT'), expectPow: false },
    { label: 'holoCardExport.ts FRAG', glsl: extractShaderTemplate(exportedHtml, 'FRAG'), expectPow: true },
    { label: 'holoCardExport.ts BLUR', glsl: extractShaderTemplate(exportedHtml, 'BLUR'), expectPow: false },
  ];

  for (const { label, glsl, expectPow } of shaders) {
    const clean = stripGlslComments(glsl);
    const fractFns = collectFractReturningFns(clean);
    const calls = extractPowCalls(clean);
    if (expectPow) {
      assert.ok(calls.length > 0, `Expected pow() calls in ${label}`);
    }
    for (const call of calls) {
      assert.equal(
        isQuadraticExponent(call.exponent),
        false,
        `${label}:${call.line}: avoid pow(..., 2.0) — square explicitly instead (${call.raw})`
      );
      assert.ok(
        isPositiveExponent(call.exponent),
        `${label}:${call.line}: pow() exponent must be positive (${call.raw})`
      );
      assert.ok(
        isProvablyNonNegativeBase(call.base, fractFns),
        `${label}:${call.line}: pow() base is not provably non-negative (${call.raw})`
      );
    }
  }

  // Confirm both 3D slab bevel sites square their offset explicitly rather than calling pow().
  assert.match(
    shaders[1].glsl,
    /float\s+bevelDist\s*=\s*frac\s*-\s*0?\.32\s*;\s*float\s+bevel\s*=\s*exp\(-\(?bevelDist\s*\*\s*bevelDist\)?\s*\*\s*18\.0?\)\s*;/
  );
  assert.match(
    shaders[4].glsl,
    /float\s+bd\s*=\s*f\s*-\s*0?\.32\s*;\s*float\s+bv\s*=\s*exp\(-\(?bd\s*\*\s*bd\)?\s*\*\s*18\.0?\)\s*;/
  );
});
