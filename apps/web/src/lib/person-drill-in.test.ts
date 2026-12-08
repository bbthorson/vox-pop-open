// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parsePersonDrillIn } from './person-drill-in';

/** The drill-in params come off a link, so anything unexpected is the profile level. */
describe('parsePersonDrillIn', () => {
    const parse = (qs: string) => parsePersonDrillIn(new URLSearchParams(qs));

    it('reads the list and detail levels', () => {
        expect(parse('view=prompts')).toEqual({ view: 'prompts', theirPromptId: null });
        expect(parse('view=prompts&theirPromptId=p1')).toEqual({ view: 'prompts', theirPromptId: 'p1' });
    });

    it.each(['', 'view=replies', 'theirPromptId=p1', 'view=PROMPTS&theirPromptId=p1', 'promptId=p1'])(
        'treats %j as the profile level',
        (qs) => {
            expect(parse(qs)).toEqual({ view: null, theirPromptId: null });
        },
    );

    it('treats an empty prompt id as the list', () => {
        expect(parse('view=prompts&theirPromptId=')).toEqual({ view: 'prompts', theirPromptId: null });
    });
});
