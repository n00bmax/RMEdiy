/* Switching between views. */

/* A view is addressable as #mixer, #surround and so on. Without this a
 * reload always lands on the overview, the back button leaves the console
 * entirely, and a view cannot be linked to - including by anything that
 * drives the console to capture it. The hash is the view name rather than a
 * route because there is nothing below a view to address. */
function viewFromHash() {
  const hash = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  const want = hash === "rig" ? "hardware" : hash; // its name before v0.4
  return $$(".tab").some((t) => t.dataset.view === want) ? want : null;
}
function switchView(view) {
  // First visit only. Keep the original default everywhere else, and
  // always honour a face the listener has explicitly chosen.
  if (!explicitMeterStyle) {
    state.meterStyle = surroundState.style = view === "overview" ? "dorrough" : "digital";
    markMeterStyle();
  }
  // A new page starts at its top, not wherever the last one was scrolled to.
  if (state.view !== view) window.scrollTo?.(0, 0);
  if (state.view === "room" && view !== "room") leaveRoom();
  state.view = view;
  // Guarded, because assigning the hash fires hashchange, which calls back
  // into here.
  if (viewFromHash() !== view) location.hash = view;
  const tabs = $$(".tab");
  const group = tabs.find((t) => t.dataset.view === view)?.dataset.under || view;
  for (const tab of tabs) {
    const on = tab.dataset.view === view;
    // The device page needs a device, so it shows only once one is open.
    if (tab.dataset.under) tab.hidden = tab.dataset.under !== group || (tab.dataset.view === "device" && !on && !state.deviceId);
    tab.classList.toggle("is-active", on);
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) tab.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }
  for (const section of $$(".view")) section.classList.toggle("is-active", section.id === view);
  // A hidden panel measures 0, so every cached width is stale after a switch.
  invalidateWidths();
  Object.keys(state.dirty).forEach((k) => { state.dirty[k] = true; });
  if (view === "setup") { loadConfig(); runChecks(); }
  if (view === "device") renderDevice();
  if (view === "dash") { invalidateWidths(); buildDash(); }
  if (view === "osc") renderControls();
  if (view === "hardware") loadRig();
  if (view === "room") enterRoom();
  if (view === "overview") loadScenes();
  /* The strips are sized from where they sit in the window, which
     cannot be measured while the view is hidden - a hidden section's
     getBoundingClientRect is all zeros, so a fit done before the switch
     would size every strip to the minimum. */
  if (view === "mixer") { loadScenes(); loadChannelGroups(); fitMixerHeight(); }
}
function wireViewNavigation() {
  const nav = $(".view-nav");
  const list = $(".tabs");
  const prev = $("#tabs-prev"), next = $("#tabs-next");
  const tabs = $$(".tab");
  for (const tab of tabs) tab.addEventListener("click", () => switchView(tab.dataset.view));
  list.addEventListener("keydown", (event) => {
    const visible = tabs.filter(tab => !tab.hidden);
    const i = visible.indexOf(event.target);
    if (i < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    let index;
    switch (event.key) {
      case "Home": index = 0; break;
      case "End": index = visible.length - 1; break;
      case "ArrowLeft": index = (i + visible.length - 1) % visible.length; break;
      case "ArrowRight": index = (i + 1) % visible.length; break;
      default: return;
    }
    event.preventDefault();
    visible[index].focus();
    visible[index].click();
  });
  function updateEdges() {
    prev.disabled = list.scrollLeft <= 1;
    next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
  }
  function fitTabs() {
    // Compare against the whole row so showing the arrows cannot keep them visible.
    prev.hidden = next.hidden = list.scrollWidth <= nav.clientWidth;
    $(".tab.is-active", list)?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    updateEdges();
  }
  for (const button of [prev, next]) {
    button.addEventListener("click", () => {
      list.scrollLeft += (button === prev ? -1 : 1) * Math.max(60, list.clientWidth - 80);
    });
  }
  list.addEventListener("scroll", updateEdges, { passive: true });
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(fitTabs);
    observer.observe(nav);
    for (const tab of tabs) observer.observe(tab);
  }
  fitTabs();
}
