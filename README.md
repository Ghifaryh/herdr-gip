# Estro layout backup

This repo is a copy of the Herdr Estro layout and the mods it uses, including the Board, left-sidebar Spaces and Changes tabs, and the unused Usage mods kept for later.

Herdr itself reads the live files from `~/.config/herdr-app`. This folder is the backup.

## Restore

Copy the layout and each mod folder back into the Herdr home, then switch to the layout:

```powershell
Copy-Item .\layouts\estro.json $env:USERPROFILE\.config\herdr-app\layouts\estro.json
Copy-Item .\mods\* $env:USERPROFILE\.config\herdr-app\mods\ -Recurse -Force
herdr-app do layout.switch --name estro
```

`workspace-chrome` and `workspace-status` come with Herdr, so they are not stored here. Cursor and DeepSeek logins are read on each machine at runtime and are not stored in this repo.

## Refresh the backup

After you change the live layout or mods, copy them here again and commit:

```powershell
.\sync.ps1
git add -A
git commit -m "Update Estro layout backup"
```
