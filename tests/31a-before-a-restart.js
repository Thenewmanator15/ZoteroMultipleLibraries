// Scenario, part 1 of 2: set up libraries of every kind, then Zotero restarts
// (the kit does that after this file) and tests/31b checks they come back the
// same. Run both with tools\test-kit.ps1 all "^31"
// kit: restart after
const ZML = Zotero.MultipleLibraries;
const NAMES = ["31 Local", "31 On WebDAV", "31 Shown as a group"];
const GIDS = [7660001, 7660002];
let out = {};

try {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	for (let gid of GIDS) {
		let g = Zotero.Groups.get(gid);
		if (g) {
			await g.eraseTx();
		}
	}
	if (!Zotero.Users.getCurrentUserID()) {
		await Zotero.Users.setCurrentUserID(1);
	}

	// A local library with a collection, a saved search, a coloured tag and a file
	let local = await ZML.Libraries.create(NAMES[0]);
	let coll = new Zotero.Collection();
	coll.libraryID = local.libraryID;
	coll.name = "31 Chapter 2";
	await coll.saveTx();
	let item = new Zotero.Item("book");
	item.libraryID = local.libraryID;
	item.setField("title", "31 survives a restart");
	item.addToCollection(coll.id);
	item.setTags([{ tag: "31 keep" }]);
	await item.saveTx();
	await Zotero.Tags.setColor(local.libraryID, "31 keep", "#2EA8E5", 0);
	let search = new Zotero.Search();
	search.libraryID = local.libraryID;
	search.name = "31 Kept";
	search.addCondition("tag", "is", "31 keep");
	await search.saveTx();
	let tmp = PathUtils.join(PathUtils.tempDir, "zml31.txt");
	await IOUtils.writeUTF8(tmp, "31 file content");
	let att = await Zotero.Attachments.importFromFile({ file: tmp, libraryID: local.libraryID, parentItemID: item.id });
	await IOUtils.remove(tmp);

	// A synced library with its own WebDAV server, verified, password stored
	let dav = await ZML.Libraries.create(NAMES[1]);
	await ZML.Libraries.linkToGroup(dav, GIDS[0]);
	await ZML.Settings.update(dav.libraryID, (c) => {
		Object.assign(c.fileSync, { mode: "webdav", chosen: true, verified: false, useMain: false, scheme: "http", url: "127.0.0.1:8089/s31/", username: "zml" });
	});
	await ZML.Storage.setPassword(dav.libraryID, "zml", "zml-test-password");
	ZML.Storage.resetController(dav.libraryID);
	// as the settings page does: the choice is shared with the other computers
	await ZML.Shared.publish(dav.libraryID);
	for (let f of ["s31/", "s31/zotero/"]) {
		await Zotero.HTTP.request("MKCOL", "http://zml:zml-test-password@127.0.0.1:8089/" + f, { successCodes: [201, 405], errorDelayMax: 0 });
	}
	await Zotero.Sync.Runner.getStorageController("webdav", { libraryID: dav.libraryID }).checkServer();
	ZML.Libraries.setSyncEnabled(dav, false);

	// A synced library the person chose to show under Group Libraries again
	let back = await ZML.Libraries.create(NAMES[2]);
	await ZML.Libraries.linkToGroup(back, GIDS[1]);
	await ZML.Libraries.releaseGroup(back);

	let state = {
		local: { libraryID: local.libraryID, itemID: item.id, attKey: att.key, collectionID: coll.id, searchID: search.id },
		dav: { libraryID: dav.libraryID },
		back: { libraryID: back.libraryID },
		order: ZoteroPane.collectionsView._rows.filter(r => r.level == 0 && r.ref && r.ref.name).map(r => r.ref.name),
	};
	Zotero.Prefs.set("extensions.zml-test.31", JSON.stringify(state), true);
	out.state = state;
	out.pass = ZML.Libraries.isManagedLibrary(local) && ZML.Libraries.isLinkedLibrary(dav)
		&& !ZML.Libraries.isManagedLibrary(back) && ZML.Settings.get(dav.libraryID).fileSync.verified === true;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
return out;
