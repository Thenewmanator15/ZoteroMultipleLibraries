// Smoke test: "Save Library Copy…" and "New Library from File…" for a .zotlib
// copy, their messages, the progress window, and syncing the opened library's
// files — run with tools/zml-exec.sh -f tests/24-library-copy-ui.js
// Needs the local test WebDAV server (see tests/07-storage.js).
const ZML = Zotero.MultipleLibraries;
const NAMES = ["CP UI", "CP UI 2", "CP UI 3"];
const DAV = { host: "127.0.0.1:8089", folder: "/copy-ui/", username: "zml", password: "zml-test-password" };
const GID = 7654391;
let out = {};
async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	let g = Zotero.Groups.get(GID);
	if (g) {
		await g.eraseTx();
	}
}
let tmp = PathUtils.join(PathUtils.tempDir, "zml-copy-24");
let copyPath = PathUtils.join(tmp, "CP UI.zotlib");
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
let orig = { ask: ZML.UI._askName, alert: ZML.UI._alert, progress: ZML.UI._openProgress };
let alerts = [], asked = 0, progress = { opened: 0, updates: [], closed: 0 };
let cancelNow = false;
try {
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
	await IOUtils.makeDirectory(tmp);
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	ZML.UI._alert = (_w, _title, msg) => alerts.push(msg);
	ZML.UI._askName = () => { asked++; return "Should Not Be Asked"; };
	ZML.UI._openProgress = () => {
		progress.opened++;
		return {
			update: (done, total, label) => progress.updates.push(label),
			get cancelled() { return cancelNow; },
			close: () => progress.closed++,
		};
	};
	let A = await ZML.Libraries.create("CP UI");
	let book = new Zotero.Item("book"); book.libraryID = A.libraryID; book.setField("title", "UI book"); await book.saveTx();
	let pdfPath = PathUtils.join(tmp, "paper.pdf");
	await IOUtils.writeUTF8(pdfPath, PDF);
	await Zotero.Attachments.importFromFile({ file: pdfPath, libraryID: A.libraryID, parentItemID: book.id, contentType: "application/pdf" });
	let before = ZML.Libraries.getAll().length;

	// ---- strings and the menu label
	let l10n = new Localization(["zotero-multiple-libraries.ftl"], true);
	let menu = l10n.formatMessagesSync([{ id: "zml-menu-save-library-copy" }])[0];
	out.strings = {
		menu: menu && menu.attributes && menu.attributes[0].value,
		title: ZML.Util.getString("zml-copy-save-title"),
		one: ZML.Util.getString("zml-copy-saved", { items: 1, binned: 0, files: 1 }),
		many: ZML.Util.getString("zml-copy-saved", { items: 1204, binned: 12, files: 870 }),
		missing: ZML.Util.getString("zml-copy-saved-missing", { missing: 37 }),
		linkedAlone: ZML.Util.getString("zml-copy-opened-linked", { linked: 1, others: 0 }),
		linkedWith: ZML.Util.getString("zml-copy-opened-linked", { linked: 2, others: 3 }),
		savedLinked: ZML.Util.getString("zml-copy-saved-linked", { linked: 2 }),
		inTheWay: ZML.UI._copyErrorText({ code: "in-the-way", detail: "X.zotlib.002" }),
		other: ZML.UI._copyErrorText(new Error("boom")),
	};
	// Fluent wraps placeables in direction marks; compare without them
	let plain = t => String(t).replace(/[⁨⁩]/g, "");
	out.stringsPass = out.strings.menu == "Save Library Copy…" && out.strings.title == "Save Library Copy"
		&& plain(out.strings.one) == "Saved 1 item (0 in the Bin) and 1 file."
		&& plain(out.strings.many).replace(/[,  ]/g, "") == "Saved 1204 items (12 in the Bin) and 870 files."
		&& plain(out.strings.missing) == "37 files were not on this computer and are not in the copy."
		&& plain(out.strings.linkedAlone) == "1 linked file was left out, because Zotero only allows linked files in My Library."
		&& plain(out.strings.linkedWith) == "2 linked files were left out, with 3 highlights or notes on them, because Zotero only allows linked files in My Library."
		&& plain(out.strings.savedLinked).startsWith("2 linked files can’t be kept:")
		&& plain(out.strings.inTheWay) == "“X.zotlib.002” is already in that folder and belongs to another copy. Choose another name or another folder."
		&& plain(out.strings.other) == "That didn’t work, and nothing was kept. boom";

	// ---- Save Library Copy…
	let saved = await ZML.UI.saveLibraryCopy(window, A, copyPath);
	out.save = {
		returned: !!saved, alert: plain(alerts[0] || ""), exists: await IOUtils.exists(copyPath),
		progressOpened: progress.opened, progressClosed: progress.closed,
		labels: [...new Set(progress.updates.map(plain))],
	};
	out.savePass = out.save.returned && out.save.exists && alerts.length == 1
		&& out.save.alert == "Saved 2 items (0 in the Bin) and 1 file."
		&& progress.opened == 1 && progress.closed == 1
		&& out.save.labels.join("|") == "Reading “CP UI”…|Copying the files of “CP UI”…";

	// ---- New Library from File… with the copy: named from the copy, no question asked
	alerts.length = 0;
	let lib2 = await ZML.UI.newLibraryFromFile(window, copyPath);
	let items2 = lib2 ? await Zotero.Items.getAll(lib2.libraryID, false, true) : [];
	let pdf2 = items2.find(i => i.isStoredFileAttachment());
	out.open = {
		name: lib2 && lib2.name, asked, alert: plain(alerts[0] || ""),
		selected: !!lib2 && window.ZoteroPane.getSelectedLibraryID() == lib2.libraryID,
		titles: items2.filter(i => i.isRegularItem()).map(i => i.getField("title")),
		fileThere: !!pdf2 && await pdf2.fileExists(),
	};
	out.openPass = out.open.name == "CP UI 2" && asked == 0 && alerts.length == 1
		&& out.open.alert == "Opened “CP UI 2”: 2 items and 1 file. It is only on this computer until you turn on syncing."
		&& out.open.selected && out.open.titles.join() == "UI book" && out.open.fileThere;

	// ---- what can't be opened says why and makes nothing
	alerts.length = 0;
	let libraries = ZML.Libraries.getAll().length;
	let text = PathUtils.join(tmp, "text.zotlib");
	await IOUtils.writeUTF8(text, "not a copy");
	let none1 = await ZML.UI.newLibraryFromFile(window, text);
	let damaged = PathUtils.join(tmp, "damaged.zotlib");
	let bytes = await IOUtils.read(copyPath);
	let at = -1;
	for (let i = 0; i < bytes.length - 4 && at < 0; i++) {
		if (bytes[i] == 0x25 && bytes[i + 1] == 0x50 && bytes[i + 2] == 0x44 && bytes[i + 3] == 0x46) {
			at = i;
		}
	}
	bytes[at + 20] ^= 0xff;
	await IOUtils.write(damaged, bytes);
	let none2 = await ZML.UI.newLibraryFromFile(window, damaged);
	out.bad = { returned: [none1, none2], alerts: alerts.map(plain), made: ZML.Libraries.getAll().length - libraries };
	out.badPass = none1 === null && none2 === null && out.bad.made == 0
		&& out.bad.alerts.join("|") == "This file is not a library copy.|“damaged.zotlib” is damaged, so no library was made.";

	// ---- Cancel: no message, nothing made, nothing left
	alerts.length = 0;
	cancelNow = true;
	let cancelledPath = PathUtils.join(tmp, "cancelled.zotlib");
	let c1 = await ZML.UI.saveLibraryCopy(window, A, cancelledPath);
	let c2 = await ZML.UI.newLibraryFromFile(window, copyPath);
	cancelNow = false;
	out.cancel = {
		returned: [c1, c2], alerts: alerts.length, made: ZML.Libraries.getAll().length - libraries,
		left: (await IOUtils.getChildren(tmp)).map(p => PathUtils.filename(p)).filter(n => n.startsWith("cancelled")),
	};
	out.cancelPass = c1 === null && c2 === null && !alerts.length && out.cancel.made == 0 && !out.cancel.left.length;

	// ---- My Library can be saved too; a feed or nothing cannot
	let minePath = PathUtils.join(tmp, "Mine.zotlib");
	let mine = await ZML.UI.saveLibraryCopy(window, Zotero.Libraries.userLibrary, minePath);
	let nothing = await ZML.UI.saveLibraryCopy(window, null, PathUtils.join(tmp, "none.zotlib"));
	out.mine = { saved: !!mine, header: (await ZML.Copy.readHeader(minePath)).name, nothing };
	out.minePass = out.mine.saved && out.mine.header == Zotero.Libraries.userLibrary.name && nothing === null;

	// ---- the real progress window: shows, follows, and Cancel is heard
	let real = orig.progress.call(ZML.UI, window, "Progress test");
	real.update(30, 100, "Thirty percent");
	let dialog = null;
	for (let i = 0; i < 50 && !dialog; i++) {
		await Zotero.Promise.delay(100);
		for (let w of Services.wm.getEnumerator(null)) {
			if (w.document.title == "Progress test" && w.document.getElementById("bar")) {
				dialog = w;
			}
		}
	}
	out.dialog = { shown: !!dialog };
	if (dialog) {
		out.dialog.label = dialog.document.getElementById("label").textContent;
		out.dialog.value = dialog.document.getElementById("bar").value;
		out.dialog.cancelLabel = dialog.document.getElementById("cancel").textContent;
		out.dialog.before = real.cancelled;
		dialog.document.getElementById("cancel").click();
		out.dialog.after = real.cancelled;
	}
	real.close();
	await Zotero.Promise.delay(200);
	out.dialog.closed = !dialog || dialog.closed;
	out.dialogPass = out.dialog.shown && out.dialog.label == "Thirty percent" && out.dialog.value == 30
		&& out.dialog.cancelLabel == "Cancel" && out.dialog.before === false && out.dialog.after === true
		&& out.dialog.closed;

	// ---- the opened library then syncs its files to its own WebDAV folder
	await ZML.Settings.update(lib2.libraryID, (c) => {
		c.fileSync.mode = "webdav"; c.fileSync.useMain = false; c.fileSync.scheme = "http";
		c.fileSync.url = DAV.host + DAV.folder; c.fileSync.username = DAV.username;
	});
	await ZML.Storage.setPassword(lib2.libraryID, DAV.username, DAV.password);
	await ZML.Libraries.linkToGroup(lib2, GID);
	let auth = `http://${DAV.username}:${DAV.password}@${DAV.host}`;
	await Zotero.HTTP.request("MKCOL", auth + DAV.folder, { successCodes: [201, 405], errorDelayMax: 0 });
	await Zotero.HTTP.request("MKCOL", auth + DAV.folder + "zotero/", { successCodes: [201, 405], errorDelayMax: 0 });
	let controller = Zotero.Sync.Runner.getStorageController("webdav", { libraryID: lib2.libraryID });
	await controller.checkServer();
	let errors = [];
	let engine = new Zotero.Sync.Storage.Engine({ libraryID: lib2.libraryID, controller, stopOnError: true, onError: e => errors.push(String(e)) });
	await engine.start();
	let probe = await Zotero.HTTP.request("GET", `${auth}${DAV.folder}zotero/${pdf2.key}.zip`, { successCodes: false, errorDelayMax: 0 });
	out.sync = { errors, zipOnServer: probe.status };
	out.syncPass = !errors.length && probe.status == 200;

	out.pass = out.stringsPass && out.savePass && out.openPass && out.badPass && out.cancelPass
		&& out.minePass && out.dialogPass && out.syncPass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	ZML.UI._askName = orig.ask;
	ZML.UI._alert = orig.alert;
	ZML.UI._openProgress = orig.progress;
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
}
return out;
