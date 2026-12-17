const assert = require('assert').strict;
const {ENV, parseFont} = require('@mesh.js/core');
const Label = require('../src/node/label').default;

// Use the actual mesh text rasterizer, including its second font assignment
// after the texture resize. No document or native canvas is required.
async function check() {
  const createCanvas = ENV.createCanvas;
  ENV.createCanvas = () => {
    const calls = [];
    const canvas = {calls};
    const context = {
      canvas,
      save() {},
      restore() {},
      measureText() {
        calls.push(this.font);
        return {width: 100};
      },
      fillText() {
        calls.push(this.font);
      },
    };
    canvas.getContext = () => context;
    return canvas;
  };
  try {
    const cases = [
      ['Noto Sans SC', '"Noto Sans SC"'],
      ['"Noto Sans SC"', '"Noto Sans SC"'],
      ['Helvetica,Arial,sans-serif', 'Helvetica,Arial,sans-serif'],
      ['Missing Face, Noto Sans SC, sans-serif', '"Missing Face","Noto Sans SC",sans-serif'],
      ['Arial, PingFang SC, 思源黑体, system-ui', 'Arial,"PingFang SC",思源黑体,system-ui'],
      ["'Example,Serif', Open Sans, serif", "'Example,Serif',\"Open Sans\",serif"],
    ];
    await Promise.all(cases.map(async ([family, expected]) => {
      const label = new Label({text: 'asdadsadasd', fontSize: 64, fontFamily: family});
      const {image: {calls}} = await label.textImageReady;
      assert.equal(label.attributes.fontFamily, family);
      assert.equal(calls.length, 2);
      assert.equal(parseFont(calls[0]).family, expected);
      assert.ok(calls[1].endsWith(` ${expected}`), calls[1]);
    }));
    const label = new Label({text: 'abc', font: 'italic bold 16px/24px Noto Sans SC, sans-serif'});
    await label.textImageReady;
    assert.equal(label.attributes.fontFamily, '"Noto Sans SC",sans-serif');
    assert.equal(label.attributes.lineHeight, 24);
    assert.equal(label.attributes.fontStyle, 'italic');
    assert.equal(label.attributes.fontWeight, 'bold');
  } finally {
    ENV.createCanvas = createCanvas;
  }
}

check().then(() => {
  process.stdout.write('PASS Label font families survive mesh measurement and painting\n');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
