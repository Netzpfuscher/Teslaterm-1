/*
 * Runs electron-builder with Electron's own Node.js. The installed electron-builder needs a newer Node than some
 * systems have (it require()s ES modules, Node >= 22.12); Electron always brings one.
 *
 * Usage: node scripts/electron-builder.js <electron-builder arguments>
 */
const {spawn} = require('child_process');
const path = require('path');

if (!process.versions.electron) {
    // Started with the system's Node: start again with Electron in Node mode
    const electron = require('electron');
    const child = spawn(electron, [__filename, ...process.argv.slice(2)], {
        env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
        stdio: 'inherit',
    });
    child.on('exit', (code) => process.exit(code ?? 1));
} else {
    // electron-builder's argument parser skips one less argument in a "bundled" Electron app
    process.defaultApp = true;
    // Electron's fs treats .asar files as folders; the packager has to see them as files
    process.noAsar = true;
    require(path.resolve(__dirname, '..', 'node_modules', 'electron-builder', 'cli.js'));
}
