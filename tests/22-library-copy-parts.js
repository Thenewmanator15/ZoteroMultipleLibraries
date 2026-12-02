// Smoke test: a library copy too big for one zip is split into parts, none over
// the cap, and opens again — run with tools/zml-exec.sh -f tests/22-library-copy-parts.js
const ZML = Zotero.MultipleLibraries;
const Copy = ZML.Copy;
const NAMES = ["CP Parts", "CP Parts B", "CP Parts C", "CP Parts D", "CP Parts X"];
let out = {};
async function clean() {
	for (let l of ZML.Libraries.getAll().filter(l => NAMES.includes(l.name))) {
		await ZML.Libraries.erase(l);
	}
}
let tmp = PathUtils.join(PathUtils.tempDir, "zml-copy-22");
let copyPath = PathUtils.join(tmp, "CP Parts.zotlib");
let caps = { bytes: Copy.PART_MAX_BYTES, files: Copy.PART_MAX_FILES, batch: Copy.BATCH_FILES, move: Copy._move };
let names = async () => (await IOUtils.getChildren(tmp)).map(p => PathUtils.filename(p)).filter(n => n.startsWith("CP Parts.zotlib")).sort();
let entryCount = (path) => {
	let zr = Components.classes["@mozilla.org/libjar/zip-reader;1"].createInstance(Components.interfaces.nsIZipReader);
	zr.open(Zotero.File.pathToFile(path));
	let n = 0, en = zr.findEntries(null);
	while (en.hasMore()) {
		if (!en.getNext().endsWith("/")) {
			n++;
		}
	}
	zr.close();
	return n;
};
let hashes = async (libraryID) => {
	let map = {};
	for (let item of (await Zotero.Items.getAll(libraryID, false, true)).filter(i => i.isStoredFileAttachment())) {
		map[item.attachmentFilename] = (await item.fileExists()) ? await item.attachmentHash : "MISSING";
	}
	return Object.keys(map).sort().map(name => name + "=" + map[name]);
};
let code = async (fn) => {
	try {
		await fn();
		return "no error";
	}
	catch (e) {
		return e.code ? e.code + (e.detail ? ":" + e.detail : "") : String(e);
	}
};
try {
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
	await IOUtils.makeDirectory(tmp);
	let A = await ZML.Libraries.create("CP Parts");
	let sizes = [3000, 3000, 3000, 3000, 3000, 3000, 10000];
	for (let i = 0; i < sizes.length; i++) {
		let file = PathUtils.join(tmp, i == 6 ? "big.bin" : `f${i + 1}.bin`);
		await IOUtils.writeUTF8(file, String.fromCharCode(97 + i).repeat(sizes[i]));
		await Zotero.Attachments.importFromFile({ file, libraryID: A.libraryID, contentType: "application/octet-stream" });
	}
	let original = await hashes(A.libraryID);
	let librariesBefore = ZML.Libraries.getAll().length;

	// ---- a cap of 8 KB: several parts, the 10 KB file beside them
	Copy.PART_MAX_BYTES = 8192;
	let saved = await Copy.save(A.libraryID, copyPath);
	let partSizes = [];
	for (let p of saved.parts) {
		partSizes.push((await IOUtils.stat(p)).size);
	}
	let files = await names();
	let header = await Copy.readHeader(saved.parts[1]);
	out.split = {
		files, partSizes, loose: saved.loose.map(p => PathUtils.filename(p)),
		headerParts: header.parts.map(p => p.name), headerLoose: header.loose.map(f => f.name),
		filesCount: saved.files,
	};
	let opened = await Copy.open(saved.parts[1], "CP Parts B");
	out.split.opened = JSON.stringify(await hashes(opened.library.libraryID)) == JSON.stringify(original);
	out.split.openedFiles = opened.files;
	await ZML.Libraries.erase(opened.library);
	out.splitPass = saved.parts.length >= 3 && partSizes.every(s => s <= 8192) && saved.loose.length == 1
		&& /^CP Parts\.zotlib\.[A-Z0-9]{8}\.big\.bin$/.test(out.split.loose[0])
		&& out.split.headerParts.join() == saved.parts.slice(1).map(p => PathUtils.filename(p)).join()
		&& out.split.headerParts[0] == "CP Parts.zotlib.002" && saved.files == 7
		&& !files.some(n => n.endsWith(".saving")) && out.split.opened && opened.files == 7
		&& original.length == 7 && original.every(h => !h.endsWith("MISSING"));

	// ---- a part or the loose file missing, or cut short: refused, nothing made
	let part2 = saved.parts[1], held = PathUtils.join(tmp, "held");
	await IOUtils.move(part2, held);
	out.missingPart = await code(() => Copy.open(copyPath, "CP Parts X"));
	await IOUtils.move(held, part2);
	let bytes = await IOUtils.read(part2);
	await IOUtils.write(part2, bytes.slice(0, bytes.length - 10));
	out.shortPart = await code(() => Copy.open(copyPath, "CP Parts X"));
	await IOUtils.write(part2, bytes);
	await IOUtils.move(saved.loose[0], held);
	out.missingLoose = await code(() => Copy.open(copyPath, "CP Parts X"));
	await IOUtils.move(held, saved.loose[0]);
	out.nothingMade = ZML.Libraries.getAll().length == librariesBefore;
	out.missingPass = out.missingPart == "part-missing:CP Parts.zotlib.002"
		&& out.shortPart == "part-missing:CP Parts.zotlib.002"
		&& out.missingLoose == "part-missing:" + out.split.loose[0] && out.nothingMade;

	// ---- a cap of three entries a part
	Copy.PART_MAX_BYTES = caps.bytes;
	Copy.PART_MAX_FILES = 3;
	let byCount = await Copy.save(A.libraryID, copyPath);
	out.byCount = { parts: byCount.parts.length, entries: byCount.parts.map(entryCount), files: await names() };
	let opened2 = await Copy.open(copyPath, "CP Parts C");
	out.byCount.opened = JSON.stringify(await hashes(opened2.library.libraryID)) == JSON.stringify(original);
	await ZML.Libraries.erase(opened2.library);
	out.countPass = byCount.parts.length == 4 && out.byCount.entries.every(n => n <= 3) && byCount.loose.length == 0
		&& out.byCount.opened
		// the 8 KB copy's fifth part and loose file are gone; nothing else in the folder was touched
		&& out.byCount.files.join() == byCount.parts.map(p => PathUtils.filename(p)).join()
		&& await IOUtils.exists(PathUtils.join(tmp, "big.bin"));

	// ---- back to one part: the older copy's other parts go
	Copy.PART_MAX_FILES = caps.files;
	let single = await Copy.save(A.libraryID, copyPath);
	out.single = { parts: single.parts.length, files: await names() };
	let opened3 = await Copy.open(copyPath, "CP Parts D");
	out.single.opened = JSON.stringify(await hashes(opened3.library.libraryID)) == JSON.stringify(original);
	out.singlePass = single.parts.length == 1 && out.single.files.join() == "CP Parts.zotlib" && out.single.opened;

	await ZML.Libraries.erase(opened3.library);

	// ---- a part's name already taken by a file of some other copy: refused, that file untouched
	Copy.PART_MAX_BYTES = 8192;
	let otherDir = PathUtils.join(tmp, "other");
	await IOUtils.makeDirectory(otherDir);
	let stranger = PathUtils.join(otherDir, "New.zotlib.002");
	await IOUtils.writeUTF8(stranger, "another copy's second part");
	out.inTheWay = await code(() => Copy.save(A.libraryID, PathUtils.join(otherDir, "New.zotlib")));
	out.inTheWayLeft = (await IOUtils.getChildren(otherDir)).map(p => PathUtils.filename(p)).sort();
	out.inTheWayPass = out.inTheWay == "in-the-way:New.zotlib.002" && out.inTheWayLeft.join() == "New.zotlib.002"
		&& (await IOUtils.readUTF8(stranger)) == "another copy's second part";

	// ---- a rename failing half way: the copy that was there is put back exactly
	let keepDir = PathUtils.join(tmp, "keep");
	await IOUtils.makeDirectory(keepDir);
	let keepPath = PathUtils.join(keepDir, "Keep.zotlib");
	let first = await Copy.save(A.libraryID, keepPath);
	let sizesBefore = [];
	for (let f of [...first.parts, ...first.loose]) {
		sizesBefore.push(PathUtils.filename(f) + ":" + (await IOUtils.stat(f)).size + ":" + await Zotero.Utilities.Internal.md5Async(f));
	}
	let moves = 0, total = 2 * (first.parts.length + first.loose.length);
	Copy._move = (from, to) => {
		moves++;
		if (moves == total) {
			throw new Error("simulated: the last file could not be renamed");
		}
		return IOUtils.move(from, to);
	};
	out.renameFailed = await code(() => Copy.save(A.libraryID, keepPath));
	Copy._move = caps.move;
	let sizesAfter = [];
	for (let f of [...first.parts, ...first.loose]) {
		sizesAfter.push((await IOUtils.exists(f))
			? PathUtils.filename(f) + ":" + (await IOUtils.stat(f)).size + ":" + await Zotero.Utilities.Internal.md5Async(f)
			: PathUtils.filename(f) + ":GONE");
	}
	out.rollback = {
		moves, total,
		same: sizesBefore.join() == sizesAfter.join(),
		left: (await IOUtils.getChildren(keepDir)).map(p => PathUtils.filename(p)).filter(n => /\.(saving|replaced)$/.test(n)),
		stillOpens: await code(() => Copy.readHeader(keepPath)),
	};
	out.rollbackPass = out.renameFailed.includes("simulated") && moves == total && out.rollback.same
		&& !out.rollback.left.length && out.rollback.stillOpens == "no error";

	// ---- a file that goes while the copy is being saved is counted, not fatal
	Copy.PART_MAX_BYTES = caps.bytes;
	Copy.BATCH_FILES = 1;
	// The copy writes files in the order Zotero.Items.getAll gives; with one file
	// a batch, the last of them is still to be written when the first batch
	// reports progress (a fixed "f5.bin" was sometimes already written)
	let victim = (await Zotero.Items.getAll(A.libraryID, false, true)).filter(i => /^f\d+\.bin$/.test(i.attachmentFilename || "")).pop();
	let victimPath = await victim.getFilePathAsync();
	let deleted = false;
	let goneSave = await Copy.save(A.libraryID, PathUtils.join(tmp, "Gone.zotlib"), {
		onProgress: (d, t, phase) => {
			if (phase == "files" && !deleted) {
				deleted = true;
				Zotero.File.pathToFile(victimPath).remove(false);
			}
		},
	});
	Copy.BATCH_FILES = caps.batch;
	let goneOpen = await Copy.open(PathUtils.join(tmp, "Gone.zotlib"), "CP Parts D");
	out.gone = {
		deleted, saved: [goneSave.files, goneSave.missingFiles], opened: [goneOpen.files, goneOpen.missingFiles],
		header: (await Copy.readHeader(PathUtils.join(tmp, "Gone.zotlib"))).counts,
	};
	out.gonePass = deleted && goneSave.files == 6 && goneSave.missingFiles == 1
		&& goneOpen.files == 6 && goneOpen.missingFiles == 1 && out.gone.header.files == 6 && out.gone.header.missingFiles == 1;

	out.paths = {
		first: Copy.firstPartPath("C:\\x\\Thesis.zotlib.002"),
		same: Copy.firstPartPath("C:\\x\\Thesis.zotlib"),
		is: [Copy.isCopyPath("a.zotlib"), Copy.isCopyPath("a.ZOTLIB.014"), Copy.isCopyPath("a.zip"), Copy.isCopyPath("a.zotlib.bak")],
	};
	out.pathsPass = out.paths.first == "C:\\x\\Thesis.zotlib" && out.paths.same == "C:\\x\\Thesis.zotlib"
		&& out.paths.is.join() == "true,true,false,false";

	out.pass = out.splitPass && out.missingPass && out.countPass && out.singlePass && out.pathsPass
		&& out.inTheWayPass && out.rollbackPass && out.gonePass;
}
catch (e) {
	out.error = String(e) + "\n" + (e.stack || "").slice(0, 900);
}
finally {
	Copy.PART_MAX_BYTES = caps.bytes;
	Copy.PART_MAX_FILES = caps.files;
	Copy.BATCH_FILES = caps.batch;
	Copy._move = caps.move;
	await clean();
	await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
}
return out;
