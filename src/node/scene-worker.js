import {ENV} from '@mesh.js/core';
import {requestAnimationFrame} from '../utils/animation-frame';
import Group from './group';
import Layer from './layer';
import ownerDocument from '../document';

const _offscreenLayerCount = Symbol('offscreenLayerCount');

function drawImage(layer, offscreenLayer) {
  const [left, top] = layer.renderOffset;
  const {width, height} = layer.getResolution();
  const displayRatio = layer.displayRatio;
  layer.renderer.drawImage(
    offscreenLayer.canvas,
    -left / displayRatio,
    -top / displayRatio,
    width / displayRatio,
    height / displayRatio,
  );
}

export default class WorkerScene extends Group {
  constructor(options = {}) {
    super();
    if(!options.container) {
      if(typeof ENV.Container === 'function') {
        options.container = new ENV.Container(options.width || 300, options.height || 150);
      } else {
        throw new Error('No container specified.');
      }
    }
    this.container = options.container;
    this.options = options;
    options.displayRatio = options.displayRatio || 1.0;
    options.mode = options.mode || 'static';
    options.left = 0;
    options.top = 0;
    options.autoResize = false;
    this[_offscreenLayerCount] = 0;
    this.setResolution(options);
  }

  get hasOffscreenCanvas() {
    return this[_offscreenLayerCount] > 0;
  }

  set displayRatio(value) {
    if(this.options.displayRatio !== value) {
      this.options.displayRatio = value;
      this.resize();
    }
  }

  get displayRatio() {
    return this.options.displayRatio;
  }

  set height(value) {
    if(this.options.height !== value) {
      this.options.height = value;
      this.resize();
    }
  }

  get height() {
    return this.options.height;
  }

  set mode(value) {
    this.options.mode = value;
  }

  get mode() {
    return this.options.mode;
  }

  set width(value) {
    if(this.options.width !== value) {
      this.options.width = value;
      this.resize();
    }
  }

  get width() {
    return this.options.width;
  }

  appendChild(layer) {
    if(!(layer instanceof Layer)) {
      throw new TypeError('WorkerScene only accepts Layer instances.');
    }
    const ret = super.appendChild(layer);
    if(layer.offscreen) this[_offscreenLayerCount]++;
    layer.setResolution(this.getResolution());
    return ret;
  }

  forceUpdate() {
    if(this.hasOffscreenCanvas && !this._requestID) {
      this._requestID = requestAnimationFrame(() => {
        delete this._requestID;
        this.render();
      });
    }
  }

  insertBefore(layer, ref) {
    if(!(layer instanceof Layer)) {
      throw new TypeError('WorkerScene only accepts Layer instances.');
    }
    const ret = super.insertBefore(layer, ref);
    if(layer.offscreen) this[_offscreenLayerCount]++;
    layer.setResolution(this.getResolution());
    return ret;
  }

  layer(id = 'default', options = {}) {
    options = Object.assign({}, this.options, options, {id});
    delete options.worker;
    const layers = this.orderedChildren;
    for(let i = 0; i < layers.length; i++) {
      if(layers[i].id === id) return layers[i];
    }
    const layer = new Layer(options);
    this.appendChild(layer);
    return layer;
  }

  removeChild(layer) {
    const ret = super.removeChild(layer);
    if(ret) {
      if(layer._prepareRenderFinished) layer._prepareRenderFinished();
      if(layer.offscreen) this[_offscreenLayerCount]--;
    }
    return ret;
  }

  render() {
    const layers = this.orderedChildren;
    let hostLayer = null;
    const offscreens = [];
    for(let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const hasOffscreens = offscreens.length > 0;
      if(!layer.offscreen) {
        if(!layer.autoRender) {
          if(hasOffscreens) offscreens.length = 0;
        } else {
          hostLayer = layer;
          if(hasOffscreens) {
            layer.renderer.clear();
            for(let j = 0; j < offscreens.length; j++) {
              const offscreenLayer = offscreens[j];
              offscreenLayer.render();
              drawImage(layer, offscreenLayer);
            }
            offscreens.length = 0;
            layer.render({clear: false});
          } else if(layer.prepareRender) {
            layer.render();
          }
        }
      } else if(hostLayer) {
        if(layer.prepareRender) layer.render();
        drawImage(hostLayer, layer);
      } else {
        offscreens.push(layer);
      }
    }
  }

  replaceChild(layer, ref) {
    if(!(layer instanceof Layer)) {
      throw new TypeError('WorkerScene only accepts Layer instances.');
    }
    const refWasOffscreen = ref.offscreen;
    const ret = super.replaceChild(layer, ref);
    if(refWasOffscreen) this[_offscreenLayerCount]--;
    if(layer.offscreen) this[_offscreenLayerCount]++;
    layer.setResolution(this.getResolution());
    return ret;
  }

  resize() {
    this.setResolution(this.options);
    this.dispatchEvent({type: 'resize'});
  }

  setResolution({width, height} = {}) {
    const container = this.container;
    if(width == null) width = container.width || 300;
    if(height == null) height = container.height || 150;
    this.options.width = width;
    this.options.height = height;
    const displayRatio = this.options.displayRatio || 1;
    super.setResolution({width: width * displayRatio, height: height * displayRatio});
  }

  snapshot({offscreen = true, layers} = {}) {
    const key = offscreen ? 'snapshotOffScreenCanvas' : 'snapshotCanvas';
    const {width, height} = this.getResolution();
    this[key] = this[key] || ENV.createCanvas(width, height, {offscreen});
    const context = this[key].getContext('2d');
    layers = layers || this.orderedChildren;
    this[key].width = width;
    this[key].height = height;
    for(let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if(!layer.options.ignoreSnapshot) {
        if(layer.render) layer.render();
        if(layer.canvas && layer.canvas !== layer) {
          context.drawImage(layer.canvas, 0, 0, width, height);
        }
      }
    }
    return this[key];
  }
}

ownerDocument.registerNode(WorkerScene, 'scene');
