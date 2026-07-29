const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', 'esm');
const injected = 'require("gl-matrix").glMatrix.setMatrixArrayType(Array);';
const replacement = "import {glMatrix} from 'gl-matrix';\nglMatrix.setMatrixArrayType(Array);";

function rewrite(directory) {
  for(const name of fs.readdirSync(directory)) {
    const file = path.join(directory, name);
    const stat = fs.statSync(file);
    if(stat.isDirectory()) {
      rewrite(file);
    } else if(file.endsWith('.js')) {
      const source = fs.readFileSync(file, 'utf8');
      if(source.includes(injected)) {
        fs.writeFileSync(file, source.replace(injected, replacement));
      }
    }
  }
}

rewrite(root);
