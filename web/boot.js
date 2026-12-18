// Loaded before the SDK bundle and the page script. If app.js
// never becomes ready, because a script failed to load or threw
// before it could say anything, the lookup box would otherwise sit
// silent and look broken. The HTML carries a static loading
// message for the first seconds and for a total load failure;
// this timer replaces it with a plain message once the wait is
// long enough to name. app.js clears the timer once it is
// running, and the message is only shown while the result area
// is empty or still holds that loading text, so a result or an
// error already on screen is never replaced.
window.__tahapPayLoadTimer = setTimeout(function () {
  var result = document.getElementById("result");
  if (result && (!result.textContent ||
      result.textContent.includes("Loading the job lookup"))) {
    result.textContent =
      "The page scripts have not finished loading yet, so job " +
      "lookup is not ready. Wait a moment, or reload the page " +
      "to try again.";
  }
}, 8000);
