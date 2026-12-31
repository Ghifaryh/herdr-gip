# Estro layout backup

This repo is a copy of the Herdr Estro layout and the mods it uses, including the Board, Usage panel, and status-bar AI Usage chip.

Herdr itself reads the live files from `~/.config/herdr-app`. This folder is the backup.

## Restore

Copy the layout and each mod folder back into the Herdr home, then switch to the layout:

```powershell
Copy-Item .\layouts\estro.json $env:USERPROFILE\.config\herdr-app\layouts\estro.json
Copy-Item .\mods\* $env:USERPROFILE\.config\herdr-app\mods\ -Recurse -Force
herdr-app do layout.switch --name estro
```

`workspace-chrome` comes with Herdr, so it is not stored here. The status bar uses the personal `estro-status` mod. Cursor and DeepSeek logins are read on each machine at runtime and are not stored in this repo.

## Refresh the backup

After you change the live layout or mods, copy them here again and commit:

```powershell
.\sync.ps1
git add -A
git commit -m "Update Estro layout backup"
```
