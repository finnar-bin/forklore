# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Forklore — pantry, recipe, and calorie tracking, solo or shared with a household group. Vite + React + TypeScript SPA (no SSR), MUI v6, installable as a PWA, backed by Supabase (Postgres/Auth/RLS/Edge Functions) with a Dexie (IndexedDB) local-first offline layer. Deployed as a static SPA to Cloudflare Pages.

## Commands

```bash
npm install
npm run dev              # vite dev server, --mode dev (.env.dev)
npm run build             # tsc -b && vite build --mode prod
npm run build:dev         # tsc -b && vite build --mode dev
npm run preview           # preview a production build
npm run lint               # oxlint
npm run format              # prettier --write .
npm run format:check        # prettier --check .
npm run test:e2e            # playwright test (e2e/) — see e2e/README.md
npm run test:e2e:ui         # playwright test --ui
```

There is no unit/component test framework configured in this repo (no jest/vitest) — do not assume one exists. There is an e2e suite (`e2e/`, Playwright) — see `e2e/README.md` before adding to it, especially for why/how it mocks Supabase entirely rather than connecting to a real project (required by the "must not connect to databases" policy below). `tsc -b` (via the build scripts), `oxlint`, and `prettier --check` remain the baseline automated verification for any change; treat a clean run of all three (plus `npm run test:e2e` when you've touched a flow it covers) as the bar before considering a change done.

### Supabase (**never run these — see below**)

```bash
npm run supabase:push:dev|prod              # scripts/supabase-push.sh
npm run supabase:deploy-functions:dev|prod  # scripts/supabase-deploy-functions.sh
```

**Org policy: must not connect to databases.** Concretely, this means:

- Never run `supabase db push`, `supabase link`, or otherwise apply/execute migrations against dev or prod.
- Author migrations as new timestamped files under `supabase/migrations/` (see naming convention there) and Edge Function code under `supabase/functions/`, but leave them unpushed.
- Document every migration you add — and any manual verification it needs — as a new dated entry in `docs/pending-deviations.md`, following the existing entries' format (Deviation / Why / Not yet verified), and add the corresponding manual QA steps to `supabase/README.md`. This is the established pattern throughout this repo's history — every migration so far has been written, reviewed, and left for a human to push and verify against a live project.

## Architecture

The full living spec lives in `docs/` — read it before making non-trivial changes, since a lot of "why" here isn't derivable from the code alone:

- `docs/frontend-architecture.md` — stack rationale, project structure, Dexie schema, Zustand stores, offline sync/outbox design, logout behavior, navigation animation rules, photo handling.
- `docs/routes.md` — full route table and the reasoning behind personal-vs-group route duplication instead of a unified `:contextId` param.
- `docs/schema.md` — Postgres schema, RLS policy patterns, triggers, delete/cascade behavior.
- `docs/rpcs.md` — decision rule for RLS vs. Postgres RPC vs. Edge Function, and the current Phase 1 functions.
- `docs/mocks/design-system.md` — Everforest MUI theme, elevation/shadow system, component patterns, copy conventions.
- `docs/pending-deviations.md` — **append-only changelog of where the shipped code deviates from the docs above**, organized by ticket, each with Deviation/Why/Not yet verified. This is the actual source of truth for current behavior where it conflicts with the "spec" docs — always check here before assuming a doc above is still accurate.
- `docs/phase-1-tickets.md` — ticket breakdown (scope/out-of-scope/acceptance criteria) for Phase 1.
- `supabase/README.md` — per-ticket manual verification steps for a human to run against a live project (migrations to push, click-through QA).

### Ownership model — the recurring pattern

`ingredients`, `recipes`, and `log_entries` all share a nullable `group_id`: `null` means personal (scoped to `created_by`/`logged_by`), a value means it belongs to that group. There are no separate personal/group tables — the same component and query logic is parameterized by `groupId` (`undefined` on the personal route, a uuid on the `/groups/:groupId/...` route). `log_entries` additionally splits `group_id` (which log it displays on) from `logged_by` (who actually logged it) so a shared group log and per-user personal history can coexist.

### RLS vs. RPC vs. Edge Function

Plain single-table ownership-checked CRUD is handled by RLS, not an application server layer — see `rpcs.md`'s decision rule. Reach for a Postgres RPC only for multi-table writes that must be atomic (e.g. `copy_recipe`), and an Edge Function only when an external HTTP call or a secret that can't reach the browser is involved (e.g. `get-upload-url` for R2 presigned uploads).

### Offline-first sync

Every read goes through Dexie (`dexie-react-hooks`'s `useLiveQuery`); every write lands in Dexie immediately and is queued in an `outbox` table, drained to Supabase by a sync worker with exponential backoff, distinguishing transient errors (retry, eventually `waiting_for_connectivity`, auto re-armed on the browser `online` event) from permanent errors (surfaced immediately as `failed`, never retried). Conflicts resolve last-write-wins on `updated_at`. See `frontend-architecture.md` for the full flow and code sketch before touching `src/sync/`.

The pull is incremental (per-scope `updated_at` cursors in Dexie's `sync_meta`), so rows that are wrong or missing locally but older than the cursor never come back on their own. To force every device to do one full re-pull after a sync bug, bump `CURSOR_RESET_VERSION` (by 1) behind `resetCursorsOnce()` in `src/sync/pull.ts` (see "Forcing a full re-pull" in `frontend-architecture.md`). It's manual on purpose, not per release; only bump it when a release fixes a bug that leaves local data wrong.

### Photos

Compressed/converted to WebP client-side (`browser-image-compression`) before upload; stored in a public Cloudflare R2 bucket (not Supabase Storage), never processed server-side. The Edge Function only ever hands out a presigned upload URL — it never touches file bytes.

## Working in this repo

- Types that mirror a DB table or are shared across more than one feature/store/Dexie definition live in `src/types/`; both Dexie table interfaces and Supabase query types should import from there rather than redefining shape independently. Purely local types stay colocated as `ComponentName.types.ts`.
- Feature folders under `src/features/` are grouped by domain concept, not 1:1 with routes — a feature can span multiple routes plus non-route hooks/local state.
- When a requirement isn't covered by an existing doc/ticket, or a doc and the shipped code disagree, don't guess — check `docs/pending-deviations.md` first (it's usually already reconciled there), and if a real product/design decision is needed (not just a technical one), surface it rather than deciding unilaterally — see the "reverted" entry in `pending-deviations.md`'s meal-type section for the precedent.
- Any spec deviation you introduce should be recorded in `docs/pending-deviations.md` in the same Deviation/Why/Not yet verified format as existing entries, not left implicit in a commit message.
- For an entity with both a create dialog and a full detail/edit page (ingredients, recipes), the create dialog's form component (`IngredientForm.tsx`, `RecipeForm.tsx`) is create-only — it owns its own `DeferredPhotoUpload` and submits directly. The detail page (`IngredientDetail.tsx`, `RecipeDetail.tsx`) does **not** reuse that form component for editing; it inlines its own fields and stages them in local state (`savedX` baseline + a dirty-check), with the photo lifted out to its own row above an explicit "Save changes" button. Don't reach for the *Form component when adding edit-path UI to a detail page — inline it there instead, matching this existing split.
- Kcal-per-unit/per-gram rate math (`quantity > 0 ? kcal / quantity : 0`) has a shared helper, `src/lib/kcal.ts` (`kcalPerUnit` for the raw number, `formatKcalPerUnit` for the formatted display string) — use it instead of re-deriving the calc inline. Every rendered kcal value goes through `formatKcal` (thousands separators, up to two decimals, trailing zeros dropped — "3,600", "105.5") by explicit request (replacing the earlier fixed `.toFixed(2)`); keep new kcal displays consistent with that (excluding a form `TextField`'s own live-typed `value=`, which should never be forcibly reformatted).
- **Keep `e2e/` in sync with behavior changes.** If a change adds, removes, or alters a user-facing flow in an area `e2e/specs/` already covers (auth, onboarding, pantry/recipe/log CRUD, groups/invites, community pantry, offline sync), update the corresponding spec in the same change — a new field, button, or redirect that a spec asserts on will otherwise silently start failing (or worse, silently stop testing anything real) the next time someone runs `npm run test:e2e`. A genuinely new flow in one of those areas should get a new spec, not be left uncovered. If a change touches `src/lib/db.ts`'s Dexie schema, an RPC's params/shape, or adds a new Supabase table/RPC/Edge Function the app calls, check whether `e2e/mocks/mockBackend.ts` needs the matching update too (a new RPC case, a new table in `TABLES`, an `EMBEDS` entry for a new embedded-select query) — otherwise any spec that exercises it will hit the mock's 404 fallback instead of real behavior. Run `npm run test:e2e` before considering such a change done, per the Commands section above. Areas `e2e/README.md` lists as not yet covered (photo upload, progress/weight charts, the converter) don't need a spec added on their account alone, but don't let that grow into an excuse to skip coverage for a flow that clearly belongs in one of the already-covered areas.
- This repo now has a Prettier config (`.prettierrc.json`, deliberately empty — plain Prettier defaults: double quotes, 80-col lines, trailing commas, etc.), added specifically to resolve a recurring issue: some editor in this workflow was silently auto-reformatting a touched file to Prettier's defaults on save, and since the repo's committed style used to be single quotes/~100–110 col, that reformat looked like unrelated noise inflating a diff's line count 10x. That's no longer a bug to fight — an editor's default-Prettier auto-format now matches the repo's actual configured style, so let it happen rather than hand-reverting it. The bulk of the pre-existing codebase hasn't been mass-reformatted to match yet, though, so touching an old, not-yet-reformatted file can still produce a larger-than-expected diff on save — that's now expected reformatting-on-touch, not something to revert; run `npm run format` (or `npx prettier --write <file>`) if you want a touched file fully caught up rather than partially reformatted.
- Keep code comments succinct — one or two lines stating the non-obvious "why," not a multi-line wall of text. If a comment needs more than that to explain itself, that's a sign it belongs in `docs/pending-deviations.md` or the PR description instead.
