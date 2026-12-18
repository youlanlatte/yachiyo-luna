function waitForDesktopTeardown(app, teardown, reportError) {
  let pending = false;
  let ready = false;

  app.on('before-quit', event => {
    if (ready) return;
    event.preventDefault();
    if (pending) return;
    pending = true;
    Promise.resolve().then(teardown).catch(reportError).finally(() => {
      ready = true;
      app.quit();
    });
  });
}

module.exports = { waitForDesktopTeardown };
