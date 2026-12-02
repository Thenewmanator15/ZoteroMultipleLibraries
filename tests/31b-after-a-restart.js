// Scenario, part 2 of 2: after Zotero restarted (tests/31a set things up),
// every library is back as it was: in the tree in the same order, its items,
// collection, saved search, tag colour and file, the WebDAV library's settings,
// password and "verified" state, its paused sync, and the library shown under
// Group Libraries stays there. Then it all goes again.
// Run both with tools\test-kit.ps1 all "^31"
const ZML = Zotero.MultipleLibraries;
const NAMES = ["31 Local", "31 On WebDAV", "31 Shown as a group"];
const GIDS = [7660001, 7660002];
let out = {};

try {
	let raw = Zotero.Prefs.get("extensions.zml-test.31", true);
	if (!raw) {
		return { skipped: "run tests/31a first (tools\\test-kit.ps1 all \"^31\")" };
	}
	let state = JSON.parse(raw);
	let local = Zotero.Libraries.get(state.local.libraryID);
	let dav = Zotero.Libraries.get(state.dav.libraryID);
	let back = Zotero.Libraries.get(state.back.libraryID);
	let item = Zotero.Items.get(state.local.itemID);
	let att = item && Zotero.Items.get(item.getAttachments()[0]);
	let attPath = att && await att.getFilePathAsync();
	let search = Zotero.Searches.get(state.local.searchID);
	let skip = JSON.parse(Zotero.Prefs.get("sync.librariesToSkip") || "[]");
	out.after = {
		order: ZoteroPane.collectionsView._rows.filter(r => r.level == 0 && r.ref && r.ref.name).map(r => r.ref.name),
		local: !!local && local.name == NAMES[0] && ZML.Libraries.isLocalLibrary(local) && skip.includes("G" + local.groupID),
		item: !!item && item.getField("title") == "31 survives a restart" && item.inCollection(state.local.collectionID),
		file: !!attPath && (await IOUtils.readUTF8(attPath)) == "31 file content",
		search: !!search && (await search.search()).includes(state.local.itemID),
		tagColour: !!Zotero.Tags.getColor(state.local.libraryID, "31 keep"),
		dav: !!dav && ZML.Libraries.isLinkedLibrary(dav) && dav.groupID == GIDS[0],
		davSettings: !!dav && ZML.Settings.get(dav.libraryID).fileSync.url == "127.0.0.1:8089/s31/"
			&& ZML.Settings.get(dav.libraryID).fileSync.verified === true,
		davPassword: !!dav && (await ZML.Storage.getPassword(dav.libraryID)) == "zml-test-password",
		davPaused: !!dav && !ZML.Libraries.isSyncEnabled(dav),
		back: !!back && !ZML.Libraries.isManagedLibrary(back),
	};
	out.after.sameOrder = JSON.stringify(out.after.order) == JSON.stringify(state.order);
	out.pass = Object.entries(out.after).every(([k, v]) => k == "order" || v === true);
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
	for (let gid of GIDS) {
		let g = Zotero.Groups.get(gid);
		if (g) {
			await g.eraseTx();
		}
	}
	Zotero.Prefs.clear("extensions.zml-test.31", true);
}
return out;
