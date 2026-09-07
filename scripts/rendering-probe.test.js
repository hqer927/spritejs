const assert = require('assert').strict;
const Layer = require('../src/node/layer').default;
const Path = require('../src/node/path').default;
const {probeLayerRendering} = require('../src/rendering-probe');

const ProbeSize = 8;
const GlError = 0x0502;

function setExpectedPixels(pixels, bottomUp) {
  [[3, 3], [4, 4]].forEach(([x, y]) => {
    const row = bottomUp ? ProbeSize - 1 - y : y;
    pixels.set([255, 0, 0, 255], (row * ProbeSize + x) * 4);
  });
  return pixels;
}

function createCanvas2D({available = true, expectedPixels = true} = {}) {
  const pixels = new Uint8ClampedArray(ProbeSize * ProbeSize * 4);
  if(expectedPixels) setExpectedPixels(pixels, false);
  const context = {
    getImageData: () => ({data: pixels}),
  };
  return {
    width: ProbeSize,
    height: ProbeSize,
    getContext: contextType => (contextType === '2d' && available ? context : null),
  };
}

function createRendererHarness({
  actualContextType = 'webgl2',
  contextLost = false,
  currentProgram = true,
  deleteProgramError,
  drawError,
  expectedPixels = true,
  glErrors = [],
  linked = true,
  programInfoLog,
  programMetadata = true,
} = {}) {
  const calls = [];
  const program = programMetadata ? {uniforms: {}} : {};
  let glErrorIndex = 0;
  const gl = {
    CURRENT_PROGRAM: 0x8b8d,
    LINK_STATUS: 0x8b82,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    NO_ERROR: 0,
    getParameter: key => (key === 0x8b8d && currentProgram ? program : null),
    getProgramParameter: (_program, key) => key === 0x8b82 && linked,
    getProgramInfoLog: () => programInfoLog,
    getError: () => glErrors[glErrorIndex++] || 0,
    isContextLost: () => contextLost,
    readPixels: (_x, _y, _width, _height, _format, _type, pixels) => {
      pixels.fill(0);
      if(expectedPixels) setExpectedPixels(pixels, true);
    },
    getExtension: name => (name === 'WEBGL_lose_context'
      ? {loseContext: () => calls.push('loseContext')}
      : null),
  };

  class ProbeRenderer {
    constructor(canvas, options) {
      this.canvas = canvas;
      this.options = {...options, contextType: actualContextType};
      this.globalTransformMatrix = [1, 0, 0, 1, 0, 0];
      if(actualContextType !== '2d') {
        this.glRenderer = {
          gl,
          programs: [program],
          deleteProgram: (value) => {
            calls.push('deleteProgram');
            if(deleteProgramError) throw deleteProgramError;
            const index = this.glRenderer.programs.indexOf(value);
            if(index >= 0) this.glRenderer.programs.splice(index, 1);
          },
        };
      }
    }

    get isWebGL2() {
      return actualContextType === 'webgl2';
    }

    setGlobalTransform() {}

    updateResolution() {}

    clear() {
      calls.push('clear');
    }

    drawMeshes(meshes) {
      calls.push(`drawMeshes:${meshes.length}`);
      if(drawError) throw drawError;
    }
  }

  return {calls, ProbeRenderer};
}

function runWebGLProbe(rendererOptions = {}, probeOptions = {}) {
  const harness = createRendererHarness(rendererOptions);
  const result = probeLayerRendering(
    {width: ProbeSize, height: ProbeSize, ...probeOptions.canvas},
    {
      contextType: 'webgl2',
      Renderer: harness.ProbeRenderer,
      captureImageBitmap: probeOptions.captureImageBitmap,
    },
  );
  return {...harness, result};
}

function assertFailure(rendererOptions, stage, error, details = {}) {
  const {calls, result} = runWebGLProbe(rendererOptions);
  assert.equal(result.passed, false);
  assert.equal(result.stage, stage);
  assert.equal(result.error, error);
  assert.equal(result.destroyed, details.destroyed !== false);
  assert.equal(calls.includes('loseContext'), true);
  return result;
}

function testWebGLSuccessAndImageBitmap() {
  let bitmapClosed = false;
  let transferCount = 0;
  const bitmap = {
    close: () => {
      bitmapClosed = true;
    },
  };
  const {calls, result} = runWebGLProbe({}, {
    captureImageBitmap: true,
    canvas: {
      transferToImageBitmap: () => {
        transferCount += 1;
        return bitmap;
      },
    },
  });

  assert.equal(result.contextType, 'webgl2');
  assert.equal(result.actualContextType, 'webgl2');
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.destroyed, true);
  assert.equal(result.imageBitmap, bitmap);
  assert.equal(result.pixelChecks.length, 4);
  assert.equal(transferCount, 1);
  assert.equal(bitmapClosed, false);
  assert.equal(calls.includes('drawMeshes:2'), true, JSON.stringify(calls));
  assert.equal(calls.includes('deleteProgram'), true);
  assert.equal(calls.includes('loseContext'), true);
  result.imageBitmap.close();
  assert.equal(bitmapClosed, true);
}

function testCanvas2D() {
  const successHarness = createRendererHarness({actualContextType: '2d'});
  const success = probeLayerRendering(createCanvas2D(), {
    contextType: '2d',
    Renderer: successHarness.ProbeRenderer,
  });
  assert.equal(success.passed, true, JSON.stringify(success));
  assert.equal(success.destroyed, true);
  assert.equal(success.pixelChecks.length, 4);

  const unavailableHarness = createRendererHarness({actualContextType: '2d'});
  const unavailable = probeLayerRendering(createCanvas2D({available: false}), {
    contextType: '2d',
    Renderer: unavailableHarness.ProbeRenderer,
  });
  assert.equal(unavailable.passed, false);
  assert.equal(unavailable.stage, 'read-pixels');
  assert.equal(unavailable.error, '2d-context-unavailable');
  assert.equal(unavailable.destroyed, true);

  const mismatchHarness = createRendererHarness({actualContextType: '2d'});
  const mismatch = probeLayerRendering(createCanvas2D(), {
    contextType: 'webgl2',
    Renderer: mismatchHarness.ProbeRenderer,
  });
  assert.equal(mismatch.passed, false);
  assert.equal(mismatch.stage, 'layer-init');
  assert.equal(mismatch.error, 'context-type-mismatch');
  assert.equal(mismatch.actualContextType, '2d');
}

function testWebGLFailures() {
  assertFailure({drawError: new Error('No available program.')}, 'render', 'No available program.');
  assertFailure({contextLost: true}, 'context', 'context-lost');
  assertFailure({currentProgram: false}, 'current-program', 'current-program-missing');
  const link = assertFailure({
    linked: false,
    programInfoLog: 'x'.repeat(600),
  }, 'link', 'program-link-failed');
  assert.equal(link.programInfoLog.length, 512);
  assertFailure({programMetadata: false}, 'program-metadata', 'current-program-metadata-missing');
  const draw = assertFailure({glErrors: [GlError]}, 'draw', 'webgl-error');
  assert.equal(draw.glError, GlError);
  const read = assertFailure({glErrors: [0, GlError]}, 'read-pixels', 'webgl-read-pixels-error');
  assert.equal(read.glError, GlError);
  const pixels = assertFailure({expectedPixels: false}, 'read-pixels', 'pixel-check-failed');
  assert.equal(pixels.pixelChecks.every(({ok}) => ok), false);
}

function testImageBitmapFailures() {
  const unavailable = runWebGLProbe({}, {captureImageBitmap: true}).result;
  assert.equal(unavailable.passed, false);
  assert.equal(unavailable.stage, 'capture-image-bitmap');
  assert.equal(unavailable.error, 'transfer-to-image-bitmap-unavailable');
  assert.equal(unavailable.destroyed, true);

  const empty = runWebGLProbe({}, {
    captureImageBitmap: true,
    canvas: {transferToImageBitmap: () => undefined},
  }).result;
  assert.equal(empty.passed, false);
  assert.equal(empty.stage, 'capture-image-bitmap');
  assert.equal(empty.error, 'transfer-to-image-bitmap-empty');
  assert.equal(empty.destroyed, true);
}

function testCleanupFailures() {
  const failedCleanup = runWebGLProbe({
    deleteProgramError: new Error('delete program failed'),
  });
  assert.equal(failedCleanup.result.passed, false);
  assert.equal(failedCleanup.result.stage, 'destroy');
  assert.equal(failedCleanup.result.error, 'delete program failed');
  assert.equal(failedCleanup.result.destroyed, false);
  assert.equal(failedCleanup.calls.includes('loseContext'), true);

  const originalFailure = runWebGLProbe({
    deleteProgramError: new Error('delete program failed'),
    drawError: new Error('render failed'),
  }).result;
  assert.equal(originalFailure.passed, false);
  assert.equal(originalFailure.stage, 'render');
  assert.equal(originalFailure.error, 'render failed');
  assert.equal(originalFailure.destroyed, false);
}

function testConstructorFailureCleanup() {
  const calls = [];
  class ThrowingRenderer {
    constructor() {
      throw new Error('renderer init failed');
    }
  }
  const canvas = {
    width: ProbeSize,
    height: ProbeSize,
    getContext: () => ({
      getExtension: () => ({loseContext: () => calls.push('loseContext')}),
    }),
  };
  const result = probeLayerRendering(canvas, {
    contextType: 'webgl2',
    Renderer: ThrowingRenderer,
  });
  assert.equal(result.passed, false);
  assert.equal(result.stage, 'layer-init');
  assert.equal(result.error, 'renderer init failed');
  assert.equal(result.destroyed, true);
  assert.deepEqual(calls, ['loseContext']);
}

function createLayer(options = {}) {
  const harness = createRendererHarness();
  const layer = new Layer({
    canvas: {width: ProbeSize, height: ProbeSize},
    contextType: 'webgl2',
    Renderer: harness.ProbeRenderer,
    ...options,
  });
  return {...harness, layer};
}

function createPath() {
  return new Path({
    d: 'M3 3L5 3L5 5L3 5Z',
    fillColor: 'rgba(255, 0, 0, 1)',
  });
}

function wait(duration) {
  return new Promise(resolve => setTimeout(resolve, duration));
}

async function testLayerDestroyLifecycle() {
  const manual = createLayer({autoRender: false});
  const child = createPath();
  let layerAnimationCancelCount = 0;
  let childAnimationCancelCount = 0;
  manual.layer.append(child);
  manual.layer.animations.add({
    cancel: () => {
      layerAnimationCancelCount += 1;
    },
  });
  child.animations.add({
    cancel: () => {
      childAnimationCancelCount += 1;
    },
  });
  const pendingRender = manual.layer.prepareRender;
  assert.equal(manual.layer.destroy(), true);
  assert.equal(manual.layer.destroy(), false);
  await pendingRender;
  await manual.layer.prepareRender;
  assert.equal(manual.calls.filter(call => call === 'deleteProgram').length, 1);
  assert.equal(manual.calls.filter(call => call === 'loseContext').length, 1);
  assert.equal(layerAnimationCancelCount, 1);
  assert.equal(childAnimationCancelCount, 1);

  const automatic = createLayer({autoRender: true});
  automatic.layer.append(createPath());
  automatic.layer.destroy();
  automatic.layer.forceUpdate();
  automatic.layer.render();
  automatic.layer.tick(() => false);
  await wait(30);
  assert.equal(automatic.calls.includes('clear'), false);

  const ticker = createLayer({autoRender: true});
  ticker.layer.tick(() => {
    ticker.layer.destroy();
    return false;
  }, {duration: 0});
  await wait(30);
  assert.equal(ticker.calls.includes('clear'), false);
  assert.equal(ticker.calls.includes('loseContext'), true);
}

async function main() {
  testWebGLSuccessAndImageBitmap();
  testCanvas2D();
  testWebGLFailures();
  testImageBitmapFailures();
  testCleanupFailures();
  testConstructorFailureCleanup();
  await testLayerDestroyLifecycle();
}

main().catch((error) => {
  process.nextTick(() => {
    throw error;
  });
});
