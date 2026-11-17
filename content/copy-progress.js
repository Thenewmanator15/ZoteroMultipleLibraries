/*
 * The progress window for a library copy. The opener passes
 * { title, cancelLabel, state }; this window draws `state` and sets
 * state.cancelled when Cancel is pressed or the window is closed.
 */
window.addEventListener("load", () => {
	let { title, cancelLabel, state } = window.arguments[0];
	document.title = title;
	let label = document.getElementById("label");
	let bar = document.getElementById("bar");
	let cancel = document.getElementById("cancel");
	cancel.textContent = cancelLabel;
	state.render = () => {
		label.textContent = state.label || "";
		if (state.total > 0) {
			bar.value = Math.round(100 * Math.min(state.done, state.total) / state.total);
		}
		else {
			bar.removeAttribute("value");
		}
	};
	state.render();
	cancel.addEventListener("click", () => {
		state.cancelled = true;
		cancel.disabled = true;
	});
	window.addEventListener("unload", () => {
		state.render = null;
		if (!state.closed) {
			state.cancelled = true;
		}
	});
	window.sizeToContent();
});
