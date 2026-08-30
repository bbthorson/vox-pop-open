import path from 'node:path';
import { reactPreset } from '../../vitest-config/react';

export default reactPreset({
    resolve: {
        alias: {
            // `server-only` throws by design when imported outside an RSC
            // render; tests stub it out.
            'server-only': path.resolve(__dirname, './test/empty.ts'),
        },
    },
    test: {
        env: {
            // Required by ai.ts (VertexAI) at module load time.
            GCLOUD_PROJECT: 'vox-pop-simple',
        },
    },
});
