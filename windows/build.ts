import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {buildSync} from 'esbuild';
import {bundleBridge} from './bundle.ts';

const out = 'build/windows';
mkdirSync(out, {recursive: true});
writeFileSync('build/bridge.cjs', bundleBridge());
copyFileSync('windows/index.html', out + '/index.html');
buildSync({
    entryPoints: ['windows/app.ts', 'windows/style.css'],
    outdir: out,
    bundle: true,
    minify: true,
    platform: 'browser',
    target: 'chrome110',
});
