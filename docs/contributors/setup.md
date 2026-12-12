# Development Setup

Install **Git** and **Node.js (LTS)** with npm on your system. Node.js is required for development and building, not for the plugin at runtime.

## 1. Clone and Install

Fork the repository on GitHub, then clone your fork.

**Windows (PowerShell) / Linux (Terminal):**

```sh
git clone https://github.com/<your-username>/one-plugin.git
cd one-plugin

git remote add upstream https://github.com/Akkiraj1234/one-plugin.git

npm install
```

Create a topic branch for your changes:

```sh
git switch -c feature/my-change
```

## 2. Set Up a Test Vault

Create a dedicated Obsidian vault for development. Do not deploy development builds to your personal vault.

Example locations:

- **Windows:** `C:\Users\<you>\Documents\ObsidianTestVault`
- **Linux:** `/home/<you>/ObsidianTestVault`

## 3. Deploy the Plugin

From the repository root, run:

```sh
npm run deploy-test
```

On the first run, the script asks for your test vault path and creates a local `workflow.json` containing that path.

The plugin is deployed to:

```text
<vault>/.obsidian/plugins/oneplugin/
```

After deployment, enable or reload OnePlugin manually in Obsidian. The script does not launch or reload Obsidian.

## 4. Important Notes

- `workflow.json` contains machine-specific paths. Do not commit it.
- Build output is generated under `build/`. Do not edit or commit it.
- Keep development deployments separate from your personal vault.
