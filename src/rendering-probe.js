import Rect from './node/rect';

export const RENDER_TEST_CANVAS_SIZE = 8;
export const RENDER_TEST_RECT = {x: 1, y: 1, width: 3, height: 2};

const ExpectedColor = [255, 0, 0, 255];
const TransparentColor = [0, 0, 0, 0];
const MaxInfoLogLength = 512;
const DeferredProbeCleanup = new WeakMap();

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function truncateInfoLog(value) {
  return value ? value.slice(0, MaxInfoLogLength) : undefined;
}

function releaseCanvasContext(canvas, contextType) {
  if(!canvas || contextType === '2d' || typeof canvas.getContext !== 'function') return;
  const contextTypes = contextType === 'webgl2' ? ['webgl2', 'webgl'] : [contextType];
  for(let i = 0; i < contextTypes.length; i++) {
    try {
      const gl = canvas.getContext(contextTypes[i]);
      const extension = gl && gl.getExtension('WEBGL_lose_context');
      if(extension) {
        extension.loseContext();
        return;
      }
    } catch (error) {
      // Preserve the probe result when best-effort cleanup fails.
    }
  }
}

function isSameColor(actual, expected, alphaOnly = false) {
  if(alphaOnly) return actual[3] <= 5;
  return actual[3] >= 16
    && actual[0] >= actual[3] - 5
    && actual[1] <= 5
    && actual[2] <= 5;
}

function checkPoint(getPixel, point, expected, inside) {
  const [x, y] = point;
  const actual = getPixel(x, y);
  const ok = isSameColor(actual, expected, !inside);
  return {x, y, expected, actual, inside, ok};
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeProbeProfile(canvas) {
  const width = RENDER_TEST_CANVAS_SIZE;
  const height = RENDER_TEST_CANVAS_SIZE;
  return {
    width,
    height,
    finalWidth: width,
    finalHeight: height,
    displayRatio: 1,
    testRect: {...RENDER_TEST_RECT},
    initialCanvasSize: {
      width: Number(canvas && canvas.width) || 0,
      height: Number(canvas && canvas.height) || 0,
    },
  };
}

function toPixel(value, displayRatio) {
  return Math.floor(value * displayRatio);
}

function createProbeLayout(canvas, profile) {
  const backingWidth = Math.max(
    1,
    Math.floor(Number(canvas && canvas.width)) || toPixel(profile.width, profile.displayRatio),
  );
  const backingHeight = Math.max(
    1,
    Math.floor(Number(canvas && canvas.height)) || toPixel(profile.height, profile.displayRatio),
  );
  const {testRect, displayRatio} = profile;
  const strokeY = testRect.y + Math.min(0.5, testRect.height * 0.25);
  const imageBitmapRect = {
    x: clamp(toPixel(testRect.x, displayRatio), 0, backingWidth - 1),
    y: clamp(toPixel(testRect.y, displayRatio), 0, backingHeight - 1),
    width: Math.max(1, toPixel(testRect.width, displayRatio) || 1),
    height: Math.max(1, toPixel(testRect.height, displayRatio) || 1),
  };
  imageBitmapRect.width = Math.min(
    imageBitmapRect.width,
    backingWidth - imageBitmapRect.x,
  );
  imageBitmapRect.height = Math.min(
    imageBitmapRect.height,
    backingHeight - imageBitmapRect.y,
  );

  const insidePoints = [
    [
      clamp(
        toPixel(testRect.x + testRect.width * 0.25, displayRatio),
        0,
        backingWidth - 1,
      ),
      clamp(toPixel(strokeY, displayRatio), 0, backingHeight - 1),
    ],
    [
      clamp(
        toPixel(testRect.x + testRect.width * 0.75, displayRatio),
        0,
        backingWidth - 1,
      ),
      clamp(toPixel(strokeY, displayRatio), 0, backingHeight - 1),
    ],
  ];
  const outsideCandidates = insidePoints
    .map(([xValue, yValue]) => [xValue, backingHeight - 1 - yValue])
    .concat([
      [0, 0],
      [backingWidth - 1, backingHeight - 1],
    ]);
  const insideKeys = new Set(insidePoints.map(point => point.join(':')));
  const outsideKeys = new Set();
  const outsidePoints = outsideCandidates.filter((point) => {
    const key = point.join(':');
    if(insideKeys.has(key) || outsideKeys.has(key)) return false;
    outsideKeys.add(key);
    return true;
  });
  return {
    ...profile,
    canvasSize: {width: backingWidth, height: backingHeight},
    imageBitmapRect,
    insidePoints,
    outsidePoints,
  };
}

function probeLayoutDetails(layout) {
  if(!layout) return {};
  return {
    canvasSize: layout.canvasSize,
    logicalSize: {width: layout.width, height: layout.height},
    initialLogicalSize: {
      width: layout.initialWidth,
      height: layout.initialHeight,
    },
    displayRatio: layout.displayRatio,
    testRect: layout.testRect,
    imageBitmapRect: layout.imageBitmapRect,
  };
}

function checkPixels(getPixel, layout) {
  const checks = layout.insidePoints.map((point) => {
    return checkPoint(getPixel, point, ExpectedColor, true);
  }).concat(layout.outsidePoints.map((point) => {
    return checkPoint(getPixel, point, TransparentColor, false);
  }));
  return {
    passed: checks.every(({ok}) => ok),
    checks,
  };
}

function createExpectedPixelChecks(layout) {
  return layout.insidePoints.map(([x, y]) => ({
    x,
    y,
    expected: ExpectedColor,
    inside: true,
  })).concat(layout.outsidePoints.map(([x, y]) => ({
    x,
    y,
    expected: TransparentColor,
    inside: false,
  })));
}

function createProbeFailure(contextType, stage, error, details = {}) {
  return {
    contextType,
    passed: false,
    stage,
    error: error ? getErrorMessage(error) : undefined,
    ...details,
  };
}

function throwProbeFailure(stage, error, details = {}) {
  const failure = new Error(getErrorMessage(error));
  failure.renderingProbe = {stage, details};
  throw failure;
}

function readCanvasPixels(canvas, state, layout) {
  state.stage = 'read-pixels';
  const context = canvas.getContext('2d');
  if(!context) throwProbeFailure(state.stage, '2d-context-unavailable');
  return checkPixels((x, y) => {
    return Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 4));
  }, layout);
}

function readWebGLPixels(layer, state, layout) {
  state.stage = 'context';
  const gl = layer.gl;
  if(!gl) throwProbeFailure(state.stage, 'webgl-context-unavailable');

  const contextLost = gl.isContextLost ? gl.isContextLost() : false;
  if(contextLost) throwProbeFailure(state.stage, 'context-lost', {contextLost});

  state.stage = 'current-program';
  const program = gl.getParameter(gl.CURRENT_PROGRAM);
  if(!program) throwProbeFailure(state.stage, 'current-program-missing');

  state.stage = 'link';
  if(!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const programInfoLog = gl.getProgramInfoLog
      ? truncateInfoLog(gl.getProgramInfoLog(program))
      : undefined;
    throwProbeFailure(state.stage, 'program-link-failed', {programInfoLog});
  }

  state.stage = 'program-metadata';
  if(!program.uniforms) {
    throwProbeFailure(state.stage, 'current-program-metadata-missing');
  }

  state.stage = 'draw';
  const glError = gl.getError();
  if(glError !== gl.NO_ERROR) {
    throwProbeFailure(state.stage, 'webgl-error', {glError});
  }

  state.stage = 'read-pixels';
  const pixelResult = checkPixels((x, y) => {
    const pixels = new Uint8Array(4);
    const bottomUpY = layout.canvasSize.height - 1 - y;
    gl.readPixels(x, bottomUpY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return Array.from(pixels);
  }, layout);
  const readError = gl.getError();
  if(readError !== gl.NO_ERROR) {
    throwProbeFailure(state.stage, 'webgl-read-pixels-error', {glError: readError});
  }
  return pixelResult;
}

function isAcceptedActualContext(requestedContextType, actualContextType) {
  if(requestedContextType === 'webgl2') {
    return actualContextType === 'webgl2' || actualContextType === 'webgl';
  }
  return requestedContextType === actualContextType;
}

function createProbeSceneContainer(canvas, profile, options, state) {
  if(typeof options.createSceneContainer === 'function') {
    const container = options.createSceneContainer(profile.width, profile.height);
    if(container) return container;
  }
  if(typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(profile.width, profile.height);
  }
  throwProbeFailure(state.stage, 'scene-container-unavailable', {
    initialCanvasSize: profile.initialCanvasSize,
  });
}

function createProbeSceneLayer(canvas, options, contextType, state) {
  const profile = normalizeProbeProfile(canvas, options);
  const sceneOptions = {...options};
  const Scene = sceneOptions.Scene;
  delete sceneOptions.Scene;
  delete sceneOptions.captureImageBitmap;
  delete sceneOptions.createSceneContainer;
  delete sceneOptions.width;
  delete sceneOptions.height;
  delete sceneOptions.displayRatio;
  delete sceneOptions.bufferSize;
  delete sceneOptions.testRect;
  delete sceneOptions.finalWidth;
  delete sceneOptions.finalHeight;
  delete sceneOptions.cameraOpt;
  if(typeof Scene !== 'function') {
    throwProbeFailure(state.stage, 'scene-constructor-unavailable');
  }
  const sceneContainer = createProbeSceneContainer(canvas, profile, options, state);
  const scene = new Scene({
    ...sceneOptions,
    // Match the appliance Worker topology: the Scene owns an inert container,
    // while the Layer owns the canvas whose framebuffer is captured.
    container: sceneContainer,
    width: profile.width,
    height: profile.height,
    displayRatio: profile.displayRatio,
    autoResize: false,
    contextType,
  });
  let layer;
  try {
    const layerOptions = {
      ...sceneOptions,
      width: profile.width,
      height: profile.height,
      contextType,
      autoRender: false,
    };
    // OffscreenTransfer owns a pre-transferred DOM canvas. ImageBitmap owns
    // no external canvas, matching the business FullLayer lifecycle where
    // SpriteJS creates a 300x150 surface before WorkerScene resizes it.
    if(canvas) layerOptions.canvas = canvas;
    layer = scene.layer('render-probe', layerOptions);
  } catch (error) {
    state.scene = scene;
    state.profile = profile;
    throw error;
  }
  const renderCanvas = layer.canvas || canvas;
  if(!renderCanvas) {
    state.scene = scene;
    state.layer = layer;
    throwProbeFailure(state.stage, 'layer-canvas-unavailable');
  }
  const finalProfile = {
    ...profile,
    initialWidth: profile.width,
    initialHeight: profile.height,
  };
  const layout = createProbeLayout(renderCanvas, finalProfile);
  state.scene = scene;
  state.layer = layer;
  state.canvas = renderCanvas;
  state.layout = layout;
  return {scene, layer, layout, canvas: renderCanvas};
}

function renderProbeLayer(layer, requestedContextType, state, layout) {
  const actualContextType = layer.renderer.options.contextType;
  if(!isAcceptedActualContext(requestedContextType, actualContextType)) {
    throwProbeFailure(state.stage, 'context-type-mismatch', {actualContextType});
  }

  const {x, y, width, height} = layout.testRect;
  layer.append(new Rect({
    pos: [x, y],
    size: [width, height],
    fillColor: 'rgba(255, 0, 0, 1)',
  }));
  state.stage = 'render';
  layer.render();
  return actualContextType;
}

function readProbeLayerPixels(layer, canvas, state, layout) {
  const pixelResult = layer.renderer.options.contextType === '2d'
    ? readCanvasPixels(canvas, state, layout)
    : readWebGLPixels(layer, state, layout);
  if(!pixelResult.passed) {
    throwProbeFailure(state.stage, 'pixel-check-failed', {
      ...probeLayoutDetails(layout),
      pixelChecks: pixelResult.checks,
    });
  }
  return pixelResult;
}

function captureProbeImageBitmap(canvas, captureImageBitmap, pixelChecks, state) {
  if(!captureImageBitmap) return undefined;
  state.stage = 'capture-image-bitmap';
  if(!canvas || typeof canvas.transferToImageBitmap !== 'function') {
    throwProbeFailure(state.stage, 'transfer-to-image-bitmap-unavailable', {pixelChecks});
  }
  const imageBitmap = canvas.transferToImageBitmap();
  if(!imageBitmap) {
    throwProbeFailure(state.stage, 'transfer-to-image-bitmap-empty', {pixelChecks});
  }
  return imageBitmap;
}

function closeProbeImageBitmap(result) {
  if(!result.imageBitmap) return;
  try {
    result.imageBitmap.close();
  } catch (error) {
    // Preserve the Layer cleanup failure as the primary result.
  }
}

function finalizeProbeResult(state, canvas, contextType, result) {
  const layer = state.layer;
  if(!layer) {
    releaseCanvasContext(canvas, contextType);
    return {...result, destroyed: true};
  }
  try {
    const destroyed = layer.destroy() !== false;
    if(!destroyed && result.passed) {
      closeProbeImageBitmap(result);
      return createProbeFailure(contextType, 'destroy', 'layer-already-destroyed', {
        ...probeLayoutDetails(state.layout),
        destroyed: false,
      });
    }
    return {...result, destroyed};
  } catch (error) {
    if(!result.passed) return {...result, destroyed: false};
    closeProbeImageBitmap(result);
    return createProbeFailure(contextType, 'destroy', error, {
      ...probeLayoutDetails(state.layout),
      destroyed: false,
    });
  }
}

function deferProbeCleanup(state, canvas, contextType, result) {
  const deferredResult = {...result, destroyed: false};
  DeferredProbeCleanup.set(deferredResult, {state, canvas, contextType});
  return deferredResult;
}

export function releaseLayerRenderingProbe(result) {
  if(!result || typeof result !== 'object') return false;
  const cleanup = DeferredProbeCleanup.get(result);
  if(!cleanup) return result.destroyed === true;
  DeferredProbeCleanup.delete(result);
  const finalized = finalizeProbeResult(
    cleanup.state,
    cleanup.canvas,
    cleanup.contextType,
    result,
  );
  Object.assign(result, finalized);
  return result.destroyed === true;
}

export function probeLayerRendering(canvas, options = {}) {
  const contextType = options.contextType || 'webgl2';
  const captureImageBitmap = options.captureImageBitmap === true;
  const state = {stage: 'layer-init'};
  let result;
  try {
    const {
      layer,
      layout,
      canvas: renderCanvas,
    } = createProbeSceneLayer(canvas, options, contextType, state);
    const actualContextType = renderProbeLayer(
      layer,
      contextType,
      state,
      layout,
    );
    const pixelResult = readProbeLayerPixels(layer, renderCanvas, state, layout);
    const imageBitmap = captureProbeImageBitmap(
      renderCanvas,
      captureImageBitmap,
      pixelResult.checks,
      state,
    );
    result = {
      contextType,
      actualContextType,
      passed: true,
      ...probeLayoutDetails(layout),
      pixelChecks: pixelResult.checks,
      imageBitmap,
    };
  } catch (error) {
    const probeFailure = error && error.renderingProbe;
    result = createProbeFailure(
      contextType,
      probeFailure ? probeFailure.stage : state.stage,
      error,
      {
        ...probeLayoutDetails(state.layout),
        ...(probeFailure ? probeFailure.details : undefined),
      },
    );
  }
  if(result.passed) {
    return deferProbeCleanup(
      state,
      state.canvas || canvas,
      contextType,
      result,
    );
  }
  return finalizeProbeResult(state, state.canvas || canvas, contextType, result);
}

export async function probeLayerRenderingWithImageBitmap(canvas, options = {}) {
  const contextType = options.contextType || 'webgl2';
  const state = {stage: 'layer-init'};
  let result;
  let imageBitmap;
  try {
    const {
      layer,
      layout,
      canvas: renderCanvas,
    } = createProbeSceneLayer(canvas, options, contextType, state);
    const actualContextType = renderProbeLayer(
      layer,
      contextType,
      state,
      layout,
    );
    // Match the business render path exactly. FullLayer capture transfers the
    // rendered frame directly and does not add a diagnostic readback first.
    const expectedPixelChecks = createExpectedPixelChecks(layout);
    state.expectedPixelChecks = expectedPixelChecks;
    state.stage = 'capture-image-bitmap';
    imageBitmap = layer.transferToImageBitmap();
    if(!imageBitmap) {
      throwProbeFailure(state.stage, 'transfer-to-image-bitmap-empty', probeLayoutDetails(layout));
    }
    result = {
      contextType,
      actualContextType,
      passed: true,
      ...probeLayoutDetails(layout),
      imageBitmapRect: {
        x: 0,
        y: 0,
        width: layout.canvasSize.width,
        height: layout.canvasSize.height,
      },
      expectedPixelChecks,
      imageBitmap,
    };
  } catch (error) {
    if(imageBitmap) {
      try {
        imageBitmap.close();
      } catch (closeError) {
        // Preserve the probe failure as the primary result.
      }
      imageBitmap = undefined;
    }
    const probeFailure = error && error.renderingProbe;
    result = createProbeFailure(
      contextType,
      probeFailure ? probeFailure.stage : state.stage,
      error,
      {
        ...probeLayoutDetails(state.layout),
        expectedPixelChecks: state.expectedPixelChecks,
        ...(probeFailure ? probeFailure.details : undefined),
      },
    );
  }
  if(result.passed && result.imageBitmap) {
    // Chromium/WebView 71 keeps a transferred WebGL ImageBitmap backed by the
    // source context until postMessage detaches it. Losing the context first
    // turns the destination frame opaque black, so the caller must release the
    // probe immediately after transferring the bitmap.
    return deferProbeCleanup(
      state,
      state.canvas || canvas,
      contextType,
      result,
    );
  }
  return finalizeProbeResult(state, state.canvas || canvas, contextType, result);
}
