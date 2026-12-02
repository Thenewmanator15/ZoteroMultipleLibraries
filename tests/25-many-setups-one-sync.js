// Scenario: one person with seven extra libraries, each set up a different way,
// synced together the way Zotero's sync runner does its file pass (one library
// after another). Run with tools\test-kit.ps1 exec tests\25-many-setups-one-sync.js
// (needs the kit's WebDAV servers: 8089, 8090; 8091 is a server that is down).
//
//   Local        never synced, no file syncing
//   Zotero       synced group, files through Zotero storage (not run: needs zotero.org)
//   None         synced group, files not synced
//   Own A        own WebDAV server (8089)
//   Own B        a second, separate WebDAV server (8090)
//   Main         My Library's WebDAV server and account, in a folder of its own
//   Down         own WebDAV server that does not answer (8091)
//
// Then: every file is on its own server and nowhere else, My Library's own
// folder holds none of them, the server that is down stops only its own
// library, and "a second computer" (local files removed) gets them all back.
// Nothing contacts zotero.org. My Library's WebDAV settings are those of the
// throwaway test profile and are put back afterwards.
const ZML = Zotero.MultipleLibraries;
const P = "25 ";
const NAMES = ["Local", "Zotero", "None", "Own A", "Own B", "Main", "Down"].map(n => P + n);
const GIDS = { Zotero: 7655001, None: 7655002, "Own A": 7655003, "Own B": 7655004, Main: 7655005, Down: 7655006 };
const AUTH = "zml:zml-test-password@";
const TEST_DIR = PathUtils.parent(Zotero.DataDirectory.dir);
const ROOTS = { "127.0.0.1:8089": PathUtils.join(TEST_DIR, "webdav", "data"), "127.0.0.1:8090": PathUtils.join(TEST_DIR, "dav-8090") };
let out = {};

async function clean() {
	for (let [host, root] of Object.entries(ROOTS)) {
		for (let p of (await IOUtils.exists(root)) ? await IOUtils.getChildren(root) : []) {
			if (PathUtils.filename(p).startsWith("s25-")) {
				await IOUtils.remove(p, { recursive: true });
			}
		}
	}
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	for (let gid of Object.values(GIDS)) {
		let g = Zotero.Groups.get(gid);
		if (g) {
			await g.eraseTx();
		}
	}
}
async function mkcol(hostPath) {
	let parts = hostPath.replace(/\/$/, "").split("/");
	for (let i = 2; i <= parts.length; i++) {
		await Zotero.HTTP.request("MKCOL", "http://" + AUTH + parts.slice(0, i).join("/") + "/", { successCodes: [201, 405], errorDelayMax: 0 });
	}
}
async function serverKeys(hostPath) {
	let host = hostPath.split("/")[0];
	let dir = PathUtils.join(ROOTS[host], ...hostPath.split("/").slice(1).filter(Boolean));
	if (!(await IOUtils.exists(dir))) {
		return [];
	}
	return (await IOUtils.getChildren(dir)).map(p => PathUtils.filename(p)).filter(n => n.endsWith(".zip")).map(n => n.slice(0, -4)).sort();
}
async function addPaper(libraryID, title) {
	let item = new Zotero.Item("journalArticle");
	item.libraryID = libraryID;
	item.setField("title", title);
	await item.saveTx();
	let tmp = PathUtils.join(PathUtils.tempDir, "zml25-" + Zotero.Utilities.randomString(6) + ".txt");
	await IOUtils.writeUTF8(tmp, "the paper " + title + " " + Date.now());
	let att = await Zotero.Attachments.importFromFile({ file: tmp, libraryID, parentItemID: item.id });
	await IOUtils.remove(tmp);
	return att;
}
// What Zotero.Sync.Runner's file pass does for one library
async function syncFiles(libraryID) {
	let Local = Zotero.Sync.Storage.Local;
	if (!Local.getEnabledForLibrary(libraryID)) {
		return { skipped: true };
	}
	let mode = Local.getModeForLibrary(libraryID);
	if (mode != "webdav") {
		return { skipped: true, mode };
	}
	let errors = [];
	let opts = { libraryID, stopOnError: false, onError: e => errors.push(String(e)) };
	opts.controller = Zotero.Sync.Runner.getStorageController(mode, opts);
	let wasVerified = opts.controller.verified;
	try {
		if (!opts.controller.verified) {
			await opts.controller.checkServer();
		}
		let result = await new Zotero.Sync.Storage.Engine(opts).start();
		return { mode, wasVerified, errors, result };
	}
	catch (e) {
		return { mode, errors: errors.concat(String(e)), failed: true };
	}
}

let prefsBefore = {};
for (let pref of ["sync.storage.protocol", "sync.storage.scheme", "sync.storage.url", "sync.storage.username", "sync.storage.verified"]) {
	prefsBefore[pref] = Zotero.Prefs.get(pref);
}
let mainController = null;
try {
	await clean();
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	// My Library on the 8089 server, with Zotero's own password store
	Zotero.Prefs.set("sync.storage.protocol", "webdav");
	Zotero.Prefs.set("sync.storage.scheme", "http");
	Zotero.Prefs.set("sync.storage.url", "127.0.0.1:8089/s25-mylibrary/");
	Zotero.Prefs.set("sync.storage.username", "zml");
	mainController = Zotero.Sync.Runner.getStorageController("webdav");
	await mainController.setPassword("zml-test-password");
	await mkcol("127.0.0.1:8089/s25-mylibrary/zotero/");
	let mine = await addPaper(Zotero.Libraries.userLibraryID, "25 My Library paper");

	let setups = {
		Zotero: { mode: "zotero" },
		None: { mode: "none" },
		"Own A": { mode: "webdav", url: "127.0.0.1:8089/s25-own-a/" },
		"Own B": { mode: "webdav", url: "127.0.0.1:8090/s25-own-b/" },
		Main: { mode: "webdav", useMain: true },
		Down: { mode: "webdav", url: "127.0.0.1:8091/s25-down/" },
	};
	let libs = {};
	let files = {};
	libs.Local = await ZML.Libraries.create(P + "Local");
	files.Local = await addPaper(libs.Local.libraryID, "Local paper");
	for (let [name, s] of Object.entries(setups)) {
		let lib = await ZML.Libraries.create(P + name);
		await ZML.Libraries.linkToGroup(lib, GIDS[name]);
		await ZML.Settings.update(lib.libraryID, (c) => {
			c.fileSync.mode = s.mode;
			c.fileSync.chosen = true;
			c.fileSync.useMain = !!s.useMain;
			// as the settings page does: a changed choice is checked again
			c.fileSync.verified = false;
			if (s.url) {
				c.fileSync.scheme = "http";
				c.fileSync.url = s.url;
				c.fileSync.username = "zml";
			}
		});
		if (s.url) {
			await ZML.Storage.setPassword(lib.libraryID, "zml", "zml-test-password");
			if (name != "Down") {
				// what Verify Server's "create the zotero folder?" makes
				await mkcol(s.url + "zotero/");
			}
		}
		ZML.Storage.resetController(lib.libraryID);
		libs[name] = lib;
		files[name] = await addPaper(lib.libraryID, name + " paper");
	}

	// ---- what Zotero's sync sees for each library
	let Local = Zotero.Sync.Storage.Local;
	out.seen = {};
	for (let [name, lib] of Object.entries(libs)) {
		out.seen[name] = {
			local: ZML.Libraries.isLocalLibrary(lib),
			mode: Local.getModeForLibrary(lib.libraryID),
			filesSync: Local.getEnabledForLibrary(lib.libraryID),
			skipped: (JSON.parse(Zotero.Prefs.get("sync.librariesToSkip") || "[]")).includes("G" + lib.groupID),
		};
	}
	let want = {
		Local: [true, false, true], Zotero: [false, true, false], None: [false, false, false],
		"Own A": [false, true, false], "Own B": [false, true, false], Main: [false, true, false], Down: [false, true, false],
	};
	out.seenPass = Object.entries(want).every(([n, [local, filesSync, skipped]]) =>
		out.seen[n].local === local && out.seen[n].filesSync === filesSync && out.seen[n].skipped === skipped)
		&& out.seen.Zotero.mode != "webdav" && ["Own A", "Own B", "Main", "Down"].every(n => out.seen[n].mode == "webdav");

	// ---- one sync, every library in turn (My Library first, as Zotero does)
	out.first = { "My Library": await syncFiles(Zotero.Libraries.userLibraryID) };
	for (let [name, lib] of Object.entries(libs)) {
		out.first[name] = await syncFiles(lib.libraryID);
	}
	let ok = n => out.first[n] && !out.first[n].failed && !(out.first[n].errors || []).length;
	out.firstPass = ok("My Library") && ok("Own A") && ok("Own B") && ok("Main")
		&& out.first.Down.failed === true && out.first.Local.skipped && out.first.None.skipped && out.first.Zotero.skipped;

	// ---- every file on its own server and nowhere else
	let mainFolder = "127.0.0.1:8089/s25-mylibrary/ZoteroMultipleLibraries/" + GIDS.Main + "/zotero/";
	out.where = {
		myLibrary: await serverKeys("127.0.0.1:8089/s25-mylibrary/zotero/"),
		ownA: await serverKeys("127.0.0.1:8089/s25-own-a/zotero/"),
		ownB: await serverKeys("127.0.0.1:8090/s25-own-b/zotero/"),
		main: await serverKeys(mainFolder),
	};
	out.wherePass = out.where.myLibrary.join() == mine.key
		&& out.where.ownA.join() == files["Own A"].key
		&& out.where.ownB.join() == files["Own B"].key
		&& out.where.main.join() == files.Main.key;
	out.states = {};
	for (let n of ["Own A", "Own B", "Main", "Down"]) {
		out.states[n] = Zotero.Items.get(files[n].id).attachmentSyncState;
	}
	out.statesPass = ["Own A", "Own B", "Main"].every(n => out.states[n] == Local.SYNC_STATE_IN_SYNC)
		&& out.states.Down == Local.SYNC_STATE_TO_UPLOAD;

	// ---- "a second computer": local files gone, marked for download
	let gone = ["Own A", "Own B", "Main"];
	for (let n of gone) {
		let att = Zotero.Items.get(files[n].id);
		await IOUtils.remove(await att.getFilePathAsync());
		await Local.updateSyncStates([att], "to_download");
	}
	out.second = {};
	for (let n of gone) {
		out.second[n] = await syncFiles(libs[n].libraryID);
		let att = Zotero.Items.get(files[n].id);
		out.second[n].back = !!(await att.getFilePathAsync()) && await IOUtils.exists(await att.getFilePathAsync());
		out.second[n].content = out.second[n].back && (await IOUtils.readUTF8(await att.getFilePathAsync())).startsWith("the paper " + n + " paper");
	}
	out.secondPass = gone.every(n => out.second[n].back && out.second[n].content && !(out.second[n].errors || []).length);

	// ---- a changed file goes up again, to its own server only
	let a = Zotero.Items.get(files["Own A"].id);
	await IOUtils.writeUTF8(await a.getFilePathAsync(), "changed on this computer " + Date.now());
	await Local.checkForUpdatedFiles(libs["Own A"].libraryID);
	let beforeB = await serverKeys("127.0.0.1:8090/s25-own-b/zotero/");
	out.changed = await syncFiles(libs["Own A"].libraryID);
	out.changed.state = a.attachmentSyncState;
	out.changedPass = !(out.changed.errors || []).length && a.attachmentSyncState == Local.SYNC_STATE_IN_SYNC
		&& (await serverKeys("127.0.0.1:8090/s25-own-b/zotero/")).join() == beforeB.join();

	// ---- My Library's own WebDAV settings are as the person left them
	out.mainUntouched = Zotero.Prefs.get("sync.storage.url") == "127.0.0.1:8089/s25-mylibrary/"
		&& Zotero.Prefs.get("sync.storage.username") == "zml";

	out.pass = out.seenPass && out.firstPass && out.wherePass && out.statesPass && out.secondPass && out.changedPass && out.mainUntouched;
	await mine.parentItem.eraseTx();
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
	try {
		await mainController.setPassword("");
	}
	catch (e) {}
	for (let [pref, value] of Object.entries(prefsBefore)) {
		if (value === undefined) {
			Zotero.Prefs.clear(pref);
		}
		else {
			Zotero.Prefs.set(pref, value);
		}
	}
}
return out;
