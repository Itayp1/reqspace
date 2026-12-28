// The script of the response Visualizer frame. A file, not inline: the server's script-src allows no inline script.
(function () {
  var root = document.getElementById('root');
  try {
    var read = function (id) { return JSON.parse(document.getElementById(id).textContent); };
    root.innerHTML = Handlebars.compile(read('template'))(read('data'));
  } catch (e) {
    var box = document.createElement('div');
    box.style.cssText = 'color:red; font-family:monospace;';
    box.textContent = 'Visualizer Error: ' + e.message;
    root.replaceChildren(box);
  }
})();
