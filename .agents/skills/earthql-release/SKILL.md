---
name: earthql-release
description: Prepare and push an EarthQL Desktop release in one request, including bilingual release notes, a version bump, a commit, and a matching Git tag. Use for combined requests such as "commit + bump version + release note + push" or "ออกเวอร์ชันใหม่" in the EarthQL repository.
---

# EarthQL Desktop release

Work from the EarthQL source repository. Read `AGENT.md`, the release steps in `RELEASING.md`, and the tag-triggered workflow at `.github/workflows/release-macos.yml`. Follow the user's requested scope. For a combined release request, finish the workflow below in one turn unless a concrete blocker requires input.

1. **Identify what ships.** Inspect staged, unstaged, and untracked changes and commits since the preceding desktop release tag. Use the pending changes covered by the request and preserve unrelated work. Follow the repo's `main` convention, check the remote branch, and check for local or remote tag collisions before creating the release commit.
2. **Write the in-app notes and bump the desktop version.** Add or update the target version in `apps/desktop/release-notes.json`. Keep earlier versions. Group matching Thai (`th`) and English (`en`) notes by `highlights`, `features`, `improvements`, and `fixes`. Omit empty groups and verify any existing draft against the changes selected for release. Use the requested stable version or the patch version suggested by the project script when the user asks for a bump without a number. Run `npm run version`, entering the target version and answering `n` at the commit prompt so the changes can be reviewed and committed together. Check the desktop package, workspace lockfile entry, and release-notes key agree.
3. **Validate the release.** Run `npm run typecheck`, `npm test`, `npm run build`, and a diff check. Follow `AGENT.md` for driver coverage when database behavior changes. If an integration test fails, distinguish regressions from existing failures when possible and report any skipped drivers and why.
4. **Commit, tag, and push the requested release.** Commit the release changes on `main` and create an annotated `vX.Y.Z` tag on that commit. When the user asks to push, push `main` and the one matching tag together, preferably with an atomic push. Verify that the remote branch and the tag's target both match the release commit. If a push fails, inspect the remote refs before retrying and preserve any existing remote branch or tag history.
5. **Report the actual result.** Include the version, commit, pushed refs, and check results. If available, link the Actions run for the exact tag and give its observed status. Wait through the build only when requested.

Publishing follows the workflow in the tagged commit. If it creates a draft, a tag push queues that workflow and manual publication requires the user's request. Change the workflow to auto-publish as Latest only when the user asks to enable that behavior. When publication is in scope, verify that the DMG, ZIP, and signed `earthql-update.json` are attached before treating the release as available in the updater.
