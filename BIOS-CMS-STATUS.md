# Bios CMS: shelved (December 2026)

This branch (`integration/bios-cms`) holds the Bios CMS work for
postplayhouse.com: letting company members submit their bios and headshots
on the site, and letting admins review and publish them without editing YAML
by hand. **The work is shelved.** It has not been merged to `master` and has
never been deployed to production.

## Why we stopped

When this work started, the ticketing system (`post-playhouse-ticketing`) did
not exist. That app is now live and can handle bios much more simply, since it
already has accounts, an admin area, and a database.

The likely future direction is:

- Manage bios (submission, review, approval, headshots) in the ticketing app.
- Have postplayhouse.com load approved bios from an API that the ticketing
  site answers only for the main site.

That API has **not** been built. This branch is kept as a reference and a
fallback, not as the plan of record.

## What was accomplished

The branch is 47 commits on top of `master` at `cbca388`. Its tip before
this note was `0a1a537`.

- **Submission:** bios are validated server-side and stored in Netlify Blobs.
  Original headshots go to Backblaze B2 through a server-side upload. The old
  endpoint that handed out B2 upload credentials now returns 410.
- **Storage isolation:** production uses the persistent `pending-bios` Blob
  store. Every non-production or test context uses a per-deploy store. Saves
  use compare-and-swap, so concurrent edits can't overwrite each other.
  Tests use a separate B2 bucket, Basecamp is disabled outside production, and
  cache purges are simulated outside production.
- **Admin review at `/admin/bios`:** lists pending bios with headshots served
  through an authenticated image proxy. Admins can edit submitted text and
  assign `groups`, then approve (Sharp resizes the headshot to an 800×800
  JPEG) or reject (with an optional reason and a Basecamp notification).
  The rejection modal traps keyboard focus.
- **Publishing:** "Done Approving" purges the cache tag and re-warms pages.
  The current season's `/who/2027` and `/program-bios` are server-rendered and
  merge approved bios into the YAML data. Older years stay prerendered.
- **Export:** `/api/admin/export-bios?year=` returns a deterministic ZIP with
  marker-preserving YAML and the optimized images, so approved bios can be
  committed back into the repository's YAML data.
- **Security review fixes:** XSS sanitization, mapping approvals to the right
  people by YAML marker, proxied approved headshots, cleanup of rejected and
  orphaned images, and atomic review transitions.

## State of the branch

Last recorded results on `0a1a537`:

- `pnpm run test:unit --run`: 51 files, 473 tests, all passing.
- `pnpm run check`: 0 errors, 0 warnings.
- `pnpm exec playwright test tests/admin-bios.test.ts --workers=1`: 6 of 6
  passing.

Known gaps, in order of importance:

1. **Commit `e954b5c` ("Temporarily enable bio submissions for preview") must
   be reverted before any release.** It turned submissions on for a preview.
2. **Not proven against real services.** B2, Blob races, Basecamp, and the
   Netlify cache purge were only exercised with mocks. A Netlify draft deploy
   exists at
   `https://6a9b0ee4c1a7e032a5337e44--postplayhouse-main-site.netlify.app`,
   but it predates the review fixes and does not reflect this tip.
3. **Orphan edge case:** if the Blob save fails and the cleanup delete in B2
   also fails, an image can be left in B2. The endpoint returns 500 and logs it.
4. **Suites not fully green:** the full Playwright suite fails on missing
   historical images and some stale tests, and `pnpm lint` fails on about 45
   files that already had formatting problems on `master`.
5. **Deferred scope:** admin editing of `positions`, `lobby_display`, and
   `sort_group`.
6. The branch upgrades `@sveltejs/adapter-netlify` to v6 and uses a single
   modern Netlify server function. Re-check this against `master` before
   merging, since `master` may have moved on.

## How to pick it back up

1. Decide first whether bios should live here or in the ticketing app. If the
   ticketing app owns them, this branch is mostly useful as a reference for
   the review flow, image processing, export format, and how the current
   season's pages are server-rendered and cache-purged. Only the
   postplayhouse.com side of the API (fetching approved bios and merging them
   into the current season's pages) would need to be rebuilt here.
2. To continue this branch instead, rebase `integration/bios-cms` onto the
   current `master`, revert `e954b5c`, and resolve conflicts (expect them in
   `package.json`, `pnpm-lock.yaml`, `netlify.toml`, and `svelte.config.js`).
3. Set up the environment with `pnpm env:check` (Varlock, `.env.schema`). It
   needs `ADMIN_PASSPHRASE_POSITIONS`, `INDIVIDUAL_PASSPHRASES_LIST`, the test
   B2 bucket, and the Netlify variables. See `docs/environment-variables.md`.
4. Run the checks above. For a full build or the full Playwright suite, run
   `pnpm images:historical:restore` first (`pnpm images:historical:doctor`
   explains what is missing).
5. Deploy a Netlify draft from the new tip and test submission, approval,
   rejection, purge, and export against real B2, Blobs, and Basecamp before
   any production release.

Related branches on origin, kept for history:

- `bios-in-cms`: the original 12-commit implementation, before it was
  rebased onto `master` and continued here.
- `review/bios-cms-608d932-marker`: a review position marker from the
  preview phase.

The Beads epic is `postplayhouse.com-wb6` (Bio Submission & Approval System).
