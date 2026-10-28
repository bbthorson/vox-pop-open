-- ---------------------------------------------------------------------------
-- Clear avatar URLs that point at the deleted legacy Firebase Storage bucket.
-- ---------------------------------------------------------------------------
--
-- Avatars moved to R2 (`avatars.voxpop.audio`) in August 2026, and the old
-- `vox-pop-simple` bucket was deleted on 2026-10-28. A row still naming it
-- validates as a URL and renders nothing, and apps/web's CSP no longer allows
-- the host. NULL is what "no avatar" already means, so the UI falls back to
-- initials.
--
-- Both URL shapes Firebase served the bucket under are matched, and only for
-- that bucket: Antiphony's own legacy bucket (`antiphony-core…`) is not ours
-- to touch, and nothing here names it.

UPDATE users
SET avatar_url = NULL
WHERE avatar_url LIKE 'https://firebasestorage.googleapis.com/v0/b/vox-pop-simple.%'
   OR avatar_url LIKE 'https://storage.googleapis.com/vox-pop-simple.%';

UPDATE organizations
SET avatar_url = NULL
WHERE avatar_url LIKE 'https://firebasestorage.googleapis.com/v0/b/vox-pop-simple.%'
   OR avatar_url LIKE 'https://storage.googleapis.com/vox-pop-simple.%';
