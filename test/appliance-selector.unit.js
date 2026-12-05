const assert = require('assert');
const Group = require('../src/node/group').default;
const {compile, isMatched} = require('../src/selector');

const root = new Group();
const layer = new Group({id: 'layer', className: 'layer'});
const first = new Group({name: 'shape++1', className: 'stroke'});
const second = new Group({name: 'shape++2', className: 'stroke'});
const third = new Group({name: 'shape++3', className: 'selection'});

root.append(layer);
layer.append(first, second, third);

assert.strictEqual(root.getElementById('layer'), layer);
assert.deepStrictEqual(root.getElementsByName('shape++2'), [second]);
assert.deepStrictEqual(root.getElementsByClassName('stroke'), [first, second]);
assert.deepStrictEqual(root.querySelectorAll('group.layer > group.stroke'), [first, second]);
assert.strictEqual(root.querySelector('.stroke + .selection'), third);
assert.deepStrictEqual(root.querySelectorAll('group:has(> .stroke)'), [layer]);
assert.strictEqual(root.querySelector('group:has(> .selection)'), layer);
assert.strictEqual(isMatched(layer, 'group:has(> .stroke)'), true);
assert.strictEqual(isMatched(third, 'group:has(> .stroke)'), false);
assert.deepStrictEqual(layer.querySelectorAll(':nth-child(2n + 1)'), [first, third]);
assert.deepStrictEqual(layer.querySelectorAll(':nth-last-child(2)'), [second]);
assert.strictEqual(isMatched(second, 'group.stroke:nth-of-type(2)'), true);
assert.strictEqual(isMatched(third, 'group.stroke:nth-of-type(2)'), false);

const selected = compile('[name="shape++2"]');
assert.strictEqual(selected(second), true);
second.remove();
assert.deepStrictEqual(root.getElementsByName('shape++2'), []);
assert.strictEqual(layer.querySelector(':nth-child(2)'), third);
assert.strictEqual(layer.querySelector('[name="missing"]'), null);
console.log('SpriteJS appliance selector regression passed');
