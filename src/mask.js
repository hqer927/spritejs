import {ENV} from '@mesh.js/core';

function unionRect(a, b) {
  if(!a) return b && [...b];
  if(!b) return a;
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return [
    x,
    y,
    Math.max(a[0] + a[2], b[0] + b[2]) - x,
    Math.max(a[1] + a[3], b[1] + b[3]) - y,
  ];
}

export default class MaskHandle {
  constructor(source, {
    rect,
    revision = 0,
    singleChannelTexture = true,
    textureSubImage2D = true,
  } = {}) {
    if(!source || !rect || rect.length !== 4) {
      throw new TypeError('MaskHandle requires a source and [x, y, width, height] rect.');
    }
    this.source = source;
    this.rect = [...rect];
    this.revision = revision;
    this.textureSubImage2D = textureSubImage2D;
    this.singleChannelTexture = singleChannelTexture;
    this._textures = new Map();
    this._dirtyRect = null;
    this._stagingCanvas = null;
  }

  update({rect, dirtyRect} = {}) {
    if(rect) this.rect = [...rect];
    this._dirtyRect = unionRect(this._dirtyRect, dirtyRect);
    this.revision++;
    return this;
  }

  getTexture(renderer) {
    if(!renderer || !renderer.glRenderer) return null;
    let state = this._textures.get(renderer);
    if(!state) {
      state = {
        revision: this.revision,
        ...this._createTexture(renderer),
      };
      this._textures.set(renderer, state);
    } else if(state.revision !== this.revision) {
      this._upload(renderer.glRenderer.gl, state, this._dirtyRect);
      state.revision = this.revision;
    }
    if([...this._textures.values()].every(item => item.revision === this.revision)) {
      this._dirtyRect = null;
    }
    return state.texture;
  }

  destroy(renderer) {
    if(renderer) {
      const state = this._textures.get(renderer);
      if(state) {
        renderer.deleteTexture(state.texture);
        this._textures.delete(renderer);
      }
      return;
    }
    this._textures.forEach((state, owner) => {
      owner.deleteTexture(state.texture);
    });
    this._textures.clear();
  }

  _createTexture(renderer) {
    const gl = renderer.glRenderer.gl;
    const useR8 = this.singleChannelTexture && renderer.isWebGL2 && gl.R8 != null;
    if(!useR8) {
      return {texture: renderer.createTexture(this.source), singleChannel: false};
    }
    const texture = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, this.source);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if(gl.getError() !== gl.NO_ERROR) throw new Error('R8 texture upload failed.');
      texture._img = this.source;
      texture.delete = () => gl.deleteTexture(texture);
      return {texture, singleChannel: true};
    } catch (error) {
      gl.deleteTexture(texture);
      this.singleChannelTexture = false;
      return {texture: renderer.createTexture(this.source), singleChannel: false};
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  _upload(gl, state, dirtyRect) {
    const {texture, singleChannel} = state;
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
    const binding = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if(!this._uploadDirtyRect(gl, dirtyRect, singleChannel)) {
      if(singleChannel) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, this.source);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.source);
      }
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.bindTexture(gl.TEXTURE_2D, binding);
    gl.activeTexture(activeTexture);
  }

  _uploadDirtyRect(gl, dirtyRect, singleChannel) {
    if(!this.textureSubImage2D || !dirtyRect) return false;
    const [x, y, width, height] = this.rect;
    const pixelX = Math.max(0, Math.floor((dirtyRect[0] - x) / width * this.source.width));
    const pixelY = Math.max(0, Math.floor((dirtyRect[1] - y) / height * this.source.height));
    const pixelRight = Math.min(this.source.width, Math.ceil((dirtyRect[0] + dirtyRect[2] - x) / width * this.source.width));
    const pixelBottom = Math.min(this.source.height, Math.ceil((dirtyRect[1] + dirtyRect[3] - y) / height * this.source.height));
    const pixelWidth = pixelRight - pixelX;
    const pixelHeight = pixelBottom - pixelY;
    if(pixelWidth <= 0 || pixelHeight <= 0) return true;
    let staging = this._stagingCanvas;
    if(!staging || staging.width !== pixelWidth || staging.height !== pixelHeight) {
      staging = ENV.createCanvas(pixelWidth, pixelHeight, {offscreen: true});
      this._stagingCanvas = staging;
    }
    const context = staging && staging.getContext('2d');
    if(!context) return false;
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    context.drawImage(this.source, pixelX, pixelY, pixelWidth, pixelHeight, 0, 0, pixelWidth, pixelHeight);
    try {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        pixelX,
        this.source.height - pixelBottom,
        singleChannel ? gl.RED : gl.RGBA,
        gl.UNSIGNED_BYTE,
        staging,
      );
      return true;
    } catch (error) {
      this.textureSubImage2D = false;
      return false;
    }
  }
}
