// Preload for the fixture suite. Never allow a mock to fall through to live delivery.
const net = require('node:net');
const offline = () => { throw new Error('Network disabled during the offline News69 suite'); };
net.Socket.prototype.connect = offline;
globalThis.fetch = offline;
