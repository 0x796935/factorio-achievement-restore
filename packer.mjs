//  import FileReader
import pako from './pako.js';
import fs from 'fs';
import { createInterface } from 'readline';
import yauzl from 'yauzl'
import archiver from 'archiver'
import path from 'path';
import { fileURLToPath } from 'url';

const COMMAND_RAN_MARKER = Buffer.from('command-ran', 'ascii');
const EDITOR_MARKERS = [
  Buffer.from('editor-will-disable-achievements', 'ascii'),
  Buffer.from('player-tried-using-editor', 'ascii'),
];
const EDITOR_WILL_MARKER = EDITOR_MARKERS[0];
const EDITOR_TRIED_MARKER = EDITOR_MARKERS[1];
const CHEAT_MARKERS = [
  Buffer.from('cheat-will-disable-achievements', 'ascii'),
  Buffer.from('player-tried-using-cheat', 'ascii'),
];
const LEGACY_EDITOR_PATTERN = Buffer.from([0xFF, 0xFF, 0x01, 0x01, 0x00]);
const EIGHT_FF = Buffer.alloc(8, 0xFF);
const SIXTEEN_FF = Buffer.alloc(16, 0xFF);
const CHEAT_FLAG_LAYOUTS = [
  {
    pattern: Buffer.concat([Buffer.from([0x01, 0x01, 0x01]), SIXTEEN_FF]),
    flags: [
      { offset: 0, label: 'command/cheat' },
      { offset: 1, label: 'editor' },
    ],
  },
  {
    pattern: Buffer.concat([Buffer.from([0x01, 0x00, 0x01]), SIXTEEN_FF]),
    flags: [{ offset: 0, label: 'command/cheat' }],
  },
];
const EDITOR_SEARCH_WINDOW = 64 * 1024;

function findAllIndexes(buffer, pattern) {
  const indexes = [];
  let offset = -1;

  while ((offset = buffer.indexOf(pattern, offset + 1)) !== -1) {
    indexes.push(offset);
  }

  return indexes;
}

function findLastIndexBefore(buffer, pattern, before, start = 0) {
  let lastIndex = -1;
  let offset = buffer.indexOf(pattern, start);

  while (offset !== -1 && offset < before) {
    lastIndex = offset;
    offset = buffer.indexOf(pattern, offset + 1);
  }

  return lastIndex;
}

function patchFlag(buffer, offset, label, changes) {
  if (offset < 0 || offset >= buffer.length || buffer[offset] !== 0x01) {
    return false;
  }

  buffer[offset] = 0x00;
  changes.push({ offset, label });
  return true;
}

function isByteFlag(value) {
  return value === 0x00 || value === 0x01;
}

function isEditorEventLayout(buffer, flagOffset) {
  if (
    flagOffset < 0 ||
    flagOffset + 28 > buffer.length ||
    !isByteFlag(buffer[flagOffset]) ||
    !isByteFlag(buffer[flagOffset + 1]) ||
    !buffer.subarray(flagOffset + 2, flagOffset + 10).equals(EIGHT_FF) ||
    !buffer.subarray(flagOffset + 12, flagOffset + 18).every(value => value === 0x00) ||
    !buffer.subarray(flagOffset + 18, flagOffset + 26).equals(EIGHT_FF) ||
    buffer[flagOffset + 26] !== 0x50 ||
    buffer[flagOffset + 27] !== 0x46
  ) {
    return false;
  }

  return true;
}

function findEditorLayoutOffsets(buffer, start = 0, before = buffer.length) {
  const offsets = [];

  for (const ffOffset of findAllIndexes(buffer, EIGHT_FF)) {
    const candidateOffset = ffOffset - 2;
    if (candidateOffset < start || candidateOffset >= before) {
      continue;
    }
    if (isEditorEventLayout(buffer, candidateOffset) && !offsets.includes(candidateOffset)) {
      offsets.push(candidateOffset);
    }
  }

  return offsets;
}

function findEditorFlagAnchors(buffer) {
  const anchors = [];
  const structuralOffsets = findEditorLayoutOffsets(buffer);
  const editorMarkerOffsets = EDITOR_MARKERS.flatMap(marker => findAllIndexes(buffer, marker));

  for (const willOffset of findAllIndexes(buffer, EDITOR_WILL_MARKER)) {
    const triedOffset = willOffset + 65;
    if (!buffer.subarray(triedOffset, triedOffset + EDITOR_TRIED_MARKER.length).equals(EDITOR_TRIED_MARKER)) {
      continue;
    }

    const searchStart = Math.max(0, willOffset - EDITOR_SEARCH_WINDOW);
    const candidates = structuralOffsets.filter(offset => offset >= searchStart && offset < willOffset);
    const flagOffset = candidates.at(-1) ?? -1;

    if (flagOffset !== -1) {
      anchors.push({ flagOffset, willOffset, triedOffset, source: 'editor marker' });
    }
  }

  // If both text markers have scrolled out, accept one and only one complete
  // editor record in this level.dat. Multiple records are ambiguous map data.
  if (anchors.length === 0 && editorMarkerOffsets.length === 0 && structuralOffsets.length === 1) {
    anchors.push({ flagOffset: structuralOffsets[0], source: 'unique editor structure' });
  }

  return anchors;
}

function patchLargeAchievementFlags(buffer, ffOffset, changes) {
  if (
    ffOffset < 11 ||
    !isByteFlag(buffer[ffOffset - 11]) ||
    !isByteFlag(buffer[ffOffset - 10]) ||
    buffer[ffOffset - 9] !== 0x01 ||
    buffer[ffOffset - 8] !== 0x07 ||
    buffer[ffOffset - 7] !== 0xFE ||
    buffer[ffOffset - 6] !== 0x6E ||
    !buffer.subarray(ffOffset - 5, ffOffset).every(value => value === 0x00)
  ) {
    return false;
  }

  patchFlag(buffer, ffOffset - 11, 'command/cheat', changes);
  patchFlag(buffer, ffOffset - 10, 'editor', changes);
  return true;
}

function findLargeAchievementLayoutOffsets(buffer) {
  const offsets = [];

  for (const ffOffset of findAllIndexes(buffer, SIXTEEN_FF)) {
    if (ffOffset < 11 || offsets.includes(ffOffset)) {
      continue;
    }

    const probe = [];
    for (let i = ffOffset - 11; i < ffOffset; i++) {
      probe.push(buffer[i]);
    }

    const looksLikeLayout =
      isByteFlag(probe[0]) &&
      isByteFlag(probe[1]) &&
      probe[2] === 0x01 &&
      probe[3] === 0x07 &&
      probe[4] === 0xFE &&
      probe[5] === 0x6E &&
      probe.slice(6).every(value => value === 0x00);

    if (looksLikeLayout) {
      offsets.push(ffOffset);
    }
  }

  return offsets;
}

// Patch achievement-disable flags in an inflated level.dat payload.
// Editor flags require either the editor event markers or a unique full editor
// record; command flags remain anchored to command-ran markers.
function patchAchievementFlags(input, { allowLegacyGlobalEditorSearch = false } = {}) {
  const buffer = Buffer.from(input);
  const changes = [];
  const commandMarkerOffsets = findAllIndexes(buffer, COMMAND_RAN_MARKER);
  const editorMarkerOffsets = EDITOR_MARKERS.flatMap(marker => findAllIndexes(buffer, marker));
  const cheatMarkerOffsets = CHEAT_MARKERS.flatMap(marker => findAllIndexes(buffer, marker));
  const editorFlagAnchors = findEditorFlagAnchors(buffer);
  const largeAchievementLayoutOffsets = findLargeAchievementLayoutOffsets(buffer);

  for (const markerOffset of commandMarkerOffsets) {
    const ffOffset = findLastIndexBefore(buffer, SIXTEEN_FF, markerOffset);
    if (ffOffset >= 11) {
      if (!patchLargeAchievementFlags(buffer, ffOffset, changes)) {
        patchFlag(buffer, ffOffset - 11, 'command/cheat', changes);
      }
    }

  }

  // Long-lived saves may retain the large achievement record after its text
  // markers have scrolled out. Use it only when this level.dat has one exact
  // candidate, otherwise unrelated map data would be indistinguishable.
  if (commandMarkerOffsets.length === 0 && largeAchievementLayoutOffsets.length === 1) {
    patchLargeAchievementFlags(buffer, largeAchievementLayoutOffsets[0], changes);
  }

  for (const markerOffset of cheatMarkerOffsets) {
    const searchStart = Math.max(0, markerOffset - EDITOR_SEARCH_WINDOW);
    let matchingLayout = null;
    let matchingOffset = -1;

    for (const layout of CHEAT_FLAG_LAYOUTS) {
      const offset = findLastIndexBefore(buffer, layout.pattern, markerOffset, searchStart);
      if (offset > matchingOffset) {
        matchingLayout = layout;
        matchingOffset = offset;
      }
    }

    if (matchingLayout !== null) {
      for (const flag of matchingLayout.flags) {
        patchFlag(buffer, matchingOffset + flag.offset, flag.label, changes);
      }
    }
  }

  if (allowLegacyGlobalEditorSearch) {
    for (const offset of findAllIndexes(buffer, LEGACY_EDITOR_PATTERN)) {
      patchFlag(buffer, offset + 3, 'legacy global editor', changes);
    }
  }

  for (const anchor of editorFlagAnchors) {
    patchFlag(buffer, anchor.flagOffset, 'editor', changes);
  }

  return {
    buffer,
    changes,
    foundCommandMarker: commandMarkerOffsets.length > 0,
    foundEditorMarker: editorMarkerOffsets.length > 0,
    foundCheatMarker: cheatMarkerOffsets.length > 0,
    foundUniqueEditorStructure: editorFlagAnchors.some(anchor => anchor.source === 'unique editor structure'),
    foundUniqueLargeAchievementStructure: commandMarkerOffsets.length === 0 && largeAchievementLayoutOffsets.length === 1,
  };
}

// Unzip a Factorio save (`zipPath`) into `destDir`, writing every entry to disk.
function extractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        const outPath = path.join(destDir, entry.fileName);
        if (entry.fileName.endsWith('/')) { fs.mkdirSync(outPath, { recursive: true }); return zip.readEntry(); }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const stored = entry.compressionMethod === 0;
        zip.openReadStream(entry, stored ? {} : { decompress: false }, (e, rs) => {
          if (e) return reject(e);
          const parts = [];
          rs.on('data', (c) => parts.push(c));
          rs.on('end', () => {
            const raw = Buffer.concat(parts);
            fs.writeFileSync(outPath, stored ? raw : Buffer.from(pako.inflateRaw(raw)));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

// Thanks to u/KimJonhUnsSon which posted a solution for this on reddit
// https://www.reddit.com/r/factorio/comments/rlprxh/text_tutorial_for_reenabling_achievements_after/
// ========================
// Made by u/LagKnowsWhy on reddit
// @yi5 on discord
// https://github.com/0x796935
// ========================

function zipFolder(sourceFolder, targetZip) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(targetZip);
    const archive = archiver('zip');

    output.on('close', () => {
      resolve();
    });

    archive.on('error', (err) => {
      reject(err);
    });

    archive.pipe(output);
    archive.directory(sourceFolder, false);
    archive.finalize();
  });
}

// let user pick a savegame from %appdata%/Factorio/saves/*.zip
async function main() {
  if (process.env.FACTORIO_ENABLE_LEGACY_GLOBAL_EDITOR_SEARCH === '1') {
    console.log('[!] Experimental editor-only global search is enabled. Use a disposable copy of the save.')
  }

  let gamePath = '';
  let savesPath = '';
  switch(process.platform) {
    case 'linux':
      gamePath = path.join(process.env.HOME, '.factorio');
      savesPath = path.join(gamePath, 'saves');
      break;
    case 'win32':
      gamePath = path.join(process.env.APPDATA, 'Factorio');
      savesPath = path.join(gamePath, 'saves');
      break;
    case 'darwin':
      gamePath = path.join(process.env.HOME, 'Library', 'Application Support', 'factorio');
      savesPath = path.join(gamePath, 'saves');
      break;
  }
  
  var savegames;
  try
  {
    // if save location supported from the switch statement
    savegames = fs.readdirSync(savesPath);
    savegames = savegames.filter(file => file.toLowerCase().endsWith('.zip'));
  }
  catch(e)
  {
    // if save location not supported from switch statement
    var customPath = await getCustomPath();
    console.log('');
    savesPath = customPath;
    savegames = fs.readdirSync(savesPath);
    savegames = savegames.filter(file => file.toLowerCase().endsWith('.zip'));
  }

  console.log('Pick a savegame to unpack:');
  for (let i = 0; i < savegames.length; i++) {
    console.log(`${i}:\t${savegames[i]}`);
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout
  });

  await readline.question(`Enter a number: `, async (number) => {
    readline.close();
    if(isNaN(number)) {
      console.log('Not a number');
      process.exit(1);
    }
    if(number < 0 || number >= savegames.length) {
      console.log('Number out of range');
      process.exit(1);
    }

    const savegame = savegames[number];
    console.log(`You picked: ${savegame}`);

    // copy zip to temp folder
    try{
      await fs.rmSync('./temp', { recursive: true, force: true })
      await fs.mkdirSync('./temp');
      
      // clear temp folder
    } catch(e) {}
    await fs.copyFileSync(path.join(savesPath, `${savegame}`), './temp/savegame.zip');

    // unzip savegame
    const scriptDirectoryPath = fs.realpathSync(process.cwd()); 

    await extractZip('./temp/savegame.zip', scriptDirectoryPath+'/temp')

    // copy all "*.dat{0-9}[0-9]" files to input folder
    var files = await fs.readdirSync(`./temp/${savegame.replace('.zip', '')}`);
    files = files.filter(file => file.toLowerCase().includes('level.dat'));
    // remove all files which dont end with 0-9
    files = files.filter(file => file.match(/.*\d$/));

    // console.log(files)

    console.log(`[+] Found ${files.length} .dat files`)

    if(files.length == 0) {
      console.log('[-] No savegame found');
      process.exit(1);
    }
    
    // clear input folder
    try{
      await fs.rmSync('./input', { recursive: true, force: true })
      await fs.mkdirSync('./input');
    }catch(e) {}
    // clear output folder
    try{
      await fs.rmSync('./output', { recursive: true, force: true })
      await fs.mkdirSync('./output');
    }catch(e) {}

    // copy all files to input folder
    for(let file of files) {
      await fs.copyFileSync(`./temp/${savegame.replace('.zip', '')}/${file}`, `./input/${file}`);
    }

    try{
      await removeCheatFromSavegame();

      // copy output files into ./temp/${savegame.replace('.zip', '')}/${file}
      files = await fs.readdirSync(`./output`);
      for(let file of files) {
        console.log(`[+] Copied ${file} to savegame`)
        await fs.copyFileSync(`./output/${file}`, `./temp/${savegame.replace('.zip', '')}/${file}`);
      }

      // zip savegame
      // move folder from savegame to savegame_changed
      await fs.renameSync(`./temp/${savegame.replace('.zip', '')}`, `./temp/${savegame.replace('.zip', '')}_changed`);
      // remove old zip
      await fs.rmSync(`./temp/savegame.zip`);

      await zipFolder(`./temp`, path.join(savesPath, `${savegame.replace('.zip', '')}_changed.zip`));
      console.log(`[+] Zipping savegame to .../saves/${savegame.replace('.zip', '')}_changed.zip`)
      console.log(`[+] Enjoy your achievements!`)

    } catch(e) {
      console.log('[-]Error while removing cheat from savegame')
      console.log(e)
      process.exit(1);
    }


  });
}

async function removeCheatFromSavegame() {
  return new Promise((resolve, reject) => {

    const files = fs.readdirSync('./input');
    let foundAchievementMarker = false;
    let foundCommandMarker = false;
    let foundEditorMarker = false;
    let foundCheatMarker = false;
    let foundUniqueEditorStructure = false;

    for (const file of files) {
      console.log(`starting to read file ${file}`)

      const input = fs.readFileSync(`./input/${file}`);

      // Determine the compression method used for the dat file content so we
      // can recompress with the same method after patching.
      let output;
      let compressionType;
      try {
        output = pako.inflate(input);
        compressionType = 'zlib';
      } catch (zlibErr) {
        try {
          output = pako.inflateRaw(input);
          compressionType = 'raw';
        } catch (rawErr) {
          // Not compressed — use data as-is
          output = input;
          compressionType = 'none';
        }
      }

      const patchResult = patchAchievementFlags(output, {
        allowLegacyGlobalEditorSearch: process.env.FACTORIO_ENABLE_LEGACY_GLOBAL_EDITOR_SEARCH === '1',
      });
      foundAchievementMarker ||= patchResult.foundCommandMarker || patchResult.foundEditorMarker || patchResult.foundCheatMarker || patchResult.foundUniqueEditorStructure || patchResult.foundUniqueLargeAchievementStructure;
      foundCommandMarker ||= patchResult.foundCommandMarker;
      foundEditorMarker ||= patchResult.foundEditorMarker;
      foundCheatMarker ||= patchResult.foundCheatMarker;
      foundUniqueEditorStructure ||= patchResult.foundUniqueEditorStructure;

      if (patchResult.foundCommandMarker) {
        console.log(`[!] Found command marker in ${file}`)
      }
      if (patchResult.foundEditorMarker) {
        console.log(`[!] Found editor marker in ${file}`)
      }
      if (patchResult.foundCheatMarker) {
        console.log(`[!] Found cheat marker in ${file}`)
      }
      if (patchResult.foundUniqueEditorStructure) {
        console.log(`[!] Found unique editor flag structure in ${file}`)
      }
      if (patchResult.foundUniqueLargeAchievementStructure) {
        console.log(`[!] Found unique large-save achievement structure in ${file}`)
      }
      for (const change of patchResult.changes) {
        console.log(`[+] Removed cheat flag (${change.label}) from offset ${change.offset}`)
      }

      if (patchResult.changes.length === 0) {
        console.log('[/] No cheat flag bytes found in file — save may already be clean, or the format has changed in this Factorio version.')
        continue;
      }
      // convert hexBuffer back to Uint8Array
      output = Uint8Array.from(patchResult.buffer)

      // Recompress using the same method as the original file
      if (compressionType === 'zlib') {
        output = pako.deflate(output)
      } else if (compressionType === 'raw') {
        output = pako.deflateRaw(output)
      }
      // compressionType === 'none': keep uncompressed output as-is

      console.log(`[+] Wrote ${file} to ./output/${file}`)
      fs.writeFileSync(`./output/${file}`, output)
    }

    if (!foundAchievementMarker) {
      console.log('')
      console.log('[!] Warning: No command/editor/cheat marker was found in any level.dat file.')
      console.log('[!] This usually means one of:')
      console.log('[!]   1. The command log has scrolled out of the current save chunks')
      console.log('[!]   2. The save format changed in this Factorio version')
      console.log('[!] Workaround: load the save in-game, run any /c command (e.g.')
      console.log('[!]   /c game.player.print("test")), save again, then re-run this tool.')
    } else if (!foundEditorMarker && (foundCommandMarker || foundCheatMarker)) {
      console.log('')
      console.log('[!] Note: No editor marker was found.')
      console.log('[!] If this save also used /editor, its history may have scrolled out.')
      console.log('[!] The tool will not guess an editor flag because that can corrupt map data.')
    }

    resolve();
  });
}

async function getCustomPath() {
  console.log('[*]Unable to find factorio save(s)');
  console.log('[*]Please specify path to saves folder');
  console.log('');
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout
  });

  return new Promise(resolve => readline.question(`PATH: `, path => {
    readline.close();
    resolve(path);
  }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { patchAchievementFlags };
