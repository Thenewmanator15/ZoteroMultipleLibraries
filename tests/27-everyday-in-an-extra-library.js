// Scenario: someone works in an extra library the way they work in My Library.
// Import a RIS file, save from the browser connector while the library is
// selected, find things (quick search, saved search, full text), colour a tag,
// use the Bin, merge duplicates, cite an item (its URI goes there and back),
// and export the library. Run with
// tools\test-kit.ps1 exec tests\27-everyday-in-an-extra-library.js
const ZML = Zotero.MultipleLibraries;
const NAME = "27 Everyday";
let out = {};
let checks = {};

async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => l.name == NAME)) {
		await ZML.Libraries.erase(l);
	}
}
async function idsOf(libraryID, conditions) {
	let s = new Zotero.Search();
	s.libraryID = libraryID;
	for (let [c, op, v] of conditions) {
		s.addCondition(c, op, v);
	}
	return (await s.search()).sort();
}

try {
	await clean();
	let lib = await ZML.Libraries.create(NAME);
	let L = lib.libraryID;
	let mine = Zotero.Libraries.userLibraryID;
	let myCountBefore = (await Zotero.Items.getAll(mine, true, false, true)).length;

	// ---- import a RIS file into the library
	let ris = "TY  - JOUR\nTI  - Imported wolves of the north\nAU  - Lindqvist, Anna\nPY  - 2021\nDO  - 10.1234/wolves.2021\nKW  - wolves\nER  - \n\n"
		+ "TY  - BOOK\nTI  - Imported bears of the south\nAU  - Moreau, Paul\nPY  - 2019\nER  - \n";
	let translate = new Zotero.Translate.Import();
	translate.setString(ris);
	let translators = await translate.getTranslators();
	translate.setTranslator(translators[0]);
	let imported = await translate.translate({ libraryID: L });
	checks.import = imported.length == 2 && imported.every(i => i.libraryID == L);

	// ---- save from the browser connector while the library is selected
	await ZoteroPane.collectionsView.selectLibrary(L);
	await Zotero.Promise.delay(200);
	let port = Zotero.Prefs.get("httpServer.port");
	let body = JSON.stringify({
		sessionID: "zml27-" + Zotero.Utilities.randomString(6),
		uri: "https://example.org/article",
		items: [{ itemType: "journalArticle", title: "Saved from the browser", creators: [{ firstName: "Ines", lastName: "Okafor", creatorType: "author" }], attachments: [], tags: [], notes: [], id: "zml27a" }],
	});
	let req = await Zotero.HTTP.request("POST", `http://127.0.0.1:${port}/connector/saveItems`, {
		body, headers: { "Content-Type": "application/json", "X-Zotero-Connector-API-Version": "3" }, successCodes: [201], errorDelayMax: 0,
	});
	let saved = null;
	for (let i = 0; i < 30 && !saved; i++) {
		await Zotero.Promise.delay(100);
		saved = (await Zotero.Items.getAll(L, true)).find(i => i.getField("title") == "Saved from the browser");
	}
	checks.connector = req.status == 201 && !!saved && (await Zotero.Items.getAll(mine, true, false, true)).length == myCountBefore;

	// ---- find things
	let wolves = imported.find(i => i.getField("title").includes("wolves"));
	checks.quickSearch = (await idsOf(L, [["quicksearch-titleCreatorYear", "contains", "Lindqvist"]])).join() == String(wolves.id);
	let saved1 = new Zotero.Search();
	saved1.libraryID = L;
	saved1.name = "Imported things";
	saved1.addCondition("title", "contains", "Imported");
	await saved1.saveTx();
	checks.savedSearch = saved1.libraryID == L && (await saved1.search()).length == 2;

	let tmp = PathUtils.join(PathUtils.tempDir, "zml27-notes.txt");
	await IOUtils.writeUTF8(tmp, "field notes mentioning the word zygoptera only here");
	let text = await Zotero.Attachments.importFromFile({ file: tmp, libraryID: L, parentItemID: wolves.id, contentType: "text/plain" });
	await IOUtils.remove(tmp);
	await Zotero.Fulltext.indexItems([text.id]);
	checks.fullText = (await idsOf(L, [["fulltextContent", "contains", "zygoptera"]])).includes(text.id)
		&& !(await idsOf(mine, [["fulltextContent", "contains", "zygoptera"]])).length;

	// ---- a coloured tag belongs to this library
	await Zotero.Tags.setColor(L, "wolves", "#FF6666", 0);
	checks.tagColour = !!Zotero.Tags.getColor(L, "wolves") && !Zotero.Tags.getColor(mine, "wolves");

	// ---- the Bin
	let bears = imported.find(i => i.getField("title").includes("bears"));
	bears.deleted = true;
	await bears.saveTx();
	let inBin = (await idsOf(L, [["deleted", "true", ""]])).includes(bears.id);
	bears.deleted = false;
	await bears.saveTx();
	let restored = !Zotero.Items.get(bears.id).deleted;
	bears.deleted = true;
	await bears.saveTx();
	await Zotero.Items.emptyTrash(L);
	checks.bin = inBin && restored && !Zotero.Items.get(bears.id);

	// ---- duplicates found and merged inside this library
	let dup = new Zotero.Item("journalArticle");
	dup.libraryID = L;
	dup.setField("title", "Imported wolves of the north");
	dup.setField("DOI", "10.1234/wolves.2021");
	await dup.saveTx();
	let dupSearch = await new Zotero.Duplicates(L).getSearchObject();
	let dupIDs = await dupSearch.search();
	let found = dupIDs.includes(wolves.id) && dupIDs.includes(dup.id);
	await Zotero.Items.merge(wolves, [dup]);
	checks.duplicates = found && Zotero.Items.get(dup.id).deleted && !Zotero.Items.get(wolves.id).deleted;

	// ---- citing: the item's URI leads back to it
	let uri = Zotero.URI.getItemURI(wolves);
	let back = await Zotero.URI.getURIItem(uri);
	checks.citeURI = !!back && back.id == wolves.id;

	// ---- export the library to BibTeX
	let exp = new Zotero.Translate.Export();
	exp.setItems(await Zotero.Items.getAll(L, true));
	exp.setTranslator("9cb70025-a888-4a29-a210-93ec52da40d4");
	let bib = await new Promise((resolve, reject) => {
		exp.setHandler("done", (obj, ok) => ok ? resolve(obj.string) : reject(new Error("export failed")));
		exp.translate();
	});
	checks.export = bib.includes("Imported wolves of the north") && bib.includes("Saved from the browser") && !bib.includes("bears");

	out.checks = checks;
	out.pass = Object.values(checks).every(Boolean) && Object.keys(checks).length == 10;
}
catch (e) {
	out.checks = checks;
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	await clean();
}
return out;
