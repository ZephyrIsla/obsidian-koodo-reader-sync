/**
 * English messages (source of truth for keys).
 * zh-cn.ts is typed against keyof typeof en, so adding a key here
 * makes the compiler complain until it is translated.
 */
export const en = {
  'cmd.testConnection': 'Test connection',
  'cmd.syncAll': 'Sync all books',
  'cmd.syncCurrent': 'Sync current book',

  'test.ok': 'Calibre {version} · Koodo OK: {books} books with highlights, {notes} notes',
  'test.running': 'Testing…',
  'err.calibreNotFound': 'Calibre not found. Install Calibre or set its path in settings.',
  'err.koodoMissing': 'Koodo data folder is not set, or config/notes.db is missing there.',
  'err.timeout': 'Bridge timed out.',
  'err.bridge': 'Bridge error: {msg}',

  'sync.running': 'Syncing Koodo highlights…',
  'sync.busy': 'A sync is already running.',
  'sync.noBooks': 'No books with highlights were found in Koodo.',
  'sync.noneCurrent': 'The current note is not inside the Koodo sync output folder.',
  'sync.bookNotFound': 'Could not match the current folder to a Koodo book.',
  'sync.result':
    'Sync done — created {created}, updated {updated}, unchanged {unchanged}, skipped (edited) {edited}, locked {locked}, errors {errors}',
  'sync.bookResult': '《{name}》 {summary}',
  'sync.cleanup': 'old files moved to trash: {n}',
  'sync.moreErrors': '(+{n} more, see console)',

  'settings.language.heading': 'Language',
  'settings.language.name': 'Interface language',
  'settings.language.desc':
    "Auto follows Obsidian's language. Command names in the command palette refresh after the plugin reloads.",
  'settings.language.auto': 'Auto (follow Obsidian)',
  'settings.language.zh': '简体中文',
  'settings.language.en': 'English',

  'settings.tools.heading': 'External tools',
  'settings.calibre.name': 'Calibre',
  'settings.calibre.desc':
    "Used to read PDF bookmarks, temporarily open mobi/azw3 as epub when needed (via a throwaway copy — your book files are never modified), and run the sync engine with Calibre's bundled Python. Leave empty to auto-detect.",
  'settings.calibre.placeholder': 'Empty = auto-detect (e.g. C:\\Program Files\\Calibre2\\calibre-debug.exe)',
  'settings.calibre.download': 'Download Calibre',
  'settings.calibre.downloadHint':
    'Calibre is free. The installer is roughly 200–300 MB (see the download page). After installing, come back and click Detect. The plugin never downloads or installs anything by itself.',
  'settings.calibre.detected': 'Found: {path} (calibre {version})',
  'settings.calibre.notFound': 'Not found. Install Calibre or fill in the path above.',
  'settings.calibre.checking': 'Checking…',
  'settings.detect': 'Detect',

  'settings.koodo.heading': 'Koodo Reader',
  'settings.koodo.dir.name': 'Koodo data folder',
  'settings.koodo.dir.desc':
    'The folder containing config/, book/ and cover/ (not the config folder itself). Opened read-only; Koodo can stay open.',
  'settings.koodo.dir.placeholder': 'e.g. F:\\MINE\\Koodo Reader',
  'settings.koodo.found': 'Data OK: {path}',
  'settings.koodo.notFound': 'config/notes.db not found under this folder.',

  'settings.output.heading': 'Output',
  'settings.output.dir.name': 'Notes folder inside the vault',
  'settings.output.dir.desc':
    'Relative to the vault root. Each book gets its own subfolder named after the book. Leave default if unsure.',
  'settings.depth.name': 'Default split depth',
  'settings.depth.desc':
    '1 = one note per top-level chapter. 2 = sub-sections become separate notes too. Can be overridden per book later.',
  'settings.preset.name': 'Default tag preset',
  'settings.preset.desc': 'Maps highlight colors to tags when a book has no override.',
  'settings.presetsJson.name': 'Tag presets (advanced JSON)',
  'settings.presetsJson.desc':
    'Preset name → { "#FEF3CD": "Reasoning", ... }. Use ASCII labels only (English letters, digits, basic symbols — no Chinese). Write c/yellow (with a slash) if you want nested tags in Obsidian.',
  'settings.presetsJson.invalid': 'Invalid JSON — not saved.',
  'settings.presetsJson.reset': 'Restore defaults',

  'settings.sync.heading': 'Sync',
  'settings.createEmpty.name': 'Create notes for empty chapters',
  'settings.createEmpty.desc':
    'Off by default: chapters without any highlight or note are skipped. Turn on to generate skeleton notes (frontmatter only).',
  'settings.autoSync.name': 'Auto sync',
  'settings.autoSync.desc':
    'Poll Koodo and sync books that changed. (Polling is wired up in a later milestone; the setting is saved now.)',
  'settings.interval.name': 'Auto sync interval',
  'settings.interval.min': 'minutes',
  'settings.interval.hour': 'hours',

  'settings.test.heading': 'Check',
  'settings.test.button': 'Test connection',
};

export type MessageKey = keyof typeof en;
