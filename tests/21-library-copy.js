// Smoke test: a library saved to a .zotlib copy and opened as a new library is
// the same library — run with tools/zml-exec.sh -f tests/21-library-copy.js
const ZML = Zotero.MultipleLibraries;
const NAMES = ["CP A", "CP B"];
const ODD_NAME = "Übersicht – résumé 中文.pdf";
let out = {};
async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
}
let tmp = PathUtils.join(PathUtils.tempDir, "zml-copy-21");
let copyPath = PathUtils.join(tmp, "CP A.zotlib");
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
try {
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
	await IOUtils.makeDirectory(tmp);
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	let myLibraryBefore = (await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, true)).length;
	let A = await ZML.Libraries.create("CP A");
	let lib = A.libraryID;

	// ---- a small library with one of everything
	let col = new Zotero.Collection(); col.libraryID = lib; col.name = "Chapter 1"; await col.saveTx();
	let sub = new Zotero.Collection(); sub.libraryID = lib; sub.name = "Sub"; sub.parentID = col.id; await sub.saveTx();
	let binCol = new Zotero.Collection(); binCol.libraryID = lib; binCol.name = "Binned collection"; binCol.deleted = true; await binCol.saveTx();
	let book = new Zotero.Item("book"); book.libraryID = lib; book.setField("title", "CP book");
	book.setCreators([{ firstName: "Ada", lastName: "Lovelace", creatorType: "author" }]);
	book.addTag("methods"); book.addTag("auto", 1); book.setCollections([sub.id]);
	book.dateAdded = "2020-01-02 03:04:05"; book.dateModified = "2021-02-03 04:05:06";
	await book.saveTx({ skipDateModifiedUpdate: true });
	let art = new Zotero.Item("journalArticle"); art.libraryID = lib; art.setField("title", "CP article"); await art.saveTx();
	book.addRelatedItem(art); await book.saveTx({ skipDateModifiedUpdate: true });
	art.addRelatedItem(book); await art.saveTx();
	let binned = new Zotero.Item("book"); binned.libraryID = lib; binned.setField("title", "CP binned"); binned.deleted = true; await binned.saveTx();
	let note = new Zotero.Item("note"); note.libraryID = lib; note.parentID = book.id; note.setNote("<p>child note</p>"); await note.saveTx();
	let pdfPath = PathUtils.join(tmp, ODD_NAME);
	await IOUtils.writeUTF8(pdfPath, PDF);
	let att = await Zotero.Attachments.importFromFile({ file: pdfPath, libraryID: lib, parentItemID: book.id, contentType: "application/pdf" });
	let ann = new Zotero.Item("annotation"); ann.libraryID = lib; ann.parentID = att.id;
	ann.annotationType = "highlight"; ann.annotationText = "highlighted words"; ann.annotationComment = "my comment";
	ann.annotationColor = "#ffd400"; ann.annotationSortIndex = "00000|000000|00000"; ann.annotationPageLabel = "1";
	ann.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[10, 10, 50, 20]] }); ann.addTag("anntag"); await ann.saveTx();
	let png = Uint8Array.from(window.atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
	let imgNote = new Zotero.Item("note"); imgNote.libraryID = lib; imgNote.setNote("<p>pic</p>"); await imgNote.saveTx();
	let img = await Zotero.Attachments.importEmbeddedImage({ blob: new window.Blob([png], { type: "image/png" }), parentItemID: imgNote.id });
	imgNote.setNote(`<p>pic <img data-attachment-key="${img.key}" /></p>`); await imgNote.saveTx();
	// attachments with no file of their own, and one whose file is gone
	// (a linked file cannot exist in a group-type library; test 23 covers one from My Library)
	let linkedURL = await Zotero.Attachments.linkFromURL({ url: "https://example.org/page", parentItemID: art.id, title: "Linked page", contentType: "text/html" });
	let gonePath = PathUtils.join(tmp, "gone.pdf");
	await IOUtils.writeUTF8(gonePath, PDF + "gone");
	let gone = await Zotero.Attachments.importFromFile({ file: gonePath, libraryID: lib, parentItemID: art.id, contentType: "application/pdf" });
	await IOUtils.remove(await gone.getFilePathAsync());
	let s = new Zotero.Search(); s.libraryID = lib; s.name = "CP search"; s.addCondition("title", "contains", "CP"); s.addCondition("collection", "is", sub.key); await s.saveTx();
	let binSearch = new Zotero.Search(); binSearch.libraryID = lib; binSearch.name = "Binned search"; binSearch.addCondition("title", "contains", "x"); binSearch.deleted = true; await binSearch.saveTx();
	await Zotero.Tags.setColor(lib, "methods", "#FF6666", 0);
	await att.setAttachmentLastPageIndex(0);

	let describe = async (library) => {
		let id = library.libraryID;
		let items = await Zotero.Items.getAll(id, false, true);
		let byTitle = t => items.find(i => i.isRegularItem() && i.getField("title") == t);
		let b = byTitle("CP book");
		let atts = items.filter(i => i.isAttachment());
		let pdf = atts.find(i => i.attachmentFilename == ODD_NAME && i.isStoredFileAttachment());
		let image = atts.find(i => i.attachmentLinkMode == Zotero.Attachments.LINK_MODE_EMBEDDED_IMAGE);
		let an = items.find(i => i.isAnnotation());
		let cols = Zotero.Collections.getByLibrary(id, true, true);
		let ss = await Zotero.Searches.getAll(id);
		return {
			// Stored attachments are listed apart: theirs are the only keys that may change
			keys: items.filter(i => !i.isStoredFileAttachment()).map(i => i.key).sort().join(","),
			storedKeys: items.filter(i => i.isStoredFileAttachment()).map(i => i.key).sort().join(","),
			noteNamesItsImage: !!image && Zotero.Items.get(image.parentID).getNote().includes(`data-attachment-key="${image.key}"`),
			pdfPath: pdf ? await pdf.getFilePathAsync() : null,
			regular: items.filter(i => i.isRegularItem()).map(i => i.getField("title") + (i.deleted ? " (bin)" : "")).sort(),
			creators: b ? b.getCreators().map(c => c.lastName) : null,
			notes: items.filter(i => i.isNote()).map(i => i.getNote().replace(/data-attachment-key="[A-Z0-9]{8}"/, "data-attachment-key")).sort(),
			attachments: atts.map(i => i.attachmentLinkMode + ":" + (i.attachmentFilename || i.getField("url") || "")).sort(),
			pdfOnDisk: pdf ? await pdf.fileExists() : false,
			pdfDiskName: pdf && (await pdf.getFilePathAsync()) ? PathUtils.filename(await pdf.getFilePathAsync()) : null,
			pdfHash: pdf ? await pdf.attachmentHash : null,
			imageOnDisk: image ? await image.fileExists() : false,
			imageParentIsNote: image ? Zotero.Items.get(image.parentID).isNote() : null,
			annotation: an ? { type: an.annotationType, text: an.annotationText, comment: an.annotationComment, color: an.annotationColor, pos: an.annotationPosition, sort: an.annotationSortIndex, label: an.annotationPageLabel, tags: an.getTags().map(t => t.tag), parentIsPdf: !!pdf && an.parentID == pdf.id, dateAdded: an.dateAdded } : null,
			collections: cols.map(c => (c.parentID ? Zotero.Collections.get(c.parentID).name + "/" : "") + c.name + ":" + c.key + (c.deleted ? " (bin)" : "")).sort(),
			bookInSub: b ? b.getCollections().map(cid => Zotero.Collections.get(cid).name) : null,
			bookTags: b ? b.getTags().map(t => t.tag + ":" + (t.type || 0)).sort() : null,
			bookDateAdded: b ? b.dateAdded : null,
			bookDateModified: b ? b.dateModified : null,
			bookRelated: b ? b.relatedItems.map(k => { let r = Zotero.Items.getByLibraryAndKey(id, k); return r ? r.getField("title") : "MISSING " + k; }) : null,
			savedSearches: ss.map(x => x.name + ":" + x.key + (x.deleted ? " (bin)" : "") + ":" + JSON.stringify(Object.values(x.getConditions()).map(c => [c.condition, c.operator, c.value]))).sort(),
			tagColours: [...Zotero.Tags.getColors(id).entries()].map(([k, v]) => k + "=" + v.color),
			lastPage: pdf ? pdf.getAttachmentLastPageIndex() : null,
		};
	};
	let fingerprint = async () => (await Zotero.Items.getAll(lib, false, true))
		.map(i => [i.key, i.dateModified, i.version, i.synced].join("/")).sort().join(";");
	out.A = await describe(A);
	let before = await fingerprint();

	// ---- save
	let progress = [];
	let saved = await ZML.Copy.save(lib, copyPath, { onProgress: (d, t, phase) => progress.push(phase) });
	let children = (await IOUtils.getChildren(tmp)).map(p => PathUtils.filename(p));
	let zr = Components.classes["@mozilla.org/libjar/zip-reader;1"].createInstance(Components.interfaces.nsIZipReader);
	zr.open(Zotero.File.pathToFile(copyPath));
	let headerFile = PathUtils.join(tmp, "header.json");
	zr.extract("library.json", Zotero.File.pathToFile(headerFile));
	let entryNames = [];
	let en = zr.findEntries("files/*");
	while (en.hasMore()) {
		let e = en.getNext();
		if (!e.endsWith("/")) {
			entryNames.push(e.replace(/^files\/[A-Z0-9]{8}\//, ""));
		}
	}
	zr.close();
	let header = JSON.parse(await IOUtils.readUTF8(headerFile));
	out.saved = {
		items: saved.items, binned: saved.binned, files: saved.files, missingFiles: saved.missingFiles,
		parts: saved.parts.map(p => PathUtils.filename(p)), loose: saved.loose.length,
		leftovers: children.filter(n => n.endsWith(".saving")),
		phases: [...new Set(progress)],
		entryNames: entryNames.filter(n => !n.startsWith(".")).sort(),
		sourceUnchanged: before == await fingerprint(),
	};
	out.header = header;
	let itemTotal = (await Zotero.Items.getAll(lib, false, true)).length;
	out.savePass = saved.items == itemTotal && saved.binned == 1 && saved.files == 2 && saved.missingFiles == 1
		&& out.saved.parts.join() == "CP A.zotlib" && saved.loose == 0 && !out.saved.leftovers.length
		&& out.saved.phases.join() == "data,files" && out.saved.sourceUnchanged
		&& out.saved.entryNames.join("|") == [ODD_NAME, "image.png"].sort().join("|")
		&& header.kind == "zotero-multiple-libraries-copy" && header.format == 1 && header.name == "CP A"
		&& header.sourceLibraryURI == Zotero.URI.getLibraryURI(lib)
		&& header.counts.items == itemTotal && header.counts.collections == 3 && header.counts.searches == 2
		&& header.counts.binned == 1 && header.counts.files == 2 && header.counts.missingFiles == 1
		&& header.parts.length == 0 && header.loose.length == 0 && header.itemChunks.join() == "items-0001.json"
		&& !JSON.stringify(header).includes("password") && !JSON.stringify(header).includes("webdav");

	// ---- open beside the original: stored attachments get new keys, since
	// Zotero names an attachment's folder by its key alone
	const CHANGES = ["pdfPath", "storedKeys"];
	let read = await ZML.Copy.readHeader(copyPath);
	let phases = [];
	let opened = await ZML.Copy.open(copyPath, "CP B", { onProgress: (d, t, phase) => phases.push(phase) });
	let B = opened.library;
	out.B = await describe(B);
	out.differences = Object.keys(out.A).filter(k => JSON.stringify(out.A[k]) != JSON.stringify(out.B[k]));
	let bItems = await Zotero.Items.getAll(B.libraryID, false, true);
	let bPdf = bItems.find(i => i.attachmentFilename == ODD_NAME && i.isStoredFileAttachment());
	let bBook = bItems.find(i => i.isRegularItem() && i.getField("title") == "CP book");
	let replaced = await Zotero.Relations.getByPredicateAndObject(
		"item", Zotero.Relations.replacedItemPredicate, `${header.sourceLibraryURI}/items/${book.key}`
	);
	let replacedPdf = await Zotero.Relations.getByPredicateAndObject(
		"item", Zotero.Relations.replacedItemPredicate, `${header.sourceLibraryURI}/items/${att.key}`
	);
	out.opened = {
		items: opened.items, files: opened.files, missingFiles: opened.missingFiles,
		skippedLinked: opened.skippedLinked, rekeyed: opened.rekeyed,
		phases: [...new Set(phases)],
		headerName: read.name,
		managed: ZML.Libraries.isManagedLibrary(B),
		local: ZML.Libraries.isLocalLibrary(B),
		noSharedKeys: !out.B.storedKeys.split(",").some(k => out.A.storedKeys.split(",").includes(k)),
		ownFile: !!out.B.pdfPath && out.B.pdfPath != out.A.pdfPath,
		pdfToUpload: bPdf.attachmentSyncState == Zotero.Sync.Storage.Local.SYNC_STATE_TO_UPLOAD,
		unsynced: bItems.every(i => !i.synced && i.version == 0),
		replacedFinds: replaced.map(i => i.libraryID == B.libraryID && i.id == bBook.id),
		replacedPdfFinds: replacedPdf.map(i => i.id == bPdf.id),
		relatedPointsInside: JSON.stringify(bBook.toJSON().relations["dc:relation"]) == JSON.stringify([Zotero.URI.getItemURI(bItems.find(i => i.isRegularItem() && i.getField("title") == "CP article"))]),
		myLibraryUntouched: (await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, true)).length == myLibraryBefore,
		sourceUnchanged: before == await fingerprint(),
	};
	// Deleting the copy's library leaves the original's files alone
	await ZML.Libraries.erase(B);
	out.opened.originalFilesSurvive = (await att.fileExists()) && (await img.fileExists()) && !(await IOUtils.exists(out.B.pdfPath));
	out.openPass = out.differences.sort().join() == CHANGES.join() && opened.items == itemTotal
		&& opened.files == 2 && opened.missingFiles == 1 && opened.skippedLinked == 0 && opened.rekeyed == 3
		&& out.opened.phases.join() == "check,data,files" && read.name == "CP A"
		&& out.opened.managed && out.opened.local && out.opened.noSharedKeys && out.opened.ownFile
		&& out.B.noteNamesItsImage && out.opened.pdfToUpload && out.opened.unsynced
		&& out.opened.replacedFinds.join() == "true" && out.opened.replacedPdfFinds.join() == "true"
		&& out.opened.relatedPointsInside
		&& out.opened.myLibraryUntouched && out.opened.sourceUnchanged && out.opened.originalFilesSurvive;

	// ---- open where the original is not (another computer): every key is kept
	let storageDirs = (await Zotero.Items.getAll(lib, false, true)).filter(i => i.isStoredFileAttachment())
		.map(i => Zotero.Attachments.getStorageDirectory(i).path);
	await ZML.Libraries.erase(A);
	for (let d of storageDirs) {
		// (Zotero leaves the folder of a picture in a note behind when a library goes)
		await IOUtils.remove(d, { recursive: true, ignoreAbsent: true });
	}
	let away = await ZML.Copy.open(copyPath, "CP B");
	out.C = await describe(away.library);
	out.awayDifferences = Object.keys(out.A).filter(k => JSON.stringify(out.A[k]) != JSON.stringify(out.C[k]));
	out.away = { rekeyed: away.rekeyed, files: away.files, pdfOnDisk: out.C.pdfOnDisk, imageOnDisk: out.C.imageOnDisk };
	out.awayPass = !out.awayDifferences.length && away.rekeyed == 0 && away.files == 2
		&& out.C.pdfOnDisk && out.C.imageOnDisk && out.C.noteNamesItsImage;
	out.pass = !!out.savePass && !!out.openPass && !!out.awayPass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
}
return out;
