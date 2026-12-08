// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { jsonLd } from './json-ld';

describe('jsonLd', () => {
    it('serializes plain values like JSON.stringify', () => {
        const result = jsonLd({ name: 'Alice', age: 30 });
        expect(JSON.parse(result)).toEqual({ name: 'Alice', age: 30 });
    });

    it("escapes '<' to '\\u003c' to prevent </script> breakout", () => {
        const hostile = { bio: '</script><script>alert(1)</script>' };
        const result = jsonLd(hostile);

        // The literal characters '</script>' must not appear in the output.
        expect(result).not.toContain('</script>');
        expect(result).toContain('\\u003c/script');

        // Still valid JSON that round-trips to the original value.
        expect(JSON.parse(result)).toEqual(hostile);
    });

    it('escapes every `<` even in nested structures', () => {
        const data = {
            author: { name: 'A<B' },
            items: ['<one>', '<two>'],
        };
        const result = jsonLd(data);

        expect(result).not.toMatch(/[^\\u003]</);
        expect(JSON.parse(result)).toEqual(data);
    });
});
