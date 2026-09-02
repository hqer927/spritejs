const assert = require('assert');
const MaskHandle = require('../src/mask').default;
const Node = require('../src/node/node').default;
const Layer = require('../src/node/layer').default;
const {normalizeRendererContext} = require('../src/node/layer');

class MaskNode extends Node {
  constructor(renderer) {
    super();
    this._renderer = renderer;
  }

  get renderer() {
    return this._renderer || super.renderer;
  }

  get renderMatrix() {
    return [1, 0, 0, 1, 0, 0];
  }
}

function createMesh() {
  return {
    blend: 'auto',
    enableBlend: false,
    meshData: {
      position0: [[0, 0, 1], [10, 0, 1], [10, 10, 1], [0, 10, 1]],
      positions: [[0, 0, 1], [10, 0, 1], [10, 10, 1], [0, 10, 1]],
      attributes: {},
    },
    uniforms: {},
    setUniforms(uniforms) {
      Object.assign(this.uniforms, uniforms);
    },
  };
}

assert.throws(() => new MaskHandle({}, {}), TypeError);

function createGL() {
  const calls = [];
  const gl = {
    ACTIVE_TEXTURE: 1,
    TEXTURE_BINDING_2D: 2,
    UNPACK_FLIP_Y_WEBGL: 3,
    TEXTURE_2D: 4,
    R8: 5,
    RED: 6,
    RGBA: 7,
    UNSIGNED_BYTE: 8,
    TEXTURE_MIN_FILTER: 9,
    TEXTURE_MAG_FILTER: 10,
    TEXTURE_WRAP_S: 11,
    TEXTURE_WRAP_T: 12,
    LINEAR: 13,
    CLAMP_TO_EDGE: 14,
    NO_ERROR: 0,
    createTexture: () => ({}),
    bindTexture: (...args) => calls.push(['bindTexture', ...args]),
    pixelStorei: (...args) => calls.push(['pixelStorei', ...args]),
    texImage2D: (...args) => calls.push(['texImage2D', ...args]),
    texParameteri: (...args) => calls.push(['texParameteri', ...args]),
    deleteTexture: (...args) => calls.push(['deleteTexture', ...args]),
    getError: () => 0,
    getParameter: (parameter) => {
      if(parameter === gl.ACTIVE_TEXTURE) return 0;
      if(parameter === gl.UNPACK_FLIP_Y_WEBGL) return false;
      return null;
    },
    activeTexture: (...args) => calls.push(['activeTexture', ...args]),
    texSubImage2D: (...args) => calls.push(['texSubImage2D', ...args]),
  };
  return {gl, calls};
}

const source = {width: 8, height: 8};
const r8 = createGL();
let rgbaCreates = 0;
const r8Renderer = {
  isWebGL2: true,
  glRenderer: {gl: r8.gl},
  createTexture() {
    rgbaCreates++;
    return {};
  },
};
new MaskHandle(source, {rect: [0, 0, 8, 8]}).getTexture(r8Renderer);
assert.equal(rgbaCreates, 0);
assert.equal(r8.calls.some(call => call[0] === 'texImage2D' && call[3] === r8.gl.R8), true);

const rgba = createGL();
const rgbaRenderer = {
  isWebGL2: false,
  glRenderer: {gl: rgba.gl},
  createTexture() {
    rgbaCreates++;
    return {};
  },
};
new MaskHandle(source, {rect: [0, 0, 8, 8]}).getTexture(rgbaRenderer);
assert.equal(rgbaCreates, 1);

const dirty = createGL();
const dirtyRenderer = {
  isWebGL2: true,
  glRenderer: {gl: dirty.gl},
  createTexture() {
    return {};
  },
};
const dirtyHandle = new MaskHandle(source, {rect: [0, 0, 8, 8]});
dirtyHandle.getTexture(dirtyRenderer);
dirtyHandle._stagingCanvas = {
  width: 2,
  height: 2,
  getContext() {
    return {clearRect() {}, drawImage() {}};
  },
};
dirtyHandle.update({dirtyRect: [1, 1, 2, 2]});
dirtyHandle.getTexture(dirtyRenderer);
assert.equal(dirty.calls.filter(call => call[0] === 'texSubImage2D').length, 1);

dirty.gl.texSubImage2D = () => {
  throw new Error('broken partial upload');
};
dirtyHandle.update({dirtyRect: [2, 2, 2, 2]});
dirtyHandle.getTexture(dirtyRenderer);
assert.equal(dirtyHandle.textureSubImage2D, false);
const fullUploads = dirty.calls.filter(call => call[0] === 'texImage2D').length;
dirtyHandle.update({dirtyRect: [3, 3, 1, 1]});
dirtyHandle.getTexture(dirtyRenderer);
assert.equal(dirty.calls.filter(call => call[0] === 'texImage2D').length, fullUploads + 1);

const fallbackRenderer = {
  options: {contextType: 'webgl2', webgl2: true},
  glRenderer: {},
  isWebGL2: false,
};
assert.strictEqual(normalizeRendererContext(fallbackRenderer), 'webgl');
assert.deepStrictEqual(fallbackRenderer.options, {
  contextType: 'webgl',
  webgl2: false,
});

const renderer = {glRenderer: {}};
const texture = {};
let textureOwner;
const handle = {
  rect: [0, 0, 10, 10],
  getTexture(owner) {
    textureOwner = owner;
    return texture;
  },
};
const owner = new MaskNode(renderer);
const child = new MaskNode();
child.connect(owner, 0);
owner.setMask(handle);
const mesh = createMesh();
child._applyMask(mesh);

assert.strictEqual(textureOwner, renderer);
assert.strictEqual(mesh.uniforms.u_clipSampler, texture);
assert.strictEqual(mesh.blend, true);
assert.deepStrictEqual(mesh.meshData.attributes.a_clipUV, [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
]);
owner.clearMask();
child._applyMask(mesh);
assert.strictEqual(mesh.blend, 'auto');
assert.strictEqual(mesh.meshData.attributes.a_clipUV, undefined);

const clipHandle = {
  rect: [0, 0, 10, 10],
  getTexture() {
    throw new Error('clipPath should keep ownership of the clip sampler');
  },
};
const clippedNode = new MaskNode(renderer);
clippedNode.attributes.clipPath = 'M0 0L10 0L10 10Z';
clippedNode.setMask(clipHandle);
const clippedMesh = createMesh();
clippedNode._applyMask(clippedMesh);
assert.strictEqual(clippedMesh.blend, 'auto');

class FakeLayerRenderer {
  constructor(_canvas, options) {
    this.options = options;
    this.globalTransformMatrix = [1, 0, 0, 1, 0, 0];
  }

  setGlobalTransform(...matrix) {
    this.globalTransformMatrix = matrix;
  }

  updateResolution() {}

  clear() {}

  drawMeshes() {}
}

async function verifyPendingRenderCleanup() {
  const recoveryLayer = new Layer({
    canvas: {width: 20, height: 20, style: {}, dataset: {}},
    Renderer: FakeLayerRenderer,
    autoRender: false,
  });
  recoveryLayer.forceUpdate();
  const cancelledRender = recoveryLayer.prepareRender;
  assert.equal(recoveryLayer.cancelPendingRender(), true);
  await cancelledRender;
  assert.equal(recoveryLayer.cancelPendingRender(), false);

  recoveryLayer.forceUpdate();
  const failedRender = recoveryLayer.prepareRender;
  recoveryLayer.draw = () => {
    throw new Error('render failed');
  };
  assert.throws(() => recoveryLayer.render(), /render failed/);
  await failedRender;
}

verifyPendingRenderCleanup().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
