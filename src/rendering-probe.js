import Layer from './node/layer';
import Path from './node/path';

export const RENDER_TEST_CANVAS_SIZE = 8;
export const RENDER_TEST_RECT = {x: 3, y: 3, width: 2, height: 2};

const ProbeSize = RENDER_TEST_CANVAS_SIZE;
const ExpectedColor = [255, 0, 0, 255];
const TransparentColor = [0, 0, 0, 0];
const InsidePoints = [[3, 3], [4, 4]];
const OutsidePoints = [[0, 0], [7, 7]];
const MaxInfoLogLength = 512;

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
      // Preserve the initialization result when best-effort cleanup fails.
    }
  }
}

function isSameColor(actual, expected, alphaOnly = false) {
  if(alphaOnly) return actual[3] === expected[3];
  return expected.every((value, index) => Math.abs(actual[index] - value) <= 5);
}

function checkPoint(getPixel, point, expected, inside) {
  const [x, y] = point;
  const actual = getPixel(x, y);
  const ok = isSameColor(actual, expected, !inside);
  return {x, y, expected, actual, inside, ok};
}

function checkPixels(getPixel) {
  const checks = InsidePoints.map((point) => {
    return checkPoint(getPixel, point, ExpectedColor, true);
  }).concat(OutsidePoints.map((point) => {
    return checkPoint(getPixel, point, TransparentColor, false);
  }));
  return {
    passed: checks.every(({ok}) => ok),
    checks,
  };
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

function readCanvasPixels(canvas, state) {
  state.stage = 'read-pixels';
  const context = canvas.getContext('2d');
  if(!context) throwProbeFailure(state.stage, '2d-context-unavailable');
  const pixels = context.getImageData(0, 0, ProbeSize, ProbeSize).data;
  return checkPixels((x, y) => {
    const offset = (y * ProbeSize + x) * 4;
    return Array.from(pixels.slice(offset, offset + 4));
  });
}

function readWebGLPixels(layer, state) {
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
  const pixels = new Uint8Array(ProbeSize * ProbeSize * 4);
  gl.readPixels(
    0,
    0,
    ProbeSize,
    ProbeSize,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels,
  );
  const readError = gl.getError();
  if(readError !== gl.NO_ERROR) {
    throwProbeFailure(state.stage, 'webgl-read-pixels-error', {glError: readError});
  }

  // WebGL rows start at the bottom-left; SpriteJS coordinates start at the top-left.
  return checkPixels((x, y) => {
    const bottomUpY = ProbeSize - 1 - y;
    const offset = (bottomUpY * ProbeSize + x) * 4;
    return Array.from(pixels.slice(offset, offset + 4));
  });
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

function runLayerProbe(layer, canvas, contextType, captureImageBitmap, state) {
  const actualContextType = layer.renderer.options.contextType;
  if(actualContextType !== contextType) {
    throwProbeFailure(state.stage, 'context-type-mismatch', {actualContextType});
  }

  const {x, y, width, height} = RENDER_TEST_RECT;
  const path = new Path({
    d: `M${x} ${y}L${x + width} ${y}L${x + width} ${y + height}L${x} ${y + height}Z`,
    fillColor: 'rgba(255, 0, 0, 1)',
  });
  layer.append(path);
  state.stage = 'render';
  layer.render();

  const pixelResult = contextType === '2d'
    ? readCanvasPixels(canvas, state)
    : readWebGLPixels(layer, state);
  if(!pixelResult.passed) {
    throwProbeFailure(state.stage, 'pixel-check-failed', {pixelChecks: pixelResult.checks});
  }

  const imageBitmap = captureProbeImageBitmap(
    canvas,
    captureImageBitmap,
    pixelResult.checks,
    state,
  );
  return {
    contextType,
    actualContextType,
    passed: true,
    pixelChecks: pixelResult.checks,
    imageBitmap,
  };
}

function closeProbeImageBitmap(result) {
  if(!result.imageBitmap) return;
  try {
    result.imageBitmap.close();
  } catch (error) {
    // Preserve the Layer cleanup failure as the primary result.
  }
}

function finalizeProbeResult(layer, canvas, contextType, result) {
  if(!layer) {
    releaseCanvasContext(canvas, contextType);
    return {...result, destroyed: true};
  }

  try {
    const destroyed = layer.destroy() !== false;
    if(!destroyed && result.passed) {
      closeProbeImageBitmap(result);
      return createProbeFailure(contextType, 'destroy', 'layer-already-destroyed', {
        destroyed: false,
      });
    }
    return {...result, destroyed};
  } catch (error) {
    if(!result.passed) return {...result, destroyed: false};
    closeProbeImageBitmap(result);
    return createProbeFailure(contextType, 'destroy', error, {destroyed: false});
  }
}

export function probeLayerRendering(canvas, options = {}) {
  const contextType = options.contextType || 'webgl2';
  const captureImageBitmap = options.captureImageBitmap === true;
  const layerOptions = {...options};
  delete layerOptions.captureImageBitmap;

  const state = {stage: 'layer-init'};
  let layer;
  let result;
  try {
    layer = new Layer({
      ...layerOptions,
      canvas,
      contextType,
      autoRender: false,
    });
    result = runLayerProbe(layer, canvas, contextType, captureImageBitmap, state);
  } catch (error) {
    const probeFailure = error && error.renderingProbe;
    result = createProbeFailure(
      contextType,
      probeFailure ? probeFailure.stage : state.stage,
      error,
      probeFailure ? probeFailure.details : undefined,
    );
  }
  return finalizeProbeResult(layer, canvas, contextType, result);
}
