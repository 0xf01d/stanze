/*
 The commit the running binary was built from, so a deploy can be checked at a
 glance. The server serves /version.txt from the commit it was compiled with;
 a bare `go build` leaves it empty, the route answers unknown, and the label
 stays hidden.
*/
export function paintBuildTag(): void {
  const el = document.getElementById('buildtag');
  if (!el) return;
  void fetch('/version.txt')
    .then((res) => (res.ok ? res.text() : ''))
    .then((text) => {
      const build = text.trim();
      if (!build || build === 'unknown') return;
      el.textContent = 'build ' + build;
      el.hidden = false;
    })
    .catch(() => {});
}
