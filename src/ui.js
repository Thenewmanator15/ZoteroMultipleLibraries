/* global Zotero, Services, ZoteroMultipleLibraries */
/*
 * Menus and dialogs: New Library…, New Library from File…, Save Library Copy…,
 * Library Settings…, Rename Library…, Delete Library…
 */

ZoteroMultipleLibraries.UI = {
	_menuIDs: [],

	init() {
		const ZML = ZoteroMultipleLibraries;
		const libraryIcon = "chrome://zotero/skin/16/universal/library.svg";

		let isManagedRow = rows => rows && rows.length == 1
			&& rows[0].type == "group" && ZML.Libraries.isManagedLibrary(rows[0].ref);
		let isPlainGroupRow = rows => rows && rows.length == 1
			&& rows[0].type == "group" && !ZML.Libraries.isManagedLibrary(rows[0].ref);
		let isLinkedRow = rows => rows && rows.length == 1
			&& rows[0].type == "group" && ZML.Libraries.isLinkedLibrary(rows[0].ref);
		// My Library, a group or one of this plugin's libraries: anything but a feed
		let isLibraryRow = rows => rows && rows.length == 1
			&& (rows[0].type == "library" || rows[0].type == "group");

		// Collection tree context menu
		this._menuIDs.push(Zotero.MenuManager.registerMenu({
			menuID: "zotero-multiple-libraries-collection",
			pluginID: ZML.id,
			target: "main/library/collection",
			menus: [
				{
					menuType: "menuitem",
					l10nID: "zml-menu-new-library",
					icon: libraryIcon,
					onCommand: (event, _context) => this.newLibrary(event.target.ownerGlobal),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-new-library-from-file",
					icon: libraryIcon,
					onCommand: (event, _context) => this.newLibraryFromFile(event.target.ownerGlobal),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-save-library-copy",
					onShowing: (_event, context) => context.setVisible(isLibraryRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.saveLibraryCopy(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-library-settings",
					onShowing: (_event, context) => context.setVisible(isManagedRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.openSettings(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-rename-library",
					onShowing: (_event, context) => context.setVisible(isManagedRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.renameLibrary(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-delete-library",
					onShowing: (_event, context) => context.setVisible(isManagedRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.deleteLibrary(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-adopt-group",
					icon: libraryIcon,
					onShowing: (_event, context) => context.setVisible(isPlainGroupRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.adoptGroup(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-release-group",
					onShowing: (_event, context) => context.setVisible(isLinkedRow(context.collectionTreeRows)),
					onCommand: (event, context) => this.releaseGroup(
						event.target.ownerGlobal, context.collectionTreeRows[0].ref
					),
				},
			],
		}));

		// File menu
		this._menuIDs.push(Zotero.MenuManager.registerMenu({
			menuID: "zotero-multiple-libraries-file",
			pluginID: ZML.id,
			target: "main/menubar/file",
			menus: [
				{
					menuType: "menuitem",
					l10nID: "zml-menu-new-library",
					icon: libraryIcon,
					onCommand: (event, _context) => this.newLibrary(event.target.ownerGlobal),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-new-library-from-file",
					icon: libraryIcon,
					onCommand: (event, _context) => this.newLibraryFromFile(event.target.ownerGlobal),
				},
				{
					menuType: "menuitem",
					l10nID: "zml-menu-save-library-copy",
					onShowing: (event, context) => context.setEnabled(
						!!this._selectedLibrary(event.target.ownerGlobal)
					),
					onCommand: (event, _context) => this.saveLibraryCopy(
						event.target.ownerGlobal, this._selectedLibrary(event.target.ownerGlobal)
					),
				},
			],
		}));
	},

	/**
	 * The library selected in a window, unless it is a feed
	 */
	_selectedLibrary(window) {
		try {
			let library = Zotero.Libraries.get(window.ZoteroPane.getSelectedLibraryID());
			return library && library.libraryType != "feed" ? library : null;
		}
		catch (e) {
			return null;
		}
	},

	uninit() {
		for (let id of this._menuIDs) {
			if (id) {
				Zotero.MenuManager.unregisterMenu(id);
			}
		}
		this._menuIDs = [];
		for (let win of Zotero.getMainWindows()) {
			this.removeToolbarButton(win);
		}
	},

	TOOLBAR_BUTTON_ID: "zml-tb-library-add",

	/**
	 * "New Library…" just before Zotero's "New Collection…" in the toolbar
	 * above the libraries and collections
	 */
	addToolbarButton(window) {
		const ZML = ZoteroMultipleLibraries;
		let doc = window.document;
		let before = doc.getElementById("zotero-tb-collection-add");
		if (!before || doc.getElementById(this.TOOLBAR_BUTTON_ID)) {
			return;
		}
		let button = doc.createXULElement("toolbarbutton");
		button.id = this.TOOLBAR_BUTTON_ID;
		button.className = "zotero-tb-button";
		button.setAttribute("tabindex", "-1");
		// Set directly rather than by data-l10n-id: a window's Fluent strings can
		// go stale when another plugin starts after this one
		button.setAttribute("tooltiptext", this._getString("zml-tb-new-library"));
		button.style.listStyleImage = ZML._chromeHandle
			? 'url("chrome://zotero-multiple-libraries/content/add-library.svg")'
			: `url("${ZML.rootURI}content/add-library.svg")`;
		// Zotero colours its own toolbar icons by button ID; match them
		button.style.fill = "currentColor";
		button.addEventListener("command", () => this.newLibrary(window));
		before.before(button);
	},

	removeToolbarButton(window) {
		let button = window.document.getElementById(this.TOOLBAR_BUTTON_ID);
		if (button) {
			button.remove();
		}
	},

	/**
	 * Per-window tweaks to Zotero's own collection context menu
	 */
	attachWindow(window) {
		const ZML = ZoteroMultipleLibraries;
		const Patches = ZML.Util.Patches;
		let pane = window.ZoteroPane;
		try {
			this.addToolbarButton(window);
		}
		catch (e) {
			ZML.Util.error(e);
		}
		if (!pane || Patches.isWrapped(pane, "buildCollectionContextMenu")) {
			return;
		}
		// A local library has nothing to sync: hide "Sync" (and the separator after it)
		Patches.wrap(pane, "buildCollectionContextMenu", original => async function (...args) {
			let result = await original.apply(this, args);
			try {
				let rows = this.getCollectionTreeRows();
				if (rows.length == 1 && rows[0].type == "group" && ZML.Libraries.isLocalLibrary(rows[0].ref)) {
					let menu = window.document.getElementById("zotero-collectionmenu");
					for (let id of ["sync", "sep1"]) {
						let item = menu.querySelector("#" + id);
						if (item) {
							item.setAttribute("hidden", true);
						}
					}
				}
			}
			catch (e) {
				ZML.Util.error(e);
			}
			return result;
		});
	},

	_getString(id, args) {
		return ZoteroMultipleLibraries.Util.getString(id, args);
	},

	/**
	 * Prompt for a library name until it is valid or the user cancels
	 *
	 * @return {String|null}
	 */
	_askName(window, titleID, text, initial, exceptLibraryID) {
		const Libraries = ZoteroMultipleLibraries.Libraries;
		let title = this._getString(titleID);
		let value = initial || "";
		while (true) {
			let result = { value };
			let ok = Services.prompt.prompt(window, title, text, result, null, {});
			if (!ok) {
				return null;
			}
			let name = result.value.trim();
			value = result.value;
			if (!name) {
				Services.prompt.alert(window, title, this._getString("zml-error-name-empty"));
				continue;
			}
			if (Libraries.nameExists(name, exceptLibraryID)) {
				Services.prompt.alert(window, title, this._getString("zml-error-name-exists", { name }));
				continue;
			}
			return name;
		}
	},

	async newLibrary(window) {
		const ZML = ZoteroMultipleLibraries;
		try {
			let name = this._askName(
				window,
				"zml-new-library-title",
				this._getString("zml-new-library-text"),
				this._getString("zml-new-library-default-name")
			);
			if (name === null) {
				return null;
			}
			let library = await ZML.Libraries.create(name);
			await ZML.Tree.selectLibrary(window, library.libraryID);
			return library;
		}
		catch (e) {
			ZML.Util.error(e);
			Services.prompt.alert(window, this._getString("zml-new-library-title"), String(e));
			return null;
		}
	},

	_alert(window, title, message) {
		Services.prompt.alert(window, title, message);
	},

	_confirm(window, title, message) {
		return Services.prompt.confirm(window, title, message);
	},

	/**
	 * Import a file into a new library of its own, so that an import never
	 * lands in whichever library happened to be selected. The library is
	 * only made for a file Zotero can read, and is named after the file
	 * unless the user types another name. A .zotlib copy opens as the
	 * library it was saved from (see _newLibraryFromCopy).
	 *
	 * @param {Window} window
	 * @param {String} [path] - The file to import; asked for if not given
	 * @return {Promise<Zotero.Group|null>}
	 */
	async newLibraryFromFile(window, path) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-new-library-from-file-title");
		try {
			if (!path) {
				let { FilePicker } = window.ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
				let fp = new FilePicker();
				fp.init(window, title, fp.modeOpen);
				fp.appendFilters(fp.filterAll);
				fp.appendFilter(this._getString("zml-copy-file-type"), "*.zotlib");
				if (await fp.show() != fp.returnOK) {
					return null;
				}
				path = fp.file;
			}
			if (ZML.Copy.isCopyPath(path)) {
				// A whole-library copy made by "Save Library Copy…"
				return await this._newLibraryFromCopy(window, path);
			}
			let translation = new Zotero.Translate.Import();
			translation.setLocation(Zotero.File.pathToFile(path));
			if (!(await translation.getTranslators()).length) {
				this._alert(window, title, this._getString("zml-new-library-from-file-unsupported"));
				return null;
			}
			let fileName = window.PathUtils.filename(path);
			let name = this._askName(
				window,
				"zml-new-library-from-file-title",
				this._getString("zml-new-library-text"),
				fileName.replace(/\.[^.]+$/, "") || fileName
			);
			if (name === null) {
				return null;
			}
			let library = await ZML.Libraries.create(name);
			await ZML.Tree.selectLibrary(window, library.libraryID);
			// Zotero's own import, into the library now selected and without a
			// collection wrapped around what the file holds
			let ok = await window.Zotero_File_Interface.importFile({ file: path, addToLibraryRoot: true });
			if (ok === false && !(await ZML.Libraries.hasContent(library.libraryID))) {
				// Zotero has said why; don't leave an empty library behind
				await ZML.Libraries.erase(library);
				return null;
			}
			return library;
		}
		catch (e) {
			ZML.Util.error(e);
			this._alert(window, title, String(e));
			return null;
		}
	},

	/**
	 * A window showing how far a save or an open has got, with Cancel
	 *
	 * @return {Object} { update(done, total, label), cancelled, close() }
	 */
	_openProgress(window, title) {
		const ZML = ZoteroMultipleLibraries;
		let state = { cancelled: false, closed: false, done: 0, total: 0, label: "", render: null };
		let dialog = null;
		if (ZML._chromeHandle) {
			try {
				dialog = window.openDialog(
					"chrome://zotero-multiple-libraries/content/copy-progress.xhtml",
					"",
					"chrome,centerscreen,resizable=no,dialog=yes",
					{ title, cancelLabel: this._getString("zml-copy-cancel"), state }
				);
			}
			catch (e) {
				ZML.Util.error(e);
			}
		}
		return {
			update(done, total, label) {
				state.done = done;
				state.total = total;
				state.label = label;
				if (state.render) {
					state.render();
				}
			},
			get cancelled() {
				return state.cancelled;
			},
			close() {
				state.closed = true;
				try {
					if (dialog && !dialog.closed) {
						dialog.close();
					}
				}
				catch (e) {}
			},
		};
	},

	/**
	 * What to tell the user when saving or opening a copy fails
	 */
	_copyErrorText(e) {
		const CODES = ["format-newer", "unknown-type", "unknown-field", "part-missing", "damaged",
			"not-a-copy", "cannot-write", "in-the-way"];
		if (e && CODES.includes(e.code)) {
			return this._getString("zml-copy-error-" + e.code, { detail: e.detail || "" });
		}
		return this._getString("zml-copy-error-other", { error: String(e && e.message || e) });
	},

	/**
	 * Save a whole library (My Library, a group or one of this plugin's) to a
	 * .zotlib copy that "New Library from File…" opens again
	 *
	 * @param {Window} window
	 * @param {Zotero.Library} library
	 * @param {String} [path] - Where to save; asked for if not given
	 * @return {Promise<Object|null>} What Copy.save() returned, or null
	 */
	async saveLibraryCopy(window, library, path) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-copy-save-title");
		let progress = null;
		try {
			if (!library || library.libraryType == "feed") {
				return null;
			}
			if (!path) {
				let { FilePicker } = window.ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
				let fp = new FilePicker();
				fp.init(window, title, fp.modeSave);
				fp.appendFilter(this._getString("zml-copy-file-type"), "*.zotlib");
				fp.defaultString = Zotero.File.getValidFileName(library.name) + ".zotlib";
				fp.defaultExtension = "zotlib";
				let rv = await fp.show();
				if (rv != fp.returnOK && rv != fp.returnReplace) {
					return null;
				}
				path = fp.file;
				if (!ZML.Copy.isCopyPath(path)) {
					path += ".zotlib";
				}
				path = ZML.Copy.firstPartPath(path);
				// The picker asked about the name as typed; ask again if the
				// file that will really be written is another one
				if (path != fp.file && await window.IOUtils.exists(path)
						&& !this._confirm(window, title, this._getString(
							"zml-copy-replace", { name: window.PathUtils.filename(path) }
						))) {
					return null;
				}
			}
			progress = this._openProgress(window, title);
			let result = await ZML.Copy.save(library.libraryID, path, {
				onProgress: (done, total, phase) => progress.update(
					done, total, this._getString("zml-copy-progress-save-" + phase, { name: library.name })
				),
				isCancelled: () => progress.cancelled,
			});
			progress.close();
			progress = null;
			let lines = [this._getString("zml-copy-saved", {
				items: result.items, binned: result.binned, files: result.files,
			})];
			if (result.missingFiles) {
				lines.push(this._getString("zml-copy-saved-missing", { missing: result.missingFiles }));
			}
			if (result.linkedFiles) {
				lines.push(this._getString("zml-copy-saved-linked", { linked: result.linkedFiles }));
			}
			let pieces = result.parts.length + result.loose.length;
			if (pieces > 1) {
				lines.push(this._getString("zml-copy-saved-parts", {
					count: pieces, name: window.PathUtils.filename(result.parts[0]),
				}));
			}
			this._alert(window, title, lines.join("\n\n"));
			return result;
		}
		catch (e) {
			if (progress) {
				progress.close();
			}
			if (e && e.code == "cancelled") {
				return null;
			}
			ZML.Util.error(e);
			this._alert(window, title, this._copyErrorText(e));
			return null;
		}
	},

	/**
	 * Open a .zotlib copy as a new library, named as the library it was
	 * saved from ("Thesis", or "Thesis 2" when that name is taken)
	 *
	 * @return {Promise<Zotero.Group|null>}
	 */
	async _newLibraryFromCopy(window, path) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-new-library-from-file-title");
		let progress = null;
		try {
			let fileName = window.PathUtils.filename(ZML.Copy.firstPartPath(path));
			let base = ((await ZML.Copy.readName(path)) || "").trim() || fileName.replace(/\.zotlib$/i, "") || fileName;
			let name = base;
			for (let n = 2; ZML.Libraries.nameExists(name); n++) {
				name = `${base} ${n}`;
			}
			progress = this._openProgress(window, title);
			let result = await ZML.Copy.open(path, name, {
				onProgress: (done, total, phase) => progress.update(
					done, total, this._getString("zml-copy-progress-open-" + phase, { name })
				),
				isCancelled: () => progress.cancelled,
			});
			progress.close();
			progress = null;
			try {
				await ZML.Tree.selectLibrary(window, result.library.libraryID);
			}
			catch (e) {
				// The library is made; not being able to show it is not a failure
				ZML.Util.error(e);
			}
			let lines = [this._getString("zml-copy-opened", {
				name, items: result.items, files: result.files,
			})];
			if (result.missingFiles) {
				lines.push(this._getString("zml-copy-opened-missing", { missing: result.missingFiles }));
			}
			if (result.skippedLinked) {
				lines.push(this._getString("zml-copy-opened-linked", {
					linked: result.skippedLinked, others: result.skippedWithLinked,
				}));
			}
			this._alert(window, title, lines.join("\n\n"));
			return result.library;
		}
		catch (e) {
			if (progress) {
				progress.close();
			}
			if (e && e.code == "cancelled") {
				return null;
			}
			ZML.Util.error(e);
			this._alert(window, title, this._copyErrorText(e));
			return null;
		}
	},

	async renameLibrary(window, library) {
		const ZML = ZoteroMultipleLibraries;
		if (!ZML.Libraries.isManagedLibrary(library)) {
			return;
		}
		try {
			let name = this._askName(
				window,
				"zml-rename-library-title",
				this._getString("zml-rename-library-text", { name: library.name }),
				library.name,
				library.libraryID
			);
			if (name === null) {
				return;
			}
			await ZML.Libraries.rename(library, name);
		}
		catch (e) {
			ZML.Util.error(e);
			Services.prompt.alert(window, this._getString("zml-rename-library-title"), String(e));
		}
	},

	async deleteLibrary(window, library) {
		const ZML = ZoteroMultipleLibraries;
		if (!ZML.Libraries.isManagedLibrary(library)) {
			return;
		}
		try {
			let count = await ZML.Libraries.countItems(library.libraryID);
			let textID = ZML.Libraries.isLinkedLibrary(library)
				? "zml-delete-linked-library-text"
				: "zml-delete-library-text";
			let index = Zotero.Prompt.confirm({
				window,
				title: this._getString("zml-delete-library-title"),
				text: this._getString(textID, { name: library.name, count }),
				button0: this._getString("zml-delete-library-button"),
				button1: Services.prompt.BUTTON_TITLE_CANCEL,
				defaultButton: 1,
				buttonDelay: true,
			});
			if (index !== 0) {
				return;
			}
			// Move the selection away from the library that is about to vanish
			let view = window.ZoteroPane && window.ZoteroPane.collectionsView;
			if (view) {
				await view.selectLibrary(Zotero.Libraries.userLibraryID);
			}
			await ZML.Libraries.erase(library);
		}
		catch (e) {
			ZML.Util.error(e);
			Services.prompt.alert(window, this._getString("zml-delete-library-title"), String(e));
		}
	},

	/**
	 * Open the plugin's preferences pane with the given library selected
	 */
	openSettings(_window, library) {
		const ZML = ZoteroMultipleLibraries;
		if (library) {
			ZML.Util.setPref("selectLibrary", library.libraryID);
		}
		// `action` makes an already-open pane re-read the selection pref
		Zotero.Utilities.Internal.openPreferences(ZML.prefPaneID, { action: true });
	},

	/**
	 * Ask for a zotero.org group ID and link the library to it
	 *
	 * @return {Boolean} - Whether the library was linked
	 */
	async linkLibrary(window, library, groupID) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-link-confirm-title");
		try {
			groupID = parseInt(String(groupID).trim());
			if (!Number.isInteger(groupID) || groupID <= 0 || ZML.Libraries.isLocalGroupID(groupID)) {
				Services.prompt.alert(window, title, this._getString("zml-error-group-id-invalid"));
				return false;
			}
			if (!ZML.Libraries.isLocalLibrary(library)) {
				Services.prompt.alert(window, title, this._getString("zml-error-not-local"));
				return false;
			}
			let existing = Zotero.Groups.get(groupID);
			if (existing) {
				// Refuse early with a clear message; linkToGroup() checks again
				if (ZML.Libraries.isManagedLibrary(existing)) {
					Services.prompt.alert(window, title, this._getString("zml-error-group-managed", { groupID: String(groupID) }));
					return false;
				}
				if (await ZML.Libraries.hasContent(existing.libraryID)) {
					// Typically the second computer: the group already holds the content
					// uploaded elsewhere, so offer to adopt it instead of linking
					let index = Zotero.Prompt.confirm({
						window,
						title,
						text: this._getString("zml-adopt-instead-text", {
							groupID: String(groupID), groupName: existing.name, name: library.name,
						}),
						button0: this._getString("zml-adopt-button"),
						button1: Services.prompt.BUTTON_TITLE_CANCEL,
						defaultButton: 0,
					});
					if (index === 0) {
						await ZML.Libraries.adoptGroup(existing);
						return "adopted";
					}
					return false;
				}
			}
			let text = this._getString("zml-link-confirm-text", { name: library.name, groupID: String(groupID) });
			if (existing) {
				text += "\n\n" + this._getString("zml-link-confirm-replace", { name: existing.name });
			}
			let index = Zotero.Prompt.confirm({
				window,
				title,
				text,
				button0: this._getString("zml-link-confirm-button"),
				button1: Services.prompt.BUTTON_TITLE_CANCEL,
				defaultButton: 1,
			});
			if (index !== 0) {
				return false;
			}
			await ZML.Libraries.linkToGroup(library, groupID);
			return true;
		}
		catch (e) {
			ZML.Util.error(e);
			let msg;
			switch (e.code) {
				case "group-not-empty":
					msg = this._getString("zml-error-group-not-empty", { groupID: String(groupID), name: e.groupName || "" });
					break;
				case "group-managed":
					msg = this._getString("zml-error-group-managed", { groupID: String(groupID) });
					break;
				case "invalid-group":
					msg = this._getString("zml-error-group-id-invalid");
					break;
				case "not-local":
					msg = this._getString("zml-error-not-local");
					break;
				default:
					msg = String(e);
			}
			Services.prompt.alert(window, title, msg);
			return false;
		}
	},

	/**
	 * Show an existing group library as an extra library
	 *
	 * @return {Boolean}
	 */
	async adoptGroup(window, library) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-adopt-title");
		try {
			if (!library || library.libraryType != "group" || ZML.Libraries.isManagedLibrary(library)) {
				return false;
			}
			await ZML.Libraries.adoptGroup(library);
			return true;
		}
		catch (e) {
			ZML.Util.error(e);
			Services.prompt.alert(window, title, String(e));
			return false;
		}
	},

	/**
	 * Put a linked library back under Group Libraries (asks first: its file
	 * sync settings are dropped)
	 *
	 * @return {Boolean}
	 */
	async releaseGroup(window, library) {
		const ZML = ZoteroMultipleLibraries;
		let title = this._getString("zml-release-title");
		try {
			if (!ZML.Libraries.isLinkedLibrary(library)) {
				return false;
			}
			let index = Zotero.Prompt.confirm({
				window,
				title,
				text: this._getString("zml-release-text", { name: library.name }),
				button0: this._getString("zml-release-button"),
				button1: Services.prompt.BUTTON_TITLE_CANCEL,
				defaultButton: 1,
			});
			if (index !== 0) {
				return false;
			}
			let view = window.ZoteroPane && window.ZoteroPane.collectionsView;
			if (view) {
				await view.selectLibrary(Zotero.Libraries.userLibraryID);
			}
			await ZML.Libraries.releaseGroup(library);
			return true;
		}
		catch (e) {
			ZML.Util.error(e);
			Services.prompt.alert(window, title, String(e));
			return false;
		}
	},
};
