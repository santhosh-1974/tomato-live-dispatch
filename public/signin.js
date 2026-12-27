(function () {
  "use strict";

  var root = document.getElementById("auth-root");
  if (root && window.TomatoAuth) {
    window.TomatoAuth.mountAuth(root);
  }
})();
