import {buildSync} from 'esbuild';

// launch.sh reads one line, then leaves the pipe open for control messages.
export function bundleBridge(): string {
    const result = buildSync({
        entryPoints: ['windows/start.ts'],
        bundle: true,
        platform: 'node',
        minify: true,
        supported: {'template-literal': false},
        write: false,
    });
    const script = result.outputFiles[0]?.text.trim();
    if (script === undefined || script.includes('\n')) {
        throw new Error('Expected a single-line WSL bridge');
    }
    return script;
}
