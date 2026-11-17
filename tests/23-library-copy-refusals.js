// Smoke test: a library copy that can't be trusted is refused and leaves nothing
// behind; so does a cancelled save or open — run with
// tools/zml-exec.sh -f tests/23-library-copy-refusals.js
const ZML = Zotero.MultipleLibraries;
const Copy = ZML.Copy;
const Cc = Components.classes, Ci = Components.interfaces;
const NAMES = ["CP R", "CP R 2", "CP R 3", "CP R X", "CP R Mine", "CP R Half", "CP R Whole"];
let out = {};
async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
}
let tmp = PathUtils.join(PathUtils.tempDir, "zml-copy-23");
let good = PathUtils.join(tmp, "CP R.zotlib");
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
let storageRoot = Zotero.getStorageDirectory().path;
let storageNames = async () => (await IOUtils.getChildren(storageRoot)).map(p => PathUtils.filename(p)).sort().join(",");
let libraryCount = () => ZML.Libraries.getAll().length;
let code = async (fn) => {
	try {
		await fn();
		return "no error";
	}
	catch (e) {
		return e.code ? e.code + (e.detail ? ":" + e.detail : "") : String(e);
	}
};
// A fresh copy of the good file, with one JSON entry changed
let variant = async (name, entry, mutate) => {
	let path = PathUtils.join(tmp, name + ".zotlib");
	await IOUtils.copy(good, path);
	if (entry) {
		let zr = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
		zr.open(Zotero.File.pathToFile(path));
		let file = PathUtils.join(tmp, name + "-" + entry);
		zr.extract(entry, Zotero.File.pathToFile(file));
		zr.close();
		let json = JSON.parse(await IOUtils.readUTF8(file));
		json = mutate(json) || json;
		await IOUtils.writeUTF8(file, JSON.stringify(json));
		let zw = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
		zw.open(Zotero.File.pathToFile(path), 0x04);
		zw.removeEntry(entry, false);
		zw.addEntryFile(entry, Ci.nsIZipWriter.COMPRESSION_DEFAULT, Zotero.File.pathToFile(file), false);
		zw.close();
	}
	return path;
};
// One refusal: the error code, and that no library or storage folder was made
let refused = async (path) => {
	let libraries = libraryCount(), storage = await storageNames();
	let result = await code(() => Copy.open(path, "CP R X"));
	return { result, clean: libraryCount() == libraries && (await storageNames()) == storage };
};
let mine = [];
try {
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
	await IOUtils.makeDirectory(tmp);
	let A = await ZML.Libraries.create("CP R");
	let book = new Zotero.Item("book"); book.libraryID = A.libraryID; book.setField("title", "Refusal book"); await book.saveTx();
	let pdfPath = PathUtils.join(tmp, "paper.pdf");
	await IOUtils.writeUTF8(pdfPath, PDF);
	let att = await Zotero.Attachments.importFromFile({ file: pdfPath, libraryID: A.libraryID, parentItemID: book.id, contentType: "application/pdf" });
	for (let i = 0; i < 12; i++) {
		let extra = new Zotero.Item("journalArticle"); extra.libraryID = A.libraryID; extra.setField("title", "Extra " + i); await extra.saveTx();
	}
	await Copy.save(A.libraryID, good);

	// ---- copies that must be refused
	out.formatNewer = await refused(await variant("newer", "library.json", (h) => { h.format = 2; }));
	out.unknownType = await refused(await variant("hologram", "items-0001.json", (items) => { items[1].itemType = "hologram"; }));
	out.wrongKind = await refused(await variant("kind", "library.json", (h) => { h.kind = "something-else"; }));
	out.duplicateKey = await refused(await variant("dup", "items-0001.json", (items) => { items[2].key = items[1].key; }));
	out.orphan = await refused(await variant("orphan", "items-0001.json", (items) => { items.find(j => j.itemType == "attachment").parentItem = "QQQQQQQQ"; }));
	out.unknownField = await refused(await variant("field", "items-0001.json", (items) => { items[1].madeUpField = "x"; }));
	out.pathInHeader = await refused(await variant("escape", "library.json", (h) => { h.parts = [{ name: "..\\..\\elsewhere.zotlib.002", bytes: 1 }]; }));
	let damaged = await variant("damaged");
	let bytes = await IOUtils.read(damaged);
	let at = -1;
	for (let i = 0; i < bytes.length - 8 && at < 0; i++) {
		if (bytes[i] == 0x25 && bytes[i + 1] == 0x50 && bytes[i + 2] == 0x44 && bytes[i + 3] == 0x46) {
			at = i;
		}
	}
	bytes[at + 20] ^= 0xff; bytes[at + 21] ^= 0xff;
	await IOUtils.write(damaged, bytes);
	out.damaged = await refused(damaged);
	let text = PathUtils.join(tmp, "text.zotlib");
	await IOUtils.writeUTF8(text, "this is not a library copy\n");
	out.notACopy = await refused(text);
	let plainZip = PathUtils.join(tmp, "plain.zotlib");
	let zw = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
	zw.open(Zotero.File.pathToFile(plainZip), 0x04 | 0x08 | 0x20);
	zw.addEntryFile("readme.txt", Ci.nsIZipWriter.COMPRESSION_NONE, Zotero.File.pathToFile(text), false);
	zw.close();
	out.plainZip = await refused(plainZip);
	out.refusalsPass = out.formatNewer.result == "format-newer:2" && out.unknownType.result == "unknown-type:hologram"
		&& out.wrongKind.result == "not-a-copy:kind.zotlib" && out.duplicateKey.result == "damaged:dup.zotlib"
		&& out.orphan.result == "damaged:orphan.zotlib" && out.unknownField.result.startsWith("unknown-field:")
		&& out.unknownField.result.includes("madeUpField")
		&& out.pathInHeader.result == "damaged:escape.zotlib" && out.damaged.result == "damaged:damaged.zotlib"
		&& out.notACopy.result == "not-a-copy:text.zotlib" && out.plainZip.result == "not-a-copy:plain.zotlib"
		&& [out.formatNewer, out.unknownType, out.wrongKind, out.duplicateKey, out.orphan, out.unknownField,
			out.pathInHeader, out.damaged, out.notACopy, out.plainZip].every(r => r.clean);

	// ---- entries that are not a file of an attachment in the copy are ignored
	let hostile = await variant("hostile");
	let small = PathUtils.join(tmp, "small.txt");
	await IOUtils.writeUTF8(small, "should not land anywhere");
	let added = {};
	zw = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
	zw.open(Zotero.File.pathToFile(hostile), 0x04);
	for (let entry of ["files/../evil1.txt", `files/${att.key}/../../evil2.txt`, "files/ZZZZZZZZ/x.pdf",
		"other/x.txt", `files/${book.key}/x.pdf`, `files/${att.key}/a:b.txt`, `files/${att.key}/sub/ok.txt`]) {
		try {
			zw.addEntryFile(entry, Ci.nsIZipWriter.COMPRESSION_NONE, Zotero.File.pathToFile(small), false);
			added[entry] = true;
		}
		catch (e) {
			added[entry] = false;
		}
	}
	zw.close();
	let storageBefore = await storageNames();
	let opened = await Copy.open(hostile, "CP R 2");
	let items = await Zotero.Items.getAll(opened.library.libraryID, false, true);
	let pdf = items.find(i => i.isStoredFileAttachment());
	let pdfDir = Zotero.Attachments.getStorageDirectory(pdf).path;
	let newFolders = (await storageNames()).split(",").filter(n => !storageBefore.split(",").includes(n));
	let dataDir = PathUtils.parent(storageRoot);
	out.hostile = {
		added,
		newFolders: newFolders.length,
		onlyThePdfFolder: newFolders.join() == pdf.key,
		pdfThere: await pdf.fileExists(),
		subfolderKept: await IOUtils.exists(PathUtils.join(pdfDir, "sub", "ok.txt")),
		inPdfDir: (await IOUtils.getChildren(pdfDir)).map(p => PathUtils.filename(p)).filter(n => !n.startsWith(".")).sort(),
		strays: [PathUtils.join(storageRoot, "evil1.txt"), PathUtils.join(storageRoot, "evil2.txt"),
			PathUtils.join(dataDir, "evil1.txt"), PathUtils.join(dataDir, "evil2.txt"),
			PathUtils.join(PathUtils.parent(pdfDir), "evil2.txt")],
	};
	let strays = [];
	for (let p of out.hostile.strays) {
		if (await IOUtils.exists(p)) {
			strays.push(p);
		}
	}
	out.hostile.strays = strays;
	out.hostilePass = out.hostile.onlyThePdfFolder && out.hostile.pdfThere && out.hostile.subfolderKept
		&& out.hostile.inPdfDir.join() == "paper.pdf,sub" && !strays.length
		// every hostile entry really was in the zip
		&& Object.keys(added).length == 7 && Object.values(added).every(Boolean);

	// ---- the same copy opened again: a second library with its own file
	let second = await Copy.open(good, "CP R 3");
	let pdf2 = (await Zotero.Items.getAll(second.library.libraryID, false, true)).find(i => i.isStoredFileAttachment());
	out.twice = {
		keys: [att.key, pdf.key, pdf2.key],
		allThere: (await att.fileExists()) && (await pdf.fileExists()) && (await pdf2.fileExists()),
	};
	await ZML.Libraries.erase(second.library);
	out.twice.othersSurvive = (await att.fileExists()) && (await pdf.fileExists()) && !(await IOUtils.exists(Zotero.Attachments.getStorageDirectory(pdf2).path));
	await ZML.Libraries.erase(opened.library);
	out.twicePass = new Set(out.twice.keys).size == 3 && out.twice.allThere && out.twice.othersSurvive && await att.fileExists();

	// ---- cancel while opening: no library, no folders
	let libraries = libraryCount(), storage = await storageNames();
	for (let phase of ["check", "data"]) {
		let stop = false;
		out["cancelOpen_" + phase] = await code(() => Copy.open(good, "CP R X", {
			onProgress: (d, t, p) => { stop = stop || p == phase; },
			isCancelled: () => stop,
		}));
	}
	// …and after the files are placed
	let stopLate = false;
	out.cancelOpen_files = await code(() => Copy.open(good, "CP R X", {
		onProgress: (d, t, p) => { stopLate = stopLate || p == "files"; },
		isCancelled: () => stopLate,
	}));
	out.cancelOpenClean = libraryCount() == libraries && (await storageNames()) == storage;

	// ---- cancel while saving, and a place that can't be written: nothing left
	let dest = PathUtils.join(tmp, "out");
	await IOUtils.makeDirectory(dest);
	for (let phase of ["data", "files"]) {
		let stop = false;
		out["cancelSave_" + phase] = await code(() => Copy.save(A.libraryID, PathUtils.join(dest, "x.zotlib"), {
			onProgress: (d, t, p) => { stop = stop || p == phase; },
			isCancelled: () => stop,
		}));
	}
	out.cancelSaveLeft = (await IOUtils.getChildren(dest)).map(p => PathUtils.filename(p));
	out.noFolder = await code(() => Copy.save(A.libraryID, PathUtils.join(tmp, "no-such-folder", "x.zotlib")));
	out.noFolderMade = await IOUtils.exists(PathUtils.join(tmp, "no-such-folder"));
	out.noSuchLibrary = await code(() => Copy.save(987654321, PathUtils.join(dest, "y.zotlib")));
	// A cancelled save over an existing copy leaves that copy as it was
	let goodBytes = (await IOUtils.stat(good)).size;
	let stopOver = false;
	let savingSeen = false;
	out.cancelOver = await code(() => Copy.save(A.libraryID, good, {
		// stop once the new copy's file is being written beside the old one
		onProgress: (d, t, p) => {
			if (p == "files") {
				stopOver = true;
				savingSeen = savingSeen || Zotero.File.pathToFile(good + ".saving").exists();
			}
		},
		isCancelled: () => stopOver,
	}));
	out.cancelOverWasWriting = savingSeen;
	out.cancelOverLeft = (await IOUtils.getChildren(tmp)).map(p => PathUtils.filename(p)).filter(n => /\.(saving|replaced)$/.test(n));
	out.cancelOverKept = (await IOUtils.stat(good)).size == goodBytes && (await code(() => Copy.readHeader(good))) == "no error";
	out.cancelPass = out.cancelOpen_check == "cancelled" && out.cancelOpen_data == "cancelled"
		&& out.cancelOpen_files == "cancelled" && out.cancelOpenClean
		&& out.cancelSave_data == "cancelled" && out.cancelSave_files == "cancelled" && !out.cancelSaveLeft.length
		&& out.noFolder.startsWith("cannot-write") && !out.noFolderMade && out.noSuchLibrary == "not-a-library"
		&& out.cancelOver == "cancelled" && out.cancelOverKept && out.cancelOverWasWriting && !out.cancelOverLeft.length;

	// ---- a library left half made by an open that Zotero's exit interrupted is removed at the next start
	let half = await ZML.Libraries.create("CP R Half");
	let halfBook = new Zotero.Item("book"); halfBook.libraryID = half.libraryID; halfBook.setField("title", "Half"); await halfBook.saveTx();
	let halfAtt = await Zotero.Attachments.importFromFile({ file: pdfPath, libraryID: half.libraryID, parentItemID: halfBook.id, contentType: "application/pdf" });
	let halfDir = Zotero.Attachments.getStorageDirectory(halfAtt).path;
	await ZML.Settings.update(half.libraryID, (c) => { c.copyIncomplete = true; });
	let whole = await ZML.Libraries.create("CP R Whole");
	let removed = await Copy.removeIncomplete();
	out.incomplete = {
		removed,
		halfGone: !ZML.Libraries.getAll().some(l => l.name == "CP R Half"),
		halfFilesGone: !(await IOUtils.exists(halfDir)),
		wholeKept: ZML.Libraries.getAll().some(l => l.name == "CP R Whole"),
		originalKept: ZML.Libraries.getAll().some(l => l.name == "CP R") && await att.fileExists(),
	};
	out.incompletePass = removed.join() == "CP R Half" && out.incomplete.halfGone && out.incomplete.halfFilesGone
		&& out.incomplete.wholeKept && out.incomplete.originalKept;

	// ---- from My Library: a linked file can't live in this kind of library, so
	// it is left out with its highlights and counted; "My Publications" is dropped
	let userLib = Zotero.Libraries.userLibraryID;
	let mineBook = new Zotero.Item("book"); mineBook.libraryID = userLib; mineBook.setField("title", "ZML copy test book");
	await mineBook.saveTx(); mine.push(mineBook);
	mineBook.inPublications = true; await mineBook.saveTx();
	let linked = await Zotero.Attachments.linkFromFile({ file: pdfPath, parentItemID: mineBook.id });
	let ann = new Zotero.Item("annotation"); ann.libraryID = userLib; ann.parentID = linked.id;
	ann.annotationType = "highlight"; ann.annotationText = "on a linked file"; ann.annotationColor = "#ffd400";
	ann.annotationSortIndex = "00000|000000|00000"; ann.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[1, 1, 2, 2]] });
	await ann.saveTx();
	let minePath = PathUtils.join(tmp, "Mine.zotlib");
	let userBefore = (await Zotero.Items.getAll(userLib, false, true)).map(i => [i.key, i.dateModified, i.version, i.synced].join("/")).sort().join(";");
	let savedMine = await Copy.save(userLib, minePath);
	let openedMine = await Copy.open(minePath, "CP R Mine");
	let mineItems = await Zotero.Items.getAll(openedMine.library.libraryID, false, true);
	let copyBook = mineItems.find(i => i.isRegularItem() && i.getField("title") == "ZML copy test book");
	out.mine = {
		savedItems: savedMine.items, missing: savedMine.missingFiles,
		openedItems: openedMine.items, skippedLinked: openedMine.skippedLinked,
		skippedWithLinked: openedMine.skippedWithLinked, savedLinked: savedMine.linkedFiles,
		bookThere: !!copyBook, sameKey: !!copyBook && copyBook.key == mineBook.key,
		inPublications: copyBook ? copyBook.inPublications : null,
		linkedThere: mineItems.some(i => i.isAttachment() && i.attachmentLinkMode == Zotero.Attachments.LINK_MODE_LINKED_FILE),
		highlightThere: mineItems.some(i => i.isAnnotation() && i.annotationText == "on a linked file"),
		userLibraryUnchanged: userBefore == (await Zotero.Items.getAll(userLib, false, true)).map(i => [i.key, i.dateModified, i.version, i.synced].join("/")).sort().join(";"),
	};
	out.minePass = out.mine.bookThere && out.mine.sameKey && out.mine.inPublications === false
		&& out.mine.skippedLinked >= 1 && out.mine.skippedWithLinked >= 1
		&& out.mine.savedLinked == out.mine.skippedLinked && !out.mine.linkedThere && !out.mine.highlightThere
		&& out.mine.openedItems == mineItems.length && savedMine.items - out.mine.openedItems >= 2
		&& out.mine.userLibraryUnchanged;

	// ---- a leftover My Publications row for a number a new item is about to get
	let nextID = (await Zotero.DB.valueQueryAsync("SELECT MAX(itemID) FROM items")) + 1;
	let probe = new Zotero.Item("book"); probe.libraryID = A.libraryID; probe.setField("title", "probe"); await probe.saveTx();
	let ahead = [];
	for (let id = probe.id + 1; id <= probe.id + 40; id++) {
		ahead.push(id);
	}
	await Zotero.DB.queryAsync(`INSERT OR IGNORE INTO publicationsItems VALUES (${ahead.join("), (")})`);
	let third = await Copy.open(good, "CP R 3");
	let thirdItems = await Zotero.Items.getAll(third.library.libraryID, false, true);
	let hit = thirdItems.filter(i => ahead.includes(i.id));
	let editable = "no error";
	try {
		for (let item of hit.filter(i => i.isRegularItem())) {
			item.setField("title", item.getField("title") + " edited");
			await item.saveTx();
		}
	}
	catch (e) {
		editable = String(e);
	}
	out.leftover = { nextID, hit: hit.length, inPublications: hit.filter(i => i.inPublications).length, editable };
	await Zotero.DB.queryAsync(`DELETE FROM publicationsItems WHERE itemID IN (${ahead.join(",")})`);
	out.leftoverPass = hit.length > 0 && out.leftover.inPublications == 0 && editable == "no error";

	out.pass = out.refusalsPass && out.hostilePass && out.twicePass && out.cancelPass && out.incompletePass
		&& out.minePass && out.leftoverPass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	for (let item of mine) {
		try {
			// (Zotero leaves a row behind if an item is deleted while in My Publications)
			item.inPublications = false;
			await item.saveTx();
			await item.eraseTx();
		}
		catch (e) {}
	}
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
}
return out;
