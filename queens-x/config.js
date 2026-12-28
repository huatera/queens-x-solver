'use strict';
const path = require('node:path');
const debugPort = Number(process.env.QUEENS_X_DEBUG_PORT || 9223);
if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) throw Error('Invalid Queens X port');

module.exports = {
  get asarPath() {
    const archive = process.env.QUEENS_X_ASAR;
    if (!archive || !path.isAbsolute(archive)) {
      throw Error('Set QUEENS_X_ASAR to the absolute path of your Queens X V1.20 resources/app.asar.');
    }
    return path.normalize(archive);
  },
  get appDir() { return path.dirname(path.dirname(this.asarPath)); },
  upstreamDir: path.join(__dirname, 'upstream'),
  dataDir: path.join(__dirname, 'data'),
  debugPort,
};
