(function () {
  var jobs = document.getElementById('jobs');
  if (!jobs) return;
  function refresh() {
    var request = new XMLHttpRequest();
    request.open('GET', jobs.getAttribute('data-endpoint'), true);
    request.timeout = 10000;
    request.onload = function () {
      if (request.status === 200) jobs.innerHTML = request.responseText;
    };
    request.onloadend = function () { window.setTimeout(refresh, 1600); };
    request.send();
  }
  window.setTimeout(refresh, 1600);
}());
