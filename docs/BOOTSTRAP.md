# Remote repository bootstrap

The connected GitHub app can create files, Issues, and PRs in an existing repository, but **cannot create a new repository** with the presently exposed actions. The owner must create the GitHub repository once.

## Option A (recommended): Create the repository, let ChatGPT populate it

1. Open `https://github.com/new?name=wivyn` while signed in as `Yeman-sker`.
2. Set repository to **Private** and initialize it with a **README** so GitHub creates the `main` branch. Do not add other starter files.
3. Confirm `https://github.com/Yeman-sker/wivyn` exists and tell ChatGPT that the repository has been created.
4. ChatGPT can then commit the prepared documentation and governance scaffold using the connected GitHub app and publish the first task from [Issue seed](ISSUE-SEED.md).
5. Verify the docs-check GitHub Action and hand the Issue URL to Codex.

If the GitHub app cannot access the new repository, grant the installation access to it from your GitHub application settings.

## Option B: Import the downloaded ZIP yourself into an empty repository

Create a **Private** GitHub repository without initializing it (no README, .gitignore, or license). Unzip the Wivyn scaffold locally and run:

```bash
cd wivyn
git init -b main
git add .
git commit -m "docs: bootstrap Wivyn governance and project structure"
git remote add origin https://github.com/Yeman-sker/wivyn.git
git push -u origin main
```

Then confirm the files under `https://github.com/Yeman-sker/wivyn`, run `node scripts/check-docs.mjs`, and ask ChatGPT to publish the first GitHub Issue.

## Option C: GitHub CLI (if installed and signed in)

```bash
cd wivyn
git init -b main
git add .
git commit -m "docs: bootstrap Wivyn governance and project structure"
gh repo create Yeman-sker/wivyn --private --source=. --remote=origin --push
```

Do not push secrets or local personal memory. Keep the project private until explicit review of public-facing documents and artifacts.