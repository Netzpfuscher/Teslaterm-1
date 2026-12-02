// Writes the VMS upload frames Teslaterm would send for a test map into a file for test_render.
// Usage: node ud3synth/test/make_packets.js <template index> <out file>
const {buildVMSMessages} = require('../../js/common/vms/VMSWireFormat.js');
const {TEMPLATES, makeDefaultOptions} = require('../../js/common/vms/VMSTemplates.js');
const fs = require('fs');
const template = TEMPLATES[Number(process.argv[2])];
const blocks = template.make(1, 0, 0);
const programs = [{name: template.name, maps: [{options: makeDefaultOptions(), startBlock: 1, blocks}]}];
const parts = [];
for (const message of buildVMSMessages(programs)) {
    parts.push(Buffer.from([message.length & 0xff, message.length >> 8]), message);
}
fs.writeFileSync(process.argv[3], Buffer.concat(parts));
console.log(`${template.name}: ${blocks.length} blocks, ${parts.length / 2} frames`);
