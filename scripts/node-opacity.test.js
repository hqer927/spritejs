const assert = require('assert').strict;
const Node = require('../src/node/node').default;
const Group = require('../src/node/group').default;

let reads = 0;
class CountedGroup extends Group {
  get opacity() {
    reads++;
    return super.opacity;
  }
}
class CountedNode extends Node {
  get opacity() {
    reads++;
    return super.opacity;
  }
}

// A real nested scene must visit each ancestor once per leaf. Counting getter
// visits catches repeated tree walks independently of machine speed.
[300, 400, 500].forEach((count) => {
  const groups = [1, 0.5, 0.75, 1, 0.5, 0.25].map(opacity => new CountedGroup({opacity}));
  for(let i = 1; i < groups.length; i++) groups[i - 1].appendChild(groups[i]);
  const leaves = Array.from({length: count}, () => new CountedNode({opacity: 0.5}));
  groups[groups.length - 1].append(...leaves);
  reads = 0;
  leaves.forEach(leaf => assert.equal(leaf.opacity, 0.0234375));
  assert.equal(reads, count * (groups.length + 1), `${count} leaves use one ancestor walk each`);

  // Parent changes, zero, reparenting and detaching must be visible immediately.
  groups[0].attr({opacity: 0});
  assert.equal(leaves[0].opacity, 0);
  groups[0].attr({opacity: 0.5});
  assert.equal(leaves[0].opacity, 0.01171875);
  const replacement = new CountedGroup({opacity: 0.25});
  replacement.appendChild(leaves[0]);
  assert.equal(leaves[0].opacity, 0.125);
  leaves[0].remove();
  assert.equal(leaves[0].opacity, 0.5);
  process.stdout.write(`PASS ${count} leaves: inherited opacity, bounded traversal and live hierarchy changes\n`);
});
