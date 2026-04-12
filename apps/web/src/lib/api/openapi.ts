import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

export const registry = new OpenAPIRegistry();

// Example Registration (can be moved to specific route files)
const PromptSchema = z.object({
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    audioUrl: z.string().url(),
    createdAt: z.string().datetime(),
    authorId: z.string(),
});

registry.register('Prompt', PromptSchema);

export function generateOpenApiSpec() {
    const generator = new OpenApiGeneratorV3(registry.definitions);

    return generator.generateDocument({
        openapi: '3.0.0',
        info: {
            version: '1.0.0',
            title: 'Vox Pop API',
            description: 'API for Vox Pop application',
        },
        servers: [{ url: '/api' }],
    });
}
