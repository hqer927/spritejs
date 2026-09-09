const assert = require('assert').strict;
const {spawnSync} = require('child_process');
const path = require('path');
const Layer = require('../src/node/layer').default;
const Path = require('../src/node/path').default;
const WorkerScene = require('../src/node/scene-worker').default;
const {
  probeLayerRendering,
  probeLayerRenderingWithImageBitmap,
  releaseLayerRenderingProbe,
  RENDER_TEST_CANVAS_SIZE,
  RENDER_TEST_RECT,
} = require('../src/rendering-probe');

const ProbeSize = RENDER_TEST_CANVAS_SIZE;
const ProbeInsidePoints = [
  [
    Math.floor(RENDER_TEST_RECT.x + RENDER_TEST_RECT.width * 0.25),
    Math.floor(
      RENDER_TEST_RECT.y + Math.min(0.5, RENDER_TEST_RECT.height * 0.25),
    ),
  ],
  [
    Math.floor(RENDER_TEST_RECT.x + RENDER_TEST_RECT.width * 0.75),
    Math.floor(
      RENDER_TEST_RECT.y + Math.min(0.5, RENDER_TEST_RECT.height * 0.25),
    ),
  ],
];
const GlError = 0x0502;

let transferImageBitmapImpl = () => ({close() {}});

global.OffscreenCanvas = class ProbeSceneContainer {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }

  get width() {
    return this._width;
  }

  set width(value) {
    this._width = Math.trunc(value);
  }

  get height() {
    return this._height;
  }

  set height(value) {
    this._height = Math.trunc(value);
  }

  transferToImageBitmap() {
    return transferImageBitmapImpl(this);
  }
};
global.createCanvas = (width, height) => new global.OffscreenCanvas(width, height);

function isDefaultInsidePixel(x, y) {
  return ProbeInsidePoints.some(([insideX, insideY]) => (
    x === insideX && y === insideY
  ));
}

function createCanvas2D({available = true, expectedPixels = true} = {}) {
  const context = {
    getImageData: (x, y) => ({
      data: new Uint8ClampedArray(
        expectedPixels && isDefaultInsidePixel(x, y)
          ? [255, 0, 0, 255]
          : [0, 0, 0, 0],
      ),
    }),
  };
  return {
    width: ProbeSize,
    height: ProbeSize,
    getContext: contextType => (contextType === '2d' && available ? context : null),
  };
}

function createRendererHarness({
  actualContextType = 'webgl2',
  canvasHeight = ProbeSize,
  contextLost = false,
  currentProgram = true,
  deleteProgramError,
  drawError,
  expectedPixels = true,
  glErrors = [],
  linked = true,
  isInsidePixel = isDefaultInsidePixel,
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
    readPixels: (x, y, _width, _height, _format, _type, pixels) => {
      calls.push('readPixels');
      pixels.fill(0);
      const topDownY = canvasHeight - 1 - y;
      if(expectedPixels && isInsidePixel(x, topDownY)) {
        pixels.set([255, 0, 0, 255]);
      }
    },
    getExtension: name => (name === 'WEBGL_lose_context'
      ? {loseContext: () => calls.push('loseContext')}
      : null),
  };

  class ProbeRenderer {
    constructor(canvas, options) {
      calls.push(`renderer-init:${canvas.width}x${canvas.height}`);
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

    updateResolution() {
      calls.push(`update-resolution:${this.canvas.width}x${this.canvas.height}`);
    }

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
      Scene: WorkerScene,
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
  assert.equal(result.destroyed, false);
  assert.equal(result.imageBitmap, bitmap);
  assert.equal(result.pixelChecks.length, 6);
  assert.equal(transferCount, 1);
  assert.equal(bitmapClosed, false);
  assert.equal(calls.includes('drawMeshes:2'), true, JSON.stringify(calls));
  assert.equal(calls.includes('deleteProgram'), false);
  assert.equal(calls.includes('loseContext'), false);
  assert.equal(releaseLayerRenderingProbe(result), true);
  assert.equal(result.destroyed, true);
  assert.equal(calls.includes('deleteProgram'), true);
  assert.equal(calls.includes('loseContext'), true);
  result.imageBitmap.close();
  assert.equal(bitmapClosed, true);
}

function testCanvas2D() {
  const successHarness = createRendererHarness({actualContextType: '2d'});
  const success = probeLayerRendering(createCanvas2D(), {
    Scene: WorkerScene,
    contextType: '2d',
    Renderer: successHarness.ProbeRenderer,
  });
  assert.equal(success.passed, true, JSON.stringify(success));
  assert.equal(success.destroyed, false);
  assert.equal(success.pixelChecks.length, 6);
  assert.equal(releaseLayerRenderingProbe(success), true);
  assert.equal(success.destroyed, true);

  const unavailableHarness = createRendererHarness({actualContextType: '2d'});
  const unavailable = probeLayerRendering(createCanvas2D({available: false}), {
    Scene: WorkerScene,
    contextType: '2d',
    Renderer: unavailableHarness.ProbeRenderer,
  });
  assert.equal(unavailable.passed, false);
  assert.equal(unavailable.stage, 'read-pixels');
  assert.equal(unavailable.error, '2d-context-unavailable');
  assert.equal(unavailable.destroyed, true);

  const mismatchHarness = createRendererHarness({actualContextType: '2d'});
  const mismatch = probeLayerRendering(createCanvas2D(), {
    Scene: WorkerScene,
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
  assert.equal(failedCleanup.result.passed, true);
  assert.equal(failedCleanup.result.destroyed, false);
  assert.equal(releaseLayerRenderingProbe(failedCleanup.result), false);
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
    Scene: WorkerScene,
    contextType: 'webgl2',
    Renderer: ThrowingRenderer,
  });
  assert.equal(result.passed, false);
  assert.equal(result.stage, 'layer-init');
  assert.equal(result.error, 'renderer init failed');
  assert.equal(result.destroyed, true);
  assert.deepEqual(calls, ['loseContext']);
}

function testMainRuntimeCanImportProbeWithoutWorkerSceneRegistration() {
  const source = [
    "require('./src/node/scene')",
    "require('./src/rendering-probe')",
  ].join(';');
  const child = spawnSync(
    process.execPath,
    ['-r', '@babel/register', '-e', source],
    {
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
    },
  );
  assert.equal(
    child.status,
    0,
    `main runtime probe import failed: ${child.stderr || child.stdout}`,
  );
}

function testSceneConstructorIsRequiredAndNotForwarded() {
  const createSceneContainer = () => ({width: ProbeSize, height: ProbeSize});
  const missing = probeLayerRendering(createCanvas2D(), {
    contextType: '2d',
    createSceneContainer,
  });
  assert.equal(missing.passed, false);
  assert.equal(missing.stage, 'layer-init');
  assert.equal(missing.error, 'scene-constructor-unavailable');

  let sceneOptions;
  let layerOptions;
  class InspectingScene extends WorkerScene {
    constructor(options) {
      super(options);
      sceneOptions = options;
    }

    layer(id, options) {
      layerOptions = options;
      return super.layer(id, options);
    }
  }
  const harness = createRendererHarness({actualContextType: '2d'});
  const layerCanvas = createCanvas2D();
  const sceneContainer = {width: ProbeSize, height: ProbeSize};
  const result = probeLayerRendering(layerCanvas, {
    Scene: InspectingScene,
    contextType: '2d',
    Renderer: harness.ProbeRenderer,
    createSceneContainer: () => sceneContainer,
    width: 320,
    height: 180,
    displayRatio: 2,
    bufferSize: 4000,
    cameraOpt: {centerX: 10, centerY: 20, scale: 0.5},
  });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.destroyed, false);
  assert.equal(sceneOptions.container, sceneContainer);
  assert.notEqual(sceneOptions.container, layerCanvas);
  assert.equal(layerOptions.canvas, layerCanvas);
  assert.equal(layerOptions.createSceneContainer, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(sceneOptions, 'Scene'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(layerOptions, 'Scene'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sceneOptions, 'cameraOpt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(layerOptions, 'cameraOpt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sceneOptions, 'bufferSize'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(layerOptions, 'bufferSize'), false);
  assert.equal(sceneOptions.width, ProbeSize);
  assert.equal(sceneOptions.height, ProbeSize);
  assert.equal(sceneOptions.displayRatio, 1);
  assert.equal(layerOptions.width, ProbeSize);
  assert.equal(layerOptions.height, ProbeSize);
  assert.equal(releaseLayerRenderingProbe(result), true);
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
  const {x, y, width, height} = RENDER_TEST_RECT;
  return new Path({
    d: `M${x} ${y}L${x + width} ${y}L${x + width} ${y + height}L${x} ${y + height}Z`,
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

async function testTransferredImageBitmapCapture() {
  const harness = createRendererHarness();
  const bitmap = {close() {}};
  let transferredCanvas;
  const canvas = {
    width: ProbeSize,
    height: ProbeSize,
    transferToImageBitmap() {
      harness.calls.push('transferToImageBitmap');
      transferredCanvas = this;
      return bitmap;
    },
  };
  const result = await probeLayerRenderingWithImageBitmap(canvas, {
    Scene: WorkerScene,
    contextType: 'webgl2',
    Renderer: harness.ProbeRenderer,
  });

  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.imageBitmap, bitmap);
  assert.deepEqual(result.imageBitmapRect, {
    x: 0,
    y: 0,
    width: ProbeSize,
    height: ProbeSize,
  });
  assert.equal(harness.calls.includes('readPixels'), false);
  assert.equal(result.pixelChecks, undefined);
  assert.equal(result.expectedPixelChecks.length, 6);
  assert.equal(transferredCanvas, canvas);
  assert.equal(result.destroyed, false);
  assert.equal(harness.calls.includes('loseContext'), false);
  assert.equal(releaseLayerRenderingProbe(result), true);
  assert.equal(result.destroyed, true);
  assert.equal(harness.calls.includes('loseContext'), true);

  const unavailableHarness = createRendererHarness();
  const unavailable = await probeLayerRenderingWithImageBitmap(
    {width: ProbeSize, height: ProbeSize},
    {
      Scene: WorkerScene,
      contextType: 'webgl2',
      Renderer: unavailableHarness.ProbeRenderer,
    },
  );
  assert.equal(unavailable.passed, false);
  assert.equal(unavailable.stage, 'capture-image-bitmap');
  assert.equal(unavailable.error, 'transfer-to-image-bitmap-unavailable');
  assert.equal(unavailable.pixelChecks, undefined);
  assert.equal(unavailable.expectedPixelChecks.length, 6);
  assert.equal(unavailableHarness.calls.includes('readPixels'), false);
}

async function testFixedProfileAndWebGLFallback() {
  const width = 320;
  const height = 180;
  const finalWidth = 320.125;
  const finalHeight = 180.125;
  const displayRatio = 2.625;
  const testRect = {x: 16, y: 12, width: 8, height: 6};
  const cameraOpt = {centerX: -120, centerY: 45, scale: 0.25};
  const harness = createRendererHarness({
    actualContextType: 'webgl',
  });
  const bitmap = {close() {}};
  let transferredCanvas;
  let renderedCamera;
  class InspectingScene extends WorkerScene {
    layer(id, options) {
      const layer = super.layer(id, options);
      const render = layer.render.bind(layer);
      layer.render = (...args) => {
        const rect = layer.children[0];
        renderedCamera = {
          pos: rect && rect.attributes.pos,
          size: rect && rect.attributes.size,
          nodeName: rect && rect.nodeName,
          fillColor: rect && rect.attributes.fillColor,
          bgcolor: rect && rect.attributes.bgcolor,
        };
        return render(...args);
      };
      return layer;
    }
  }
  const previousTransferImageBitmapImpl = transferImageBitmapImpl;
  transferImageBitmapImpl = (canvas) => {
    transferredCanvas = canvas;
    return bitmap;
  };
  let result;
  try {
    result = await probeLayerRenderingWithImageBitmap(undefined, {
      Scene: InspectingScene,
      contextType: 'webgl2',
      Renderer: harness.ProbeRenderer,
      width,
      height,
      finalWidth,
      finalHeight,
      displayRatio,
      bufferSize: 4000,
      cameraOpt,
      testRect,
    });
  } finally {
    transferImageBitmapImpl = previousTransferImageBitmapImpl;
  }

  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.contextType, 'webgl2');
  assert.equal(result.actualContextType, 'webgl');
  assert.deepEqual(result.initialLogicalSize, {
    width: ProbeSize,
    height: ProbeSize,
  });
  assert.deepEqual(result.logicalSize, {
    width: ProbeSize,
    height: ProbeSize,
  });
  assert.deepEqual(result.canvasSize, {
    width: ProbeSize,
    height: ProbeSize,
  });
  assert.deepEqual(result.imageBitmapRect, {
    x: 0,
    y: 0,
    width: ProbeSize,
    height: ProbeSize,
  });
  assert.equal(
    harness.calls[0],
    'renderer-init:300x150',
    JSON.stringify(harness.calls),
  );
  assert.equal(
    harness.calls.filter(call => call.startsWith('update-resolution:')).length,
    1,
    JSON.stringify(harness.calls),
  );
  assert.deepEqual(
    {width: transferredCanvas.width, height: transferredCanvas.height},
    {width: ProbeSize, height: ProbeSize},
  );
  assert.equal(result.pixelChecks, undefined);
  assert.equal(result.expectedPixelChecks.length, 6);
  assert.deepEqual(renderedCamera.pos, [
    RENDER_TEST_RECT.x,
    RENDER_TEST_RECT.y,
  ]);
  assert.deepEqual(renderedCamera.size, [
    RENDER_TEST_RECT.width,
    RENDER_TEST_RECT.height,
  ]);
  assert.equal(renderedCamera.nodeName, 'rect');
  assert.equal(renderedCamera.fillColor, 'rgba(255,0,0,1)');
  assert.equal(renderedCamera.bgcolor, undefined);
}

async function main() {
  testMainRuntimeCanImportProbeWithoutWorkerSceneRegistration();
  testSceneConstructorIsRequiredAndNotForwarded();
  testWebGLSuccessAndImageBitmap();
  testCanvas2D();
  testWebGLFailures();
  testImageBitmapFailures();
  testCleanupFailures();
  testConstructorFailureCleanup();
  await testTransferredImageBitmapCapture();
  await testFixedProfileAndWebGLFallback();
  await testLayerDestroyLifecycle();
}

main().catch((error) => {
  process.nextTick(() => {
    throw error;
  });
});
