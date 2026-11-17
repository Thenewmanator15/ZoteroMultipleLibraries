# Design: multiple libraries in one Zotero

This document records why the plugin works the way it does. All source
references are to Zotero 10.0.4 (the version the plugin was developed and
tested against); the relevant code has been stable since Zotero 7.

## Goal

Have more than one *personal* library in a single Zotero installation, shown
side by side in the collection tree on the left ("My Library", "My second
library", …), each behaving exactly like My Library: its own collections,
saved searches, tags, Duplicate Items, Unfiled Items, Retracted Items, Trash,
notes, attachments, reader, full-text search, drag and drop between libraries.
Later, each extra library should be able to sync on its own (different Zotero
account and/or WebDAV server).

## Approaches that were considered

### 1. Multiple profiles (the approach suggested in the forums / KB)

Zotero's knowledge base (`kb/multiple_profiles`) and the forum thread
*Multiple local libraries* (discussion/104385) suggest creating a second
profile with its own data directory and starting Zotero with `-P` (and
`-no-remote` to run two instances).

What you get: complete separation, including separate sync settings.

What you do not get:

- Both libraries are never visible in the same window. Switching means
  quitting and restarting Zotero (or juggling two instances that cannot
  see each other).
- No drag and drop, copy, or "Add to collection" between the libraries.
- Plugins, preferences, styles, translators, and the word-processor
  integration are all per profile. Word only talks to one instance.
- The browser connector talks to one running instance only.

Verdict: a workaround, not a solution. It does not meet the "seamless, in the
same tree" requirement.

### 2. Group libraries

Group libraries are real separate libraries in the tree, but they must be
created on zotero.org, require an account, sync only through Zotero storage
(no WebDAV), count against the storage quota, do not allow linked files, and
sit under the "Group Libraries" header. Verdict: not local, not private.

### 3. Top-level collections

Collections do not separate tags, duplicates, unfiled items, trash, or sync
scope. Verdict: not a library.

### 4. A new library type (`type = 'local'` in the `libraries` table)

Zotero's data layer is multi-library already: the `libraries` table has a
`type` column and every item, collection, search, tag, and setting carries a
`libraryID`. Adding a new type looks like the cleanest design, but
`Zotero.Libraries.init()` (`xpcom/data/libraries.js`) throws
`Unhandled library type` for anything other than `user`, `group`, and
`feed`, and plugins are only started *after* that
(`Zotero.initComplete()` → `Zotero.Plugins.init()` in `xpcom/zotero.js`).
If the plugin were ever disabled, uninstalled, or blocked by a Zotero update,
Zotero would fail to start. Verdict: unacceptable failure mode.

### 5. A second row of type `user`

`Zotero.Libraries.init()` sets `userLibraryID` to the *last* `user` row it
reads, so a second `user` row would silently turn the new library into
"My Library" (and sync it to the account) when the plugin is not running.
Verdict: unacceptable.

### 6. A separate SQLite database per library

Would require re-implementing the entire data layer (`Zotero.Items`,
`Zotero.Collections`, search, full text, reader, …) which is keyed by
`libraryID` inside one database. Verdict: out of scope and fragile.

### 7. Chosen: a local library is a `group` library that never existed on zotero.org

Zotero already supports several editable, non-user libraries in one database:
group libraries. A group library is a row in `libraries` (`type = 'group'`,
`editable`, `filesEditable`) plus a row in `groups` (`groupID`, `name`,
`description`, `version`). Everything a library needs works per `libraryID`
and is already exercised by groups: collections, searches, tags, trash,
duplicates, unfiled, retracted, virtual collection preferences, the reader,
full-text indexing, import/export, citations, drag and drop, the connector,
and the local API.

The plugin therefore creates an extra library through Zotero's own
`Zotero.Group` class with:

- a **synthetic groupID** in a reserved range starting at `1 000 000 000`
  (zotero.org group IDs are in the low millions after fifteen years), so it
  can never collide with a real group and stays a positive integer (needed
  because `Zotero.URI` parses `groups/(\w+)` for item URIs, relations, and
  word-processor field codes);
- `editable = true`, `filesEditable = true`;
- the user's chosen name stored in `groups.name`.

No schema changes. No new tables. Zotero's integrity check, upgrades, and
backups see an ordinary group library.

While the plugin is running it re-presents these libraries:

- **Collection tree**: the plugin wraps `CollectionTree.prototype.refresh()`.
  While Zotero's own `refresh()` runs, `Zotero.Groups.getAll()` (also wrapped)
  leaves local libraries out, so they never land under "Group Libraries"
  (and that header disappears when no real groups exist). The wrapper then
  inserts each local library as a **level-0 row right after My Library**,
  expanded with Zotero's own `_expandRow`, which adds Duplicate Items,
  Unfiled Items, Retracted Items, and Trash exactly as for My Library.
  Row indentation in Zotero's virtualized table is derived from the parent
  chain, so the rows render like My Library on every platform.
  `getIconName()` returns the plain library icon instead of the group icon,
  and double-click renames the library instead of opening zotero.org.
  Every window loads its own copy of the tree module, so the main window is
  patched on load and a window watcher patches the trees of the Select
  Items, Edit Bibliography, and citation dialogs when they open. Outside a
  patched refresh (local API, an unpatched tree) `Zotero.Groups.getAll()` is
  untouched, so local libraries are never invisible: at worst they appear
  as group libraries.
- **Sync**: `Zotero.Sync.Runner.checkLibraries()` is wrapped to drop local
  libraries from the list of libraries to sync (local groups are also hidden
  from `Zotero.Groups.getAll()` while it runs, so it cannot report them as
  groups the user "is no longer a member of"). In addition every local
  library's `G<groupID>` is written to Zotero's own
  `extensions.zotero.sync.librariesToSkip` preference, which Zotero core
  honours even when the plugin is not loaded: it will neither sync them nor
  show the "You are no longer a member of the group" prompt.
- **Menus**: New Library…, Rename Library…, Delete Library… in the collection
  context menu and New Library… in the File menu, through Zotero's
  `MenuManager` plugin API. The per-library "Sync" context-menu entry is
  hidden for local libraries.

### Behaviour when the plugin is not running

This is the key property of the design. If the plugin is disabled,
uninstalled, or incompatible with a future Zotero version:

- the libraries and all their content remain in the database and in the
  tree, listed under "Group Libraries" with their names, fully editable;
- sync ignores them (skip-list preference) instead of offering to delete
  them;
- nothing else in Zotero changes.

Enabling the plugin again moves them back to the top level.

## Known limitations (inherited from group-library semantics)

- **Linked files** (`linkMode = linked_file`) are refused by Zotero core for
  any non-user library in three places (`Zotero.Item` attachment-path setter
  and `_saveData`, `ZoteroPane.addAttachmentFromDialog`). Extra libraries
  therefore store attachment files inside the Zotero data directory, like
  groups. Linked-file support would need the plugin to lie about the library
  type during saves; it is deliberately not done in the first version.
- Items created while signed in to a Zotero account record the account's
  `createdByUserID` (group semantics). Annotations created under one account
  are read-only if you later sign in with a different account.
- "Recently Read" for extra libraries is stored, as for groups, in the user
  library's synced settings.
- My Publications exists only in My Library.

## Syncing an extra library with the same account

### The constraint

The Zotero server knows two kinds of library per account: the one personal
library (`users/<userID>`) and group libraries (`groups/<groupID>`). There is
no way to attach a second personal library to an account. The only container
the same account offers for an extra library's items is therefore a group,
in practice a private, members-only group the user creates on zotero.org.

### Linking

A local library already *is* a group library with a synthetic ID, so
"linking" it to a zotero.org group is an ID change
(`Libraries.linkToGroup()`):

- `groups.groupID` is updated to the real ID inside a transaction, and every
  relation URI that mentions the old ID (`owl:sameAs` links created by drag
  and drop, related items) is rewritten in `itemRelations` and
  `collectionRelations`, with the in-memory relation registry and loaded
  objects refreshed on commit (the same approach as
  `Zotero.Relations.updateUser()`);
- the `Zotero.Groups` cache is re-registered and the group object's ID
  changed in place; `libraryVersion` and `groups.version` stay 0;
- the plugin records `linked: true` for the library in Zotero's `settings`
  table (`setting = 'multipleLibraries'`, `key = 'L<libraryID>'`), which is
  what makes it "managed" (shown at the top level) now that its ID is no
  longer in the reserved range;
- the group ID is removed from the "libraries to skip" preference.

From here on Zotero's own sync does everything: `checkLibraries()` finds the
group in the account's group list, sees local version 0, downloads the group
metadata (name, permissions), and the data engine uploads the local objects,
which all carry `synced = 0`. The plugin's sync shield only ever excludes
local (synthetic-ID) libraries. Unlinking is not offered: the group ID is
baked into item URIs, and word-processor field codes created before linking
may need a reselect, which the link confirmation says.

### Second computer: adopting

On another computer the group is downloaded by Zotero's sync as an ordinary
group library, content included, so there is nothing to link: "Show as Extra
Library" (`Libraries.adoptGroup()`) only records `linked: true` for that
library in the settings table, which makes it managed (top level, per-library
file syncing). Because Zotero may already have tried to fetch the files from
Zotero storage, found none, and marked the attachments as in sync without a
file, adopting also calls Zotero's `resetAllSyncStates()` for the library so
missing files are fetched once file syncing is set up. "Show under Group
Libraries" (`releaseGroup()`) removes the settings row and the password.
Linking a local library to a group that already contains items is refused and
offers adopting instead.

### Settings shared between computers

Zotero syncs per-library synced settings (`Zotero.SyncedSettings`) for
group libraries through the API (`/groups/<id>/settings`), which is how tag
colours travel between computers. The server, however, only accepts a fixed
list of setting names (`tagColors`, `feeds`, `attachmentRenameTemplate`, …)
plus three per-item patterns, and answers "Invalid setting" to anything
else (0.2.1 learned this the hard way). Of the accepted slots,
`lastReadAloudPosition_g<groupID>_<itemKey>` takes an arbitrary object as
value and is only ever read by Zotero's client for the item with that key.
The plugin therefore stores its marker under
`lastReadAloudPosition_g<groupID>_ZMLSETTG`, a pseudo item key no real item
can have (keys are random): `{ extraLibrary: true, fileSync: { mode,
useMain, scheme, url, username } }`, never a password. Should Zotero one day
purge such settings for non-existent items, the marker simply disappears and
other computers fall back to asking for a deliberate choice. It is written when a
library is linked, when it is adopted without a marker and a choice is then
made, and whenever the file syncing choice changes; it is cleared when the
library is shown under Group Libraries again (with a local tombstone so the
marker does not re-adopt it on that computer). A notifier observer on
`setting` events and a startup scan adopt group libraries that carry the
marker and apply changes to linked ones; after applying, the WebDAV server
is verified quietly when the credentials are at hand, because Zotero skips
an unverified WebDAV server, including for on-demand downloads. A library
adopted without a marker gets file mode `unset`: nothing is synced until
the user chooses, and the pane says so.

### Per-library WebDAV files

Zotero chooses a library's file-sync mode in
`Zotero.Sync.Storage.Local.getModeForLibrary()`: WebDAV or Zotero storage for
My Library from one global preference, always Zotero storage for groups. The
sync runner then keeps one controller per mode, built from the global WebDAV
preferences, and the data engine includes a file's `md5`/`mtime` in uploads
only when the library's mode is exactly `'webdav'` (that is how other clients
learn that a file is available on WebDAV).

A linked library's file mode defaults to Zotero storage. The per-library
choice is authoritative: files sync through Zotero storage even when
Zotero's Sync preference for group files is off (an extra library is
presented as a personal library, so that group-wide preference should not
silently disable it); "none" turns file syncing off for that library,
including on-demand downloads.
For a linked library whose file mode is WebDAV the plugin therefore:

- returns `'webdav'` from `getModeForLibrary()` and the library's own
  enabled state from `getEnabledForLibrary()`;
- returns, from `getClassForLibrary()` and from the runner's
  `getStorageController()` (called with `options.libraryID`), a controller
  bound to that library: a subclass of `Zotero.Sync.Storage.Mode.WebDAV`
  whose `verified` flag, username, scheme and URL come from the library's
  settings row, whose password lives in the login manager under the realm
  `ZoteroMultipleLibraries WebDAV L<libraryID>`, and whose `_init()` builds
  the URIs from those values. Verification, `.prop`/`.zip` upload and
  download, and the purge of deleted items' files are Zotero's code
  unchanged. Zotero's purge of "orphaned" server files is switched off for
  these controllers: it looks every file up in My Library and would delete
  the extra library's own files.

A library can also reuse My Library's WebDAV server ("Use My Library's
WebDAV server and account"): the controller then takes scheme, URL and
username from Zotero's WebDAV preferences, puts the files under
`<URL>/ZoteroMultipleLibraries/<groupID>/zotero/` (creating those folders
during verification), and asks Zotero's own WebDAV controller for the
password at sync time, so no copy of it is stored. With a custom server,
Zotero's WebDAV preferences and the "Zotero Storage Server" login entries
are never read for use nor written; the only read is the URL, to refuse a
folder that My Library already syncs to (two libraries in one `zotero/`
folder would collide).

## A whole-library copy (`.zotlib`)

`src/copy.js` saves one library to a file and opens such a file as a new
library. It has no dialogs; `UI.saveLibraryCopy` and `UI.newLibraryFromFile`
are the front.

- **Data** is `toJSON()` of every collection, saved search and item, the form
  Zotero's sync reads and writes, applied on open with `fromJSON()` and the
  original key. Nothing is written to Zotero's tables directly, so the format
  follows Zotero's own. Tag colours and last pages read, which live in synced
  settings, travel in `data.json`.
- **Layout**: a zip holding `data.json`, `items-0001.json` … (2,000 items
  each, parents before children), `files/<key>/<path>` uncompressed, and
  `library.json` (the header, written last because it names the other parts).
- **The 2 GB limit**: `nsIZipReader` cannot open a zip over 2 GB, and
  `nsIZipWriter` writes one without an error (tested: 1.9 GB opens; 2.5 GB,
  3.7 GB and 5 GB do not). So a copy is split into parts of at most 1.5 GB
  and 50,000 entries, a single file over that travels beside the parts, and
  `save()` refuses to hand over a part that came out over the cap.
- **Before anything is made**, `readHeader()` checks the format number, that
  every part is present with the size the header gives, each entry's CRC, and
  that every item type is known. `open()` then deletes the new library and
  the folders it made if anything fails or the user cancels.
- **Only files of attachments in the copy are written**: an entry must be
  `files/<key>/<plain path>` for a stored-file attachment of the new library;
  anything else in the zip is ignored.
- **Storage folders are shared between libraries.** Zotero keeps an
  attachment's files in `storage/<key>` whichever library the attachment is
  in, so two libraries with an attachment of the same key use, and on
  deletion remove, each other's files. The original can be on the computer
  when a copy is opened or arrive later (a sync, a group joined), so
  `_newKeys()` gives every stored attachment a new key on open; parents, the
  pictures named in note HTML, related links and last pages follow.
- **Relations**: only `dc:relation` (related items) is rewritten to the new
  library. Each item gains `dc:replaces` with its original's address, unless
  that is its own address (a local library on another computer can get the
  same synthetic group ID).
- **Linked files** cannot be saved outside My Library (Zotero refuses), so
  they are left out with their annotations and counted, at save and at open.
- **Speed**: `open()` costs what Zotero's `item.save()` costs, about 5 ms for
  an item with a dozen fields (45 to 49 queries, about half of them writing
  the fields one at a time). Saving with `skipCache` and loading in bulk afterwards was tried
  and measured side by side: no faster for such items, so the ordinary path
  is used. Transactions hold 100 items so that other work in Zotero is not
  kept waiting.
- **Interrupted open**: the new library carries `copyIncomplete` in its
  settings until it is finished; `removeIncomplete()` at startup removes a
  library that still has it.
- **Replacing a copy**: the finished files are renamed into place only at
  the end, the first part last. The older copy's files are moved aside first
  and put back if any rename fails. A part's name already used by a file the
  older copy does not own is never written over (`in-the-way`).
- **A leftover in Zotero**: deleting an item that is in My Publications
  leaves its row in `publicationsItems` (the table has no foreign key), and
  a new item that later gets the same itemID is then taken to be in My
  Publications, which makes it impossible to save outside My Library.
  `open()` looks for such a row for each item it has just made, deletes it
  and reloads the item. It is the only place the plugin writes to one of
  Zotero's tables directly.
- A zip reader's list of entries keeps the file mapped until it is garbage
  collected, which on Windows blocks replacing or deleting the copy, so
  readers are closed and collected at once (`_closeReaders`).
- Entries that are symbolic links are skipped when files are placed (not
  tested: Windows has none in zips).

Not built: merging a copy into an existing library, and any use of the file
to keep two computers in step.

### What was and was not tested

Linking, the tree, the settings pane, and file syncing (verify, upload,
download round trip through `Zotero.Sync.Storage.Engine`) were exercised
against a local Apache WebDAV server (`tools/webdav-server.sh`) in a
throwaway profile with no Zotero account. The data sync of a linked group
against zotero.org is Zotero's unmodified code path and was not run.

## Development notes

- Zotero 7+ bootstrap plugin, plain JavaScript, no build step.
- `tools/test-profile.sh` starts a second Zotero instance with a throwaway
  profile and data directory, with the plugin installed from the source tree,
  so the production library is never touched during development.
- `tools/dev-bridge/` is a tiny development-only plugin that exposes an HTTP
  endpoint for running JavaScript inside that test instance (used by the
  smoke tests in `tests/`). Never install it in a real profile.
- `tools/webdav-server.sh` runs the macOS-bundled Apache with `mod_dav` on
  127.0.0.1 with throwaway credentials for the file-sync test.
