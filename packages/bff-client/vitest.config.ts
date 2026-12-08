import path from 'node:path';
import { nodePreset } from '../../vitest-config/node';

export default nodePreset({
    resolve: {
        alias: {
            // `server-only` throws by design when imported outside an RSC
            // render; tests stub it out.
            'server-only': path.resolve(__dirname, './test/empty.ts'),
        },
    },
});
