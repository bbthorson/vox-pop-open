import { vi, describe, it, expect, beforeEach } from 'vitest';
vi.mock('server-only', () => ({}));

import { UserService } from './users';
import type { UserDependencies } from './users-dependencies';
import type { CoreServices } from '@vox-pop/core/services/core-services';
import { ConflictError } from 'shared/errors';

function makeMockDeps(overrides: Partial<UserDependencies> = {}): UserDependencies {
    return {
        resolveHandle: vi.fn().mockResolvedValue(null),
        findProfileByHandleField: vi.fn().mockResolvedValue(null),
        findProfileByUsernameField: vi.fn().mockResolvedValue(null),
        getProfileByUid: vi.fn().mockResolvedValue(null),
        getProfilesByIds: vi.fn().mockResolvedValue([]),
        getUserRecordByUid: vi.fn().mockResolvedValue(null),
        listAllHandles: vi.fn().mockResolvedValue([]),
        getPhoneNumbersForUids: vi.fn().mockResolvedValue(new Map()),
        ensureUserStub: vi.fn().mockResolvedValue(false),
        updateUserProfile: vi.fn().mockResolvedValue(undefined),
        now: vi.fn().mockReturnValue(new Date('2026-04-17T00:00:00Z')),
        ...overrides,
    };
}

/**
 * Minimal CoreServices mock — only populates fields UserService actually
 * touches. Cast through `unknown` so tests don't have to stub every contract.
 */
function makeMockServices() {
    const prompts = {
        getPromptRecord: vi.fn().mockResolvedValue(null),
        createPrompt: vi.fn().mockResolvedValue(undefined),
        getPromptsForUser: vi.fn(),
        getPromptsForOrgContext: vi.fn(),
    };
    return {
        services: { prompts } as unknown as CoreServices,
        prompts,
    };
}

describe('UserService', () => {
    let deps: UserDependencies;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let prompts: any;
    let userService: UserService;

    beforeEach(() => {
        deps = makeMockDeps();
        const mock = makeMockServices();
        prompts = mock.prompts;
        userService = new UserService(deps, mock.services);
    });

    describe('ensureUserExists', () => {
        it('creates a General Inbox prompt when the user stub is newly created', async () => {
            const uid = 'test-uid-sip';
            vi.mocked(deps.ensureUserStub).mockResolvedValue(true);

            await userService.ensureUserExists(uid);

            expect(deps.ensureUserStub).toHaveBeenCalledWith(uid);
            expect(prompts.getPromptRecord).toHaveBeenCalledWith(`inbox_${uid}`);
            expect(prompts.createPrompt).toHaveBeenCalledWith(expect.objectContaining({
                id: `inbox_${uid}`,
                title: 'General Inbox',
                status: 'archived',
                authorId: uid,
            }));
        });

        it('does not create a General Inbox prompt when the user already exists', async () => {
            const uid = 'existing-uid';
            vi.mocked(deps.ensureUserStub).mockResolvedValue(false);

            await userService.ensureUserExists(uid);

            expect(deps.ensureUserStub).toHaveBeenCalledWith(uid);
            expect(prompts.getPromptRecord).not.toHaveBeenCalled();
            expect(prompts.createPrompt).not.toHaveBeenCalled();
        });

        it('does not create a duplicate inbox when one already exists for a new stub', async () => {
            const uid = 'new-uid-with-existing-inbox';
            vi.mocked(deps.ensureUserStub).mockResolvedValue(true);
            prompts.getPromptRecord.mockResolvedValue({ id: `inbox_${uid}` });

            await userService.ensureUserExists(uid);

            expect(prompts.createPrompt).not.toHaveBeenCalled();
        });

        it('writes the user before the prompt (order invariant)', async () => {
            const calls: string[] = [];
            vi.mocked(deps.ensureUserStub).mockImplementation(async () => {
                calls.push('ensureUserStub');
                return true;
            });
            prompts.getPromptRecord.mockImplementation(async () => {
                calls.push('getPromptRecord');
                return null;
            });
            prompts.createPrompt.mockImplementation(async () => {
                calls.push('createPrompt');
            });

            await userService.ensureUserExists('uid-order-test');

            expect(calls).toEqual(['ensureUserStub', 'getPromptRecord', 'createPrompt']);
        });
    });

    describe('updateUserProfile', () => {
        it('lowercases the handle before delegating to deps', async () => {
            await userService.updateUserProfile('uid-1', { handle: 'CamelCaseHandle' });

            expect(deps.updateUserProfile).toHaveBeenCalledWith('uid-1', expect.objectContaining({
                handle: 'camelcasehandle',
            }));
        });

        it('surfaces ConflictError from the deps layer when a handle is already taken', async () => {
            vi.mocked(deps.updateUserProfile).mockRejectedValue(
                new ConflictError('Handle is already taken'),
            );

            await expect(
                userService.updateUserProfile('uid-1', { handle: 'taken' }),
            ).rejects.toBeInstanceOf(ConflictError);
        });
    });

    describe('getUserData', () => {
        it('preserves case on UID fallback — Firebase UIDs are case-sensitive', async () => {
            // Regression for the Phase 3.1 dashboard outage: `getPromptsForUser`
            // over HTTP hits `/api/v1/users/[handle]/prompts`, which passes the
            // raw UID to `getUserData`. If the fallback lowercases the UID,
            // the lookup 404s for any mixed-case Firebase Auth UID.
            const mixedCaseUid = 'sLhaGagvW5NEw6Vc4BMtdyuBlTb2';
            const matchingProfile = { id: mixedCaseUid, handle: null };
            vi.mocked(deps.resolveHandle).mockResolvedValue(null);
            vi.mocked(deps.findProfileByHandleField).mockResolvedValue(null);
            vi.mocked(deps.findProfileByUsernameField).mockResolvedValue(null);
            vi.mocked(deps.getProfileByUid).mockImplementation(async (uid: string) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                uid === mixedCaseUid ? (matchingProfile as any) : null,
            );

            const result = await userService.getUserData(mixedCaseUid);

            expect(deps.getProfileByUid).toHaveBeenCalledWith(mixedCaseUid);
            expect(result).toEqual(matchingProfile);
        });

        it('still lowercases the handle lookups', async () => {
            // Ensure the case-preservation fix doesn't regress handle-casing
            // behavior. `@Brad` and `@brad` must still resolve the same way.
            vi.mocked(deps.resolveHandle).mockResolvedValue('uid-from-handle');
            vi.mocked(deps.getProfileByUid).mockResolvedValue(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                { id: 'uid-from-handle', handle: 'brad' } as any,
            );

            await userService.getUserData('Brad');

            expect(deps.resolveHandle).toHaveBeenCalledWith('brad');
        });
    });

    describe('getUsersByIds', () => {
        it('returns profiles directly when private data is not requested', async () => {
            const profiles = [
                { id: 'u1', handle: 'alice' },
                { id: 'u2', handle: '' },
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ] as any;
            vi.mocked(deps.getProfilesByIds).mockResolvedValue(profiles);

            const result = await userService.getUsersByIds(['u1', 'u2']);

            expect(result).toEqual(profiles);
            expect(deps.getPhoneNumbersForUids).not.toHaveBeenCalled();
        });

        it('enriches lite users (no handle) with phone numbers when private data is requested', async () => {
            const profiles = [
                { id: 'u1', handle: 'alice', phoneNumber: undefined },
                { id: 'u2', handle: '', phoneNumber: undefined },
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ] as any;
            vi.mocked(deps.getProfilesByIds).mockResolvedValue(profiles);
            vi.mocked(deps.getPhoneNumbersForUids).mockResolvedValue(
                new Map([['u2', '+15551234567']]),
            );

            const result = await userService.getUsersByIds(['u1', 'u2'], { includePrivateData: true });

            expect(deps.getPhoneNumbersForUids).toHaveBeenCalledWith(['u2']);
            expect(result[0].phoneNumber).toBeUndefined();
            expect(result[1].phoneNumber).toBe('+15551234567');
        });
    });
});
