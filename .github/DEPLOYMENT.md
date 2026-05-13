# Deployment

The demo app at [`apps/demo`](../apps/demo) deploys to Vercel via GitHub Actions.

- **Pull requests** → preview deploy, URL commented on the PR
- **Push to `main`** → production deploy

GitHub Actions is the **sole deployer**. Vercel's Git integration must be **off** to avoid double-deploys.

## One-time setup

### 1. Create the Vercel project

From your machine (one time):

```bash
cd apps/demo
npx vercel link
```

When prompted:

- **Set up and deploy?** → `n` (we just want to link, not deploy yet)
- **Scope** → your team/personal scope
- **Link to existing project?** → `n` to create new (or `y` if you've made one)
- **Project name** → e.g. `celscript-demo`
- **Directory** → `./` (we are already inside `apps/demo`)

This creates `.vercel/project.json` locally — **do not commit it** (already covered by `.gitignore`).

### 2. Disable Vercel's Git integration

In the Vercel dashboard → **Project Settings → Git**:

- **Connected Git Repository** → Disconnect (or leave connected but **disable all auto-deploys**)
- Specifically uncheck/disable: production deploys, preview deploys, and comments

This guarantees GitHub Actions is the only thing deploying.

### 3. Confirm the project settings

In the Vercel dashboard → **Project Settings → General**:

- **Framework Preset** → Next.js (auto-detected)
- **Root Directory** → `apps/demo`
- **Build & Development Settings** → leave defaults; [`apps/demo/vercel.json`](../apps/demo/vercel.json) overrides them with the monorepo-aware commands

### 4. Add the three GitHub repo secrets

Get the values:

```bash
# Token: https://vercel.com/account/tokens (create a token scoped to this project)
# Org ID + Project ID: read them from the local .vercel/project.json after vercel link
cat apps/demo/.vercel/project.json
```

Then in GitHub → **Settings → Secrets and variables → Actions → New repository secret**, add:

| Secret name         | Source                                         |
| ------------------- | ---------------------------------------------- |
| `VERCEL_TOKEN`      | Vercel account tokens page                     |
| `VERCEL_ORG_ID`     | `orgId` field in `apps/demo/.vercel/project.json`     |
| `VERCEL_PROJECT_ID` | `projectId` field in `apps/demo/.vercel/project.json` |

### 5. (Optional) Create GitHub Environments

The deploy workflow references `production` and `preview` environments. GitHub creates them automatically on first use, but you can pre-create them under **Settings → Environments** to add protection rules (e.g. require approval for production deploys).

## Verifying

1. Open a PR → the **Deploy (Vercel)** workflow runs, posts a comment with the preview URL.
2. Merge to `main` → the workflow runs again, deploys to production.

## How the build is configured

Vercel runs from `apps/demo` (project root). The build is delegated up to the workspace root via [`apps/demo/vercel.json`](../apps/demo/vercel.json):

- **Install:** `cd ../.. && pnpm install --frozen-lockfile`
- **Build:** `cd ../.. && pnpm turbo run build --filter=@celscript/demo...`
- **Output:** `.next` (default for Next.js)

The `--filter=@celscript/demo...` syntax tells Turbo to build the demo and all of its workspace dependencies (`@celscript/core`, `@celscript/compiler`, `@celscript/analyzer`).

## Troubleshooting

- **`Error: No existing credentials found`** during `vercel pull` → `VERCEL_TOKEN` secret is missing or invalid.
- **`Error: Project not found`** → `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID` don't match the linked project.
- **Build fails with workspace-not-found** → the install step ran in the wrong directory; check that `working-directory: apps/demo` is set on the vercel steps in [`deploy.yml`](workflows/deploy.yml).
- **Double deploys on PR** → Vercel's Git integration is still active; see step 2 above.
