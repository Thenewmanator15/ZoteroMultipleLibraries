// Scenario: three WebDAV libraries on a slow server (the kit's 8092, 300 ms a
// request): "Big" with many new files, "Small 1" and "Small 2" with one each.
// Their files are synced twice from the same starting point:
//   one by one  -- as Zotero's sync runner does today, Big first
//   at once     -- each library's file sync started together (Promise.all),
//                  with a fourth library whose server is down
// and the times compared. At once must also be correct: every file on the
// server, every attachment in sync, no errors outside the library whose server
// is down. Run with tools\test-kit.ps1 exec tests\26-one-by-one-or-at-once.js
const ZML = Zotero.MultipleLibraries;
const P = "26 ";
const BIG_FILES = 8;
const TEST_DIR = PathUtils.parent(Zotero.DataDirectory.dir);
const SLOW_ROOT = PathUtils.join(TEST_DIR, "dav-8092");
const AUTH = "zml:zml-test-password@";
let out = {};
let names = [];
let gids = [];

async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => l.name.startsWith(P))) {
		await ZML.Libraries.erase(l);
	}
	for (let gid of gids) {
		let g = Zotero.Groups.get(gid);
		if (g) {
			await g.eraseTx();
		}
	}
	for (let p of (await IOUtils.exists(SLOW_ROOT)) ? await IOUtils.getChildren(SLOW_ROOT) : []) {
		if (PathUtils.filename(p).startsWith("s26-")) {
			await IOUtils.remove(p, { recursive: true });
		}
	}
}
async function makeLibrary(name, gid, host, folder, files) {
	gids.push(gid);
	let lib = await ZML.Libraries.create(P + folder);
	await ZML.Libraries.linkToGroup(lib, gid);
	await ZML.Settings.update(lib.libraryID, (c) => {
		c.fileSync.mode = "webdav";
		c.fileSync.chosen = true;
		c.fileSync.useMain = false;
		c.fileSync.verified = false;
		c.fileSync.scheme = "http";
		c.fileSync.url = host + "/" + folder + "/";
		c.fileSync.username = "zml";
	});
	await ZML.Storage.setPassword(lib.libraryID, "zml", "zml-test-password");
	ZML.Storage.resetController(lib.libraryID);
	let atts = [];
	for (let i = 0; i < files; i++) {
		let item = new Zotero.Item("journalArticle");
		item.libraryID = lib.libraryID;
		item.setField("title", `${name} paper ${i}`);
		await item.saveTx();
		let tmp = PathUtils.join(PathUtils.tempDir, `zml26-${Zotero.Utilities.randomString(8)}.txt`);
		await IOUtils.writeUTF8(tmp, `${name} file ${i} ` + "x".repeat(2000));
		atts.push(await Zotero.Attachments.importFromFile({ file: tmp, libraryID: lib.libraryID, parentItemID: item.id }));
		await IOUtils.remove(tmp);
	}
	if (!host.endsWith("8091")) {
		for (let f of [folder + "/", folder + "/zotero/"]) {
			await Zotero.HTTP.request("MKCOL", `http://${AUTH}${host}/${f}`, { successCodes: [201, 405], errorDelayMax: 0 });
		}
		await Zotero.Sync.Runner.getStorageController("webdav", { libraryID: lib.libraryID }).checkServer();
	}
	return { name, lib, atts, folder };
}
async function syncFiles(entry, t0) {
	let errors = [];
	let opts = { libraryID: entry.lib.libraryID, stopOnError: false, onError: e => errors.push(String(e)) };
	opts.controller = Zotero.Sync.Runner.getStorageController("webdav", opts);
	try {
		if (!opts.controller.verified) {
			await opts.controller.checkServer();
		}
		await new Zotero.Sync.Storage.Engine(opts).start();
	}
	catch (e) {
		errors.push(String(e));
	}
	return { name: entry.name, doneAt: Date.now() - t0, errors };
}
async function onServer(folder) {
	let dir = PathUtils.join(SLOW_ROOT, folder, "zotero");
	if (!(await IOUtils.exists(dir))) {
		return 0;
	}
	return (await IOUtils.getChildren(dir)).filter(p => p.endsWith(".zip")).length;
}
async function check(entries) {
	let Local = Zotero.Sync.Storage.Local;
	let r = {};
	for (let e of entries) {
		r[e.name] = {
			onServer: e.folder ? await onServer(e.folder) : null,
			inSync: e.atts.filter(a => Zotero.Items.get(a.id).attachmentSyncState == Local.SYNC_STATE_IN_SYNC).length,
			of: e.atts.length,
		};
	}
	return r;
}

try {
	await clean();
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}
	const SLOW = "127.0.0.1:8092";

	// ---- one by one, Big first (Zotero lists libraries in the order they were made)
	let seq = [
		await makeLibrary("Big", 7656001, SLOW, "s26-seq-big", BIG_FILES),
		await makeLibrary("Small 1", 7656002, SLOW, "s26-seq-small-1", 1),
		await makeLibrary("Small 2", 7656003, SLOW, "s26-seq-small-2", 1),
	];
	let t0 = Date.now();
	let seqRuns = [];
	for (let e of seq) {
		seqRuns.push(await syncFiles(e, t0));
	}
	out.oneByOne = { total: Date.now() - t0, runs: seqRuns, check: await check(seq) };

	// ---- at once, from the same starting point, plus a library whose server is down
	let par = [
		await makeLibrary("Big", 7656011, SLOW, "s26-par-big", BIG_FILES),
		await makeLibrary("Small 1", 7656012, SLOW, "s26-par-small-1", 1),
		await makeLibrary("Small 2", 7656013, SLOW, "s26-par-small-2", 1),
	];
	let down = await makeLibrary("Down", 7656014, "127.0.0.1:8091", "s26-down", 1);
	down.folder = null;
	t0 = Date.now();
	let parRuns = await Promise.all([...par, down].map(e => syncFiles(e, t0)));
	out.atOnce = { total: Date.now() - t0, runs: parRuns, check: await check(par) };

	let allDone = c => Object.values(c).every(v => v.onServer == v.of && v.inSync == v.of);
	let noErrors = runs => runs.filter(r => r.name != "Down").every(r => !r.errors.length);
	let at = (runs, name) => runs.find(r => r.name == name).doneAt;
	out.summary = {
		oneByOneSeconds: out.oneByOne.total / 1000,
		atOnceSeconds: out.atOnce.total / 1000,
		smallLibrariesWaitedOneByOne: Math.max(at(seqRuns, "Small 1"), at(seqRuns, "Small 2")) / 1000,
		smallLibrariesWaitedAtOnce: Math.max(at(parRuns, "Small 1"), at(parRuns, "Small 2")) / 1000,
		downFailedAlone: parRuns.find(r => r.name == "Down").errors.length > 0,
	};
	out.correctPass = allDone(out.oneByOne.check) && allDone(out.atOnce.check) && noErrors(seqRuns) && noErrors(parRuns)
		&& out.summary.downFailedAlone;
	// Not a pass condition, a measurement: is at once worth having?
	out.summary.fasterAtOnce = out.atOnce.total < out.oneByOne.total;
	out.pass = out.correctPass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
}
return out;
