/* Service worker registration + update prompt (external for CSP script-src 'self'). */
if ("serviceWorker" in navigator) {
  let waitingWorker = null;
  let reloading = false;

  const showUpdateToast = (worker) => {
    if (!worker) return;
    waitingWorker = worker;
    const toast = document.getElementById("sw-update-toast");
    if (toast) toast.hidden = false;
  };

  const reloadBtn = document.getElementById("btn-sw-reload");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", () => {
      if (!waitingWorker) return;
      reloadBtn.disabled = true;
      reloadBtn.textContent = "Updating…";
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
    });
  }

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateToast(reg.waiting);
      }
      reg.addEventListener("updatefound", () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed" && navigator.serviceWorker.controller) {
            showUpdateToast(reg.waiting || installing);
          }
        });
      });
    })
    .catch(() => {});
}
