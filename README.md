# Factorio Achievement Restore

## Factorio Achievement Restore Readme

Factorio Achievement Restore is a tool created by 0x796935 based on the research/method of u/KimJonhUnsSon on [Reddit](https://www.reddit.com/r/factorio/comments/rlprxh/text_tutorial_for_reenabling_achievements_after/). This tool helps you restore achievements in Factorio after using console commands or mods.

Based on comments on [Reddit](https://www.reddit.com/r/factorio/comments/1gacff0/enabling_achievements_after_using_console_commands/) and binary analysis of the Factorio 2.0.x executable, the cheat-flag bytes and their context in the save file have been identified. The tool patches the relevant bytes in the compressed save data and recreates the save ZIP.

> **Tested against Factorio up to 2.0.x (Space Age).** Because the flag locations are derived from the compiled binary's struct layout, they may shift again in a future major update. If the tool reports no changes for a freshly cheated save, please open an issue.

### Requirements

- Latest Node.js (tested on v20.5.1)

### Installation and Usage

1. Clone the repository or download the source code.
2. Open a terminal/command prompt in the project directory.
3. Run `npm install` to install the required dependencies.
4. Run `npm start` to execute the tool.
5. Pick number of savegame and enjoy.
6. ([Check if Achievements are enabled](https://www.reddit.com/r/factorio/comments/qq77n5/comment/hjy9bgq/?utm_source=share&utm_medium=web2x&context=3))

![Screenshot](/screen_new.png)

### Known Limitations

- The tool supports saves disabled by `/c`, `/cheat`, and `/editor` when the corresponding command/editor marker is still present in a `level.dat` chunk.
- `/cheat` saves are detected using `cheat-will-disable-achievements` or `player-tried-using-cheat`; the confirmed `01 00 01` + 16-byte `FF` layout resets only the command/cheat flag and preserves the trailing byte.
- `/editor` saves are detected using the paired `editor-will-disable-achievements` and `player-tried-using-editor` markers (65 bytes apart) plus the surrounding editor record: two 0/1 state bytes, two 8-byte `FF` blocks, and the `50 46` record header. Large saves may place the same two flags before `01 07 FE 6E` and a 16-byte `FF` block; both flags are reset only in that exact structure. This remains stable when extra chat messages are present. Because Factorio's save layout is version-dependent, always verify the resulting `_changed.zip` in-game and keep the original backup.
- If the editor markers have scrolled out, one unique full editor record or one unique large-save achievement record in a `level.dat` chunk can still be used; ambiguous chunks are left untouched. If a save also used `/editor` but has no unique record, the tool reports that limitation and does not guess among similar byte sequences, because that can corrupt map data.
- If the marker has scrolled out of the current save chunks, load the save in-game, run any harmless `/c` command (e.g. `/c game.player.print("hi")`), save again, then re-run this tool.
- For controlled investigation only, the old editor-only global search can be enabled with `FACTORIO_ENABLE_LEGACY_GLOBAL_EDITOR_SEARCH=1`. It scans `FF FF 01 01 00` across all level data and may patch unrelated map bytes; run it only against a disposable copy of a save.

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "No cheat flag bytes found in file" | Flag pattern changed in this Factorio version, or save is already clean | Open an issue with your Factorio version |
| "No command/editor/cheat marker found" | Command/editor/cheat log scrolled out, or the save format changed | See workaround above or open an issue with the Factorio version |
| Achievements still disabled after tool reports success | The save uses an unsupported layout or another achievement restriction | Keep the original backup and open an issue with the Factorio version |
| Save corrupted after running tool | Older version of the tool — update to the latest commit | Pull latest and retry on a backup |

### License

This project is licensed under the GNU General Public License v3.0.

### Acknowledgments

- u/KimJonhUnsSon on Reddit for the original research and method
- [BeLikeBrett](https://github.com/BeLikeBrett) for binary analysis of Factorio 2.0.x identifying the exact flag struct offsets
- [rezarria](https://github.com/rezarria) for adding Linux/OSX support
- [alvarocastro](https://github.com/alvarocastro) for adding npm start script
- [pooreboy](https://github.com/pooreboy) for adding the Space Age update
- [hazel410](https://github.com/hazel410) for adding custom saves-path support
- [fatcrackle](https://github.com/fatcrackle) for fixing ZIP extraction on Node 22/24

### Disclaimer

This tool is not officially supported by the Factorio developers. Use it at your own risk. Always keep a backup of your original save before running this tool.
