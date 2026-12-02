// Scenario: someone keeps working while a library's files upload to a slow
// WebDAV server (the kit's 8092, 300 ms a request). During the upload they add,
// edit and delete items in other libraries and in the uploading one, rename a
// library, make a collection, and import a file. Everything they did is kept,
// the upload finishes without errors, and the next sync takes the new file up.
// Run with tools\test-kit.ps1 exec tests\30-working-while-files-sync.js
const ZML = Zotero.MultipleLibraries;
const NAMES = ["30 Uploading", "30 Notes", "30 Notes renamed", "30 Reading"];
const GID = 7659001;
const SLOW_ROOT = PathUtils.join(PathUtils.parent(Zotero.DataDirectory.dir), "dav-8092");
let out = {};
let mineMade = [];

async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	let g = Zotero.Groups.get(GID);
	if (g) {
		await g.eraseTx();
	}
	await IOUtils.remove(PathUtils.join(SLOW_ROOT, "s30-up"), { recursive: true, ignoreAbsent: true });
	for (let id of mineMade) {
		let i = Zotero.Items.get(id);
		if (i) {
			await i.eraseTx();
		}
	}
}
async function book(libraryID, title) {
	let item = new Zotero.Item("book");
	item.libraryID = libraryID;
	item.setField("title", title);
	await item.saveTx();
	return item;
}
async function attach(libraryID, parentItemID, text) {
	let tmp = PathUtils.join(PathUtils.tempDir, `zml30-${Zotero.Utilities.randomString(6)}.txt`);
	await IOUtils.writeUTF8(tmp, text + " " + "y".repeat(3000));
	let att = await Zotero.Attachments.importFromFile({ file: tmp, libraryID, parentItemID });
	await IOUtils.remove(tmp);
	return att;
}
async function syncFiles(libraryID) {
	let errors = [];
	let opts = { libraryID, stopOnError: false, onError: e => errors.push(String(e)) };
	try {
		opts.controller = Zotero.Sync.Runner.getStorageController("webdav", opts);
		if (!opts.controller.verified) {
			await opts.controller.checkServer();
		}
		await new Zotero.Sync.Storage.Engine(opts).start();
	}
	catch (e) {
		errors.push(String(e));
	}
	return errors;
}

try {
	await clean();
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	let up = await ZML.Libraries.create(NAMES[0]);
	await ZML.Libraries.linkToGroup(up, GID);
	await ZML.Settings.update(up.libraryID, (c) => {
		Object.assign(c.fileSync, { mode: "webdav", chosen: true, verified: false, useMain: false, scheme: "http", url: "127.0.0.1:8092/s30-up/", username: "zml" });
	});
	await ZML.Storage.setPassword(up.libraryID, "zml", "zml-test-password");
	ZML.Storage.resetController(up.libraryID);
	for (let f of ["s30-up/", "s30-up/zotero/"]) {
		await Zotero.HTTP.request("MKCOL", "http://zml:zml-test-password@127.0.0.1:8092/" + f, { successCodes: [201, 405], errorDelayMax: 0 });
	}
	let notes = await ZML.Libraries.create(NAMES[1]);
	let reading = await ZML.Libraries.create(NAMES[3]);
	let uploading = [];
	let first = null;
	for (let i = 0; i < 6; i++) {
		let b = await book(up.libraryID, "30 uploading " + i);
		first = first || b;
		uploading.push(await attach(up.libraryID, b.id, "upload " + i));
	}
	let goner = await book(notes.libraryID, "30 to delete");

	// ---- the upload runs while the person works
	let t0 = Date.now();
	let upload = syncFiles(up.libraryID);
	let work = (async () => {
		let did = {};
		await Zotero.Promise.delay(300);
		let m = await book(Zotero.Libraries.userLibraryID, "30 added in My Library");
		mineMade.push(m.id);
		did.myLibrary = m.id;
		did.inNotes = (await book(notes.libraryID, "30 added in Notes")).id;
		first.setField("title", "30 renamed while uploading");
		await first.saveTx();
		did.added = (await book(up.libraryID, "30 added while uploading")).id;
		did.newFile = await attach(up.libraryID, did.added, "added while uploading");
		await goner.eraseTx();
		await ZML.Libraries.rename(notes, NAMES[2]);
		let coll = new Zotero.Collection();
		coll.libraryID = reading.libraryID;
		coll.name = "30 made while uploading";
		await coll.saveTx();
		did.collection = coll.id;
		did.imported = await attach(reading.libraryID, null, "imported while uploading");
		did.workDoneAt = Date.now() - t0;
		return did;
	})();
	let [uploadErrors, did] = await Promise.all([upload, work]);
	out.timing = { workDoneAt: did.workDoneAt, uploadDoneAt: Date.now() - t0 };
	out.workDuringUpload = did.workDoneAt < out.timing.uploadDoneAt;

	let Local = Zotero.Sync.Storage.Local;
	out.kept = {
		myLibrary: !!Zotero.Items.get(did.myLibrary),
		inNotes: !!Zotero.Items.get(did.inNotes),
		renamedItem: Zotero.Items.get(first.id).getField("title") == "30 renamed while uploading",
		deleted: !Zotero.Items.get(goner.id),
		renamedLibrary: Zotero.Libraries.get(notes.libraryID).name == NAMES[2],
		collection: !!Zotero.Collections.get(did.collection),
		imported: !!(await did.imported.getFilePathAsync()),
	};
	out.upload = {
		errors: uploadErrors,
		inSync: uploading.filter(a => Zotero.Items.get(a.id).attachmentSyncState == Local.SYNC_STATE_IN_SYNC).length,
	};

	// ---- the next sync takes the file added during the upload
	out.next = { errors: await syncFiles(up.libraryID) };
	out.next.newFileInSync = Zotero.Items.get(did.newFile.id).attachmentSyncState == Local.SYNC_STATE_IN_SYNC;
	out.next.onServer = await IOUtils.exists(PathUtils.join(SLOW_ROOT, "s30-up", "zotero", did.newFile.key + ".zip"));

	out.pass = out.workDuringUpload && Object.values(out.kept).every(Boolean)
		&& !uploadErrors.length && out.upload.inSync == 6
		&& !out.next.errors.length && out.next.newFileInSync && out.next.onServer;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
}
return out;
