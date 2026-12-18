// Loaded before the SDK bundle and the page script. If app.js
// never becomes ready, because a script failed to load or threw
// before it could say anything, the lookup box would otherwise sit
// silent and look broken. This timer puts a plain message there
// instead. app.js clears the timer once it is running, and the
// message is only shown when the result area is still empty, so a
// result or an error already on screen is never replaced.
window.__tahapPayLoadTimer = setTimeout(function () {
  var result = document.getElementById("result");
  if (result && !result.textContent) {
    result.textContent =
      "The page scripts have not finished loading yet, so job " +
      "lookup is not ready. Wait a moment, or reload the page " +
      "to try again.";
  }
}, 8000);
