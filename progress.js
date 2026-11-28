(function () {
  var jobs = document.getElementById('jobs');
  if (!jobs) return;
  var installs = jobs.hasAttribute('data-install-monitor');
  function schedule() {
    if (!installs || jobs.querySelector('[data-working]')) window.setTimeout(refresh, 1600);
  }
  function refresh() {
    var request = new XMLHttpRequest();
    request.open('GET', jobs.getAttribute('data-endpoint'), true);
    request.timeout = 10000;
    request.onload = function () {
      if (request.status === 200) jobs.innerHTML = request.responseText;
    };
    request.onloadend = schedule;
    request.send();
  }
  schedule();
}());
