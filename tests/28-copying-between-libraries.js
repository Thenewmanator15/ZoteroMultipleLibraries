// Scenario: someone drags papers between libraries. Zotero copies them (the same
// code as a drop on another library in the tree), with tags, child notes, PDFs
// and their highlights. Every direction is tried: My Library -> extra, extra ->
// extra (one of them on WebDAV, whose copied file then syncs to its own
// server), and extra -> My Library. A standalone PDF with a highlight is
// copied too. Dropping the same paper again doesn't make a second copy.
// Run with tools\test-kit.ps1 exec tests\28-copying-between-libraries.js
// (needs the kit's WebDAV server on 8089).
const ZML = Zotero.MultipleLibraries;
const NAMES = ["28 Reading", "28 Teaching", "28 Shared"];
const GID = 7657001;
const TEST_DIR = PathUtils.parent(Zotero.DataDirectory.dir);
const DAV_ROOT = PathUtils.join(TEST_DIR, "webdav", "data", "s28-shared", "zotero");
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
let out = {};
let made = [];

async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	let g = Zotero.Groups.get(GID);
	if (g) {
		await g.eraseTx();
	}
	await IOUtils.remove(PathUtils.parent(DAV_ROOT), { recursive: true, ignoreAbsent: true });
	for (let id of made) {
		let i = Zotero.Items.get(id);
		if (i) {
			await i.eraseTx();
		}
	}
}
async function pdfWithHighlight(libraryID, parentItemID, label) {
	let tmp = PathUtils.join(PathUtils.tempDir, `zml28-${Zotero.Utilities.randomString(6)}.pdf`);
	await IOUtils.writeUTF8(tmp, PDF + "% " + label + "\n");
	let pdf = await Zotero.Attachments.importFromFile({ file: tmp, libraryID, parentItemID, contentType: "application/pdf" });
	await IOUtils.remove(tmp);
	let ann = new Zotero.Item("annotation");
	ann.libraryID = libraryID;
	ann.parentID = pdf.id;
	ann.annotationType = "highlight";
	ann.annotationText = "highlighted " + label;
	ann.annotationColor = "#ffd400";
	ann.annotationSortIndex = "00000|000000|00000";
	ann.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[10, 10, 50, 20]] });
	await ann.saveTx();
	return pdf;
}
async function paper(libraryID, title) {
	let item = new Zotero.Item("journalArticle");
	item.libraryID = libraryID;
	item.setField("title", title);
	item.setTags([{ tag: "to-read" }, { tag: "wolves" }]);
	await item.saveTx();
	let note = new Zotero.Item("note");
	note.libraryID = libraryID;
	note.parentID = item.id;
	note.setNote("<p>My note on " + title + "</p>");
	await note.saveTx();
	await pdfWithHighlight(libraryID, item.id, title);
	if (libraryID == Zotero.Libraries.userLibraryID) {
		made.push(item.id);
	}
	return item;
}
// The tree's drop: copy into the target library in a transaction
async function drop(item, targetLibraryID) {
	let view = ZoteroPane.collectionsView;
	let options = {
		tags: Zotero.Prefs.get("groups.copyTags"),
		childNotes: Zotero.Prefs.get("groups.copyChildNotes"),
		childLinks: Zotero.Prefs.get("groups.copyChildLinks"),
		childFileAttachments: Zotero.Prefs.get("groups.copyChildFileAttachments"),
		annotations: Zotero.Prefs.get("groups.copyAnnotations"),
	};
	let row = view.getRow(view.getRowIndexByID("L" + targetLibraryID));
	let id;
	await Zotero.DB.executeTransaction(async () => {
		id = await view._copyItem({ item, targetLibraryID, targetTreeRow: row, options });
	});
	let copy = Zotero.Items.get(id);
	if (targetLibraryID == Zotero.Libraries.userLibraryID && copy) {
		made.push(copy.id);
	}
	return copy;
}
async function describe(item) {
	let d = { libraryID: item.libraryID, title: item.getField("title"), tags: item.getTags().map(t => t.tag).sort().join() };
	if (item.isRegularItem()) {
		d.notes = item.getNotes().map(id => Zotero.Items.get(id).getNote().replace(/<[^>]+>/g, ""));
		let pdfs = item.getAttachments().map(id => Zotero.Items.get(id)).filter(a => a.isPDFAttachment());
		d.pdf = pdfs.length ? await describe(pdfs[0]) : null;
		return d;
	}
	let path = await item.getFilePathAsync();
	d.fileHere = !!path && path.includes(Zotero.Attachments.getStorageDirectory(item).path);
	d.file = d.fileHere ? (await IOUtils.readUTF8(path)).split("% ")[1] : null;
	d.highlights = item.getAnnotations().map(a => a.annotationText);
	return d;
}
let same = (a, b, libraryID) => a.title == b.title && a.tags == b.tags && JSON.stringify(a.notes) == JSON.stringify(b.notes)
	&& b.libraryID == libraryID && b.pdf && b.pdf.fileHere && b.pdf.file == a.pdf.file
	&& JSON.stringify(b.pdf.highlights) == JSON.stringify(a.pdf.highlights) && a.pdf.highlights.length == 1;

try {
	await clean();
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	let mine = Zotero.Libraries.userLibraryID;
	let reading = await ZML.Libraries.create(NAMES[0]);
	let teaching = await ZML.Libraries.create(NAMES[1]);
	let shared = await ZML.Libraries.create(NAMES[2]);
	await ZML.Libraries.linkToGroup(shared, GID);
	await ZML.Settings.update(shared.libraryID, (c) => {
		c.fileSync.mode = "webdav"; c.fileSync.chosen = true; c.fileSync.useMain = false; c.fileSync.verified = false;
		c.fileSync.scheme = "http"; c.fileSync.url = "127.0.0.1:8089/s28-shared/"; c.fileSync.username = "zml";
	});
	await ZML.Storage.setPassword(shared.libraryID, "zml", "zml-test-password");
	ZML.Storage.resetController(shared.libraryID);
	for (let f of ["s28-shared/", "s28-shared/zotero/"]) {
		await Zotero.HTTP.request("MKCOL", "http://zml:zml-test-password@127.0.0.1:8089/" + f, { successCodes: [201, 405], errorDelayMax: 0 });
	}

	let routes = [
		["My Library -> Reading", await paper(mine, "28 From My Library"), reading.libraryID],
		["Reading -> Teaching", await paper(reading.libraryID, "28 From Reading"), teaching.libraryID],
		["Teaching -> Shared (WebDAV)", await paper(teaching.libraryID, "28 From Teaching"), shared.libraryID],
		["Shared (WebDAV) -> My Library", await paper(shared.libraryID, "28 From Shared"), mine],
	];
	out.routes = {};
	let copies = {};
	for (let [label, item, target] of routes) {
		let before = await describe(item);
		let copy = await drop(item, target);
		let after = copy ? await describe(copy) : null;
		let again = await drop(item, target);
		out.routes[label] = {
			ok: !!after && same(before, after, target),
			originalKept: !!Zotero.Items.get(item.id) && !Zotero.Items.get(item.id).deleted,
			noSecondCopy: !!again && again.id == copy.id,
			after,
		};
		copies[label] = copy;
	}
	out.routesPass = Object.values(out.routes).every(r => r.ok && r.originalKept && r.noSecondCopy);

	// ---- a standalone PDF with a highlight
	let loose = await pdfWithHighlight(reading.libraryID, null, "28 loose PDF");
	let looseCopy = await drop(loose, teaching.libraryID);
	out.standalone = looseCopy ? await describe(looseCopy) : null;
	out.standalonePass = !!looseCopy && out.standalone.fileHere && out.standalone.file.startsWith("28 loose PDF")
		&& out.standalone.highlights.join() == "highlighted 28 loose PDF";

	// ---- the PDF copied into the WebDAV library goes to that library's server
	let pdfInShared = Zotero.Items.get(copies["Teaching -> Shared (WebDAV)"].getAttachments()[0]);
	let errors = [];
	let opts = { libraryID: shared.libraryID, stopOnError: true, onError: e => errors.push(String(e)) };
	opts.controller = Zotero.Sync.Runner.getStorageController("webdav", opts);
	await opts.controller.checkServer();
	await new Zotero.Sync.Storage.Engine(opts).start();
	let onServer = (await IOUtils.exists(DAV_ROOT)) ? (await IOUtils.getChildren(DAV_ROOT)).map(p => PathUtils.filename(p)) : [];
	out.sync = { errors, onServer };
	out.syncPass = !errors.length && onServer.includes(pdfInShared.key + ".zip");

	out.pass = out.routesPass && out.standalonePass && out.syncPass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
}
return out;
