/* global Zotero, Components, ZoteroMultipleLibraries */
/*
 * Whole-library copy: one library saved to a .zotlib file and opened again as
 * a new library with everything in it. No dialogs here; see UI.saveLibraryCopy
 * and UI.newLibraryFromFile.
 *
 * A copy is a zip. Data is Zotero's own JSON (toJSON() of every collection,
 * saved search and item, the form sync uses), and each stored file sits
 * uncompressed at files/<item key>/<path>.
 *
 *   <name>.zotlib       data.json, items-0001.json …, files, library.json
 *   <name>.zotlib.002   more files, when the first part is full
 *   <name>.zotlib.<KEY>.<file>   a single file too big for any part
 *
 * Parts exist because Zotero cannot open a zip over 2 GB, and its zip writer
 * makes one without complaint.
 *
 * Every object keeps its key when a copy is opened, except stored attachments.
 * Zotero names an attachment's storage folder by the key alone, whichever
 * library the attachment is in, so two libraries holding an attachment with
 * the same key share one folder, and deleting either deletes the other's
 * files. The original may be on this computer now or arrive later (a sync, a
 * group joined), so a stored attachment always gets a new key when a copy is
 * opened, and everything that refers to it follows.
 */

ZoteroMultipleLibraries.Copy = {
	FORMAT: 1,
	KIND: "zotero-multiple-libraries-copy",
	EXT: "zotlib",

	// No part is ever larger than this, or holds more entries
	PART_MAX_BYTES: 1610612736,
	PART_MAX_FILES: 50000,
	ITEMS_PER_CHUNK: 2000,
	// Files handed to the zip writer between two checks of Cancel
	BATCH_FILES: 100,
	BATCH_BYTES: 64 * 1024 * 1024,
	// Small, so that other work in Zotero is not kept waiting for long
	ITEMS_PER_TRANSACTION: 100,
	// Items made but not yet loaded, at most (see open())
	ITEMS_PER_LOAD: 2000,
	// Attachments with a storage folder of their own (linkMode as toJSON() gives it)
	STORED_LINK_MODES: ["imported_file", "imported_url", "embedded_image"],

	Error: class ZMLCopyError extends Error {
		constructor(code, detail) {
			super(`Library copy: ${code}${detail ? " (" + detail + ")" : ""}`);
			this.name = "ZMLCopyError";
			this.code = code;
			this.detail = detail || "";
		}
	},

	get _IOUtils() {
		// eslint-disable-next-line no-undef
		return typeof IOUtils != "undefined" ? IOUtils : Zotero.getMainWindow().IOUtils;
	},

	get _PathUtils() {
		// eslint-disable-next-line no-undef
		return typeof PathUtils != "undefined" ? PathUtils : Zotero.getMainWindow().PathUtils;
	},

	isCopyPath(path) {
		return /\.zotlib(\.\d{3})?$/i.test(path || "");
	},

	/**
	 * "X.zotlib.003" -> "X.zotlib"
	 */
	firstPartPath(path) {
		return path.replace(/(\.zotlib)\.\d{3}$/i, "$1");
	},

	_partName(base, n) {
		return n == 1 ? base : `${base}.${String(n).padStart(3, "0")}`;
	},

	_pause() {
		return Zotero.Promise.delay(0);
	},

	_zipWriter(path) {
		let zw = Components.classes["@mozilla.org/zipwriter;1"]
			.createInstance(Components.interfaces.nsIZipWriter);
		// PR_RDWR | PR_CREATE_FILE | PR_TRUNCATE
		zw.open(Zotero.File.pathToFile(path), 0x04 | 0x08 | 0x20);
		return zw;
	},

	_zipReader(path) {
		let zr = Components.classes["@mozilla.org/libjar/zip-reader;1"]
			.createInstance(Components.interfaces.nsIZipReader);
		zr.open(Zotero.File.pathToFile(path));
		return zr;
	},

	/**
	 * Close zip readers and let go of the files. A reader's list of entries
	 * keeps the zip mapped until it is collected, which on Windows stops the
	 * file being replaced or deleted, so collect now.
	 */
	_closeReaders(readers) {
		for (let zr of readers) {
			try {
				zr.close();
			}
			catch (e) {}
		}
		if (readers.length) {
			Components.utils.forceGC();
		}
	},

	async _readable(path) {
		try {
			await this._IOUtils.read(path, { maxBytes: 1 });
			return true;
		}
		catch (e) {
			return false;
		}
	},

	// A seam for tests: the rename that puts a finished file in place
	_move(from, to) {
		return this._IOUtils.move(from, to);
	},

	// Bytes one stored entry adds to a zip: local header, central directory
	// record, the name twice, and room for the timestamp fields
	_entryOverhead(entry) {
		// (a UTF-8 name is at most three bytes for each UTF-16 unit)
		return 140 + 6 * entry.length;
	},

	async _tempDir() {
		let dir = this._PathUtils.join(
			Zotero.getTempDirectory().path, "zml-copy-" + Zotero.Utilities.randomString(8)
		);
		await this._IOUtils.makeDirectory(dir, { createAncestors: true });
		return dir;
	},

	async _listFiles(dir, prefix = "") {
		let out = [];
		for (let child of await this._IOUtils.getChildren(dir)) {
			let name = this._PathUtils.filename(child);
			let info = await this._IOUtils.stat(child);
			if (info.type == "directory") {
				out.push(...await this._listFiles(child, prefix + name + "/"));
			}
			else if (info.type == "regular") {
				out.push({ rel: prefix + name, path: child, size: info.size });
			}
		}
		return out;
	},

	/**
	 * Save a library to a copy at `path`. Reads only; the library is not changed.
	 *
	 * @param {Integer} libraryID
	 * @param {String} path - Where the first part goes, "….zotlib"
	 * @param {Object} [options]
	 * @param {Function} [options.onProgress] - (done, total, phase), phase "data" or "files"
	 * @param {Function} [options.isCancelled] - Return true to stop
	 * @return {Promise<Object>} { items, binned, files, missingFiles, bytes, parts, loose }
	 */
	async save(libraryID, path, { onProgress = () => {}, isCancelled = () => false } = {}) {
		const IO = this._IOUtils, P = this._PathUtils;
		let library = Zotero.Libraries.get(libraryID);
		if (!library || library.libraryType == "feed") {
			throw new this.Error("not-a-library");
		}
		path = this.firstPartPath(path);
		let dir = P.parent(path);
		let base = P.filename(path);
		if (!dir || !(await IO.exists(dir))) {
			throw new this.Error("cannot-write", dir || path);
		}
		let check = () => {
			if (isCancelled()) {
				throw new this.Error("cancelled");
			}
		};
		let saving = p => p + ".saving";
		// Files of an older copy at the same place, by that copy's own account
		let oldFiles = [];
		if (await IO.exists(path)) {
			try {
				let old = await this._inspect(path, { headerOnly: true });
				// Only names this copy would give its own files: a renamed first
				// part must not lay claim to another copy's parts
				let lower = base.toLowerCase() + ".";
				oldFiles = [...old.header.parts, ...old.header.loose]
					.map(f => f && f.name)
					.filter(n => this._plainName(n) && n.toLowerCase().startsWith(lower)
						&& /^(\d{3}|[A-Z0-9]{8}\..+)$/.test(n.slice(lower.length)));
			}
			catch (e) {}
		}
		let made = []; // every ".saving" file written
		let writers = [];
		let tmp = await this._tempDir();
		try {
			for (let type of ["item", "collection", "search"]) {
				await library.waitForDataLoad(type);
			}

			// ---- the data, as Zotero's own JSON
			let items = await Zotero.Items.getAll(libraryID, false, true);
			let depthOf = new Map();
			let depth = (item) => {
				if (!depthOf.has(item.id)) {
					depthOf.set(item.id, item.parentID ? depth(Zotero.Items.get(item.parentID)) + 1 : 0);
				}
				return depthOf.get(item.id);
			};
			// Parents before children, so the copy can be read from start to end
			items.sort((a, b) => depth(a) - depth(b));
			let collections = Zotero.Collections.getByLibrary(libraryID, true, true);
			let searches = await Zotero.Searches.getAll(libraryID);
			let lastPages = {};
			let chunkNames = [];
			let binned = 0;
			for (let start = 0, n = 1; start < items.length || n == 1; start += this.ITEMS_PER_CHUNK, n++) {
				check();
				let slice = items.slice(start, start + this.ITEMS_PER_CHUNK);
				let json = [];
				for (let item of slice) {
					json.push(item.toJSON());
					if (item.deleted) {
						binned++;
					}
					if (item.isFileAttachment()) {
						try {
							let page = item.getAttachmentLastPageIndex();
							if (page !== null && page !== undefined) {
								lastPages[item.key] = page;
							}
						}
						catch (e) {}
					}
				}
				let name = `items-${String(n).padStart(4, "0")}.json`;
				await IO.writeUTF8(P.join(tmp, name), JSON.stringify(json));
				chunkNames.push(name);
				onProgress(Math.min(start + slice.length, items.length), items.length, "data");
				await this._pause();
			}
			await IO.writeUTF8(P.join(tmp, "data.json"), JSON.stringify({
				collections: collections.map(c => c.toJSON()),
				searches: searches.map(s => s.toJSON()),
				settings: { tagColors: Zotero.SyncedSettings.get(libraryID, "tagColors") || null },
				lastPages,
			}));

			// ---- which files there are
			let files = [];
			let fileCount = 0;
			let missingFiles = 0;
			let linkedFiles = 0;
			for (let item of items) {
				if (item.isAttachment() && item.attachmentLinkMode == Zotero.Attachments.LINK_MODE_LINKED_FILE) {
					linkedFiles++;
				}
				if (!item.isStoredFileAttachment()) {
					continue;
				}
				check();
				let storageDir = Zotero.Attachments.getStorageDirectory(item).path;
				let mainPath = await item.getFilePathAsync();
				if (!mainPath || !(await IO.exists(storageDir))) {
					missingFiles++;
					continue;
				}
				for (let f of await this._listFiles(storageDir)) {
					files.push({
						key: item.key,
						entry: `files/${item.key}/${f.rel}`,
						path: f.path,
						size: f.size,
						// The attachment's own file, as against what Zotero keeps beside it
						main: f.path == mainPath,
					});
				}
				fileCount++;
			}
			let totalBytes = files.reduce((sum, f) => sum + f.size, 0);

			// ---- part 1 starts with the data
			const NONE = Components.interfaces.nsIZipWriter.COMPRESSION_NONE;
			const DEFLATE = Components.interfaces.nsIZipWriter.COMPRESSION_DEFAULT;
			let partPaths = [path];
			made.push(saving(path));
			let zw = this._zipWriter(saving(path));
			writers.push(zw);
			let used = 22;
			// library.json, added last, is counted from the start
			let entries = 1;
			for (let name of ["data.json", ...chunkNames]) {
				zw.addEntryFile(name, DEFLATE, Zotero.File.pathToFile(P.join(tmp, name)), false);
				used += zw.getEntry(name).size + this._entryOverhead(name);
				entries++;
			}
			// Room for library.json, which is written last because it names the parts
			let loose = files.filter(f => f.size + this._entryOverhead(f.entry) + 22 > this.PART_MAX_BYTES);
			let packed = files.filter(f => !loose.includes(f));
			let guessParts = Math.ceil(totalBytes / this.PART_MAX_BYTES) + 2;
			used += 2048 + 160 * guessParts + loose.reduce((sum, f) => sum + 200 + 2 * f.entry.length, 0);

			// ---- the files, in parts
			let part = 1;
			let done = 0;
			let batch = [];
			let batchBytes = 0;
			let flush = async () => {
				if (!batch.length) {
					return;
				}
				let current = batch;
				batch = [];
				batchBytes = 0;
				let queued = [];
				for (let f of current) {
					// A file that has gone or can't be read since it was listed is
					// reported, not an error
					if (!(await this._readable(f.path))) {
						f.gone = true;
						continue;
					}
					zw.addEntryFile(f.entry, NONE, Zotero.File.pathToFile(f.path), true);
					queued.push(f);
				}
				if (queued.length) {
					try {
						await new Promise((resolve, reject) => {
							zw.processQueue({
								onStartRequest() {},
								onStopRequest(_request, status) {
									if (Components.isSuccessCode(status)) {
										resolve();
									}
									else {
										reject(new Error("zip write failed: 0x" + status.toString(16)));
									}
								},
							}, null);
						});
					}
					catch (e) {
						// One unreadable file fails the whole batch: add what is left one by one
						for (let f of queued) {
							try {
								if (!zw.hasEntry(f.entry)) {
									zw.addEntryFile(f.entry, NONE, Zotero.File.pathToFile(f.path), false);
								}
							}
							catch (e2) {
								f.gone = true;
							}
						}
					}
				}
				done += current.reduce((sum, f) => sum + f.size, 0);
				onProgress(done, totalBytes, "files");
				check();
			};
			for (let f of packed) {
				let cost = f.size + this._entryOverhead(f.entry);
				if (entries && (used + cost > this.PART_MAX_BYTES || entries + 1 > this.PART_MAX_FILES)) {
					await flush();
					if (part > 1) {
						zw.close();
					}
					part++;
					let partPath = P.join(dir, this._partName(base, part));
					partPaths.push(partPath);
					made.push(saving(partPath));
					zw = this._zipWriter(saving(partPath));
					writers.push(zw);
					used = 22;
					entries = 0;
				}
				batch.push(f);
				batchBytes += f.size;
				used += cost;
				entries++;
				if (batch.length >= this.BATCH_FILES || batchBytes >= this.BATCH_BYTES) {
					await flush();
				}
			}
			await flush();
			if (part > 1) {
				zw.close();
			}

			// ---- files too big for any part travel beside the parts
			let looseInfo = [];
			let loosePaths = [];
			for (let f of loose) {
				check();
				if (!(await this._readable(f.path))) {
					f.gone = true;
					continue;
				}
				let name = `${base}.${f.key}.${P.filename(f.path)}`;
				let dest = P.join(dir, name);
				made.push(saving(dest));
				await IO.copy(f.path, saving(dest));
				looseInfo.push({
					key: f.key,
					entry: f.entry,
					name,
					bytes: (await IO.stat(saving(dest))).size,
					md5: await Zotero.Utilities.Internal.md5Async(saving(dest)),
				});
				loosePaths.push(dest);
				done += f.size;
				onProgress(done, totalBytes, "files");
			}
			let goneKeys = new Set(files.filter(f => f.gone && f.main).map(f => f.key));
			fileCount -= goneKeys.size;
			missingFiles += goneKeys.size;

			// ---- the header, last, into part 1
			let partInfo = [];
			for (let i = 1; i < partPaths.length; i++) {
				partInfo.push({
					name: P.filename(partPaths[i]),
					bytes: (await IO.stat(saving(partPaths[i]))).size,
				});
			}
			let header = {
				kind: this.KIND,
				format: this.FORMAT,
				name: library.name,
				sourceLibraryURI: Zotero.URI.getLibraryURI(libraryID),
				zoteroVersion: Zotero.version,
				schemaVersion: Zotero.Schema.globalSchemaVersion,
				pluginVersion: ZoteroMultipleLibraries.version,
				saved: new Date().toISOString(),
				counts: {
					collections: collections.length,
					searches: searches.length,
					items: items.length,
					binned,
					files: fileCount,
					missingFiles,
					linkedFiles,
				},
				itemChunks: chunkNames,
				parts: partInfo,
				loose: looseInfo,
			};
			await IO.writeUTF8(P.join(tmp, "library.json"), JSON.stringify(header, null, "\t"));
			writers[0].addEntryFile(
				"library.json", DEFLATE, Zotero.File.pathToFile(P.join(tmp, "library.json")), false
			);
			writers[0].close();
			writers = [];

			// ---- never hand over a part Zotero could not open again
			let bytes = 0;
			for (let p of partPaths) {
				let size = (await IO.stat(saving(p))).size;
				if (size > this.PART_MAX_BYTES) {
					throw new this.Error("too-big", P.filename(p));
				}
				bytes += size;
			}
			bytes += looseInfo.reduce((sum, f) => sum + f.bytes, 0);
			check();

			// ---- only now do the files get their real names, all of them or none
			let targets = [...partPaths, ...loosePaths];
			let mine = new Set([base, ...oldFiles].map(n => n.toLowerCase()));
			for (let p of targets) {
				// Never write over a file that the copy being replaced does not own
				if (!mine.has(P.filename(p).toLowerCase()) && await IO.exists(p)) {
					throw new this.Error("in-the-way", P.filename(p));
				}
			}
			let replaced = p => p + ".replaced";
			let aside = []; // the older copy's files, moved out of the way
			let placed = []; // the new copy's files, in place
			try {
				for (let name of [base, ...oldFiles]) {
					let p = P.join(dir, name);
					if (await IO.exists(p)) {
						await this._move(p, replaced(p));
						aside.push(p);
					}
				}
				// The first part names the others, so it goes last
				for (let p of [...targets.slice(1), targets[0]]) {
					await this._move(saving(p), p);
					placed.push(p);
				}
			}
			catch (e) {
				// Put the older copy back exactly as it was
				for (let p of placed) {
					await IO.remove(p, { ignoreAbsent: true }).catch(e2 => Zotero.logError(e2));
				}
				for (let p of aside) {
					await IO.move(replaced(p), p).catch(e2 => Zotero.logError(e2));
				}
				throw e;
			}
			made = [];
			for (let p of aside) {
				await IO.remove(replaced(p), { ignoreAbsent: true }).catch(e => Zotero.logError(e));
			}
			return {
				items: items.length,
				binned,
				files: fileCount,
				missingFiles,
				linkedFiles,
				bytes,
				parts: partPaths,
				loose: loosePaths,
			};
		}
		finally {
			for (let zw of writers) {
				try {
					zw.close();
				}
				catch (e) {}
			}
			for (let p of made) {
				try {
					await IO.remove(p, { ignoreAbsent: true });
				}
				catch (e) {
					Zotero.logError(e);
				}
			}
			await IO.remove(tmp, { recursive: true, ignoreAbsent: true });
		}
	},

	async _readEntryJSON(zr, entry, tmp) {
		let file = this._PathUtils.join(tmp, entry.replace(/[^A-Za-z0-9.-]/g, "_"));
		zr.extract(entry, Zotero.File.pathToFile(file));
		return JSON.parse(await this._IOUtils.readUTF8(file));
	},

	_plainName(name) {
		return typeof name == "string" && !!name && !/[\\/:\u0000-\u001f]/.test(name) && name != "." && name != "..";
	},

	/**
	 * Read and check a copy without making anything.
	 *
	 * @param {String} path - Any part of the copy
	 * @param {Object} [options]
	 * @return {Promise<Object>} The header from library.json
	 * @throws {Copy.Error} code "not-a-copy", "format-newer", "part-missing",
	 *     "damaged", "unknown-type" or "unknown-field"; `detail` names the file,
	 *     the type or the field
	 */
	async readHeader(path, options = {}) {
		return (await this._inspect(path, options)).header;
	},

	/**
	 * The name of the library a copy was saved from, without the full check
	 *
	 * @throws {Copy.Error} As readHeader(), for a file that is not a copy
	 */
	async readName(path) {
		return (await this._inspect(path, { headerOnly: true })).header.name;
	},

	/**
	 * readHeader(), also returning the keys of the stored attachments in the copy
	 *
	 * @param {Boolean} [options.headerOnly] - Read library.json and stop
	 * @return {Promise<Object>} { header, storedKeys, allKeys }
	 */
	async _inspect(path, { onProgress = () => {}, isCancelled = () => false, headerOnly = false } = {}) {
		const IO = this._IOUtils, P = this._PathUtils;
		path = this.firstPartPath(path);
		let dir = P.parent(path);
		let tmp = await this._tempDir();
		let open = [];
		try {
			let first;
			try {
				first = this._zipReader(path);
				open.push(first);
			}
			catch (e) {
				throw new this.Error("not-a-copy", P.filename(path));
			}
			let header;
			try {
				if (!first.hasEntry("library.json")) {
					throw new Error("no library.json");
				}
				header = await this._readEntryJSON(first, "library.json", tmp);
			}
			catch (e) {
				throw new this.Error("not-a-copy", P.filename(path));
			}
			if (!header || header.kind != this.KIND || !Number.isInteger(header.format) || header.format < 1) {
				throw new this.Error("not-a-copy", P.filename(path));
			}
			if (header.format > this.FORMAT) {
				throw new this.Error("format-newer", String(header.format));
			}
			if (!Array.isArray(header.parts) || !Array.isArray(header.loose)
					|| !Array.isArray(header.itemChunks) || typeof header.name != "string") {
				throw new this.Error("damaged", P.filename(path));
			}
			if (headerOnly) {
				return { header, storedKeys: [], allKeys: [] };
			}

			// Every part and loose file is there, whole
			for (let f of [...header.parts, ...header.loose]) {
				if (!f || !this._plainName(f.name)) {
					throw new this.Error("damaged", P.filename(path));
				}
				let p = P.join(dir, f.name);
				if (!(await IO.exists(p)) || (await IO.stat(p)).size != f.bytes) {
					throw new this.Error("part-missing", f.name);
				}
			}
			for (let f of header.loose) {
				// A loose file has no zip around it to check it
				if (f.md5 && await Zotero.Utilities.Internal.md5Async(P.join(dir, f.name)) != f.md5) {
					throw new this.Error("damaged", f.name);
				}
				if (isCancelled()) {
					throw new this.Error("cancelled");
				}
			}

			// Each zip passes its own check, entry by entry so the window keeps up
			let partPaths = [path, ...header.parts.map(f => P.join(dir, f.name))];
			for (let i = 0; i < partPaths.length; i++) {
				let zr = first;
				if (i > 0) {
					try {
						zr = this._zipReader(partPaths[i]);
						open.push(zr);
					}
					catch (e) {
						throw new this.Error("damaged", P.filename(partPaths[i]));
					}
				}
				let names = [];
				let en = zr.findEntries(null);
				while (en.hasMore()) {
					names.push(en.getNext());
				}
				let since = 0;
				for (let name of names) {
					if (name.endsWith("/")) {
						continue;
					}
					try {
						zr.test(name);
						since += zr.getEntry(name).realSize;
					}
					catch (e) {
						throw new this.Error("damaged", P.filename(partPaths[i]));
					}
					if (since > this.BATCH_BYTES) {
						since = 0;
						if (isCancelled()) {
							throw new this.Error("cancelled");
						}
						await this._pause();
					}
				}
				onProgress(i + 1, partPaths.length, "check");
			}

			// Nothing in it that this Zotero does not know
			for (let name of ["data.json", ...header.itemChunks]) {
				if (!this._plainName(name) || !first.hasEntry(name)) {
					throw new this.Error("damaged", P.filename(path));
				}
			}
			let storedKeys = [];
			let allKeys = [];
			let seen = new Set();
			for (let name of header.itemChunks) {
				let chunk = await this._readEntryJSON(first, name, tmp);
				if (!Array.isArray(chunk)) {
					throw new this.Error("damaged", P.filename(path));
				}
				for (let json of chunk) {
					if (!json || !/^[A-Z0-9]{8}$/.test(json.key || "") || seen.has(json.key)) {
						throw new this.Error("damaged", P.filename(path));
					}
					seen.add(json.key);
					if (!Zotero.ItemTypes.getID(json.itemType)) {
						throw new this.Error("unknown-type", String(json.itemType));
					}
					// A field this Zotero does not know: found here, on an item that
					// is never saved, and not after the library has been made
					try {
						let trial = Object.assign({}, json);
						for (let field of ["parentItem", "collections", "relations", "inPublications", "md5", "mtime"]) {
							delete trial[field];
						}
						new Zotero.Item().fromJSON(trial, { strict: true });
					}
					catch (e) {
						throw new this.Error("unknown-field", String(e && e.message || e));
					}
					if (json.itemType == "attachment" && this.STORED_LINK_MODES.includes(json.linkMode)) {
						storedKeys.push(json.key);
					}
					allKeys.push(json.key);
				}
			}
			return { header, storedKeys, allKeys };
		}
		finally {
			this._closeReaders(open);
			await IO.remove(tmp, { recursive: true, ignoreAbsent: true });
		}
	},

	/**
	 * Where an entry of a copy belongs in a library, or null for anything
	 * that is not a file of a stored attachment there.
	 */
	_destination(libraryID, entry, rekey) {
		let m = /^files\/([A-Z0-9]{8})\/(.+)$/.exec(entry);
		if (!m) {
			return null;
		}
		let segments = m[2].split("/");
		if (!segments.every(s => this._plainName(s))) {
			return null;
		}
		let key = rekey.get(m[1]) || m[1];
		let item = Zotero.Items.getByLibraryAndKey(libraryID, key);
		if (!item || !item.isStoredFileAttachment()) {
			return null;
		}
		let storageDir = Zotero.Attachments.getStorageDirectory(item).path;
		return { key, storageDir, path: this._PathUtils.join(storageDir, ...segments) };
	},

	/**
	 * A new key for every stored attachment of a copy (see the top of this
	 * file), in use nowhere on this computer and nowhere in the copy
	 *
	 * @param {String[]} storedKeys
	 * @param {String[]} allKeys - Every item key in the copy
	 * @return {Promise<Map<String, String>>} old key -> new key
	 */
	async _newKeys(storedKeys, allKeys) {
		let taken = new Set(allKeys);
		let rekey = new Map();
		for (let key of storedKeys) {
			let fresh;
			do {
				fresh = Zotero.DataObjectUtilities.generateKey();
			}
			while (taken.has(fresh)
				|| await Zotero.DB.valueQueryAsync("SELECT COUNT(*) FROM items WHERE key=?", fresh)
				|| await this._IOUtils.exists(Zotero.Attachments.getStorageDirectoryByLibraryAndKey(0, fresh).path));
			taken.add(fresh);
			rekey.set(key, fresh);
		}
		return rekey;
	},

	/**
	 * Libraries that an open was still making when Zotero quit or crashed:
	 * remove them, so that half a library is never taken for a whole one.
	 * The copy they came from is untouched and can be opened again.
	 *
	 * @return {Promise<String[]>} Names of the libraries removed
	 */
	async removeIncomplete() {
		const ZML = ZoteroMultipleLibraries;
		let removed = [];
		for (let library of ZML.Libraries.getLocal()) {
			if (!ZML.Settings.get(library.libraryID).copyIncomplete || this._opening.has(library.libraryID)) {
				continue;
			}
			try {
				// Zotero's own deletion leaves the folders of pictures in notes behind
				let keys = await Zotero.DB.columnQueryAsync(
					"SELECT key FROM items JOIN itemAttachments USING (itemID) WHERE libraryID=? AND linkMode=?",
					[library.libraryID, Zotero.Attachments.LINK_MODE_EMBEDDED_IMAGE]
				);
				let name = library.name;
				await ZML.Libraries.erase(library);
				for (let key of keys) {
					await this._IOUtils.remove(
						Zotero.Attachments.getStorageDirectoryByLibraryAndKey(0, key).path,
						{ recursive: true, ignoreAbsent: true }
					);
				}
				removed.push(name);
				ZML.Util.log(`removed "${name}", left half made by an interrupted open of a library copy`);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}
		return removed;
	},

	// Libraries being made by open() right now
	_opening: new Set(),

	/**
	 * Open a copy as a new library of its own. If anything fails, or the user
	 * cancels, no library is left behind.
	 *
	 * @param {String} path - Any part of the copy
	 * @param {String} name - Name for the new library
	 * @param {Object} [options]
	 * @param {Function} [options.onProgress] - (done, total, phase), phase "check", "data" or "files"
	 * @param {Function} [options.isCancelled]
	 * @return {Promise<Object>} { library, items, files, missingFiles,
	 *     skippedLinked, skippedWithLinked, rekeyed }
	 */
	async open(path, name, { onProgress = () => {}, isCancelled = () => false } = {}) {
		const ZML = ZoteroMultipleLibraries;
		const IO = this._IOUtils, P = this._PathUtils;
		path = this.firstPartPath(path);
		let dir = P.parent(path);
		let check = () => {
			if (isCancelled()) {
				throw new this.Error("cancelled");
			}
		};
		let { header, storedKeys, allKeys } = await this._inspect(path, { onProgress, isCancelled });
		check();
		let rekey = await this._newKeys(storedKeys, allKeys);
		let library = await ZML.Libraries.create(name);
		let libraryID = library.libraryID;
		this._opening.add(libraryID);
		// If Zotero quits before this is cleared, the next start removes the library
		await ZML.Settings.update(libraryID, (config) => {
			config.copyIncomplete = true;
		});
		let madeDirs = new Set();
		let open = [];
		let tmp = await this._tempDir();
		try {
			let first = this._zipReader(path);
			open.push(first);
			let data = await this._readEntryJSON(first, "data.json", tmp);
			let source = header.sourceLibraryURI;
			let target = Zotero.URI.getLibraryURI(libraryID);
			let replaces = Zotero.Relations.replacedItemPredicate;
			let related = Zotero.Relations.relatedItemPredicate;
			let relationsFor = (json) => {
				let out = {};
				for (let [predicate, value] of Object.entries(json.relations || {})) {
					out[predicate] = (Array.isArray(value) ? value : [value]).map((uri) => {
						// Only "related" links are between items of this library; a
						// record of what an item replaced, say, must stay as it is
						if (predicate != related || !source || typeof uri != "string"
								|| !uri.startsWith(source + "/")) {
							return uri;
						}
						let m = /^\/items\/([A-Z0-9]{8})$/.exec(uri.slice(source.length));
						return m && rekey.has(m[1])
							? `${target}/items/${rekey.get(m[1])}`
							: target + uri.slice(source.length);
					});
				}
				// A link to the original finds the copy when the original is not on
				// this computer (Word citations are looked up this way)
				// (not when the new library has the address the old one had, and
				// the item its old key: it would replace itself)
				if (source && (source != target || rekey.has(json.key))) {
					out[replaces] = [...(out[replaces] || []), `${source}/items/${json.key}`];
				}
				return out;
			};
			let queue = new Zotero.Notifier.Queue();
			let saveOptions = { skipSelect: true, skipDateModifiedUpdate: true, notifierQueue: queue };
			let make = async (ObjectClass, key) => {
				let obj = new ObjectClass();
				obj.libraryID = libraryID;
				obj.key = key;
				await obj.loadPrimaryData();
				return obj;
			};

			// ---- collections (parents first), then saved searches
			await Zotero.DB.executeTransaction(async () => {
				let pending = (data.collections || []).slice();
				let have = new Set();
				while (pending.length) {
					let ready = pending.filter(j => !j.parentCollection || have.has(j.parentCollection));
					if (!ready.length) {
						throw new this.Error("damaged", P.filename(path));
					}
					for (let json of ready) {
						let collection = await make(Zotero.Collection, json.key);
						collection.fromJSON(json, { strict: true });
						await collection.save(saveOptions);
						have.add(json.key);
					}
					pending = pending.filter(j => !have.has(j.key));
				}
				for (let json of data.searches || []) {
					let search = await make(Zotero.Search, json.key);
					search.fromJSON(json, { strict: true });
					await search.save(saveOptions);
				}
			});

			// ---- items, parents first
			let total = header.counts && header.counts.items || 0;
			let itemCount = 0;
			let have = new Set();
			let waiting = [];
			// Zotero does not allow linked files outside My Library, so a link
			// from there is left out, with anything attached to it, and counted
			let skipped = new Set();
			let skippedLinked = 0;
			let leaveOut = (json) => {
				if (json.itemType == "attachment" && json.linkMode == "linked_file") {
					skippedLinked++;
				}
				else if (!json.parentItem || !skipped.has(json.parentItem)) {
					return false;
				}
				skipped.add(json.key);
				return true;
			};
			// Saving an item normally makes Zotero read it back from the database
			// several times, which is most of the time an open takes. Zotero's own
			// sync avoids that when it fills a library (skipCache) and loads the
			// items in bulk afterwards; so does this. A parent has to be loaded
			// before its children are saved, and the copy lists parents first, so
			// that comes to one bulk load for each level (item, attachment or
			// note, annotation).
			let itemOptions = Object.assign({ skipCache: true }, saveOptions);
			let unloadedIDs = [];
			let unloadedKeys = new Set();
			let loadSaved = async () => {
				for (let start = 0; start < unloadedIDs.length; start += 500) {
					let ids = unloadedIDs.slice(start, start + 500);
					// Zotero leaves a row behind when an item in My Publications is
					// deleted for good, and a new item that later gets the same number
					// is then taken to be in My Publications, which outside My Library
					// makes it impossible to save. None of these items can be in My
					// Publications, so any such row is a leftover.
					await Zotero.DB.queryAsync(
						`DELETE FROM publicationsItems WHERE itemID IN (${ids.map(id => parseInt(id)).join(",")})`
					);
					await Zotero.Items.loadAll(libraryID, ids);
				}
				unloadedIDs = [];
				unloadedKeys.clear();
			};
			let batch = [];
			let batchKeys = new Set();
			let saveBatch = async () => {
				if (!batch.length) {
					return;
				}
				check();
				let list = batch;
				batch = [];
				batchKeys = new Set();
				let ids = [];
				await Zotero.DB.executeTransaction(async () => {
					for (let json of list) {
						let item = await make(Zotero.Item, rekey.get(json.key) || json.key);
						let copy = Object.assign({}, json, { relations: relationsFor(json) });
						if (rekey.has(json.parentItem)) {
							copy.parentItem = rekey.get(json.parentItem);
						}
						if (rekey.size && json.itemType == "note" && typeof json.note == "string") {
							// Pictures in a note are attachments, named in its HTML by key
							copy.note = json.note.replace(
								/(data-attachment-key=")([A-Z0-9]{8})(")/g,
								(all, pre, key, post) => pre + (rekey.get(key) || key) + post
							);
						}
						// Not meaningful outside the library the copy came from
						delete copy.inPublications;
						delete copy.md5;
						delete copy.mtime;
						item.fromJSON(copy, { strict: true });
						ids.push(await item.save(itemOptions));
					}
				});
				unloadedIDs.push(...ids);
				for (let json of list) {
					have.add(json.key);
					unloadedKeys.add(json.key);
				}
				itemCount += list.length;
				onProgress(itemCount, total, "data");
				await this._pause();
				if (unloadedIDs.length >= this.ITEMS_PER_LOAD) {
					await loadSaved();
				}
			};
			// An item whose parent is already made; false if the parent is not
			let take = async (json) => {
				if (json.parentItem) {
					if (batchKeys.has(json.parentItem)) {
						await saveBatch();
					}
					if (!have.has(json.parentItem)) {
						return false;
					}
					if (unloadedKeys.has(json.parentItem)) {
						await saveBatch();
						await loadSaved();
					}
				}
				batch.push(json);
				batchKeys.add(json.key);
				if (batch.length >= this.ITEMS_PER_TRANSACTION) {
					await saveBatch();
				}
				return true;
			};
			for (let chunkName of header.itemChunks) {
				let chunk = await this._readEntryJSON(first, chunkName, tmp);
				for (let json of chunk) {
					if (!leaveOut(json) && !(await take(json))) {
						waiting.push(json);
					}
				}
			}
			await saveBatch();
			// Children that came before their parents (not in a copy this plugin wrote)
			while (waiting.length) {
				let left = [];
				let placed = 0;
				for (let json of waiting) {
					if (leaveOut(json)) {
						placed++;
					}
					else if (await take(json)) {
						placed++;
					}
					else {
						left.push(json);
					}
				}
				await saveBatch();
				if (!placed) {
					throw new this.Error("damaged", P.filename(path));
				}
				waiting = left;
			}
			await loadSaved();

			// ---- files
			let withFile = new Set();
			let partPaths = [path, ...header.parts.map(f => P.join(dir, f.name))];
			let place = async (entry, write) => {
				let dest = this._destination(libraryID, entry, rekey);
				if (!dest) {
					return;
				}
				if (!madeDirs.has(dest.storageDir)) {
					// Never a folder that was here before (see _newKeys)
					if (await IO.exists(dest.storageDir)) {
						throw new this.Error("folder-in-use", dest.key);
					}
					madeDirs.add(dest.storageDir);
				}
				await IO.makeDirectory(P.parent(dest.path), { createAncestors: true });
				await write(dest.path);
				withFile.add(dest.key);
			};
			for (let i = 0; i < partPaths.length; i++) {
				let zr = first;
				if (i > 0) {
					zr = this._zipReader(partPaths[i]);
					open.push(zr);
				}
				let names = [];
				let en = zr.findEntries("files/*");
				while (en.hasMore()) {
					names.push(en.getNext());
				}
				let since = 0;
				for (let entry of names) {
					if (entry.endsWith("/")) {
						continue;
					}
					let info = zr.getEntry(entry);
					// A symbolic link in a zip could lead a later entry outside the
					// storage folder; a copy this plugin wrote has none
					if ((info.permissions & 0o170000) == 0o120000) {
						continue;
					}
					await place(entry, async (dest) => {
						zr.extract(entry, Zotero.File.pathToFile(dest));
						since += info.realSize;
					});
					if (since > this.BATCH_BYTES) {
						since = 0;
						check();
						await this._pause();
					}
				}
				check();
				onProgress(i + 1, partPaths.length + header.loose.length, "files");
			}
			for (let i = 0; i < header.loose.length; i++) {
				let f = header.loose[i];
				await place(f.entry, dest => IO.copy(P.join(dir, f.name), dest));
				check();
				onProgress(partPaths.length + i + 1, partPaths.length + header.loose.length, "files");
			}

			// ---- what lives outside the items
			let tagColors = data.settings && data.settings.tagColors;
			if (Array.isArray(tagColors) && tagColors.length) {
				await Zotero.SyncedSettings.set(libraryID, "tagColors", tagColors);
			}
			check();
			await Zotero.Notifier.commit(queue);
			let stored = (await Zotero.Items.getAll(libraryID, false, true))
				.filter(item => item.isStoredFileAttachment());
			await ZML.Settings.update(libraryID, (config) => {
				config.copyIncomplete = false;
			});
			// From here on the library stays. Last pages read are kept by Zotero
			// in My Library's settings, so they are written only now, when
			// nothing can undo the library any more.
			for (let [key, page] of Object.entries(data.lastPages || {})) {
				let item = Zotero.Items.getByLibraryAndKey(libraryID, rekey.get(key) || key);
				if (item && item.isFileAttachment()) {
					try {
						await item.setAttachmentLastPageIndex(page);
					}
					catch (e) {
						Zotero.logError(e);
					}
				}
			}
			this._indexLater(stored.filter(item => withFile.has(item.key)).map(item => item.id));
			return {
				library,
				items: itemCount,
				files: withFile.size,
				missingFiles: stored.length - withFile.size,
				skippedLinked,
				skippedWithLinked: skipped.size - skippedLinked,
				rekeyed: rekey.size,
			};
		}
		catch (e) {
			this._closeReaders(open.splice(0));
			for (let storageDir of madeDirs) {
				try {
					await IO.remove(storageDir, { recursive: true, ignoreAbsent: true });
				}
				catch (e2) {
					Zotero.logError(e2);
				}
			}
			try {
				await ZML.Libraries.erase(library);
			}
			catch (e2) {
				Zotero.logError(e2);
			}
			throw e;
		}
		finally {
			this._opening.delete(libraryID);
			this._closeReaders(open);
			await IO.remove(tmp, { recursive: true, ignoreAbsent: true });
		}
	},

	/**
	 * Rebuild the search index for newly placed files, in the background
	 */
	_indexLater(itemIDs) {
		(async () => {
			for (let start = 0; start < itemIDs.length; start += 20) {
				if (!ZoteroMultipleLibraries.started) {
					return;
				}
				let ids = itemIDs.slice(start, start + 20).filter(id => Zotero.Items.exists(id));
				if (ids.length) {
					await Zotero.FullText.indexItems(ids, { ignoreErrors: true });
				}
			}
		})().catch(e => Zotero.logError(e));
	},
};
